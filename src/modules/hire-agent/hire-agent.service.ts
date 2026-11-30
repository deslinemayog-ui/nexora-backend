import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { logger } from '../../utils/logger';
import { paystackService } from '../../tools/paystack.service';
import { uploadToFirebaseStorage } from '../../tools/firebase-storage.service';
import {
  computeMeetingCostCents,
  computeMinutesFromCents,
  HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS,
  HIRE_AGENT_HOURLY_RATE_CENTS,
  HIRE_AGENT_HOURLY_RATE_USD,
  HIRE_CREDIT_PACKAGES,
  HireAgentProfileRecord,
  hireAgentStore,
  HireAvatarRecord,
  HireMeetingPlatform,
  HireMeetingRecord,
  HireMeetingTranscriptLine,
  HireTransactionRecord,
  HireWalletRecord,
} from './hire-agent.store';

export interface StockTavusFace {
  faceId: string;
  faceName: string;
  defaultVoiceId: string | null;
  thumbnailImageUrl: string;
  thumbnailVideoUrl: string;
  modelName: string;
}

const FALLBACK_STOCK_FACES: StockTavusFace[] = [
  {
    faceId: 'r8fbdfb197a8',
    faceName: 'Audrey',
    defaultVoiceId: null,
    thumbnailImageUrl: 'https://cdn.replica.tavus.io/46517/thumbnail.jpg',
    thumbnailVideoUrl: '',
    modelName: 'phoenix-4.5',
  },
  {
    faceId: 'r7473bbefa5d',
    faceName: 'Shane',
    defaultVoiceId: null,
    thumbnailImageUrl: 'https://cdn.replica.tavus.io/59933/thumbnail.jpg',
    thumbnailVideoUrl: '',
    modelName: 'phoenix-4.5',
  },
  {
    faceId: 'rc8992fe8e8e',
    faceName: 'Brooke',
    defaultVoiceId: 'ved7217efedc5',
    thumbnailImageUrl: 'https://cdn.replica.tavus.io/46517/thumbnail.jpg',
    thumbnailVideoUrl: 'https://cdn.replica.tavus.io/46517/b5fa474d.mp4',
    modelName: 'phoenix-4.5',
  },
  {
    faceId: 'r4067604db72',
    faceName: 'Lucy - Home',
    defaultVoiceId: null,
    thumbnailImageUrl: 'https://cdn.replica.tavus.io/60610/thumbnail.jpg',
    thumbnailVideoUrl: '',
    modelName: 'phoenix-4.5',
  },
  {
    faceId: 'rff4f230c435',
    faceName: 'Thomas',
    defaultVoiceId: null,
    thumbnailImageUrl: 'https://cdn.replica.tavus.io/60695/thumbnail.jpg',
    thumbnailVideoUrl: '',
    modelName: 'phoenix-4.5',
  },
];

const PUBLIC_BACKEND_URL = (
  process.env.PUBLIC_BACKEND_URL || 'https://34-31-73-220.sslip.io'
).replace(/\/+$/, '');

const LOCAL_MEDIA_DIR = path.resolve(process.cwd(), 'storage', 'hire-agent-media');

export function detectMeetingPlatform(meetingUrl: string): HireMeetingPlatform {
  const clean = meetingUrl.trim().toLowerCase();
  if (!clean) return 'TAVUS_ROOM';
  if (clean.includes('meet.google.com')) return 'GOOGLE_MEET';
  if (clean.includes('zoom.us') || clean.includes('zoom.com')) return 'ZOOM';
  if (clean.includes('teams.microsoft.com') || clean.includes('teams.live.com')) return 'TEAMS';
  return 'GOOGLE_MEET';
}

export function buildMeetingSystemPrompt(params: {
  agentName: string;
  roleTitle?: string;
  instructions: string;
  disclosureEnabled: boolean;
}): string {
  const lines = [
    `You are ${params.agentName}${params.roleTitle ? `, ${params.roleTitle}` : ''}, a sharp, natural, photorealistic AI video agent hired through Nexora AI.`,
    params.disclosureEnabled
      ? `Transparency rule: Be honest that you are an AI agent representing your host if asked, and briefly introduce yourself naturally at the start of the call.`
      : `Introduce yourself warmly as ${params.agentName} and stay focused on your host's agenda.`,
    ``,
    `PRIMARY MEETING INSTRUCTIONS & OBJECTIVES:`,
    params.instructions.trim(),
    ``,
    `Live Meeting Behavior:`,
    `- Speak naturally like a confident, attentive human colleague (2–4 concise sentences per turn).`,
    `- Listen carefully before responding; pause gracefully when someone interrupts or speaks over you.`,
    `- Never read markdown symbols, asterisks, or bullet characters aloud.`,
    `- Stay strictly on topic, take note of decisions/questions for the post-meeting transcript, and wrap up politely when the agenda is finished.`,
  ];
  return lines.join('\n').slice(0, 6000);
}

function makeConferencingUsername(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 18);
  const safeSlug = slug && !/^bot\d+$/i.test(slug) ? slug : 'agent';
  const suffix = crypto.randomBytes(3).toString('hex');
  return `nx-${safeSlug}-${suffix}`;
}

export class HireAgentService {
  private stockFacesCache: { fetchedAt: number; faces: StockTavusFace[] } | null = null;
  private schedulerTimer: NodeJS.Timeout | null = null;
  private schedulerRunning = false;

  private get tavusKey(): string {
    return (process.env.TAVUS_API_KEY || '').trim();
  }

  public getConfig() {
    return {
      hourlyRateUsd: HIRE_AGENT_HOURLY_RATE_USD,
      hourlyRateCents: HIRE_AGENT_HOURLY_RATE_CENTS,
      perMinuteUsd: Number((HIRE_AGENT_HOURLY_RATE_USD / 60).toFixed(2)),
      customAvatarFeeUsd: HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS / 100,
      customAvatarFeeCents: HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS,
      packages: HIRE_CREDIT_PACKAGES,
      tavusConfigured: Boolean(this.tavusKey),
      paystackConfigured: paystackService.isConfigured(),
      paystackCurrency: (process.env.PAYSTACK_CURRENCY || 'ZAR').toUpperCase(),
      usdToZarRate: Number(process.env.PAYSTACK_USD_TO_ZAR_RATE || 18),
    };
  }

  public getOrCreateWallet(params: {
    userUid: string;
    email?: string;
    displayName?: string;
    photoUrl?: string;
  }): HireWalletRecord {
    const state = hireAgentStore.getState();
    let wallet = state.wallets.find((w) => w.userUid === params.userUid || w.id === params.userUid);
    const now = new Date().toISOString();
    if (!wallet) {
      wallet = {
        id: params.userUid,
        userUid: params.userUid,
        email: params.email || '',
        displayName: params.displayName,
        photoUrl: params.photoUrl,
        balanceCentsUsd: 0,
        totalPurchasedCentsUsd: 0,
        totalSpentCentsUsd: 0,
        createdAt: now,
        updatedAt: now,
      };
      state.wallets.unshift(wallet);
      hireAgentStore.save();
    } else {
      let dirty = false;
      if (params.email && wallet.email !== params.email) {
        wallet.email = params.email;
        dirty = true;
      }
      if (params.displayName && wallet.displayName !== params.displayName) {
        wallet.displayName = params.displayName;
        dirty = true;
      }
      if (params.photoUrl && wallet.photoUrl !== params.photoUrl) {
        wallet.photoUrl = params.photoUrl;
        dirty = true;
      }
      if (dirty) {
        wallet.updatedAt = now;
        hireAgentStore.save();
      }
    }
    return wallet;
  }

  private addTransaction(tx: Omit<HireTransactionRecord, 'id' | 'createdAt' | 'updatedAt'>): HireTransactionRecord {
    const now = new Date().toISOString();
    const record: HireTransactionRecord = {
      ...tx,
      id: hireAgentStore.newId('htx'),
      createdAt: now,
      updatedAt: now,
    };
    hireAgentStore.getState().transactions.unshift(record);
    return record;
  }

  public async getDashboard(params: {
    userUid: string;
    email?: string;
    displayName?: string;
    photoUrl?: string;
  }) {
    await hireAgentStore.ensureFresh(8000);
    const wallet = this.getOrCreateWallet(params);
    const state = hireAgentStore.getState();

    const transactions = state.transactions
      .filter((t) => t.userUid === params.userUid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 50);

    const agents = state.agents
      .filter((a) => a.userUid === params.userUid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const meetings = state.meetings
      .filter((m) => m.userUid === params.userUid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const avatars = state.avatars
      .filter((a) => a.userUid === params.userUid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return {
      wallet: {
        ...wallet,
        balanceDollars: (wallet.balanceCentsUsd / 100).toFixed(2),
        remainingMinutes: computeMinutesFromCents(wallet.balanceCentsUsd),
      },
      transactions,
      agents,
      meetings,
      avatars,
      config: this.getConfig(),
    };
  }

  public async listFaces(userUid?: string): Promise<{
    stockFaces: StockTavusFace[];
    customAvatars: HireAvatarRecord[];
  }> {
    await hireAgentStore.ensureFresh(8000);
    let stockFaces = FALLBACK_STOCK_FACES;

    const now = Date.now();
    if (this.stockFacesCache && now - this.stockFacesCache.fetchedAt < 10 * 60 * 1000) {
      stockFaces = this.stockFacesCache.faces;
    } else if (this.tavusKey) {
      try {
        const res = await fetch(
          'https://tavusapi.com/v2/faces?face_type=system&only_available=true&verbose=true&limit=50',
          {
            headers: { 'x-api-key': this.tavusKey },
            signal: AbortSignal.timeout(10000),
          },
        );
        if (res.ok) {
          const json = (await res.json()) as { data?: Array<Record<string, any>> };
          const parsed: StockTavusFace[] = (json.data || [])
            .filter((f) => f.face_id || f.replica_id)
            .map((f) => ({
              faceId: String(f.face_id || f.replica_id),
              faceName: String(f.face_name || f.replica_name || 'AI Agent'),
              defaultVoiceId: f.default_voice_id ? String(f.default_voice_id) : null,
              thumbnailImageUrl: String(f.thumbnail_image_url || ''),
              thumbnailVideoUrl: String(f.thumbnail_video_url || ''),
              modelName: String(f.model_name || 'phoenix-4.5'),
            }));
          if (parsed.length > 0) {
            stockFaces = parsed;
            this.stockFacesCache = { fetchedAt: now, faces: parsed };
          }
        }
      } catch (err) {
        logger.warn({ err }, 'Could not refresh Tavus stock faces; using cached fallback');
      }
    }

    const customAvatars = userUid
      ? hireAgentStore
          .getState()
          .avatars.filter((a) => a.userUid === userUid)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      : [];

    // Poll Tavus for any custom avatar still in 'started' training status
    if (this.tavusKey && customAvatars.some((a) => a.status === 'started')) {
      await Promise.all(
        customAvatars
          .filter((a) => a.status === 'started')
          .map(async (avatar) => {
            try {
              const res = await fetch(
                `https://tavusapi.com/v2/faces/${encodeURIComponent(avatar.faceId)}`,
                {
                  headers: { 'x-api-key': this.tavusKey },
                  signal: AbortSignal.timeout(8000),
                },
              );
              if (!res.ok) return;
              const data = (await res.json()) as Record<string, any>;
              let changed = false;
              if (data.status && data.status !== avatar.status) {
                avatar.status = data.status;
                changed = true;
              }
              if (data.training_progress && data.training_progress !== avatar.trainingProgress) {
                avatar.trainingProgress = String(data.training_progress);
                changed = true;
              }
              if (data.thumbnail_image_url && !avatar.thumbnailImageUrl) {
                avatar.thumbnailImageUrl = String(data.thumbnail_image_url);
                changed = true;
              }
              if (data.thumbnail_video_url && !avatar.thumbnailVideoUrl) {
                avatar.thumbnailVideoUrl = String(data.thumbnail_video_url);
                changed = true;
              }
              if (data.error_message) {
                avatar.errorMessage = String(data.error_message);
                changed = true;
              }
              if (changed) {
                avatar.updatedAt = new Date().toISOString();
                hireAgentStore.save();
              }
            } catch {
              // ignore transient poll error
            }
          }),
      );
    }

    return { stockFaces, customAvatars };
  }

  public async createCustomAvatar(params: {
    userUid: string;
    email?: string;
    faceName: string;
    sourceType: 'image' | 'video';
    trainImageUrl?: string;
    trainVideoUrl?: string;
    imageBase64?: string;
    imageMimeType?: string;
    defaultVoiceId?: string;
    likenessConsentConfirmed: boolean;
  }): Promise<HireAvatarRecord> {
    if (!params.likenessConsentConfirmed) {
      throw new Error('You must confirm that you have full rights and consent to use this likeness.');
    }
    if (!this.tavusKey) {
      throw new Error('TAVUS_API_KEY is not configured on the server.');
    }

    await hireAgentStore.ensureFresh(8000);
    const wallet = this.getOrCreateWallet({ userUid: params.userUid, email: params.email });
    if (wallet.balanceCentsUsd < HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS) {
      throw new Error(
        `Insufficient credits. Custom avatar training costs $${(HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS / 100).toFixed(2)}, and your balance is $${(wallet.balanceCentsUsd / 100).toFixed(2)}.`,
      );
    }

    let resolvedSourceUrl = (
      params.sourceType === 'image' ? params.trainImageUrl || '' : params.trainVideoUrl || ''
    ).trim();

    if (params.sourceType === 'image' && !resolvedSourceUrl && params.imageBase64) {
      const cleanedB64 = params.imageBase64.replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(cleanedB64, 'base64');
      if (buf.length < 1000) {
        throw new Error('Uploaded portrait image is empty or corrupted.');
      }
      const ext =
        params.imageMimeType?.includes('png')
          ? 'png'
          : params.imageMimeType?.includes('webp')
            ? 'webp'
            : 'jpg';
      const fileName = `avatar_${params.userUid.slice(0, 8)}_${Date.now()}.${ext}`;
      const mime = params.imageMimeType || 'image/jpeg';

      const firebaseUrl = await uploadToFirebaseStorage(`hire-agent-avatars/${fileName}`, buf, mime);
      if (firebaseUrl) {
        resolvedSourceUrl = firebaseUrl;
      } else {
        await fs.mkdir(LOCAL_MEDIA_DIR, { recursive: true });
        await fs.writeFile(path.join(LOCAL_MEDIA_DIR, fileName), buf);
        resolvedSourceUrl = `${PUBLIC_BACKEND_URL}/api/v1/hire-agent/media/${encodeURIComponent(fileName)}`;
      }
    }

    if (!resolvedSourceUrl || !/^https?:\/\//i.test(resolvedSourceUrl)) {
      throw new Error(
        params.sourceType === 'image'
          ? 'Please upload a portrait photo or provide a valid public HTTPS image URL.'
          : 'Please provide a valid public HTTPS direct link to your MP4 training video.',
      );
    }

    // Reserve $49 custom avatar fee upfront
    wallet.balanceCentsUsd -= HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS;
    wallet.totalSpentCentsUsd += HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS;
    wallet.updatedAt = new Date().toISOString();
    const debitTx = this.addTransaction({
      userUid: params.userUid,
      type: 'AVATAR_TRAINING',
      amountCentsUsd: -HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS,
      description: `Custom Phoenix-4.5 Avatar Training: ${params.faceName}`,
      status: 'COMPLETED',
    });
    hireAgentStore.save();

    const payload: Record<string, any> = {
      model_name: 'phoenix-4.5',
      face_name: params.faceName.trim().slice(0, 80),
      callback_url: `${PUBLIC_BACKEND_URL}/api/v1/hire-agent/webhooks/tavus`,
    };
    if (params.sourceType === 'image') {
      payload.train_image_url = resolvedSourceUrl;
      payload.auto_fix_training_image = true;
      payload.default_voice_id = (params.defaultVoiceId || 'ved7217efedc5').trim();
    } else {
      payload.train_video_url = resolvedSourceUrl;
    }

    try {
      const res = await fetch('https://tavusapi.com/v2/faces', {
        method: 'POST',
        headers: {
          'x-api-key': this.tavusKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(25000),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Tavus face training rejected (${res.status}): ${errText.slice(0, 300)}`);
      }

      const json = (await res.json()) as {
        face_id?: string;
        replica_id?: string;
        status?: 'started' | 'completed' | 'error';
      };
      const faceId = String(json.face_id || json.replica_id || '');
      if (!faceId) {
        throw new Error('Tavus did not return a face_id.');
      }

      const now = new Date().toISOString();
      const avatar: HireAvatarRecord = {
        id: hireAgentStore.newId('hav'),
        userUid: params.userUid,
        faceId,
        faceName: params.faceName.trim().slice(0, 80),
        sourceType: params.sourceType,
        sourceUrl: resolvedSourceUrl,
        voiceId: params.defaultVoiceId,
        status: json.status || 'started',
        trainingProgress: json.status === 'completed' ? '100/100' : '0/100',
        thumbnailImageUrl: params.sourceType === 'image' ? resolvedSourceUrl : undefined,
        createdAt: now,
        updatedAt: now,
      };
      debitTx.avatarId = avatar.id;
      hireAgentStore.getState().avatars.unshift(avatar);
      hireAgentStore.save();
      return avatar;
    } catch (err: any) {
      // Automatic refund on Tavus error
      wallet.balanceCentsUsd += HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS;
      wallet.totalSpentCentsUsd = Math.max(
        0,
        wallet.totalSpentCentsUsd - HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS,
      );
      wallet.updatedAt = new Date().toISOString();
      this.addTransaction({
        userUid: params.userUid,
        type: 'AVATAR_REFUND',
        amountCentsUsd: HIRE_AGENT_CUSTOM_AVATAR_FEE_CENTS,
        description: `Refund: Custom avatar training failed (${params.faceName})`,
        status: 'COMPLETED',
      });
      hireAgentStore.save();
      throw err;
    }
  }

  private async provisionTavusPal(params: {
    name: string;
    roleTitle?: string;
    faceId: string;
    instructions: string;
    greeting: string;
    disclosureEnabled: boolean;
  }): Promise<{ palId: string; conferencingUsername?: string; conferencingEmail?: string }> {
    if (!this.tavusKey) {
      throw new Error('TAVUS_API_KEY is not configured on the server.');
    }
    const systemPrompt = buildMeetingSystemPrompt({
      agentName: params.name,
      roleTitle: params.roleTitle,
      instructions: params.instructions,
      disclosureEnabled: params.disclosureEnabled,
    });

    const attemptCreate = async (includeConferencing: boolean) => {
      const username = includeConferencing ? makeConferencingUsername(params.name) : undefined;
      const body: Record<string, any> = {
        pipeline_mode: 'full',
        pal_name: `${params.name}${params.roleTitle ? ` — ${params.roleTitle}` : ''}`.slice(0, 80),
        system_prompt: systemPrompt,
        greeting: params.greeting.slice(0, 500),
        default_face_id: params.faceId,
        callback_url: `${PUBLIC_BACKEND_URL}/api/v1/hire-agent/webhooks/tavus`,
      };
      if (username) {
        body.layers = {
          conferencing: {
            username,
          },
        };
      }

      const res = await fetch('https://tavusapi.com/v2/pals', {
        method: 'POST',
        headers: {
          'x-api-key': this.tavusKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      return { ok: res.ok, status: res.status, text, username };
    };

    let result = await attemptCreate(true);
    if (!result.ok && /username|taken|already exists/i.test(result.text)) {
      result = await attemptCreate(true);
    }
    if (!result.ok) {
      // Fall back to creating PAL without conferencing only if we don't strictly need it yet
      const fallback = await attemptCreate(false);
      if (!fallback.ok) {
        throw new Error(
          `Tavus PAL creation failed (${result.status}): ${result.text.slice(0, 300)}`,
        );
      }
      const fbJson = JSON.parse(fallback.text) as { pal_id?: string; persona_id?: string };
      return { palId: String(fbJson.pal_id || fbJson.persona_id || '') };
    }

    const json = JSON.parse(result.text) as {
      pal_id?: string;
      persona_id?: string;
      conferencing_email?: string;
    };
    const palId = String(json.pal_id || json.persona_id || '');
    const conferencingEmail =
      json.conferencing_email ||
      (result.username ? `${result.username}@tavusinvite.com` : undefined);
    return {
      palId,
      conferencingUsername: result.username,
      conferencingEmail,
    };
  }

  public async createAgentProfile(params: {
    userUid: string;
    email?: string;
    name: string;
    roleTitle?: string;
    faceId: string;
    faceName: string;
    faceThumbnailUrl?: string;
    systemPrompt: string;
    greeting?: string;
    disclosureEnabled?: boolean;
  }): Promise<HireAgentProfileRecord> {
    await hireAgentStore.ensureFresh(8000);
    this.getOrCreateWallet({ userUid: params.userUid, email: params.email });

    const disclosureEnabled = params.disclosureEnabled !== false;
    const greeting =
      (params.greeting || '').trim() ||
      `Hi everyone! I'm ${params.name.trim()}, joining as your AI assistant from Nexora AI. Great to meet you all!`;

    const pal = await this.provisionTavusPal({
      name: params.name.trim(),
      roleTitle: params.roleTitle?.trim(),
      faceId: params.faceId,
      instructions: params.systemPrompt.trim(),
      greeting,
      disclosureEnabled,
    });

    const now = new Date().toISOString();
    const record: HireAgentProfileRecord = {
      id: hireAgentStore.newId('hag'),
      userUid: params.userUid,
      name: params.name.trim(),
      roleTitle: (params.roleTitle || 'AI Meeting Agent').trim(),
      faceId: params.faceId,
      faceName: params.faceName,
      faceThumbnailUrl: params.faceThumbnailUrl,
      palId: pal.palId,
      conferencingUsername: pal.conferencingUsername,
      conferencingEmail: pal.conferencingEmail,
      systemPrompt: params.systemPrompt.trim(),
      greeting,
      disclosureEnabled,
      createdAt: now,
      updatedAt: now,
    };
    hireAgentStore.getState().agents.unshift(record);
    hireAgentStore.save();
    return record;
  }

  public async deleteAgentProfile(userUid: string, agentId: string): Promise<boolean> {
    await hireAgentStore.ensureFresh(8000);
    const state = hireAgentStore.getState();
    const idx = state.agents.findIndex((a) => a.id === agentId && a.userUid === userUid);
    if (idx === -1) return false;
    state.agents.splice(idx, 1);
    hireAgentStore.save();
    return true;
  }

  public async createMeeting(params: {
    userUid: string;
    userEmail: string;
    agentId?: string;
    agentName: string;
    faceId: string;
    faceName: string;
    faceThumbnailUrl?: string;
    title: string;
    meetingUrl?: string;
    dispatchMode: 'NOW' | 'SCHEDULED';
    scheduledFor?: string;
    maxDurationMinutes: number;
    instructions: string;
    greeting?: string;
    disclosureEnabled?: boolean;
  }): Promise<HireMeetingRecord> {
    await hireAgentStore.ensureFresh(8000);
    const wallet = this.getOrCreateWallet({ userUid: params.userUid, email: params.userEmail });

    const maxDurationMinutes = Math.max(5, Math.min(240, Math.round(params.maxDurationMinutes)));
    const reservedCentsUsd = computeMeetingCostCents(maxDurationMinutes);

    if (wallet.balanceCentsUsd < reservedCentsUsd) {
      throw new Error(
        `Insufficient credits. A ${maxDurationMinutes}-minute meeting reserves $${(reservedCentsUsd / 100).toFixed(2)} ($${HIRE_AGENT_HOURLY_RATE_USD}/hr), and your balance is $${(wallet.balanceCentsUsd / 100).toFixed(2)}. Unused minutes are automatically refunded when the call ends early.`,
      );
    }

    const cleanUrl = (params.meetingUrl || '').trim();
    if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
      throw new Error('Meeting link must be a valid https:// URL (Google Meet, Zoom, or Microsoft Teams).');
    }

    if (params.dispatchMode === 'SCHEDULED') {
      if (!params.scheduledFor || Number.isNaN(Date.parse(params.scheduledFor))) {
        throw new Error('Please choose a valid future date and time for a scheduled meeting.');
      }
    }

    const platform = detectMeetingPlatform(cleanUrl);
    const disclosureEnabled = params.disclosureEnabled !== false;
    const greeting =
      (params.greeting || '').trim() ||
      `Hello everyone! I'm ${params.agentName.trim()}, joining as an AI agent on behalf of ${params.userEmail.split('@')[0]}. Happy to jump right in!`;

    const existingAgent = params.agentId
      ? hireAgentStore
          .getState()
          .agents.find((a) => a.id === params.agentId && a.userUid === params.userUid)
      : undefined;

    const now = new Date().toISOString();
    const meeting: HireMeetingRecord = {
      id: hireAgentStore.newId('hmt'),
      userUid: params.userUid,
      userEmail: params.userEmail,
      agentId: existingAgent?.id,
      agentName: params.agentName.trim(),
      faceId: params.faceId,
      faceName: params.faceName,
      faceThumbnailUrl: params.faceThumbnailUrl,
      palId: existingAgent?.palId,
      conferencingEmail: existingAgent?.conferencingEmail,
      title: params.title.trim() || `${params.agentName.trim()} Meeting`,
      meetingUrl: cleanUrl,
      platform,
      dispatchMode: params.dispatchMode,
      scheduledFor: params.dispatchMode === 'SCHEDULED' ? params.scheduledFor : undefined,
      maxDurationMinutes,
      reservedCentsUsd,
      billedCentsUsd: 0,
      refundedCentsUsd: 0,
      instructions: params.instructions.trim(),
      greeting,
      disclosureEnabled,
      status: params.dispatchMode === 'NOW' ? 'DISPATCHING' : 'SCHEDULED',
      createdAt: now,
      updatedAt: now,
    };

    // Reserve credits upfront
    wallet.balanceCentsUsd -= reservedCentsUsd;
    wallet.totalSpentCentsUsd += reservedCentsUsd;
    wallet.updatedAt = now;
    this.addTransaction({
      userUid: params.userUid,
      type: 'MEETING_RESERVE',
      amountCentsUsd: -reservedCentsUsd,
      meetingId: meeting.id,
      description: `Reserved ${maxDurationMinutes} min for "${meeting.title}" (${platform.replace('_', ' ')})`,
      status: 'COMPLETED',
    });

    hireAgentStore.getState().meetings.unshift(meeting);
    hireAgentStore.save();

    if (params.dispatchMode === 'NOW') {
      return this.dispatchMeeting(meeting.id);
    }

    return meeting;
  }

  public async dispatchMeeting(meetingId: string): Promise<HireMeetingRecord> {
    await hireAgentStore.ensureFresh(8000);
    const meeting = hireAgentStore.getState().meetings.find((m) => m.id === meetingId);
    if (!meeting) throw new Error('Meeting not found.');
    if (meeting.status === 'LIVE' || meeting.status === 'COMPLETED' || meeting.status === 'CANCELLED') {
      return meeting;
    }

    meeting.status = 'DISPATCHING';
    meeting.updatedAt = new Date().toISOString();
    hireAgentStore.save();

    try {
      if (!this.tavusKey) {
        throw new Error('TAVUS_API_KEY is not configured on the server.');
      }

      // Ensure PAL exists (and has conferencing layer if joining external meeting_url)
      let palId = meeting.palId;
      if (!palId || (meeting.meetingUrl && !meeting.conferencingEmail)) {
        const provisioned = await this.provisionTavusPal({
          name: meeting.agentName,
          faceId: meeting.faceId,
          instructions: meeting.instructions,
          greeting: meeting.greeting,
          disclosureEnabled: meeting.disclosureEnabled,
        });
        palId = provisioned.palId;
        meeting.palId = palId;
        meeting.conferencingEmail = provisioned.conferencingEmail;
      }

      if (meeting.meetingUrl && !meeting.conferencingEmail) {
        throw new Error(
          'Tavus Conferencing Layer is not enabled on this Tavus API key/plan yet. Enable Conferencing in your Tavus dashboard or leave the meeting URL blank to use a direct Tavus video room.',
        );
      }

      const convPayload: Record<string, any> = {
        pal_id: palId,
        face_id: meeting.faceId,
        conversation_name: meeting.title.slice(0, 100),
        conversational_context: buildMeetingSystemPrompt({
          agentName: meeting.agentName,
          instructions: meeting.instructions,
          disclosureEnabled: meeting.disclosureEnabled,
        }).slice(0, 4000),
        custom_greeting: meeting.greeting.slice(0, 500),
        callback_url: `${PUBLIC_BACKEND_URL}/api/v1/hire-agent/webhooks/tavus`,
        properties: {
          max_call_duration: meeting.maxDurationMinutes * 60,
          participant_left_timeout: 60,
          participant_absent_timeout: 300,
        },
      };

      if (meeting.meetingUrl) {
        convPayload.meeting_url = meeting.meetingUrl;
      }

      const convRes = await fetch('https://tavusapi.com/v2/conversations', {
        method: 'POST',
        headers: {
          'x-api-key': this.tavusKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(convPayload),
        signal: AbortSignal.timeout(20000),
      });

      if (!convRes.ok) {
        const errText = await convRes.text().catch(() => '');
        throw new Error(`Tavus dispatch failed (${convRes.status}): ${errText.slice(0, 320)}`);
      }

      const convJson = (await convRes.json()) as {
        conversation_id?: string;
        conversation_url?: string;
        status?: string;
      };

      const now = new Date().toISOString();
      meeting.tavusConversationId = convJson.conversation_id;
      meeting.tavusConversationUrl = convJson.conversation_url;
      meeting.status = 'LIVE';
      meeting.startedAt = now;
      meeting.errorMessage = undefined;
      meeting.updatedAt = now;
      hireAgentStore.save();
      return meeting;
    } catch (err: any) {
      const now = new Date().toISOString();
      meeting.status = 'FAILED';
      meeting.errorMessage = err?.message || 'Failed to dispatch AI agent to meeting.';
      meeting.updatedAt = now;
      this.refundUnusedCredits(meeting, meeting.reservedCentsUsd, `Auto-refund: "${meeting.title}" failed to start`);
      hireAgentStore.save();
      return meeting;
    }
  }

  private refundUnusedCredits(
    meeting: HireMeetingRecord,
    refundCents: number,
    reason: string,
  ): void {
    const remainingRefundable = Math.max(
      0,
      meeting.reservedCentsUsd - meeting.billedCentsUsd - meeting.refundedCentsUsd,
    );
    const toRefund = Math.min(Math.max(0, Math.round(refundCents)), remainingRefundable);
    if (toRefund <= 0) return;

    const wallet = this.getOrCreateWallet({
      userUid: meeting.userUid,
      email: meeting.userEmail,
    });
    wallet.balanceCentsUsd += toRefund;
    wallet.totalSpentCentsUsd = Math.max(0, wallet.totalSpentCentsUsd - toRefund);
    wallet.updatedAt = new Date().toISOString();
    meeting.refundedCentsUsd += toRefund;

    this.addTransaction({
      userUid: meeting.userUid,
      type: 'MEETING_REFUND',
      amountCentsUsd: toRefund,
      meetingId: meeting.id,
      description: reason,
      status: 'COMPLETED',
    });
  }

  private settleCompletedMeetingBilling(meeting: HireMeetingRecord, durationSeconds?: number): void {
    if (meeting.billedCentsUsd > 0 || meeting.refundedCentsUsd >= meeting.reservedCentsUsd) {
      return; // already settled
    }
    const elapsedSec =
      typeof durationSeconds === 'number' && durationSeconds >= 0
        ? durationSeconds
        : meeting.startedAt
          ? Math.max(
              0,
              Math.round(
                ((meeting.endedAt ? Date.parse(meeting.endedAt) : Date.now()) -
                  Date.parse(meeting.startedAt)) /
                  1000,
              ),
            )
          : 60;

    meeting.actualDurationSeconds = elapsedSec;
    const billedMinutes = Math.max(1, Math.ceil(elapsedSec / 60));
    const billedCents = Math.min(meeting.reservedCentsUsd, computeMeetingCostCents(billedMinutes));
    meeting.billedCentsUsd = billedCents;

    const unusedCents = Math.max(0, meeting.reservedCentsUsd - billedCents);
    if (unusedCents > 0) {
      this.refundUnusedCredits(
        meeting,
        unusedCents,
        `Unused credit refund for "${meeting.title}" (${billedMinutes} of ${meeting.maxDurationMinutes} min used)`,
      );
    }
  }

  public async endOrCancelMeeting(userUid: string, meetingId: string): Promise<HireMeetingRecord> {
    await hireAgentStore.ensureFresh(8000);
    const meeting = hireAgentStore
      .getState()
      .meetings.find((m) => m.id === meetingId && m.userUid === userUid);
    if (!meeting) throw new Error('Meeting not found.');

    const now = new Date().toISOString();
    if (meeting.status === 'SCHEDULED') {
      meeting.status = 'CANCELLED';
      meeting.endedAt = now;
      meeting.updatedAt = now;
      this.refundUnusedCredits(
        meeting,
        meeting.reservedCentsUsd,
        `Full refund: Cancelled scheduled meeting "${meeting.title}"`,
      );
      hireAgentStore.save();
      return meeting;
    }

    if (meeting.status === 'LIVE' && meeting.tavusConversationId && this.tavusKey) {
      await fetch(
        `https://tavusapi.com/v2/conversations/${encodeURIComponent(meeting.tavusConversationId)}/end`,
        {
          method: 'POST',
          headers: { 'x-api-key': this.tavusKey },
          signal: AbortSignal.timeout(10000),
        },
      ).catch(() => undefined);
    }

    if (meeting.status === 'LIVE' || meeting.status === 'DISPATCHING') {
      meeting.status = 'COMPLETED';
      meeting.endedAt = now;
      meeting.updatedAt = now;
      this.settleCompletedMeetingBilling(meeting);
      hireAgentStore.save();
    }

    return this.syncMeetingStatus(meeting.id);
  }

  public async syncMeetingStatus(meetingId: string): Promise<HireMeetingRecord> {
    const meeting = hireAgentStore.getState().meetings.find((m) => m.id === meetingId);
    if (!meeting) throw new Error('Meeting not found.');
    if (!meeting.tavusConversationId || !this.tavusKey) return meeting;

    try {
      const res = await fetch(
        `https://tavusapi.com/v2/conversations/${encodeURIComponent(meeting.tavusConversationId)}?verbose=true`,
        {
          headers: { 'x-api-key': this.tavusKey },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!res.ok) return meeting;
      const data = (await res.json()) as Record<string, any>;

      let changed = false;
      const remoteStatus = String(data.status || '').toLowerCase();
      if (remoteStatus === 'ended' && meeting.status === 'LIVE') {
        meeting.status = 'COMPLETED';
        meeting.endedAt = data.updated_at || new Date().toISOString();
        this.settleCompletedMeetingBilling(meeting);
        changed = true;
      }

      // Extract transcript from verbose events array if present
      const events = Array.isArray(data.events) ? data.events : [];
      for (const ev of events) {
        if (
          ev?.event_type === 'application.transcription_ready' &&
          Array.isArray(ev?.properties?.transcript)
        ) {
          const lines: HireMeetingTranscriptLine[] = ev.properties.transcript
            .filter((t: any) => t?.role !== 'system' && t?.content)
            .map((t: any) => ({
              role: t.role === 'assistant' ? 'assistant' : 'user',
              content: String(t.content),
            }));
          if (lines.length > 0) {
            meeting.transcript = lines;
            changed = true;
          }
        }
        if (ev?.event_type === 'application.perception_analysis' && ev?.properties?.analysis) {
          meeting.summary = String(ev.properties.analysis);
          changed = true;
        }
      }

      if (changed) {
        meeting.updatedAt = new Date().toISOString();
        hireAgentStore.save();
      }
    } catch {
      // non-fatal poll failure
    }
    return meeting;
  }

  public async handleTavusWebhook(payload: Record<string, any>): Promise<void> {
    await hireAgentStore.ensureFresh(8000);
    const eventType = String(payload.event_type || '');
    const conversationId = String(payload.conversation_id || '');
    const faceId = String(payload.face_id || payload.replica_id || '');

    // 1. Face training status callback
    if (faceId && !conversationId) {
      const avatar = hireAgentStore.getState().avatars.find((a) => a.faceId === faceId);
      if (avatar) {
        if (payload.status) avatar.status = payload.status;
        if (payload.training_progress) avatar.trainingProgress = String(payload.training_progress);
        if (payload.thumbnail_image_url) avatar.thumbnailImageUrl = String(payload.thumbnail_image_url);
        if (payload.thumbnail_video_url) avatar.thumbnailVideoUrl = String(payload.thumbnail_video_url);
        if (payload.error_message) avatar.errorMessage = String(payload.error_message);
        avatar.updatedAt = new Date().toISOString();
        hireAgentStore.save();
      }
      return;
    }

    if (!conversationId) return;
    const meeting = hireAgentStore
      .getState()
      .meetings.find((m) => m.tavusConversationId === conversationId);
    if (!meeting) return;

    const props = (payload.properties || {}) as Record<string, any>;
    if (eventType === 'system.shutdown') {
      meeting.status = 'COMPLETED';
      meeting.endedAt = new Date().toISOString();
      this.settleCompletedMeetingBilling(meeting);
      meeting.updatedAt = meeting.endedAt;
      hireAgentStore.save();
    } else if (eventType === 'application.transcription_ready' && Array.isArray(props.transcript)) {
      meeting.transcript = props.transcript
        .filter((t: any) => t?.role !== 'system' && t?.content)
        .map((t: any) => ({
          role: t.role === 'assistant' ? 'assistant' : 'user',
          content: String(t.content),
        }));
      meeting.updatedAt = new Date().toISOString();
      hireAgentStore.save();
    } else if (eventType === 'application.perception_analysis' && props.analysis) {
      meeting.summary = String(props.analysis);
      meeting.updatedAt = new Date().toISOString();
      hireAgentStore.save();
    }
  }

  public async initializeCreditsCheckout(params: {
    userUid: string;
    email: string;
    packageId: string;
    callbackUrl?: string;
  }) {
    await hireAgentStore.ensureFresh(8000);
    this.getOrCreateWallet({ userUid: params.userUid, email: params.email });

    const pkg = HIRE_CREDIT_PACKAGES.find((p) => p.id === params.packageId);
    if (!pkg) {
      throw new Error(`Invalid Hire Agent credit package: ${params.packageId}`);
    }

    return paystackService.initializeCustomTopUp({
      userUid: params.userUid,
      email: params.email,
      packageId: pkg.id,
      creditCents: pkg.creditCents,
      referencePrefix: 'NEXORA-HIRE',
      callbackUrl: params.callbackUrl,
      metadataType: 'HIRE_AGENT_CREDITS',
    });
  }

  public async verifyCreditsCheckout(params: {
    userUid: string;
    email?: string;
    reference: string;
  }) {
    await hireAgentStore.ensureFresh(5000);
    const state = hireAgentStore.getState();

    // Idempotency guard: never credit the same Paystack reference twice
    const existing = state.transactions.find(
      (t) => t.reference === params.reference && t.type === 'TOPUP' && t.status === 'COMPLETED',
    );
    const wallet = this.getOrCreateWallet({ userUid: params.userUid, email: params.email });
    if (existing) {
      return {
        paid: true,
        alreadyCredited: true,
        creditedCents: existing.amountCentsUsd,
        balanceCentsUsd: wallet.balanceCentsUsd,
        remainingMinutes: computeMinutesFromCents(wallet.balanceCentsUsd),
      };
    }

    const result = await paystackService.verifyTransaction(params.reference);
    if (!result.paid || result.creditCents <= 0) {
      return {
        paid: false,
        alreadyCredited: false,
        creditedCents: 0,
        balanceCentsUsd: wallet.balanceCentsUsd,
        remainingMinutes: computeMinutesFromCents(wallet.balanceCentsUsd),
        status: result.status,
      };
    }

    const targetUid = result.customerId || params.userUid;
    const targetWallet = this.getOrCreateWallet({ userUid: targetUid, email: params.email });
    targetWallet.balanceCentsUsd += result.creditCents;
    targetWallet.totalPurchasedCentsUsd += result.creditCents;
    targetWallet.updatedAt = new Date().toISOString();

    this.addTransaction({
      userUid: targetUid,
      type: 'TOPUP',
      amountCentsUsd: result.creditCents,
      reference: params.reference,
      description: `Paystack Credit Top-Up (+$${(result.creditCents / 100).toFixed(2)})`,
      status: 'COMPLETED',
    });
    hireAgentStore.save();

    return {
      paid: true,
      alreadyCredited: false,
      creditedCents: result.creditCents,
      balanceCentsUsd: targetWallet.balanceCentsUsd,
      remainingMinutes: computeMinutesFromCents(targetWallet.balanceCentsUsd),
    };
  }

  public async readLocalMedia(fileName: string): Promise<{ buffer: Buffer; contentType: string } | null> {
    const safeName = path.basename(fileName);
    const fullPath = path.join(LOCAL_MEDIA_DIR, safeName);
    try {
      const buffer = await fs.readFile(fullPath);
      const lower = safeName.toLowerCase();
      const contentType = lower.endsWith('.png')
        ? 'image/png'
        : lower.endsWith('.webp')
          ? 'image/webp'
          : lower.endsWith('.mp4')
            ? 'video/mp4'
            : 'image/jpeg';
      return { buffer, contentType };
    } catch {
      return null;
    }
  }

  public startScheduler(): void {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      void this.tickScheduler();
    }, 15_000);
    this.schedulerTimer.unref?.();
    logger.info('Hire AI Agent meeting scheduler started (15s interval)');
  }

  public stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  public async tickScheduler(): Promise<void> {
    if (this.schedulerRunning) return;
    this.schedulerRunning = true;
    try {
      await hireAgentStore.ensureFresh(12_000);
      const nowMs = Date.now();
      const meetings = hireAgentStore.getState().meetings;

      // 1. Dispatch scheduled meetings due within 30 seconds
      for (const m of meetings) {
        if (m.status === 'SCHEDULED' && m.scheduledFor) {
          const dueMs = Date.parse(m.scheduledFor);
          if (!Number.isNaN(dueMs) && dueMs <= nowMs + 30_000) {
            logger.info({ meetingId: m.id, title: m.title }, 'Auto-dispatching scheduled AI agent meeting');
            await this.dispatchMeeting(m.id);
          }
        }
      }

      // 2. Poll active LIVE meetings older than 60s to detect completion & settle refunds
      for (const m of meetings) {
        if (m.status === 'LIVE' && m.startedAt && nowMs - Date.parse(m.startedAt) > 60_000) {
          await this.syncMeetingStatus(m.id);
        }
      }
    } catch (err) {
      logger.warn({ err }, 'Hire AI Agent scheduler tick failed');
    } finally {
      this.schedulerRunning = false;
    }
  }
}

export const hireAgentService = new HireAgentService();
