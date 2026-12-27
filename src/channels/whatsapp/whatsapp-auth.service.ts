import crypto from 'crypto';
import { platformStore, type WhatsAppAccountLinkRecord } from '../../modules/platform/platform.store';
import { sendMail } from '../../tools/email.service';
import { logger } from '../../utils/logger';
import type { NexoraRepository } from '../../database/repository';

export interface ResolvedWhatsAppIdentity {
  phoneDigits: string;
  phoneE164: string;
  userUid: string;
  isWebLinked: boolean;
  email?: string;
  displayName?: string;
  preferredAgent?: string;
}

interface PendingWebCode {
  code: string;
  userUid: string;
  email?: string;
  displayName?: string;
  expiresAtMs: number;
}

interface PendingMagicToken {
  token: string;
  phoneDigits: string;
  phoneE164: string;
  expiresAtMs: number;
}

interface PendingEmailOtp {
  phoneDigits: string;
  phoneE164: string;
  email: string;
  otp: string;
  expiresAtMs: number;
}

const TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

export function normalizePhoneDigits(phoneOrJid: string): string {
  const withoutDomain = String(phoneOrJid || '').split('@')[0];
  return withoutDomain.replace(/\D/g, '');
}

export function getPublicWebBaseUrl(): string {
  return (
    process.env.PUBLIC_WEB_URL ||
    process.env.FRONTEND_URL ||
    'https://nexora.empirelabs.digital'
  ).replace(/\/+$/, '');
}

export class WhatsAppAuthService {
  private readonly pendingWebCodes = new Map<string, PendingWebCode>();
  private readonly pendingMagicTokens = new Map<string, PendingMagicToken>();
  private readonly pendingEmailOtps = new Map<string, PendingEmailOtp>();
  private readonly claimedStarterPhones = new Set<string>();

  private cleanupExpired(): void {
    const now = Date.now();
    for (const [k, v] of this.pendingWebCodes.entries()) {
      if (v.expiresAtMs <= now) this.pendingWebCodes.delete(k);
    }
    for (const [k, v] of this.pendingMagicTokens.entries()) {
      if (v.expiresAtMs <= now) this.pendingMagicTokens.delete(k);
    }
    for (const [k, v] of this.pendingEmailOtps.entries()) {
      if (v.expiresAtMs <= now) this.pendingEmailOtps.delete(k);
    }
  }

  /**
   * Resolves the unified Nexora identity for a WhatsApp phone number.
   * - If linked to a Firebase Web account, returns that exact Firebase UID (shared wallet, docs, Pitch Rooms).
   * - Otherwise provisions/returns a persistent instant-start account (`wa_<digits>`) so users can start in 10 seconds.
   */
  public resolveIdentity(phoneOrJid: string, fallbackDisplayName?: string): ResolvedWhatsAppIdentity {
    const phoneDigits = normalizePhoneDigits(phoneOrJid);
    const phoneE164 = phoneDigits ? `+${phoneDigits}` : '+0000000000';
    const state = platformStore.getState();
    const existing = state.whatsappLinks.find((l) => l.phoneDigits === phoneDigits || l.id === phoneDigits);

    if (existing) {
      if (fallbackDisplayName && !existing.displayName && !/^guest|customer|applicant/i.test(fallbackDisplayName)) {
        existing.displayName = fallbackDisplayName.trim();
        existing.updatedAt = new Date().toISOString();
        platformStore.save();
      }
      return {
        phoneDigits,
        phoneE164: existing.phoneE164 || phoneE164,
        userUid: existing.userUid,
        isWebLinked: Boolean(existing.isWebLinked),
        email: existing.email,
        displayName: existing.displayName || fallbackDisplayName,
        preferredAgent: existing.preferredAgent,
      };
    }

    const now = new Date().toISOString();
    const instantUid = `wa_${phoneDigits || crypto.randomBytes(4).toString('hex')}`;
    const record: WhatsAppAccountLinkRecord = {
      id: phoneDigits || instantUid,
      phoneDigits,
      phoneE164,
      userUid: instantUid,
      isWebLinked: false,
      displayName:
        fallbackDisplayName && !/^guest|customer|applicant/i.test(fallbackDisplayName)
          ? fallbackDisplayName.trim()
          : undefined,
      linkedAt: now,
      updatedAt: now,
    };
    state.whatsappLinks.unshift(record);
    platformStore.save();

    return {
      phoneDigits,
      phoneE164,
      userUid: record.userUid,
      isWebLinked: false,
      email: record.email,
      displayName: record.displayName,
    };
  }

  public updateProfileForPhone(
    phoneOrJid: string,
    patch: { email?: string; displayName?: string; preferredAgent?: string },
  ): ResolvedWhatsAppIdentity {
    const id = this.resolveIdentity(phoneOrJid, patch.displayName);
    const state = platformStore.getState();
    const record = state.whatsappLinks.find((l) => l.phoneDigits === id.phoneDigits || l.id === id.phoneDigits);
    if (record) {
      if (patch.email && patch.email.includes('@')) record.email = patch.email.trim().toLowerCase();
      if (patch.displayName && patch.displayName.trim().length >= 2) record.displayName = patch.displayName.trim();
      if (patch.preferredAgent !== undefined) record.preferredAgent = patch.preferredAgent || undefined;
      record.updatedAt = new Date().toISOString();
      platformStore.save();
    }
    return this.resolveIdentity(phoneOrJid);
  }

  public bindPhoneToWebAccount(params: {
    phoneOrJid: string;
    userUid: string;
    email?: string;
    displayName?: string;
  }): ResolvedWhatsAppIdentity {
    const phoneDigits = normalizePhoneDigits(params.phoneOrJid);
    const phoneE164 = `+${phoneDigits}`;
    const state = platformStore.getState();
    const now = new Date().toISOString();

    const prevRecord = state.whatsappLinks.find((l) => l.phoneDigits === phoneDigits || l.id === phoneDigits);
    const oldInstantUid = prevRecord && !prevRecord.isWebLinked ? prevRecord.userUid : null;

    // Migrate any instant-start supporting docs or Pitch Rooms created before linking into the linked Firebase UID!
    if (oldInstantUid && oldInstantUid !== params.userUid) {
      for (const doc of state.supportingDocuments) {
        if (doc.userUid === oldInstantUid) doc.userUid = params.userUid;
      }
      for (const room of state.pitchRooms) {
        if (room.userUid === oldInstantUid) room.userUid = params.userUid;
      }
    }

    if (prevRecord) {
      prevRecord.userUid = params.userUid;
      prevRecord.isWebLinked = true;
      if (params.email) prevRecord.email = params.email.trim().toLowerCase();
      if (params.displayName) prevRecord.displayName = params.displayName.trim();
      prevRecord.updatedAt = now;
    } else {
      state.whatsappLinks.unshift({
        id: phoneDigits,
        phoneDigits,
        phoneE164,
        userUid: params.userUid,
        isWebLinked: true,
        email: params.email?.trim().toLowerCase(),
        displayName: params.displayName?.trim(),
        linkedAt: now,
        updatedAt: now,
      });
    }

    platformStore.save();
    return this.resolveIdentity(phoneDigits);
  }

  public unlinkPhoneForUser(userUid: string): boolean {
    const state = platformStore.getState();
    const before = state.whatsappLinks.length;
    state.whatsappLinks = state.whatsappLinks.filter((l) => l.userUid !== userUid);
    if (state.whatsappLinks.length !== before) {
      platformStore.save();
      return true;
    }
    return false;
  }

  public findLinkByUserUid(userUid: string): WhatsAppAccountLinkRecord | undefined {
    if (!userUid || userUid === 'guest-user') return undefined;
    return platformStore.getState().whatsappLinks.find((l) => l.userUid === userUid && l.isWebLinked);
  }

  /**
   * Path D (Web -> WhatsApp): Logged-in Web user creates a short code ("NX-4829")
   * + 1-tap wa.me deep link to send from their WhatsApp.
   */
  public createWebLinkCode(params: {
    userUid: string;
    email?: string;
    displayName?: string;
    businessNumber?: string;
  }): { code: string; expiresAt: string; waMeUrl: string } {
    this.cleanupExpired();
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    const code = `NX-${rand}`;
    const expiresAtMs = Date.now() + TOKEN_TTL_MS;
    this.pendingWebCodes.set(code, {
      code,
      userUid: params.userUid,
      email: params.email,
      displayName: params.displayName,
      expiresAtMs,
    });

    const bizDigits = normalizePhoneDigits(
      params.businessNumber || process.env.WHATSAPP_BUSINESS_NUMBER || '',
    );
    const encodedText = encodeURIComponent(`LINK ${code}`);
    const waMeUrl = bizDigits
      ? `https://wa.me/${bizDigits}?text=${encodedText}`
      : `https://wa.me/?text=${encodedText}`;

    return {
      code,
      expiresAt: new Date(expiresAtMs).toISOString(),
      waMeUrl,
    };
  }

  /**
   * Redeems a `LINK NX-XXXXXX` code sent from WhatsApp.
   */
  public redeemWebLinkCode(
    phoneOrJid: string,
    rawCode: string,
  ): { ok: true; identity: ResolvedWhatsAppIdentity } | { ok: false; error: string } {
    this.cleanupExpired();
    const code = rawCode.trim().toUpperCase();
    const entry = this.pendingWebCodes.get(code);
    if (!entry || entry.expiresAtMs <= Date.now()) {
      return {
        ok: false,
        error: 'That link code is invalid or expired. Generate a fresh code from your Nexora Web App or type LOGIN for a 1-tap link.',
      };
    }

    this.pendingWebCodes.delete(code);
    const identity = this.bindPhoneToWebAccount({
      phoneOrJid,
      userUid: entry.userUid,
      email: entry.email,
      displayName: entry.displayName,
    });
    return { ok: true, identity };
  }

  /**
   * Path B (WhatsApp -> Web Magic Link): User texts `LOGIN` on WhatsApp -> gets a 1-tap Web link.
   */
  public createMagicLoginLink(phoneOrJid: string): {
    token: string;
    url: string;
    expiresAt: string;
  } {
    this.cleanupExpired();
    const phoneDigits = normalizePhoneDigits(phoneOrJid);
    const phoneE164 = `+${phoneDigits}`;
    const token = crypto.randomBytes(18).toString('base64url');
    const expiresAtMs = Date.now() + TOKEN_TTL_MS;
    this.pendingMagicTokens.set(token, {
      token,
      phoneDigits,
      phoneE164,
      expiresAtMs,
    });

    const url = `${getPublicWebBaseUrl()}/app?waLink=${encodeURIComponent(token)}`;
    return {
      token,
      url,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  /**
   * Called by the Web App after Firebase Sign-In when `?waLink=<token>` is present.
   */
  public completeMagicLoginLink(params: {
    token: string;
    userUid: string;
    email?: string;
    displayName?: string;
  }): { ok: true; identity: ResolvedWhatsAppIdentity } | { ok: false; error: string } {
    this.cleanupExpired();
    const entry = this.pendingMagicTokens.get(params.token.trim());
    if (!entry || entry.expiresAtMs <= Date.now()) {
      return {
        ok: false,
        error: 'This WhatsApp login link has expired. Type LOGIN on WhatsApp to generate a fresh link.',
      };
    }

    this.pendingMagicTokens.delete(entry.token);
    const identity = this.bindPhoneToWebAccount({
      phoneOrJid: entry.phoneDigits,
      userUid: params.userUid,
      email: params.email,
      displayName: params.displayName,
    });
    return { ok: true, identity };
  }

  /**
   * Path C (Zero-Browser Email OTP inside WhatsApp):
   * User texts `LOGIN you@email.com` -> receives a 6-digit code via email -> replies `VERIFY 123456`.
   */
  public async requestEmailOtp(
    phoneOrJid: string,
    email: string,
  ): Promise<{ ok: boolean; email: string; devCode?: string; error?: string }> {
    this.cleanupExpired();
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return { ok: false, email: cleanEmail, error: 'Please provide a valid email address (e.g. LOGIN you@gmail.com).' };
    }

    const phoneDigits = normalizePhoneDigits(phoneOrJid);
    const phoneE164 = `+${phoneDigits}`;
    const otp = String(Math.floor(100000 + Math.random() * 900000));
    const expiresAtMs = Date.now() + TOKEN_TTL_MS;

    this.pendingEmailOtps.set(phoneDigits, {
      phoneDigits,
      phoneE164,
      email: cleanEmail,
      otp,
      expiresAtMs,
    });

    if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
      return { ok: true, email: cleanEmail, devCode: otp };
    }

    try {
      await sendMail({
        to: cleanEmail,
        subject: `Your Nexora AI WhatsApp Verification Code: ${otp}`,
        html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0b1220;color:#f1f5f9;border-radius:14px;">
          <h2 style="margin:0 0 12px;color:#38bdf8;">Nexora AI WhatsApp Login</h2>
          <p style="color:#cbd5e1;font-size:14px;">Use this 6-digit code to verify your email and sync your WhatsApp account:</p>
          <div style="font-size:32px;font-weight:800;letter-spacing:6px;padding:14px 20px;background:#111827;border:1px solid #38bdf8;border-radius:10px;text-align:center;color:#34d399;margin:18px 0;">${otp}</div>
          <p style="color:#94a3b8;font-size:13px;">Reply on WhatsApp with: <strong style="color:#fff;">VERIFY ${otp}</strong></p>
          <p style="color:#64748b;font-size:11px;margin-top:18px;">Expires in 10 minutes • Nexora AI Autonomous Workforce</p>
        </div>`,
      });
      return { ok: true, email: cleanEmail };
    } catch (err) {
      logger.warn({ err, email: cleanEmail }, 'Failed to email WhatsApp OTP');
      return {
        ok: false,
        email: cleanEmail,
        error: 'Could not send verification email right now. Please type LOGIN to use the 1-tap Web login link instead.',
      };
    }
  }

  /**
   * Looks up an existing Firebase UID by email in Firestore `users` or `platformStore` so Email OTP
   * seamlessly reconnects existing web users without needing a browser!
   */
  private async findExistingUserUidByEmail(email: string): Promise<{ userUid?: string; displayName?: string }> {
    const clean = email.trim().toLowerCase();
    const state = platformStore.getState();

    const fromPitchRoom = state.pitchRooms.find(
      (r) => r.founderEmail && r.founderEmail.trim().toLowerCase() === clean && r.userUid && !r.userUid.startsWith('wa_'),
    );
    if (fromPitchRoom) {
      return { userUid: fromPitchRoom.userUid, displayName: fromPitchRoom.founderName };
    }

    if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
      return {};
    }

    try {
      const res = await fetch(`${FIRESTORE_BASE}/users?pageSize=200&key=${FIREBASE_API_KEY}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return {};
      const json = (await res.json()) as {
        documents?: Array<{ name?: string; fields?: Record<string, { stringValue?: string }> }>;
      };
      for (const doc of json.documents || []) {
        const docEmail = doc.fields?.email?.stringValue?.trim().toLowerCase();
        if (docEmail === clean && doc.name) {
          const uid = doc.name.split('/').pop();
          const displayName = doc.fields?.displayName?.stringValue;
          if (uid) return { userUid: uid, displayName };
        }
      }
    } catch {
      // non-fatal
    }
    return {};
  }

  public async verifyEmailOtp(
    phoneOrJid: string,
    rawCode: string,
  ): Promise<{ ok: true; identity: ResolvedWhatsAppIdentity; matchedWebAccount: boolean } | { ok: false; error: string }> {
    this.cleanupExpired();
    const phoneDigits = normalizePhoneDigits(phoneOrJid);
    const entry = this.pendingEmailOtps.get(phoneDigits);
    const digitsOnly = rawCode.replace(/\D/g, '');
    if (!entry || entry.expiresAtMs <= Date.now()) {
      return {
        ok: false,
        error: 'No active verification code found or it expired. Reply LOGIN your@email.com to request a fresh code.',
      };
    }
    if (entry.otp !== digitsOnly) {
      return {
        ok: false,
        error: 'Incorrect 6-digit code. Please check your email and reply VERIFY <6-digit-code>.',
      };
    }

    this.pendingEmailOtps.delete(phoneDigits);
    const matched = await this.findExistingUserUidByEmail(entry.email);
    if (matched.userUid) {
      const identity = this.bindPhoneToWebAccount({
        phoneOrJid: phoneDigits,
        userUid: matched.userUid,
        email: entry.email,
        displayName: matched.displayName,
      });
      return { ok: true, identity, matchedWebAccount: true };
    }

    const identity = this.updateProfileForPhone(phoneDigits, {
      email: entry.email,
    });
    return { ok: true, identity, matchedWebAccount: false };
  }

  /**
   * 1-Step WhatsApp Registration + Free $5.00 Starter Credit Claim.
   * Creates a unified `users/{uid}` account with $5.00 (500 cents) and prevents double-claiming
   * per phone number via `nexora_starter_claims/{phoneDigits}`.
   */
  public async claimStarterCreditsViaWhatsApp(params: {
    phoneOrJid: string;
    email: string;
    fullName?: string;
    customerId: string;
    repository: NexoraRepository;
  }): Promise<
    | { ok: true; identity: ResolvedWhatsAppIdentity; balanceDollars: string }
    | {
        ok: false;
        reason: 'ALREADY_CLAIMED' | 'EXISTING_EMAIL_REQUIRES_OTP' | 'INVALID_EMAIL';
        message: string;
        email?: string;
      }
  > {
    const phoneDigits = normalizePhoneDigits(params.phoneOrJid);
    const phoneE164 = `+${phoneDigits}`;
    const cleanEmail = params.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return {
        ok: false,
        reason: 'INVALID_EMAIL',
        message: 'Please reply with a valid email address (e.g. John Doe, john@gmail.com).',
      };
    }

    // 1. Check if this WhatsApp number already claimed starter credits
    if (this.claimedStarterPhones.has(phoneDigits)) {
      return {
        ok: false,
        reason: 'ALREADY_CLAIMED',
        message: 'This WhatsApp number has already claimed its free $5.00 starter credits.',
      };
    }

    const isTest = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
    if (!isTest) {
      try {
        const claimRes = await fetch(
          `${FIRESTORE_BASE}/nexora_starter_claims/${encodeURIComponent(phoneDigits)}?key=${FIREBASE_API_KEY}`,
          { signal: AbortSignal.timeout(4500) },
        );
        if (claimRes.ok) {
          this.claimedStarterPhones.add(phoneDigits);
          return {
            ok: false,
            reason: 'ALREADY_CLAIMED',
            message: 'This WhatsApp number has already claimed its free $5.00 starter credits.',
          };
        }
      } catch {
        // non-fatal
      }
    }

    // 2. If email already belongs to a registered Web account, send 6-digit OTP to link securely
    const existing = await this.findExistingUserUidByEmail(cleanEmail);
    if (existing.userUid) {
      await this.requestEmailOtp(phoneDigits, cleanEmail).catch(() => undefined);
      return {
        ok: false,
        reason: 'EXISTING_EMAIL_REQUIRES_OTP',
        email: cleanEmail,
        message: `An account for *${cleanEmail}* already exists! We sent a 6-digit code to *${cleanEmail}* — reply \`VERIFY 123456\` to link your Web wallet & documents.`,
      };
    }

    // 3. Create unified `users/{uid}` account with $5.00 (500 cents) starter credit
    const uid = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const displayName =
      params.fullName?.trim() ||
      cleanEmail.split('@')[0]?.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) ||
      'Nexora Member';
    const now = new Date().toISOString();

    if (!isTest) {
      await fetch(`${FIRESTORE_BASE}/users/${encodeURIComponent(uid)}?key=${FIREBASE_API_KEY}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            uid: { stringValue: uid },
            email: { stringValue: cleanEmail },
            displayName: { stringValue: displayName },
            phone: { stringValue: phoneE164 },
            phoneDigits: { stringValue: phoneDigits },
            creditBalanceCents: { integerValue: '500' },
            starterCreditClaimed: { booleanValue: true },
            createdVia: { stringValue: 'whatsapp_claim' },
            createdAt: { stringValue: now },
            updatedAt: { stringValue: now },
          },
        }),
        signal: AbortSignal.timeout(5000),
      }).catch((err) => logger.warn({ err, uid }, 'Failed to create users doc during WhatsApp claim'));

      await fetch(
        `${FIRESTORE_BASE}/nexora_starter_claims/${encodeURIComponent(phoneDigits)}?key=${FIREBASE_API_KEY}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fields: {
              phoneDigits: { stringValue: phoneDigits },
              userUid: { stringValue: uid },
              email: { stringValue: cleanEmail },
              claimedAt: { stringValue: now },
            },
          }),
          signal: AbortSignal.timeout(5000),
        },
      ).catch(() => undefined);
    }

    this.claimedStarterPhones.add(phoneDigits);
    const identity = this.bindPhoneToWebAccount({
      phoneOrJid: phoneDigits,
      userUid: uid,
      email: cleanEmail,
      displayName,
    });

    const wallet = await params.repository.grantStarterCredits(params.customerId, uid, 500);
    return {
      ok: true,
      identity,
      balanceDollars: wallet.balanceDollars,
    };
  }
}

export const whatsappAuthService = new WhatsAppAuthService();
