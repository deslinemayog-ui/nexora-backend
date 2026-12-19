import { logger } from '../../utils/logger';
import type { VapiApplicationJob, VapiCallRecord } from './vapi.types';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

function toFirestoreValue(val: unknown): Record<string, unknown> {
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
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function isTestEnv(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
}

export class VapiStore {
  private readonly jobs = new Map<string, VapiApplicationJob>();
  private readonly calls = new Map<string, VapiCallRecord>();

  private persistDocAsync(collectionName: string, docId: string, payload: Record<string, unknown>): void {
    if (isTestEnv()) return;
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    const url = `${FIRESTORE_BASE}/${collectionName}/${encodeURIComponent(docId)}?key=${FIREBASE_API_KEY}`;
    void fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(6000),
    }).catch((err) => {
      logger.debug({ err, collectionName, docId }, 'Vapi Firestore sync skipped');
    });
  }

  public saveJob(job: VapiApplicationJob): VapiApplicationJob {
    const copy: VapiApplicationJob = {
      ...job,
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(copy.jobId, copy);
    this.persistDocAsync('nexora_vapi_jobs', copy.jobId, copy as unknown as Record<string, unknown>);
    return copy;
  }

  public getJob(jobId: string): VapiApplicationJob | undefined {
    const clean = (jobId || '').trim();
    if (!clean) return undefined;
    const direct = this.jobs.get(clean);
    if (direct) return direct;
    const upper = clean.toUpperCase();
    for (const j of this.jobs.values()) {
      if (j.jobId.toUpperCase() === upper) return j;
    }
    return undefined;
  }

  public listJobsForCaller(params: { phoneDigits?: string; userUid?: string; limit?: number }): VapiApplicationJob[] {
    const limit = params.limit ?? 10;
    const items = Array.from(this.jobs.values())
      .filter((j) => {
        if (params.userUid && j.userUid === params.userUid) return true;
        if (params.phoneDigits && j.phoneDigits === params.phoneDigits) return true;
        return false;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return items.slice(0, limit);
  }

  public listRecentJobs(limit = 50): VapiApplicationJob[] {
    return Array.from(this.jobs.values())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit);
  }

  public upsertCall(callId: string, patch: Partial<VapiCallRecord>): VapiCallRecord {
    const now = new Date().toISOString();
    const existing = this.calls.get(callId);
    const mergedTools = Array.from(
      new Set([...(existing?.toolCallsUsed || []), ...(patch.toolCallsUsed || [])]),
    );
    const mergedJobs = Array.from(
      new Set([...(existing?.jobIds || []), ...(patch.jobIds || [])]),
    );
    const record: VapiCallRecord = {
      callId,
      callerPhone: patch.callerPhone ?? existing?.callerPhone,
      phoneDigits: patch.phoneDigits ?? existing?.phoneDigits,
      userUid: patch.userUid ?? existing?.userUid,
      callerName: patch.callerName ?? existing?.callerName,
      status: patch.status ?? existing?.status ?? 'in-progress',
      endedReason: patch.endedReason ?? existing?.endedReason,
      durationSeconds: patch.durationSeconds ?? existing?.durationSeconds,
      summary: patch.summary ?? existing?.summary,
      transcript: patch.transcript ?? existing?.transcript,
      recordingUrl: patch.recordingUrl ?? existing?.recordingUrl,
      toolCallsUsed: mergedTools,
      jobIds: mergedJobs,
      startedAt: existing?.startedAt || patch.startedAt || now,
      endedAt: patch.endedAt ?? existing?.endedAt,
      updatedAt: now,
    };
    this.calls.set(callId, record);
    this.persistDocAsync('nexora_vapi_calls', callId, record as unknown as Record<string, unknown>);
    return record;
  }

  public getCall(callId: string): VapiCallRecord | undefined {
    return this.calls.get(callId);
  }

  public listRecentCalls(limit = 50): VapiCallRecord[] {
    return Array.from(this.calls.values())
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, limit);
  }

  public clearForTests(): void {
    this.jobs.clear();
    this.calls.clear();
  }
}

export const vapiStore = new VapiStore();
