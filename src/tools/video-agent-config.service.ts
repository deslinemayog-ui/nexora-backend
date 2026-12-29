import { logger } from '../utils/logger';

export interface VideoAgentApiConfig {
  tavusApiKey: string;
  nuanceApiKey: string;
  nuanceApiUrl: string;
  updatedAt: string;
}

const CACHE_TTL_MS = 60_000;
let cachedConfig: { config: VideoAgentApiConfig; fetchedAt: number } | null = null;

function buildFallbackConfig(): VideoAgentApiConfig {
  return {
    tavusApiKey: (process.env.TAVUS_API_KEY || '').trim(),
    nuanceApiKey: (process.env.NUANCE_API_KEY || '').trim(),
    nuanceApiUrl: (process.env.NUANCE_API_URL || 'https://api.nuancelabs.ai')
      .trim()
      .replace(/\/+$/, ''),
    updatedAt: new Date().toISOString(),
  };
}

function getFirestoreDocUrl(): string {
  const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
  const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/nexora_system_config/video_agents?key=${apiKey}`;
}

export function clearVideoAgentConfigCache(): void {
  cachedConfig = null;
}

export function getCachedTavusApiKey(): string {
  return (cachedConfig?.config.tavusApiKey || process.env.TAVUS_API_KEY || '').trim();
}

export async function getVideoAgentConfig(forceRefresh = false): Promise<VideoAgentApiConfig> {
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
      const cfg: VideoAgentApiConfig = {
        tavusApiKey: (f.tavusApiKey?.stringValue ?? fallback.tavusApiKey).trim(),
        nuanceApiKey: (f.nuanceApiKey?.stringValue ?? fallback.nuanceApiKey).trim(),
        nuanceApiUrl: (f.nuanceApiUrl?.stringValue ?? fallback.nuanceApiUrl)
          .trim()
          .replace(/\/+$/, ''),
        updatedAt: f.updatedAt?.stringValue || fallback.updatedAt,
      };
      cachedConfig = { config: cfg, fetchedAt: now };
      return cfg;
    }

    if (res.status === 404 && (fallback.tavusApiKey || fallback.nuanceApiKey)) {
      await updateVideoAgentConfig(fallback).catch(() => undefined);
    }
  } catch (err) {
    logger.debug({ err }, 'Could not fetch nexora_system_config/video_agents from Firestore; using cached/fallback');
  }

  return cachedConfig?.config ?? fallback;
}

export async function getTavusApiKey(forceRefresh = false): Promise<string> {
  const cfg = await getVideoAgentConfig(forceRefresh);
  return cfg.tavusApiKey;
}

export async function getNuanceApiConfig(
  forceRefresh = false,
): Promise<{ apiKey: string; apiUrl: string }> {
  const cfg = await getVideoAgentConfig(forceRefresh);
  return {
    apiKey: cfg.nuanceApiKey,
    apiUrl: cfg.nuanceApiUrl || 'https://api.nuancelabs.ai',
  };
}

export async function updateVideoAgentConfig(
  partial: Partial<VideoAgentApiConfig>,
): Promise<VideoAgentApiConfig> {
  const current = await getVideoAgentConfig();
  const next: VideoAgentApiConfig = {
    tavusApiKey:
      typeof partial.tavusApiKey === 'string'
        ? partial.tavusApiKey.trim()
        : current.tavusApiKey,
    nuanceApiKey:
      typeof partial.nuanceApiKey === 'string'
        ? partial.nuanceApiKey.trim()
        : current.nuanceApiKey,
    nuanceApiUrl:
      typeof partial.nuanceApiUrl === 'string' && partial.nuanceApiUrl.trim()
        ? partial.nuanceApiUrl.trim().replace(/\/+$/, '')
        : current.nuanceApiUrl,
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
            tavusApiKey: { stringValue: next.tavusApiKey },
            nuanceApiKey: { stringValue: next.nuanceApiKey },
            nuanceApiUrl: { stringValue: next.nuanceApiUrl },
            updatedAt: { stringValue: next.updatedAt },
          },
        }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      logger.warn({ err }, 'Failed to persist nexora_system_config/video_agents to Firestore');
    }
  }

  return next;
}
