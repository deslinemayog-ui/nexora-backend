import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import type { NexoraRepository } from '../../database/repository';
import { platformStore } from '../../modules/platform/platform.store';
import { hireAgentService } from '../../modules/hire-agent/hire-agent.service';
import { downloadFromFirebaseStorage } from '../../tools/firebase-storage.service';
import { pitchRoomService } from '../../tools/pitch-room.service';
import { logger } from '../../utils/logger';
import { whatsappAuthService, type ResolvedWhatsAppIdentity } from './whatsapp-auth.service';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

export interface SyncedUserProfile {
  userUid: string;
  displayName?: string;
  email?: string;
  phone?: string;
  location?: string;
  targetRole?: string;
  cvFileName?: string;
  cvFileSize?: number;
  portfolioUrl?: string;
  notes?: string;
  nationality?: string;
  relocationPurpose?: string;
  studyLevel?: string;
  fieldOfStudy?: string;
  companyName?: string;
  industry?: string;
  fundingStage?: string;
  targetRaise?: string;
  websiteUrl?: string;
  creditBalanceCents?: number;
}

export interface SyncedUserDocument {
  id: string;
  title: string;
  fileName: string;
  storedFileName?: string;
  docType: string;
  agentType: string;
  mimeType: string;
  fileSizeBytes?: number;
  downloadUrl?: string;
  extractedText?: string;
  localFilePath?: string;
  source: 'VAULT' | 'PITCH_ROOM' | 'TASK_GENERATED' | 'PROFILE' | 'WHATSAPP';
  createdAt: string;
}

export interface SyncedTaskMessage {
  id: string;
  role: 'USER' | 'AGENT';
  content: string;
  createdAt: string;
  files?: Array<{ fileName: string; downloadUrl?: string; docLabel?: string }>;
}

export interface SyncedUserTask {
  id: string;
  conversationId: string;
  title: string;
  agentType: string;
  status: string;
  lastMessageSnippet: string;
  messageCount: number;
  messages: SyncedTaskMessage[];
  submissionsCount: number;
  submissions: Array<{
    targetName: string;
    status: string;
    receiptId?: string;
    submittedAt?: string;
    portalUrl?: string;
  }>;
  attachedFiles: Array<{ fileName: string; downloadUrl?: string; docLabel?: string }>;
  source: 'WEB_FIRESTORE' | 'WHATSAPP_BACKEND' | 'PITCH_ROOM' | 'MEETING';
  updatedAt: string;
}

export interface AccountSyncOverview {
  profile: SyncedUserProfile | null;
  documents: SyncedUserDocument[];
  tasks: SyncedUserTask[];
  pitchRoomsCount: number;
}

function parseFirestoreVal(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map((v: any) => parseFirestoreVal(v));
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = parseFirestoreVal(v);
    }
    return out;
  }
  return undefined;
}

function toFirestoreVal(val: any): Record<string, any> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((v) => toFirestoreVal(v)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreVal(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function parseFirestoreDoc(doc: { name?: string; fields?: Record<string, any> }): Record<string, any> {
  const docId = doc.name ? doc.name.split('/').pop() || '' : '';
  const row: Record<string, any> = { id: docId };
  for (const [k, v] of Object.entries(doc.fields || {})) {
    row[k] = parseFirestoreVal(v);
  }
  return row;
}

function normalizeTimestamp(raw: unknown): string {
  if (!raw) return new Date(0).toISOString();
  if (raw instanceof Date) return raw.toISOString();
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? new Date(0).toISOString() : new Date(parsed).toISOString();
  }
  if (typeof raw === 'number') {
    return new Date(raw).toISOString();
  }
  return new Date(0).toISOString();
}

function inferMimeType(fileName: string, fallback = 'application/pdf'): string {
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (lower.endsWith('.doc')) return 'application/msword';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return fallback;
}

function inferDocTypeFromName(fileName: string, docLabel?: string): string {
  const probe = `${fileName || ''} ${docLabel || ''}`.toLowerCase();
  if (/\b(cv|resume|curriculum\s*vitae)\b/.test(probe)) return 'CV';
  if (/\b(pitch\s*deck|slides|deck)\b/.test(probe)) return 'PITCH_DECK';
  if (/\b(business\s*plan|executive\s*summary)\b/.test(probe)) return 'BUSINESS_PLAN';
  if (/\b(relocation|visa|immigration|passport)\b/.test(probe)) return 'RELOCATION_DOSSIER';
  if (/\b(motivation|statement\s*of\s*purpose|sop|transcript|academic|diploma)\b/.test(probe)) return 'ACADEMIC_DOC';
  if (/\b(cover\s*letter)\b/.test(probe)) return 'COVER_LETTER';
  return 'DOCUMENT';
}

export class WhatsAppAccountSyncService {
  /** Optional test seed store so Vitest suites can exercise Firestore tasks/profiles without network calls */
  private testFirestoreProfiles = new Map<string, SyncedUserProfile>();
  private testFirestoreTasks = new Map<string, Array<Record<string, any>>>();

  public seedTestAccountData(params: {
    userUid: string;
    profile?: Partial<SyncedUserProfile>;
    tasks?: Array<Record<string, any>>;
  }): void {
    if (params.profile) {
      this.testFirestoreProfiles.set(params.userUid, {
        userUid: params.userUid,
        ...params.profile,
      });
    }
    if (params.tasks) {
      this.testFirestoreTasks.set(params.userUid, params.tasks);
    }
  }

  public clearTestAccountData(): void {
    this.testFirestoreProfiles.clear();
    this.testFirestoreTasks.clear();
  }

  private isTestEnv(): boolean {
    return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  }

  private async runFirestoreEqualsQuery(
    collectionId: string,
    fieldPath: string,
    value: string,
    limit = 60,
  ): Promise<Array<Record<string, any>>> {
    if (!value || this.isTestEnv()) return [];
    try {
      const res = await fetch(`${FIRESTORE_BASE}:runQuery?key=${FIREBASE_API_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId }],
            where: {
              fieldFilter: {
                field: { fieldPath },
                op: 'EQUAL',
                value: { stringValue: value },
              },
            },
            limit,
          },
        }),
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return [];
      const rows = (await res.json()) as Array<{ document?: { name?: string; fields?: Record<string, any> } }>;
      const docs: Array<Record<string, any>> = [];
      for (const item of rows) {
        if (item?.document?.fields) {
          docs.push(parseFirestoreDoc(item.document));
        }
      }
      return docs;
    } catch {
      return [];
    }
  }

  public async fetchUserProfile(userUid: string): Promise<SyncedUserProfile | null> {
    if (!userUid || userUid === 'guest-user') return null;

    if (this.testFirestoreProfiles.has(userUid)) {
      return { ...this.testFirestoreProfiles.get(userUid)! };
    }
    if (this.isTestEnv() || userUid.startsWith('wa_')) return null;

    try {
      const url = `${FIRESTORE_BASE}/users/${encodeURIComponent(userUid)}?key=${FIREBASE_API_KEY}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      const doc = (await res.json()) as { name?: string; fields?: Record<string, any> };
      const data = parseFirestoreDoc(doc);
      const prereqs: Array<Record<string, any>> = Array.isArray(data.prerequisites) ? data.prerequisites : [];
      const jobP = prereqs.find((p) => p?.type === 'JOB_AGENT') || {};
      const visaP = prereqs.find((p) => p?.type === 'VISA_AGENT') || {};
      const eduP = prereqs.find((p) => p?.type === 'EDUCATION_AGENT') || {};
      const invP = prereqs.find((p) => p?.type === 'INVESTOR_AGENT') || {};

      return {
        userUid,
        displayName: data.displayName || data.fullName || undefined,
        email: data.email || undefined,
        phone: data.phone || data.phoneE164 || data.whatsappPhone || undefined,
        location: data.location || visaP.targetLocation || undefined,
        targetRole: jobP.targetRole || data.targetRole || undefined,
        cvFileName: jobP.cvFileName || data.cvFileName || undefined,
        cvFileSize: typeof jobP.cvFileSize === 'number' ? jobP.cvFileSize : undefined,
        portfolioUrl: jobP.portfolioUrl || undefined,
        notes: jobP.notes || undefined,
        nationality: visaP.nationality || data.nationality || undefined,
        relocationPurpose: visaP.relocationPurpose || undefined,
        studyLevel: eduP.studyLevel || undefined,
        fieldOfStudy: eduP.fieldOfStudy || undefined,
        companyName: invP.companyName || undefined,
        industry: invP.industry || undefined,
        fundingStage: invP.fundingStage || undefined,
        targetRaise: invP.targetRaise || undefined,
        websiteUrl: invP.websiteUrl || undefined,
        creditBalanceCents:
          typeof data.creditBalanceCents === 'number' ? data.creditBalanceCents : undefined,
      };
    } catch (err) {
      logger.debug({ err, userUid }, 'Could not load Firestore user profile for WhatsApp sync');
      return null;
    }
  }

  /**
   * Finds a REGISTERED account in Firestore `users` (never unlinked `wa_*` chatters in `nexora_whatsapp_links`).
   * Matches by:
   * 1) `nexora_whatsapp_links` ONLY where `isWebLinked === true` and `userUid` does not start with `wa_`
   * 2) Firestore `users` by `phoneDigits`, `whatsappPhone`, `phoneE164`, `phone`, or `email`
   */
  public async findRegisteredUserByPhoneOrEmail(params: {
    phoneDigits?: string;
    phoneE164?: string;
    email?: string;
  }): Promise<SyncedUserProfile | null> {
    const cleanDigits = String(params.phoneDigits || '').replace(/\D/g, '');
    const cleanE164 = params.phoneE164 || (cleanDigits ? `+${cleanDigits}` : '');
    const cleanEmail = String(params.email || '').trim().toLowerCase();

    // 1. Check test seed store first (for Vitest integration tests)
    for (const [uid, prof] of this.testFirestoreProfiles.entries()) {
      if (uid.startsWith('wa_')) continue;
      const profDigits = String(prof.phone || '').replace(/\D/g, '');
      const profEmail = String(prof.email || '').trim().toLowerCase();
      if ((cleanDigits && profDigits === cleanDigits) || (cleanEmail && profEmail === cleanEmail)) {
        return { ...prof, userUid: uid };
      }
    }

    // 2. Check ONLY explicitly web-linked records in `nexora_whatsapp_links` (never unlinked `wa_*`)
    await platformStore.ensureFresh(10_000).catch(() => undefined);
    const links = platformStore.getState().whatsappLinks;
    const linkedMatch = links.find(
      (l) =>
        l.isWebLinked === true &&
        Boolean(l.userUid) &&
        !l.userUid.startsWith('wa_') &&
        ((cleanDigits && (l.phoneDigits === cleanDigits || l.id === cleanDigits)) ||
          (cleanEmail && (l.email || '').trim().toLowerCase() === cleanEmail)),
    );
    if (linkedMatch) {
      const profile = await this.fetchUserProfile(linkedMatch.userUid);
      if (profile) return profile;
      return {
        userUid: linkedMatch.userUid,
        displayName: linkedMatch.displayName,
        email: linkedMatch.email,
        phone: linkedMatch.phoneE164 || cleanE164 || undefined,
      };
    }

    if (this.isTestEnv()) return null;

    // 3. Query Firestore `users` directly by phone variants or email
    const queries: Array<[string, string]> = [];
    if (cleanDigits) {
      queries.push(['phoneDigits', cleanDigits]);
      queries.push(['whatsappPhone', cleanDigits]);
      queries.push(['phone', cleanDigits]);
    }
    if (cleanE164) {
      queries.push(['phoneE164', cleanE164]);
      queries.push(['phone', cleanE164]);
      queries.push(['whatsappPhone', cleanE164]);
    }
    if (cleanEmail && cleanEmail.includes('@')) {
      queries.push(['email', cleanEmail]);
    }

    for (const [field, val] of queries) {
      const rows = await this.runFirestoreEqualsQuery('users', field, val, 3);
      const hit = rows.find((r) => r.id && !String(r.id).startsWith('wa_'));
      if (hit) {
        const uid = String(hit.id);
        const profile = (await this.fetchUserProfile(uid)) || {
          userUid: uid,
          displayName: hit.displayName || hit.fullName || undefined,
          email: hit.email || undefined,
          phone: hit.phone || hit.phoneE164 || cleanE164 || undefined,
          creditBalanceCents:
            typeof hit.creditBalanceCents === 'number' ? hit.creditBalanceCents : undefined,
        };
        if (cleanDigits) {
          whatsappAuthService.bindPhoneToWebAccount({
            phoneOrJid: cleanDigits,
            userUid: uid,
            email: profile.email || cleanEmail || undefined,
            displayName: profile.displayName,
          });
        }
        return profile;
      }
    }

    return null;
  }

  /**
   * Creates or updates a unified user record in Firestore `users/{uid}` (single source of truth + 1 wallet),
   * and binds `nexora_whatsapp_links` (`isWebLinked: true`) when a phone number is present.
   */
  public async registerOrUpdateUserInFirestore(params: {
    userUid?: string;
    fullName?: string;
    email?: string;
    phoneDigits?: string;
    phoneE164?: string;
    targetRole?: string;
    targetCountry?: string;
    location?: string;
    nationality?: string;
    source?: string;
  }): Promise<SyncedUserProfile> {
    const cleanDigits = String(params.phoneDigits || '').replace(/\D/g, '');
    const cleanE164 = params.phoneE164 || (cleanDigits ? `+${cleanDigits}` : '');
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const cleanName = String(params.fullName || '').trim();

    let existing: SyncedUserProfile | null = null;
    if (params.userUid && !params.userUid.startsWith('wa_')) {
      existing = await this.fetchUserProfile(params.userUid);
    }
    if (!existing) {
      existing = await this.findRegisteredUserByPhoneOrEmail({
        phoneDigits: cleanDigits,
        phoneE164: cleanE164,
        email: cleanEmail,
      });
    }

    const isNew = !existing;
    const uid =
      existing?.userUid ||
      (params.userUid && !params.userUid.startsWith('wa_') ? params.userUid : '') ||
      (cleanDigits ? `usr_${cleanDigits}` : `usr_${crypto.randomBytes(8).toString('hex')}`);

    const nowIso = new Date().toISOString();
    const merged: SyncedUserProfile = {
      ...(existing || {}),
      userUid: uid,
      displayName: cleanName || existing?.displayName,
      email: cleanEmail || existing?.email,
      phone: cleanE164 || existing?.phone,
      location: params.location || existing?.location,
      targetRole: params.targetRole || existing?.targetRole,
      nationality: params.nationality || existing?.nationality,
      creditBalanceCents: existing?.creditBalanceCents ?? 0,
    };

    if (this.isTestEnv()) {
      this.testFirestoreProfiles.set(uid, merged);
    } else {
      const fields: Record<string, any> = {
        uid: toFirestoreVal(uid),
        updatedAt: toFirestoreVal(nowIso),
      };
      if (isNew) {
        fields.createdAt = toFirestoreVal(nowIso);
        fields.creditBalanceCents = toFirestoreVal(0);
        fields.role = toFirestoreVal('candidate');
        fields.source = toFirestoreVal(params.source || 'vapi');
      }
      if (merged.displayName) {
        fields.displayName = toFirestoreVal(merged.displayName);
        fields.fullName = toFirestoreVal(merged.displayName);
      }
      if (merged.email) fields.email = toFirestoreVal(merged.email);
      if (cleanDigits) {
        fields.phoneDigits = toFirestoreVal(cleanDigits);
        fields.whatsappPhone = toFirestoreVal(cleanDigits);
      }
      if (cleanE164) {
        fields.phoneE164 = toFirestoreVal(cleanE164);
        fields.phone = toFirestoreVal(cleanE164);
      }
      if (merged.location) fields.location = toFirestoreVal(merged.location);
      if (merged.targetRole) fields.targetRole = toFirestoreVal(merged.targetRole);
      if (merged.nationality) fields.nationality = toFirestoreVal(merged.nationality);

      const mask = Object.keys(fields)
        .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
        .join('&');
      const url = `${FIRESTORE_BASE}/users/${encodeURIComponent(uid)}?${mask}&key=${FIREBASE_API_KEY}`;
      await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields }),
        signal: AbortSignal.timeout(6000),
      }).catch((err) => {
        logger.warn({ err, uid }, 'Failed to persist unified user to Firestore users collection');
      });
    }

    if (cleanDigits) {
      whatsappAuthService.bindPhoneToWebAccount({
        phoneOrJid: cleanDigits,
        userUid: uid,
        email: merged.email,
        displayName: merged.displayName,
      });
    }

    return merged;
  }

  private async fetchRawFirestoreTasks(userUid: string): Promise<Array<Record<string, any>>> {
    if (!userUid || userUid === 'guest-user') return [];
    if (this.testFirestoreTasks.has(userUid)) {
      return this.testFirestoreTasks.get(userUid)!;
    }
    if (this.isTestEnv()) return [];

    // Primary: indexed fieldFilter query strictly isolated to this userId
    const queried = await this.runFirestoreEqualsQuery('tasks', 'userId', userUid, 60);
    if (queried.length > 0) return queried;

    // Fallback: collection scan strictly filtered by userId === userUid
    const all = await platformStore.fetchFirestoreCollection('tasks');
    return all.filter((t) => String(t.userId || '') === userUid);
  }

  private async fetchRawFirestoreSubmissions(
    userUid: string,
    email?: string,
  ): Promise<Array<Record<string, any>>> {
    if (this.isTestEnv()) return [];
    const results = new Map<string, Record<string, any>>();
    if (userUid && userUid !== 'guest-user') {
      const byUid = await this.runFirestoreEqualsQuery('nexora_submissions', 'userUid', userUid, 50);
      for (const s of byUid) results.set(String(s.id || s.receiptId || Math.random()), s);
    }
    if (email && email.includes('@')) {
      const byEmail = await this.runFirestoreEqualsQuery(
        'nexora_submissions',
        'customerEmail',
        email.trim().toLowerCase(),
        50,
      );
      for (const s of byEmail) results.set(String(s.id || s.receiptId || Math.random()), s);
    }
    return Array.from(results.values());
  }

  /**
   * Lists ALL documents belonging to this user across:
   * - Supporting Documents Vault (`nexora_supporting_docs`)
   * - Founder Pitch Rooms (Pitch Deck & Business Plan PDFs)
   * - Assessment Transcripts
   * - Firestore Tasks (generated PDFs & attached CVs)
   * - User Profile saved CV
   * - WhatsApp / Backend Document Repository
   */
  public async listUserDocuments(params: {
    userUid: string;
    email?: string;
    customerId?: string;
    repository?: NexoraRepository;
  }): Promise<SyncedUserDocument[]> {
    const { userUid, customerId, repository } = params;
    await platformStore.ensureFresh(15_000).catch(() => undefined);

    const [profile, fbTasks, repoDocs] = await Promise.all([
      this.fetchUserProfile(userUid),
      this.fetchRawFirestoreTasks(userUid),
      customerId && repository
        ? repository.listDocumentsForTenant(customerId).catch(() => [])
        : Promise.resolve([]),
    ]);

    const seenKeys = new Set<string>();
    const docs: SyncedUserDocument[] = [];

    const addDoc = (doc: SyncedUserDocument) => {
      const cleanName = (doc.fileName || '').trim();
      if (!cleanName) return;
      const dedupeKey = `${cleanName.toLowerCase()}::${(doc.storedFileName || doc.docType || '').toLowerCase()}`;
      const simpleNameKey = cleanName.toLowerCase();
      if (seenKeys.has(dedupeKey) || seenKeys.has(simpleNameKey)) return;
      seenKeys.add(dedupeKey);
      seenKeys.add(simpleNameKey);
      docs.push(doc);
    };

    // 1. Supporting Documents Vault (Web + WhatsApp uploads)
    const state = platformStore.getState();
    const vaultDocs = state.supportingDocuments.filter((d) => d.userUid === userUid);
    for (const d of vaultDocs) {
      addDoc({
        id: d.id,
        title: d.label || d.fileName,
        fileName: d.fileName,
        storedFileName: d.storedFileName,
        docType: d.docType || inferDocTypeFromName(d.fileName, d.label),
        agentType: d.agentType || 'JOB_AGENT',
        mimeType: d.mimeType || inferMimeType(d.fileName),
        fileSizeBytes: d.fileSizeBytes,
        downloadUrl: d.downloadUrl,
        source: 'VAULT',
        createdAt: normalizeTimestamp(d.createdAt),
      });
    }

    // 2. Pitch Room Deliverables (Pitch Decks & Business Plans)
    const rooms = pitchRoomService.listFounderPitchRooms(userUid);
    for (const room of rooms) {
      if (room.pitchDeckFileName || room.pitchDeckPdfUrl) {
        const fn = room.pitchDeckFileName || `${room.slug}_pitch_deck.pdf`;
        addDoc({
          id: `pr-deck-${room.id}`,
          title: `Pitch Deck — ${room.companyName}`,
          fileName: fn,
          storedFileName: path.basename(fn),
          docType: 'PITCH_DECK',
          agentType: 'INVESTOR_AGENT',
          mimeType: 'application/pdf',
          downloadUrl: room.pitchDeckPdfUrl,
          source: 'PITCH_ROOM',
          createdAt: normalizeTimestamp(room.updatedAt || room.createdAt),
        });
      }
      if (room.businessPlanFileName || room.businessPlanPdfUrl) {
        const fn = room.businessPlanFileName || `${room.slug}_business_plan.pdf`;
        addDoc({
          id: `pr-plan-${room.id}`,
          title: `Business Plan — ${room.companyName}`,
          fileName: fn,
          storedFileName: path.basename(fn),
          docType: 'BUSINESS_PLAN',
          agentType: 'INVESTOR_AGENT',
          mimeType: 'application/pdf',
          downloadUrl: room.businessPlanPdfUrl,
          source: 'PITCH_ROOM',
          createdAt: normalizeTimestamp(room.updatedAt || room.createdAt),
        });
      }
    }

    // 3. Assessment Transcripts
    const transcripts = state.transcripts.filter((t) => t.userUid === userUid && (t.pdfFileName || t.pdfDownloadUrl));
    for (const tr of transcripts) {
      const fn = tr.pdfFileName || `Transcript_${tr.id}.pdf`;
      addDoc({
        id: `tr-${tr.id}`,
        title: `Transcript — ${tr.assignmentTitle}`,
        fileName: fn,
        storedFileName: path.basename(fn),
        docType: 'TRANSCRIPT',
        agentType: 'JOB_AGENT',
        mimeType: 'application/pdf',
        downloadUrl: tr.pdfDownloadUrl,
        source: 'VAULT',
        createdAt: normalizeTimestamp(tr.createdAt),
      });
    }

    // 4. WhatsApp / Backend Repository Documents (contain extractedText already!)
    for (const rd of repoDocs) {
      addDoc({
        id: `repo-${rd.id}`,
        title: rd.documentType === 'CV' ? `CV: ${rd.originalFileName}` : rd.originalFileName,
        fileName: rd.originalFileName,
        storedFileName: path.basename(rd.originalFileName),
        docType: rd.documentType || inferDocTypeFromName(rd.originalFileName),
        agentType: rd.documentType === 'CV' ? 'JOB_AGENT' : 'JOB_AGENT',
        mimeType: rd.mimeType || inferMimeType(rd.originalFileName),
        fileSizeBytes: rd.fileSizeBytes,
        extractedText: rd.extractedText || undefined,
        source: 'WHATSAPP',
        createdAt: normalizeTimestamp(rd.createdAt),
      });
    }

    // 5. Generated PDFs & Attached Files inside Firestore Tasks
    for (const task of fbTasks) {
      const taskAgent = String(task.agentType || 'JOB_AGENT');
      const msgs: any[] = Array.isArray(task.messages) ? task.messages : [];
      for (const m of msgs) {
        const genDocs = [
          ...(Array.isArray(m?.generatedDocuments) ? m.generatedDocuments : []),
          ...(m?.generatedDocument ? [m.generatedDocument] : []),
        ];
        for (const gd of genDocs) {
          if (!gd?.fileName) continue;
          addDoc({
            id: `taskdoc-${task.id || 't'}-${gd.fileName}`,
            title: gd.docLabel || gd.fileName,
            fileName: gd.fileName,
            storedFileName: path.basename(gd.fileName),
            docType: inferDocTypeFromName(gd.fileName, gd.docLabel),
            agentType: taskAgent,
            mimeType: inferMimeType(gd.fileName),
            fileSizeBytes: typeof gd.fileSizeBytes === 'number' ? gd.fileSizeBytes : undefined,
            downloadUrl: gd.downloadUrl || undefined,
            source: 'TASK_GENERATED',
            createdAt: normalizeTimestamp(m.createdAt || task.updatedAt),
          });
        }

        const attached: any[] = Array.isArray(m?.attachedDocs) ? m.attachedDocs : [];
        for (const a of attached) {
          if (!a?.fileName) continue;
          addDoc({
            id: `att-${task.id || 't'}-${a.fileName}`,
            title: a.fileName,
            fileName: a.fileName,
            storedFileName: path.basename(a.fileName),
            docType: inferDocTypeFromName(a.fileName),
            agentType: taskAgent,
            mimeType: a.mimeType || inferMimeType(a.fileName),
            fileSizeBytes: typeof a.fileSizeBytes === 'number' ? a.fileSizeBytes : undefined,
            source: 'TASK_GENERATED',
            createdAt: normalizeTimestamp(m.createdAt || task.updatedAt),
          });
        }
      }

      if (task.candidate?.cvFileName) {
        addDoc({
          id: `cand-cv-${task.id || 't'}`,
          title: `Saved CV (${task.candidate.cvFileName})`,
          fileName: String(task.candidate.cvFileName),
          storedFileName: path.basename(String(task.candidate.cvFileName)),
          docType: 'CV',
          agentType: 'JOB_AGENT',
          mimeType: inferMimeType(String(task.candidate.cvFileName)),
          fileSizeBytes: typeof task.candidate.cvFileSize === 'number' ? task.candidate.cvFileSize : undefined,
          extractedText: typeof task.candidate.notes === 'string' && task.candidate.notes.length > 60 ? task.candidate.notes : undefined,
          source: 'PROFILE',
          createdAt: normalizeTimestamp(task.updatedAt),
        });
      }
    }

    // 6. Saved CV from Firestore users/{uid} prerequisites
    if (profile?.cvFileName) {
      addDoc({
        id: `profile-cv-${userUid}`,
        title: `Profile CV (${profile.cvFileName})`,
        fileName: profile.cvFileName,
        storedFileName: path.basename(profile.cvFileName),
        docType: 'CV',
        agentType: 'JOB_AGENT',
        mimeType: inferMimeType(profile.cvFileName),
        fileSizeBytes: profile.cvFileSize,
        extractedText: profile.notes && profile.notes.length > 60 ? profile.notes : undefined,
        source: 'PROFILE',
        createdAt: new Date().toISOString(),
      });
    }

    // Prioritize CVs & downloadable Vault/Pitch Room docs, then newest first
    const priorityScore = (d: SyncedUserDocument): number => {
      let score = 0;
      if (d.docType === 'CV') score += 50;
      if (d.source === 'VAULT' || d.source === 'PITCH_ROOM') score += 30;
      if (d.downloadUrl || d.localFilePath) score += 15;
      return score;
    };

    return docs.sort((a, b) => {
      const diff = priorityScore(b) - priorityScore(a);
      if (diff !== 0) return diff;
      return b.createdAt.localeCompare(a.createdAt);
    });
  }

  /**
   * Loads the actual file binary for a synced document so WhatsApp can deliver it directly as a PDF/DOCX attachment!
   */
  public async loadDocumentBuffer(doc: SyncedUserDocument): Promise<{ buffer: Buffer; mimeType: string; fileName: string } | null> {
    const safeStored = doc.storedFileName ? path.basename(doc.storedFileName) : '';
    const safeOrig = path.basename(doc.fileName || 'document.pdf');

    const localCandidates = [
      doc.localFilePath || '',
      safeStored ? path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents', safeStored) : '',
      safeOrig ? path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents', safeOrig) : '',
      safeStored ? path.resolve(process.cwd(), 'storage', 'documents', safeStored) : '',
      safeOrig ? path.resolve(process.cwd(), 'storage', 'documents', safeOrig) : '',
    ].filter(Boolean);

    for (const filePath of localCandidates) {
      const buf = await fs.readFile(filePath).catch(() => null);
      if (buf && buf.byteLength > 0) {
        return { buffer: buf, mimeType: doc.mimeType || inferMimeType(safeOrig), fileName: doc.fileName };
      }
    }

    if (!this.isTestEnv()) {
      for (const name of [safeStored, safeOrig].filter(Boolean)) {
        const remote = await downloadFromFirebaseStorage(`documents/${name}`).catch(() => null);
        if (remote?.buffer && remote.buffer.byteLength > 0) {
          return {
            buffer: remote.buffer,
            mimeType: remote.contentType || doc.mimeType || inferMimeType(safeOrig),
            fileName: doc.fileName,
          };
        }
      }

      if (doc.downloadUrl && /^https?:\/\//i.test(doc.downloadUrl)) {
        try {
          const res = await fetch(doc.downloadUrl, { signal: AbortSignal.timeout(15000) });
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.byteLength > 0) {
              const ct = res.headers.get('content-type')?.split(';')[0]?.trim();
              return {
                buffer: buf,
                mimeType: ct || doc.mimeType || inferMimeType(safeOrig),
                fileName: doc.fileName,
              };
            }
          }
        } catch {
          // non-fatal
        }
      }
    }

    return null;
  }

  /**
   * Extracts clean text from a synced document (CV, Business Plan, Transcript, etc.) so an AI Agent
   * can immediately work with it on WhatsApp without the user re-uploading anything!
   */
  public async loadDocumentText(doc: SyncedUserDocument): Promise<string> {
    if (doc.extractedText && doc.extractedText.trim().length > 20) {
      return doc.extractedText.trim();
    }

    const loaded = await this.loadDocumentBuffer(doc);
    if (!loaded) return '';

    const mime = loaded.mimeType.toLowerCase();
    const fn = loaded.fileName.toLowerCase();

    try {
      if (mime.includes('text/') || fn.endsWith('.txt') || fn.endsWith('.md')) {
        const text = loaded.buffer.toString('utf8').trim();
        doc.extractedText = text;
        return text;
      }

      if (mime.includes('pdf') || fn.endsWith('.pdf')) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pdfParseMod = await import('pdf-parse').catch(() => null);
        const pdfParseFn = (pdfParseMod as any)?.default || pdfParseMod;
        if (typeof pdfParseFn === 'function') {
          const parsed = await pdfParseFn(loaded.buffer).catch(() => null);
          const extracted = String(parsed?.text || '').replace(/\s+\n/g, '\n').trim();
          if (extracted.length > 15) {
            doc.extractedText = extracted;
            return extracted;
          }
        }
      }

      if (fn.endsWith('.docx') || mime.includes('wordprocessingml')) {
        const zlib = await import('zlib');
        const buf = loaded.buffer;
        let offset = 0;
        while (offset + 30 < buf.length) {
          if (buf.readUInt32LE(offset) === 0x04034b50) {
            const compression = buf.readUInt16LE(offset + 8);
            const compSize = buf.readUInt32LE(offset + 18);
            const nameLen = buf.readUInt16LE(offset + 26);
            const extraLen = buf.readUInt16LE(offset + 28);
            const entryName = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
            const dataStart = offset + 30 + nameLen + extraLen;
            const dataEnd = dataStart + compSize;
            if (entryName === 'word/document.xml' && compSize > 0 && dataEnd <= buf.length) {
              const rawChunk = buf.subarray(dataStart, dataEnd);
              const xml =
                compression === 8
                  ? zlib.inflateRawSync(rawChunk).toString('utf8')
                  : rawChunk.toString('utf8');
              const extracted = xml
                .replace(/<\/w:p>/g, '\n')
                .replace(/<[^>]+>/g, ' ')
                .replace(/\s{2,}/g, ' ')
                .trim();
              if (extracted.length > 15) {
                doc.extractedText = extracted;
                return extracted;
              }
            }
            offset = dataEnd > offset ? dataEnd : offset + 1;
          } else {
            offset += 1;
          }
        }
      }
    } catch (err) {
      logger.debug({ err, fileName: doc.fileName }, 'Could not extract text from synced document');
    }

    return '';
  }

  /**
   * Lists ALL previous & active tasks across Web Firestore (`tasks`), Submissions (`nexora_submissions`),
   * WhatsApp Backend Projects, Pitch Rooms, and AI Video Meetings — with full readable messages!
   */
  public async listUserTasks(params: {
    userUid: string;
    email?: string;
    customerId?: string;
    repository?: NexoraRepository;
  }): Promise<SyncedUserTask[]> {
    const { userUid, email, customerId, repository } = params;
    await platformStore.ensureFresh(15_000).catch(() => undefined);

    const [fbTasks, fbSubmissions, backendProjects, meetingsDash] = await Promise.all([
      this.fetchRawFirestoreTasks(userUid),
      this.fetchRawFirestoreSubmissions(userUid, email),
      customerId && repository
        ? repository.listCustomerProjects(customerId).catch(() => [])
        : Promise.resolve([]),
      hireAgentService
        .getDashboard({ userUid, email })
        .catch(() => ({ meetings: [] as any[] })),
    ]);

    const subsByConv = new Map<string, SyncedUserTask['submissions']>();
    for (const s of fbSubmissions) {
      const cid = String(s.conversationId || '');
      if (!cid) continue;
      const list = subsByConv.get(cid) || [];
      list.push({
        targetName: String(s.targetName || s.companyName || 'Submission'),
        status: String(s.status || 'SUBMITTED'),
        receiptId: s.receiptId ? String(s.receiptId) : undefined,
        submittedAt: normalizeTimestamp(s.submittedAt || s.createdAt),
        portalUrl: s.portalUrl ? String(s.portalUrl) : undefined,
      });
      subsByConv.set(cid, list);
    }

    const tasksById = new Map<string, SyncedUserTask>();

    // 1. Web Firestore Tasks (primary persistent history with full messages[])
    for (const t of fbTasks) {
      const id = String(t.id || t.conversationId || `task-${Date.now()}`);
      const convId = String(t.conversationId || id);
      const rawMsgs: any[] = Array.isArray(t.messages) ? t.messages : [];
      const attachedFiles: SyncedUserTask['attachedFiles'] = [];
      const seenFiles = new Set<string>();

      const messages: SyncedTaskMessage[] = rawMsgs
        .map((m, idx): SyncedTaskMessage | null => {
          const content = String(m?.content || m?.text || '').trim();
          const dir = String(m?.direction || m?.role || '').toUpperCase();
          const role: 'USER' | 'AGENT' =
            dir === 'INBOUND' || dir === 'USER' || dir === 'CUSTOMER' ? 'USER' : 'AGENT';

          const msgFiles: Array<{ fileName: string; downloadUrl?: string; docLabel?: string }> = [];
          const genList = [
            ...(Array.isArray(m?.generatedDocuments) ? m.generatedDocuments : []),
            ...(m?.generatedDocument ? [m.generatedDocument] : []),
          ];
          for (const g of genList) {
            if (g?.fileName) {
              const f = { fileName: String(g.fileName), downloadUrl: g.downloadUrl, docLabel: g.docLabel };
              msgFiles.push(f);
              if (!seenFiles.has(f.fileName.toLowerCase())) {
                seenFiles.add(f.fileName.toLowerCase());
                attachedFiles.push(f);
              }
            }
          }
          for (const a of Array.isArray(m?.attachedDocs) ? m.attachedDocs : []) {
            if (a?.fileName) {
              const f = { fileName: String(a.fileName) };
              msgFiles.push(f);
              if (!seenFiles.has(f.fileName.toLowerCase())) {
                seenFiles.add(f.fileName.toLowerCase());
                attachedFiles.push(f);
              }
            }
          }

          if (!content && msgFiles.length === 0) return null;
          return {
            id: String(m?.id || `${id}-m-${idx}`),
            role,
            content: content || `📎 Attached: ${msgFiles.map((f) => f.fileName).join(', ')}`,
            createdAt: normalizeTimestamp(m?.createdAt || t.updatedAt),
            files: msgFiles.length > 0 ? msgFiles : undefined,
          };
        })
        .filter((x): x is SyncedTaskMessage => Boolean(x));

      const taskTargets: SyncedUserTask['submissions'] = Array.isArray(t.targets)
        ? t.targets.map((s: any) => ({
            targetName: String(s?.targetName || s?.name || 'Target'),
            status: String(s?.status || 'SUBMITTED'),
            receiptId: s?.receiptId ? String(s.receiptId) : undefined,
            submittedAt: s?.submittedAt ? normalizeTimestamp(s.submittedAt) : undefined,
            portalUrl: s?.portalUrl ? String(s.portalUrl) : undefined,
          }))
        : [];
      const mergedSubs = [...taskTargets, ...(subsByConv.get(convId) || [])];
      const dedupSubs = mergedSubs.filter(
        (s, idx, arr) =>
          arr.findIndex(
            (o) =>
              (s.receiptId && o.receiptId === s.receiptId) ||
              o.targetName.toLowerCase() === s.targetName.toLowerCase(),
          ) === idx,
      );

      const lastMsg = messages[messages.length - 1];
      tasksById.set(convId, {
        id,
        conversationId: convId,
        title: String(t.title || 'Saved Task'),
        agentType: String(t.agentType || 'JOB_AGENT'),
        status: String(t.status || 'IN_PROGRESS'),
        lastMessageSnippet:
          String(t.lastMessageSnippet || lastMsg?.content || 'Tap to view details').slice(0, 140),
        messageCount: messages.length,
        messages,
        submissionsCount: dedupSubs.length,
        submissions: dedupSubs,
        attachedFiles,
        source: 'WEB_FIRESTORE',
        updatedAt: normalizeTimestamp(t.updatedAt || t.createdAt || lastMsg?.createdAt),
      });
    }

    // 2. Backend In-Session WhatsApp Projects
    if (customerId && repository) {
      for (const bundle of backendProjects) {
        const proj = bundle.project;
        if (tasksById.has(proj.id)) continue;
        const conv = await repository
          .findOrCreateActiveConversation(customerId, (cid) => `wa:${cid}`)
          .catch(() => null);
        const convMsgs = conv
          ? await repository.listConversationMessages(customerId, conv.id, 30).catch(() => [])
          : [];
        const projMsgs = convMsgs
          .filter((m) => !m.projectId || m.projectId === proj.id)
          .map((m) => ({
            id: m.id,
            role: (m.direction === 'INBOUND' ? 'USER' : 'AGENT') as 'USER' | 'AGENT',
            content: m.content,
            createdAt: normalizeTimestamp(m.createdAt),
          }));

        tasksById.set(proj.id, {
          id: proj.id,
          conversationId: conv?.id || proj.id,
          title: proj.title,
          agentType: String(proj.assignedSpecialist || 'JOB_AGENT'),
          status: String(proj.status || 'IN_PROGRESS'),
          lastMessageSnippet: projMsgs[projMsgs.length - 1]?.content?.slice(0, 140) || proj.objective.slice(0, 140),
          messageCount: projMsgs.length,
          messages: projMsgs,
          submissionsCount: 0,
          submissions: [],
          attachedFiles: [],
          source: 'WHATSAPP_BACKEND',
          updatedAt: normalizeTimestamp(proj.updatedAt || proj.createdAt),
        });
      }
    }

    // 3. Founder Pitch Rooms (ensure Pitch Rooms always appear in Tasks & History even if no Firestore task doc exists)
    const rooms = pitchRoomService.listFounderPitchRooms(userUid);
    for (const room of rooms) {
      const existingInvestorTask = Array.from(tasksById.values()).find(
        (t) =>
          t.agentType === 'INVESTOR_AGENT' &&
          t.title.toLowerCase().includes(room.companyName.toLowerCase()),
      );
      if (existingInvestorTask) {
        if (room.pitchDeckFileName && !existingInvestorTask.attachedFiles.some((f) => f.fileName === room.pitchDeckFileName)) {
          existingInvestorTask.attachedFiles.push({
            fileName: room.pitchDeckFileName,
            downloadUrl: room.pitchDeckPdfUrl,
            docLabel: `Pitch Deck — ${room.companyName}`,
          });
        }
        if (room.businessPlanFileName && !existingInvestorTask.attachedFiles.some((f) => f.fileName === room.businessPlanFileName)) {
          existingInvestorTask.attachedFiles.push({
            fileName: room.businessPlanFileName,
            downloadUrl: room.businessPlanPdfUrl,
            docLabel: `Business Plan — ${room.companyName}`,
          });
        }
        continue;
      }

      const files: SyncedUserTask['attachedFiles'] = [];
      if (room.pitchDeckFileName) {
        files.push({
          fileName: room.pitchDeckFileName,
          downloadUrl: room.pitchDeckPdfUrl,
          docLabel: `Pitch Deck — ${room.companyName}`,
        });
      }
      if (room.businessPlanFileName) {
        files.push({
          fileName: room.businessPlanFileName,
          downloadUrl: room.businessPlanPdfUrl,
          docLabel: `Business Plan — ${room.companyName}`,
        });
      }

      const qaMsgs: SyncedTaskMessage[] = (room.qaLogs || []).flatMap((qa, idx) => [
        {
          id: `${room.id}-q-${idx}`,
          role: 'USER' as const,
          content: `[Investor Q&A — ${qa.viewerLabel || 'Investor'}]: ${qa.question}`,
          createdAt: normalizeTimestamp(qa.askedAt),
        },
        {
          id: `${room.id}-a-${idx}`,
          role: 'AGENT' as const,
          content: qa.answer,
          createdAt: normalizeTimestamp(qa.askedAt),
        },
      ]);

      tasksById.set(`pitchroom-${room.id}`, {
        id: `pitchroom-${room.id}`,
        conversationId: `pitchroom-${room.id}`,
        title: `Pitch Studio: ${room.companyName}`,
        agentType: 'INVESTOR_AGENT',
        status: room.icEvaluation ? `IC ${room.icEvaluation.score}/100` : 'ACTIVE',
        lastMessageSnippet: `${room.fundingStage} • ${room.targetRaise} • ${room.tagline || room.industry}`.slice(0, 140),
        messageCount: qaMsgs.length,
        messages: qaMsgs,
        submissionsCount: 0,
        submissions: [],
        attachedFiles: files,
        source: 'PITCH_ROOM',
        updatedAt: normalizeTimestamp(room.updatedAt || room.createdAt),
      });
    }

    // 4. AI Video Meetings (`MEETING_AGENT`)
    for (const m of (meetingsDash.meetings || []).slice(0, 5)) {
      const mId = `meeting-${m.id}`;
      if (tasksById.has(mId)) continue;
      const msgs: SyncedTaskMessage[] = [];
      if (m.instructions) {
        msgs.push({
          id: `${mId}-brief`,
          role: 'USER',
          content: `Meeting Brief: ${m.instructions}`,
          createdAt: normalizeTimestamp(m.createdAt),
        });
      }
      if (m.summary) {
        msgs.push({
          id: `${mId}-summary`,
          role: 'AGENT',
          content: `Meeting Summary:\n${m.summary}`,
          createdAt: normalizeTimestamp(m.endedAt || m.updatedAt || m.createdAt),
        });
      }
      tasksById.set(mId, {
        id: mId,
        conversationId: mId,
        title: `AI Meeting: ${m.title || m.agentName || 'Video Call'}`,
        agentType: 'MEETING_AGENT',
        status: String(m.status || 'SCHEDULED'),
        lastMessageSnippet: m.summary ? String(m.summary).slice(0, 120) : `Agent: ${m.agentName}`,
        messageCount: msgs.length,
        messages: msgs,
        submissionsCount: 0,
        submissions: [],
        attachedFiles: [],
        source: 'MEETING',
        updatedAt: normalizeTimestamp(m.updatedAt || m.createdAt),
      });
    }

    // Hydrate messages from Firestore `nexora_messages` for any Firestore task whose inline `messages` array is empty
    const tasksList = Array.from(tasksById.values());
    if (!this.isTestEnv()) {
      const sparseTasks = tasksList.filter((t) => t.source === 'WEB_FIRESTORE' && t.messages.length === 0).slice(0, 5);
      await Promise.all(
        sparseTasks.map(async (t) => {
          const remoteMsgs = await this.runFirestoreEqualsQuery('nexora_messages', 'conversationId', t.conversationId, 30);
          if (remoteMsgs.length > 0) {
            t.messages = remoteMsgs
              .sort((a, b) => normalizeTimestamp(a.createdAt).localeCompare(normalizeTimestamp(b.createdAt)))
              .map(
                (m, idx): SyncedTaskMessage => ({
                  id: String(m.id || `${t.id}-nm-${idx}`),
                  role: String(m.direction || '').toUpperCase() === 'INBOUND' ? 'USER' : 'AGENT',
                  content: String(m.content || '').trim(),
                  createdAt: normalizeTimestamp(m.createdAt),
                }),
              )
              .filter((m) => Boolean(m.content));
            t.messageCount = t.messages.length;
            if (t.messages.length > 0) {
              t.lastMessageSnippet = t.messages[t.messages.length - 1]!.content.slice(0, 140);
            }
          }
        }),
      );
    }

    return tasksList.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public async getAccountOverview(params: {
    userUid: string;
    email?: string;
    customerId?: string;
    repository?: NexoraRepository;
  }): Promise<AccountSyncOverview> {
    const [profile, documents, tasks] = await Promise.all([
      this.fetchUserProfile(params.userUid),
      this.listUserDocuments(params),
      this.listUserTasks(params),
    ]);
    const pitchRoomsCount = pitchRoomService.listFounderPitchRooms(params.userUid).length;
    return { profile, documents, tasks, pitchRoomsCount };
  }

  /**
   * Hydrates an existing Web user's Firestore profile & prerequisites directly into the WhatsApp
   * session's CustomerProfile so specialist agents know their name, email, role, location & company immediately!
   */
  public async hydrateCustomerProfileFromAccount(params: {
    identity: ResolvedWhatsAppIdentity;
    customerId: string;
    repository: NexoraRepository;
  }): Promise<SyncedUserProfile | null> {
    const profile = await this.fetchUserProfile(params.identity.userUid);
    if (!profile) return null;

    try {
      const existing = await params.repository.getCustomerProfile(params.customerId, params.customerId);
      const patch: Record<string, any> = {};
      if (profile.displayName && (!existing.fullName || /^guest|customer|applicant/i.test(existing.fullName))) {
        patch.fullName = profile.displayName;
      }
      if (profile.email && !existing.email) {
        patch.email = profile.email;
      }
      if (profile.location && !existing.countryOfResidence) {
        patch.countryOfResidence = profile.location;
      }
      if (profile.nationality && !existing.nationality) {
        patch.nationality = profile.nationality;
      }
      if (profile.targetRole && !existing.currentOccupation) {
        patch.currentOccupation = profile.targetRole;
      }
      if (profile.companyName && !existing.businessDetails) {
        patch.businessDetails = {
          companyName: profile.companyName,
          industry: profile.industry || '',
          fundingStage: profile.fundingStage || '',
          targetRaise: profile.targetRaise || '',
          websiteUrl: profile.websiteUrl || '',
        };
      }
      if (Object.keys(patch).length > 0) {
        await params.repository.updateCustomerProfile(params.customerId, patch);
      }
    } catch (err) {
      logger.debug({ err, userUid: params.identity.userUid }, 'Non-fatal error hydrating WhatsApp customer profile');
    }

    return profile;
  }

  /**
   * Bidirectional sync: when a linked user continues an existing Web Firestore task from WhatsApp,
   * append their new WhatsApp turn + agent reply directly into `tasks/{taskId}` so Web stays 100% up to date!
   */
  public async appendTurnToFirestoreTask(params: {
    taskId: string;
    userUid: string;
    userMessage: string;
    agentMessage: string;
    agentType: string;
  }): Promise<void> {
    if (!params.taskId || !params.userUid || params.userUid.startsWith('wa_')) return;

    const now = new Date().toISOString();
    const newMsgs = [
      {
        id: `wa-in-${Date.now()}`,
        direction: 'INBOUND',
        messageType: 'TEXT',
        content: params.userMessage,
        createdAt: now,
      },
      {
        id: `wa-out-${Date.now() + 1}`,
        direction: 'OUTBOUND',
        messageType: 'TEXT',
        content: params.agentMessage,
        routedAgentType: params.agentType,
        createdAt: new Date(Date.now() + 500).toISOString(),
      },
    ];

    if (this.testFirestoreTasks.has(params.userUid)) {
      const list = this.testFirestoreTasks.get(params.userUid)!;
      const target = list.find((t) => t.id === params.taskId || t.conversationId === params.taskId);
      if (target) {
        target.messages = [...(Array.isArray(target.messages) ? target.messages : []), ...newMsgs];
        target.lastMessageSnippet = params.agentMessage.slice(0, 140);
        target.updatedAt = now;
      }
      return;
    }

    if (this.isTestEnv()) return;

    try {
      const docUrl = `${FIRESTORE_BASE}/tasks/${encodeURIComponent(params.taskId)}?key=${FIREBASE_API_KEY}`;
      const existingRes = await fetch(docUrl, { signal: AbortSignal.timeout(5000) });
      if (!existingRes.ok) return;
      const existingDoc = (await existingRes.json()) as { fields?: Record<string, any> };
      const parsed = parseFirestoreDoc(existingDoc);
      if (String(parsed.userId || '') !== params.userUid) return; // Strict tenant ownership check!

      const mergedMessages = [...(Array.isArray(parsed.messages) ? parsed.messages : []), ...newMsgs].slice(-60);
      await fetch(
        `${docUrl}&updateMask.fieldPaths=messages&updateMask.fieldPaths=lastMessageSnippet&updateMask.fieldPaths=updatedAt`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fields: {
              messages: toFirestoreVal(mergedMessages),
              lastMessageSnippet: { stringValue: params.agentMessage.slice(0, 140) },
              updatedAt: { stringValue: now },
            },
          }),
          signal: AbortSignal.timeout(5000),
        },
      );
    } catch (err) {
      logger.debug({ err, taskId: params.taskId }, 'Could not sync WhatsApp reply back to Firestore task');
    }
  }
}

export const whatsappAccountSyncService = new WhatsAppAccountSyncService();
