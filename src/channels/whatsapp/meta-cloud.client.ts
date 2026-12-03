import crypto from 'crypto';
import { env } from '../../config/env';
import { sha256Hex } from '../../utils/crypto';
import { WhatsAppError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { MessageDeduplicator, normalizeWhatsAppNumber, toWhatsAppJid } from './whatsapp.events';
import {
  getWhatsAppRuntimeConfig,
  isBlockedByWhatsAppDevMode,
  resolveActivePhoneNumberId,
} from './whatsapp-config.service';
import {
  ConnectionStateSnapshot,
  ConnectionUpdateHandler,
  MessageDeliveryUpdate,
  DeliveryUpdateHandler,
  IncomingMediaAttachment,
  IncomingMessageHandler,
  IncomingWhatsAppMessage,
  IWhatsAppProvider,
  NormalizedMessageType,
  OutgoingMessageReceipt,
  OutgoingWhatsAppMessage,
} from './whatsapp.types';

export interface MetaCloudClientOptions {
  accessToken?: string;
  phoneNumberId?: string;
  verifyToken?: string;
  appSecret?: string;
  apiVersion?: string;
  businessNumber?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Official Meta WhatsApp Cloud API Provider (`WHATSAPP_PROVIDER=meta`).
 * Sends text, PDFs/documents, images, audio, and read receipts over Graph API,
 * and parses inbound Meta Cloud API webhook payloads into unified Nexora messages.
 */
export class MetaCloudWhatsAppClient implements IWhatsAppProvider {
  public readonly providerName = 'meta';
  private readonly accessToken: string;
  private readonly phoneNumberId: string;
  private readonly explicitPhoneNumberId?: string;
  private readonly verifyToken: string;
  private readonly appSecret: string;
  private readonly apiVersion: string;
  private readonly businessNumber: string;
  private readonly fetchImpl: typeof fetch;

  private readonly deduplicator = new MessageDeduplicator();
  private readonly inboundPhoneIdByRecipient = new Map<string, string>();
  private readonly incomingHandlers: IncomingMessageHandler[] = [];
  private readonly deliveryHandlers: DeliveryUpdateHandler[] = [];
  private readonly connectionHandlers: ConnectionUpdateHandler[] = [];

  private state: ConnectionStateSnapshot = {
    status: 'DISCONNECTED',
    reconnectAttempts: 0,
  };

  constructor(options: MetaCloudClientOptions = {}) {
    this.accessToken = (options.accessToken ?? process.env.META_WHATSAPP_ACCESS_TOKEN ?? env.META_WHATSAPP_ACCESS_TOKEN ?? '').trim();
    this.explicitPhoneNumberId = options.phoneNumberId?.trim() || undefined;
    this.phoneNumberId = (options.phoneNumberId ?? process.env.META_WHATSAPP_PHONE_NUMBER_ID ?? env.META_WHATSAPP_PHONE_NUMBER_ID ?? '').trim();
    this.verifyToken = (options.verifyToken ?? process.env.META_WHATSAPP_VERIFY_TOKEN ?? env.META_WHATSAPP_VERIFY_TOKEN ?? 'nexora_wa_verify_2026').trim();
    this.appSecret = (options.appSecret ?? process.env.META_WHATSAPP_APP_SECRET ?? env.META_WHATSAPP_APP_SECRET ?? '').trim();
    this.apiVersion = (options.apiVersion ?? process.env.META_WHATSAPP_API_VERSION ?? env.META_WHATSAPP_API_VERSION ?? 'v21.0').trim();
    this.businessNumber = (options.businessNumber ?? process.env.WHATSAPP_BUSINESS_NUMBER ?? env.WHATSAPP_BUSINESS_NUMBER ?? '').trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private get graphBase(): string {
    return `https://graph.facebook.com/${this.apiVersion}`;
  }

  public isConfigured(): boolean {
    return Boolean(this.accessToken && this.phoneNumberId);
  }

  public async start(): Promise<void> {
    if (!this.isConfigured()) {
      this.updateState({
        status: 'DISCONNECTED',
        lastError: 'META_WHATSAPP_ACCESS_TOKEN and META_WHATSAPP_PHONE_NUMBER_ID are required when WHATSAPP_PROVIDER=meta',
      });
      logger.warn('Meta WhatsApp Cloud API provider started without credentials; waiting for META_WHATSAPP_* env vars');
      return;
    }

    this.updateState({
      status: 'CONNECTED',
      connectedNumber: this.businessNumber || this.phoneNumberId,
      lastConnectedAt: new Date(),
      lastError: undefined,
    });
    logger.info(
      { phoneNumberId: this.phoneNumberId, apiVersion: this.apiVersion },
      'Nexora AI Meta WhatsApp Cloud API provider ready',
    );
  }

  public async stop(): Promise<void> {
    this.updateState({ status: 'DISCONNECTED' });
  }

  public getConnectionState(): ConnectionStateSnapshot {
    return { ...this.state };
  }

  public onIncomingMessage(handler: IncomingMessageHandler): void {
    this.incomingHandlers.push(handler);
  }

  public onDeliveryUpdate(handler: DeliveryUpdateHandler): void {
    this.deliveryHandlers.push(handler);
  }

  public onConnectionUpdate(handler: ConnectionUpdateHandler): void {
    this.connectionHandlers.push(handler);
  }

  public verifyWebhookChallenge(mode?: string, token?: string, challenge?: string): string | null {
    if (mode === 'subscribe' && token && token === this.verifyToken && challenge) {
      return challenge;
    }
    return null;
  }

  public verifyWebhookSignature(rawBody: string, signatureHeader?: string): boolean {
    if (!this.appSecret) return true; // Optional when app secret not configured yet
    if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
    const expected =
      'sha256=' + crypto.createHmac('sha256', this.appSecret).update(rawBody).digest('hex');
    try {
      return crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
    } catch {
      return false;
    }
  }

  private normalizeMetaRecipientDigits(jidOrNumber: string): string {
    return String(jidOrNumber || '').split('@')[0].replace(/\D/g, '');
  }

  public async sendMessage(payload: OutgoingWhatsAppMessage): Promise<OutgoingMessageReceipt> {
    if (!this.isConfigured()) {
      throw new WhatsAppError(
        'Meta WhatsApp Cloud API is not configured (set META_WHATSAPP_ACCESS_TOKEN and META_WHATSAPP_PHONE_NUMBER_ID)',
      );
    }

    const toDigits = this.normalizeMetaRecipientDigits(payload.recipientJidOrNumber);
    if (!toDigits || toDigits.length < 7) {
      throw new WhatsAppError(`Invalid WhatsApp recipient number: ${payload.recipientJidOrNumber}`);
    }

    const runtimeCfg = await getWhatsAppRuntimeConfig().catch(() => null);
    const matchedInboundId = this.inboundPhoneIdByRecipient.get(toDigits);
    const activePhoneNumberId =
      matchedInboundId ||
      this.explicitPhoneNumberId ||
      (runtimeCfg ? resolveActivePhoneNumberId(runtimeCfg) : '') ||
      this.phoneNumberId;

    let bodyPayload: Record<string, unknown>;

    if (payload.media) {
      const mediaId = await this.uploadMediaBuffer(
        payload.media.buffer,
        payload.media.mimeType,
        payload.media.fileName || 'document.pdf',
        activePhoneNumberId,
      );
      if (payload.media.mimeType.startsWith('image/')) {
        bodyPayload = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'image',
          image: {
            id: mediaId,
            ...(payload.media.caption || payload.text
              ? { caption: (payload.media.caption || payload.text || '').slice(0, 1024) }
              : {}),
          },
        };
      } else if (payload.media.mimeType.startsWith('audio/')) {
        bodyPayload = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'audio',
          audio: { id: mediaId },
        };
      } else {
        bodyPayload = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'document',
          document: {
            id: mediaId,
            filename: payload.media.fileName || 'Nexora_Document.pdf',
            ...(payload.media.caption || payload.text
              ? { caption: (payload.media.caption || payload.text || '').slice(0, 1024) }
              : {}),
          },
        };
      }
    } else {
      if (!payload.text || !payload.text.trim()) {
        throw new WhatsAppError('Outgoing Meta WhatsApp message must contain text or media');
      }
      bodyPayload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toDigits,
        type: 'text',
        text: {
          preview_url: true,
          body: payload.text.slice(0, 4096),
        },
        ...(payload.quotedExternalMessageId
          ? { context: { message_id: payload.quotedExternalMessageId } }
          : {}),
      };
    }

    const res = await this.fetchImpl(`${this.graphBase}/${encodeURIComponent(activePhoneNumberId)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(25000),
    });

    const json = (await res.json().catch(() => null)) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number };
    } | null;

    if (!res.ok) {
      throw new WhatsAppError(
        `Meta WhatsApp send failed (${res.status}): ${json?.error?.message || 'Unknown Graph API error'}`,
        json,
      );
    }

    const externalMessageId = json?.messages?.[0]?.id || `meta-out-${Date.now()}`;
    return {
      externalMessageId,
      recipientJid: toWhatsAppJid(toDigits),
      timestamp: new Date(),
      status: 'SENT',
    };
  }

  private async uploadMediaBuffer(
    buffer: Buffer,
    mimeType: string,
    fileName: string,
    targetPhoneNumberId?: string,
  ): Promise<string> {
    const cleanMime = mimeType.split(';')[0].trim().toLowerCase() || 'application/pdf';
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', cleanMime);
    form.append('file', new Blob([new Uint8Array(buffer)], { type: cleanMime }), fileName);

    const pid = targetPhoneNumberId || this.phoneNumberId;
    const res = await this.fetchImpl(`${this.graphBase}/${encodeURIComponent(pid)}/media`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
      },
      body: form,
      signal: AbortSignal.timeout(45000),
    });

    const json = (await res.json().catch(() => null)) as {
      id?: string;
      error?: { message?: string };
    } | null;

    if (!res.ok || !json?.id) {
      throw new WhatsAppError(
        `Meta WhatsApp media upload failed (${res.status}): ${json?.error?.message || 'Could not upload file'}`,
        json,
      );
    }

    return json.id;
  }

  private async downloadMetaMedia(
    mediaId: string,
    fallbackMimeType: string,
    fallbackFileName: string,
    isVoiceNote: boolean,
  ): Promise<IncomingMediaAttachment | undefined> {
    if (!this.accessToken || !mediaId) return undefined;
    try {
      const metaRes = await this.fetchImpl(`${this.graphBase}/${encodeURIComponent(mediaId)}`, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!metaRes.ok) return undefined;
      const metaJson = (await metaRes.json()) as { url?: string; mime_type?: string };
      if (!metaJson.url) return undefined;

      const fileRes = await this.fetchImpl(metaJson.url, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal: AbortSignal.timeout(30000),
      });
      if (!fileRes.ok) return undefined;
      const arr = await fileRes.arrayBuffer();
      const buffer = Buffer.from(arr);
      if (buffer.byteLength === 0 || buffer.byteLength > env.MAX_FILE_SIZE_BYTES) return undefined;

      const mimeType = (metaJson.mime_type || fallbackMimeType || 'application/octet-stream')
        .split(';')[0]
        .trim()
        .toLowerCase();

      return {
        buffer,
        mimeType,
        fileName: fallbackFileName.replace(/[^a-zA-Z0-9._-]/g, '_'),
        fileSizeBytes: buffer.byteLength,
        sha256Hex: sha256Hex(buffer),
        isVoiceNote,
      };
    } catch (err) {
      logger.warn({ err, mediaId }, 'Failed to download incoming Meta WhatsApp media');
      return undefined;
    }
  }

  public async sendTypingIndicator(_jidOrNumber: string, _isTyping: boolean): Promise<void> {
    // Meta Cloud API does not expose a separate typing endpoint; handled gracefully as no-op
  }

  public async markMessageRead(jid: string, externalMessageId: string): Promise<void> {
    if (!this.isConfigured() || !externalMessageId || externalMessageId.startsWith('webchat-')) return;
    try {
      const toDigits = this.normalizeMetaRecipientDigits(jid);
      const pid = this.inboundPhoneIdByRecipient.get(toDigits) || this.phoneNumberId;
      await this.fetchImpl(`${this.graphBase}/${encodeURIComponent(pid)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: externalMessageId,
        }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      // non-fatal
    }
  }

  /**
   * Parses official Meta WhatsApp Cloud API POST webhook events and emits normalized
   * incoming messages & delivery status callbacks into Nexora's WhatsAppService.
   */
  public async ingestWebhookPayload(payload: Record<string, any>): Promise<{ processedMessages: number }> {
    const entries = Array.isArray(payload?.entry) ? payload.entry : [];
    let processedMessages = 0;

    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value;
        if (!value || typeof value !== 'object') continue;

        // 1. Delivery Status Updates
        const statuses = Array.isArray(value.statuses) ? value.statuses : [];
        for (const st of statuses) {
          const mapStatus: Record<string, MessageDeliveryUpdate['status']> = {
            sent: 'SENT',
            delivered: 'DELIVERED',
            read: 'READ',
            failed: 'FAILED',
          };
          const mapped = mapStatus[String(st?.status || '').toLowerCase()];
          if (mapped && st?.id && st?.recipient_id) {
            const update: MessageDeliveryUpdate = {
              externalMessageId: String(st.id),
              remoteJid: toWhatsAppJid(String(st.recipient_id)),
              status: mapped,
              updatedAt: st.timestamp ? new Date(Number(st.timestamp) * 1000) : new Date(),
            };
            for (const h of this.deliveryHandlers) {
              await h(update);
            }
          }
        }

        // 2. Contact Push Names
        const contactsMap = new Map<string, string>();
        for (const c of Array.isArray(value.contacts) ? value.contacts : []) {
          if (c?.wa_id && c?.profile?.name) {
            contactsMap.set(String(c.wa_id), String(c.profile.name));
          }
        }

        // 3. Incoming Customer Messages
        const inboundMetadataPhoneId = String(value.metadata?.phone_number_id || '').trim() || undefined;
        const runtimeCfg = await getWhatsAppRuntimeConfig().catch(() => null);
        const messages = Array.isArray(value.messages) ? value.messages : [];
        for (const m of messages) {
          const externalMessageId = String(m?.id || '');
          const fromDigits = String(m?.from || '').replace(/\D/g, '');
          if (!externalMessageId || !fromDigits) continue;
          if (!this.deduplicator.tryAcquire(externalMessageId)) continue;

          if (inboundMetadataPhoneId) {
            this.inboundPhoneIdByRecipient.set(fromDigits, inboundMetadataPhoneId);
          }

          // Respect Firebase `whatsAppInDev` switch: gate non-dev callers on the LIVE number cleanly
          if (
            runtimeCfg &&
            isBlockedByWhatsAppDevMode({
              cfg: runtimeCfg,
              senderDigits: fromDigits,
              inboundPhoneNumberId: inboundMetadataPhoneId,
            })
          ) {
            processedMessages += 1;
            await this.sendMessage({
              recipientJidOrNumber: toWhatsAppJid(fromDigits),
              text: runtimeCfg.devNoticeMessage,
              quotedExternalMessageId: externalMessageId,
            }).catch((err) => {
              logger.warn({ err, fromDigits }, 'Could not deliver WhatsApp dev-mode notice');
            });
            continue;
          }

          const msgTypeRaw = String(m?.type || 'text').toLowerCase();
          let messageType: NormalizedMessageType = 'TEXT';
          let textContent = '';
          let media: IncomingMediaAttachment | undefined;

          if (msgTypeRaw === 'text') {
            messageType = 'TEXT';
            textContent = String(m.text?.body || '').trim();
          } else if (msgTypeRaw === 'interactive') {
            messageType = 'TEXT';
            textContent = String(
              m.interactive?.button_reply?.title ||
                m.interactive?.button_reply?.id ||
                m.interactive?.list_reply?.title ||
                m.interactive?.list_reply?.id ||
                '',
            ).trim();
          } else if (msgTypeRaw === 'button') {
            messageType = 'TEXT';
            textContent = String(m.button?.text || m.button?.payload || '').trim();
          } else if (msgTypeRaw === 'document') {
            const docMime = String(m.document?.mime_type || 'application/pdf');
            messageType = docMime.toLowerCase().includes('pdf') ? 'PDF' : 'DOCUMENT';
            textContent = String(m.document?.caption || '').trim();
            media = await this.downloadMetaMedia(
              String(m.document?.id || ''),
              docMime,
              String(m.document?.filename || `whatsapp-doc-${Date.now()}.pdf`),
              false,
            );
          } else if (msgTypeRaw === 'image') {
            messageType = 'IMAGE';
            textContent = String(m.image?.caption || '').trim();
            media = await this.downloadMetaMedia(
              String(m.image?.id || ''),
              String(m.image?.mime_type || 'image/jpeg'),
              `whatsapp-image-${Date.now()}.jpg`,
              false,
            );
          } else if (msgTypeRaw === 'audio') {
            const isVoice = Boolean(m.audio?.voice);
            messageType = isVoice ? 'VOICE_NOTE' : 'AUDIO';
            media = await this.downloadMetaMedia(
              String(m.audio?.id || ''),
              String(m.audio?.mime_type || 'audio/ogg'),
              isVoice ? `voice-note-${Date.now()}.ogg` : `audio-${Date.now()}.mp3`,
              isVoice,
            );
          } else {
            // Skip unsupported system types (reactions, stickers, etc.) cleanly
            continue;
          }

          const normalized: IncomingWhatsAppMessage = {
            externalMessageId,
            senderJid: toWhatsAppJid(fromDigits),
            senderPhoneNumber: normalizeWhatsAppNumber(fromDigits),
            pushName: contactsMap.get(fromDigits),
            timestamp: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
            messageType,
            textContent,
            media,
            rawMessage: m,
          };

          processedMessages += 1;
          for (const handler of this.incomingHandlers) {
            await handler(normalized);
          }
        }
      }
    }

    return { processedMessages };
  }

  private updateState(patch: Partial<ConnectionStateSnapshot>): void {
    this.state = {
      ...this.state,
      ...patch,
    };
    const snapshot = this.getConnectionState();
    for (const h of this.connectionHandlers) {
      h(snapshot);
    }
  }
}
