import crypto from 'crypto';
import { env } from '../../config/env';
import { sha256Hex } from '../../utils/crypto';
import { WhatsAppError } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { formatWhatsAppFileName } from './whatsapp.formatter';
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
  WhatsAppInteractiveMessage,
} from './whatsapp.types';

function clampMetaString(raw: string | undefined, maxLen: number): string {
  const clean = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function clampSingleLine(raw: string | undefined, maxLen: number): string {
  const clean = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Renders any native WhatsApp interactive message cleanly as plain formatted text
 * (used for non-Meta providers, test mocks, and automatic fallback if Graph API rejects an interactive schema).
 */
export function renderInteractiveAsFallbackText(interactive: WhatsAppInteractiveMessage): string {
  const lines: string[] = [];
  if (interactive.header) {
    lines.push(`*${interactive.header.trim()}*`, '');
  }
  lines.push(interactive.body.trim());

  if (interactive.kind === 'list') {
    for (const sec of interactive.sections) {
      if (!sec.rows.length) continue;
      lines.push('', `*${sec.title.trim()}*`);
      for (const row of sec.rows) {
        lines.push(`• *${row.title.trim()}*${row.description ? ` — ${row.description.trim()}` : ''}`);
      }
    }
  } else if (interactive.kind === 'buttons') {
    if (interactive.buttons.length > 0) {
      lines.push('', `Options: ${interactive.buttons.map((b) => `*${b.title.trim()}*`).join('  |  ')}`);
    }
  } else if (interactive.kind === 'cta_url') {
    lines.push('', `${interactive.displayText.trim()}: ${interactive.url.trim()}`);
  }

  if (interactive.footer) {
    lines.push('', `_${interactive.footer.trim()}_`);
  }
  return lines.join('\n').trim();
}

/**
 * Builds a strictly schema-compliant Meta WhatsApp Cloud API `interactive` object
 * enforcing every Meta character & row-count constraint to prevent `#131009` errors.
 */
export function buildMetaInteractiveObject(
  interactive: WhatsAppInteractiveMessage,
): Record<string, unknown> | null {
  const bodyText = clampMetaString(interactive.body, 1024);
  if (!bodyText) return null;

  const headerText = interactive.header ? clampSingleLine(interactive.header, 60) : '';
  const footerText = interactive.footer ? clampSingleLine(interactive.footer, 60) : '';

  const base: Record<string, unknown> = {
    ...(headerText ? { header: { type: 'text', text: headerText } } : {}),
    body: { text: bodyText },
    ...(footerText ? { footer: { text: footerText } } : {}),
  };

  if (interactive.kind === 'list') {
    const seenIds = new Set<string>();
    const sections: Array<{
      title: string;
      rows: Array<{ id: string; title: string; description?: string }>;
    }> = [];
    let totalRows = 0;

    for (const sec of interactive.sections) {
      if (totalRows >= 10) break;
      const rows: Array<{ id: string; title: string; description?: string }> = [];
      for (const r of sec.rows) {
        if (totalRows >= 10) break;
        const cleanId = clampSingleLine(r.id, 200);
        const cleanTitle = clampSingleLine(r.title, 24);
        if (!cleanId || !cleanTitle || seenIds.has(cleanId)) continue;
        seenIds.add(cleanId);
        const desc = r.description ? clampSingleLine(r.description, 72) : '';
        rows.push({
          id: cleanId,
          title: cleanTitle,
          ...(desc ? { description: desc } : {}),
        });
        totalRows += 1;
      }
      if (rows.length > 0) {
        sections.push({
          title: clampSingleLine(sec.title || 'Options', 24) || 'Options',
          rows,
        });
      }
    }

    if (sections.length === 0 || totalRows === 0) return null;

    return {
      type: 'list',
      ...base,
      action: {
        button: clampSingleLine(interactive.buttonLabel || 'Choose Option', 20) || 'Choose Option',
        sections,
      },
    };
  }

  if (interactive.kind === 'buttons') {
    const seenIds = new Set<string>();
    const buttons: Array<{ type: 'reply'; reply: { id: string; title: string } }> = [];
    for (const b of interactive.buttons) {
      if (buttons.length >= 3) break;
      const cleanId = clampSingleLine(b.id, 256);
      const cleanTitle = clampSingleLine(b.title, 20);
      if (!cleanId || !cleanTitle || seenIds.has(cleanId)) continue;
      seenIds.add(cleanId);
      buttons.push({
        type: 'reply',
        reply: { id: cleanId, title: cleanTitle },
      });
    }
    if (buttons.length === 0) return null;

    return {
      type: 'button',
      ...base,
      action: { buttons },
    };
  }

  if (interactive.kind === 'cta_url') {
    const cleanUrl = String(interactive.url || '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) return null;
    const displayText = clampSingleLine(interactive.displayText || 'Open Link', 20) || 'Open Link';
    return {
      type: 'cta_url',
      ...base,
      action: {
        name: 'cta_url',
        parameters: {
          display_text: displayText,
          url: cleanUrl,
        },
      },
    };
  }

  return null;
}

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
  private readonly lastInboundMessageIdByRecipient = new Map<string, string>();
  private readonly incomingHandlers: IncomingMessageHandler[] = [];
  private readonly deliveryHandlers: DeliveryUpdateHandler[] = [];
  private readonly connectionHandlers: ConnectionUpdateHandler[] = [];
  private readonly callHandlers: Array<
    (evt: {
      callId: string;
      fromDigits: string;
      toDigits?: string;
      phoneNumberId: string;
      event: string;
      direction?: string;
      sdp?: string;
      sdpType?: string;
    }) => void | Promise<void>
  > = [];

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

  public onCallEvent(
    handler: (evt: {
      callId: string;
      fromDigits: string;
      toDigits?: string;
      phoneNumberId: string;
      event: string;
      direction?: string;
      sdp?: string;
      sdpType?: string;
    }) => void | Promise<void>,
  ): void {
    this.callHandlers.push(handler);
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
    if (!this.appSecret) {
      // Never accept unsigned webhooks in production; allow in dev/test when secret is unset.
      return process.env.NODE_ENV !== 'production';
    }
    if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
    const expected =
      'sha256=' + crypto.createHmac('sha256', this.appSecret).update(rawBody).digest('hex');
    const expectedBuf = Buffer.from(expected, 'utf8');
    const providedBuf = Buffer.from(signatureHeader, 'utf8');
    if (expectedBuf.length !== providedBuf.length) return false;
    try {
      return crypto.timingSafeEqual(expectedBuf, providedBuf);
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
    let fallbackTextForInteractive: string | undefined;

    if (payload.media) {
      const isDocumentMedia =
        !payload.media.mimeType.startsWith('image/') &&
        !payload.media.mimeType.startsWith('audio/') &&
        !payload.media.mimeType.startsWith('video/');
      const outboundFileName = isDocumentMedia
        ? formatWhatsAppFileName(payload.media.fileName || 'Nexora Document.pdf', payload.media.caption)
        : payload.media.fileName || 'media';
      const mediaId = await this.uploadMediaBuffer(
        payload.media.buffer,
        payload.media.mimeType,
        outboundFileName,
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
      } else if (payload.media.mimeType.startsWith('video/')) {
        bodyPayload = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'video',
          video: {
            id: mediaId,
            ...(payload.media.caption || payload.text
              ? { caption: (payload.media.caption || payload.text || '').slice(0, 1024) }
              : {}),
          },
        };
      } else {
        bodyPayload = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'document',
          document: {
            id: mediaId,
            filename: outboundFileName,
            ...(payload.media.caption || payload.text
              ? { caption: (payload.media.caption || payload.text || '').slice(0, 1024) }
              : {}),
          },
        };
      }
    } else if (payload.interactive) {
      const interactiveObj = buildMetaInteractiveObject(payload.interactive);
      fallbackTextForInteractive = payload.text?.trim() || renderInteractiveAsFallbackText(payload.interactive);
      if (interactiveObj) {
        bodyPayload = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'interactive',
          interactive: interactiveObj,
          ...(payload.quotedExternalMessageId
            ? { context: { message_id: payload.quotedExternalMessageId } }
            : {}),
        };
      } else {
        bodyPayload = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'text',
          text: {
            preview_url: true,
            body: fallbackTextForInteractive.slice(0, 4096),
          },
          ...(payload.quotedExternalMessageId
            ? { context: { message_id: payload.quotedExternalMessageId } }
            : {}),
        };
      }
    } else {
      if (!payload.text || !payload.text.trim()) {
        throw new WhatsAppError('Outgoing Meta WhatsApp message must contain text, interactive UI, or media');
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

    let res = await this.fetchImpl(`${this.graphBase}/${encodeURIComponent(activePhoneNumberId)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(25000),
    });

    let json = (await res.json().catch(() => null)) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number };
    } | null;

    // Graceful automatic fallback: if Meta rejects an interactive payload (e.g. schema/CTA edge case),
    // immediately resend as clean formatted text so the user never experiences silence.
    if (!res.ok && bodyPayload.type === 'interactive' && fallbackTextForInteractive) {
      logger.warn(
        { status: res.status, error: json?.error, toDigits },
        'Meta interactive message rejected; falling back cleanly to formatted text',
      );
      const fallbackBody = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toDigits,
        type: 'text',
        text: {
          preview_url: true,
          body: fallbackTextForInteractive.slice(0, 4096),
        },
      };
      res = await this.fetchImpl(`${this.graphBase}/${encodeURIComponent(activePhoneNumberId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(fallbackBody),
        signal: AbortSignal.timeout(25000),
      });
      json = (await res.json().catch(() => null)) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string; code?: number };
      } | null;
    }

    // Outside 24-hour customer service window (error 131047): fall back to configured Meta Utility Template
    const templateName = (process.env.META_WA_UTILITY_TEMPLATE_NAME || '').trim();
    if (!res.ok && json?.error?.code === 131047 && templateName) {
      const summaryText = (
        payload.text ||
        fallbackTextForInteractive ||
        'You have a new update from Nexora AI. Open the app or reply to view details.'
      )
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 900);
      const templatePayload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toDigits,
        type: 'template',
        template: {
          name: templateName,
          language: { code: (process.env.META_WA_UTILITY_TEMPLATE_LANG || 'en').trim() },
          components: [
            {
              type: 'body',
              parameters: [{ type: 'text', text: summaryText }],
            },
          ],
        },
      };
      res = await this.fetchImpl(`${this.graphBase}/${encodeURIComponent(activePhoneNumberId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(templatePayload),
        signal: AbortSignal.timeout(25000),
      });
      json = (await res.json().catch(() => null)) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string; code?: number };
      } | null;
    }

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

  public async sendTypingIndicator(jidOrNumber: string, isTyping: boolean): Promise<void> {
    if (!isTyping || !this.isConfigured()) return;
    const toDigits = this.normalizeMetaRecipientDigits(jidOrNumber);
    const lastMessageId = this.lastInboundMessageIdByRecipient.get(toDigits);
    if (!lastMessageId || lastMessageId.startsWith('webchat-')) return;

    try {
      const pid =
        this.inboundPhoneIdByRecipient.get(toDigits) ||
        this.explicitPhoneNumberId ||
        this.phoneNumberId;
      await this.fetchImpl(`${this.graphBase}/${encodeURIComponent(pid)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: lastMessageId,
          typing_indicator: {
            type: 'text',
          },
        }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      // non-fatal
    }
  }

  public async markMessageRead(jid: string, externalMessageId: string): Promise<void> {
    if (!this.isConfigured() || !externalMessageId || externalMessageId.startsWith('webchat-')) return;
    try {
      const toDigits = this.normalizeMetaRecipientDigits(jid);
      this.lastInboundMessageIdByRecipient.set(toDigits, externalMessageId);
      const pid =
        this.inboundPhoneIdByRecipient.get(toDigits) ||
        this.explicitPhoneNumberId ||
        this.phoneNumberId;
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
          typing_indicator: {
            type: 'text',
          },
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

        // 1.5. WhatsApp Business Calling API Events (WebRTC SDP offer / terminate)
        const calls = Array.isArray(value.calls) ? value.calls : [];
        if (calls.length > 0 && this.callHandlers.length > 0) {
          const callPhoneNumberId = String(value.metadata?.phone_number_id || this.phoneNumberId || '').trim();
          for (const c of calls) {
            const callId = String(c?.id || '').trim();
            const fromDigits = String(c?.from || '').replace(/\D/g, '');
            const eventName = String(c?.event || '').trim().toLowerCase();
            if (!callId || !eventName) continue;
            processedMessages += 1;
            const callEvt = {
              callId,
              fromDigits,
              toDigits: c?.to ? String(c.to).replace(/\D/g, '') : undefined,
              phoneNumberId: callPhoneNumberId,
              event: eventName,
              direction: c?.direction ? String(c.direction) : undefined,
              sdp: c?.session?.sdp ? String(c.session.sdp) : undefined,
              sdpType: c?.session?.sdp_type ? String(c.session.sdp_type) : undefined,
            };
            for (const h of this.callHandlers) {
              await h(callEvt);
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

          this.lastInboundMessageIdByRecipient.set(fromDigits, externalMessageId);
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
          let interactiveId: string | undefined;
          let interactiveTitle: string | undefined;
          let media: IncomingMediaAttachment | undefined;

          if (msgTypeRaw === 'text') {
            messageType = 'TEXT';
            textContent = String(m.text?.body || '').trim();
          } else if (msgTypeRaw === 'interactive') {
            messageType = 'TEXT';
            const replyObj = m.interactive?.list_reply || m.interactive?.button_reply;
            interactiveId = String(replyObj?.id || '').trim() || undefined;
            interactiveTitle = String(replyObj?.title || '').trim() || undefined;
            textContent = interactiveTitle || interactiveId || '';
          } else if (msgTypeRaw === 'button') {
            messageType = 'TEXT';
            interactiveId = String(m.button?.payload || '').trim() || undefined;
            interactiveTitle = String(m.button?.text || '').trim() || undefined;
            textContent = interactiveTitle || interactiveId || '';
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
            interactiveId,
            interactiveTitle,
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
