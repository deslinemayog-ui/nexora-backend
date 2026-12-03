import { logger } from '../../utils/logger';

export interface WhatsAppRuntimeConfig {
  /** false = LIVE (Production number active for all users), true = Development mode (Test/Dev number + public gate) */
  whatsAppInDev: boolean;
  livePhoneNumberId: string;
  liveBusinessNumber: string;
  devPhoneNumberId: string;
  devBusinessNumber: string;
  devAllowedPhones: string[];
  devNoticeMessage: string;
  updatedAt: string;
}

const DEFAULT_DEV_NOTICE =
  '🚧 Nexora AI on WhatsApp is currently in Development Mode while we roll out new upgrades. Please use our web app at https://nexora.empirelabs.digital/app or check back shortly!';

let cachedConfig: { config: WhatsAppRuntimeConfig; fetchedAt: number } | null = null;

function buildFallbackConfig(): WhatsAppRuntimeConfig {
  return {
    whatsAppInDev: process.env.WHATSAPP_IN_DEV === 'true',
    livePhoneNumberId: (process.env.META_WHATSAPP_PHONE_NUMBER_ID || '1392027207338135').trim(),
    liveBusinessNumber: (process.env.WHATSAPP_BUSINESS_NUMBER || '+27105102699').trim(),
    devPhoneNumberId: (process.env.META_WHATSAPP_DEV_PHONE_NUMBER_ID || '1438809645986960').trim(),
    devBusinessNumber: (process.env.WHATSAPP_DEV_BUSINESS_NUMBER || '+15551453975').trim(),
    devAllowedPhones: (process.env.WHATSAPP_DEV_ALLOWED_PHONES || '27658016132')
      .split(',')
      .map((s) => s.replace(/\D/g, ''))
      .filter(Boolean),
    devNoticeMessage: DEFAULT_DEV_NOTICE,
    updatedAt: new Date().toISOString(),
  };
}

function parseStringArrayField(field: any): string[] | undefined {
  const vals = field?.arrayValue?.values;
  if (!Array.isArray(vals)) return undefined;
  return vals
    .map((v: any) => String(v?.stringValue || '').replace(/\D/g, ''))
    .filter(Boolean);
}

export function clearWhatsAppRuntimeConfigCache(): void {
  cachedConfig = null;
}

export async function getWhatsAppRuntimeConfig(forceRefresh = false): Promise<WhatsAppRuntimeConfig> {
  const now = Date.now();
  if (!forceRefresh && cachedConfig && now - cachedConfig.fetchedAt < 10_000) {
    return cachedConfig.config;
  }

  const fallback = buildFallbackConfig();

  if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
    return cachedConfig?.config ?? fallback;
  }

  try {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
    const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/nexora_system_config/whatsapp?key=${apiKey}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });

    if (res.ok) {
      const json = (await res.json()) as { fields?: Record<string, any> };
      const f = json.fields || {};
      const cfg: WhatsAppRuntimeConfig = {
        whatsAppInDev:
          typeof f.whatsAppInDev?.booleanValue === 'boolean'
            ? f.whatsAppInDev.booleanValue
            : fallback.whatsAppInDev,
        livePhoneNumberId: f.livePhoneNumberId?.stringValue || fallback.livePhoneNumberId,
        liveBusinessNumber: f.liveBusinessNumber?.stringValue || fallback.liveBusinessNumber,
        devPhoneNumberId: f.devPhoneNumberId?.stringValue || fallback.devPhoneNumberId,
        devBusinessNumber: f.devBusinessNumber?.stringValue || fallback.devBusinessNumber,
        devAllowedPhones: parseStringArrayField(f.devAllowedPhones) ?? fallback.devAllowedPhones,
        devNoticeMessage: f.devNoticeMessage?.stringValue || fallback.devNoticeMessage,
        updatedAt: f.updatedAt?.stringValue || fallback.updatedAt,
      };
      cachedConfig = { config: cfg, fetchedAt: now };
      return cfg;
    }

    if (res.status === 404) {
      return await setWhatsAppRuntimeConfig(fallback);
    }
  } catch (err) {
    logger.debug({ err }, 'Could not fetch nexora_system_config/whatsapp from Firestore; using cached/fallback');
  }

  return cachedConfig?.config ?? fallback;
}

export async function setWhatsAppRuntimeConfig(
  patch: Partial<WhatsAppRuntimeConfig>,
): Promise<WhatsAppRuntimeConfig> {
  const current = cachedConfig?.config ?? buildFallbackConfig();
  const next: WhatsAppRuntimeConfig = {
    ...current,
    ...patch,
    devAllowedPhones: Array.isArray(patch.devAllowedPhones)
      ? patch.devAllowedPhones.map((p) => String(p).replace(/\D/g, '')).filter(Boolean)
      : current.devAllowedPhones,
    updatedAt: new Date().toISOString(),
  };

  cachedConfig = { config: next, fetchedAt: Date.now() };

  if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
    try {
      const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
      const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
      const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/nexora_system_config/whatsapp?key=${apiKey}`;
      await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            whatsAppInDev: { booleanValue: Boolean(next.whatsAppInDev) },
            livePhoneNumberId: { stringValue: next.livePhoneNumberId },
            liveBusinessNumber: { stringValue: next.liveBusinessNumber },
            devPhoneNumberId: { stringValue: next.devPhoneNumberId },
            devBusinessNumber: { stringValue: next.devBusinessNumber },
            devAllowedPhones: {
              arrayValue: {
                values: next.devAllowedPhones.map((p) => ({ stringValue: p })),
              },
            },
            devNoticeMessage: { stringValue: next.devNoticeMessage },
            updatedAt: { stringValue: next.updatedAt },
          },
        }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      logger.warn({ err }, 'Failed to persist nexora_system_config/whatsapp to Firestore');
    }
  }

  return next;
}

/**
 * Resolves the active default Meta Phone Number ID based on Firebase `whatsAppInDev`:
 * - `whatsAppInDev === true` -> uses `devPhoneNumberId` (Test/Dev number)
 * - `whatsAppInDev === false` -> uses `livePhoneNumberId` (Production number)
 */
export function resolveActivePhoneNumberId(
  cfg: WhatsAppRuntimeConfig,
  inboundMetadataPhoneId?: string,
): string {
  // Always reply on the exact phone number ID that received the user's message when known
  if (inboundMetadataPhoneId && inboundMetadataPhoneId.trim().length > 5) {
    return inboundMetadataPhoneId.trim();
  }
  return cfg.whatsAppInDev
    ? cfg.devPhoneNumberId || cfg.livePhoneNumberId
    : cfg.livePhoneNumberId || cfg.devPhoneNumberId;
}

/**
 * When `whatsAppInDev === true`, public callers messaging the LIVE production number
 * receive a clean maintenance/dev notice while developers in `devAllowedPhones`
 * (or anyone testing on the DEV number) can continue developing freely.
 */
export function isBlockedByWhatsAppDevMode(params: {
  cfg: WhatsAppRuntimeConfig;
  senderDigits: string;
  inboundPhoneNumberId?: string;
}): boolean {
  const { cfg, senderDigits, inboundPhoneNumberId } = params;
  if (!cfg.whatsAppInDev) return false;

  const cleanSender = senderDigits.replace(/\D/g, '');
  if (cfg.devAllowedPhones.includes(cleanSender)) return false;

  // Allow messages coming directly into the dedicated DEV/Test number
  if (inboundPhoneNumberId && cfg.devPhoneNumberId && inboundPhoneNumberId === cfg.devPhoneNumberId) {
    return false;
  }

  return true;
}
