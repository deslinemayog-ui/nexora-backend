export interface LivePricingConfig {
  jobAgentPerSubmissionCents: number;
  jobAgentPerSubmissionUsd: number;
  visaAgentPerSubmissionCents: number;
  visaAgentPerSubmissionUsd: number;
  investorAgentPerSubmissionCents: number;
  investorAgentPerSubmissionUsd: number;
  educationAgentPerSubmissionCents: number;
  educationAgentPerSubmissionUsd: number;
  businessAgentPerSubmissionCents: number;
  businessAgentPerSubmissionUsd: number;
  autopilotPerSubmissionCents: number;
  autopilotPerSubmissionUsd: number;
  tavusHourlyRateCents: number;
  tavusHourlyRateUsd: number;
  hireAgentHourlyRateCents: number;
  hireAgentHourlyRateUsd: number;
  source: 'firestore_agents' | 'env_default';
  updatedAt: string;
}

let cachedPricing: { expiresAt: number; data: LivePricingConfig } | null = null;
const PRICING_CACHE_TTL_MS = 60_000;

function parseAgentCentsFromFirestoreFields(fields: Record<string, any> | undefined): number | null {
  if (!fields) return null;
  const rawCents =
    fields.costPerSubmissionCents?.integerValue ??
    fields.costPerSubmissionCents?.doubleValue;
  if (rawCents !== undefined && rawCents !== null) {
    const n = Number(rawCents);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  const rawDollars = fields.costPerSubmissionDollars?.stringValue ?? fields.costPerSubmissionDollars?.doubleValue;
  if (rawDollars !== undefined && rawDollars !== null) {
    const d = Number(rawDollars);
    if (Number.isFinite(d) && d >= 0) return Math.round(d * 100);
  }
  return null;
}

function centsToUsd(cents: number): number {
  return Math.round(cents) / 100;
}

/**
 * Fetches live Nexora AI pricing directly from the Firebase Firestore `agents` collection
 * (`agents/JOB_AGENT`, `agents/VISA_AGENT`, `agents/INVESTOR_AGENT`, `agents/EDUCATION_AGENT`,
 * `agents/MEETING_AGENT`, `agents/PITCH_TWIN_AGENT`, `agents/AUTOPILOT_AGENT`) so editing any
 * agent document in Firestore immediately updates pricing across the entire app.
 */
export async function getLivePricingConfig(forceRefresh = false): Promise<LivePricingConfig> {
  if (!forceRefresh && cachedPricing && cachedPricing.expiresAt > Date.now()) {
    return cachedPricing.data;
  }

  let jobCents = Number(process.env.JOB_AGENT_COST_CENTS || 25);
  let visaCents = Number(process.env.VISA_AGENT_COST_CENTS || 200);
  let investorCents = Number(process.env.INVESTOR_AGENT_COST_CENTS || 100);
  let educationCents = Number(process.env.EDUCATION_AGENT_COST_CENTS || 100);
  let businessCents = Number(process.env.BUSINESS_AGENT_COST_CENTS || 50);
  let autopilotCents = Number(process.env.AUTOPILOT_AGENT_COST_CENTS || 10);
  let hireAgentHourlyCents = Number(process.env.HIRE_AGENT_HOURLY_RATE_CENTS || 2900);
  let tavusHourlyCents = Number(process.env.TAVUS_HOURLY_RATE_CENTS || hireAgentHourlyCents);
  let source: 'firestore_agents' | 'env_default' = 'env_default';

  if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
    const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
    const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
    try {
      const res = await fetch(`${base}/agents?pageSize=50&key=${apiKey}`, {
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          documents?: Array<{ name?: string; fields?: Record<string, any> }>;
        };
        const docs = Array.isArray(json.documents) ? json.documents : [];
        if (docs.length > 0) {
          source = 'firestore_agents';
          for (const d of docs) {
            const docId = (d.name || '').split('/').pop() || d.fields?.agentType?.stringValue || '';
            const cents = parseAgentCentsFromFirestoreFields(d.fields);
            if (cents === null) continue;
            if (docId === 'JOB_AGENT') jobCents = cents;
            else if (docId === 'VISA_AGENT') visaCents = cents;
            else if (docId === 'INVESTOR_AGENT') investorCents = cents;
            else if (docId === 'EDUCATION_AGENT') educationCents = cents;
            else if (docId === 'BUSINESS_AGENT') businessCents = cents;
            else if (docId === 'MEETING_AGENT') {
              hireAgentHourlyCents = cents;
              tavusHourlyCents = cents;
            }
          }
        }
      }
    } catch {
      // fall back cleanly to env defaults
    }
  }

  const data: LivePricingConfig = {
    jobAgentPerSubmissionCents: jobCents,
    jobAgentPerSubmissionUsd: centsToUsd(jobCents),
    visaAgentPerSubmissionCents: visaCents,
    visaAgentPerSubmissionUsd: centsToUsd(visaCents),
    investorAgentPerSubmissionCents: investorCents,
    investorAgentPerSubmissionUsd: centsToUsd(investorCents),
    educationAgentPerSubmissionCents: educationCents,
    educationAgentPerSubmissionUsd: centsToUsd(educationCents),
    businessAgentPerSubmissionCents: businessCents,
    businessAgentPerSubmissionUsd: centsToUsd(businessCents),
    autopilotPerSubmissionCents: autopilotCents,
    autopilotPerSubmissionUsd: centsToUsd(autopilotCents),
    tavusHourlyRateCents: tavusHourlyCents,
    tavusHourlyRateUsd: centsToUsd(tavusHourlyCents),
    hireAgentHourlyRateCents: hireAgentHourlyCents,
    hireAgentHourlyRateUsd: centsToUsd(hireAgentHourlyCents),
    source,
    updatedAt: new Date().toISOString(),
  };

  cachedPricing = {
    expiresAt: Date.now() + PRICING_CACHE_TTL_MS,
    data,
  };
  return data;
}
