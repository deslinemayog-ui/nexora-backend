import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  deleteDoc,
  collection,
  query,
  where,
  getDocs,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';

const firebaseConfig = {
  apiKey: 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk',
  authDomain: 'nexora-d7346.firebaseapp.com',
  projectId: 'nexora-d7346',
  storageBucket: 'nexora-d7346.firebasestorage.app',
  messagingSenderId: '48359839120',
  appId: '1:48359839120:web:d6d75b0ff4e769c9ac0f15',
};

// Initialize Firebase once
export const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
export const auth = getAuth(app);
export const db = getFirestore(app);
export const googleProvider = new GoogleAuthProvider();

export interface CandidateDossier {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  targetRole: string;
  cvFileName?: string;
  cvFileSize?: number;
  cvFileDataUrl?: string;
  portfolioUrl?: string;
  notes?: string;
  prereqFields?: Record<string, string>;
  updatedAt?: string;
}

export interface FirebaseTaskRecord {
  id?: string;
  userId: string;
  conversationId: string;
  title: string;
  agentType: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'SUBMITTED';
  lastMessageSnippet?: string;
  messages?: any[];
  candidate?: CandidateDossier;
  targets?: any[];
  createdAt?: string;
  updatedAt?: string;
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export async function syncFirebaseUserProfile(
  user: User,
  isNewRegistration = false,
): Promise<void> {
  try {
    const userRef = doc(db, 'users', user.uid);
    const nowIso = new Date().toISOString();
    await runTransaction(db, async (tx) => {
      // Never swallow read failures: if tx.get fails, abort rather than treating an existing user as new.
      const snap = await tx.get(userRef);
      const profilePayload = stripUndefinedDeep({
        uid: user.uid,
        email: user.email || null,
        displayName: user.displayName || user.email?.split('@')[0] || 'Nexora User',
        photoURL: user.photoURL || null,
        lastLoginAt: nowIso,
      });

      if (snap.exists()) {
        // Existing customer: NEVER overwrite or reinstate creditBalanceCents.
        tx.set(userRef, profilePayload, { merge: true });
        return;
      }

      // Grant the $5.00 (500 cents) starter credit strictly once at initial new-user registration.
      const createdMs = user.metadata?.creationTime ? Date.parse(user.metadata.creationTime) : NaN;
      const lastSignInMs = user.metadata?.lastSignInTime ? Date.parse(user.metadata.lastSignInTime) : NaN;
      const isBrandNewAuthAccount =
        isNewRegistration ||
        (Number.isFinite(createdMs) &&
          Number.isFinite(lastSignInMs) &&
          Math.abs(lastSignInMs - createdMs) < 10 * 60 * 1000);

      tx.set(
        userRef,
        stripUndefinedDeep({
          ...profilePayload,
          creditBalanceCents: isBrandNewAuthAccount ? 500 : 0,
          ...(isBrandNewAuthAccount ? { starterCreditGranted: true } : {}),
          createdAt: nowIso,
        }),
        { merge: true },
      );
    });
  } catch (err) {
    console.error('Firestore users sync failed (check Firestore Rules):', err);
  }
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  await syncFirebaseUserProfile(result.user, false);
  return result.user;
}

export async function loginWithEmail(email: string, pass: string): Promise<User> {
  const result = await signInWithEmailAndPassword(auth, email, pass);
  await syncFirebaseUserProfile(result.user, false);
  return result.user;
}

export async function registerWithEmail(email: string, pass: string, displayName?: string): Promise<User> {
  const result = await createUserWithEmailAndPassword(auth, email, pass);
  if (displayName && result.user) {
    await updateProfile(result.user, { displayName });
  }
  await syncFirebaseUserProfile(result.user, true);
  return result.user;
}

export async function logoutUser(): Promise<void> {
  await signOut(auth);
}

export function subscribeToAuthChanges(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      syncFirebaseUserProfile(user).catch(() => undefined);
    }
    callback(user);
  });
}

/**
 * Persist user info & per-agent prerequisites array directly under users/<userId>
 * Schema: { uid, email, displayName, phone, location, creditBalanceCents, prerequisites: [{ type: 'JOB_AGENT', ... }, ...] }
 */
export async function saveCandidateDossier(userId: string, dossier: CandidateDossier): Promise<void> {
  try {
    localStorage.setItem(`nexora_candidate_${userId}`, JSON.stringify(dossier));
  } catch {}

  if (!userId || userId === 'guest-user') return;
  try {
    const userDocRef = doc(db, 'users', userId);
    const pf = dossier.prereqFields || {};
    const prerequisites = [
      stripUndefinedDeep({
        type: 'JOB_AGENT',
        targetRole: dossier.targetRole || '',
        portfolioUrl: dossier.portfolioUrl || '',
        cvFileName: dossier.cvFileName || '',
        cvFileSize: dossier.cvFileSize || 0,
        notes: dossier.notes || pf.draftingNotes || '',
      }),
      stripUndefinedDeep({
        type: 'VISA_AGENT',
        nationality: pf.nationality || '',
        relocationPurpose: pf.relocationPurpose || '',
        targetLocation: dossier.location || '',
      }),
      stripUndefinedDeep({
        type: 'EDUCATION_AGENT',
        studyLevel: pf.studyLevel || '',
        fieldOfStudy: pf.fieldOfStudy || '',
      }),
      stripUndefinedDeep({
        type: 'INVESTOR_AGENT',
        companyName: pf.companyName || '',
        industry: pf.industry || '',
        fundingStage: pf.fundingStage || '',
        targetRaise: pf.targetRaise || '',
        websiteUrl: pf.websiteUrl || '',
      }),
    ];

    // Never read, default, or write creditBalanceCents when saving profile/prerequisites.
    // Merge preserves creditBalanceCents, starterCreditGranted, createdAt, photoURL, and lastLoginAt.
    await setDoc(
      userDocRef,
      stripUndefinedDeep({
        uid: userId,
        ...(dossier.email ? { email: dossier.email } : {}),
        ...(dossier.fullName ? { displayName: dossier.fullName } : {}),
        phone: dossier.phone || '',
        location: dossier.location || '',
        prerequisites,
        updatedAt: new Date().toISOString(),
      }),
      { merge: true },
    );
  } catch (err) {
    console.error('Could not save user profile & prerequisites to Firestore users:', err);
  }
}

export async function saveUserCreditBalanceCents(userId: string, balanceCents: number): Promise<void> {
  if (!userId || userId === 'guest-user' || !Number.isFinite(balanceCents)) return;
  try {
    const clean = Math.max(0, Math.round(balanceCents));
    await setDoc(
      doc(db, 'users', userId),
      {
        creditBalanceCents: clean,
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );
  } catch (err) {
    console.warn('Could not persist updated creditBalanceCents to Firestore:', err);
  }
}

export async function loadUserCreditBalance(userId: string): Promise<string | null> {
  if (!userId || userId === 'guest-user') return null;
  try {
    const snap = await getDoc(doc(db, 'users', userId));
    if (snap.exists()) {
      const raw = snap.data()?.creditBalanceCents;
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        return (Math.max(0, raw) / 100).toFixed(2);
      }
    }
  } catch (err) {
    console.warn('Could not load user credit balance from Firestore:', err);
  }
  return null;
}

export async function loadCandidateDossier(userId: string): Promise<CandidateDossier | null> {
  if (userId && userId !== 'guest-user') {
    try {
      const userSnap = await getDoc(doc(db, 'users', userId));
      if (userSnap.exists()) {
        const data = userSnap.data() as any;
        const prereqList: Array<Record<string, any>> = Array.isArray(data.prerequisites)
          ? data.prerequisites
          : [];
        const jobP = prereqList.find((p) => p.type === 'JOB_AGENT') || {};
        const visaP = prereqList.find((p) => p.type === 'VISA_AGENT') || {};
        const eduP = prereqList.find((p) => p.type === 'EDUCATION_AGENT') || {};
        const invP = prereqList.find((p) => p.type === 'INVESTOR_AGENT') || {};

        const legacyProf = data.profile || {};
        const legacyPf =
          (!Array.isArray(data.prerequisites) ? data.prerequisites : null) || data.prereqFields || {};

        const merged: CandidateDossier = {
          fullName: data.displayName || legacyProf.fullName || data.fullName || '',
          email: data.email || legacyProf.email || '',
          phone: data.phone || legacyProf.phone || '',
          location: data.location || visaP.targetLocation || legacyProf.location || '',
          targetRole: jobP.targetRole || legacyProf.targetRole || data.targetRole || '',
          portfolioUrl: jobP.portfolioUrl || legacyProf.portfolioUrl || data.portfolioUrl || '',
          notes: jobP.notes || legacyProf.notes || data.notes || '',
          cvFileName: jobP.cvFileName || legacyProf.cvFileName || data.cvFileName || undefined,
          cvFileSize: jobP.cvFileSize || legacyProf.cvFileSize || data.cvFileSize || undefined,
          prereqFields: {
            nationality: visaP.nationality || legacyPf.nationality || '',
            relocationPurpose: visaP.relocationPurpose || legacyPf.relocationPurpose || '',
            studyLevel: eduP.studyLevel || legacyPf.studyLevel || '',
            fieldOfStudy: eduP.fieldOfStudy || legacyPf.fieldOfStudy || '',
            companyName: invP.companyName || legacyPf.companyName || '',
            industry: invP.industry || legacyPf.industry || '',
            fundingStage: invP.fundingStage || legacyPf.fundingStage || '',
            targetRaise: invP.targetRaise || legacyPf.targetRaise || '',
            websiteUrl: invP.websiteUrl || legacyPf.websiteUrl || '',
            draftingNotes: jobP.notes || legacyPf.draftingNotes || '',
          },
        };
        if (merged.fullName || merged.phone || merged.targetRole || prereqList.length > 0) {
          return merged;
        }
      }
      // One-time migration fallback from legacy candidates/<userId>
      const legacySnap = await getDoc(doc(db, 'candidates', userId));
      if (legacySnap.exists()) {
        const legacyData = legacySnap.data() as CandidateDossier;
        void saveCandidateDossier(userId, legacyData);
        return legacyData;
      }
    } catch (err) {
      console.warn('Could not load user profile from Firestore (checking localStorage):', err);
    }
  }

  try {
    const raw = localStorage.getItem(`nexora_candidate_${userId}`);
    if (raw) {
      return JSON.parse(raw) as CandidateDossier;
    }
  } catch {}
  return null;
}

/**
 * Create a new background task on Firebase Firestore
 */
export async function createFirebaseTask(task: FirebaseTaskRecord): Promise<string> {
  const taskId = task.id || `task-${Date.now()}`;
  try {
    const taskDocRef = doc(db, 'tasks', taskId);
    const cleanTask = stripUndefinedDeep({ ...task, id: taskId });
    if (cleanTask.candidate?.cvFileDataUrl && cleanTask.candidate.cvFileDataUrl.length > 500000) {
      cleanTask.candidate = { ...cleanTask.candidate };
      delete cleanTask.candidate.cvFileDataUrl;
    }
    await setDoc(
      taskDocRef,
      {
        ...cleanTask,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  } catch (err) {
    console.error('Could not create Firestore task document:', err);
  }
  return taskId;
}

export async function loadUserFirebaseTasks(userId: string): Promise<FirebaseTaskRecord[]> {
  if (!userId || userId === 'guest-user') return [];
  try {
    const q = query(collection(db, 'tasks'), where('userId', '==', userId));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FirebaseTaskRecord, 'id'>) }));
    return items.sort((a, b) => {
      const ta = typeof a.updatedAt === 'string' ? Date.parse(a.updatedAt) : 0;
      const tb = typeof b.updatedAt === 'string' ? Date.parse(b.updatedAt) : 0;
      return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
    });
  } catch (err) {
    console.error('Could not load tasks from Firestore:', err);
    return [];
  }
}

export async function deleteFirebaseTask(
  userId: string,
  conversationId: string,
  userEmail?: string | null,
): Promise<void> {
  if (!conversationId) return;
  try {
    await deleteDoc(doc(db, 'tasks', conversationId)).catch(() => undefined);
    if (userId && userId !== 'guest-user') {
      const q = query(
        collection(db, 'tasks'),
        where('userId', '==', userId),
        where('conversationId', '==', conversationId),
      );
      const snap = await getDocs(q);
      await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
    }
    // Cascade delete any matching submission receipts & messages in Firestore
    const subByConv = query(
      collection(db, 'nexora_submissions'),
      where('conversationId', '==', conversationId),
    );
    const subSnap = await getDocs(subByConv);
    await Promise.all(subSnap.docs.map((d) => deleteDoc(d.ref)));

    if (userEmail) {
      const subByEmail = query(
        collection(db, 'nexora_submissions'),
        where('customerEmail', '==', userEmail),
      );
      const subEmailSnap = await getDocs(subByEmail);
      await Promise.all(
        subEmailSnap.docs
          .filter((d) => !d.data().conversationId || d.data().conversationId === conversationId)
          .map((d) => deleteDoc(d.ref)),
      );
    }

    const msgQ = query(
      collection(db, 'nexora_messages'),
      where('conversationId', '==', conversationId),
    );
    const msgSnap = await getDocs(msgQ);
    await Promise.all(msgSnap.docs.map((d) => deleteDoc(d.ref)));
  } catch (err) {
    console.warn('Could not delete Firestore task:', err);
  }
}

/**
 * Delete all Firestore tasks, submissions, messages & candidate dossier records for a user
 */
export async function clearUserFirestoreData(userId: string, userEmail?: string | null): Promise<void> {
  try {
    localStorage.removeItem(`nexora_candidate_${userId}`);
  } catch {}

  try {
    await deleteDoc(doc(db, 'candidates', userId));
    const q = query(collection(db, 'tasks'), where('userId', '==', userId));
    const snap = await getDocs(q);
    await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));

    if (userEmail) {
      const subQ = query(collection(db, 'nexora_submissions'), where('customerEmail', '==', userEmail));
      const subSnap = await getDocs(subQ);
      await Promise.all(subSnap.docs.map((d) => deleteDoc(d.ref)));
    }
    const subUidQ = query(collection(db, 'nexora_submissions'), where('userUid', '==', userId));
    const subUidSnap = await getDocs(subUidQ);
    await Promise.all(subUidSnap.docs.map((d) => deleteDoc(d.ref)));
  } catch (err) {
    console.warn('Could not clear Firestore data:', err);
  }
}

export interface FirestoreAgentConfig {
  id: string;
  agentType: string;
  taskKey: string;
  name: string;
  description: string;
  costPerSubmissionCents: number;
  costPerSubmissionDollars: string;
  billingUnit?: 'per_submission' | 'per_hour' | 'per_minute';
  sortOrder: number;
  isActive: boolean;
}

const DEFAULT_FIRESTORE_AGENTS: Omit<FirestoreAgentConfig, 'id'>[] = [
  {
    agentType: 'JOB_AGENT',
    taskKey: 'employment',
    name: 'Find Employment',
    description: 'Draft CV, match live multi-sector roles for any profession & apply autonomously',
    costPerSubmissionCents: 25,
    costPerSubmissionDollars: '0.25',
    billingUnit: 'per_submission',
    sortOrder: 1,
    isActive: true,
  },
  {
    agentType: 'VISA_AGENT',
    taskKey: 'relocate',
    name: 'Relocate Abroad',
    description: 'Build Relocation & Visa Dossier PDF, match sponsored roles & pathways',
    costPerSubmissionCents: 200,
    costPerSubmissionDollars: '2.00',
    billingUnit: 'per_submission',
    sortOrder: 2,
    isActive: true,
  },
  {
    agentType: 'INVESTOR_AGENT',
    taskKey: 'investors',
    name: 'Find Investors',
    description: 'Compile Investor Pitch Deck & Business Plan, launch AI Pitch Room & submit to VCs',
    costPerSubmissionCents: 100,
    costPerSubmissionDollars: '1.00',
    billingUnit: 'per_submission',
    sortOrder: 3,
    isActive: true,
  },
  {
    agentType: 'EDUCATION_AGENT',
    taskKey: 'scholarships',
    name: 'Find Scholarships',
    description: 'Draft Motivation Letter PDF, match global scholarships & apply',
    costPerSubmissionCents: 100,
    costPerSubmissionDollars: '1.00',
    billingUnit: 'per_submission',
    sortOrder: 4,
    isActive: true,
  },
  {
    agentType: 'MEETING_AGENT',
    taskKey: 'meeting-agent',
    name: 'Get an AI Agent',
    description: 'Deploy a photorealistic AI video agent into Google Meet, Zoom & Teams',
    costPerSubmissionCents: 2900,
    costPerSubmissionDollars: '29.00',
    billingUnit: 'per_hour',
    sortOrder: 5,
    isActive: true,
  },
  {
    agentType: 'BUSINESS_AGENT',
    taskKey: 'grow-business',
    name: 'Grow My Business',
    description: 'Discover B2B leads daily, send 2-page brochure & pitch prospects live with your AI Twin',
    costPerSubmissionCents: 50,
    costPerSubmissionDollars: '0.50',
    billingUnit: 'per_submission',
    sortOrder: 6,
    isActive: true,
  },
];

const REMOVED_AGENT_DOC_IDS = new Set(['PITCH_TWIN_AGENT', 'AUTOPILOT_AGENT']);

/**
 * Read specialist agents & fees directly from Firebase Firestore (`agents` collection).
 * Strictly read-only: NEVER writes, overwrites, or deletes Firestore `agents` documents from the browser.
 */
export async function loadOrSeedFirestoreAgents(): Promise<FirestoreAgentConfig[]> {
  try {
    const colRef = collection(db, 'agents');
    const snap = await getDocs(colRef);
    const byId = new Map<string, FirestoreAgentConfig>();

    for (const d of snap.docs) {
      if (REMOVED_AGENT_DOC_IDS.has(d.id)) {
        continue;
      }
      const raw = d.data() as Partial<FirestoreAgentConfig>;
      const cents =
        typeof raw.costPerSubmissionCents === 'number'
          ? raw.costPerSubmissionCents
          : typeof raw.costPerSubmissionDollars === 'string'
            ? Math.round(parseFloat(raw.costPerSubmissionDollars) * 100)
            : 100;
      const safeCents = Number.isFinite(cents) ? cents : 100;
      const fallbackDef = DEFAULT_FIRESTORE_AGENTS.find((x) => x.agentType === (raw.agentType || d.id));
      byId.set(d.id, {
        id: d.id,
        agentType: raw.agentType || d.id,
        taskKey: raw.taskKey || fallbackDef?.taskKey || 'employment',
        name: raw.name || fallbackDef?.name || d.id,
        description: raw.description || fallbackDef?.description || '',
        costPerSubmissionCents: safeCents,
        costPerSubmissionDollars: (safeCents / 100).toFixed(2),
        billingUnit: raw.billingUnit || fallbackDef?.billingUnit || 'per_submission',
        sortOrder: typeof raw.sortOrder === 'number' ? raw.sortOrder : fallbackDef?.sortOrder ?? 99,
        isActive: raw.isActive !== false,
      });
    }

    // In-memory fallback only if a default agent doc is absent from the snapshot (never write to Firestore)
    for (const def of DEFAULT_FIRESTORE_AGENTS) {
      if (!byId.has(def.agentType)) {
        byId.set(def.agentType, { id: def.agentType, ...def });
      }
    }

    return Array.from(byId.values())
      .filter((a) => a.isActive)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  } catch (err) {
    console.warn('Could not load agents from Firestore:', err);
    return DEFAULT_FIRESTORE_AGENTS.map((a) => ({ id: a.agentType, ...a }));
  }
}

export { onAuthStateChanged, type User };

// Attach the signed-in user's Firebase ID token to all backend API requests so
// protected endpoints can verify identity server-side without changing every call site.
if (typeof window !== 'undefined' && typeof globalThis.fetch === 'function') {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const configuredApiBase =
    (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';
  let configuredApiOrigin = '';
  try {
    configuredApiOrigin = configuredApiBase
      ? new URL(configuredApiBase, window.location.origin).origin
      : '';
  } catch {
    configuredApiOrigin = '';
  }
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    try {
      const rawUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input instanceof Request
              ? input.url
              : String(input);
      const resolved = new URL(rawUrl, window.location.origin);
      const isApiRequest = resolved.pathname.startsWith('/api/');
      const isTrustedOrigin =
        resolved.origin === window.location.origin ||
        (configuredApiOrigin !== '' && resolved.origin === configuredApiOrigin) ||
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(resolved.origin);
      const currentUser = auth.currentUser;
      if (isApiRequest && isTrustedOrigin && currentUser) {
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        if (!headers.has('Authorization')) {
          const token = await currentUser.getIdToken();
          if (token) headers.set('Authorization', `Bearer ${token}`);
        }
        return nativeFetch(input, { ...(init || {}), headers });
      }
    } catch {
      // fall through to the original fetch behavior
    }
    return nativeFetch(input, init);
  }) as typeof fetch;
}
