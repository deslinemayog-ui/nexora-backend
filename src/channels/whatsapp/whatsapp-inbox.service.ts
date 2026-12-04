import crypto from 'crypto';
import { platformStore } from '../../modules/platform/platform.store';
import { logger } from '../../utils/logger';
import { normalizePhoneDigits } from './whatsapp-auth.service';

export type WhatsAppInboxSenderKind = 'USER' | 'AI' | 'ADMIN';
export type WhatsAppInboxMessageStatus = 'RECEIVED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

export interface WhatsAppInboxMessageRecord {
  id: string;
  phoneDigits: string;
  phoneE164: string;
  direction: 'INBOUND' | 'OUTBOUND';
  senderKind: WhatsAppInboxSenderKind;
  senderName?: string;
  messageType: string;
  text: string;
  fileName?: string;
  externalMessageId?: string;
  status: WhatsAppInboxMessageStatus;
  createdAt: string;
}

export interface WhatsAppThreadRecord {
  id: string;
  phoneDigits: string;
  phoneE164: string;
  displayName: string;
  email?: string;
  userUid?: string;
  lastMessageText: string;
  lastMessageDirection: 'INBOUND' | 'OUTBOUND';
  lastMessageSenderKind: WhatsAppInboxSenderKind;
  lastMessageAt: string;
  unreadCount: number;
  aiPaused: boolean;
  updatedAt: string;
}

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

const THREADS_COLLECTION = 'nexora_whatsapp_threads';
const MESSAGES_COLLECTION = 'nexora_whatsapp_messages';

function toFirestoreValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((v) => toFirestoreValue(v)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFirestoreFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  return fields;
}

function parseFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map((v: any) => parseFirestoreValue(v));
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = parseFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function parseFirestoreDoc(doc: { name?: string; fields?: Record<string, any> }): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = parseFirestoreValue(v);
  }
  if (!out.id && doc.name) {
    out.id = doc.name.split('/').pop() || '';
  }
  return out;
}

function formatFallbackPhoneLabel(phoneDigits: string): string {
  return phoneDigits ? `+${phoneDigits}` : '+0000000000';
}

export class WhatsAppInboxService {
  private readonly threadsByPhone = new Map<string, WhatsAppThreadRecord>();
  private readonly messagesByPhone = new Map<string, WhatsAppInboxMessageRecord[]>();
  private readonly messageByExternalId = new Map<string, WhatsAppInboxMessageRecord>();
  private hydrated = false;
  private hydrationPromise: Promise<void> | null = null;

  private isTestMode(): boolean {
    return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  }

  public clearForTests(): void {
    this.threadsByPhone.clear();
    this.messagesByPhone.clear();
    this.messageByExternalId.clear();
    this.hydrated = false;
    this.hydrationPromise = null;
  }

  private async persistDoc(collection: string, id: string, data: Record<string, any>): Promise<void> {
    if (this.isTestMode() || !id) return;
    try {
      const url = `${FIRESTORE_BASE}/${collection}/${encodeURIComponent(id)}?key=${FIREBASE_API_KEY}`;
      await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: toFirestoreFields(data) }),
        signal: AbortSignal.timeout(8000),
      });
    } catch (err) {
      logger.debug({ err, collection, id }, 'Failed to persist WhatsApp inbox record to Firestore');
    }
  }

  private async fetchCollection(collection: string): Promise<Array<Record<string, any>>> {
    if (this.isTestMode()) return [];
    const results: Array<Record<string, any>> = [];
    try {
      let pageToken = '';
      do {
        const url = `${FIRESTORE_BASE}/${collection}?pageSize=300&key=${FIREBASE_API_KEY}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) break;
        const json = (await res.json()) as {
          documents?: Array<{ name?: string; fields?: Record<string, any> }>;
          nextPageToken?: string;
        };
        for (const doc of json.documents || []) {
          results.push(parseFirestoreDoc(doc));
        }
        pageToken = json.nextPageToken || '';
      } while (pageToken);
    } catch (err) {
      logger.debug({ err, collection }, 'Failed to hydrate WhatsApp inbox collection from Firestore');
    }
    return results;
  }

  public async ensureHydrated(): Promise<void> {
    if (this.hydrated || this.isTestMode()) {
      this.hydrated = true;
      return;
    }
    if (this.hydrationPromise) return this.hydrationPromise;

    this.hydrationPromise = (async () => {
      try {
        const [remoteThreads, remoteMessages] = await Promise.all([
          this.fetchCollection(THREADS_COLLECTION),
          this.fetchCollection(MESSAGES_COLLECTION),
        ]);

        for (const raw of remoteThreads) {
          const phoneDigits = normalizePhoneDigits(raw.phoneDigits || raw.id);
          if (!phoneDigits || this.threadsByPhone.has(phoneDigits)) continue;
          this.threadsByPhone.set(phoneDigits, {
            id: phoneDigits,
            phoneDigits,
            phoneE164: raw.phoneE164 || formatFallbackPhoneLabel(phoneDigits),
            displayName: String(raw.displayName || formatFallbackPhoneLabel(phoneDigits)),
            email: raw.email ? String(raw.email) : undefined,
            userUid: raw.userUid ? String(raw.userUid) : undefined,
            lastMessageText: String(raw.lastMessageText || ''),
            lastMessageDirection: raw.lastMessageDirection === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND',
            lastMessageSenderKind:
              raw.lastMessageSenderKind === 'ADMIN'
                ? 'ADMIN'
                : raw.lastMessageSenderKind === 'AI'
                  ? 'AI'
                  : 'USER',
            lastMessageAt: String(raw.lastMessageAt || raw.updatedAt || new Date(0).toISOString()),
            unreadCount: typeof raw.unreadCount === 'number' ? raw.unreadCount : 0,
            aiPaused: Boolean(raw.aiPaused),
            updatedAt: String(raw.updatedAt || raw.lastMessageAt || new Date(0).toISOString()),
          });
        }

        for (const raw of remoteMessages) {
          const phoneDigits = normalizePhoneDigits(raw.phoneDigits);
          if (!phoneDigits || !raw.id) continue;
          const msg: WhatsAppInboxMessageRecord = {
            id: String(raw.id),
            phoneDigits,
            phoneE164: raw.phoneE164 || formatFallbackPhoneLabel(phoneDigits),
            direction: raw.direction === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND',
            senderKind:
              raw.senderKind === 'ADMIN' ? 'ADMIN' : raw.senderKind === 'AI' ? 'AI' : 'USER',
            senderName: raw.senderName ? String(raw.senderName) : undefined,
            messageType: String(raw.messageType || 'TEXT'),
            text: String(raw.text || ''),
            fileName: raw.fileName ? String(raw.fileName) : undefined,
            externalMessageId: raw.externalMessageId ? String(raw.externalMessageId) : undefined,
            status:
              raw.status === 'DELIVERED' ||
              raw.status === 'READ' ||
              raw.status === 'FAILED' ||
              raw.status === 'SENT'
                ? raw.status
                : 'RECEIVED',
            createdAt: String(raw.createdAt || new Date(0).toISOString()),
          };

          const list = this.messagesByPhone.get(phoneDigits) || [];
          if (!list.some((m) => m.id === msg.id)) {
            list.push(msg);
            this.messagesByPhone.set(phoneDigits, list);
          }
          if (msg.externalMessageId) {
            this.messageByExternalId.set(msg.externalMessageId, msg);
          }
        }

        // Seed threads for linked WhatsApp users if no messages have arrived since deployment
        for (const link of platformStore.getState().whatsappLinks || []) {
          const phoneDigits = normalizePhoneDigits(link.phoneDigits || link.id);
          if (!phoneDigits || this.threadsByPhone.has(phoneDigits)) continue;
          const ts = link.updatedAt || link.linkedAt || new Date().toISOString();
          this.threadsByPhone.set(phoneDigits, {
            id: phoneDigits,
            phoneDigits,
            phoneE164: link.phoneE164 || formatFallbackPhoneLabel(phoneDigits),
            displayName: link.displayName || link.email || formatFallbackPhoneLabel(phoneDigits),
            email: link.email,
            userUid: link.userUid,
            lastMessageText: link.isWebLinked ? 'Synced Web account' : 'Started WhatsApp session',
            lastMessageDirection: 'INBOUND',
            lastMessageSenderKind: 'USER',
            lastMessageAt: ts,
            unreadCount: 0,
            aiPaused: false,
            updatedAt: ts,
          });
        }

        for (const [phoneDigits, list] of this.messagesByPhone.entries()) {
          list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          this.messagesByPhone.set(phoneDigits, list);
        }

        this.hydrated = true;
      } finally {
        this.hydrationPromise = null;
      }
    })();

    return this.hydrationPromise;
  }

  private getOrCreateThread(phoneDigits: string, fallbackName?: string): WhatsAppThreadRecord {
    const cleanDigits = normalizePhoneDigits(phoneDigits);
    const link = platformStore
      .getState()
      .whatsappLinks.find((l) => l.phoneDigits === cleanDigits || l.id === cleanDigits);
    const existing = this.threadsByPhone.get(cleanDigits);

    if (existing) {
      if (fallbackName && !/^guest|customer|applicant|\+/i.test(fallbackName.trim())) {
        if (existing.displayName.startsWith('+') || !existing.displayName) {
          existing.displayName = fallbackName.trim();
        }
      }
      if (link?.email && !existing.email) existing.email = link.email;
      if (link?.userUid && (!existing.userUid || !existing.userUid.startsWith('wa_'))) {
        existing.userUid = link.userUid;
      }
      if (link?.displayName && existing.displayName.startsWith('+')) {
        existing.displayName = link.displayName;
      }
      return existing;
    }

    const now = new Date().toISOString();
    const initialName =
      (fallbackName && !/^guest|customer|applicant/i.test(fallbackName.trim()) ? fallbackName.trim() : '') ||
      link?.displayName ||
      link?.email ||
      formatFallbackPhoneLabel(cleanDigits);

    const created: WhatsAppThreadRecord = {
      id: cleanDigits,
      phoneDigits: cleanDigits,
      phoneE164: link?.phoneE164 || formatFallbackPhoneLabel(cleanDigits),
      displayName: initialName,
      email: link?.email,
      userUid: link?.userUid,
      lastMessageText: '',
      lastMessageDirection: 'INBOUND',
      lastMessageSenderKind: 'USER',
      lastMessageAt: now,
      unreadCount: 0,
      aiPaused: false,
      updatedAt: now,
    };
    this.threadsByPhone.set(cleanDigits, created);
    return created;
  }

  public recordInboundMessage(params: {
    phoneOrJid: string;
    displayName?: string;
    text: string;
    messageType?: string;
    fileName?: string;
    externalMessageId?: string;
  }): WhatsAppInboxMessageRecord | null {
    const phoneDigits = normalizePhoneDigits(params.phoneOrJid);
    if (!phoneDigits) return null;

    if (params.externalMessageId && this.messageByExternalId.has(params.externalMessageId)) {
      return this.messageByExternalId.get(params.externalMessageId)!;
    }

    const now = new Date().toISOString();
    const thread = this.getOrCreateThread(phoneDigits, params.displayName);
    const cleanText = String(params.text || '').trim() || (params.fileName ? `[File: ${params.fileName}]` : '[Message]');

    const record: WhatsAppInboxMessageRecord = {
      id: `wamsg-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      phoneDigits,
      phoneE164: thread.phoneE164,
      direction: 'INBOUND',
      senderKind: 'USER',
      senderName: params.displayName || thread.displayName,
      messageType: params.messageType || 'TEXT',
      text: cleanText.slice(0, 6000),
      fileName: params.fileName,
      externalMessageId: params.externalMessageId,
      status: 'RECEIVED',
      createdAt: now,
    };

    const list = this.messagesByPhone.get(phoneDigits) || [];
    list.push(record);
    if (list.length > 500) list.splice(0, list.length - 500);
    this.messagesByPhone.set(phoneDigits, list);
    if (record.externalMessageId) {
      this.messageByExternalId.set(record.externalMessageId, record);
    }

    thread.lastMessageText = cleanText.slice(0, 180);
    thread.lastMessageDirection = 'INBOUND';
    thread.lastMessageSenderKind = 'USER';
    thread.lastMessageAt = now;
    thread.unreadCount += 1;
    thread.updatedAt = now;

    void this.persistDoc(MESSAGES_COLLECTION, record.id, record);
    void this.persistDoc(THREADS_COLLECTION, thread.id, thread);
    return record;
  }

  public recordOutboundMessage(params: {
    phoneOrJid: string;
    text: string;
    senderKind: 'AI' | 'ADMIN';
    messageType?: string;
    fileName?: string;
    externalMessageId?: string;
  }): WhatsAppInboxMessageRecord | null {
    const phoneDigits = normalizePhoneDigits(params.phoneOrJid);
    if (!phoneDigits) return null;

    const now = new Date().toISOString();
    const thread = this.getOrCreateThread(phoneDigits);
    const cleanText = String(params.text || '').trim() || (params.fileName ? `[Attachment: ${params.fileName}]` : '[Message]');

    const record: WhatsAppInboxMessageRecord = {
      id: `wamsg-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      phoneDigits,
      phoneE164: thread.phoneE164,
      direction: 'OUTBOUND',
      senderKind: params.senderKind,
      senderName: params.senderKind === 'ADMIN' ? 'You (Admin)' : 'Nexora AI',
      messageType: params.messageType || 'TEXT',
      text: cleanText.slice(0, 6000),
      fileName: params.fileName,
      externalMessageId: params.externalMessageId,
      status: 'SENT',
      createdAt: now,
    };

    const list = this.messagesByPhone.get(phoneDigits) || [];
    list.push(record);
    if (list.length > 500) list.splice(0, list.length - 500);
    this.messagesByPhone.set(phoneDigits, list);
    if (record.externalMessageId) {
      this.messageByExternalId.set(record.externalMessageId, record);
    }

    thread.lastMessageText = cleanText.slice(0, 180);
    thread.lastMessageDirection = 'OUTBOUND';
    thread.lastMessageSenderKind = params.senderKind;
    thread.lastMessageAt = now;
    if (params.senderKind === 'ADMIN') {
      thread.unreadCount = 0;
    }
    thread.updatedAt = now;

    void this.persistDoc(MESSAGES_COLLECTION, record.id, record);
    void this.persistDoc(THREADS_COLLECTION, thread.id, thread);
    return record;
  }

  public updateMessageStatus(
    externalMessageId: string,
    status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED',
  ): void {
    const msg = this.messageByExternalId.get(externalMessageId);
    if (!msg) return;
    msg.status = status;
    void this.persistDoc(MESSAGES_COLLECTION, msg.id, msg);
  }

  public isAiPaused(phoneOrJid: string): boolean {
    const phoneDigits = normalizePhoneDigits(phoneOrJid);
    return Boolean(this.threadsByPhone.get(phoneDigits)?.aiPaused);
  }

  public async setAiPaused(phoneOrJid: string, aiPaused: boolean): Promise<WhatsAppThreadRecord> {
    await this.ensureHydrated();
    const phoneDigits = normalizePhoneDigits(phoneOrJid);
    const thread = this.getOrCreateThread(phoneDigits);
    thread.aiPaused = aiPaused;
    thread.updatedAt = new Date().toISOString();
    void this.persistDoc(THREADS_COLLECTION, thread.id, thread);
    return { ...thread };
  }

  public async listThreads(): Promise<WhatsAppThreadRecord[]> {
    await this.ensureHydrated();
    // Refresh email/userUid enrichment for any newly linked users
    for (const thread of this.threadsByPhone.values()) {
      const link = platformStore
        .getState()
        .whatsappLinks.find((l) => l.phoneDigits === thread.phoneDigits || l.id === thread.phoneDigits);
      if (link?.email && !thread.email) thread.email = link.email;
      if (link?.userUid && (!thread.userUid || !thread.userUid.startsWith('wa_'))) {
        thread.userUid = link.userUid;
      }
      if (link?.displayName && thread.displayName.startsWith('+')) {
        thread.displayName = link.displayName;
      }
    }

    return Array.from(this.threadsByPhone.values())
      .map((t) => ({ ...t }))
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
  }

  public async getThreadMessages(
    phoneOrJid: string,
    limit = 150,
    markRead = true,
  ): Promise<{ thread: WhatsAppThreadRecord; messages: WhatsAppInboxMessageRecord[] }> {
    await this.ensureHydrated();
    const phoneDigits = normalizePhoneDigits(phoneOrJid);
    const thread = this.getOrCreateThread(phoneDigits);

    if (markRead && thread.unreadCount > 0) {
      thread.unreadCount = 0;
      thread.updatedAt = new Date().toISOString();
      void this.persistDoc(THREADS_COLLECTION, thread.id, thread);
    }

    const all = this.messagesByPhone.get(phoneDigits) || [];
    const sliced = all.slice(-Math.max(1, Math.min(300, limit))).map((m) => ({ ...m }));
    return {
      thread: { ...thread },
      messages: sliced,
    };
  }
}

export const whatsappInboxService = new WhatsAppInboxService();
