import { env } from '../../config/env';
import { logger } from '../../utils/logger';
import { BaileysWhatsAppClient } from './baileys.client';
import { MetaCloudWhatsAppClient, renderInteractiveAsFallbackText } from './meta-cloud.client';
import { whatsappInboxService, type WhatsAppInboxSenderKind } from './whatsapp-inbox.service';
import { formatWhatsAppFileName } from './whatsapp.formatter';
import { MessageDeduplicator } from './whatsapp.events';
import {
  ConnectionStateSnapshot,
  ConnectionUpdateHandler,
  DeliveryUpdateHandler,
  IncomingMessageHandler,
  IncomingWhatsAppMessage,
  IWhatsAppProvider,
  OutgoingMessageReceipt,
  OutgoingWhatsAppMessage,
  WhatsAppInteractiveMessage,
} from './whatsapp.types';

/**
 * High-level WhatsApp service abstraction.
 * Decouples the Nexora AI message processing layer and orchestrator from the
 * underlying transport implementation (Baileys today, Meta Cloud API in future).
 */
export class WhatsAppService {
  private readonly provider: IWhatsAppProvider;
  private readonly metaWebhookHelper: MetaCloudWhatsAppClient;
  private readonly serviceDeduplicator = new MessageDeduplicator();
  private readonly messageListeners: IncomingMessageHandler[] = [];

  constructor(provider?: IWhatsAppProvider) {
    if (provider) {
      this.provider = provider;
      this.metaWebhookHelper =
        provider instanceof MetaCloudWhatsAppClient ? provider : new MetaCloudWhatsAppClient();
    } else if ((process.env.WHATSAPP_PROVIDER || env.WHATSAPP_PROVIDER) === 'meta') {
      const meta = new MetaCloudWhatsAppClient();
      this.provider = meta;
      this.metaWebhookHelper = meta;
    } else {
      this.provider = new BaileysWhatsAppClient();
      this.metaWebhookHelper = new MetaCloudWhatsAppClient();
    }

    this.provider.onIncomingMessage(async (msg) => {
      await this.handleProviderIncomingMessage(msg);
    });
    this.provider.onDeliveryUpdate(async (update) => {
      whatsappInboxService.updateMessageStatus(update.externalMessageId, update.status);
    });
    if (this.metaWebhookHelper !== this.provider) {
      this.metaWebhookHelper.onIncomingMessage(async (msg) => {
        await this.handleProviderIncomingMessage(msg);
      });
      this.metaWebhookHelper.onDeliveryUpdate(async (update) => {
        whatsappInboxService.updateMessageStatus(update.externalMessageId, update.status);
      });
    }
  }

  public verifyMetaWebhookChallenge(mode?: string, token?: string, challenge?: string): string | null {
    return this.metaWebhookHelper.verifyWebhookChallenge(mode, token, challenge);
  }

  public verifyMetaWebhookSignature(rawBody: string, signatureHeader?: string): boolean {
    return this.metaWebhookHelper.verifyWebhookSignature(rawBody, signatureHeader);
  }

  public async ingestMetaWebhook(payload: Record<string, any>): Promise<{ processedMessages: number }> {
    return this.metaWebhookHelper.ingestWebhookPayload(payload);
  }

  public onMetaCallEvent(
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
    this.metaWebhookHelper.onCallEvent(handler);
  }

  public getProviderName(): string {
    return this.provider.providerName;
  }

  public async start(): Promise<void> {
    await this.provider.start();
  }

  public async stop(): Promise<void> {
    await this.provider.stop();
  }

  public getStatus(): ConnectionStateSnapshot {
    return this.provider.getConnectionState();
  }

  public onMessage(handler: IncomingMessageHandler): void {
    this.messageListeners.push(handler);
  }

  public onDeliveryStatus(handler: DeliveryUpdateHandler): void {
    this.provider.onDeliveryUpdate(handler);
  }

  public onConnectionStatus(handler: ConnectionUpdateHandler): void {
    this.provider.onConnectionUpdate(handler);
  }

  public async sendText(
    recipientJidOrNumber: string,
    text: string,
    quotedExternalMessageId?: string,
    senderKind: WhatsAppInboxSenderKind = 'AI',
  ): Promise<OutgoingMessageReceipt> {
    const receipt = await this.provider.sendMessage({
      recipientJidOrNumber,
      text,
      quotedExternalMessageId,
    });
    whatsappInboxService.recordOutboundMessage({
      phoneOrJid: recipientJidOrNumber,
      text,
      senderKind: senderKind === 'ADMIN' ? 'ADMIN' : 'AI',
      messageType: 'TEXT',
      externalMessageId: receipt.externalMessageId,
    });
    return receipt;
  }

  public async sendInteractive(
    recipientJidOrNumber: string,
    interactive: WhatsAppInteractiveMessage,
    quotedExternalMessageId?: string,
    senderKind: WhatsAppInboxSenderKind = 'AI',
  ): Promise<OutgoingMessageReceipt> {
    const fallbackText = renderInteractiveAsFallbackText(interactive);
    const receipt = await this.provider.sendMessage({
      recipientJidOrNumber,
      interactive,
      text: fallbackText,
      quotedExternalMessageId,
    });
    whatsappInboxService.recordOutboundMessage({
      phoneOrJid: recipientJidOrNumber,
      text: fallbackText,
      senderKind: senderKind === 'ADMIN' ? 'ADMIN' : 'AI',
      messageType: 'INTERACTIVE',
      externalMessageId: receipt.externalMessageId,
    });
    return receipt;
  }

  public async sendMedia(
    recipientJidOrNumber: string,
    media: NonNullable<OutgoingWhatsAppMessage['media']>,
    senderKind: WhatsAppInboxSenderKind = 'AI',
  ): Promise<OutgoingMessageReceipt> {
    const isDocument =
      !media.mimeType.startsWith('image/') &&
      !media.mimeType.startsWith('audio/') &&
      !media.mimeType.startsWith('video/');
    const displayFileName = isDocument
      ? formatWhatsAppFileName(media.fileName || 'Nexora Document.pdf', media.caption)
      : media.fileName;
    const receipt = await this.provider.sendMessage({
      recipientJidOrNumber,
      media,
      text: media.caption,
    });
    whatsappInboxService.recordOutboundMessage({
      phoneOrJid: recipientJidOrNumber,
      text: media.caption || displayFileName || 'Document attachment',
      senderKind: senderKind === 'ADMIN' ? 'ADMIN' : 'AI',
      messageType: media.mimeType.startsWith('image/')
        ? 'IMAGE'
        : media.mimeType.startsWith('audio/')
          ? 'AUDIO'
          : 'DOCUMENT',
      fileName: displayFileName,
      externalMessageId: receipt.externalMessageId,
    });
    return receipt;
  }

  public async setTyping(recipientJidOrNumber: string, isTyping: boolean): Promise<void> {
    await this.provider.sendTypingIndicator(recipientJidOrNumber, isTyping);
  }

  public async acknowledgeMessage(jid: string, externalMessageId: string): Promise<void> {
    await this.provider.markMessageRead(jid, externalMessageId);
  }

  private async handleProviderIncomingMessage(message: IncomingWhatsAppMessage): Promise<void> {
    if (!this.serviceDeduplicator.tryAcquire(message.externalMessageId)) {
      logger.debug(
        { externalMessageId: message.externalMessageId },
        'Duplicate message suppressed at WhatsAppService layer',
      );
      return;
    }

    const inboundText =
      message.textContent ||
      message.interactiveTitle ||
      message.interactiveId ||
      (message.media ? `[Attachment: ${message.media.fileName}]` : `[${message.messageType}]`);

    whatsappInboxService.recordInboundMessage({
      phoneOrJid: message.senderPhoneNumber || message.senderJid,
      displayName: message.pushName,
      text: inboundText,
      messageType: message.messageType,
      fileName: message.media?.fileName,
      externalMessageId: message.externalMessageId,
    });

    if (whatsappInboxService.isAiPaused(message.senderPhoneNumber || message.senderJid)) {
      logger.info(
        { phone: message.senderPhoneNumber, externalMessageId: message.externalMessageId },
        'WhatsApp AI auto-reply paused for conversation (Admin Takeover active)',
      );
      return;
    }

    await this.acknowledgeMessage(message.senderJid, message.externalMessageId);

    for (const listener of this.messageListeners) {
      await listener(message);
    }
  }
}
