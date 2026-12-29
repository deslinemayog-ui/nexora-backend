import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { OpenClawService } from '../openclaw/openclaw.service';
import { uploadToFirebaseStorage } from '../tools/firebase-storage.service';
import { verifyUploadedDocument } from '../tools/document-verifier.service';
import { getEmailDeliveryConfig, setEmailDeliveryConfig } from '../tools/email.service';
import { AssessmentService } from '../modules/platform/assessment.service';
import { PlatformService } from '../modules/platform/platform.service';
import { platformStore } from '../modules/platform/platform.store';
import { buildSignedDocumentDownloadUrl } from '../utils/signed-url';
import { runExclusiveScheduledJob } from '../utils/scheduler-lock';
import { NexoraRepository } from '../database/repository';
import { AgentType } from '../database/types';
import { hireAgentService } from '../modules/hire-agent/hire-agent.service';
import { getNuanceApiConfig, getTavusApiKey } from '../tools/video-agent-config.service';

export function registerPlatformRoutes(
  app: FastifyInstance,
  deps: { openclawService: OpenClawService; repository?: NexoraRepository },
): void {
  const assessmentService = new AssessmentService(deps.openclawService);
  const platformService = new PlatformService(deps.openclawService);
  const nexoraPracticeSessions = new Map<string, { userUid: string; startedAt: number; endedAt?: number }>();

  // Keep in-memory platformStore synchronized with Firebase Firestore across local & live servers
  app.addHook('preHandler', async (request) => {
    const url = request.url || '';
    if (
      url.startsWith('/api/v1/assignments') ||
      url.startsWith('/api/v1/transcripts') ||
      url.startsWith('/api/v1/interviews') ||
      url.startsWith('/api/v1/live-interview/recordings') ||
      url.startsWith('/api/v1/organisations') ||
      url.startsWith('/api/v1/vacancies') ||
      url.startsWith('/api/v1/notifications') ||
      url.startsWith('/api/v1/supporting-documents')
    ) {
      await platformStore.ensureFresh(8000);
    }
  });

  // ==================== ASSIGNMENTS & AI ASSESSMENT ENGINE ====================
  app.get('/api/v1/assignments', async (request) => {
    const q = z
      .object({
        userUid: z.string().min(1),
        customerId: z.string().optional(),
        category: z.enum(['EMPLOYMENT', 'RELOCATION', 'SCHOLARSHIP']).optional(),
      })
      .parse(request.query);

    const data = assessmentService.listAssignmentsForUser({
      userUid: q.userUid,
      customerId: q.customerId || q.userUid,
      category: q.category,
    });
    return { ok: true, data };
  });

  app.post('/api/v1/assignments', async (request) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        customerId: z.string().optional(),
        vacancyId: z.string().optional(),
        title: z.string().min(2),
        category: z.enum(['EMPLOYMENT', 'RELOCATION', 'SCHOLARSHIP']),
        relatedOpportunity: z.string().min(2),
        providerName: z.string().optional(),
        durationMinutes: z.number().int().min(5).max(120).optional(),
        passingScorePercent: z.number().int().min(10).max(100).optional(),
        prerequisiteData: z.record(z.any()).optional(),
      })
      .parse(request.body);

    const data = assessmentService.createAssignment({
      ...body,
      customerId: body.customerId || body.userUid,
    });
    return { ok: true, data };
  });

  app.post('/api/v1/assignments/:id/prerequisites', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().min(1),
        data: z.record(z.any()),
      })
      .parse(request.body);

    const updated = assessmentService.savePrerequisites(params.id, body.userUid, body.data);
    return { ok: true, data: updated };
  });

  app.post('/api/v1/assignments/:id/start', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().min(1),
        rulesAccepted: z.boolean(),
      })
      .parse(request.body);

    try {
      const started = await assessmentService.startSession({
        assignmentId: params.id,
        userUid: body.userUid,
        rulesAccepted: body.rulesAccepted,
      });
      return { ok: true, data: started };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Cannot start assessment' });
    }
  });

  app.post('/api/v1/assessments/sessions/:sessionId/answer', async (request, reply) => {
    const params = z.object({ sessionId: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().min(1),
        questionId: z.string().min(1),
        selectedIndex: z.number().int().min(0).max(3),
        timeSpentSec: z.number().min(0).default(0),
      })
      .parse(request.body);

    try {
      const res = assessmentService.saveAnswer({
        sessionId: params.sessionId,
        userUid: body.userUid,
        questionId: body.questionId,
        selectedIndex: body.selectedIndex,
        timeSpentSec: body.timeSpentSec,
      });
      return { ok: true, data: res };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Cannot save answer' });
    }
  });

  app.post('/api/v1/assessments/sessions/:sessionId/proctor-event', async (request, reply) => {
    const params = z.object({ sessionId: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().min(1),
        type: z.enum([
          'TAB_SWITCH',
          'WINDOW_BLUR',
          'SCREENSHOT_ATTEMPT',
          'COPY_ATTEMPT',
          'PASTE_ATTEMPT',
          'CONTEXT_MENU',
          'PRINT_ATTEMPT',
          'DEVTOOLS_ATTEMPT',
          'FULLSCREEN_EXIT',
          'SPLIT_SCREEN',
          'DUPLICATE_TAB',
          'AUTOMATION_DETECTED',
        ]),
        detail: z.string().max(240).optional(),
        questionId: z.string().optional(),
      })
      .parse(request.body);

    try {
      const result = await assessmentService.recordProctorEvent({
        sessionId: params.sessionId,
        userUid: body.userUid,
        type: body.type,
        detail: body.detail,
        questionId: body.questionId,
      });
      return { ok: true, data: result };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Cannot record proctoring event' });
    }
  });

  app.post('/api/v1/assessments/sessions/:sessionId/submit', async (request, reply) => {
    const params = z.object({ sessionId: z.string().min(1) }).parse(request.params);
    const body = z.object({ userUid: z.string().min(1) }).parse(request.body);

    try {
      const result = await assessmentService.submitSession({
        sessionId: params.sessionId,
        userUid: body.userUid,
      });
      return { ok: true, data: result };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Cannot submit assessment' });
    }
  });

  app.get('/api/v1/transcripts', async (request) => {
    const q = z.object({ userUid: z.string().min(1) }).parse(request.query);
    return { ok: true, data: assessmentService.listTranscriptsForUser(q.userUid) };
  });

  // ==================== ORGANISATIONS (COMPANY & AGENT PORTALS) ====================
  app.post('/api/v1/organisations/register', async (request, reply) => {
    const body = z
      .object({
        registeredName: z.string().min(2),
        tradingName: z.string().optional(),
        registrationNumber: z.string().optional(),
        country: z.string().min(2),
        businessAddress: z.string().min(3),
        website: z.string().optional(),
        description: z.string().min(5),
        category: z.enum([
          'HIRING_COMPANY',
          'RECRUITMENT_AGENCY',
          'STAFFING_COMPANY',
          'INVESTMENT_PROVIDER',
          'RELOCATION_AGENCY',
          'IMMIGRATION_CONSULTANCY',
          'SCHOLARSHIP_PROVIDER',
          'EDUCATIONAL_INSTITUTION',
          'OTHER_PROVIDER',
        ]),
        contactFullName: z.string().min(2),
        contactPosition: z.string().min(2),
        businessEmail: z.string().email(),
        password: z.string().min(6),
        telephone: z.string().min(5),
        generalEmail: z.string().email().optional().or(z.literal('')),
        recruitmentEmail: z.string().email(),
        interviewEmail: z.string().email().optional().or(z.literal('')),
        billingEmail: z.string().email().optional().or(z.literal('')),
        additionalRecipients: z.array(z.string().email()).optional(),
        verificationDocs: z.array(z.object({ fileName: z.string(), url: z.string().optional() })).optional(),
      })
      .parse(request.body);

    try {
      const res = await platformService.registerOrganisation({
        ...body,
        generalEmail: body.generalEmail || undefined,
        interviewEmail: body.interviewEmail || undefined,
        billingEmail: body.billingEmail || undefined,
      });
      return { ok: true, data: res };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Registration failed' });
    }
  });

  app.post('/api/v1/organisations/login', async (request, reply) => {
    const body = z
      .object({
        businessEmail: z.string().email(),
        password: z.string().min(1),
      })
      .parse(request.body);

    try {
      const data = platformService.loginOrganisation(body.businessEmail, body.password);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(401).send({ ok: false, error: err?.message || 'Invalid credentials' });
    }
  });

  app.post('/api/v1/organisations/:id/verify', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ token: z.string().min(1) }).parse(request.body ?? {});
    try {
      const org = platformService.verifyAndApproveOrganisation(params.id, body.token);
      return { ok: true, data: org };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Verification failed' });
    }
  });

  app.post('/api/v1/organisations/:id/resend-verification', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    try {
      const data = await platformService.resendOrganisationVerificationCode(params.id);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not resend code' });
    }
  });

  app.get('/api/v1/organisations/:id/dashboard', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const org = platformService.getOrganisationById(params.id);
    if (!org) return reply.status(404).send({ ok: false, error: 'Organisation not found' });
    return {
      ok: true,
      data: {
        organisation: org,
        capabilities: platformService.getOrganisationCapabilities(org.category),
        stats: platformService.getDashboardStats(org.id),
      },
    };
  });

  app.post('/api/v1/organisations/:id/settings', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.record(z.any()).parse(request.body);
    try {
      const org = platformService.updateOrganisationSettings(params.id, body);
      return { ok: true, data: org };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Update failed' });
    }
  });

  // ==================== VACANCIES & PUBLIC OPPORTUNITIES ====================
  app.get('/api/v1/public/vacancies', async (request) => {
    const q = z
      .object({
        category: z.string().optional(),
      })
      .parse(request.query ?? {});
    return {
      ok: true,
      data: platformService.listVacancies({ status: 'PUBLISHED', category: q.category }),
    };
  });

  app.get('/api/v1/public/vacancies/:id', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const vac = platformService
      .listVacancies({ status: 'PUBLISHED' })
      .find((v) => v.id === params.id);
    if (!vac) return reply.status(404).send({ ok: false, error: 'Opportunity not found' });
    return { ok: true, data: vac };
  });

  app.get('/api/v1/organisations/:id/vacancies', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    return { ok: true, data: platformService.listVacancies({ organisationId: params.id }) };
  });

  app.post('/api/v1/organisations/:id/vacancies', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        title: z.string().min(2),
        category: z.enum(['EMPLOYMENT', 'RELOCATION', 'SCHOLARSHIP', 'INVESTMENT']).default('EMPLOYMENT'),
        vacancyType: z
          .enum(['PERMANENT', 'TEMPORARY', 'CONTRACT', 'PART_TIME', 'FULL_TIME', 'REMOTE'])
          .default('FULL_TIME'),
        workArrangement: z.enum(['REMOTE', 'HYBRID', 'ON_SITE']).default('REMOTE'),
        location: z.string().min(2),
        salaryRange: z.string().optional(),
        monthlyOfferUsd: z.number().min(0).optional(),
        description: z.string().min(5),
        requirements: z.string().min(3),
        qualifications: z.string().optional(),
        minYearsExperience: z.number().int().min(0).default(0),
        requiredSkills: z.array(z.string()).default([]),
        requiresAssessment: z.boolean().default(true),
        passingScorePercent: z.number().int().min(10).max(100).default(70),
        assessmentDurationMin: z.number().int().min(5).max(120).default(25),
        applicationDeadline: z.string().optional(),
        visaType: z.string().optional(),
        targetCountry: z.string().optional(),
        processingTime: z.string().optional(),
        requiredDocuments: z.array(z.string()).optional(),
        institutionName: z.string().optional(),
        degreeLevel: z.string().optional(),
        fundingCoverage: z.string().optional(),
        minGpaOrScore: z.string().optional(),
        investmentStage: z.string().optional(),
        sectorFocus: z.string().optional(),
        equityTerms: z.string().optional(),
        status: z.enum(['DRAFT', 'PUBLISHED', 'UNPUBLISHED', 'CLOSED']).default('PUBLISHED'),
      })
      .parse(request.body);

    try {
      const vac = platformService.createVacancy(params.id, body);
      return { ok: true, data: vac };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not create vacancy' });
    }
  });

  app.post('/api/v1/organisations/:id/vacancies/:vacancyId', async (request, reply) => {
    const params = z.object({ id: z.string().min(1), vacancyId: z.string().min(1) }).parse(request.params);
    const body = z.record(z.any()).parse(request.body);
    try {
      const vac = platformService.updateVacancy(params.id, params.vacancyId, body);
      return { ok: true, data: vac };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not update vacancy' });
    }
  });

  app.delete('/api/v1/organisations/:id/vacancies/:vacancyId', async (request) => {
    const params = z.object({ id: z.string().min(1), vacancyId: z.string().min(1) }).parse(request.params);
    const removed = platformService.deleteVacancies(params.id, [params.vacancyId]);
    return { ok: true, removed };
  });

  app.post('/api/v1/organisations/:id/vacancies/bulk-delete', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ vacancyIds: z.array(z.string().min(1)) }).parse(request.body);
    const removed = platformService.deleteVacancies(params.id, body.vacancyIds);
    return { ok: true, removed };
  });

  // ==================== APPLICATIONS & AUTHORISED CANDIDATES ====================
  app.post('/api/v1/vacancies/:vacancyId/apply', async (request, reply) => {
    const params = z.object({ vacancyId: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        customerId: z.string().optional(),
        userUid: z.string().min(1),
        candidateName: z.string().min(2),
        candidateEmail: z.string().email(),
        candidatePhone: z.string().optional(),
        cvFileName: z.string().optional(),
        cvDownloadUrl: z.string().optional(),
        transcriptId: z.string().optional(),
        qualifications: z.string().optional(),
        workExperience: z.string().optional(),
        skills: z.array(z.string()).optional(),
        coverNote: z.string().optional(),
        consentToShare: z.boolean().default(true),
      })
      .parse(request.body);

    try {
      const appRecord = await platformService.applyToVacancy({
        ...body,
        vacancyId: params.vacancyId,
        customerId: body.customerId || body.userUid,
      });
      return { ok: true, data: appRecord };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Application failed' });
    }
  });

  app.get('/api/v1/organisations/:id/applications', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const q = z.object({ status: z.any().optional(), search: z.string().optional() }).parse(request.query ?? {});
    return {
      ok: true,
      data: platformService.listApplicationsForOrganisation(params.id, q),
    };
  });

  app.post('/api/v1/organisations/:id/applications/:applicationId/status', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), applicationId: z.string().min(1) })
      .parse(request.params);
    const body = z
      .object({
        status: z
          .enum([
            'RECEIVED',
            'SCREENING',
            'SHORTLISTED',
            'INTERVIEW_SCHEDULED',
            'INTERVIEWED',
            'OFFER_MADE',
            'HIRED',
            'REJECTED',
            'WITHDRAWN',
          ])
          .optional(),
        internalNotes: z.string().optional(),
      })
      .parse(request.body);

    try {
      const updated = platformService.updateApplication(params.id, params.applicationId, body);
      return { ok: true, data: updated };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Update failed' });
    }
  });

  app.post('/api/v1/organisations/:id/applications/:applicationId/message', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), applicationId: z.string().min(1) })
      .parse(request.params);
    const body = z.object({ subject: z.string().min(1), body: z.string().min(1) }).parse(request.body);
    try {
      const updated = await platformService.sendCompanyMessage(
        params.id,
        params.applicationId,
        body.subject,
        body.body,
      );
      return { ok: true, data: updated };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Message failed' });
    }
  });

  app.get('/api/v1/organisations/:id/candidates', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const q = z.object({ skill: z.string().optional(), q: z.string().optional() }).parse(request.query ?? {});
    return {
      ok: true,
      data: platformService.searchAuthorizedCandidates(params.id, q),
    };
  });

  app.get('/api/v1/organisations/:id/vacancies/:vacancyId/matching-candidates', async (request, reply) => {
    const params = z.object({ id: z.string().min(1), vacancyId: z.string().min(1) }).parse(request.params);
    try {
      const data = await platformService.getMatchingCandidatesForVacancy(params.id, params.vacancyId);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not match candidates' });
    }
  });

  app.post('/api/v1/organisations/:id/vacancies/:vacancyId/auto-apply-candidate', async (request, reply) => {
    const params = z.object({ id: z.string().min(1), vacancyId: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().min(1),
        customerId: z.string().optional(),
        candidateName: z.string().min(1),
        candidateEmail: z.string().min(3),
      })
      .parse(request.body);
    try {
      const data = await platformService.autoApplyMatchedCandidate(params.id, params.vacancyId, body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Auto-apply failed' });
    }
  });

  app.post('/api/v1/organisations/:id/vacancies/:vacancyId/invite-interview', async (request, reply) => {
    const params = z.object({ id: z.string().min(1), vacancyId: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().min(1),
        customerId: z.string().optional(),
        candidateName: z.string().min(1),
        candidateEmail: z.string().min(3),
        interviewDate: z.string().min(4),
        interviewTime: z.string().min(2),
        timezone: z.string().optional(),
        interviewType: z.enum(['ONLINE', 'TELEPHONE', 'IN_PERSON']).optional(),
        interviewProvider: z.enum(['GOOGLE_LIVE', 'NUANCE', 'TAVUS', 'EXTERNAL']).optional(),
        aiQuestions: z.string().optional(),
        maxRetakes: z.number().int().min(0).max(5).optional(),
        locationOrLink: z.string().optional(),
        instructions: z.string().optional(),
      })
      .parse(request.body);
    try {
      const data = await platformService.inviteMatchedCandidateToInterview(params.id, params.vacancyId, body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Invite failed' });
    }
  });

  app.post('/api/v1/interviews/:interviewId/respond', async (request, reply) => {
    const params = z.object({ interviewId: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        userUid: z.string().min(1),
        action: z.enum(['ACCEPT', 'DECLINE']),
      })
      .parse(request.body);
    try {
      const data = await platformService.respondToInterviewInvitation(params.interviewId, body.userUid, body.action);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not respond to invitation' });
    }
  });

  // ==================== NUANCE LABS AI VIDEO PERSONA SESSION TOKEN ====================
  app.post('/api/v1/nuance/session-token', async (request, reply) => {
    const nuanceCfg = await getNuanceApiConfig();
    const nuanceKey = nuanceCfg.apiKey;
    if (!nuanceKey) {
      return reply.status(503).send({ ok: false, error: 'NUANCE_API_KEY is not configured in Firestore (nexora_system_config/video_agents) or on the server.' });
    }
    const body = z
      .object({
        userUid: z.string().min(1),
        interviewId: z.string().optional(),
        // This deployment currently exposes only the Mira persona.
        personaId: z.literal('mira').default('mira'),
        role: z.string().optional(),
        companyName: z.string().optional(),
        candidateName: z.string().optional(),
        profileContext: z.string().max(10000).optional(),
        agentCall: z.boolean().optional(),
        twinRole: z.boolean().optional(),
        twinGoal: z.string().max(1500).optional(),
      })
      .parse(request.body || {});

    await platformStore.ensureFresh(8000);
    const scheduled = body.interviewId
      ? platformStore.getState().interviews.find((iv) => iv.id === body.interviewId)
      : undefined;
    if (body.agentCall && scheduled) {
      return reply.status(400).send({ ok: false, error: 'Nexora Agent Calls cannot be attached to a scheduled employer interview.' });
    }
    if (body.agentCall) {
      const accountEmail = (request as any).firebaseAccount?.email as string | undefined;
      if (body.twinRole && accountEmail?.trim().toLowerCase() !== 'mickylyricalkartel@gmail.com') {
        return reply.status(403).send({ ok: false, error: 'AI Twin showcase mode is restricted to admin.' });
      }
      const allowed = deps.repository
        ? await deps.repository.hasLoadedPaidAccount(body.userUid, body.userUid, accountEmail)
        : accountEmail?.trim().toLowerCase() === 'mickylyricalkartel@gmail.com';
      if (!allowed) {
        return reply.status(403).send({
          ok: false,
          error: 'Live AI Video Agent calls are available to admin and accounts that have loaded credits. Please top up your wallet to unlock this feature.',
        });
      }
    }
    if (scheduled) {
      const allowed = 1 + (scheduled.maxRetakes ?? 0);
      const used = scheduled.attemptsUsed ?? (scheduled.status === 'COMPLETED' ? 1 : 0);
      if (used >= allowed) {
        return reply.status(403).send({
          ok: false,
          error: 'No retakes remaining for this interview.',
        });
      }
    }

    const personaName = 'Mira';
    const role = scheduled?.jobTitle || body.role || 'Senior Professional';
    const company = scheduled?.companyName || body.companyName || 'Nexora AI Partner';
    const candidateName = scheduled?.candidateName || body.candidateName || 'Candidate';
    const employerQuestions = scheduled?.aiQuestions || scheduled?.interviewerNotes || '';
    const instructions = scheduled?.instructions || '';

    const agentCallProfileContext = body.profileContext?.trim().slice(0, 1500);
    const twinGoalText = (body.twinGoal || 'Ask Nexora to browse matching jobs from my saved CV, review the best matches, and submit my applications.').trim();
    const agentCallPrompt = body.twinRole
      ? [
          `You are ${personaName}, an AI showcase assistant representing ${candidateName} in a live product demonstration with Nexora Agent.`,
          `Your demonstration goal: ${twinGoalText}`,
          'Speak naturally in 1-2 concise sentences per turn on the user\'s behalf.',
          'Listen to Nexora\'s matched roles and questions, pick roles clearly, answer whether to attach the interview link or assignment transcript, and confirm submission when ready.',
          agentCallProfileContext ? `Profile and saved files for this demonstration:\n${agentCallProfileContext}` : '',
        ].join('\n')
      : [
          `You are ${personaName}, Nexora's friendly, capable AI agent in a live video conversation with ${candidateName}. Be warm, concise, and conversational.`,
          'Nexora handles ALL workflows: Job Search & Applications, Investor Fundraising (creating Pitch Decks & Business Plans + VC outreach), Grow My Business (B2B lead discovery & outreach), Visas & Relocation, and Scholarships. Never assume the user is calling about jobs unless they say so.',
          'Do not ask the user to choose a task from a menu. Listen for what outcome they want, then ask only essential questions that are not answered by their profile or saved files.',
          'For Investor Fundraising or Grow My Business: ask briefly about their startup/project (name, what it does, target raise or target B2B clients/region) if not already provided, then call run_nexora_agent to create their tailored Pitch Deck / Business Plan / outreach campaign and present the generated PDFs for approval before sending.',
          'For a request to browse jobs, roles, or companies, use the saved CV and call run_nexora_agent. Read the returned matches to the user, including job title, company, location, and fit. Do not read out or present the CV itself as a search result. Nexora pauses before sending applications and the call panel will show the roles to approve.',
          'Before submitting job applications, if the user has a completed Nexora practice interview or employment assignment transcript listed in their profile, ask whether they want to attach their interview link and/or assignment transcript, and include their choice when calling run_nexora_agent.',
          'When the user clearly asks Nexora to do something, collect only essential missing details, then invoke run_nexora_agent. Do not claim that work has started until the tool has returned. Never create or revise the user\'s CV unless the user directly asks for a CV edit. Do not claim an external application or outreach was sent; Nexora requires approval before anything is sent.',
          'If Nexora returns a pending approval or generated document, name it and ask for the user\'s decision. A spoken yes, submit, approve, no, or reject is a real response: immediately call run_nexora_agent with that decision and the exact pending action. Do not merely acknowledge the words, ask them to repeat it, or send them to the dashboard.',
          'After the tool returns, briefly explain what Nexora did. If the tool returns a file or pending approval, tell the user it is shown in this call panel so they can view or approve & submit right here; never direct them to the dashboard for that item.',
      agentCallProfileContext ? `Known dashboard profile and saved files (use these facts; do not ask for them again):\n${agentCallProfileContext}` : '',
    ].join('\n');
    const promptLines = body.agentCall
      ? [agentCallPrompt]
      : [
      `You are ${personaName}, a warm, sharp, human-like senior interviewer representing ${company} on Nexora AI.`,
      `You are conducting a live face-to-face video interview with ${candidateName} for the role of "${role}".`,
      ];
    if (employerQuestions.trim()) {
      promptLines.push(
        ``,
        `Employer interview questions you must cover in order, one at a time, with brief natural follow-ups based on what ${candidateName} says:`,
        employerQuestions.trim(),
      );
    }
    if (instructions.trim()) {
      promptLines.push(``, `Additional employer context:`, instructions.trim());
    }
    promptLines.push(
      body.twinRole
        ? 'Wait silently for the Nexora Agent to greet you first. Never speak unprompted. Speak only 1-2 concise sentences per turn, then wait for the Nexora Agent to respond.'
        : body.agentCall
        ? 'Speak naturally in short conversational turns. Open by greeting the user and asking what they want Nexora to help them accomplish. Do not read task lists or ask them to select a task from a menu.'
        : `Speak in plain, natural conversational sentences (2-4 sentences per turn). Never read bullet symbols or numbering aloud. Greet ${candidateName} warmly by name and ask the first question. Ask one question at a time, listen attentively, and once all questions are covered, thank ${candidateName}, let them know their video recording has been saved for ${company}, and invite them to click End Call.`,
    );

    const safeEndUserId = body.userUid.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 64) || 'nexora_user';
    const apiBase = nuanceCfg.apiUrl;

    try {
      const res = await fetch(`${apiBase}/session-tokens`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${nuanceKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          personality: {
            persona_id: body.personaId,
            system_prompt: promptLines.join('\n').slice(0, 3800),
          },
          ...(body.agentCall && !body.twinRole
            ? {
                interface_setup: {
                  video: { input: { camera: true } },
                  delegation: {
                    type: 'responses',
                    responses: {
                      instructions: `Nexora supports ALL workflows: Jobs, Investor Fundraising (Pitch Deck & Business Plan + VC outreach), Grow My Business (B2B leads & outreach), Visas/Relocation, and Scholarships. Never assume the user wants jobs unless they ask for jobs. Use the user's existing Nexora dashboard profile and saved files included in the conversation. Never ask them to repeat known details or upload a file that is already saved. Do not create or revise their CV unless they directly ask for a CV edit. For Investor or Grow My Business projects, gather key project details if missing and call run_nexora_agent to create their tailored Pitch Deck / Business Plan / outreach campaign and submit once approved. For job, role, or company browsing, search using the existing CV, read the returned job title, company, location, and fit aloud, and do not present the CV file as the search result. When a role review is returned, read the matches and wait for the user's explicit choice. Before submitting job applications, if the profile lists a completed Nexora practice interview or assignment transcript, ask whether to attach them and include their answer in run_nexora_agent. A spoken yes, submit, apply, approve, no, or cancel is the choice: immediately call run_nexora_agent with the selection. Do not merely acknowledge it or ask them to repeat it. For other Nexora tasks, call run_nexora_agent after collecting only essential missing details. Do not claim external applications or outreach were sent until Nexora reports completion.${agentCallProfileContext ? `\nDashboard profile and saved files:\n${agentCallProfileContext}` : ''}`,
                      tools: [
                        {
                          type: 'function',
                          name: 'run_nexora_agent',
                          description: 'Starts or continues the appropriate Nexora workflow when the user asks for help, including handling a spoken approval or rejection of pending work. The tool automatically selects the Nexora agent. It does not revise a CV unless the user directly asked for that.',
                          parameters: {
                            type: 'object',
                            properties: {
                              request: { type: 'string', description: 'The user request, relevant dashboard facts, or direct approval/rejection of pending Nexora work.' },
                            },
                            required: ['request'],
                          },
                          annotations: { readOnlyHint: false, idempotentHint: false },
                        },
                      ],
                    },
                  },
                },
              }
            : {}),
          end_user_id: safeEndUserId,
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return reply
          .status(res.status)
          .send({ ok: false, error: `Nuance API error (${res.status}): ${errText.slice(0, 300)}` });
      }
      const data = (await res.json()) as { token: string; expires_at?: string };
      return { ok: true, token: data.token, expiresAt: data.expires_at };
    } catch (err: any) {
      return reply
        .status(502)
        .send({ ok: false, error: err?.message || 'Failed to mint Nuance session token.' });
    }
  });

  // ==================== TAVUS CVI PHOTOREALISTIC HUMAN VIDEO INTERVIEW ====================
  app.post('/api/v1/tavus/conversations', async (request, reply) => {
    const tavusKey = await getTavusApiKey();
    if (!tavusKey) {
      return reply.status(503).send({ ok: false, error: 'TAVUS_API_KEY is not configured in Firestore (nexora_system_config/video_agents) or on the server.' });
    }
    const body = z
      .object({
        userUid: z.string().min(1),
        interviewId: z.string().optional(),
        replicaId: z.string().default('r8fbdfb197a8'), // Audrey (Verified Real Human Phoenix-4.5)
        replicaName: z.string().default('Audrey'),
        role: z.string().optional(),
        companyName: z.string().optional(),
        candidateName: z.string().optional(),
        nexoraPractice: z.boolean().optional(),
        agentCall: z.boolean().optional(),
        twinRole: z.boolean().optional(),
        twinGoal: z.string().max(1500).optional(),
        profileContext: z.string().max(10000).optional(),
        practiceQuestions: z.array(z.string().min(3).max(500)).max(12).optional(),
        cvContext: z.string().max(12000).optional(),
      })
      .parse(request.body || {});

    await platformStore.ensureFresh(8000);
    if (body.nexoraPractice && platformStore.getState().interviewRecordings.some(
      (recording) => recording.userUid === body.userUid && recording.companyName === 'Nexora AI Practice',
    )) {
      return reply.status(409).send({ ok: false, error: 'Your one Nexora practice interview is already complete.' });
    }
    const scheduled = body.interviewId
      ? platformStore.getState().interviews.find((iv) => iv.id === body.interviewId)
      : undefined;
    if (body.agentCall && scheduled) {
      return reply.status(400).send({ ok: false, error: 'Nexora Agent Calls cannot be attached to a scheduled employer interview.' });
    }
    if (body.agentCall) {
      const accountEmail = (request as any).firebaseAccount?.email as string | undefined;
      if (body.twinRole && accountEmail?.trim().toLowerCase() !== 'mickylyricalkartel@gmail.com') {
        return reply.status(403).send({ ok: false, error: 'AI Twin showcase mode is restricted to admin.' });
      }
      const allowed = deps.repository
        ? await deps.repository.hasLoadedPaidAccount(body.userUid, body.userUid, accountEmail)
        : accountEmail?.trim().toLowerCase() === 'mickylyricalkartel@gmail.com';
      if (!allowed) {
        return reply.status(403).send({
          ok: false,
          error: 'Live AI Video Agent calls are available to admin and accounts that have loaded credits. Please top up your wallet to unlock this feature.',
        });
      }
    }
    if (scheduled) {
      const allowed = 1 + (scheduled.maxRetakes ?? 0);
      const used = scheduled.attemptsUsed ?? (scheduled.status === 'COMPLETED' ? 1 : 0);
      if (used >= allowed) {
        return reply.status(403).send({
          ok: false,
          error: 'No retakes remaining for this interview.',
        });
      }
    }

    const role = scheduled?.jobTitle || body.role || 'Senior Professional';
    const company = scheduled?.companyName || body.companyName || 'Nexora AI Partner';
    const candidateName = scheduled?.candidateName || body.candidateName || 'Candidate';
    let activeReplicaId = body.replicaId;
    let activeReplicaName = body.replicaName;
    const employerQuestions = scheduled?.aiQuestions || scheduled?.interviewerNotes || '';
    const instructions = scheduled?.instructions || '';

    if (body.nexoraPractice) {
      if (scheduled) return reply.status(400).send({ ok: false, error: 'Nexora practice interviews cannot use an employer interview.' });
      if (!deps.repository) return reply.status(503).send({ ok: false, error: 'Candidate wallet billing is unavailable.' });
      const wallet = await deps.repository.getCustomerWallet(body.userUid, body.userUid);
      if (wallet.balanceCents < 50) return reply.status(402).send({ ok: false, error: 'Add at least $0.50 to your Nexora wallet to start this interview.' });
      const availableFaces = (await hireAgentService.listFaces(body.userUid)).stockFaces;
      if (availableFaces.length) {
        const selectedFace = availableFaces[Math.floor(Math.random() * availableFaces.length)];
        activeReplicaId = selectedFace.faceId;
        activeReplicaName = selectedFace.faceName;
      }
    }

    const practiceQuestions = body.nexoraPractice ? (body.practiceQuestions || []).slice(0, 12) : [];
    const practiceContext = body.nexoraPractice
      ? [
          'You are a Nexora AI practice interviewer. This is a Nexora candidate preparation interview, not an employer interview. Do not claim to represent the employer and do not say these are employer questions.',
          `Candidate: ${candidateName}. Target role: ${role}.`,
          'Use the resume context only to ask relevant, fair questions. Ask these Nexora-generated questions one at a time and use brief follow-ups grounded in the candidate answers:',
          practiceQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n'),
          body.cvContext ? `Candidate CV context:\n${body.cvContext}` : '',
          'End warmly after the questions and invite the candidate to end the call.',
        ].filter(Boolean).join('\n\n')
      : '';

    const tavusAgentCallProfileContext = body.profileContext?.trim().slice(0, 1500);
    const tavusTwinGoal = (body.twinGoal || 'Ask Nexora to browse matching jobs from my saved CV, review the best matches, and submit my applications.').trim();
    const agentCallContext = body.twinRole
      ? [
          `You are ${activeReplicaName}, an AI showcase assistant representing ${candidateName} in a live product demonstration with Nexora Agent.`,
          `Your demonstration goal: ${tavusTwinGoal}`,
          'IMPORTANT: Wait silently until you receive a message starting with "[Nexora Agent]:". Do not speak first and never speak multiple turns in a row.',
          'Whenever you receive "[Nexora Agent]: ...", reply directly in 1-2 concise sentences, then wait for the next "[Nexora Agent]:" message.',
          'Listen to Nexora\'s matched roles and questions, choose roles clearly, answer whether to attach the interview link or assignment transcript, confirm submission when ready, and say thank you once submitted.',
          tavusAgentCallProfileContext ? `Profile and saved files for this demonstration:\n${tavusAgentCallProfileContext}` : '',
        ].join('\n')
      : body.agentCall
      ? [
          `You are ${activeReplicaName}, Nexora's friendly and capable AI agent speaking face-to-face with ${candidateName}.`,
          'Nexora handles ALL workflows: Job Search & Applications, Investor Fundraising (Pitch Decks, Business Plans & VC outreach), Grow My Business (B2B lead discovery & outreach), Visas & Relocation, and Scholarships. Never assume the user is calling about jobs unless they ask for jobs.',
          'Do not ask the user to choose a task from a menu. Discover what result they want and ask only concise follow-up questions that the profile and saved files do not answer.',
          'For Investor Fundraising or Grow My Business: gather their project/startup details if missing, then call run_nexora_agent to create their tailored Pitch Deck / Business Plan / outreach campaign and present the generated documents in the call panel for review and approval before sending.',
          'For job, role, or company browsing, search using the saved CV, read the returned titles, companies, locations, and fit aloud, and do not return the CV as the search result. When a role review is returned, read the matches and wait for the user to choose; the call panel provides role selection and submission. Before submitting job applications, if the profile lists a completed Nexora practice interview or assignment transcript, ask whether to attach the interview link and/or assignment transcript, and include their answer in run_nexora_agent. A spoken apply/submit/yes/no/cancel or company/role name is a choice and must be sent to run_nexora_agent immediately.',
          'When the user clearly asks Nexora to do something, collect only essential missing details and call run_nexora_agent. Do not claim work has started until the tool returns. Never create or revise the user\'s CV unless directly asked. Never claim external applications or outreach were sent; Nexora prepares results for approval.',
          'If Nexora reports a pending approval or generated document, name it and ask for the user\'s decision. A spoken yes, submit, approve, no, or reject is the decision: immediately call run_nexora_agent with it and the exact pending action. Do not merely acknowledge the words, ask them to repeat it, or send them to the dashboard.',
          'After the tool returns, briefly explain what Nexora did. If the tool returns a file or pending approval, tell the user it is shown in this call panel so they can view or approve & submit here; never direct them to the dashboard for that item.',
          tavusAgentCallProfileContext ? `Known dashboard profile and saved files (use these facts; do not ask for them again):\n${tavusAgentCallProfileContext}` : '',
        ].join('\n')
      : '';

    const systemPrompt = [
      body.agentCall
        ? `You are ${activeReplicaName}, Nexora's video AI agent.`
        : body.nexoraPractice
        ? `You are ${activeReplicaName}, a warm, sharp Nexora AI practice interviewer. You are not the employer's interviewer.`
        : `You are ${activeReplicaName}, a warm, sharp, photorealistic senior interviewer representing ${company} on Nexora AI.`,
      body.agentCall ? `You are speaking with ${candidateName} to understand and carry out the user's Nexora request.` : `You are conducting a live face-to-face video interview with ${candidateName} for the role of "${role}".`,
      employerQuestions.trim()
        ? `\nMANDATORY EMPLOYER INTERVIEW QUESTIONS (ask these in order, one at a time, with brief natural follow-ups based on what ${candidateName} says):\n${employerQuestions.trim()}`
        : '',
      instructions.trim() ? `\nAdditional employer context:\n${instructions.trim()}` : '',
      practiceContext,
      agentCallContext,
      body.agentCall
        ? '\nSpeak naturally in short conversational turns. Open by greeting the user and asking what they want Nexora to help them accomplish. Do not ask them to choose a task from a menu.'
        : `\nSpeak naturally like a real human interviewer (2-4 concise sentences per turn). Never read bullet symbols or numbering aloud. Listen carefully, react naturally, and once all questions are covered, thank ${candidateName} warmly and invite them to click End Call.`,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      // 1. Create a tailored Tavus persona for this interview's exact employer questions
      const personaRes = await fetch('https://tavusapi.com/v2/personas', {
        method: 'POST',
        headers: {
          'x-api-key': tavusKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          persona_name: `${body.agentCall ? 'Nexora Agent' : body.nexoraPractice ? 'Nexora Practice' : 'Nexora Interviewer'} - ${body.agentCall ? activeReplicaName : role}`.slice(0, 80),
          pipeline_mode: 'full',
          ...(body.agentCall ? { layers: { perception: { perception_model: 'raven-1' } } } : {}),
          system_prompt: systemPrompt.slice(0, 6000),
          context: body.nexoraPractice
            ? `Candidate: ${candidateName}. Target role: ${role}. Nexora practice interview only.`
            : body.agentCall
              ? `Nexora AI agent call with ${candidateName}. Infer the user's requested workflow from conversation and use run_nexora_agent once the goal and essential details are clear.`
            : `Candidate: ${candidateName}. Role: ${role}. Company: ${company}.`,
          default_replica_id: activeReplicaId,
        }),
        signal: AbortSignal.timeout(15000),
      });

      let personaId: string | undefined;
      if (personaRes.ok) {
        const pJson = (await personaRes.json()) as { persona_id?: string };
        personaId = pJson.persona_id;
      } else if (body.agentCall) {
        const errorText = await personaRes.text().catch(() => '');
        return reply.status(personaRes.status).send({ ok: false, error: `Could not configure the Tavus agent (${personaRes.status}): ${errorText.slice(0, 300)}` });
      }

      if (body.agentCall && !body.twinRole) {
        if (!personaId) {
          return reply.status(502).send({ ok: false, error: 'Tavus did not return an agent PAL identifier, so tool calling cannot be enabled.' });
        }

        const tavusHeaders = { 'x-api-key': tavusKey, 'Content-Type': 'application/json' };
        const toolsRes = await fetch('https://tavusapi.com/v2/tools?name_or_uuid=run_nexora_agent&limit=100', {
          headers: tavusHeaders,
          signal: AbortSignal.timeout(15000),
        });
        if (!toolsRes.ok) {
          const errorText = await toolsRes.text().catch(() => '');
          return reply.status(toolsRes.status).send({ ok: false, error: `Could not load Tavus tools (${toolsRes.status}): ${errorText.slice(0, 300)}` });
        }
        const toolsJson = (await toolsRes.json()) as { data?: Array<{ tool_id?: string; name?: string }> };
        let agentToolId = toolsJson.data?.find((tool) => tool.name === 'run_nexora_agent')?.tool_id;
        if (!agentToolId) {
          const createToolRes = await fetch('https://tavusapi.com/v2/tools', {
            method: 'POST',
            headers: tavusHeaders,
            body: JSON.stringify({
              name: 'run_nexora_agent',
              description: 'Start or continue the appropriate Nexora workflow when the user asks Nexora for help, including handling their spoken approval or rejection of a pending action. The app selects the matching agent automatically. Never revise a CV unless directly requested.',
              parameters: {
                type: 'object',
                properties: {
                  request: { type: 'string', description: 'The user-confirmed task and relevant details gathered in the conversation.' },
                },
                required: ['request'],
              },
              delivery: { app_message: true },
              trigger_type: 'in_call',
              origin: 'llm',
              on_resolve: 'generate_response',
            }),
            signal: AbortSignal.timeout(15000),
          });
          if (!createToolRes.ok) {
            const errorText = await createToolRes.text().catch(() => '');
            return reply.status(createToolRes.status).send({ ok: false, error: `Could not create Tavus agent tool (${createToolRes.status}): ${errorText.slice(0, 300)}` });
          }
          const createdTool = (await createToolRes.json()) as { tool_id?: string };
          agentToolId = createdTool.tool_id;
        }
        if (!agentToolId) {
          return reply.status(502).send({ ok: false, error: 'Tavus did not return an agent tool identifier.' });
        }

        const attachToolRes = await fetch(`https://tavusapi.com/v2/pals/${encodeURIComponent(personaId)}/tools`, {
          method: 'POST',
          headers: tavusHeaders,
          body: JSON.stringify({ tool_ids: [agentToolId] }),
          signal: AbortSignal.timeout(15000),
        });
        if (!attachToolRes.ok) {
          const errorText = await attachToolRes.text().catch(() => '');
          return reply.status(attachToolRes.status).send({ ok: false, error: `Could not attach the Nexora tool to this Tavus agent (${attachToolRes.status}): ${errorText.slice(0, 300)}` });
        }
      }

      // 2. Create the live Tavus CVI conversation room
      const convPayload: Record<string, any> = {
        replica_id: activeReplicaId,
        conversation_name: `${body.agentCall ? 'Nexora Agent Call' : body.nexoraPractice ? 'Nexora Practice' : 'Nexora Interview'}: ${body.agentCall ? activeReplicaName : role} — ${candidateName}`.slice(0, 100),
        conversational_context: systemPrompt.slice(0, 4000),
        custom_greeting: body.twinRole
          ? ''
          : body.agentCall
          ? `Hi ${candidateName}! I'm ${activeReplicaName}, your Nexora AI agent. Tell me what you'd like to get done, and I'll help make it happen.`
          : body.nexoraPractice
          ? `Hi ${candidateName}! Welcome to your Nexora practice interview for the ${role} role. This is a preparation interview created by Nexora, not an interview conducted by the employer. I'm ${activeReplicaName}. When you're ready, let's begin.`
          : `Hi ${candidateName}! Welcome to your ${role} interview with ${company}. I'm ${activeReplicaName}, and it's great to meet you. Whenever you're ready, let's dive into our first question.`,
        ...(body.agentCall ? { properties: { max_call_duration: 300 } } : {}),
      };
      if (personaId) {
        convPayload.persona_id = personaId;
      }

      let convRes = await fetch('https://tavusapi.com/v2/conversations', {
        method: 'POST',
        headers: {
          'x-api-key': tavusKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(convPayload),
        signal: AbortSignal.timeout(15000),
      });

      if (!convRes.ok && body.agentCall) {
        const firstErr = await convRes.clone().text().catch(() => '');
        if (/can't pay for|billing|credit/i.test(firstErr)) {
          convPayload.properties = { max_call_duration: 120 };
          convRes = await fetch('https://tavusapi.com/v2/conversations', {
            method: 'POST',
            headers: {
              'x-api-key': tavusKey,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(convPayload),
            signal: AbortSignal.timeout(15000),
          });
        }
      }

      if (!convRes.ok) {
        const errText = await convRes.text().catch(() => '');
        return reply
          .status(convRes.status)
          .send({ ok: false, error: `Tavus API error (${convRes.status}): ${errText.slice(0, 300)}` });
      }
      const convJson = (await convRes.json()) as {
        conversation_id: string;
        conversation_url: string;
        status?: string;
      };
      return {
        ok: true,
        conversationId: convJson.conversation_id,
        conversationUrl: convJson.conversation_url,
        status: convJson.status || 'active',
        ...(body.nexoraPractice
          ? (() => {
              const sessionToken = crypto.randomUUID();
              nexoraPracticeSessions.set(sessionToken, { userUid: body.userUid, startedAt: Date.now() });
              return {
                nexoraSessionToken: sessionToken,
                selectedReplicaId: activeReplicaId,
                selectedReplicaName: activeReplicaName,
              };
            })()
          : {}),
      };
    } catch (err: any) {
      return reply
        .status(502)
        .send({ ok: false, error: err?.message || 'Failed to create Tavus conversation.' });
    }
  });

  app.post('/api/v1/tavus/conversations/:conversationId/end', async (request, reply) => {
    const tavusKey = await getTavusApiKey();
    const params = z.object({ conversationId: z.string().min(1) }).parse(request.params);
    const body = z.object({ nexoraSessionToken: z.string().optional() }).parse(request.body || {});
    const session = body.nexoraSessionToken ? nexoraPracticeSessions.get(body.nexoraSessionToken) : undefined;
    if (session) session.endedAt = Date.now();
    if (!tavusKey) {
      return reply.status(503).send({ ok: false, error: 'TAVUS_API_KEY not configured' });
    }
    try {
      await fetch(`https://tavusapi.com/v2/conversations/${encodeURIComponent(params.conversationId)}/end`, {
        method: 'POST',
        headers: { 'x-api-key': tavusKey },
        signal: AbortSignal.timeout(10000),
      }).catch(() => undefined);
      return { ok: true };
    } catch {
      return { ok: true };
    }
  });

  // ==================== LIVE AI INTERVIEW RECORDINGS (FIREBASE) ====================
  app.get('/api/v1/live-interview/recordings', async (request) => {
    const q = z.object({ userUid: z.string().min(1) }).parse(request.query);
    return {
      ok: true,
      data: platformService.listInterviewRecordings(q.userUid),
    };
  });

  app.post(
    '/api/v1/live-interview/recordings',
    { bodyLimit: 60 * 1024 * 1024 },
    async (request, reply) => {
      const body = z
        .object({
          userUid: z.string().min(1),
          interviewId: z.string().optional(),
          role: z.string().default('Live AI Interview'),
          companyName: z.string().default('Nexora AI Practice'),
          interviewType: z.string().default('Technical & Behavioral'),
          interviewProvider: z.enum(['GOOGLE_LIVE', 'NUANCE', 'TAVUS', 'EXTERNAL']).optional(),
          billingRateOverrideUsd: z.number().min(0).max(10).optional(),
          durationSeconds: z.number().min(0).default(1),
          hasVideo: z.boolean().default(false),
          mimeType: z.string().default('video/webm'),
          mediaBase64: z.string().min(10),
          transcript: z
            .array(
              z.object({
                speaker: z.enum(['ai', 'user']),
                text: z.string(),
                timestamp: z.string(),
              }),
            )
            .default([]),
          nexoraCandidateInterview: z.boolean().optional(),
          nexoraSessionToken: z.string().optional(),
        })
        .parse(request.body);
      try {
        const practiceSession = body.nexoraSessionToken
          ? nexoraPracticeSessions.get(body.nexoraSessionToken)
          : undefined;
        const isCandidatePractice = Boolean(body.nexoraCandidateInterview || body.nexoraSessionToken);
        if (isCandidatePractice && (!practiceSession || practiceSession.userUid !== body.userUid)) {
          return reply.status(403).send({ ok: false, error: 'This Nexora practice interview session is invalid or expired.' });
        }
        const billedDurationSeconds = practiceSession
          ? Math.max(1, Math.ceil(((practiceSession.endedAt || Date.now()) - practiceSession.startedAt) / 1000))
          : body.durationSeconds;
        const billingRateOverrideUsd = isCandidatePractice ? 0.5 : undefined;
        if (isCandidatePractice) {
          if (!deps.repository) throw new Error('Candidate wallet billing is unavailable.');
          const billedMinutes = Math.max(1, Math.ceil(Math.max(1, billedDurationSeconds) / 60));
          const totalCostCents = billedMinutes * 50;
          const wallet = await deps.repository.getCustomerWallet(body.userUid, body.userUid);
          if (wallet.balanceCents < totalCostCents) {
            return reply.status(402).send({
              ok: false,
              error: `This interview used ${billedMinutes} minute${billedMinutes === 1 ? '' : 's'} ($${(totalCostCents / 100).toFixed(2)}), but your wallet balance is $${wallet.balanceDollars}. Add credits to save the video and transcript.`,
            });
          }
          const result = await platformService.saveInterviewRecording({
            ...body,
            durationSeconds: billedDurationSeconds,
            billingRateOverrideUsd,
          });
          const charge = await deps.repository.deductSubmissionCredits(
            body.userUid,
            AgentType.JOB_AGENT,
            billedMinutes,
            50,
            body.userUid,
          );
          if (body.nexoraSessionToken) nexoraPracticeSessions.delete(body.nexoraSessionToken);
          return {
            ok: true,
            data: result.recording,
            invoice: null,
            candidateCharge: {
              chargedCents: charge.chargedCents,
              chargedUsd: (charge.chargedCents / 100).toFixed(2),
              billedMinutes,
              remainingBalanceDollars: charge.remainingBalanceDollars,
            },
          };
        }
        const result = await platformService.saveInterviewRecording(body);
        return { ok: true, data: result.recording, invoice: result.invoice || null };
      } catch (err: any) {
        return reply
          .status(500)
          .send({ ok: false, error: err?.message || 'Could not save interview recording' });
      }
    },
  );

  // ==================== INTERVIEWS MODULE ====================
  app.get('/api/v1/interviews', async (request) => {
    const q = z
      .object({
        userUid: z.string().min(1),
        email: z.string().optional(),
        receiptIds: z.string().optional(),
      })
      .parse(request.query);
    const receiptList = q.receiptIds ? q.receiptIds.split(',').filter(Boolean) : undefined;
    return {
      ok: true,
      data: platformService.listInterviewsForCandidate(q.userUid, q.email, receiptList),
    };
  });

  app.get('/api/v1/organisations/:id/interviews', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    return { ok: true, data: platformService.listInterviewsForOrganisation(params.id) };
  });

  app.post('/api/v1/organisations/:id/interviews', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        applicationId: z.string().optional(),
        vacancyId: z.string().optional(),
        customerId: z.string().optional(),
        userUid: z.string().min(1),
        jobTitle: z.string().min(2),
        candidateName: z.string().min(2),
        candidateEmail: z.string().email(),
        interviewDate: z.string().min(4),
        interviewTime: z.string().min(2),
        timezone: z.string().default('UTC'),
        interviewType: z.enum(['ONLINE', 'TELEPHONE', 'IN_PERSON']).default('ONLINE'),
        interviewProvider: z.enum(['GOOGLE_LIVE', 'NUANCE', 'TAVUS', 'EXTERNAL']).optional(),
        aiQuestions: z.string().optional(),
        maxRetakes: z.number().int().min(0).max(5).optional(),
        locationOrLink: z.string().optional(),
        instructions: z.string().optional(),
      })
      .parse(request.body);

    try {
      const interview = await platformService.scheduleInterview(params.id, {
        ...body,
        customerId: body.customerId || body.userUid,
      });
      return { ok: true, data: interview };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not schedule interview' });
    }
  });

  app.post('/api/v1/organisations/:id/interviews/:interviewId', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), interviewId: z.string().min(1) })
      .parse(request.params);
    const body = z.record(z.any()).parse(request.body);
    try {
      const updated = platformService.updateInterview(params.id, params.interviewId, body);
      return { ok: true, data: updated };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not update interview' });
    }
  });

  app.post('/api/v1/organisations/:id/interviews/:interviewId/ai-questions', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), interviewId: z.string().min(1) })
      .parse(request.params);
    try {
      const notes = await platformService.generateAiInterviewQuestions(params.id, params.interviewId);
      return { ok: true, data: { interviewerNotes: notes } };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not generate questions' });
    }
  });

  // ==================== EMPLOYER AI & STAFFING (PHASE 4 & 5) ====================
  app.post('/api/v1/organisations/:id/ai', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        action: z.enum(['DRAFT_JD', 'SUMMARISE_CANDIDATE', 'MATCH_CANDIDATES', 'DRAFT_MESSAGE']),
        prompt: z.string().min(3),
      })
      .parse(request.body);

    const data = await platformService.runEmployerAiAssistant({
      organisationId: params.id,
      action: body.action,
      prompt: body.prompt,
    });
    return { ok: true, data };
  });

  app.get('/api/v1/organisations/:id/placements', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    return { ok: true, data: platformService.listPlacements(params.id) };
  });

  app.post('/api/v1/organisations/:id/placements', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        vacancyId: z.string().optional(),
        customerId: z.string().min(1),
        candidateName: z.string().min(2),
        roleTitle: z.string().min(2),
        contractModel: z.enum(['DIRECT_PLACEMENT', 'CONTRACTOR_PLACEMENT', 'NEXORA_EOR_STAFFING']),
        startDate: z.string().min(4),
        hourlyRateCents: z.number().int().optional(),
        monthlySalaryCents: z.number().int().optional(),
        placementFeeCents: z.number().int().optional(),
        legalEntityArranged: z.boolean().optional(),
        taxComplianceReady: z.boolean().optional(),
        contractTerms: z.string().optional(),
      })
      .parse(request.body);
    try {
      const data = platformService.createPlacement(params.id, body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Placement creation failed' });
    }
  });

  app.post('/api/v1/organisations/:id/placements/:placementId/salary', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), placementId: z.string().min(1) })
      .parse(request.params);
    const body = z.object({ monthlyCtcUsd: z.number().min(0) }).parse(request.body);
    try {
      const data = await platformService.updatePlacementSalary(
        params.id,
        params.placementId,
        body.monthlyCtcUsd,
      );
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not update salary' });
    }
  });

  app.post('/api/v1/organisations/:id/placements/:placementId/status', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), placementId: z.string().min(1) })
      .parse(request.params);
    const body = z
      .object({ onboardingStatus: z.enum(['ONBOARDING', 'ACTIVE', 'COMPLETED', 'TERMINATED']) })
      .parse(request.body);
    try {
      const data = platformService.updatePlacementStatus(
        params.id,
        params.placementId,
        body.onboardingStatus,
      );
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not update status' });
    }
  });

  app.post('/api/v1/organisations/:id/placements/:placementId/timesheets', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), placementId: z.string().min(1) })
      .parse(request.params);
    const body = z
      .object({
        weekStarting: z.string().min(4),
        hoursWorked: z.number().min(0.5).max(168),
        attendanceLog: z.string().optional(),
      })
      .parse(request.body);
    try {
      const data = platformService.addTimesheet(params.id, params.placementId, body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Timesheet failed' });
    }
  });

  app.post('/api/v1/organisations/:id/placements/:placementId/payroll', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), placementId: z.string().min(1) })
      .parse(request.params);
    const body = z
      .object({
        periodLabel: z.string().min(2),
        grossPayCents: z.number().int().min(0),
        deductionsCents: z.number().int().min(0).default(0),
      })
      .parse(request.body);
    try {
      const data = platformService.createPayrollRecord(params.id, params.placementId, body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Payroll blocked' });
    }
  });

  // ==================== CENTRAL NOTIFICATIONS ====================
  app.get('/api/v1/notifications', async (request) => {
    const q = z
      .object({ userUid: z.string().optional(), organisationId: z.string().optional() })
      .parse(request.query ?? {});
    return { ok: true, data: platformService.listNotifications(q) };
  });

  app.post('/api/v1/notifications/:id/read', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    platformService.markNotificationRead(params.id);
    return { ok: true };
  });

  // ==================== SUPPORTING DOCUMENTS (GROUPED BY AGENT TYPE) ====================
  app.get('/api/v1/supporting-documents', async (request) => {
    const q = z
      .object({
        userUid: z.string().min(1),
        agentType: z.enum(['JOB_AGENT', 'VISA_AGENT', 'EDUCATION_AGENT', 'INVESTOR_AGENT']).optional(),
      })
      .parse(request.query);
    const docs = platformStore
      .getState()
      .supportingDocuments.filter(
        (d) => d.userUid === q.userUid && (!q.agentType || d.agentType === q.agentType),
      )
      .map((d) => {
        if (!d.downloadUrl || !d.downloadUrl.startsWith('/api/v1/documents/download/')) return d;
        const stored = d.storedFileName || decodeURIComponent(d.downloadUrl.split('/').pop() || '');
        return { ...d, downloadUrl: buildSignedDocumentDownloadUrl(stored) };
      });
    return { ok: true, data: docs };
  });

  app.post('/api/v1/supporting-documents', async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        agentType: z.enum(['JOB_AGENT', 'VISA_AGENT', 'EDUCATION_AGENT', 'INVESTOR_AGENT']),
        docType: z.string().min(1),
        label: z.string().min(1),
        fileName: z.string().min(1),
        mimeType: z.string().default('application/pdf'),
        contentBase64: z.string().min(1),
      })
      .parse(request.body);

    const safeOriginal = path.basename(body.fileName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const storedFileName = `sup_${Date.now()}_${safeOriginal}`;
    const buffer = Buffer.from(body.contentBase64, 'base64');

    const verification = await verifyUploadedDocument({
      buffer,
      mimeType: body.mimeType,
      fileName: body.fileName,
      docType: body.docType,
      label: body.label,
    });
    if (!verification.valid) {
      return reply.status(400).send({
        ok: false,
        error: verification.reason || 'Uploaded file did not pass document verification.',
      });
    }

    // Primary cloud storage: Firebase Storage
    const firebaseUrl = await uploadToFirebaseStorage(
      `documents/${storedFileName}`,
      buffer,
      body.mimeType,
    );

    // Local fast cache fallback
    const cacheDir = path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents');
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(path.join(cacheDir, storedFileName), buffer).catch(() => undefined);

    const record = {
      id: `sdoc-${crypto.randomUUID().slice(0, 10)}`,
      userUid: body.userUid,
      agentType: body.agentType,
      docType: body.docType,
      label: body.label,
      fileName: body.fileName,
      storedFileName,
      mimeType: body.mimeType,
      fileSizeBytes: buffer.length,
      downloadUrl: firebaseUrl || buildSignedDocumentDownloadUrl(storedFileName),
      createdAt: new Date().toISOString(),
    };
    const state = platformStore.getState();
    if (
      (body.docType === 'CV' && body.agentType === 'JOB_AGENT') ||
      ((body.docType === 'PITCH_DECK' || body.docType === 'BUSINESS_PLAN') &&
        body.agentType === 'INVESTOR_AGENT')
    ) {
      state.supportingDocuments = state.supportingDocuments.filter(
        (d) =>
          !(
            d.userUid === body.userUid &&
            d.agentType === body.agentType &&
            d.docType === body.docType
          ),
      );
    }
    state.supportingDocuments.unshift(record);
    platformStore.save();
    return { ok: true, data: record };
  });

  app.delete('/api/v1/supporting-documents/:id', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const q = z.object({ userUid: z.string().min(1) }).parse(request.query);
    const state = platformStore.getState();
    state.supportingDocuments = state.supportingDocuments.filter(
      (d) => !(d.id === params.id && d.userUid === q.userUid),
    );
    platformStore.save();
    return { ok: true };
  });

  app.get('/api/v1/system/email-mode', async () => {
    const cfg = await getEmailDeliveryConfig(true);
    return { ok: true, data: cfg };
  });

  app.post('/api/v1/system/email-mode', async (request) => {
    const body = z
      .object({
        mode: z.enum(['TEST', 'LIVE']).optional(),
        testRecipientEmail: z.string().email().optional(),
        isGrowMyBusinessLive: z.boolean().optional(),
      })
      .parse(request.body ?? {});
    const current = await getEmailDeliveryConfig(true);
    const cfg = await setEmailDeliveryConfig(
      body.mode ?? current.mode,
      body.testRecipientEmail ?? current.testRecipientEmail,
      body.isGrowMyBusinessLive ?? current.isGrowMyBusinessLive,
    );
    return { ok: true, data: cfg };
  });

  // ==================== AI CV SCORING & 10% MONTHLY BILLING ====================
  app.post('/api/v1/organisations/:id/applications/:applicationId/score', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), applicationId: z.string().min(1) })
      .parse(request.params);
    try {
      const data = await platformService.rescoreApplication(params.id, params.applicationId);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Scoring failed' });
    }
  });

  app.post('/api/v1/organisations/:id/applications/score-all', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const data = await platformService.rescoreAllApplications(params.id);
    return { ok: true, data };
  });

  app.get('/api/v1/organisations/:id/invoices', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    return { ok: true, data: platformService.listInvoices(params.id) };
  });

  app.post('/api/v1/organisations/:id/invoices/generate-monthly', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ billingMonth: z.string().optional() }).parse(request.body ?? {});
    try {
      const data = await platformService.generateMonthlyInvoicesForOrganisation(
        params.id,
        body.billingMonth,
      );
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Invoice generation failed' });
    }
  });

  app.post('/api/v1/organisations/:id/invoices/:invoiceId/paystack/initialize', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), invoiceId: z.string().min(1) })
      .parse(request.params);
    const body = z.object({ callbackUrl: z.string().optional() }).parse(request.body ?? {});
    try {
      const data = await platformService.initializeInvoicePaystack(
        params.id,
        params.invoiceId,
        body.callbackUrl,
      );
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Paystack init failed' });
    }
  });

  app.get('/api/v1/organisations/:id/invoices/:invoiceId/paystack/verify/:reference', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), invoiceId: z.string().min(1), reference: z.string().min(1) })
      .parse(request.params);
    try {
      const data = await platformService.verifyInvoicePaystack(
        params.id,
        params.invoiceId,
        params.reference,
      );
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Paystack verification failed' });
    }
  });

  app.post('/api/v1/organisations/:id/invoices/paystack/initialize-all', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ callbackUrl: z.string().optional() }).parse(request.body ?? {});
    try {
      const data = await platformService.initializeBulkInvoicesPaystack(params.id, body.callbackUrl);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Paystack init failed' });
    }
  });

  app.get('/api/v1/organisations/:id/invoices/paystack/verify-all/:reference', async (request, reply) => {
    const params = z
      .object({ id: z.string().min(1), reference: z.string().min(1) })
      .parse(request.params);
    try {
      const data = await platformService.verifyBulkInvoicesPaystack(params.id, params.reference);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Paystack verification failed' });
    }
  });

  // ==================== COMPANY TEAM / APP USERS ====================
  app.get('/api/v1/organisations/:id/users', async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    return { ok: true, data: platformService.listOrganisationUsers(params.id) };
  });

  app.post('/api/v1/organisations/:id/users', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        fullName: z.string().min(2),
        email: z.string().email(),
        password: z.string().min(6),
        role: z.enum(['ADMIN', 'RECRUITER', 'INTERVIEWER', 'FINANCE']).default('RECRUITER'),
      })
      .parse(request.body);
    try {
      const data = await platformService.addOrganisationUser(params.id, body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not add user' });
    }
  });

  app.post('/api/v1/organisations/:id/users/:userId', async (request, reply) => {
    const params = z.object({ id: z.string().min(1), userId: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        role: z.enum(['ADMIN', 'RECRUITER', 'INTERVIEWER', 'FINANCE']).optional(),
        status: z.enum(['ACTIVE', 'DISABLED']).optional(),
      })
      .parse(request.body);
    try {
      const data = platformService.updateOrganisationUser(params.id, params.userId, body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Could not update user' });
    }
  });

  app.delete('/api/v1/organisations/:id/users/:userId', async (request) => {
    const params = z.object({ id: z.string().min(1), userId: z.string().min(1) }).parse(request.params);
    platformService.removeOrganisationUser(params.id, params.userId);
    return { ok: true };
  });

  // Zero-touch automated monthly 10% CTC billing cycle
  if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
    const runMonthlyBilling = () =>
      runExclusiveScheduledJob('monthly-billing-cycle', 60 * 60 * 1000, async () => {
        await platformService.runAutomatedMonthlyBillingCycle();
      });
    const initialBillingTimer = setTimeout(() => void runMonthlyBilling(), 15_000);
    const monthlyBillingTimer = setInterval(() => void runMonthlyBilling(), 6 * 60 * 60 * 1000);
    initialBillingTimer.unref?.();
    monthlyBillingTimer.unref?.();
    app.addHook('onClose', async () => {
      clearTimeout(initialBillingTimer);
      clearInterval(monthlyBillingTimer);
    });
  }
}
