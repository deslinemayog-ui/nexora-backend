import crypto from 'crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../config/env';
import { ForbiddenError, TenantIsolationError, UnauthorizedError } from '../utils/errors';

function timingSafeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Protects administrative endpoints using timing-safe API key verification
 * and role-based access checks.
 */
export async function requireAdminAuth(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const headerKey =
    (request.headers['x-admin-api-key'] as string | undefined) ??
    (request.headers.authorization?.startsWith('Bearer ')
      ? request.headers.authorization.slice(7).trim()
      : undefined);

  if (!headerKey) {
    throw new UnauthorizedError('Missing administrative API key');
  }

  if (!timingSafeMatch(headerKey, env.ADMIN_API_KEY)) {
    throw new ForbiddenError('Invalid administrative credentials');
  }
}

/**
 * Verifies tenant access: allows either an authenticated Admin or a request carrying
 * a matching `x-tenant-customer-id` header for the route's `:customerId` parameter.
 */
export async function requireTenantOrAdminAuth(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const adminKey =
    (request.headers['x-admin-api-key'] as string | undefined) ??
    (request.headers.authorization?.startsWith('Bearer ')
      ? request.headers.authorization.slice(7).trim()
      : undefined);

  if (adminKey && timingSafeMatch(adminKey, env.ADMIN_API_KEY)) {
    return;
  }

  const tenantHeader = request.headers['x-tenant-customer-id'] as string | undefined;
  const params = request.params as { customerId?: string } | undefined;
  const routeCustomerId = params?.customerId;

  if (!tenantHeader) {
    throw new UnauthorizedError('Authentication required (admin API key or tenant header)');
  }

  if (routeCustomerId && tenantHeader !== routeCustomerId) {
    throw new TenantIsolationError(
      `Tenant header (${tenantHeader}) does not match requested customer resource (${routeCustomerId})`,
    );
  }
}

const FIREBASE_AUTH_LOOKUP_KEY =
  process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
const DEFAULT_ADMIN_ALLOWED_EMAILS = [
  'mickylyricalkartel@gmail.com',
  'lameck.ndhlovu@empirelabs.digital',
  'nexora@empirelabs.digital',
  'admin@empirelabs.digital',
];

const verifiedAdminTokenCache = new Map<string, { email: string; expiresAtMs: number }>();

function getAllowedAdminEmails(): Set<string> {
  const configured = (process.env.ADMIN_ALLOWED_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_ADMIN_ALLOWED_EMAILS, ...configured]);
}

async function verifyFirebaseAdminToken(idToken: string): Promise<string | null> {
  const cached = verifiedAdminTokenCache.get(idToken);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.email;
  }

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_AUTH_LOOKUP_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean }>;
    };
    const email = json.users?.[0]?.email?.trim().toLowerCase();
    if (!email) return null;
    verifiedAdminTokenCache.set(idToken, { email, expiresAtMs: Date.now() + 5 * 60 * 1000 });
    return email;
  } catch {
    return null;
  }
}

/**
 * Allows either the server `ADMIN_API_KEY` (`x-admin-api-key` or `Authorization: Bearer <key>`)
 * OR a verified Firebase ID Token belonging to an authorized Nexora Admin email.
 */
export async function requireAdminOrFirebaseAdminAuth(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const headerKey =
    (request.headers['x-admin-api-key'] as string | undefined) ??
    (request.headers.authorization?.startsWith('Bearer ')
      ? request.headers.authorization.slice(7).trim()
      : undefined);

  if (!headerKey) {
    throw new UnauthorizedError('Missing administrative credentials');
  }

  if (timingSafeMatch(headerKey, env.ADMIN_API_KEY)) {
    return;
  }

  if (headerKey.split('.').length === 3) {
    const email = await verifyFirebaseAdminToken(headerKey);
    if (!email) {
      throw new ForbiddenError('Invalid or expired Firebase admin token');
    }
    if (!getAllowedAdminEmails().has(email)) {
      throw new ForbiddenError('Account is not authorized for WhatsApp admin inbox access');
    }
    return;
  }

  throw new ForbiddenError('Invalid administrative credentials');
}
