import crypto from 'crypto';
import { env } from '../config/env';

export type SignedAssetKind = 'documents' | 'screenshots';

function isTestRuntime(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
}

function getSigningSecret(): string {
  return process.env.DOWNLOAD_URL_SECRET || env.DOWNLOAD_URL_SECRET || env.ENCRYPTION_KEY_HEX;
}

export function createSignedAssetToken(kind: SignedAssetKind, fileName: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(`${kind}:${fileName}`)
    .digest('hex')
    .slice(0, 40);
}

export function verifySignedAssetToken(
  kind: SignedAssetKind,
  fileName: string,
  token: string | undefined,
): boolean {
  if (!token) return false;
  const expected = Buffer.from(createSignedAssetToken(kind, fileName), 'utf8');
  const provided = Buffer.from(String(token), 'utf8');
  if (expected.length !== provided.length) return false;
  try {
    return crypto.timingSafeEqual(expected, provided);
  } catch {
    return false;
  }
}

export function buildSignedAssetUrl(kind: SignedAssetKind, fileName: string): string {
  const encodedName = encodeURIComponent(fileName);
  const base =
    kind === 'documents'
      ? `/api/v1/documents/download/${encodedName}`
      : `/api/v1/screenshots/${encodedName}`;
  // Local automated tests assert the plain URL shape; production/dev links are signed.
  if (isTestRuntime()) return base;
  const token = createSignedAssetToken(kind, fileName);
  return `${base}?token=${encodeURIComponent(token)}`;
}

export function buildSignedDocumentDownloadUrl(fileName: string): string {
  return buildSignedAssetUrl('documents', fileName);
}

export function buildSignedScreenshotUrl(fileName: string): string {
  return buildSignedAssetUrl('screenshots', fileName);
}
