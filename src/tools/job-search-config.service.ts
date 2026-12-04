import { logger } from '../utils/logger';

export interface JobSearchApiConfig {
  serpApiKey: string;
  rapidApiKey: string;
  adzunaAppId: string;
  adzunaAppKey: string;
  joobleApiKey: string;
  indeedPublisherId: string;
  enableSerpApi: boolean;
  enableSerpApiIndeedQuery: boolean;
  enableJSearch: boolean;
  enableAdzuna: boolean;
  enableJooble: boolean;
  enableLinkedInGuest: boolean;
  updatedAt: string;
}

const CACHE_TTL_MS = 60_000;
let cachedConfig: { config: JobSearchApiConfig; fetchedAt: number } | null = null;

function buildFallbackConfig(): JobSearchApiConfig {
  return {
    serpApiKey: (process.env.SERPAPI_KEY || '').trim(),
    rapidApiKey: (process.env.RAPIDAPI_KEY || '').trim(),
    adzunaAppId: (process.env.ADZUNA_APP_ID || '').trim(),
    adzunaAppKey: (process.env.ADZUNA_APP_KEY || '').trim(),
    joobleApiKey: (process.env.JOOBLE_API_KEY || '').trim(),
    indeedPublisherId: (process.env.INDEED_PUBLISHER_ID || '').trim(),
    enableSerpApi: process.env.ENABLE_SERPAPI !== 'false',
    enableSerpApiIndeedQuery: process.env.ENABLE_SERPAPI_INDEED !== 'false',
    enableJSearch: process.env.ENABLE_JSEARCH !== 'false',
    enableAdzuna: process.env.ENABLE_ADZUNA !== 'false',
    enableJooble: process.env.ENABLE_JOOBLE !== 'false',
    enableLinkedInGuest: process.env.ENABLE_LINKEDIN_GUEST !== 'false',
    updatedAt: new Date().toISOString(),
  };
}

function getFirestoreDocUrl(): string {
  const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
  const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/nexora_system_config/job-search-api?key=${apiKey}`;
}

export function clearJobSearchApiConfigCache(): void {
  cachedConfig = null;
}

export async function getJobSearchApiConfig(forceRefresh = false): Promise<JobSearchApiConfig> {
  const now = Date.now();
  if (!forceRefresh && cachedConfig && now - cachedConfig.fetchedAt < CACHE_TTL_MS) {
    return cachedConfig.config;
  }

  const fallback = buildFallbackConfig();

  if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
    return cachedConfig?.config ?? fallback;
  }

  try {
    const res = await fetch(getFirestoreDocUrl(), { signal: AbortSignal.timeout(4000) });

    if (res.ok) {
      const json = (await res.json()) as { fields?: Record<string, any> };
      const f = json.fields || {};
      const cfg: JobSearchApiConfig = {
        serpApiKey: (f.serpApiKey?.stringValue ?? fallback.serpApiKey).trim(),
        rapidApiKey: (f.rapidApiKey?.stringValue ?? fallback.rapidApiKey).trim(),
        adzunaAppId: (f.adzunaAppId?.stringValue ?? fallback.adzunaAppId).trim(),
        adzunaAppKey: (f.adzunaAppKey?.stringValue ?? fallback.adzunaAppKey).trim(),
        joobleApiKey: (f.joobleApiKey?.stringValue ?? fallback.joobleApiKey).trim(),
        indeedPublisherId: (f.indeedPublisherId?.stringValue ?? fallback.indeedPublisherId).trim(),
        enableSerpApi:
          typeof f.enableSerpApi?.booleanValue === 'boolean'
            ? f.enableSerpApi.booleanValue
            : fallback.enableSerpApi,
        enableSerpApiIndeedQuery:
          typeof f.enableSerpApiIndeedQuery?.booleanValue === 'boolean'
            ? f.enableSerpApiIndeedQuery.booleanValue
            : fallback.enableSerpApiIndeedQuery,
        enableJSearch:
          typeof f.enableJSearch?.booleanValue === 'boolean'
            ? f.enableJSearch.booleanValue
            : fallback.enableJSearch,
        enableAdzuna:
          typeof f.enableAdzuna?.booleanValue === 'boolean'
            ? f.enableAdzuna.booleanValue
            : fallback.enableAdzuna,
        enableJooble:
          typeof f.enableJooble?.booleanValue === 'boolean'
            ? f.enableJooble.booleanValue
            : fallback.enableJooble,
        enableLinkedInGuest:
          typeof f.enableLinkedInGuest?.booleanValue === 'boolean'
            ? f.enableLinkedInGuest.booleanValue
            : fallback.enableLinkedInGuest,
        updatedAt: f.updatedAt?.stringValue || fallback.updatedAt,
      };
      cachedConfig = { config: cfg, fetchedAt: now };
      return cfg;
    }

    if (res.status === 404) {
      const hasAnyFallbackKey = Boolean(
        fallback.serpApiKey ||
          fallback.rapidApiKey ||
          fallback.adzunaAppId ||
          fallback.adzunaAppKey ||
          fallback.joobleApiKey ||
          fallback.indeedPublisherId,
      );
      if (hasAnyFallbackKey) {
        return await setJobSearchApiConfig(fallback);
      }
      cachedConfig = { config: fallback, fetchedAt: now };
      return fallback;
    }
  } catch (err) {
    logger.debug({ err }, 'Could not fetch nexora_system_config/job-search-api from Firestore; using cached/fallback');
  }

  return cachedConfig?.config ?? fallback;
}

export async function setJobSearchApiConfig(
  patch: Partial<JobSearchApiConfig>,
): Promise<JobSearchApiConfig> {
  const current = cachedConfig?.config ?? buildFallbackConfig();
  const next: JobSearchApiConfig = {
    serpApiKey: typeof patch.serpApiKey === 'string' ? patch.serpApiKey.trim() : current.serpApiKey,
    rapidApiKey: typeof patch.rapidApiKey === 'string' ? patch.rapidApiKey.trim() : current.rapidApiKey,
    adzunaAppId: typeof patch.adzunaAppId === 'string' ? patch.adzunaAppId.trim() : current.adzunaAppId,
    adzunaAppKey: typeof patch.adzunaAppKey === 'string' ? patch.adzunaAppKey.trim() : current.adzunaAppKey,
    joobleApiKey: typeof patch.joobleApiKey === 'string' ? patch.joobleApiKey.trim() : current.joobleApiKey,
    indeedPublisherId:
      typeof patch.indeedPublisherId === 'string'
        ? patch.indeedPublisherId.trim()
        : current.indeedPublisherId,
    enableSerpApi:
      typeof patch.enableSerpApi === 'boolean' ? patch.enableSerpApi : current.enableSerpApi,
    enableSerpApiIndeedQuery:
      typeof patch.enableSerpApiIndeedQuery === 'boolean'
        ? patch.enableSerpApiIndeedQuery
        : current.enableSerpApiIndeedQuery,
    enableJSearch:
      typeof patch.enableJSearch === 'boolean' ? patch.enableJSearch : current.enableJSearch,
    enableAdzuna: typeof patch.enableAdzuna === 'boolean' ? patch.enableAdzuna : current.enableAdzuna,
    enableJooble: typeof patch.enableJooble === 'boolean' ? patch.enableJooble : current.enableJooble,
    enableLinkedInGuest:
      typeof patch.enableLinkedInGuest === 'boolean'
        ? patch.enableLinkedInGuest
        : current.enableLinkedInGuest,
    updatedAt: new Date().toISOString(),
  };

  cachedConfig = { config: next, fetchedAt: Date.now() };

  if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
    try {
      await fetch(getFirestoreDocUrl(), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            serpApiKey: { stringValue: next.serpApiKey },
            rapidApiKey: { stringValue: next.rapidApiKey },
            adzunaAppId: { stringValue: next.adzunaAppId },
            adzunaAppKey: { stringValue: next.adzunaAppKey },
            joobleApiKey: { stringValue: next.joobleApiKey },
            indeedPublisherId: { stringValue: next.indeedPublisherId },
            enableSerpApi: { booleanValue: Boolean(next.enableSerpApi) },
            enableSerpApiIndeedQuery: { booleanValue: Boolean(next.enableSerpApiIndeedQuery) },
            enableJSearch: { booleanValue: Boolean(next.enableJSearch) },
            enableAdzuna: { booleanValue: Boolean(next.enableAdzuna) },
            enableJooble: { booleanValue: Boolean(next.enableJooble) },
            enableLinkedInGuest: { booleanValue: Boolean(next.enableLinkedInGuest) },
            updatedAt: { stringValue: next.updatedAt },
          },
        }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      logger.warn({ err }, 'Failed to persist nexora_system_config/job-search-api to Firestore');
    }
  }

  return next;
}
