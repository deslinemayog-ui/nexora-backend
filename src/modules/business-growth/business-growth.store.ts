import crypto from 'crypto';
import type { GeneratedDocumentResult } from '../../tools/document-generator.service';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

export type OutreachMode = 'REVIEW_BEFORE_SEND' | 'AUTO_SEND';
export type AutoReplyMode = 'DRAFT_FOR_APPROVAL' | 'AUTO_REPLY';
export type CampaignStatus = 'ACTIVE' | 'PAUSED' | 'DRAFT';
export type GrowthLeadStatus =
  | 'PENDING_REVIEW'
  | 'SENT'
  | 'FOLLOWED_UP'
  | 'REPLIED'
  | 'INTERESTED'
  | 'MEETING_BOOKED'
  | 'OPTED_OUT'
  | 'BOUNCED'
  | 'SKIPPED';

export interface OutreachEmailTemplate {
  step: 1 | 2 | 3;
  delayDays: number;
  label: string;
  subject: string;
  body: string;
}

export interface FaqGuardrailRule {
  id: string;
  question: string;
  approvedAnswer: string;
}

export interface BusinessGrowthOutreachKit {
  headline: string;
  valueProposition: string;
  services: string[];
  proofPoints: string[];
  pricingSummary?: string;
  emailSequence: OutreachEmailTemplate[];
  faqRules: FaqGuardrailRule[];
  doNotPromiseRules: string[];
  brochurePdf?: GeneratedDocumentResult;
}

export interface GrowthLeadThreadEntry {
  id: string;
  direction: 'OUTBOUND' | 'INBOUND';
  from: string;
  to: string;
  subject: string;
  body: string;
  createdAt: string;
  intent?: 'INTERESTED' | 'MEETING_REQUEST' | 'QUESTION' | 'OPT_OUT' | 'BOUNCED' | 'AUTO_REPLY';
  externalMessageId?: string;
}

export interface BusinessGrowthCampaignStats {
  leadsDiscovered: number;
  pendingReview: number;
  emailsSent: number;
  formsSubmitted?: number;
  followUpsSent: number;
  repliesReceived: number;
  interestedLeads: number;
  meetingsBooked: number;
  optedOutCount: number;
}

export interface BusinessGrowthCampaign {
  id: string;
  userUid: string;
  ownerName: string;
  ownerEmail: string;
  ownerWhatsApp?: string;
  companyName: string;
  websiteUrl?: string;
  uploadedProfileFileName?: string;
  companyKnowledgeText: string;
  targetCustomer: string;
  targetRegion?: string;
  bookingLink?: string;
  salesRoomSlug: string;
  salesRoomUrl: string;
  representativeTwinEnabled: boolean;
  representativeFaceId?: string;
  representativeFaceName?: string;
  representativeFaceThumbnailUrl?: string;
  representativeVoiceId?: string;
  representativeVoiceName?: string;
  representativeMaxMinutesPerCall?: number;
  outreachMode: OutreachMode;
  autoReplyMode: AutoReplyMode;
  dailyLimit: number;
  status: CampaignStatus;
  reportHourLocal: number;
  lastDiscoveryDate?: string;
  lastReportDate?: string;
  lastInboxPollAt?: string;
  outreachKit?: BusinessGrowthOutreachKit;
  stats: BusinessGrowthCampaignStats;
  createdAt: string;
  updatedAt: string;
}

export interface BusinessGrowthLead {
  id: string;
  campaignId: string;
  userUid: string;
  receiptId: string;
  companyName: string;
  websiteUrl?: string;
  contactEmail: string;
  emailVerificationStatus?: 'VERIFIED' | 'UNVERIFIED';
  contactName?: string;
  phone?: string;
  location?: string;
  source: string;
  snippet?: string;
  fitScore: number;
  fitReason: string;
  status: GrowthLeadStatus;
  sequenceStepSent: 0 | 1 | 2 | 3;
  draftSubject: string;
  draftBody: string;
  qaScore?: number;
  qaReviewedAt?: string;
  qaNotes?: string[];
  formProof?: {
    formDetectedOnLiveSite: boolean;
    registrationCompleted: boolean;
    submitTriggered: boolean;
    finalUrl?: string;
    screenshotFileName?: string;
    screenshotUrl?: string;
    confirmationText?: string;
    blockedReason?: string;
    fieldsFilledCount?: number;
    submittedAt: string;
  };
  lastSentAt?: string;
  nextFollowUpAt?: string;
  bounceRefundedAt?: string;
  bounceRefundedCents?: number;
  pendingReplyDraft?: {
    subject: string;
    body: string;
    intent: 'INTERESTED' | 'MEETING_REQUEST' | 'QUESTION';
    generatedAt: string;
  };
  thread: GrowthLeadThreadEntry[];
  createdAt: string;
  updatedAt: string;
}

interface BusinessGrowthStoreState {
  campaigns: BusinessGrowthCampaign[];
  leads: BusinessGrowthLead[];
}

const COLLECTION_MAP: Array<{ key: keyof BusinessGrowthStoreState; collection: string }> = [
  { key: 'campaigns', collection: 'nexora_growth_campaigns' },
  { key: 'leads', collection: 'nexora_growth_leads' },
];

export function emptyCampaignStats(): BusinessGrowthCampaignStats {
  return {
    leadsDiscovered: 0,
    pendingReview: 0,
    emailsSent: 0,
    followUpsSent: 0,
    repliesReceived: 0,
    interestedLeads: 0,
    meetingsBooked: 0,
    optedOutCount: 0,
  };
}

function isTestEnv(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
}

class BusinessGrowthStore {
  private state: BusinessGrowthStoreState = { campaigns: [], leads: [] };
  private firebaseHydrated = false;
  private lastSyncedAt = 0;
  private syncPromise: Promise<void> | null = null;
  private syncedJsonByKey = new Map<string, string>();

  private toFirestoreValue(val: any): Record<string, any> {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'string') return { stringValue: val };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
      return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
    }
    if (Array.isArray(val)) {
      return { arrayValue: { values: val.map((v) => this.toFirestoreValue(v)) } };
    }
    if (typeof val === 'object') {
      const fields: Record<string, any> = {};
      for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) fields[k] = this.toFirestoreValue(v);
      }
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }

  private toFirestoreFields(obj: Record<string, any>): Record<string, any> {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) fields[k] = this.toFirestoreValue(v);
    }
    return fields;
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

  public async ensureFresh(maxAgeMs = 300_000): Promise<void> {
    if (isTestEnv()) return;
    const effectiveMaxAge = Math.max(maxAgeMs, 300_000);
    if (this.firebaseHydrated && Date.now() - this.lastSyncedAt < effectiveMaxAge) return;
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

  private async persistDoc(collection: string, doc: Record<string, any>): Promise<void> {
    if (isTestEnv() || !doc?.id) return;
    const mapKey = `${collection}/${doc.id}`;
    const serialized = JSON.stringify(doc);
    if (this.syncedJsonByKey.get(mapKey) === serialized) return;
    try {
      const url = `${FIRESTORE_BASE}/${collection}/${encodeURIComponent(String(doc.id))}?key=${FIREBASE_API_KEY}`;
      const res = await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: this.toFirestoreFields(doc) }),
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        this.syncedJsonByKey.set(mapKey, serialized);
      }
    } catch {
      // non-fatal
    }
  }

  private async deleteDocRemote(collection: string, id: string): Promise<void> {
    if (isTestEnv() || !id) return;
    const mapKey = `${collection}/${id}`;
    try {
      const url = `${FIRESTORE_BASE}/${collection}/${encodeURIComponent(id)}?key=${FIREBASE_API_KEY}`;
      const res = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(6000) });
      if (res.ok || res.status === 404) {
        this.syncedJsonByKey.delete(mapKey);
      }
    } catch {
      // non-fatal
    }
  }

  public listCampaigns(userUid?: string): BusinessGrowthCampaign[] {
    const rows = userUid
      ? this.state.campaigns.filter((c) => c.userUid === userUid)
      : this.state.campaigns;
    return [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public getCampaign(id: string): BusinessGrowthCampaign | undefined {
    return this.state.campaigns.find((c) => c.id === id);
  }

  public getCampaignBySalesRoomSlug(slug: string): BusinessGrowthCampaign | undefined {
    const target = String(slug || '').trim().toLowerCase();
    if (!target) return undefined;
    return this.state.campaigns.find(
      (c) =>
        (c.salesRoomSlug && c.salesRoomSlug.toLowerCase() === target) ||
        c.id.toLowerCase() === target,
    );
  }

  public saveCampaign(campaign: BusinessGrowthCampaign): BusinessGrowthCampaign {
    campaign.updatedAt = new Date().toISOString();
    const idx = this.state.campaigns.findIndex((c) => c.id === campaign.id);
    if (idx >= 0) {
      this.state.campaigns[idx] = campaign;
    } else {
      this.state.campaigns.unshift(campaign);
    }
    void this.persistDoc('nexora_growth_campaigns', campaign);
    return campaign;
  }

  public async saveCampaignAndFlush(campaign: BusinessGrowthCampaign): Promise<BusinessGrowthCampaign> {
    campaign.updatedAt = new Date().toISOString();
    const idx = this.state.campaigns.findIndex((c) => c.id === campaign.id);
    if (idx >= 0) {
      this.state.campaigns[idx] = campaign;
    } else {
      this.state.campaigns.unshift(campaign);
    }
    await this.persistDoc('nexora_growth_campaigns', campaign).catch(() => undefined);
    this.lastSyncedAt = Date.now();
    return campaign;
  }

  public async deleteCampaign(id: string): Promise<boolean> {
    const before = this.state.campaigns.length;
    this.state.campaigns = this.state.campaigns.filter((c) => c.id !== id);
    const removedLeads = this.state.leads.filter((l) => l.campaignId === id);
    this.state.leads = this.state.leads.filter((l) => l.campaignId !== id);
    await Promise.all([
      this.deleteDocRemote('nexora_growth_campaigns', id),
      ...removedLeads.map((l) => this.deleteDocRemote('nexora_growth_leads', l.id)),
    ]);
    return this.state.campaigns.length < before;
  }

  public listLeads(campaignId: string): BusinessGrowthLead[] {
    return this.state.leads
      .filter((l) => l.campaignId === campaignId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public getLead(id: string): BusinessGrowthLead | undefined {
    return this.state.leads.find((l) => l.id === id);
  }

  public saveLead(lead: BusinessGrowthLead): BusinessGrowthLead {
    lead.updatedAt = new Date().toISOString();
    const idx = this.state.leads.findIndex((l) => l.id === lead.id);
    if (idx >= 0) {
      this.state.leads[idx] = lead;
    } else {
      this.state.leads.unshift(lead);
    }
    void this.persistDoc('nexora_growth_leads', lead);
    return lead;
  }

  public recomputeCampaignStats(campaignId: string): BusinessGrowthCampaignStats {
    const leads = this.listLeads(campaignId);
    const stats: BusinessGrowthCampaignStats = {
      leadsDiscovered: leads.length,
      pendingReview: leads.filter((l) => l.status === 'PENDING_REVIEW').length,
      emailsSent: leads.filter((l) => l.sequenceStepSent >= 1 && l.status !== 'BOUNCED').length,
      formsSubmitted: leads.filter((l) => Boolean(l.formProof?.registrationCompleted)).length,
      followUpsSent: leads.reduce(
        (acc, l) => acc + Math.max(0, (l.sequenceStepSent || 0) - 1),
        0,
      ),
      repliesReceived: leads.filter((l) =>
        l.thread.some((t) => t.direction === 'INBOUND' && t.intent !== 'BOUNCED'),
      ).length,
      interestedLeads: leads.filter(
        (l) => l.status === 'INTERESTED' || l.status === 'MEETING_BOOKED',
      ).length,
      meetingsBooked: leads.filter((l) => l.status === 'MEETING_BOOKED').length,
      optedOutCount: leads.filter((l) => l.status === 'OPTED_OUT').length,
    };
    const campaign = this.getCampaign(campaignId);
    if (campaign) {
      campaign.stats = stats;
      this.saveCampaign(campaign);
    }
    return stats;
  }

  public newReceiptId(): string {
    return `BIZ-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  }

  public clearForTests(): void {
    this.state = { campaigns: [], leads: [] };
    this.firebaseHydrated = false;
    this.lastSyncedAt = 0;
    this.syncedJsonByKey.clear();
  }
}

export const businessGrowthStore = new BusinessGrowthStore();
