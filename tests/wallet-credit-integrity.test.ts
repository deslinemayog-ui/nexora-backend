import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NexoraRepository } from '../src/database/repository';
import { AgentType } from '../src/database/types';

describe('Wallet Credit Integrity & Starter Credit Protection', () => {
  const walletFilePath = path.resolve(process.cwd(), 'storage', 'nexora-wallets.json');
  let originalWalletFile: string | null = null;
  let originalWalletFileExisted = false;

  beforeEach(() => {
    originalWalletFileExisted = fs.existsSync(walletFilePath);
    originalWalletFile = originalWalletFileExisted ? fs.readFileSync(walletFilePath, 'utf8') : null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWalletFileExisted && originalWalletFile !== null) {
      fs.writeFileSync(walletFilePath, originalWalletFile, 'utf8');
    } else if (!originalWalletFileExisted && fs.existsSync(walletFilePath)) {
      fs.unlinkSync(walletFilePath);
    }
  });

  it('prefers users/<uid>.creditBalanceCents ($74.75) and never lets stale nexora_wallets ($5.00) override it or write back on read', async () => {
    const repo = new NexoraRepository({ useInMemory: true });
    repo.setForceRemoteWalletInTests(true);
    const uid = `user_integrity_read_${Date.now()}`;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && url.includes(`/users/${uid}`)) {
        return new Response(
          JSON.stringify({
            fields: {
              creditBalanceCents: { integerValue: '7475' },
              updatedAt: { stringValue: '2026-12-01T10:00:00.000Z' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'GET' && url.includes(`/nexora_wallets/`)) {
        return new Response(
          JSON.stringify({
            fields: {
              balanceCents: { integerValue: '500' },
              updatedAt: { stringValue: '2026-12-05T10:00:00.000Z' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch call during read: ${method} ${url}`);
    });

    const wallet = await repo.getCustomerWallet(uid, uid);
    expect(wallet.balanceCents).toBe(7475);
    expect(wallet.balanceDollars).toBe('74.75');

    // Read-only call must NEVER issue any PATCH to Firestore or consult nexora_wallets for signed-in users
    const patchCalls = fetchSpy.mock.calls.filter(([, init]) => (init?.method || 'GET').toUpperCase() !== 'GET');
    expect(patchCalls).toHaveLength(0);
    const shadowCalls = fetchSpy.mock.calls.filter(([input]) => String(input).includes('nexora_wallets'));
    expect(shadowCalls).toHaveLength(0);
  });

  it('deducts from $74.75 (7475 -> 7425 for 1 BUSINESS_AGENT lead), never from $5.00', async () => {
    const repo = new NexoraRepository({ useInMemory: true });
    repo.setForceRemoteWalletInTests(true);
    const uid = `user_integrity_deduct_${Date.now()}`;
    const patchBodies: Array<{ url: string; body: any }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && url.includes(`/users/${uid}`)) {
        return new Response(
          JSON.stringify({
            fields: {
              creditBalanceCents: { integerValue: '7475' },
              updatedAt: { stringValue: '2026-12-05T08:00:00.000Z' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'PATCH') {
        patchBodies.push({ url, body: JSON.parse(String(init?.body || '{}')) });
        return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const res = await repo.deductSubmissionCredits(uid, AgentType.BUSINESS_AGENT, 1, 50, uid);
    expect(res.chargedCents).toBe(50);
    expect(res.remainingBalanceCents).toBe(7425);
    expect(res.remainingBalanceDollars).toBe('74.25');

    const userPatch = patchBodies.find((p) => p.url.includes(`/users/${uid}`));
    expect(userPatch).toBeDefined();
    expect(userPatch?.url).toContain('currentDocument.exists=true');
    expect(userPatch?.body?.fields?.creditBalanceCents?.integerValue).toBe('7425');
  });

  it('aborts mutations on transient Firestore errors without overwriting $74.75 and preserves Paystack ref for retry', async () => {
    const repo = new NexoraRepository({ useInMemory: true });
    repo.setForceRemoteWalletInTests(true);
    const uid = `user_integrity_err_${Date.now()}`;
    let firestoreHealthy = false;
    const patchCalls: Array<{ url: string; body: any }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (method === 'GET' && url.includes(`/users/${uid}`)) {
        if (!firestoreHealthy) {
          return new Response('Backend Error', { status: 500 });
        }
        return new Response(
          JSON.stringify({
            fields: {
              creditBalanceCents: { integerValue: '7475' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'PATCH') {
        patchCalls.push({ url, body: JSON.parse(String(init?.body || '{}')) });
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    // 1. Read fails -> returns 0 locally but writes ZERO PATCH requests and does not fabricate $5.00
    const walletDuringOutage = await repo.getCustomerWallet(uid, uid);
    expect(walletDuringOutage.balanceCents).toBe(0);
    expect(patchCalls).toHaveLength(0);

    // 2. Deduction fails closed -> throws & writes ZERO PATCH requests
    await expect(repo.deductSubmissionCredits(uid, AgentType.BUSINESS_AGENT, 1, 50, uid)).rejects.toThrow(
      /failed to verify live wallet balance/i,
    );
    expect(patchCalls).toHaveLength(0);

    // 3. Top-up fails closed -> throws, writes ZERO PATCH requests, does NOT burn Paystack reference
    await expect(repo.addWalletCredits(uid, 1000, 'PAYSTACK_REF_RETRY_1', uid)).rejects.toThrow(
      /failed to verify live wallet balance/i,
    );
    expect(patchCalls).toHaveLength(0);

    // 4. Once Firestore recovers, retrying the SAME Paystack reference succeeds and adds to $74.75 -> $84.75!
    firestoreHealthy = true;
    const topupRes = await repo.addWalletCredits(uid, 1000, 'PAYSTACK_REF_RETRY_1', uid);
    expect(topupRes.credited).toBe(true);
    expect(topupRes.alreadyProcessed).toBe(false);
    expect(topupRes.balanceCents).toBe(8475);
    expect(topupRes.balanceDollars).toBe('84.75');

    const userPatch = patchCalls.find((p) => p.url.includes(`/users/${uid}`));
    expect(userPatch?.body?.fields?.creditBalanceCents?.integerValue).toBe('8475');
  });

  it('never reinstates $5.00 starter credits when a signed-in user doc returns 404 NOT_FOUND', async () => {
    const repo = new NexoraRepository({ useInMemory: true });
    repo.setForceRemoteWalletInTests(true);
    const uid = `user_integrity_404_${Date.now()}`;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ error: { code: 404, status: 'NOT_FOUND' } }), { status: 404 });
    });

    const wallet = await repo.getCustomerWallet(uid, uid);
    expect(wallet.balanceCents).toBe(0);
    expect(wallet.balanceDollars).toBe('0.00');

    const patchCalls = fetchSpy.mock.calls.filter(([, init]) => (init?.method || 'GET').toUpperCase() !== 'GET');
    expect(patchCalls).toHaveLength(0);
  });

  it('verifies frontend Firebase profile sync uses runTransaction and saveCandidateDossier never writes creditBalanceCents', () => {
    const firebaseTs = fs.readFileSync(path.resolve(process.cwd(), 'web', 'src', 'firebase.ts'), 'utf8');

    const syncMatch = firebaseTs.match(/export async function syncFirebaseUserProfile[\s\S]*?\n\}/);
    expect(syncMatch?.[0]).toContain('runTransaction');
    expect(syncMatch?.[0]).not.toContain('.catch(() => null)');

    const dossierMatch = firebaseTs.match(/export async function saveCandidateDossier[\s\S]*?\n\}/);
    expect(dossierMatch?.[0]).toBeDefined();
    const dossierCodeOnly = (dossierMatch?.[0] || '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(dossierCodeOnly).not.toContain('creditBalanceCents');
    expect(dossierCodeOnly).toContain('{ merge: true }');
  });

  it('verifies Firestore agents pricing is never overwritten by frontend read loader or backend seeder', () => {
    const firebaseTs = fs.readFileSync(path.resolve(process.cwd(), 'web', 'src', 'firebase.ts'), 'utf8');
    const loaderMatch = firebaseTs.match(/export async function loadOrSeedFirestoreAgents[\s\S]*?\n\}/);
    expect(loaderMatch?.[0]).toBeDefined();
    const loaderCodeOnly = (loaderMatch?.[0] || '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(loaderCodeOnly).not.toContain('setDoc(');
    expect(loaderCodeOnly).not.toContain('deleteDoc(');

    const repoTs = fs.readFileSync(path.resolve(process.cwd(), 'src', 'database', 'repository.ts'), 'utf8');
    const seederMatch = repoTs.match(/private async ensureFirestoreAgentsSeeded[\s\S]*?\n  \}/);
    expect(seederMatch?.[0]).toBeDefined();
    expect(seederMatch?.[0]).toContain('currentDocument.exists=false');
  });
});
