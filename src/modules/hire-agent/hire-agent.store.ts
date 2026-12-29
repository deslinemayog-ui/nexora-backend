import crypto from 'crypto';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

export const HIRE_AGENT_HOURLY_RATE_USD = 29;
export const HIRE_AGENT_HOURLY_RATE_CENTS = 2900;
export const HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS = 4900; // $49 one-time custom face training

export interface HireCreditPackage {
  id: string;
  name: string;
  creditCents: number;
  creditDollars: string;
  minutesEstimate: number;
  tagline: string;
  popular?: boolean;
}

export const HIRE_CREDIT_PACKAGES: HireCreditPackage[] = [
  {
    id: 'hire_30m',
    name: '30-Minute Pack',
    creditCents: 1500,
    creditDollars: '15.00',
    minutesEstimate: 31,
    tagline: 'Great for a quick client call or standup',
  },
  {
    id: 'hire_1h',
    name: '1-Hour Pack',
    creditCents: 2900,
    creditDollars: '29.00',
    minutesEstimate: 60,
    tagline: 'Standard $29/hr photorealistic meeting time',
    popular: true,
  },
  {
    id: 'hire_3h',
    name: '3-Hour Team Pack',
    creditCents: 8700,
    creditDollars: '87.00',
    minutesEstimate: 180,
    tagline: 'Ideal for weekly demos & recurring calls',
  },
  {
    id: 'hire_10h',
    name: '10-Hour Scale Pack',
    creditCents: 29000,
    creditDollars: '290.00',
    minutesEstimate: 600,
    tagline: 'High-volume sales, onboarding & interviews',
  },
  {
    id: 'hire_avatar',
    name: 'Custom Avatar Credit',
    creditCents: 4900,
    creditDollars: '49.00',
    minutesEstimate: 101,
    tagline: 'Covers 1 custom face training ($49) or 101 mins',
  },
];

export function computeMeetingCostCents(
  minutes: number,
  hourlyRateCents = HIRE_AGENT_HOURLY_RATE_CENTS,
): number {
  const safeMinutes = Math.max(1, Math.min(240, Math.round(minutes)));
  const safeRate = Number.isFinite(hourlyRateCents) && hourlyRateCents > 0 ? hourlyRateCents : HIRE_AGENT_HOURLY_RATE_CENTS;
  return Math.ceil((safeMinutes / 60) * safeRate);
}

export function computeMinutesFromCents(
  cents: number,
  hourlyRateCents = HIRE_AGENT_HOURLY_RATE_CENTS,
): number {
  if (cents <= 0) return 0;
  const safeRate = Number.isFinite(hourlyRateCents) && hourlyRateCents > 0 ? hourlyRateCents : HIRE_AGENT_HOURLY_RATE_CENTS;
  return Math.floor((cents / safeRate) * 60);
}

export interface HireWalletRecord {
  id: string; // userUid
  userUid: string;
  email: string;
  displayName?: string;
  photoUrl?: string;
  balanceCentsUsd: number;
  totalPurchasedCentsUsd: number;
  totalSpentCentsUsd: number;
  createdAt: string;
  updatedAt: string;
}

export type HireTransactionType =
  | 'TOPUP'
  | 'MEETING_RESERVE'
  | 'MEETING_REFUND'
  | 'AVATAR_TRAINING'
  | 'AVATAR_REFUND';

export interface HireTransactionRecord {
  id: string;
  userUid: string;
  type: HireTransactionType;
  amountCentsUsd: number; // positive = credit added, negative = debit
  reference?: string;
  meetingId?: string;
  avatarId?: string;
  description: string;
  status: 'COMPLETED' | 'PENDING' | 'FAILED';
  createdAt: string;
  updatedAt: string;
}

export interface HireAvatarRecord {
  id: string;
  userUid: string;
  faceId: string;
  faceName: string;
  sourceType: 'image' | 'video';
  sourceUrl: string;
  voiceId?: string;
  status: 'started' | 'completed' | 'error';
  trainingProgress?: string;
  thumbnailImageUrl?: string;
  thumbnailVideoUrl?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HireVoiceRecord {
  id: string;
  userUid: string;
  voiceId: string;
  voiceName: string;
  description?: string;
  sourceAudioUrl: string;
  status: 'started' | 'completed' | 'error';
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HireAgentProfileRecord {
  id: string;
  userUid: string;
  name: string;
  roleTitle: string;
  faceId: string;
  faceName: string;
  faceThumbnailUrl?: string;
  voiceId?: string;
  voiceName?: string;
  palId: string;
  conferencingUsername?: string;
  conferencingEmail?: string;
  systemPrompt: string;
  greeting: string;
  disclosureEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type HireMeetingPlatform = 'GOOGLE_MEET' | 'ZOOM' | 'TEAMS' | 'TAVUS_ROOM';

export type HireMeetingStatus =
  | 'SCHEDULED'
  | 'DISPATCHING'
  | 'LIVE'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'FAILED';

export interface HireMeetingTranscriptLine {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface HireMeetingRecord {
  id: string;
  userUid: string;
  userEmail: string;
  agentId?: string;
  agentName: string;
  faceId: string;
  faceName: string;
  faceThumbnailUrl?: string;
  voiceId?: string;
  voiceName?: string;
  palId?: string;
  conferencingEmail?: string;
  title: string;
  meetingUrl: string;
  platform: HireMeetingPlatform;
  dispatchMode: 'NOW' | 'SCHEDULED';
  scheduledFor?: string;
  maxDurationMinutes: number;
  hourlyRateCents?: number;
  reservedCentsUsd: number;
  billedCentsUsd: number;
  refundedCentsUsd: number;
  instructions: string;
  greeting: string;
  disclosureEnabled: boolean;
  status: HireMeetingStatus;
  tavusConversationId?: string;
  tavusConversationUrl?: string;
  startedAt?: string;
  endedAt?: string;
  actualDurationSeconds?: number;
  transcript?: HireMeetingTranscriptLine[];
  summary?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HireAgentStoreState {
  wallets: HireWalletRecord[];
  transactions: HireTransactionRecord[];
  avatars: HireAvatarRecord[];
  voices: HireVoiceRecord[];
  agents: HireAgentProfileRecord[];
  meetings: HireMeetingRecord[];
}

const COLLECTION_MAP: Array<{ key: keyof HireAgentStoreState; collection: string }> = [
  { key: 'wallets', collection: 'nexora_hire_wallets' },
  { key: 'transactions', collection: 'nexora_hire_transactions' },
  { key: 'avatars', collection: 'nexora_hire_avatars' },
  { key: 'voices', collection: 'nexora_hire_voices' },
  { key: 'agents', collection: 'nexora_hire_agents' },
  { key: 'meetings', collection: 'nexora_hire_meetings' },
];

class HireAgentStore {
  private state: HireAgentStoreState = {
    wallets: [],
    transactions: [],
    avatars: [],
    voices: [],
    agents: [],
    meetings: [],
  };
  private loaded = false;
  private firebaseHydrated = false;
  private lastSyncedAt = 0;
  private syncPromise: Promise<void> | null = null;
  private syncedJsonByKey = new Map<string, string>();

  public newId(prefix: string): string {
    return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      void this.syncFromFirebase();
    }
  }

  private parseFirestoreValue(val: any): any {
    if (!val || typeof val !== 'object') return undefined;
    if ('stringValue' in val) return val.stringValue;
    if ('integerValue' in val) return Number(val.integerValue);
    if ('doubleValue' in val) return Number(val.doubleValue);
    if ('booleanValue' in val) return Boolean(val.booleanValue);
    if ('timestampValue' in val) return val.timestampValue;
    if ('nullValue' in val) return null;
    if ('arrayValue' in val) {
      return (val.arrayValue?.values || []).map((v: any) => this.parseFirestoreValue(v));
    }
    if ('mapValue' in val) {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
        out[k] = this.parseFirestoreValue(v);
      }
      return out;
    }
    return undefined;
  }

  private toFirestoreValue(val: any): Record<string, any> {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'string') return { stringValue: val };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
      return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
    }
    if (Array.isArray(val)) {
      return {
        arrayValue: {
          values: val.filter((v) => v !== undefined).map((v) => this.toFirestoreValue(v)),
        },
      };
    }
    if (typeof val === 'object') {
      const fields: Record<string, any> = {};
      for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) {
          fields[k] = this.toFirestoreValue(v);
        }
      }
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }

  public async syncFromFirebase(): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    if (this.syncPromise) return this.syncPromise;
    this.syncPromise = (async () => {
      try {
        for (const { key, collection } of COLLECTION_MAP) {
          const items: any[] = [];
          let fetchedOk = true;
          let pageToken = '';
          do {
            const url = `${FIRESTORE_BASE}/${collection}?pageSize=300&key=${FIREBASE_API_KEY}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
            const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
            if (!res.ok) {
              fetchedOk = false;
              break;
            }
            const json = (await res.json()) as {
              documents?: Array<{ name: string; fields?: Record<string, any> }>;
              nextPageToken?: string;
            };
            for (const doc of json.documents || []) {
              const fields = doc.fields || {};
              const parsed: Record<string, any> = {};
              for (const [k, v] of Object.entries(fields)) {
                parsed[k] = this.parseFirestoreValue(v);
              }
              if (!parsed.id && doc.name) {
                parsed.id = doc.name.split('/').pop() || '';
              }
              if (parsed.id) {
                items.push(parsed);
                this.syncedJsonByKey.set(`${collection}/${parsed.id}`, JSON.stringify(parsed));
              }
            }
            pageToken = json.nextPageToken || '';
          } while (pageToken);

          if (fetchedOk) {
            const remoteIds = new Set(items.map((r) => `${collection}/${r.id}`));
            for (const existingKey of Array.from(this.syncedJsonByKey.keys())) {
              if (existingKey.startsWith(`${collection}/`) && !remoteIds.has(existingKey)) {
                this.syncedJsonByKey.delete(existingKey);
              }
            }
            (this.state[key] as any[]) = items.sort((a, b) =>
              String(b.updatedAt || b.createdAt || '').localeCompare(
                String(a.updatedAt || a.createdAt || ''),
              ),
            );
          }
        }
        this.firebaseHydrated = true;
        this.lastSyncedAt = Date.now();
      } catch {
        // non-fatal when offline
      } finally {
        this.syncPromise = null;
      }
    })();
    return this.syncPromise;
  }

  public async ensureFresh(maxAgeMs = 300_000): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    this.ensureLoaded();
    const effectiveMaxAge = Math.max(maxAgeMs, 300_000);
    if (!this.firebaseHydrated || Date.now() - this.lastSyncedAt > effectiveMaxAge) {
      await this.syncFromFirebase();
    }
  }

  public async flushToFirebase(): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    const ops: Promise<any>[] = [];
    const currentKeys = new Set<string>();

    for (const { key, collection } of COLLECTION_MAP) {
      const items = (this.state[key] as any[]) || [];
      for (const item of items) {
        if (!item?.id) continue;
        const mapKey = `${collection}/${item.id}`;
        currentKeys.add(mapKey);
        const serialized = JSON.stringify(item);
        if (this.syncedJsonByKey.get(mapKey) === serialized) continue;

        const fields: Record<string, any> = {};
        for (const [fk, fv] of Object.entries(item)) {
          if (fv !== undefined) {
            fields[fk] = this.toFirestoreValue(fv);
          }
        }
        const url = `${FIRESTORE_BASE}/${collection}/${encodeURIComponent(item.id)}?key=${FIREBASE_API_KEY}`;
        ops.push(
          fetch(url, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields }),
            signal: AbortSignal.timeout(6000),
          })
            .then((r) => {
              if (r.ok) this.syncedJsonByKey.set(mapKey, serialized);
            })
            .catch(() => undefined),
        );
      }
    }

    if (this.firebaseHydrated) {
      for (const oldKey of Array.from(this.syncedJsonByKey.keys())) {
        if (!currentKeys.has(oldKey)) {
          const [collection, id] = oldKey.split('/');
          const url = `${FIRESTORE_BASE}/${collection}/${encodeURIComponent(id)}?key=${FIREBASE_API_KEY}`;
          ops.push(
            fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(6000) })
              .then((r) => {
                if (r.ok || r.status === 404) this.syncedJsonByKey.delete(oldKey);
              })
              .catch(() => undefined),
          );
        }
      }
    }

    await Promise.all(ops);
  }

  public getState(): HireAgentStoreState {
    this.ensureLoaded();
    return this.state;
  }

  public save(): void {
    this.ensureLoaded();
    void this.flushToFirebase();
  }

  public async readUnifiedUserCreditStatus(
    userUid: string,
  ): Promise<
    | { status: 'FOUND'; cents: number }
    | { status: 'NOT_FOUND' }
    | { status: 'SKIPPED' }
    | { status: 'ERROR'; error: string }
  > {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return { status: 'SKIPPED' };
    if (!userUid || userUid === 'guest-user') return { status: 'NOT_FOUND' };
    try {
      const res = await fetch(
        `${FIRESTORE_BASE}/users/${encodeURIComponent(userUid)}?key=${FIREBASE_API_KEY}`,
        { signal: AbortSignal.timeout(5000) },
      );
      if (res.status === 404) return { status: 'NOT_FOUND' };
      if (!res.ok) return { status: 'ERROR', error: `HTTP ${res.status}` };
      const json = (await res.json()) as { fields?: Record<string, any> };
      const raw =
        json.fields?.creditBalanceCents?.integerValue ??
        json.fields?.creditBalanceCents?.doubleValue;
      if (raw !== undefined && raw !== null) {
        const num = Number(raw);
        if (Number.isFinite(num)) {
          return { status: 'FOUND', cents: Math.max(0, Math.round(num)) };
        }
      }
      return { status: 'NOT_FOUND' };
    } catch (err: any) {
      return { status: 'ERROR', error: err?.message || 'Firestore read failed' };
    }
  }

  public async readUnifiedUserCreditCents(userUid: string): Promise<number | null> {
    const result = await this.readUnifiedUserCreditStatus(userUid);
    return result.status === 'FOUND' ? result.cents : null;
  }

  public async writeUnifiedUserCreditCents(userUid: string, balanceCents: number): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    if (!userUid || userUid === 'guest-user') return;
    const cleanCents = Math.max(0, Math.round(balanceCents));
    const nowIso = new Date().toISOString();
    try {
      const url = `${FIRESTORE_BASE}/users/${encodeURIComponent(userUid)}?updateMask.fieldPaths=creditBalanceCents&updateMask.fieldPaths=updatedAt&currentDocument.exists=true&key=${FIREBASE_API_KEY}`;
      await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            creditBalanceCents: { integerValue: String(cleanCents) },
            updatedAt: { stringValue: nowIso },
          },
        }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // non-fatal
    }
  }

  public resetForTest(): void {
    this.state = {
      wallets: [],
      transactions: [],
      avatars: [],
      voices: [],
      agents: [],
      meetings: [],
    };
    this.loaded = true;
    this.syncedJsonByKey.clear();
  }
}

export const hireAgentStore = new HireAgentStore();
