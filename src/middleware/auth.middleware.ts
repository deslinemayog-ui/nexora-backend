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

export function isAuthBypassEnvironment(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
}

function getFirebaseLookupKey(): string {
  return process.env.FIREBASE_API_KEY || env.FIREBASE_API_KEY;
}

export interface VerifiedFirebaseAccount {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  phoneNumber?: string;
}

const verifiedTokenCache = new Map<
  string,
  { account: VerifiedFirebaseAccount; expiresAtMs: number }
>();

/**
 * Verifies a Firebase ID token server-side using Identity Toolkit accounts:lookup.
 * Tokens are cached briefly to avoid an external round-trip on every API call.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
): Promise<VerifiedFirebaseAccount | null> {
  if (!idToken) return null;
  const cached = verifiedTokenCache.get(idToken);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.account;
  }

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(getFirebaseLookupKey())}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      users?: Array<{
        localId?: string;
        uid?: string;
        email?: string;
        emailVerified?: boolean;
        phoneNumber?: string;
      }>;
    };
    const user = json.users?.[0];
    const uid = user?.localId || user?.uid;
    if (!uid) return null;
    const account: VerifiedFirebaseAccount = {
      uid,
      email: user?.email?.trim().toLowerCase(),
      emailVerified: user?.emailVerified,
      phoneNumber: user?.phoneNumber,
    };
    verifiedTokenCache.set(idToken, { account, expiresAtMs: Date.now() + 5 * 60 * 1000 });
    return account;
  } catch {
    return null;
  }
}

function getBearerToken(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) return undefined;
  const token = header.slice(7).trim();
  return token || undefined;
}

function getAdminHeaderKey(request: FastifyRequest): string | undefined {
  const headerKey = request.headers['x-admin-api-key'] as string | undefined;
  if (headerKey) return headerKey;
  const bearer = getBearerToken(request);
  return bearer;
}

function isAdminKey(key: string | undefined): boolean {
  return Boolean(key && timingSafeMatch(key, env.ADMIN_API_KEY));
}


export function isAdminRequestAuthorized(request: FastifyRequest): boolean {
  return isAdminKey(getAdminHeaderKey(request));
}

function getAllowedAdminEmails(): Set<string> {
  const configured = (process.env.ADMIN_ALLOWED_EMAILS ?? env.ADMIN_ALLOWED_EMAILS)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return new Set(configured);
}

/**
 * Requires either a valid server admin key, the test-env bypass, or a verified
 * Firebase ID token. Used to protect sensitive user-scoped API endpoints.
 */
export async function requireAuthenticated(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  if (isAdminKey(getAdminHeaderKey(request))) {
    return;
  }
  if (isAuthBypassEnvironment()) {
    return;
  }
  const bearer = getBearerToken(request);
  if (!bearer) {
    throw new UnauthorizedError('Authentication required (Firebase ID token or admin key)');
  }
  if (bearer.split('.').length !== 3) {
    throw new ForbiddenError('Invalid authentication token');
  }
  const account = await verifyFirebaseIdToken(bearer);
  if (!account) {
    throw new UnauthorizedError('Invalid or expired Firebase ID token');
  }
  (request as any).firebaseAccount = account;
}

/**
 * Verifies tenant access: Admin API key, a verified Firebase ID token, or (in
 * tests only) a matching `x-tenant-customer-id` header for the route's `:customerId`.
 */
export async function requireTenantOrAdminAuth(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  if (isAdminKey(getAdminHeaderKey(request))) {
    return;
  }

  const tenantHeader = request.headers['x-tenant-customer-id'] as string | undefined;
  const params = request.params as { customerId?: string } | undefined;
  const routeCustomerId = params?.customerId;

  if (isAuthBypassEnvironment()) {
    if (!tenantHeader) {
      throw new UnauthorizedError('Authentication required (admin API key or tenant header)');
    }
    if (routeCustomerId && tenantHeader !== routeCustomerId) {
      throw new TenantIsolationError(
        `Tenant header (${tenantHeader}) does not match requested customer resource (${routeCustomerId})`,
      );
    }
    return;
  }

  const bearer = getBearerToken(request);
  if (!bearer) {
    throw new UnauthorizedError('Authentication required (Firebase ID token or admin key)');
  }
  if (bearer.split('.').length !== 3) {
    throw new ForbiddenError('Invalid authentication token');
  }
  const account = await verifyFirebaseIdToken(bearer);
  if (!account) {
    throw new UnauthorizedError('Invalid or expired Firebase ID token');
  }
  (request as any).firebaseAccount = account;
  if (routeCustomerId && tenantHeader && tenantHeader !== routeCustomerId) {
    throw new TenantIsolationError(
      `Tenant header (${tenantHeader}) does not match requested customer resource (${routeCustomerId})`,
    );
  }
  // If there is no route param, a supplied tenant header must belong to the token owner.
  if (!routeCustomerId && tenantHeader && tenantHeader !== account.uid) {
    throw new TenantIsolationError('Tenant header does not match authenticated user');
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
  const headerKey = getAdminHeaderKey(request);

  if (!headerKey) {
    throw new UnauthorizedError('Missing administrative credentials');
  }

  if (timingSafeMatch(headerKey, env.ADMIN_API_KEY)) {
    return;
  }

  if (headerKey.split('.').length === 3) {
    const account = await verifyFirebaseIdToken(headerKey);
    if (!account) {
      throw new ForbiddenError('Invalid or expired Firebase admin token');
    }
    const allowed = getAllowedAdminEmails();
    if (!account.email || !allowed.has(account.email)) {
      throw new ForbiddenError('Account is not authorized for WhatsApp admin inbox access');
    }
    return;
  }

  throw new ForbiddenError('Invalid administrative credentials');
}
