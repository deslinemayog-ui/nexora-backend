import { logger } from '../utils/logger';

export type AiProviderChoice = 'gemini' | 'nvidia';

export interface AiProviderConfig {
  defaultProvider: AiProviderChoice;
  paidUsersProvider: AiProviderChoice;
  freeUsersProvider: AiProviderChoice;
  geminiApiKey: string;
  nvidiaApiKey: string;
  updatedAt: string;
}

const CACHE_TTL_MS = 60_000;
let cachedConfig: { config: AiProviderConfig; fetchedAt: number } | null = null;

function normalizeProvider(val: unknown, fallback: AiProviderChoice): AiProviderChoice {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'gemini' || s === 'nvidia') return s;
  return fallback;
}

function buildFallbackConfig(): AiProviderConfig {
  return {
    defaultProvider: normalizeProvider(process.env.DEFAULT_AI_PROVIDER, 'nvidia'),
    paidUsersProvider: normalizeProvider(process.env.PAID_AI_PROVIDER, 'gemini'),
    freeUsersProvider: normalizeProvider(process.env.FREE_AI_PROVIDER, 'nvidia'),
    geminiApiKey: (process.env.GEMINI_API_KEY || process.env.GEMINI_LIVE_API_KEY || '').trim(),
    nvidiaApiKey: (process.env.NVIDIA_API_KEY || '').trim(),
    updatedAt: new Date().toISOString(),
  };
}

function getFirestoreDocUrl(): string {
  const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
  const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/nexora_system_config/ai_providers?key=${apiKey}`;
}

export function clearAiProviderConfigCache(): void {
  cachedConfig = null;
}

export function resolveAiProviderForConfig(
  cfg: AiProviderConfig,
  isPaidOrAdmin: boolean,
): AiProviderChoice {
  if (isPaidOrAdmin) {
    return cfg.paidUsersProvider || 'gemini';
  }
  return cfg.freeUsersProvider || cfg.defaultProvider || 'nvidia';
}

export async function getAiProviderConfig(forceRefresh = false): Promise<AiProviderConfig> {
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
      const cfg: AiProviderConfig = {
        defaultProvider: normalizeProvider(f.defaultProvider?.stringValue, fallback.defaultProvider),
        paidUsersProvider: normalizeProvider(
          f.paidUsersProvider?.stringValue,
          fallback.paidUsersProvider,
        ),
        freeUsersProvider: normalizeProvider(
          f.freeUsersProvider?.stringValue,
          f.defaultProvider?.stringValue
            ? normalizeProvider(f.defaultProvider?.stringValue, fallback.freeUsersProvider)
            : fallback.freeUsersProvider,
        ),
        geminiApiKey: (f.geminiApiKey?.stringValue ?? fallback.geminiApiKey).trim(),
        nvidiaApiKey: (f.nvidiaApiKey?.stringValue ?? fallback.nvidiaApiKey).trim(),
        updatedAt: f.updatedAt?.stringValue || fallback.updatedAt,
      };
      cachedConfig = { config: cfg, fetchedAt: now };
      return cfg;
    }

    if (res.status === 404) {
      await updateAiProviderConfig(fallback).catch(() => undefined);
    }
  } catch (err) {
    logger.debug({ err }, 'Could not fetch nexora_system_config/ai_providers from Firestore; using cached/fallback');
  }

  return cachedConfig?.config ?? fallback;
}

export async function updateAiProviderConfig(
  partial: Partial<AiProviderConfig>,
): Promise<AiProviderConfig> {
  const current = await getAiProviderConfig();
  const next: AiProviderConfig = {
    defaultProvider: partial.defaultProvider
      ? normalizeProvider(partial.defaultProvider, current.defaultProvider)
      : current.defaultProvider,
    paidUsersProvider: partial.paidUsersProvider
      ? normalizeProvider(partial.paidUsersProvider, current.paidUsersProvider)
      : current.paidUsersProvider,
    freeUsersProvider: partial.freeUsersProvider
      ? normalizeProvider(partial.freeUsersProvider, current.freeUsersProvider)
      : current.freeUsersProvider,
    geminiApiKey:
      typeof partial.geminiApiKey === 'string'
        ? partial.geminiApiKey.trim()
        : current.geminiApiKey,
    nvidiaApiKey:
      typeof partial.nvidiaApiKey === 'string'
        ? partial.nvidiaApiKey.trim()
        : current.nvidiaApiKey,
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
            defaultProvider: { stringValue: next.defaultProvider },
            paidUsersProvider: { stringValue: next.paidUsersProvider },
            freeUsersProvider: { stringValue: next.freeUsersProvider },
            geminiApiKey: { stringValue: next.geminiApiKey },
            nvidiaApiKey: { stringValue: next.nvidiaApiKey },
            updatedAt: { stringValue: next.updatedAt },
          },
        }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      logger.warn({ err }, 'Failed to persist nexora_system_config/ai_providers to Firestore');
    }
  }

  return next;
}
