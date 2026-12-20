import crypto from 'crypto';
import WebSocket from 'ws';
import { MediaStreamTrack, RTCPeerConnection, RtpHeader, RtpPacket } from 'werift';
import OpusScript from 'opusscript';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';

export interface MetaWhatsAppCallEvent {
  callId: string;
  fromDigits: string;
  toDigits?: string;
  phoneNumberId: string;
  event: 'connect' | 'terminate' | string;
  direction?: string;
  sdp?: string;
  sdpType?: string;
}

interface ActiveBridgeSession {
  callId: string;
  fromDigits: string;
  phoneNumberId: string;
  vapiCallId?: string;
  pc: RTCPeerConnection;
  localTrack: MediaStreamTrack;
  vapiWs?: WebSocket;
  opus: OpusScript;
  pacingTimer?: ReturnType<typeof setInterval>;
  outPcmQueue: Buffer;
  seq: number;
  timestamp: number;
  ssrc: number;
  payloadType: number;
  closed: boolean;
}

function downsample48kTo16k(pcm48: Buffer): Buffer {
  const sampleCount48 = Math.floor(pcm48.length / 2);
  const sampleCount16 = Math.floor(sampleCount48 / 3);
  const out = Buffer.allocUnsafe(sampleCount16 * 2);
  for (let i = 0; i < sampleCount16; i += 1) {
    const idx = i * 3;
    const s0 = pcm48.readInt16LE(idx * 2);
    const s1 = pcm48.readInt16LE((idx + 1) * 2);
    const s2 = pcm48.readInt16LE((idx + 2) * 2);
    const avg = Math.max(-32768, Math.min(32767, Math.round((s0 + s1 + s2) / 3)));
    out.writeInt16LE(avg, i * 2);
  }
  return out;
}

function upsample16kTo48k(pcm16: Buffer): Buffer {
  const sampleCount16 = Math.floor(pcm16.length / 2);
  const out = Buffer.allocUnsafe(sampleCount16 * 3 * 2);
  for (let i = 0; i < sampleCount16; i += 1) {
    const cur = pcm16.readInt16LE(i * 2);
    const next = i + 1 < sampleCount16 ? pcm16.readInt16LE((i + 1) * 2) : cur;
    const s0 = cur;
    const s1 = Math.max(-32768, Math.min(32767, Math.round((cur * 2 + next) / 3)));
    const s2 = Math.max(-32768, Math.min(32767, Math.round((cur + next * 2) / 3)));
    const base = i * 6;
    out.writeInt16LE(s0, base);
    out.writeInt16LE(s1, base + 2);
    out.writeInt16LE(s2, base + 4);
  }
  return out;
}

function extractOpusPayloadType(sdp: string): number {
  const match = sdp.match(/a=rtpmap:(\d+)\s+opus\/48000/i);
  return match?.[1] ? Number(match[1]) : 111;
}

export class WhatsAppVapiCallBridge {
  private readonly sessions = new Map<string, ActiveBridgeSession>();

  public getStatus(): {
    bridgeReady: boolean;
    activeCalls: number;
    vapiConfigured: boolean;
    metaAccessTokenConfigured: boolean;
  } {
    const vapiKey = (process.env.VAPI_API_KEY || env.VAPI_API_KEY || '').trim();
    const assistantId = (process.env.VAPI_ASSISTANT_ID || env.VAPI_ASSISTANT_ID || '').trim();
    const metaToken = (process.env.META_WHATSAPP_ACCESS_TOKEN || env.META_WHATSAPP_ACCESS_TOKEN || '').trim();
    return {
      bridgeReady: true,
      activeCalls: this.sessions.size,
      vapiConfigured: Boolean(vapiKey && assistantId),
      metaAccessTokenConfigured: Boolean(metaToken),
    };
  }

  public async handleMetaCallEvent(evt: MetaWhatsAppCallEvent): Promise<{ handled: boolean; action?: string }> {
    const eventName = String(evt.event || '').toLowerCase();
    if (eventName === 'terminate' || eventName === 'reject' || eventName === 'ended') {
      await this.terminateSession(evt.callId, false);
      return { handled: true, action: 'terminated' };
    }

    if (eventName !== 'connect') {
      return { handled: false };
    }

    if (this.sessions.has(evt.callId)) {
      return { handled: true, action: 'already_active' };
    }

    if (!evt.sdp) {
      logger.warn({ callId: evt.callId }, 'Meta WhatsApp call connect event missing SDP offer');
      await this.sendMetaCallAction(evt.phoneNumberId, {
        messaging_product: 'whatsapp',
        call_id: evt.callId,
        action: 'reject',
      });
      return { handled: true, action: 'rejected_no_sdp' };
    }

    const vapiKey = (process.env.VAPI_API_KEY || env.VAPI_API_KEY || '').trim();
    const assistantId = (process.env.VAPI_ASSISTANT_ID || env.VAPI_ASSISTANT_ID || '').trim();
    if (!vapiKey || !assistantId) {
      logger.error(
        { callId: evt.callId },
        'Cannot bridge WhatsApp call to VAPI: VAPI_API_KEY or VAPI_ASSISTANT_ID is missing',
      );
      await this.sendMetaCallAction(evt.phoneNumberId, {
        messaging_product: 'whatsapp',
        call_id: evt.callId,
        action: 'reject',
      });
      return { handled: true, action: 'rejected_vapi_unconfigured' };
    }

    try {
      await this.startBridgeSession(evt, vapiKey, assistantId);
      return { handled: true, action: 'accepted' };
    } catch (err) {
      logger.error({ err, callId: evt.callId }, 'Failed to start WhatsApp -> VAPI WebRTC bridge');
      await this.terminateSession(evt.callId, true);
      return { handled: true, action: 'failed' };
    }
  }

  private async createVapiWebsocketCall(params: {
    vapiKey: string;
    assistantId: string;
    callId: string;
    fromDigits: string;
  }): Promise<{ vapiCallId: string; websocketCallUrl: string }> {
    const res = await fetch('https://api.vapi.ai/call', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.vapiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        assistantId: params.assistantId,
        customer: {
          number: `+${params.fromDigits}`,
        },
        transport: {
          provider: 'vapi.websocket',
          audioFormat: {
            format: 'pcm_s16le',
            container: 'raw',
            sampleRate: 16000,
          },
        },
        metadata: {
          source: 'whatsapp_business_calling',
          whatsappCallId: params.callId,
          callerPhoneDigits: params.fromDigits,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`VAPI websocket call creation failed (${res.status}): ${errText.slice(0, 200)}`);
    }

    const data = (await res.json()) as any;
    const websocketCallUrl = String(data?.transport?.websocketCallUrl || '').trim();
    const vapiCallId = String(data?.id || '').trim();
    if (!websocketCallUrl) {
      throw new Error('VAPI response missing transport.websocketCallUrl');
    }
    return { vapiCallId, websocketCallUrl };
  }

  private async startBridgeSession(
    evt: MetaWhatsAppCallEvent,
    vapiKey: string,
    assistantId: string,
  ): Promise<void> {
    const payloadType = extractOpusPayloadType(evt.sdp || '');
    const opus = new OpusScript(48000, 1, OpusScript.Application.VOIP);
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    const localTrack = new MediaStreamTrack({ kind: 'audio' });
    const transceiver = pc.addTransceiver(localTrack, { direction: 'sendrecv' });

    const session: ActiveBridgeSession = {
      callId: evt.callId,
      fromDigits: evt.fromDigits,
      phoneNumberId: evt.phoneNumberId,
      pc,
      localTrack,
      opus,
      outPcmQueue: Buffer.alloc(0),
      seq: Math.floor(Math.random() * 60000),
      timestamp: Math.floor(Math.random() * 100000),
      ssrc: crypto.randomBytes(4).readUInt32BE(0),
      payloadType,
      closed: false,
    };
    this.sessions.set(evt.callId, session);

    // 1. Start VAPI WebSocket call in parallel with WebRTC SDP negotiation
    const vapiPromise = this.createVapiWebsocketCall({
      vapiKey,
      assistantId,
      callId: evt.callId,
      fromDigits: evt.fromDigits,
    });

    await pc.setRemoteDescription({ type: 'offer', sdp: evt.sdp! });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    // Wait briefly for ICE candidates to gather into the SDP answer
    await new Promise<void>((resolve) => {
      if (pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 1200);
      pc.iceGatheringStateChange.subscribe((state) => {
        if (state === 'complete') {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    const answerSdp = pc.localDescription?.sdp || answer.sdp;
    if (!answerSdp) {
      throw new Error('Failed to generate WebRTC SDP answer');
    }

    // 2. Connect to VAPI WebSocket
    const { vapiCallId, websocketCallUrl } = await vapiPromise;
    session.vapiCallId = vapiCallId;

    const vapiWs = new WebSocket(websocketCallUrl);
    session.vapiWs = vapiWs;

    // WhatsApp WebRTC -> Opus decode -> 16kHz PCM -> VAPI WebSocket
    transceiver.onTrack.subscribe((remoteTrack) => {
      remoteTrack.onReceiveRtp.subscribe((rtp) => {
        if (session.closed || !session.vapiWs || session.vapiWs.readyState !== WebSocket.OPEN) {
          return;
        }
        try {
          const decoded48 = session.opus.decode(rtp.payload);
          if (decoded48 && decoded48.length > 0) {
            const pcm16 = downsample48kTo16k(decoded48);
            if (pcm16.length > 0) {
              session.vapiWs.send(pcm16);
            }
          }
        } catch {
          // Ignore malformed/comfort-noise frames
        }
      });
    });

    // VAPI WebSocket -> 16kHz PCM -> 48kHz Opus -> WhatsApp WebRTC RTP
    vapiWs.on('message', (data, isBinary) => {
      if (session.closed) return;
      if (isBinary) {
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        session.outPcmQueue = Buffer.concat([session.outPcmQueue, chunk]);
      } else {
        try {
          const msg = JSON.parse(data.toString('utf8'));
          if (msg?.type === 'hangup') {
            void this.terminateSession(evt.callId, true);
          }
        } catch {
          // Non-JSON text control message
        }
      }
    });

    // 20ms pacing loop: 320 samples @ 16kHz (640 bytes) -> 960 samples @ 48kHz -> Opus RTP
    const FRAME_BYTES_16K = 640;
    session.pacingTimer = setInterval(() => {
      if (session.closed || session.outPcmQueue.length < FRAME_BYTES_16K) return;
      const frame16 = session.outPcmQueue.subarray(0, FRAME_BYTES_16K);
      session.outPcmQueue = session.outPcmQueue.subarray(FRAME_BYTES_16K);
      try {
        const frame48 = upsample16kTo48k(frame16);
        const opusPayload = session.opus.encode(frame48, 960);
        const header = new RtpHeader({
          payloadType: session.payloadType,
          sequenceNumber: session.seq & 0xffff,
          timestamp: session.timestamp >>> 0,
          ssrc: session.ssrc >>> 0,
          marker: false,
        });
        session.seq += 1;
        session.timestamp += 960;
        session.localTrack.writeRtp(new RtpPacket(header, opusPayload));
      } catch {
        // Ignore transient RTP frame write errors
      }
    }, 20);

    vapiWs.on('close', () => {
      void this.terminateSession(evt.callId, true);
    });
    vapiWs.on('error', (err) => {
      logger.warn({ err, callId: evt.callId }, 'VAPI WebSocket error during WhatsApp call');
      void this.terminateSession(evt.callId, true);
    });

    pc.connectionStateChange.subscribe((state) => {
      if (state === 'failed' || state === 'closed' || state === 'disconnected') {
        void this.terminateSession(evt.callId, false);
      }
    });

    // 3. Signal Meta Graph API: pre_accept -> accept
    await this.sendMetaCallAction(evt.phoneNumberId, {
      messaging_product: 'whatsapp',
      call_id: evt.callId,
      action: 'pre_accept',
      session: { sdp_type: 'answer', sdp: answerSdp },
    });

    await this.sendMetaCallAction(evt.phoneNumberId, {
      messaging_product: 'whatsapp',
      call_id: evt.callId,
      action: 'accept',
      session: { sdp_type: 'answer', sdp: answerSdp },
    });

    logger.info(
      { callId: evt.callId, vapiCallId, fromDigits: evt.fromDigits },
      'WhatsApp Business Calling <-> VAPI WebRTC bridge active',
    );
  }

  public async terminateSession(callId: string, notifyMeta: boolean): Promise<void> {
    const session = this.sessions.get(callId);
    if (!session || session.closed) return;
    session.closed = true;
    this.sessions.delete(callId);

    if (session.pacingTimer) {
      clearInterval(session.pacingTimer);
    }
    try {
      if (session.vapiWs && session.vapiWs.readyState === WebSocket.OPEN) {
        session.vapiWs.send(JSON.stringify({ type: 'hangup' }));
        session.vapiWs.close();
      }
    } catch {
      // ignore
    }
    try {
      await session.pc.close();
    } catch {
      // ignore
    }
    try {
      session.opus.delete();
    } catch {
      // ignore
    }

    if (notifyMeta) {
      await this.sendMetaCallAction(session.phoneNumberId, {
        messaging_product: 'whatsapp',
        call_id: callId,
        action: 'terminate',
      });
    }
    logger.info({ callId, vapiCallId: session.vapiCallId }, 'WhatsApp <-> VAPI call bridge terminated');
  }

  private async sendMetaCallAction(
    phoneNumberId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    try {
      const accessToken = (
        process.env.META_WHATSAPP_ACCESS_TOKEN ||
        env.META_WHATSAPP_ACCESS_TOKEN ||
        ''
      ).trim();
      const apiVersion = (process.env.META_WHATSAPP_API_VERSION || env.META_WHATSAPP_API_VERSION || 'v22.0').trim();
      const targetPhoneId = (
        phoneNumberId ||
        process.env.META_WHATSAPP_PHONE_NUMBER_ID ||
        env.META_WHATSAPP_PHONE_NUMBER_ID ||
        ''
      ).trim();
      if (!accessToken || !targetPhoneId) {
        logger.warn({ targetPhoneId }, 'Skipping Meta call action: missing accessToken or phoneNumberId');
        return;
      }

      const res = await fetch(`https://graph.facebook.com/${apiVersion}/${targetPhoneId}/calls`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        logger.warn({ status: res.status, text: text.slice(0, 200), payloadAction: payload.action }, 'Meta Calling API action failed');
      }
    } catch (err) {
      logger.warn({ err, payloadAction: payload.action }, 'Meta Calling API request error');
    }
  }
}

export const whatsappVapiCallBridge = new WhatsAppVapiCallBridge();
