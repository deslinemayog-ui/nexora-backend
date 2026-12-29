import crypto from 'crypto';
import careerLauncherSeed from '../data/careerlauncher-seed.json';
import { platformStore } from '../modules/platform/platform.store';
import { logger } from '../utils/logger';

export type VerifiedContactPurpose = 'JOB' | 'VISA' | 'SCHOLARSHIP' | 'INVESTOR' | 'BUSINESS';

export interface VerifiedContactRecord {
  id: string;
  email: string;
  organizationName: string;
  websiteUrl?: string;
  sourceUrl?: string;
  purpose: VerifiedContactPurpose;
  country: string;
  industryTags: string[];
  description?: string;
  recipientType: 'DEDICATED_TEAM' | 'NAMED_DECISION_MAKER' | 'GENERAL_SMB_INBOX' | 'CURATED_SEED';
  confidence: number;
  reason: string;
  source: 'AI_VERIFIED' | 'CAREER_LAUNCHER_ODC_BY' | 'CURATED_SEED';
  status: 'ACTIVE' | 'BLACKLISTED';
  blacklistReason?: string;
  bounceCount: number;
  verifiedAt: string;
  updatedAt: string;
}

export const CAREER_LAUNCHER_ATTRIBUTION =
  careerLauncherSeed._attribution ||
  'This product uses data from "careerLauncher" by byborh, available at https://github.com/byborh/careerLauncher under the Open Data Commons Attribution License (ODC-BY).';

const FIRESTORE_COLLECTION = 'nexora_verified_contacts';
const AI_VERIFIED_TTL_MS = 45 * 24 * 60 * 60 * 1000; // 45 days before automatic re-verification

function getFirestoreBaseUrl(): { base: string; apiKey: string } {
  const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
  const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
  return {
    base: `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`,
    apiKey,
  };
}

export function toContactDocId(email: string): string {
  return crypto.createHash('sha1').update(email.trim().toLowerCase()).digest('hex').slice(0, 20);
}

function toFirestoreValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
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

function extractIndustryTags(text: string): string[] {
  const lower = String(text || '').toLowerCase();
  const tags = new Set<string>(['technology', 'software', 'engineering']);
  const keywordMap: Array<[RegExp, string]> = [
    [/\b(?:ai|artificial intelligence|machine learning|gpu|ml)\b/, 'ai'],
    [/\b(?:cyber|security|infosec|defense)\b/, 'cybersecurity'],
    [/\b(?:fintech|bank|payment|finance|trading)\b/, 'fintech'],
    [/\b(?:cloud|saas|devops|infrastructure|kubernetes)\b/, 'cloud'],
    [/\b(?:mobile|ios|android|app)\b/, 'mobile'],
    [/\b(?:data|analytics|database)\b/, 'data'],
    [/\b(?:health|medtech|medical|bio)\b/, 'healthtech'],
    [/\b(?:game|gaming|studio)\b/, 'gaming'],
    [/\b(?:climate|energy|clean|green)\b/, 'climate'],
    [/\b(?:auto|vehicle|autonomous|robotics|aerospace|hardware)\b/, 'hardware'],
    [/\b(?:ecommerce|retail|marketplace|commerce)\b/, 'ecommerce'],
    [/\b(?:telecom|network|5g)\b/, 'telecom'],
  ];
  for (const [re, tag] of keywordMap) {
    if (re.test(lower)) tags.add(tag);
  }
  return Array.from(tags);
}

function normalizeCountryForMatch(country?: string): string {
  const c = String(country || '').trim().toLowerCase();
  if (!c || /anywhere|worldwide|global|remote|international/.test(c)) return 'global';
  if (/south\s*africa|\bza\b|johannesburg|cape\s*town|pretoria|sandton|durban/.test(c)) return 'south africa';
  if (/united\s*kingdom|\buk\b|britain|london|england|scotland|manchester|edinburgh/.test(c)) return 'united kingdom';
  if (/united\s*states|\busa\b|\bus\b|america|san\s*francisco|new\s*york|manhattan|california|texas|seattle|boston|austin|chicago/.test(c)) return 'united states';
  if (/canada|toronto|montreal|vancouver|ottawa|quebec|qc\b/.test(c)) return 'canada';
  if (/germany|deutschland|berlin|munich|hamburg|frankfurt/.test(c)) return 'germany';
  if (/france|paris|lyon/.test(c)) return 'france';
  if (/netherlands|amsterdam|holland/.test(c)) return 'netherlands';
  if (/italy|italia|milan|rome/.test(c)) return 'italy';
  if (/spain|madrid|barcelona/.test(c)) return 'spain';
  if (/portugal|lisbon|porto/.test(c)) return 'portugal';
  if (/austria|vienna/.test(c)) return 'austria';
  if (/belgium|brussels/.test(c)) return 'belgium';
  if (/australia|sydney|melbourne/.test(c)) return 'australia';
  if (/europe|\beu\b/.test(c)) return 'europe';
  return c;
}

const EUROPEAN_COUNTRIES = new Set([
  'germany',
  'france',
  'netherlands',
  'italy',
  'spain',
  'portugal',
  'austria',
  'belgium',
  'europe',
]);

function isProtectedInternalEmail(email: string): boolean {
  const clean = email.trim().toLowerCase();
  const protectedSet = new Set(
    [
      'mrdocs@empiredigitals.org',
      'info@empiredigitals.org',
      'nexora@empirelabs.digital',
      process.env.SMTP_USER,
      process.env.SMTP_FROM,
      process.env.IMAP_USER,
      process.env.REPLY_TO_EMAIL,
      process.env.TEST_RECIPIENT_EMAIL,
    ]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim().toLowerCase()),
  );
  return protectedSet.has(clean);
}

/**
 * Self-growing Verified Contacts & Auto-Blacklist Directory backed by Firestore (`nexora_verified_contacts`)
 * and seeded with vetted ODC-BY entries from careerLauncher (byborh).
 */
export class VerifiedContactsStore {
  private readonly contactsByEmail = new Map<string, VerifiedContactRecord>();
  private lastSyncedAt = 0;
  private syncInFlight: Promise<void> | null = null;
  private seedLoaded = false;

  constructor() {
    this.loadSeedEntries();
  }

  private loadSeedEntries(): void {
    if (this.seedLoaded) return;
    this.seedLoaded = true;
    const entries = Array.isArray(careerLauncherSeed?.entries) ? careerLauncherSeed.entries : [];
    for (const row of entries) {
      const email = String(row.email || '').trim().toLowerCase();
      if (!email) continue;
      if (this.contactsByEmail.has(email)) continue;
      const domain = String(row.domain || email.split('@')[1] || '').trim();
      const record: VerifiedContactRecord = {
        id: toContactDocId(email),
        email,
        organizationName: String(row.company || domain).trim(),
        websiteUrl: domain ? `https://${domain}` : undefined,
        sourceUrl: String(row.sourceUrl || '').trim() || undefined,
        purpose: 'JOB',
        country: String(row.location || 'Global').trim() || 'Global',
        industryTags: extractIndustryTags(`${row.company} ${row.description} ${row.team}`),
        description: String(row.description || '').trim() || undefined,
        recipientType: 'DEDICATED_TEAM',
        confidence: 88,
        reason: `Verified public hiring contact (${row.team || 'Employment'}) via careerLauncher ODC-BY dataset`,
        source: 'CAREER_LAUNCHER_ODC_BY',
        status: 'ACTIVE',
        bounceCount: 0,
        verifiedAt: row.lastVerified ? `${row.lastVerified}T00:00:00.000Z` : '2025-10-18T00:00:00.000Z',
        updatedAt: row.lastVerified ? `${row.lastVerified}T00:00:00.000Z` : '2025-10-18T00:00:00.000Z',
      };
      this.contactsByEmail.set(email, record);
    }
  }

  /**
   * Refreshes the in-memory index from Firestore (`nexora_verified_contacts`) at most once per `maxAgeMs`.
   * Firestore records ALWAYS override open seed rows (so blacklisted seeds stay blacklisted forever).
   */
  public async ensureFresh(maxAgeMs = 600_000): Promise<void> {
    this.loadSeedEntries();
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    const effectiveMaxAge = maxAgeMs === 0 ? 0 : Math.max(maxAgeMs, 600_000);
    if (Date.now() - this.lastSyncedAt < effectiveMaxAge) return;
    if (this.syncInFlight) return this.syncInFlight;

    this.syncInFlight = (async () => {
      try {
        const rows = await platformStore.fetchFirestoreCollection(FIRESTORE_COLLECTION);
        for (const r of rows) {
          const email = String(r.email || '').trim().toLowerCase();
          if (!email || !email.includes('@')) continue;
          const record: VerifiedContactRecord = {
            id: String(r.id || toContactDocId(email)),
            email,
            organizationName: String(r.organizationName || email.split('@')[1] || 'Organization'),
            websiteUrl: typeof r.websiteUrl === 'string' && r.websiteUrl ? r.websiteUrl : undefined,
            sourceUrl: typeof r.sourceUrl === 'string' && r.sourceUrl ? r.sourceUrl : undefined,
            purpose: (['JOB', 'VISA', 'SCHOLARSHIP', 'INVESTOR', 'BUSINESS'].includes(r.purpose)
              ? r.purpose
              : 'JOB') as VerifiedContactPurpose,
            country: String(r.country || 'Global'),
            industryTags: Array.isArray(r.industryTags)
              ? r.industryTags.map((t: any) => String(t).toLowerCase()).filter(Boolean)
              : [],
            description: typeof r.description === 'string' && r.description ? r.description : undefined,
            recipientType: ([
              'DEDICATED_TEAM',
              'NAMED_DECISION_MAKER',
              'GENERAL_SMB_INBOX',
              'CURATED_SEED',
            ].includes(r.recipientType)
              ? r.recipientType
              : 'DEDICATED_TEAM') as VerifiedContactRecord['recipientType'],
            confidence: typeof r.confidence === 'number' ? r.confidence : 80,
            reason: String(r.reason || 'Verified contact'),
            source: (['AI_VERIFIED', 'CAREER_LAUNCHER_ODC_BY', 'CURATED_SEED'].includes(r.source)
              ? r.source
              : 'AI_VERIFIED') as VerifiedContactRecord['source'],
            status: r.status === 'BLACKLISTED' ? 'BLACKLISTED' : 'ACTIVE',
            blacklistReason:
              typeof r.blacklistReason === 'string' && r.blacklistReason ? r.blacklistReason : undefined,
            bounceCount: typeof r.bounceCount === 'number' ? r.bounceCount : 0,
            verifiedAt: String(r.verifiedAt || new Date().toISOString()),
            updatedAt: String(r.updatedAt || new Date().toISOString()),
          };
          this.contactsByEmail.set(email, record);
        }
        this.lastSyncedAt = Date.now();
      } catch (err) {
        logger.debug({ err }, 'Could not refresh nexora_verified_contacts from Firestore');
      } finally {
        this.syncInFlight = null;
      }
    })();

    return this.syncInFlight;
  }

  private async persistRecord(record: VerifiedContactRecord): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    try {
      const { base, apiKey } = getFirestoreBaseUrl();
      const url = `${base}/${FIRESTORE_COLLECTION}/${encodeURIComponent(record.id)}?key=${apiKey}`;
      await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: toFirestoreFields(record) }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      logger.debug({ err, email: record.email }, 'Failed to persist verified contact to Firestore');
    }
  }

  public isBlacklisted(email?: string): boolean {
    if (!email) return false;
    const rec = this.contactsByEmail.get(email.trim().toLowerCase());
    return rec?.status === 'BLACKLISTED';
  }

  public getContact(email?: string): VerifiedContactRecord | undefined {
    if (!email) return undefined;
    return this.contactsByEmail.get(email.trim().toLowerCase());
  }

  /**
   * Fast O(n) exact-normalized company name lookup for active verified contacts
   * (so active LinkedIn / Adzuna / Jooble job postings get 0ms verified emails when already known).
   */
  public findByOrganizationName(
    organizationName: string,
    purpose: VerifiedContactPurpose = 'JOB',
  ): VerifiedContactRecord | undefined {
    this.loadSeedEntries();
    const normalizeOrg = (name: string) =>
      name
        .toLowerCase()
        .replace(/\b(?:pty|ltd|limited|inc|llc|corp|corporation|group|holdings|sa|south africa|uk|usa|the)\b/g, ' ')
        .replace(/[^a-z0-9]/g, '');
    const targetKey = normalizeOrg(organizationName || '');
    if (targetKey.length < 3) return undefined;

    const nowMs = Date.now();
    let best: VerifiedContactRecord | undefined;
    for (const rec of this.contactsByEmail.values()) {
      if (rec.status !== 'ACTIVE' || rec.purpose !== purpose) continue;
      if (rec.source === 'AI_VERIFIED') {
        const verifiedMs = Date.parse(rec.verifiedAt);
        if (Number.isFinite(verifiedMs) && nowMs - verifiedMs > AI_VERIFIED_TTL_MS) continue;
      }
      const recKey = normalizeOrg(rec.organizationName);
      if (recKey.length >= 3 && recKey === targetKey) {
        if (!best || rec.confidence > best.confidence) {
          best = rec;
        }
      }
    }
    return best;
  }

  /**
   * Saves an AI-verified recipient into the persistent directory so future runs can reuse it immediately.
   * Never un-blacklists an email that previously bounced or rejected email applications.
   */
  public recordVerifiedContact(input: {
    email: string;
    organizationName: string;
    websiteUrl?: string;
    sourceUrl?: string;
    purpose: VerifiedContactPurpose;
    country?: string;
    industryTags?: string[];
    description?: string;
    recipientType: VerifiedContactRecord['recipientType'];
    confidence: number;
    reason: string;
    source?: VerifiedContactRecord['source'];
  }): VerifiedContactRecord | null {
    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes('@') || isProtectedInternalEmail(email)) return null;

    const existing = this.contactsByEmail.get(email);
    if (existing?.status === 'BLACKLISTED') {
      return existing; // Never resurrect a blacklisted address!
    }

    const nowIso = new Date().toISOString();
    const mergedTags = Array.from(
      new Set([
        ...(existing?.industryTags || []),
        ...(input.industryTags || []).map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2),
      ]),
    ).slice(0, 15);

    const record: VerifiedContactRecord = {
      id: existing?.id || toContactDocId(email),
      email,
      organizationName: input.organizationName.trim().slice(0, 100) || existing?.organizationName || email,
      websiteUrl: input.websiteUrl || existing?.websiteUrl,
      sourceUrl: input.sourceUrl || existing?.sourceUrl,
      purpose: input.purpose,
      country: (input.country || existing?.country || 'Global').trim(),
      industryTags: mergedTags,
      description: (input.description || existing?.description || '').slice(0, 260) || undefined,
      recipientType: input.recipientType,
      confidence: Math.max(existing?.confidence || 0, Math.round(input.confidence)),
      reason: input.reason.slice(0, 220),
      source: input.source || 'AI_VERIFIED',
      status: 'ACTIVE',
      bounceCount: existing?.bounceCount || 0,
      verifiedAt: nowIso,
      updatedAt: nowIso,
    };

    this.contactsByEmail.set(email, record);
    void this.persistRecord(record);
    return record;
  }

  /**
   * Permanently blacklists an email (e.g. after SMTP/IMAP hard bounce or "do not accept CVs by email" reply)
   * so Nexora AI never sends an application to it again for any user.
   */
  public blacklistEmail(
    email: string,
    reason: string,
    meta?: { organizationName?: string; purpose?: VerifiedContactPurpose },
  ): VerifiedContactRecord | null {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean || !clean.includes('@') || isProtectedInternalEmail(clean)) {
      return null;
    }

    const existing = this.contactsByEmail.get(clean);
    const nowIso = new Date().toISOString();
    const record: VerifiedContactRecord = {
      id: existing?.id || toContactDocId(clean),
      email: clean,
      organizationName:
        existing?.organizationName ||
        meta?.organizationName ||
        clean.split('@')[1] ||
        'Blocked Domain',
      websiteUrl: existing?.websiteUrl,
      sourceUrl: existing?.sourceUrl,
      purpose: existing?.purpose || meta?.purpose || 'JOB',
      country: existing?.country || 'Global',
      industryTags: existing?.industryTags || [],
      description: existing?.description,
      recipientType: existing?.recipientType || 'GENERAL_SMB_INBOX',
      confidence: 0,
      reason: existing?.reason || 'Blacklisted via feedback loop',
      source: existing?.source || 'AI_VERIFIED',
      status: 'BLACKLISTED',
      blacklistReason: reason.trim().slice(0, 220) || 'Bounced or rejected email applications',
      bounceCount: (existing?.bounceCount || 0) + 1,
      verifiedAt: existing?.verifiedAt || nowIso,
      updatedAt: nowIso,
    };

    this.contactsByEmail.set(clean, record);
    void this.persistRecord(record);
    logger.warn(
      { email: clean, reason: record.blacklistReason, bounceCount: record.bounceCount },
      'Auto-blacklisted email in Verified Contacts Directory',
    );
    return record;
  }

  /**
   * Finds instant, pre-verified ACTIVE contacts matching the agent purpose, target country,
   * and candidate role/skills while strictly excluding blacklisted or already-contacted targets.
   */
  public findMatchingVerifiedContacts(params: {
    purpose: VerifiedContactPurpose;
    role?: string;
    skills?: string[];
    targetCountry?: string;
    isTechRole?: boolean;
    limit?: number;
    excludeEmails?: Set<string> | string[];
    excludeCompanies?: Set<string> | string[];
    includeOpenSeed?: boolean;
  }): VerifiedContactRecord[] {
    this.loadSeedEntries();
    const limit = Math.max(1, params.limit ?? 10);
    const wantCountry = normalizeCountryForMatch(params.targetCountry);
    const excludeEmails = new Set(
      (params.excludeEmails ? Array.from(params.excludeEmails) : []).map((e) => e.trim().toLowerCase()),
    );
    const excludeCompanies = new Set(
      (params.excludeCompanies ? Array.from(params.excludeCompanies) : []).map((c) =>
        c.trim().toLowerCase().replace(/[^a-z0-9]/g, ''),
      ),
    );

    const roleTokens = `${params.role || ''} ${(params.skills || []).join(' ')}`
      .toLowerCase()
      .replace(/[^a-z0-9\s+#.-]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3);

    const allowOpenSeed =
      params.includeOpenSeed !== undefined
        ? params.includeOpenSeed
        : params.purpose === 'JOB' && params.isTechRole !== false;

    const nowMs = Date.now();
    const scored: Array<{ rec: VerifiedContactRecord; score: number }> = [];

    for (const rec of this.contactsByEmail.values()) {
      if (rec.status !== 'ACTIVE') continue;
      if (rec.purpose !== params.purpose) continue;
      if (excludeEmails.has(rec.email)) continue;

      const compKey = rec.organizationName.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (compKey.length >= 3 && excludeCompanies.has(compKey)) continue;

      if (rec.source === 'CAREER_LAUNCHER_ODC_BY' && !allowOpenSeed) continue;

      // Expire AI_VERIFIED records older than 45 days so they get freshly re-verified
      if (rec.source === 'AI_VERIFIED') {
        const verifiedMs = Date.parse(rec.verifiedAt);
        if (Number.isFinite(verifiedMs) && nowMs - verifiedMs > AI_VERIFIED_TTL_MS) {
          continue;
        }
      }

      const recCountry = normalizeCountryForMatch(rec.country);
      let countryScore = 0;
      if (wantCountry === 'global') {
        countryScore = recCountry === 'global' ? 20 : 12;
      } else if (recCountry === wantCountry) {
        countryScore = 45;
      } else if (wantCountry === 'europe' && EUROPEAN_COUNTRIES.has(recCountry)) {
        countryScore = 35;
      } else if (recCountry === 'europe' && EUROPEAN_COUNTRIES.has(wantCountry)) {
        countryScore = 25;
      } else {
        // Strict country isolation: never send a South Africa candidate to a US/Global-only listing unless they asked for Global/Remote!
        continue;
      }

      let score = countryScore + Math.round(rec.confidence * 0.35);
      if (rec.source === 'AI_VERIFIED') score += 18;
      if (rec.recipientType === 'DEDICATED_TEAM') score += 12;

      const hay = `${rec.organizationName} ${rec.description || ''} ${rec.industryTags.join(' ')}`.toLowerCase();
      let tokenHits = 0;
      for (const tok of roleTokens) {
        if (hay.includes(tok)) {
          score += 8;
          tokenHits += 1;
        }
      }

      // For non-tech roles on AI_VERIFIED directory records, require at least 1 role/industry keyword overlap
      if (params.isTechRole === false && roleTokens.length > 0 && tokenHits === 0) {
        continue;
      }

      scored.push({ rec, score });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.rec);
  }

  public getStats(): {
    totalActive: number;
    totalBlacklisted: number;
    aiVerifiedActive: number;
    seedActive: number;
  } {
    this.loadSeedEntries();
    let totalActive = 0;
    let totalBlacklisted = 0;
    let aiVerifiedActive = 0;
    let seedActive = 0;
    for (const r of this.contactsByEmail.values()) {
      if (r.status === 'BLACKLISTED') {
        totalBlacklisted += 1;
      } else {
        totalActive += 1;
        if (r.source === 'AI_VERIFIED') aiVerifiedActive += 1;
        if (r.source === 'CAREER_LAUNCHER_ODC_BY') seedActive += 1;
      }
    }
    return { totalActive, totalBlacklisted, aiVerifiedActive, seedActive };
  }

  /**
   * Uploads all vetted seed contacts into Firestore `nexora_verified_contacts` in batches.
   * Never overwrites existing Firestore documents (preserves AI_VERIFIED and BLACKLISTED records).
   */
  public async syncSeedToFirestore(): Promise<{
    existingInFirestore: number;
    uploaded: number;
    skippedExisting: number;
    totalInFirestore: number;
  }> {
    this.loadSeedEntries();
    const existingRows = await platformStore.fetchFirestoreCollection(FIRESTORE_COLLECTION);
    const existingIds = new Set(existingRows.map((r) => String(r.id || '')).filter(Boolean));
    const existingEmails = new Set(
      existingRows.map((r) => String(r.email || '').trim().toLowerCase()).filter(Boolean),
    );

    const toUpload: VerifiedContactRecord[] = [];
    for (const rec of this.contactsByEmail.values()) {
      if (rec.source !== 'CAREER_LAUNCHER_ODC_BY') continue;
      if (existingIds.has(rec.id) || existingEmails.has(rec.email)) continue;
      toUpload.push(rec);
    }

    const CHUNK = 20;
    let uploaded = 0;
    for (let i = 0; i < toUpload.length; i += CHUNK) {
      const batch = toUpload.slice(i, i + CHUNK);
      const results = await Promise.allSettled(
        batch.map(async (rec) => {
          const { base, apiKey } = getFirestoreBaseUrl();
          const url = `${base}/${FIRESTORE_COLLECTION}/${encodeURIComponent(rec.id)}?key=${apiKey}`;
          const res = await fetch(url, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: toFirestoreFields(rec) }),
            signal: AbortSignal.timeout(8000),
          });
          return res.ok;
        }),
      );
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value) uploaded += 1;
      }
    }

    this.lastSyncedAt = 0;
    await this.ensureFresh(0);
    const afterRows = await platformStore.fetchFirestoreCollection(FIRESTORE_COLLECTION);
    return {
      existingInFirestore: existingRows.length,
      uploaded,
      skippedExisting: this.contactsByEmail.size - toUpload.length,
      totalInFirestore: afterRows.length,
    };
  }

  public resetForTest(loadSeed = false): void {
    this.contactsByEmail.clear();
    this.lastSyncedAt = 0;
    this.seedLoaded = !loadSeed;
    if (loadSeed) this.loadSeedEntries();
  }
}

export const verifiedContactsStore = new VerifiedContactsStore();
