import crypto from 'crypto';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import type { SendMailOptions as NodemailerSendMailOptions } from 'nodemailer';
import { encryptBufferForTenant, decryptBufferForTenant } from '../utils/crypto';
import { logger } from '../utils/logger';
import { getPublicWebBaseUrl } from '../channels/whatsapp/whatsapp-auth.service';

export type ClientEmailProvider = 'CUSTOM_SMTP' | 'GMAIL_OAUTH' | 'OUTLOOK_OAUTH';

export interface ClientEmailSecrets {
  smtpPass?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAtMs?: number;
}

export interface ClientEmailSenderRecord {
  ownerKey: string; // userUid or customerId
  userUid?: string;
  customerId?: string;
  provider: ClientEmailProvider;
  email: string;
  displayName?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  encryptedSecretsHex: string;
  ivHex: string;
  authTagHex: string;
  verified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublicClientEmailConfig {
  connected: boolean;
  provider?: ClientEmailProvider;
  email?: string;
  displayName?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  verified?: boolean;
  updatedAt?: string;
  oauthCapabilities: {
    google: boolean;
    microsoft: boolean;
  };
}

const FIRESTORE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
const FIRESTORE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
const FIRESTORE_COLLECTION = 'nexora_client_email_senders';

function sanitizeDocId(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
}

function getOAuthStateSecret(): string {
  return (
    process.env.ADMIN_API_KEY ||
    process.env.ENCRYPTION_KEY_HEX ||
    'nexora_oauth_state_secret_2026'
  );
}

export function getGoogleOAuthConfig(): { clientId: string; clientSecret: string } | null {
  const clientId = (
    process.env.GOOGLE_OAUTH_CLIENT_ID ||
    process.env.GMAIL_OAUTH_CLIENT_ID ||
    ''
  ).trim();
  const clientSecret = (
    process.env.GOOGLE_OAUTH_CLIENT_SECRET ||
    process.env.GMAIL_OAUTH_CLIENT_SECRET ||
    ''
  ).trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function getMicrosoftOAuthConfig(): { clientId: string; clientSecret: string } | null {
  const clientId = (
    process.env.MICROSOFT_OAUTH_CLIENT_ID ||
    process.env.AZURE_AD_CLIENT_ID ||
    ''
  ).trim();
  const clientSecret = (
    process.env.MICROSOFT_OAUTH_CLIENT_SECRET ||
    process.env.AZURE_AD_CLIENT_SECRET ||
    ''
  ).trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function signOAuthState(payload: {
  userUid: string;
  customerId?: string;
  provider: 'google' | 'microsoft';
  returnUrl?: string;
}): string {
  const body = {
    ...payload,
    exp: Date.now() + 15 * 60 * 1000,
  };
  const data = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getOAuthStateSecret())
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

export function verifyOAuthState(state: string): {
  userUid: string;
  customerId?: string;
  provider: 'google' | 'microsoft';
  returnUrl?: string;
} | null {
  const [data, sig] = String(state || '').split('.');
  if (!data || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getOAuthStateSecret())
    .update(data)
    .digest('base64url');
  if (sig !== expectedSig) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed?.userUid || Date.now() > Number(parsed.exp || 0)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function toFirestoreFields(rec: ClientEmailSenderRecord): Record<string, any> {
  const fields: Record<string, any> = {
    ownerKey: { stringValue: rec.ownerKey },
    provider: { stringValue: rec.provider },
    email: { stringValue: rec.email },
    encryptedSecretsHex: { stringValue: rec.encryptedSecretsHex },
    ivHex: { stringValue: rec.ivHex },
    authTagHex: { stringValue: rec.authTagHex },
    verified: { booleanValue: rec.verified },
    createdAt: { stringValue: rec.createdAt },
    updatedAt: { stringValue: rec.updatedAt },
  };
  if (rec.userUid) fields.userUid = { stringValue: rec.userUid };
  if (rec.customerId) fields.customerId = { stringValue: rec.customerId };
  if (rec.displayName) fields.displayName = { stringValue: rec.displayName };
  if (rec.smtpHost) fields.smtpHost = { stringValue: rec.smtpHost };
  if (typeof rec.smtpPort === 'number') fields.smtpPort = { integerValue: String(rec.smtpPort) };
  if (typeof rec.smtpSecure === 'boolean') fields.smtpSecure = { booleanValue: rec.smtpSecure };
  if (rec.smtpUser) fields.smtpUser = { stringValue: rec.smtpUser };
  return fields;
}

function fromFirestoreDoc(doc: any): ClientEmailSenderRecord | null {
  const f = doc?.fields;
  if (!f?.ownerKey?.stringValue || !f?.email?.stringValue || !f?.encryptedSecretsHex?.stringValue) {
    return null;
  }
  return {
    ownerKey: f.ownerKey.stringValue,
    userUid: f.userUid?.stringValue || undefined,
    customerId: f.customerId?.stringValue || undefined,
    provider: (f.provider?.stringValue || 'CUSTOM_SMTP') as ClientEmailProvider,
    email: f.email.stringValue,
    displayName: f.displayName?.stringValue || undefined,
    smtpHost: f.smtpHost?.stringValue || undefined,
    smtpPort: f.smtpPort?.integerValue ? Number(f.smtpPort.integerValue) : undefined,
    smtpSecure: typeof f.smtpSecure?.booleanValue === 'boolean' ? f.smtpSecure.booleanValue : undefined,
    smtpUser: f.smtpUser?.stringValue || undefined,
    encryptedSecretsHex: f.encryptedSecretsHex.stringValue,
    ivHex: f.ivHex?.stringValue || '',
    authTagHex: f.authTagHex?.stringValue || '',
    verified: Boolean(f.verified?.booleanValue),
    createdAt: f.createdAt?.stringValue || new Date().toISOString(),
    updatedAt: f.updatedAt?.stringValue || new Date().toISOString(),
  };
}

class ClientEmailSenderService {
  private readonly recordsByKey = new Map<string, ClientEmailSenderRecord>();

  private encryptSecrets(ownerKey: string, secrets: ClientEmailSecrets): {
    encryptedSecretsHex: string;
    ivHex: string;
    authTagHex: string;
  } {
    const payload = encryptBufferForTenant(Buffer.from(JSON.stringify(secrets), 'utf8'), ownerKey);
    return {
      encryptedSecretsHex: payload.ciphertext.toString('hex'),
      ivHex: payload.ivHex,
      authTagHex: payload.authTagHex,
    };
  }

  private decryptSecrets(rec: ClientEmailSenderRecord): ClientEmailSecrets {
    const buf = decryptBufferForTenant(
      Buffer.from(rec.encryptedSecretsHex, 'hex'),
      rec.ownerKey,
      rec.ivHex,
      rec.authTagHex,
    );
    return JSON.parse(buf.toString('utf8')) as ClientEmailSecrets;
  }

  private async persistToFirestore(rec: ClientEmailSenderRecord): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    const keysToSave = Array.from(new Set([rec.ownerKey, rec.userUid, rec.customerId].filter(Boolean))) as string[];
    for (const key of keysToSave) {
      const docId = sanitizeDocId(key);
      const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/${FIRESTORE_COLLECTION}/${encodeURIComponent(docId)}?key=${FIRESTORE_API_KEY}`;
      await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: toFirestoreFields(rec) }),
        signal: AbortSignal.timeout(6000),
      }).catch((err) => {
        logger.debug({ err, docId }, 'Failed to persist client email sender to Firestore');
      });
    }
  }

  private async loadFromFirestore(key: string): Promise<ClientEmailSenderRecord | null> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return null;
    const docId = sanitizeDocId(key);
    const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/${FIRESTORE_COLLECTION}/${encodeURIComponent(docId)}?key=${FIRESTORE_API_KEY}`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const json = await res.json();
      return fromFirestoreDoc(json);
    } catch {
      return null;
    }
  }

  public async getRecord(params: {
    userUid?: string;
    customerId?: string;
  }): Promise<ClientEmailSenderRecord | null> {
    const keys = [params.userUid, params.customerId]
      .map((k) => String(k || '').trim())
      .filter(Boolean);

    for (const k of keys) {
      const cached = this.recordsByKey.get(k);
      if (cached) return cached;
    }

    for (const k of keys) {
      const loaded = await this.loadFromFirestore(k);
      if (loaded) {
        this.recordsByKey.set(k, loaded);
        if (loaded.userUid) this.recordsByKey.set(loaded.userUid, loaded);
        if (loaded.customerId) this.recordsByKey.set(loaded.customerId, loaded);
        return loaded;
      }
    }

    return null;
  }

  public async getPublicConfig(params: {
    userUid?: string;
    customerId?: string;
  }): Promise<PublicClientEmailConfig> {
    const rec = await this.getRecord(params);
    const oauthCapabilities = {
      google: Boolean(getGoogleOAuthConfig()),
      microsoft: Boolean(getMicrosoftOAuthConfig()),
    };
    if (!rec) {
      return { connected: false, oauthCapabilities };
    }
    return {
      connected: true,
      provider: rec.provider,
      email: rec.email,
      displayName: rec.displayName,
      smtpHost: rec.smtpHost,
      smtpPort: rec.smtpPort,
      smtpSecure: rec.smtpSecure,
      smtpUser: rec.smtpUser,
      verified: rec.verified,
      updatedAt: rec.updatedAt,
      oauthCapabilities,
    };
  }

  public async saveCustomSmtp(params: {
    userUid: string;
    customerId?: string;
    email: string;
    displayName?: string;
    smtpHost: string;
    smtpPort: number;
    smtpSecure?: boolean;
    smtpUser: string;
    smtpPass: string;
    verifyConnection?: boolean;
  }): Promise<ClientEmailSenderRecord> {
    const ownerKey = params.userUid.trim();
    const port = Number(params.smtpPort || 465);
    const secure = typeof params.smtpSecure === 'boolean' ? params.smtpSecure : port === 465;

    if (params.verifyConnection !== false && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      const transporter = nodemailer.createTransport({
        host: params.smtpHost.trim(),
        port,
        secure,
        auth: {
          user: params.smtpUser.trim(),
          pass: params.smtpPass,
        },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
      });
      await transporter.verify();
    }

    const now = new Date().toISOString();
    const enc = this.encryptSecrets(ownerKey, { smtpPass: params.smtpPass });
    const rec: ClientEmailSenderRecord = {
      ownerKey,
      userUid: ownerKey,
      customerId: params.customerId?.trim() || undefined,
      provider: 'CUSTOM_SMTP',
      email: params.email.trim(),
      displayName: params.displayName?.trim() || undefined,
      smtpHost: params.smtpHost.trim(),
      smtpPort: port,
      smtpSecure: secure,
      smtpUser: params.smtpUser.trim(),
      ...enc,
      verified: true,
      createdAt: now,
      updatedAt: now,
    };

    this.recordsByKey.set(ownerKey, rec);
    if (rec.customerId) this.recordsByKey.set(rec.customerId, rec);
    await this.persistToFirestore(rec);
    return rec;
  }

  public async saveOAuthTokens(params: {
    userUid: string;
    customerId?: string;
    provider: 'GMAIL_OAUTH' | 'OUTLOOK_OAUTH';
    email: string;
    displayName?: string;
    accessToken: string;
    refreshToken?: string;
    expiresInSeconds?: number;
  }): Promise<ClientEmailSenderRecord> {
    const ownerKey = params.userUid.trim();
    const existing = await this.getRecord({ userUid: ownerKey, customerId: params.customerId });
    let prevRefreshToken: string | undefined;
    if (existing) {
      try {
        prevRefreshToken = this.decryptSecrets(existing).refreshToken;
      } catch {
        prevRefreshToken = undefined;
      }
    }

    const now = new Date().toISOString();
    const enc = this.encryptSecrets(ownerKey, {
      accessToken: params.accessToken,
      refreshToken: params.refreshToken || prevRefreshToken,
      tokenExpiresAtMs: Date.now() + Math.max(60, (params.expiresInSeconds || 3600) - 60) * 1000,
    });

    const rec: ClientEmailSenderRecord = {
      ownerKey,
      userUid: ownerKey,
      customerId: params.customerId?.trim() || existing?.customerId,
      provider: params.provider,
      email: params.email.trim(),
      displayName: params.displayName?.trim() || existing?.displayName,
      ...enc,
      verified: true,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    this.recordsByKey.set(ownerKey, rec);
    if (rec.customerId) this.recordsByKey.set(rec.customerId, rec);
    await this.persistToFirestore(rec);
    return rec;
  }

  public async disconnect(params: { userUid?: string; customerId?: string }): Promise<boolean> {
    const rec = await this.getRecord(params);
    const keys = Array.from(
      new Set([params.userUid, params.customerId, rec?.ownerKey, rec?.userUid, rec?.customerId].filter(Boolean)),
    ) as string[];

    for (const k of keys) {
      this.recordsByKey.delete(k);
      if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
        const docId = sanitizeDocId(k);
        const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/${FIRESTORE_COLLECTION}/${encodeURIComponent(docId)}?key=${FIRESTORE_API_KEY}`;
        await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(5000) }).catch(() => undefined);
      }
    }
    return Boolean(rec);
  }

  private async ensureFreshAccessToken(rec: ClientEmailSenderRecord): Promise<string> {
    const secrets = this.decryptSecrets(rec);
    if (
      secrets.accessToken &&
      secrets.tokenExpiresAtMs &&
      Date.now() < secrets.tokenExpiresAtMs
    ) {
      return secrets.accessToken;
    }

    if (!secrets.refreshToken) {
      if (secrets.accessToken) return secrets.accessToken;
      throw new Error(`OAuth refresh token missing for ${rec.email}. Please reconnect your email.`);
    }

    if (rec.provider === 'GMAIL_OAUTH') {
      const cfg = getGoogleOAuthConfig();
      if (!cfg) throw new Error('Google OAuth client credentials are not configured on server.');
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          refresh_token: secrets.refreshToken,
          grant_type: 'refresh_token',
        }),
        signal: AbortSignal.timeout(10000),
      });
      const data = (await res.json()) as any;
      if (!res.ok || !data.access_token) {
        throw new Error(data.error_description || data.error || 'Failed to refresh Gmail access token');
      }
      await this.saveOAuthTokens({
        userUid: rec.userUid || rec.ownerKey,
        customerId: rec.customerId,
        provider: 'GMAIL_OAUTH',
        email: rec.email,
        displayName: rec.displayName,
        accessToken: data.access_token,
        refreshToken: secrets.refreshToken,
        expiresInSeconds: Number(data.expires_in || 3600),
      });
      return data.access_token;
    }

    if (rec.provider === 'OUTLOOK_OAUTH') {
      const cfg = getMicrosoftOAuthConfig();
      if (!cfg) throw new Error('Microsoft OAuth client credentials are not configured on server.');
      const res = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          refresh_token: secrets.refreshToken,
          grant_type: 'refresh_token',
          scope: 'offline_access Mail.Send User.Read',
        }),
        signal: AbortSignal.timeout(10000),
      });
      const data = (await res.json()) as any;
      if (!res.ok || !data.access_token) {
        throw new Error(data.error_description || data.error || 'Failed to refresh Outlook access token');
      }
      await this.saveOAuthTokens({
        userUid: rec.userUid || rec.ownerKey,
        customerId: rec.customerId,
        provider: 'OUTLOOK_OAUTH',
        email: rec.email,
        displayName: rec.displayName,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || secrets.refreshToken,
        expiresInSeconds: Number(data.expires_in || 3600),
      });
      return data.access_token;
    }

    throw new Error(`Unsupported OAuth provider: ${rec.provider}`);
  }

  public async trySendWithClientSender(params: {
    userUid?: string;
    customerId?: string;
    to: string;
    subject: string;
    html: string;
    replyTo?: string;
    inReplyTo?: string;
    references?: string | string[];
    fromName?: string;
    attachments?: NodemailerSendMailOptions['attachments'];
  }): Promise<{
    handled: boolean;
    to: string;
    fromEmail?: string;
    status: string;
    messageId?: string;
    response?: string;
  }> {
    const rec = await this.getRecord({
      userUid: params.userUid,
      customerId: params.customerId,
    });
    if (!rec) {
      return { handled: false, to: params.to, status: 'SKIPPED' };
    }

    const senderDisplayName = params.fromName || rec.displayName;
    const fromHeader = senderDisplayName
      ? `"${senderDisplayName.replace(/"/g, '')}" <${rec.email}>`
      : rec.email;
    const resolvedReplyTo = params.replyTo || rec.email;

    if (rec.provider === 'CUSTOM_SMTP') {
      const secrets = this.decryptSecrets(rec);
      const transporter = nodemailer.createTransport({
        host: rec.smtpHost || 'smtp.gmail.com',
        port: rec.smtpPort || 465,
        secure: typeof rec.smtpSecure === 'boolean' ? rec.smtpSecure : (rec.smtpPort || 465) === 465,
        auth: {
          user: rec.smtpUser || rec.email,
          pass: secrets.smtpPass || '',
        },
        connectionTimeout: 12000,
        greetingTimeout: 12000,
      });

      const info = await transporter.sendMail({
        from: fromHeader,
        to: params.to,
        subject: params.subject,
        html: params.html,
        replyTo: resolvedReplyTo,
        ...(params.inReplyTo ? { inReplyTo: params.inReplyTo } : {}),
        ...(params.references && params.references.length > 0 ? { references: params.references } : {}),
        ...(params.attachments && params.attachments.length > 0 ? { attachments: params.attachments } : {}),
      });

      logger.info(
        { to: params.to, from: rec.email, provider: 'CUSTOM_SMTP', messageId: info.messageId },
        'Email sent via client Custom SMTP',
      );

      return {
        handled: true,
        to: params.to,
        fromEmail: rec.email,
        status: 'SENT',
        messageId: info.messageId,
        response: info.response,
      };
    }

    if (rec.provider === 'GMAIL_OAUTH') {
      const accessToken = await this.ensureFreshAccessToken(rec);
      const composer = new MailComposer({
        from: fromHeader,
        to: params.to,
        subject: params.subject,
        html: params.html,
        replyTo: resolvedReplyTo,
        ...(params.inReplyTo ? { inReplyTo: params.inReplyTo } : {}),
        ...(params.references && params.references.length > 0 ? { references: params.references } : {}),
        ...(params.attachments && params.attachments.length > 0 ? { attachments: params.attachments } : {}),
      });
      const rawMime = await new Promise<Buffer>((resolve, reject) => {
        composer.compile().build((err, message) => (err ? reject(err) : resolve(message)));
      });
      const encoded = rawMime
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');

      const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: encoded }),
        signal: AbortSignal.timeout(15000),
      });
      const data = (await res.json().catch(() => ({}))) as any;
      if (!res.ok) {
        throw new Error(data?.error?.message || `Gmail send HTTP ${res.status}`);
      }
      logger.info(
        { to: params.to, from: rec.email, provider: 'GMAIL_OAUTH', messageId: data.id },
        'Email sent via client Gmail OAuth',
      );
      return {
        handled: true,
        to: params.to,
        fromEmail: rec.email,
        status: 'SENT',
        messageId: data.id,
        response: '250 OK (Gmail API)',
      };
    }

    if (rec.provider === 'OUTLOOK_OAUTH') {
      const accessToken = await this.ensureFreshAccessToken(rec);
      const graphAttachments: Array<{
        '@odata.type': string;
        name: string;
        contentType: string;
        contentBytes: string;
      }> = [];
      for (const att of params.attachments || []) {
        if (!att) continue;
        let buf: Buffer | null = null;
        if (att.content && Buffer.isBuffer(att.content)) {
          buf = att.content;
        } else if (typeof att.path === 'string' && att.path) {
          const fs = await import('fs/promises');
          buf = await fs.readFile(att.path).catch(() => null);
        }
        if (buf) {
          graphAttachments.push({
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: att.filename || 'attachment.pdf',
            contentType: att.contentType || 'application/pdf',
            contentBytes: buf.toString('base64'),
          });
        }
      }

      const res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            subject: params.subject,
            body: { contentType: 'HTML', content: params.html },
            toRecipients: [{ emailAddress: { address: params.to } }],
            replyTo: [{ emailAddress: { address: resolvedReplyTo } }],
            ...(graphAttachments.length > 0 ? { attachments: graphAttachments } : {}),
          },
          saveToSentItems: true,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Outlook send HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }
      logger.info(
        { to: params.to, from: rec.email, provider: 'OUTLOOK_OAUTH' },
        'Email sent via client Outlook OAuth',
      );
      return {
        handled: true,
        to: params.to,
        fromEmail: rec.email,
        status: 'SENT',
        messageId: `graph-${crypto.randomUUID().slice(0, 12)}`,
        response: '250 OK (Microsoft Graph)',
      };
    }

    return { handled: false, to: params.to, status: 'SKIPPED' };
  }

  public getConnectPageUrl(userUid: string): string {
    return `${getPublicWebBaseUrl()}/app?view=email-sender&uid=${encodeURIComponent(userUid)}`;
  }
}

export const clientEmailSenderService = new ClientEmailSenderService();
