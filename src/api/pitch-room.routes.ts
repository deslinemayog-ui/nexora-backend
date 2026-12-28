import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import crypto from 'crypto';
import { platformStore, type VacancyRecord } from '../modules/platform/platform.store';
import { pitchRoomService, IC_PARTNERS } from '../tools/pitch-room.service';
import { evaluateInvestorConflictsAndPolymorph } from '../tools/investor-conflict-shield.service';
import { investorDiscoveryService } from '../tools/investor-discovery.service';
import { paystackService } from '../tools/paystack.service';
import { jobSearchApiService, type JobApiListing } from '../tools/job-search-api.service';
import { getLivePricingConfig } from '../tools/pricing.service';
import { buildSignedDocumentDownloadUrl } from '../utils/signed-url';

interface PortalVacancyView {
  id: string;
  organisationId: string;
  organisationName: string;
  title: string;
  category: string;
  vacancyType: string;
  workArrangement: string;
  location: string;
  salaryRange?: string;
  description: string;
  requirements?: string;
  requiredSkills: string[];
  visaType?: string;
  targetCountry?: string;
  processingTime?: string;
  sectorTag: string;
  visaSponsored: boolean;
  isNexoraCompanyPosted: boolean;
  externalApplyUrl?: string;
  externalSource?: string;
  postedDate?: string;
  requiresAssessment?: boolean;
}

const LIVE_VACANCIES_CACHE = new Map<
  string,
  { expiresAt: number; items: PortalVacancyView[]; sourcesUsed: string[] }
>();
const LIVE_VACANCIES_TTL_MS = 10 * 60 * 1000;

export function clearLiveVacanciesCache(): void {
  LIVE_VACANCIES_CACHE.clear();
}

function mapLiveListingToPortalVacancy(job: JobApiListing): PortalVacancyView {
  const pseudoVac = {
    title: job.title,
    description: job.description,
    requiredSkills: job.tags || [],
  } as VacancyRecord;
  const sectorTag = inferSectorTag(pseudoVac);
  const hay = `${job.title} ${job.description} ${job.location}`.toLowerCase();
  const visaSponsored = /\b(visa\s*sponsor|sponsorship|relocation|skilled\s*worker|health\s*&\s*care\s*visa|subclass\s*482|work\s*permit)\b/.test(
    hay,
  );
  const isRemote = /\bremote\b/i.test(`${job.location} ${job.title}`);
  const isHybrid = /\bhybrid\b/i.test(`${job.location} ${job.title}`);

  return {
    id: `live-${job.source}-${crypto.createHash('sha1').update(`${job.company}|${job.title}|${job.applyUrl}`).digest('hex').slice(0, 12)}`,
    organisationId: `ext-${job.source}`,
    organisationName: job.company || 'Verified Employer',
    title: job.title,
    category: visaSponsored ? 'RELOCATION' : 'EMPLOYMENT',
    vacancyType: isRemote ? 'REMOTE' : 'FULL_TIME',
    workArrangement: isRemote ? 'REMOTE' : isHybrid ? 'HYBRID' : 'ON_SITE',
    location: job.location || 'Global / Remote',
    salaryRange: job.salary || undefined,
    description:
      (job.description || '').slice(0, 600) ||
      `${job.title} at ${job.company}. Review full details or submit with Nexora AI.`,
    requiredSkills: (job.tags || []).slice(0, 6),
    visaSponsored,
    sectorTag,
    isNexoraCompanyPosted: false,
    externalApplyUrl: job.applyUrl || job.url,
    externalSource: job.source,
    postedDate: job.postedDate,
  };
}

export async function fetchCachedLiveExternalVacancies(opts: {
  roleQuery?: string;
  country?: string;
  forceRefresh?: boolean;
  bypassTestGuard?: boolean;
}): Promise<{ items: PortalVacancyView[]; sourcesUsed: string[] }> {
  // Skip live external network scraping inside unit tests to keep tests fast and deterministic
  if ((process.env.NODE_ENV === 'test' || process.env.VITEST) && !opts.bypassTestGuard) {
    return { items: [], sourcesUsed: [] };
  }

  const roleClean = (opts.roleQuery || '').trim();
  const countryClean = (opts.country || '').trim();
  const cacheKey = `${(roleClean || '__default__').toLowerCase()}::${countryClean.toLowerCase()}`;

  if (!opts.forceRefresh) {
    const cached = LIVE_VACANCIES_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { items: cached.items, sourcesUsed: cached.sourcesUsed };
    }
  }

  try {
    const batches: Array<{ jobs: JobApiListing[]; sourcesUsed: string[] }> = [];

    if (roleClean) {
      const batch = await jobSearchApiService.searchJobs({
        role: roleClean,
        targetCountry: countryClean || undefined,
        limit: 24,
        requireVerifiedEmail: false,
        skipEnrichment: true,
      });
      if (batch) batches.push(batch);
    } else {
      const settled = await Promise.allSettled([
        jobSearchApiService.searchJobs({
          role: 'software engineer',
          searchTitles: ['project manager'],
          targetCountry: countryClean || undefined,
          limit: 14,
          requireVerifiedEmail: false,
          skipEnrichment: true,
        }),
        jobSearchApiService.searchJobs({
          role: 'nurse',
          searchTitles: ['accountant', 'mechanic', 'sales'],
          targetCountry: countryClean || undefined,
          limit: 14,
          requireVerifiedEmail: false,
          skipEnrichment: true,
        }),
      ]);
      for (const res of settled) {
        if (res.status === 'fulfilled' && res.value) {
          batches.push(res.value);
        }
      }
    }

    // Interleave jobs across multi-sector batches so all sectors appear near the top
    const interleavedJobs: JobApiListing[] = [];
    const maxLen = Math.max(0, ...batches.map((b) => (b.jobs || []).length));
    for (let i = 0; i < maxLen; i++) {
      for (const batch of batches) {
        const job = batch.jobs?.[i];
        if (job) interleavedJobs.push(job);
      }
    }

    const seen = new Set<string>();
    const results: PortalVacancyView[] = [];
    for (const job of interleavedJobs) {
      const applyUrl = (job.applyUrl || job.url || '').trim();
      if (!applyUrl || !/^https?:\/\//i.test(applyUrl)) continue;
      const dedupeKey = `${(job.company || '').toLowerCase().trim()}::${(job.title || '').toLowerCase().trim()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      results.push(mapLiveListingToPortalVacancy(job));
      if (!roleClean && results.length >= 28) break;
    }

    const sourcesUsed = Array.from(
      new Set(batches.flatMap((b) => (Array.isArray(b.sourcesUsed) ? b.sourcesUsed : []))),
    );

    if (results.length > 0) {
      LIVE_VACANCIES_CACHE.set(cacheKey, {
        expiresAt: Date.now() + LIVE_VACANCIES_TTL_MS,
        items: results,
        sourcesUsed,
      });
    }
    return { items: results, sourcesUsed };
  } catch {
    return { items: [], sourcesUsed: [] };
  }
}

function inferSectorTag(v: VacancyRecord): string {
  const hay = `${v.title} ${v.description} ${(v.requiredSkills || []).join(' ')}`.toLowerCase();
  if (/\b(caregiver|care\s*worker|hca|aged\s*care|home\s*care|dementia|support\s*worker)\b/.test(hay)) {
    return 'Caregiving & Support';
  }
  if (/\b(nurse|nursing|midwife|clinical|hospital|medical|doctor|pharmacist|physio)\b/.test(hay)) {
    return 'Nursing & Healthcare';
  }
  if (/\b(teacher|teaching|educator|lecturer|school|igcse|qts|pgce|sen)\b/.test(hay)) {
    return 'Teaching & Education';
  }
  if (/\b(mechanic|electrician|plumber|welder|chef|driver|construction|hospitality|diesel)\b/.test(hay)) {
    return 'Skilled Trades & Hospitality';
  }
  if (/\b(accountant|finance|financial|audit|hr|legal|marketing|sales)\b/.test(hay)) {
    return 'Business & Finance';
  }
  return 'Tech & Engineering';
}

export function registerPitchRoomRoutes(app: FastifyInstance): void {
  // Ensure Firestore hydration before pitch-room & public portal reads
  app.addHook('preHandler', async (request) => {
    const url = request.url || '';
    if (
      url.startsWith('/api/v1/pitch-rooms') ||
      url.startsWith('/api/v1/public/projects') ||
      url.startsWith('/api/v1/public/vacancies-portal')
    ) {
      await platformStore.ensureFresh(10_000);
    }
  });

  // ==================== 0. DYNAMIC LIVE PRICING (FIRESTORE / BACKEND) ====================
  app.get('/api/v1/pricing', async () => {
    const pricing = await getLivePricingConfig();
    return { ok: true, data: pricing };
  });

  // ==================== 1. PUBLIC PROJECTS PORTAL ====================
  app.get('/api/v1/public/projects', async (request) => {
    const q = z
      .object({
        category: z.string().optional(),
        search: z.string().optional(),
      })
      .parse(request.query ?? {});
    const projects = pitchRoomService.listPublicProjects(q);
    return {
      ok: true,
      data: projects,
      meta: {
        totalProjects: projects.length,
        paystackConfigured: paystackService.isConfigured(),
      },
    };
  });

  const verifyRoomOwnership = (roomId: string, callerUid?: string): { ok: true } | { ok: false; status: number; error: string } => {
    if (!callerUid) return { ok: true };
    const room = platformStore.getState().pitchRooms.find((r) => r.id === roomId || r.slug === roomId);
    if (!room) return { ok: false, status: 404, error: 'Pitch Room not found' };
    if (room.userUid && room.userUid !== callerUid) {
      return { ok: false, status: 403, error: 'You can only manage projects belonging to your own account.' };
    }
    return { ok: true };
  };

  // ==================== 2. FOUNDER PITCH ROOM MANAGEMENT ====================
  app.get('/api/v1/pitch-rooms/mine', async (request) => {
    const q = z.object({ userUid: z.string().min(1) }).parse(request.query ?? {});
    const uid = q.userUid.trim();
    if (!uid || uid === 'guest-user' || uid === 'guest-founder') {
      return { ok: true, data: [], partners: IC_PARTNERS };
    }
    const mine = pitchRoomService.listFounderPitchRooms(uid);
    return { ok: true, data: mine, partners: IC_PARTNERS };
  });

  app.post('/api/v1/pitch-rooms', async (request) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        companyName: z.string().min(2),
        tagline: z.string().optional(),
        industry: z.string().optional(),
        fundingStage: z.string().optional(),
        targetRaise: z.string().optional(),
        founderName: z.string().optional(),
        founderEmail: z.string().optional(),
        location: z.string().optional(),
        websiteUrl: z.string().optional(),
        isPublic: z.boolean().optional(),
        summary: z.string().optional(),
        slides: z.array(z.any()).optional(),
      })
      .parse(request.body ?? {});

    const fallbackSlides =
      body.slides && body.slides.length > 0
        ? body.slides
        : [
            {
              kicker: '01 · VISION',
              title: `${body.companyName} — ${body.tagline || body.industry || 'High-Growth Venture'}`,
              subtitle: body.summary || `Raising ${body.targetRaise || '$250,000'} (${body.fundingStage || 'Seed'})`,
              bullets: [
                `Sector: ${body.industry || 'Technology & Innovation'}`,
                `Headquarters / Market: ${body.location || 'Global'}`,
                `Founder: ${body.founderName || 'Founder'}`,
              ],
            },
          ];

    const room = pitchRoomService.upsertPitchRoomFromInvestorPackage({
      userUid: body.userUid,
      context: {
        companyName: body.companyName,
        founderName: body.founderName || 'Founder',
        founderEmail: body.founderEmail,
        industry: body.industry || 'Technology',
        fundingStage: body.fundingStage || 'Seed',
        targetRaise: body.targetRaise || '$250,000',
        targetRegion: body.location || 'Global',
        websiteUrl: body.websiteUrl,
        notes: body.summary,
      },
      isPublic: body.isPublic ?? true,
      slides: fallbackSlides,
      privateKnowledgeBase:
        body.summary ||
        `${body.companyName} (${body.industry || 'Technology'}) raising ${body.targetRaise || '$250,000'}.`,
    });

    return { ok: true, data: room };
  });

  app.patch('/api/v1/pitch-rooms/:id/visibility', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        isPublic: z.boolean().optional(),
        acceptsDonations: z.boolean().optional(),
      })
      .parse(request.body ?? {});
    pitchRoomService.ensureShowcaseSeeded();
    const room = platformStore.getState().pitchRooms.find((r) => r.id === params.id);
    if (!room) return reply.status(404).send({ ok: false, error: 'Pitch room not found' });
    if (typeof body.isPublic === 'boolean') room.isPublic = body.isPublic;
    if (typeof body.acceptsDonations === 'boolean') room.acceptsDonations = body.acceptsDonations;
    room.updatedAt = new Date().toISOString();
    platformStore.save();
    return { ok: true, data: room };
  });

  // ==================== 3. LIVING INTERACTIVE AI PITCH ROOM VIEW & TELEMETRY ====================
  app.get('/api/v1/pitch-rooms/:tokenOrSlug', async (request, reply) => {
    const params = z.object({ tokenOrSlug: z.string().min(1) }).parse(request.params);
    const q = z
      .object({ viewerEmail: z.string().optional(), userUid: z.string().optional() })
      .parse(request.query ?? {});
    const resolved = pitchRoomService.resolvePitchRoom(params.tokenOrSlug, q.viewerEmail);
    if (!resolved) {
      return reply.status(404).send({ ok: false, error: 'Interactive Pitch Room not found' });
    }
    if (resolved.revoked) {
      return reply.status(403).send({
        ok: false,
        revoked: true,
        error: `Access to ${resolved.room.companyName}'s private Pitch Room has been revoked by the founder.`,
      });
    }
    const { room, recipientToken, ndaUnlocked, effectiveSlides, recentDonations } = resolved;
    const isFounderOwner = Boolean(q.userUid && q.userUid === room.userUid);
    return {
      ok: true,
      data: {
        id: room.id,
        slug: room.slug,
        userUid: room.userUid,
        companyName: room.companyName,
        tagline: room.tagline,
        industry: room.industry,
        category: room.category,
        fundingStage: room.fundingStage,
        targetRaise: room.targetRaise,
        targetRaiseUsd: room.targetRaiseUsd,
        raisedUsd: room.raisedUsd,
        pledgedUsd: room.pledgedUsd || 0,
        backerCount: room.backerCount,
        founderName: room.founderName,
        founderEmail: room.founderEmail,
        location: room.location,
        websiteUrl: room.websiteUrl,
        tavusVideoEnabled: Boolean(room.tavusVideoEnabled),
        tavusReplicaId: room.tavusReplicaId,
        tavusReplicaName: room.tavusReplicaName,
        tavusVoiceId: room.tavusVoiceId,
        tavusVoiceName: room.tavusVoiceName,
        tavusMaxMinutesPerCall: room.tavusMaxMinutesPerCall || 5,
        isPublic: room.isPublic,
        acceptsDonations: room.acceptsDonations,
        pitchDeckPdfUrl: room.pitchDeckPdfUrl,
        pitchDeckFileName: room.pitchDeckFileName,
        ndaUnlocked: ndaUnlocked || isFounderOwner,
        businessPlanPdfUrl: ndaUnlocked || isFounderOwner ? room.businessPlanPdfUrl : undefined,
        businessPlanFileName: room.businessPlanFileName,
        financialAssumptions: ndaUnlocked || isFounderOwner ? room.financialAssumptions : undefined,
        slides: effectiveSlides,
        icEvaluation: room.icEvaluation,
        watermarkText: recipientToken?.watermarkText,
        recipientVcName: recipientToken?.vcName,
        recipientConflictStatus: recipientToken?.conflictStatus,
        hasPolymorphicSlide: Boolean(recipientToken?.customThesisSlide),
        recentBackers: recentDonations,
        totalViews: room.telemetry.length,
        isFounderOwner,
        founderAnalytics: isFounderOwner
          ? {
              telemetry: room.telemetry,
              qaLogs: room.qaLogs,
              ndaUnlocks: room.ndaUnlocks,
              recipientTokens: room.recipientTokens,
            }
          : undefined,
      },
      meta: { paystackConfigured: paystackService.isConfigured() },
    };
  });

  app.post('/api/v1/pitch-rooms/:tokenOrSlug/telemetry', async (request) => {
    const params = z.object({ tokenOrSlug: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        slideIndex: z.number().int().min(0).max(25),
        secondsSpent: z.number().min(1).max(3600),
        viewerLabel: z.string().optional(),
      })
      .parse(request.body ?? {});
    const ok = pitchRoomService.recordTelemetry({
      tokenOrSlug: params.tokenOrSlug,
      slideIndex: body.slideIndex,
      secondsSpent: body.secondsSpent,
      viewerLabel: body.viewerLabel,
    });
    return { ok };
  });

  app.post('/api/v1/pitch-rooms/:tokenOrSlug/ask', async (request, reply) => {
    const params = z.object({ tokenOrSlug: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        question: z.string().min(2).max(1000),
        viewerLabel: z.string().optional(),
        currentSlideIndex: z.number().int().min(0).max(25).optional(),
      })
      .parse(request.body ?? {});
    const answer = await pitchRoomService.askFounderTwinAI({
      tokenOrSlug: params.tokenOrSlug,
      question: body.question,
      viewerLabel: body.viewerLabel,
      currentSlideIndex: body.currentSlideIndex,
    });
    if (!answer) {
      return reply.status(404).send({ ok: false, error: 'Pitch Room not found or access revoked' });
    }
    return { ok: true, data: answer };
  });

  app.post('/api/v1/pitch-rooms/:tokenOrSlug/nda', async (request, reply) => {
    const params = z.object({ tokenOrSlug: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        signerName: z.string().min(2),
        signerFirm: z.string().min(2),
        signerEmail: z.string().email(),
      })
      .parse(request.body ?? {});
    const unlocked = pitchRoomService.signNdaAndUnlock({
      tokenOrSlug: params.tokenOrSlug,
      ...body,
    });
    if (!unlocked) {
      return reply.status(404).send({ ok: false, error: 'Pitch Room not found or access revoked' });
    }
    return { ok: true, data: unlocked };
  });

  app.post('/api/v1/pitch-rooms/:id/revoke-token', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ userUid: z.string().optional(), token: z.string().min(1) }).parse(request.body ?? {});
    const ownCheck = verifyRoomOwnership(params.id, body.userUid);
    if (!ownCheck.ok) return reply.status(ownCheck.status).send({ ok: false, error: ownCheck.error });
    const ok = pitchRoomService.revokeRecipientToken(params.id, body.token);
    if (!ok) return reply.status(404).send({ ok: false, error: 'Token not found' });
    return { ok: true };
  });

  // ==================== 4. PROJECT DONATIONS & BACKING ====================
  app.post('/api/v1/pitch-rooms/:id/donate', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        donorName: z.string().min(2),
        donorEmail: z.string().email(),
        amountUsd: z.number().min(1).max(1_000_000),
        message: z.string().max(400).optional(),
        supportType: z.enum(['DONATION', 'ANGEL_PLEDGE', 'GRANT']).default('DONATION'),
        useWallet: z.boolean().optional(),
        userUid: z.string().optional(),
        currentWalletCents: z.number().optional(),
        usePaystack: z.boolean().optional(),
        callbackUrl: z.string().optional(),
      })
      .parse(request.body ?? {});
    const res = await pitchRoomService.createProjectDonation({
      pitchRoomIdOrSlug: params.id,
      ...body,
    });
    if (!res) return reply.status(404).send({ ok: false, error: 'Project not found' });
    if (res.error) {
      return reply.status(res.status || 400).send({
        ok: false,
        error: res.error,
        balanceDollars: res.balanceDollars,
      });
    }
    return { ok: true, data: res };
  });

  app.get('/api/v1/pitch-rooms/donations/verify/:reference', async (request) => {
    const params = z.object({ reference: z.string().min(1) }).parse(request.params);
    const donation = await pitchRoomService.confirmPaystackDonation(params.reference);
    return { ok: Boolean(donation), data: donation };
  });

  // ==================== 5. ADVERSARIAL 3-PARTNER AI INVESTMENT COMMITTEE ====================
  app.post('/api/v1/pitch-rooms/:id/ic/grill', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().optional(),
        founderResponse: z.string().optional(),
        founderMessage: z.string().optional(),
        history: z
          .array(
            z.object({
              role: z.enum(['partner', 'founder']).optional(),
              speaker: z.string().optional(),
              partnerName: z.string().optional(),
              content: z.string().optional(),
              text: z.string().optional(),
            }),
          )
          .optional(),
        partnerIndex: z.number().int().min(0).max(20).optional(),
      })
      .parse(request.body ?? {});

    const ownCheck = verifyRoomOwnership(params.id, body.userUid);
    if (!ownCheck.ok) return reply.status(ownCheck.status).send({ ok: false, error: ownCheck.error });

    const normalizedHistory = (body.history || []).map((h) => ({
      role: (h.role || (h.speaker?.toLowerCase() === 'founder' ? 'founder' : 'partner')) as
        | 'partner'
        | 'founder',
      partnerName: h.partnerName || h.speaker,
      content: h.content || h.text || '',
    }));

    const turn = await pitchRoomService.runIcGrillTurn({
      pitchRoomId: params.id,
      founderResponse: body.founderResponse || body.founderMessage,
      history: normalizedHistory,
      partnerIndex: body.partnerIndex,
    });
    if (!turn) return reply.status(404).send({ ok: false, error: 'Pitch Room not found' });
    return { ok: true, data: turn, partners: IC_PARTNERS };
  });

  app.post('/api/v1/pitch-rooms/:id/ic/evaluate', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().optional(),
        grillTranscript: z
          .array(
            z.object({
              role: z.string().optional(),
              speaker: z.string().optional(),
              partnerName: z.string().optional(),
              content: z.string().optional(),
              text: z.string().optional(),
            }),
          )
          .optional(),
      })
      .parse(request.body ?? {});
    const ownCheck = verifyRoomOwnership(params.id, body.userUid);
    if (!ownCheck.ok) return reply.status(ownCheck.status).send({ ok: false, error: ownCheck.error });
    const normalized = (body.grillTranscript || []).map((t) => ({
      role: t.role || (t.speaker?.toLowerCase() === 'founder' ? 'founder' : 'partner'),
      partnerName: t.partnerName || t.speaker,
      content: t.content || t.text || '',
    }));
    const evalRes = await pitchRoomService.evaluatePitchRoomWithIc(params.id, normalized);
    if (!evalRes) return reply.status(404).send({ ok: false, error: 'Pitch Room not found' });
    return { ok: true, data: evalRes };
  });

  app.post('/api/v1/pitch-rooms/:id/ic/harden', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().optional(),
        founderDefenses: z.string().optional(),
        grillTranscript: z
          .array(z.object({ speaker: z.string().optional(), text: z.string().optional(), content: z.string().optional() }))
          .optional(),
      })
      .parse(request.body ?? {});
    const ownCheck = verifyRoomOwnership(params.id, body.userUid);
    if (!ownCheck.ok) return reply.status(ownCheck.status).send({ ok: false, error: ownCheck.error });
    const defensesStr =
      body.founderDefenses ||
      (body.grillTranscript || [])
        .map((t) => `${t.speaker || 'Note'}: ${t.content || t.text || ''}`)
        .join('\n') ||
      undefined;
    const res = await pitchRoomService.autoHardenPitchRoom(params.id, defensesStr);
    if (!res) return reply.status(404).send({ ok: false, error: 'Pitch Room not found' });
    return { ok: true, data: res };
  });

  // ==================== 6. COMPETITOR CONFLICT SHIELD & POLYMORPHIC PREVIEW ====================
  app.post('/api/v1/investor/conflict-check', async (request) => {
    const body = z
      .object({
        companyName: z.string().min(2),
        industry: z.string().default('AI & SaaS'),
        fundingStage: z.string().default('Seed'),
        targetRaise: z.string().default('$250,000'),
        targetRegion: z.string().optional(),
        traction: z.string().optional(),
        summary: z.string().optional(),
        limit: z.number().int().min(3).max(15).default(8),
      })
      .parse(request.body ?? {});

    const vcs = await investorDiscoveryService.discoverInvestors({
      industry: body.industry,
      fundingStage: body.fundingStage,
      targetCountry: body.targetRegion,
      companyName: body.companyName,
      targetRaise: body.targetRaise,
      startupSummary: body.summary,
      limit: body.limit,
    });

    const evalMap = await evaluateInvestorConflictsAndPolymorph({
      startup: {
        companyName: body.companyName,
        industry: body.industry,
        fundingStage: body.fundingStage,
        targetRaise: body.targetRaise,
        traction: body.traction,
        summary: body.summary,
      },
      targets: vcs.map((v) => ({
        name: v.name,
        category: v.category,
        portalUrl: v.portalUrl,
        contactEmail: v.contactEmail,
        focusSummary: v.focusSummary,
        checkSizeOrBenefit: v.checkSizeOrBenefit,
      })),
      enableLiveScrape: false,
    });

    const items = vcs.map((v) => {
      const ev = evalMap.get(v.name);
      return {
        name: v.name,
        category: v.category,
        portalUrl: v.portalUrl,
        contactEmail: v.contactEmail,
        checkSizeOrBenefit: v.checkSizeOrBenefit,
        conflictStatus: ev?.conflictStatus || 'CLEAR',
        conflictReason: ev?.conflictReason || 'Clear to pitch',
        conflictingPortfolioCompany: ev?.conflictingPortfolioCompany,
        thesisAlignmentScore: ev?.thesisAlignmentScore ?? 88,
        customThesisSlide: ev?.customThesisSlide,
      };
    });

    return {
      ok: true,
      data: items,
      summary: {
        totalScanned: items.length,
        clearCount: items.filter((i) => i.conflictStatus === 'CLEAR').length,
        mediumCount: items.filter((i) => i.conflictStatus === 'MEDIUM').length,
        highConflictBlocked: items.filter((i) => i.conflictStatus === 'HIGH').length,
      },
    };
  });

  // ==================== 6B. TAVUS LIVE VIDEO FOUNDER TWIN (OWNER-CONFIGURED) ====================
  app.patch('/api/v1/pitch-rooms/:id/avatar', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().optional(),
        tavusVideoEnabled: z.boolean().optional(),
        replicaId: z.string().optional(),
        replicaName: z.string().optional(),
        voiceId: z.string().optional(),
        voiceName: z.string().optional(),
        maxMinutesPerCall: z.number().int().min(1).max(30).optional(),
      })
      .parse(request.body ?? {});
    const ownCheck = verifyRoomOwnership(params.id, body.userUid);
    if (!ownCheck.ok) return reply.status(ownCheck.status).send({ ok: false, error: ownCheck.error });
    const updated = pitchRoomService.updateFounderTwinAvatar(params.id, {
      tavusVideoEnabled: body.tavusVideoEnabled,
      replicaId: body.replicaId,
      replicaName: body.replicaName,
      voiceId: body.voiceId,
      voiceName: body.voiceName,
      maxMinutesPerCall: body.maxMinutesPerCall,
    });
    if (!updated) return reply.status(404).send({ ok: false, error: 'Pitch Room not found' });
    return {
      ok: true,
      data: {
        id: updated.id,
        tavusVideoEnabled: Boolean(updated.tavusVideoEnabled),
        tavusReplicaId: updated.tavusReplicaId,
        tavusReplicaName: updated.tavusReplicaName,
        tavusVoiceId: updated.tavusVoiceId,
        tavusVoiceName: updated.tavusVoiceName,
        tavusMaxMinutesPerCall: updated.tavusMaxMinutesPerCall || 5,
      },
    };
  });

  app.post('/api/v1/pitch-rooms/:tokenOrSlug/tavus/start', async (request, reply) => {
    const params = z.object({ tokenOrSlug: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        viewerLabel: z.string().optional(),
      })
      .parse(request.body ?? {});
    // Always uses the project owner's configured Tavus replica — never investor-selected
    const result = await pitchRoomService.startTavusFounderTwinSession({
      tokenOrSlug: params.tokenOrSlug,
      viewerLabel: body.viewerLabel,
    });
    if (!result.ok) {
      return reply.status(result.status || 500).send({ ok: false, error: result.error });
    }
    return {
      ok: true,
      data: {
        conversationId: result.conversationId,
        conversationUrl: result.conversationUrl,
        replicaId: result.replicaId,
        replicaName: result.replicaName,
        maxDurationSeconds: result.maxDurationSeconds,
      },
    };
  });

  app.post('/api/v1/pitch-rooms/:tokenOrSlug/tavus/end', async (request) => {
    const body = z.object({ conversationId: z.string().min(1) }).parse(request.body ?? {});
    await pitchRoomService.endTavusFounderTwinSession(body.conversationId);
    return { ok: true };
  });

  // ==================== 7. PUBLIC VACANCIES PORTAL (ALL PROFESSIONS — REAL COMPANY & CV-MATCHED LIVE SCRAPE) ====================
  app.get('/api/v1/public/vacancies-portal', async (request) => {
    const q = z
      .object({
        sector: z.string().optional(),
        category: z.string().optional(),
        search: z.string().optional(),
        role: z.string().optional(),
        country: z.string().optional(),
        visaOnly: z.string().optional(),
        refresh: z.string().optional(),
      })
      .parse(request.query ?? {});

    const pricing = await getLivePricingConfig();

    const livePublished: PortalVacancyView[] = platformStore
      .getState()
      .vacancies.filter((v) => v.status === 'PUBLISHED')
      .map((v) => ({
        id: v.id,
        organisationId: v.organisationId,
        organisationName: v.organisationName,
        title: v.title,
        category: v.category,
        vacancyType: v.vacancyType,
        workArrangement: v.workArrangement,
        location: v.location,
        salaryRange: v.salaryRange,
        description: v.description,
        requirements: v.requirements,
        requiredSkills: v.requiredSkills || [],
        visaType: v.visaType,
        targetCountry: v.targetCountry,
        processingTime: v.processingTime,
        sectorTag: inferSectorTag(v),
        visaSponsored: Boolean(v.visaType || v.category === 'RELOCATION'),
        isNexoraCompanyPosted: true,
        requiresAssessment: v.requiresAssessment,
        postedDate: v.createdAt,
      }));

    const roleQuery = (q.role || q.search || '').trim();
    const forceRefresh = q.refresh === 'true' || q.refresh === '1';
    const liveExternal = await fetchCachedLiveExternalVacancies({
      roleQuery,
      country: q.country,
      forceRefresh,
    });

    const combined = [...livePublished, ...liveExternal.items];

    const sec = (q.sector || '').trim().toLowerCase();
    const cat = (q.category || '').trim().toLowerCase();
    const s = (q.search || '').trim().toLowerCase();
    const visaOnly = q.visaOnly === 'true' || q.visaOnly === '1';

    const filtered = combined.filter((v) => {
      if (sec && sec !== 'all' && !v.sectorTag.toLowerCase().includes(sec)) return false;
      if (cat && cat !== 'all' && v.category.toLowerCase() !== cat) return false;
      if (visaOnly && !v.visaSponsored) return false;
      // Only text-filter company-posted vacancies when a search is entered (liveExternal was already scraped for that exact query)
      if (s && v.isNexoraCompanyPosted) {
        const hay = `${v.title} ${v.organisationName} ${v.location} ${v.description} ${v.sectorTag} ${(v.requiredSkills || []).join(' ')}`.toLowerCase();
        if (!hay.includes(s)) return false;
      }
      return true;
    });

    const sectors = Array.from(new Set(combined.map((v) => v.sectorTag)));
    return {
      ok: true,
      data: filtered,
      meta: {
        totalCount: filtered.length,
        nexoraCompanyCount: livePublished.length,
        liveExternalCount: liveExternal.items.length,
        sourcesUsed: liveExternal.sourcesUsed,
        isDefaultLiveFeed: !roleQuery,
        scrapedRole: roleQuery || null,
        jobAgentPerSubmissionUsd: pricing.jobAgentPerSubmissionUsd,
        jobAgentPerSubmissionCents: pricing.jobAgentPerSubmissionCents,
        sectors,
      },
    };
  });

  // Direct application endpoint — ONLY accepts genuine Nexora company-posted vacancies (never fake receipts)
  app.post('/api/v1/public/vacancies-portal/:id/apply', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        candidateName: z.string().min(2),
        candidateEmail: z.string().email(),
        candidatePhone: z.string().optional(),
        coverNote: z.string().optional(),
        userUid: z.string().optional(),
        cvFileName: z.string().optional(),
        cvDownloadUrl: z.string().optional(),
        skills: z.array(z.string()).optional(),
        transcriptId: z.string().optional(),
        attachTranscript: z.boolean().optional(),
        nexoraInterviewVideoUrl: z.string().url().optional(),
        nexoraInterviewTranscript: z.string().max(24000).optional(),
        supportingDocuments: z.array(z.object({ id: z.string() })).max(20).optional(),
      })
      .parse(request.body ?? {});

    await platformStore.ensureFresh(8000);
    const vac = platformStore.getState().vacancies.find((v) => v.id === params.id && v.status === 'PUBLISHED');
    if (!vac) {
      return reply.status(404).send({
        ok: false,
        error: 'This vacancy is hosted on an external employer portal. Please apply directly via the official employer link.',
      });
    }

    const now = new Date().toISOString();
    const referenceCode = `VAC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const selectedTranscript = body.attachTranscript && body.userUid
      ? platformStore.getState().transcripts.find(
          (transcript) => transcript.id === body.transcriptId && transcript.userUid === body.userUid,
        )
      : undefined;
    const nexoraInterview = body.userUid
      ? platformStore.getState().interviewRecordings.find(
          (recording) => recording.userUid === body.userUid && recording.companyName === 'Nexora AI Practice',
        )
      : undefined;
    const selectedSupportingDocuments = body.userUid
      ? (body.supportingDocuments || []).flatMap((selected) => {
          const stored = platformStore.getState().supportingDocuments.find(
            (document) => document.id === selected.id && document.userUid === body.userUid,
          );
          if (!stored) return [];
          const storedFileName = stored.storedFileName || decodeURIComponent(stored.downloadUrl.split('/').pop() || '');
          const downloadUrl = stored.downloadUrl.startsWith('/api/v1/documents/download/')
            ? buildSignedDocumentDownloadUrl(storedFileName)
            : stored.downloadUrl;
          return [{ fileName: stored.fileName, downloadUrl, docType: stored.docType }];
        })
      : [];
    const appRecord = {
      id: `app-${crypto.randomUUID().slice(0, 10)}`,
      referenceCode,
      vacancyId: vac.id,
      vacancyTitle: vac.title,
      organisationId: vac.organisationId,
      organisationName: vac.organisationName,
      customerId: body.userUid || 'public-portal-applicant',
      userUid: body.userUid || 'public-portal-applicant',
      candidateName: body.candidateName.trim(),
      candidateEmail: body.candidateEmail.trim().toLowerCase(),
      candidatePhone: body.candidatePhone?.trim(),
      cvFileName: body.cvFileName?.trim(),
      cvDownloadUrl: body.cvDownloadUrl?.trim(),
      transcriptId: selectedTranscript?.id,
      transcriptScore: selectedTranscript?.percentageScore,
      transcriptPdfUrl: selectedTranscript?.pdfDownloadUrl,
      nexoraInterviewVideoUrl: nexoraInterview?.recordingUrl || body.nexoraInterviewVideoUrl,
      nexoraInterviewTranscript: body.nexoraInterviewTranscript || (nexoraInterview?.transcript || [])
        .map((line) => `${line.speaker === 'ai' ? 'Nexora interviewer' : body.candidateName.trim()}: ${line.text}`)
        .join('\n'),
      supportingDocuments: selectedSupportingDocuments,
      skills: body.skills && body.skills.length > 0 ? body.skills : vac.requiredSkills || [],
      coverNote: body.coverNote?.trim(),
      consentToShare: true,
      status: 'RECEIVED' as const,
      aiMatchScore: 84,
      aiMatchSummary: `Direct application submitted via Nexora Public Vacancies Portal for ${vac.title}.`,
      communications: [],
      appliedAt: now,
      updatedAt: now,
    };

    platformStore.getState().applications.unshift(appRecord);
    platformStore.save();

    return {
      ok: true,
      data: {
        referenceCode,
        vacancyTitle: vac.title,
        organisationName: vac.organisationName,
        appliedAt: now,
      },
    };
  });
}
