import crypto from 'crypto';
import { redisManager } from '../queues/redis.connection';
import { logger } from './logger';

interface LocalLock {
  token: string;
  expiresAtMs: number;
}

const localLocks = new Map<string, LocalLock>();

/**
 * Best-effort distributed scheduler lock. When Redis is connected, the lock is
 * shared across processes (SET NX PX + token-checked release). Otherwise it
 * falls back to an in-process lock so single-instance deployments/dev remain
 * overlap-safe.
 */
export async function acquireSchedulerLock(
  name: string,
  ttlMs: number,
): Promise<{ release: () => Promise<void>; renew: () => Promise<boolean> } | null> {
  const token = crypto.randomUUID();
  const redisKey = `nexora:scheduler:lock:${name}`;

  try {
    const client = redisManager.getClient();
    if (client.status === 'ready') {
      const result = await client.set(redisKey, token, 'PX', ttlMs, 'NX');
      if (result !== 'OK') return null;
      return {
        renew: async () => {
          try {
            const renewed = await client.eval(
              "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end",
              1,
              redisKey,
              token,
              String(ttlMs),
            );
            return Number(renewed) === 1;
          } catch {
            return false;
          }
        },
        release: async () => {
          try {
            await client.eval(
              "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
              1,
              redisKey,
              token,
            );
          } catch {
            // lock expires naturally
          }
        },
      };
    }
  } catch {
    // fall back to local lock
  }

  // Without Redis, a process-local lock cannot prevent duplicate jobs across
  // production replicas. Fail closed and let the next tick retry instead.
  if (process.env.NODE_ENV === 'production') {
    logger.warn({ job: name }, 'Scheduler lock unavailable because Redis is not ready');
    return null;
  }

  const existing = localLocks.get(name);
  const now = Date.now();
  if (existing && existing.expiresAtMs > now) return null;
  localLocks.set(name, { token, expiresAtMs: now + ttlMs });
  return {
    renew: async () => {
      const current = localLocks.get(name);
      if (current?.token !== token) return false;
      current.expiresAtMs = Date.now() + ttlMs;
      return true;
    },
    release: async () => {
      if (localLocks.get(name)?.token === token) {
        localLocks.delete(name);
      }
    },
  };
}

export async function runExclusiveScheduledJob(
  name: string,
  ttlMs: number,
  job: () => Promise<unknown>,
): Promise<boolean> {
  const lock = await acquireSchedulerLock(name, ttlMs);
  if (!lock) {
    logger.debug({ job: name }, 'Skipping scheduled job because another instance holds the lock');
    return false;
  }
  const heartbeat = setInterval(() => {
    void lock.renew();
  }, Math.max(1000, Math.floor(ttlMs / 3)));
  heartbeat.unref?.();
  try {
    await job();
    return true;
  } catch (err) {
    logger.warn({ err, job: name }, 'Scheduled job failed');
    return false;
  } finally {
    clearInterval(heartbeat);
    await lock.release();
  }
}
