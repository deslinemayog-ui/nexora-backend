import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLiveVacanciesCache,
  fetchCachedLiveExternalVacancies,
  registerPitchRoomRoutes,
} from '../src/api/pitch-room.routes';
import { jobSearchApiService } from '../src/tools/job-search-api.service';
import { platformStore } from '../src/modules/platform/platform.store';
import { evaluateInvestorConflictsAndPolymorph } from '../src/tools/investor-conflict-shield.service';
import { pitchRoomService } from '../src/tools/pitch-room.service';

describe('Interactive AI Pitch Room, Conflict Shield, 3-Partner IC & Public Portals', () => {
  it('creates an IP-safe Pitch Room, mints per-VC polymorphic token, enforces NDA & kill-switch', async () => {
    const room = pitchRoomService.upsertPitchRoomFromInvestorPackage({
      userUid: 'founder-e2e-1',
      context: {
        companyName: 'QuantumPay Africa',
        founderName: 'Amina Khumalo',
        founderEmail: 'amina@quantumpay.africa',
        industry: 'Fintech & Cross-Border Payments',
        fundingStage: 'Seed',
        targetRaise: '$600,000',
        targetRegion: 'South Africa & UK',
        traction: '$22k MRR, 180 SME merchants',
      },
      slides: [
        { kicker: '01 · VISION', title: 'QuantumPay — Instant B2B Settlement', subtitle: 'Zero-FX friction for African SMEs' },
        { kicker: '02 · BUSINESS MODEL', title: '0.8% Take Rate + Treasury Yield', bullets: ['$22k MRR', '82% gross margin'] },
      ],
      privateKnowledgeBase: 'QuantumPay has $22k MRR, 180 SME merchants, 82% gross margin, raising $600k Seed.',
      pitchDeck: {
        fileName: 'quantumpay_pitch_deck.pdf',
        filePath: '/tmp/deck.pdf',
        fileSizeBytes: 240000,
        estimatedPages: 12,
        downloadUrl: 'https://example.com/deck.pdf',
        createdAt: new Date().toISOString(),
      },
      businessPlan: {
        fileName: 'quantumpay_business_plan.pdf',
        filePath: '/tmp/bp.pdf',
        fileSizeBytes: 510000,
        estimatedPages: 10,
        downloadUrl: 'https://example.com/bp.pdf',
        createdAt: new Date().toISOString(),
      },
    });

    const minted = pitchRoomService.mintPerVcPitchRoomToken({
      pitchRoomId: room.id,
      vcName: 'Knife Capital',
      vcEmail: 'deals@knifecap.com',
      conflictStatus: 'CLEAR',
      customThesisSlide: {
        kicker: 'TAILORED FOR KNIFE CAPITAL',
        title: 'Why QuantumPay × Knife Capital',
        subtitle: 'B2B Fintech scale across SA & UK',
        bullets: ['Repeatable B2B ARR', 'Capital-efficient growth'],
        synergyNote: 'Watermarked exclusive preview',
      },
    });
    expect(minted?.token).toBeTruthy();

    // Before NDA: Business plan is locked, polymorphic VC slide is injected as Slide 2
    const beforeNda = pitchRoomService.resolvePitchRoom(minted!.token);
    expect(beforeNda?.revoked).toBe(false);
    expect(beforeNda?.ndaUnlocked).toBe(false);
    expect(beforeNda?.effectiveSlides[1]?.kicker).toContain('KNIFE CAPITAL');

    // Talk to the Founder Twin AI
    const qa = await pitchRoomService.askFounderTwinAI({
      tokenOrSlug: minted!.token,
      question: 'What is your business model and gross margin?',
    });
    expect(qa?.answer.length).toBeGreaterThan(20);
    expect(qa?.jumpToSlideIndex).toBeGreaterThanOrEqual(0);

    // Record slide telemetry
    expect(
      pitchRoomService.recordTelemetry({
        tokenOrSlug: minted!.token,
        slideIndex: 1,
        secondsSpent: 47,
      }),
    ).toBe(true);

    // Sign 1-Click Mutual NDA -> unlocks Business Plan PDF & Financial Sandbox
    const unlocked = pitchRoomService.signNdaAndUnlock({
      tokenOrSlug: minted!.token,
      signerName: 'Keet Partner',
      signerFirm: 'Knife Capital',
      signerEmail: 'keet@knifecap.com',
    });
    expect(unlocked?.businessPlanPdfUrl).toBe('https://example.com/bp.pdf');
    expect(pitchRoomService.resolvePitchRoom(minted!.token)?.ndaUnlocked).toBe(true);

    // Revoke Kill-Switch immediately blocks token access
    expect(pitchRoomService.revokeRecipientToken(room.id, minted!.token)).toBe(true);
    expect(pitchRoomService.resolvePitchRoom(minted!.token)?.revoked).toBe(true);
  });

  it('flags direct portfolio competitors with Competitor Conflict Shield & builds polymorphic slides', async () => {
    const evals = await evaluateInvestorConflictsAndPolymorph({
      startup: {
        companyName: 'ShieldMail DMARC',
        industry: 'Cybersecurity & Email Security',
        fundingStage: 'Seed',
        targetRaise: '$400,000',
        summary: 'Automated DMARC email security platform preventing phishing and domain spoofing.',
      },
      targets: [
        { name: 'Kalon Venture Partners', category: 'SA VC', focusSummary: 'Disruptive tech' },
        { name: 'Techstars Global', category: 'Accelerator', focusSummary: 'Global founders' },
      ],
      enableLiveScrape: false,
    });

    // Kalon Venture Partners backs Sendmarc (email security / DMARC) -> HIGH conflict shielded!
    expect(evals.get('Kalon Venture Partners')?.conflictStatus).toBe('HIGH');
    expect(evals.get('Kalon Venture Partners')?.conflictingPortfolioCompany).toBe('Sendmarc');
    expect(evals.get('Techstars Global')?.conflictStatus).toBe('CLEAR');
    expect(evals.get('Techstars Global')?.customThesisSlide.bullets.length).toBeGreaterThanOrEqual(3);
  });

  it('runs 3-Partner AI Investment Committee grill, scores fundability, and auto-hardens Pitch Room', async () => {
    const room = pitchRoomService.upsertPitchRoomFromInvestorPackage({
      userUid: 'founder-ic-test',
      context: {
        companyName: 'PlayMyJam',
        founderName: 'Lameck Ndhlovu',
        industry: 'Music-Tech & Creator Economy',
        fundingStage: 'Seed',
        targetRaise: '$250,000',
      },
      slides: [
        { kicker: '01 · VISION', title: 'PlayMyJam — Direct Fan-to-Artist Discovery' },
        { kicker: '02 · BUSINESS MODEL', title: 'Streaming Royalties & Creator Merch' },
      ],
      privateKnowledgeBase: 'PlayMyJam connects independent artists directly with fans and monetizes streams and events.',
    });
    const turn = await pitchRoomService.runIcGrillTurn({
      pitchRoomId: room.id,
      partnerIndex: 0,
    });
    expect(turn?.partner.name).toBe('Marcus Vance');
    expect(turn?.question.length).toBeGreaterThan(20);

    const evalRes = await pitchRoomService.evaluatePitchRoomWithIc(room.id);
    expect(evalRes?.score).toBeGreaterThanOrEqual(50);
    expect(evalRes?.dealKillers.length).toBeGreaterThanOrEqual(3);

    const hardened = await pitchRoomService.autoHardenPitchRoom(room.id, 'We maintain 81% margins.');
    expect(hardened?.hardenedSlide.kicker).toContain('IC-HARDENED');
    expect(hardened?.newScore).toBeGreaterThanOrEqual(evalRes!.score);
  });

  it('serves Public Projects Portal (real projects only), dynamic pricing, owner-only Tavus, and real-only Vacancies Portal', async () => {
    const app = Fastify();
    registerPitchRoomRoutes(app);

    // 0. Dynamic pricing endpoint (Firestore / backend config)
    const priceRes = await app.inject({ method: 'GET', url: '/api/v1/pricing' });
    expect(priceRes.statusCode).toBe(200);
    expect(priceRes.json().data.tavusHourlyRateUsd).toBeGreaterThan(0);
    expect(priceRes.json().data.jobAgentPerSubmissionUsd).toBeGreaterThan(0);

    // 1. Public Projects Portal (real founder-created projects only — NO seeded Nexora AI or fictional startups)
    const projRes = await app.inject({ method: 'GET', url: '/api/v1/public/projects' });
    expect(projRes.statusCode).toBe(200);
    const projBody = projRes.json();
    expect(projBody.ok).toBe(true);
    expect(projBody.data.some((p: any) => p.slug === 'playmyjam')).toBe(true);
    expect(projBody.data.some((p: any) => p.slug === 'nexora-ai')).toBe(false);
    expect(projBody.data.some((p: any) => p.slug === 'afrimed-telecare')).toBe(false);
    expect(projBody.data.some((p: any) => p.slug === 'solargrid-micropay')).toBe(false);
    // Strict IP check: privateKnowledgeBase & businessPlanPdfUrl never leaked on public listing
    expect(projBody.data[0].privateKnowledgeBase).toBeUndefined();
    expect(projBody.data[0].businessPlanPdfUrl).toBeUndefined();

    // 2. Direct Pledge records into pledgedUsd without inflating verified raisedUsd
    const playMyJam = projBody.data.find((p: any) => p.slug === 'playmyjam');
    const beforeRaised = playMyJam.raisedUsd;
    const beforePledged = playMyJam.pledgedUsd || 0;
    const donRes = await app.inject({
      method: 'POST',
      url: `/api/v1/pitch-rooms/${playMyJam.id}/donate`,
      payload: {
        donorName: 'Thabo Angel Syndicate',
        donorEmail: 'thabo@angel.africa',
        amountUsd: 250,
        supportType: 'ANGEL_PLEDGE',
        message: 'Excited about PlayMyJam!',
      },
    });
    expect(donRes.statusCode).toBe(200);
    const donBody = donRes.json();
    expect(donBody.ok).toBe(true);
    expect(donBody.data.updatedRaisedUsd).toBe(beforeRaised);
    expect(donBody.data.updatedPledgedUsd).toBe(beforePledged + 250);

    // 2B. Owner-only Tavus Live Video Founder Twin settings
    const avatarRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/pitch-rooms/${playMyJam.id}/avatar`,
      payload: {
        tavusVideoEnabled: true,
        replicaId: 'r8fbdfb197a8',
        replicaName: 'Audrey — Executive Founder Twin',
      },
    });
    expect(avatarRes.statusCode).toBe(200);
    expect(avatarRes.json().data.tavusVideoEnabled).toBe(true);
    expect(avatarRes.json().data.tavusReplicaId).toBe('r8fbdfb197a8');

    // 3. Public Vacancies Portal (Real company-posted vacancies only — zero fabricated vacancies)
    platformStore.getState().vacancies.unshift({
      id: 'vac-real-care-1',
      organisationId: 'org-real-care',
      organisationName: 'Real UK Care Partner',
      organisationCategory: 'HIRING_COMPANY',
      title: 'Senior Caregiver — Dementia Support (UK Sponsored)',
      category: 'RELOCATION',
      vacancyType: 'FULL_TIME',
      workArrangement: 'ON_SITE',
      location: 'Manchester, United Kingdom',
      salaryRange: '£28,000 / yr',
      description: 'Real company-posted senior caregiver role with UK Health & Care Worker sponsorship.',
      requirements: '1+ year caregiving experience',
      minYearsExperience: 1,
      requiredSkills: ['Caregiving', 'Dementia Care', 'First Aid'],
      requiresAssessment: false,
      passingScorePercent: 70,
      assessmentDurationMin: 20,
      visaType: 'UK Health and Care Worker Visa',
      targetCountry: 'United Kingdom',
      status: 'PUBLISHED',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const vacRes = await app.inject({ method: 'GET', url: '/api/v1/public/vacancies-portal' });
    expect(vacRes.statusCode).toBe(200);
    const vacBody = vacRes.json();
    expect(vacBody.ok).toBe(true);
    expect(vacBody.data.some((v: any) => v.id === 'vac-real-care-1' && v.isNexoraCompanyPosted)).toBe(true);

    // Filter strictly to Caregiving + Visa Sponsorship
    const careRes = await app.inject({
      method: 'GET',
      url: '/api/v1/public/vacancies-portal?sector=Caregiving&visaOnly=true',
    });
    expect(careRes.statusCode).toBe(200);
    expect(careRes.json().data.length).toBeGreaterThanOrEqual(1);
    expect(careRes.json().data.every((v: any) => /Caregiving/i.test(v.sectorTag) && v.visaSponsored)).toBe(true);

    // Quick Apply on a real Nexora company-posted vacancy succeeds
    const applyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/public/vacancies-portal/vac-real-care-1/apply`,
      payload: {
        candidateName: 'Thandiwe Caregiver',
        candidateEmail: 'thandiwe@example.com',
        coverNote: 'Experienced elderly care worker with UKVI IELTS passed.',
      },
    });
    expect(applyRes.statusCode).toBe(200);

    // Non-existent / external vacancy IDs never generate fake receipts
    const fakeApplyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/public/vacancies-portal/non-existent-ext-id/apply`,
      payload: {
        candidateName: 'Thandiwe Caregiver',
        candidateEmail: 'thandiwe@example.com',
      },
    });
    expect(fakeApplyRes.statusCode).toBe(404);
    expect(applyRes.statusCode).toBe(200);
    expect(applyRes.json().data.referenceCode).toMatch(/^VAC-/);
  });

  describe('Live web vacancy scraping & caching', () => {
    afterEach(() => {
      clearLiveVacanciesCache();
      vi.restoreAllMocks();
    });

    it('scrapes multi-sector live web jobs with skipEnrichment when roleQuery is empty', async () => {
      clearLiveVacanciesCache();
      const spy = vi.spyOn(jobSearchApiService, 'searchJobs').mockImplementation(async (query) => {
        if (query.role === 'software engineer') {
          return {
            jobs: [
              {
                id: 'tech-1',
                source: 'remotive',
                title: 'Senior Full Stack Engineer',
                company: 'Nimbus Labs',
                location: 'Remote',
                url: 'https://nimbus.example.com/jobs/1',
                applyUrl: 'https://nimbus.example.com/jobs/1',
                description: 'Build scalable web apps.',
                tags: ['TypeScript', 'React'],
                matchScore: 92,
              },
            ],
            sourcesUsed: ['remotive'],
          };
        }
        return {
          jobs: [
            {
              id: 'care-1',
              source: 'adzuna',
              title: 'Registered Nurse (Visa Sponsored)',
              company: 'UK Health Partners',
              location: 'Manchester, UK',
              url: 'https://ukhealth.example.com/apply/nurse',
              applyUrl: 'https://ukhealth.example.com/apply/nurse',
              description: 'Health & Care Visa sponsorship available.',
              tags: ['Nursing', 'Clinical'],
              matchScore: 90,
            },
          ],
          sourcesUsed: ['adzuna'],
        };
      });

      const res = await fetchCachedLiveExternalVacancies({ bypassTestGuard: true });
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ skipEnrichment: true, requireVerifiedEmail: false }),
      );
      expect(spy).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ skipEnrichment: true, requireVerifiedEmail: false }),
      );
      expect(res.items.length).toBe(2);
      expect(res.items.map((i) => i.title)).toEqual([
        'Senior Full Stack Engineer',
        'Registered Nurse (Visa Sponsored)',
      ]);
      expect(res.sourcesUsed).toEqual(expect.arrayContaining(['remotive', 'adzuna']));
    });

    it('scrapes specific role, caches subsequent requests, and bypasses cache on forceRefresh', async () => {
      clearLiveVacanciesCache();
      const spy = vi.spyOn(jobSearchApiService, 'searchJobs').mockResolvedValue({
        jobs: [
          {
            id: 'mech-1',
            source: 'linkedin',
            title: 'Diesel Mechanic',
            company: 'FleetPro ZA',
            location: 'Johannesburg, South Africa',
            url: 'https://fleetpro.example.com/jobs/mech',
            applyUrl: 'https://fleetpro.example.com/jobs/mech',
            description: 'Heavy diesel diagnostics and maintenance.',
            tags: ['Diesel', 'Hydraulics'],
            matchScore: 95,
          },
        ],
        sourcesUsed: ['linkedin'],
      });

      const first = await fetchCachedLiveExternalVacancies({
        roleQuery: 'diesel mechanic',
        country: 'South Africa',
        bypassTestGuard: true,
      });
      expect(first.items.length).toBe(1);
      expect(first.items[0].title).toBe('Diesel Mechanic');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          role: 'diesel mechanic',
          targetCountry: 'South Africa',
          skipEnrichment: true,
          requireVerifiedEmail: false,
        }),
      );

      const second = await fetchCachedLiveExternalVacancies({
        roleQuery: 'diesel mechanic',
        country: 'South Africa',
        bypassTestGuard: true,
      });
      expect(second.items.length).toBe(1);
      expect(spy).toHaveBeenCalledTimes(1);

      await fetchCachedLiveExternalVacancies({
        roleQuery: 'diesel mechanic',
        country: 'South Africa',
        forceRefresh: true,
        bypassTestGuard: true,
      });
      expect(spy).toHaveBeenCalledTimes(2);
    });
  });
});
