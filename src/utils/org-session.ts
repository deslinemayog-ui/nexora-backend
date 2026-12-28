import crypto from 'crypto';
import { env } from '../config/env';

export interface OrgSessionPayload {
  orgId: string;
  userId?: string;
  exp: number;
}

function getSecret(): string {
  return process.env.ORG_SESSION_SECRET || env.ORG_SESSION_SECRET || env.ENCRYPTION_KEY_HEX;
}

function sign(data: string): string {
  return crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
}

export function createOrgSessionToken(orgId: string, userId?: string, ttlMs = 7 * 24 * 60 * 60 * 1000): string {
  const payload: OrgSessionPayload = {
    orgId,
    ...(userId ? { userId } : {}),
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${sign(encoded)}`;
}

export function verifyOrgSessionToken(token: string | undefined): OrgSessionPayload | null {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  const expectedSig = sign(encoded);
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) return null;
  try {
    if (!crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as OrgSessionPayload;
    if (!payload?.orgId || !payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
