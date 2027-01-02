import fs from 'fs/promises';
import path from 'path';
import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { ActionCategory, AgentType, Priority, TaskStatus } from '../database/types';
import { z } from 'zod';
import { agentRegistry } from '../agents/agent.registry';
import { ApprovalService } from '../approvals/approval.service';
import { WhatsAppService } from '../channels/whatsapp/whatsapp.service';
import { whatsappAuthService } from '../channels/whatsapp/whatsapp-auth.service';
import { whatsappConciergeService } from '../channels/whatsapp/whatsapp-concierge.service';
import { whatsappInboxService } from '../channels/whatsapp/whatsapp-inbox.service';
import {
  getWhatsAppRuntimeConfig,
  setWhatsAppRuntimeConfig,
} from '../channels/whatsapp/whatsapp-config.service';
import { env } from '../config/env';
import { ConversationService } from '../core/conversation/conversation.service';
import { CustomerService } from '../core/customer/customer.service';
import { OrchestratorService } from '../core/orchestrator/orchestrator.service';
import { NexoraRepository } from '../database/repository';
import { DocumentService } from '../documents/document.service';
import {
  isAdminRequestAuthorized,
  isAuthBypassEnvironment,
  requireAdminAuth,
  requireAdminOrFirebaseAdminAuth,
  requireAuthenticated,
  requireTenantOrAdminAuth,
  verifyFirebaseIdToken,
} from '../middleware/auth.middleware';
import { verifyOrgSessionToken } from '../utils/org-session';
import { globalErrorHandler } from '../middleware/error.middleware';
import { OpenClawService } from '../openclaw/openclaw.service';
import { ProjectService } from '../projects/project.service';
import { QueueService } from '../queues/queue.service';
import { TaskService } from '../tasks/task.service';
import {
  autonomousWorkerService,
  type ReviewableTargetPromptItem,
} from '../tools/autonomous-worker.service';
import { documentGeneratorService } from '../tools/document-generator.service';
import { generateStructuredBusinessPlanWithAI } from '../tools/investor-documents.service';
import { businessGrowthService } from '../modules/business-growth/business-growth.service';
import { businessGrowthStore } from '../modules/business-growth/business-growth.store';
import pdfParse from 'pdf-parse';
import { imapMonitorService } from '../tools/imap-monitor.service';
import { autopilotService } from '../tools/autopilot.service';
import { extractCvJobProfileWithAI } from '../tools/cv-ai-matcher.service';
import { jobSearchApiService } from '../tools/job-search-api.service';
import {
  getJobSearchApiConfig,
  setJobSearchApiConfig,
} from '../tools/job-search-config.service';
import {
  getVideoAgentConfig,
  updateVideoAgentConfig,
} from '../tools/video-agent-config.service';
import {
  getAiProviderConfig,
  updateAiProviderConfig,
} from '../tools/ai-provider-config.service';
import { visaRelocationService } from '../tools/visa-relocation.service';
import { paystackService } from '../tools/paystack.service';
import { downloadFromFirebaseStorage } from '../tools/firebase-storage.service';
import { platformStore } from '../modules/platform/platform.store';
import { registerPlatformRoutes } from './platform.routes';
import { registerHireAgentRoutes } from './hire-agent.routes';
import { registerLiveInterviewWebSocket } from './live-interview.ws';
import { registerPitchRoomRoutes } from './pitch-room.routes';
import { registerVapiRoutes } from './vapi.routes';
import { registerClientEmailRoutes } from './client-email.routes';
import { logger } from '../utils/logger';
import { runExclusiveScheduledJob } from '../utils/scheduler-lock';
import {
  buildSignedScreenshotUrl,
  verifySignedAssetToken,
} from '../utils/signed-url';


function attachSignedScreenshotUrls<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => attachSignedScreenshotUrls(item)) as unknown as T;
  }
  if (!value || typeof value !== 'object') return value;
  const obj = value as Record<string, any>;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = attachSignedScreenshotUrls(v);
  }
  if (
    out.formProof &&
    typeof out.formProof === 'object' &&
    out.formProof.screenshotFileName &&
    !out.formProof.screenshotUrl
  ) {
    out.formProof = {
      ...out.formProof,
      screenshotUrl: buildSignedScreenshotUrl(String(out.formProof.screenshotFileName)),
    };
  }
  return out as T;
}

export interface ApiServerDependencies {
  repository: NexoraRepository;
  whatsappService: WhatsAppService;
  openclawService: OpenClawService;
  customerService: CustomerService;
  conversationService: ConversationService;
  projectService: ProjectService;
  taskService: TaskService;
  approvalService: ApprovalService;
  documentService: DocumentService;
  queueService: QueueService;
  orchestratorService: OrchestratorService;
}

const CustomerIdParamSchema = z.object({
  customerId: z.string().min(1),
});

const SendWhatsAppSchema = z.object({
  recipient: z.string().min(5),
  text: z.string().min(1).max(4096),
});

const CreateProjectSchema = z.object({
  title: z.string().min(3).max(200),
  objective: z.string().min(3).max(1000),
  description: z.string().min(3).max(2000),
  assignedSpecialist: z.nativeEnum(AgentType),
  targetCountry: z.string().optional(),
  priority: z.nativeEnum(Priority).optional(),
});

const UpdateTaskStatusSchema = z.object({
  status: z.nativeEnum(TaskStatus),
  resultPayload: z.record(z.unknown()).optional(),
  errorMessage: z.string().optional(),
});

const CreateApprovalSchema = z.object({
  projectId: z.string().optional(),
  taskId: z.string().optional(),
  actionCategory: z.nativeEnum(ActionCategory),
  title: z.string().min(3).max(200),
  description: z.string().min(3).max(2000),
  actionPayload: z.record(z.unknown()),
});

const RespondApprovalSchema = z.object({
  reply: z.string().min(1).max(500),
});

const UploadDocumentJsonSchema = z.object({
  projectId: z.string().optional(),
  originalFileName: z.string().min(1).max(255),
  mimeType: z.string().min(3).max(120),
  contentBase64: z.string().min(1),
});

export async function buildApiServer(deps: ApiServerDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    connectionTimeout: 600_000,
    keepAliveTimeout: 600_000,
    requestTimeout: 600_000,
    bodyLimit: 25 * 1024 * 1024,
  });

  app.setErrorHandler(globalErrorHandler);

  // Preserve the exact raw request bytes for HMAC webhook verification before JSON parsing.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (request, body, done) => {
    const raw = Buffer.isBuffer(body) ? body.toString('utf8') : String(body ?? '');
    (request as any).rawBody = raw;
    if (!raw.trim()) {
      return done(null, {});
    }
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    xFrameOptions: false,
  });
  const corsAllowlist = env.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const publicWebOrigin = (() => {
    try {
      return new URL(process.env.PUBLIC_WEB_URL || '').origin;
    } catch {
      return '';
    }
  })();
  if (publicWebOrigin) corsAllowlist.push(publicWebOrigin);
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      const normalized = origin.replace(/\/+$/, '');
      if (corsAllowlist.length > 0) return cb(null, corsAllowlist.includes(normalized));
      // Development and test environments remain permissive; production requires an explicit allowlist.
      return cb(null, env.NODE_ENV !== 'production');
    },
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-admin-api-key',
      'x-org-session',
      'x-tenant-customer-id',
      'x-vapi-secret',
      'x-hub-signature-256',
      'x-paystack-signature',
    ],
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  await app.register(rateLimit, {
    max: env.API_RATE_LIMIT_MAX,
    timeWindow: env.API_RATE_LIMIT_WINDOW_MS,
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  app.addHook('onResponse', async (request, reply) => {
    logger.info(
      {
        requestId: request.id,
        method: request.method,
        path: (request.url || '').split('?')[0],
        statusCode: reply.statusCode,
        durationMs: reply.elapsedTime,
      },
      'HTTP request completed',
    );
  });

  // Global API authentication guard (production/development; tests retain deterministic bypass).
  // Public marketing/portal endpoints and HMAC/signed webhooks are explicitly allowlisted.
  app.addHook('onRequest', async (request, reply) => {
    if (isAuthBypassEnvironment()) return;
    if (request.method.toUpperCase() === 'OPTIONS') return;
    const pathOnly = (request.url || '').split('?')[0];
    if (!pathOnly.startsWith('/api/')) return;

    if (isAdminRequestAuthorized(request)) return;

    const method = request.method.toUpperCase();
    const isPublic =
      pathOnly === '/api/v1/health' ||
      pathOnly.startsWith('/api/v1/public/') ||
      (method === 'GET' &&
        (pathOnly === '/api/v1/pricing' ||
          pathOnly === '/api/v1/agents' ||
          pathOnly === '/api/v1/payments/paystack/packages' ||
          pathOnly === '/api/v1/hire-agent/config' ||
          pathOnly === '/api/v1/hire-agent/faces' ||
          pathOnly === '/api/v1/hire-agent/voices' ||
          pathOnly === '/api/v1/email/preview' ||
          pathOnly === '/api/v1/vapi/health' ||
          pathOnly === '/api/vapi/health' ||
          pathOnly.startsWith('/api/v1/hire-agent/media/') ||
          pathOnly.startsWith('/api/v1/sales-room/') ||
          /^\/api\/v1\/pitch-rooms\/donations\/verify\/[^/]+$/.test(pathOnly) ||
          (/^\/api\/v1\/pitch-rooms\/[^/]+$/.test(pathOnly) &&
            pathOnly !== '/api/v1/pitch-rooms/mine'))) ||
      (method === 'POST' &&
        (pathOnly === '/api/v1/whatsapp/webhook' ||
          pathOnly === '/api/v1/payments/paystack/webhook' ||
          pathOnly === '/api/v1/vapi/tools' ||
          pathOnly === '/api/vapi/tools' ||
          pathOnly === '/api/v1/vapi/users/phone' ||
          pathOnly === '/api/vapi/users/phone' ||
          pathOnly === '/api/v1/vapi/webhook' ||
          pathOnly === '/api/vapi/webhook' ||
          pathOnly === '/api/v1/hire-agent/webhooks/tavus' ||
          pathOnly === '/api/v1/organisations/register' ||
          pathOnly === '/api/v1/organisations/login' ||
          /^\/api\/v1\/vacancies\/[^/]+\/apply$/.test(pathOnly) ||
          /^\/api\/v1\/pitch-rooms\/[^/]+\/(telemetry|ask|nda|tavus\/start|tavus\/end|donate)$/.test(pathOnly) ||
          pathOnly.startsWith('/api/v1/sales-room/'))) ||
      (method === 'GET' &&
        (pathOnly === '/api/v1/whatsapp/webhook' ||
          /^\/api\/v1\/organisations\/[^/]+\/(verify|resend-verification)$/.test(pathOnly) ||
          /^\/api\/v1\/email-sender\/oauth\/(google|microsoft)\/(start|callback)$/.test(pathOnly) ||
          /^\/api\/v1\/(documents\/download|screenshots)\/[^/]+$/.test(pathOnly))) ||
      (method === 'POST' &&
        (/^\/api\/v1\/organisations\/[^/]+\/(verify|resend-verification)$/.test(pathOnly) ||
          /^\/api\/v1\/(documents\/download|screenshots)\/[^/]+$/.test(pathOnly)));

    if (isPublic) return;

    // Organisation portal session token (signed) scoped to the organisation id in the URL.
    const orgMatch = pathOnly.match(/^\/api\/v1\/organisations\/([^/]+)/);
    if (orgMatch && !['register', 'login'].includes(orgMatch[1])) {
      const orgId = decodeURIComponent(orgMatch[1]);
      const session = verifyOrgSessionToken(
        String(request.headers['x-org-session'] || ''),
      );
      if (session && session.orgId === orgId) return;
    }

    const authHeader = request.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!bearer || bearer.split('.').length !== 3) {
      return reply.status(401).send({
        ok: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
      });
    }
    const account = await verifyFirebaseIdToken(bearer);
    if (!account) {
      return reply.status(401).send({
        ok: false,
        error: { code: 'UNAUTHORIZED', message: 'Invalid or expired Firebase ID token' },
      });
    }
    (request as any).firebaseAccount = account;
  });

  // For ordinary signed-in users, any supplied userUid must be their own uid.
  app.addHook('preHandler', async (request, reply) => {
    if (isAuthBypassEnvironment()) return;
    if (request.method.toUpperCase() === 'OPTIONS') return;
    const account = (request as any).firebaseAccount as { uid?: string } | undefined;
    if (!account?.uid) return;
    const pathOnly = (request.url || '').split('?')[0];
    if (pathOnly.startsWith('/api/v1/organisations/') || pathOnly.startsWith('/api/v1/public/')) {
      return;
    }
    const supplied: string[] = [];
    const query = request.query as Record<string, unknown> | undefined;
    if (query && typeof query.userUid === 'string' && query.userUid) supplied.push(query.userUid);
    const body = request.body as Record<string, unknown> | undefined;
    if (body && typeof body.userUid === 'string' && body.userUid) supplied.push(body.userUid);
    if (supplied.some((uid) => uid !== 'guest-user' && uid !== account.uid)) {
      return reply.status(403).send({
        ok: false,
        error: { code: 'FORBIDDEN', message: 'userUid does not match the authenticated user' },
      });
    }
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Nexora AI – Multi-Tenant WhatsApp AI Workforce API',
        description:
          'REST API for customer management, persistent projects, tasks, approvals, encrypted documents, Nexora AI execution monitoring, and WhatsApp gateway status.',
        version: '1.0.0',
      },
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
  });

  // 1. Health Check Endpoints
  app.get('/api/v1/health', async () => {
    const waStatus = deps.whatsappService.getStatus();
    const queueMetrics = deps.queueService.getQueueMetrics();
    return {
      ok: true,
      service: 'nexora-ai',
      timestamp: new Date().toISOString(),
      whatsapp: {
        provider: deps.whatsappService.getProviderName(),
        status: waStatus.status,
      },
      queues: queueMetrics,
    };
  });

  // 2. WhatsApp Connection Status & Outbound Messaging
  app.get('/api/v1/whatsapp/status', { preHandler: [requireAdminAuth] }, async () => {
    return {
      ok: true,
      data: deps.whatsappService.getStatus(),
    };
  });

  app.post('/api/v1/whatsapp/send', { preHandler: [requireAdminAuth] }, async (request) => {
    const body = SendWhatsAppSchema.parse(request.body);
    const receipt = await deps.whatsappService.sendText(body.recipient, body.text, undefined, 'ADMIN');
    return {
      ok: true,
      data: receipt,
    };
  });

  // 2a-inbox. Hidden Admin WhatsApp Inbox Console Endpoints (/admin-whatsapp)
  app.get(
    '/api/v1/admin/whatsapp/threads',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async () => {
      const threads = await whatsappInboxService.listThreads();
      const runtimeCfg = await getWhatsAppRuntimeConfig().catch(() => null);
      return {
        ok: true,
        data: {
          threads,
          businessNumber: runtimeCfg?.liveBusinessNumber || '+27 10 510 2699',
          whatsappStatus: deps.whatsappService.getStatus(),
        },
      };
    },
  );

  app.get(
    '/api/v1/admin/whatsapp/threads/:phoneDigits/messages',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async (request) => {
      const { phoneDigits } = z.object({ phoneDigits: z.string().min(5) }).parse(request.params);
      const query = z
        .object({
          limit: z.coerce.number().int().min(10).max(300).optional(),
          markRead: z.string().optional(),
        })
        .parse(request.query ?? {});
      const markRead = query.markRead !== 'false';
      const result = await whatsappInboxService.getThreadMessages(
        phoneDigits,
        query.limit ?? 150,
        markRead,
      );
      return {
        ok: true,
        data: result,
      };
    },
  );

  app.post(
    '/api/v1/admin/whatsapp/threads/:phoneDigits/send',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async (request) => {
      const { phoneDigits } = z.object({ phoneDigits: z.string().min(5) }).parse(request.params);
      const body = z
        .object({
          text: z.string().min(1).max(4096),
          pauseAi: z.boolean().optional(),
        })
        .parse(request.body ?? {});

      if (typeof body.pauseAi === 'boolean') {
        await whatsappInboxService.setAiPaused(phoneDigits, body.pauseAi);
      }

      const receipt = await deps.whatsappService.sendText(
        phoneDigits,
        body.text,
        undefined,
        'ADMIN',
      );
      const updated = await whatsappInboxService.getThreadMessages(phoneDigits, 150, true);
      return {
        ok: true,
        data: {
          receipt,
          thread: updated.thread,
          latestMessage: updated.messages[updated.messages.length - 1] ?? null,
        },
      };
    },
  );

  app.patch(
    '/api/v1/admin/whatsapp/threads/:phoneDigits/ai-mode',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async (request) => {
      const { phoneDigits } = z.object({ phoneDigits: z.string().min(5) }).parse(request.params);
      const body = z.object({ aiPaused: z.boolean() }).parse(request.body ?? {});
      const thread = await whatsappInboxService.setAiPaused(phoneDigits, body.aiPaused);
      return {
        ok: true,
        data: { thread },
      };
    },
  );

  // Firebase-backed Job Search API config (`nexora_system_config/job-search-api`)
  app.get(
    '/api/v1/admin/job-search-api-config',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async () => {
      const cfg = await getJobSearchApiConfig(true);
      const mask = (v: string) => (v ? `${v.slice(0, 4)}***${v.slice(-4)} (set)` : '');
      return {
        ok: true,
        data: {
          hasSerpApiKey: Boolean(cfg.serpApiKey),
          hasRapidApiKey: Boolean(cfg.rapidApiKey),
          hasAdzunaCredentials: Boolean(cfg.adzunaAppId && cfg.adzunaAppKey),
          hasJoobleApiKey: Boolean(cfg.joobleApiKey),
          hasIndeedPublisherId: Boolean(cfg.indeedPublisherId),
          serpApiKeyPreview: mask(cfg.serpApiKey),
          rapidApiKeyPreview: mask(cfg.rapidApiKey),
          adzunaAppIdPreview: mask(cfg.adzunaAppId),
          joobleApiKeyPreview: mask(cfg.joobleApiKey),
          indeedPublisherIdPreview: mask(cfg.indeedPublisherId),
          enableSerpApi: cfg.enableSerpApi,
          enableSerpApiIndeedQuery: cfg.enableSerpApiIndeedQuery,
          enableJSearch: cfg.enableJSearch,
          enableAdzuna: cfg.enableAdzuna,
          enableJooble: cfg.enableJooble,
          enableLinkedInGuest: cfg.enableLinkedInGuest,
          updatedAt: cfg.updatedAt,
        },
      };
    },
  );

  app.patch(
    '/api/v1/admin/job-search-api-config',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async (request) => {
      const body = z
        .object({
          serpApiKey: z.string().optional(),
          rapidApiKey: z.string().optional(),
          adzunaAppId: z.string().optional(),
          adzunaAppKey: z.string().optional(),
          joobleApiKey: z.string().optional(),
          indeedPublisherId: z.string().optional(),
          enableSerpApi: z.boolean().optional(),
          enableSerpApiIndeedQuery: z.boolean().optional(),
          enableJSearch: z.boolean().optional(),
          enableAdzuna: z.boolean().optional(),
          enableJooble: z.boolean().optional(),
          enableLinkedInGuest: z.boolean().optional(),
        })
        .parse(request.body ?? {});
      const updated = await setJobSearchApiConfig(body);
      return {
        ok: true,
        data: {
          hasSerpApiKey: Boolean(updated.serpApiKey),
          hasRapidApiKey: Boolean(updated.rapidApiKey),
          hasAdzunaCredentials: Boolean(updated.adzunaAppId && updated.adzunaAppKey),
          hasJoobleApiKey: Boolean(updated.joobleApiKey),
          hasIndeedPublisherId: Boolean(updated.indeedPublisherId),
          enableSerpApi: updated.enableSerpApi,
          enableSerpApiIndeedQuery: updated.enableSerpApiIndeedQuery,
          enableJSearch: updated.enableJSearch,
          enableAdzuna: updated.enableAdzuna,
          enableJooble: updated.enableJooble,
          enableLinkedInGuest: updated.enableLinkedInGuest,
          updatedAt: updated.updatedAt,
        },
      };
    },
  );

  // 2a-config. Firebase-backed AI Provider routing (`nexora_system_config/ai_providers`)
  app.get(
    '/api/v1/admin/ai-provider-config',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async () => {
      const cfg = await getAiProviderConfig(true);
      const mask = (v: string) => (v ? `${v.slice(0, 4)}***${v.slice(-4)} (set)` : '');
      return {
        ok: true,
        data: {
          defaultProvider: cfg.defaultProvider,
          paidUsersProvider: cfg.paidUsersProvider,
          freeUsersProvider: cfg.freeUsersProvider,
          hasGeminiApiKey: Boolean(cfg.geminiApiKey),
          hasNvidiaApiKey: Boolean(cfg.nvidiaApiKey),
          geminiApiKeyPreview: mask(cfg.geminiApiKey),
          nvidiaApiKeyPreview: mask(cfg.nvidiaApiKey),
          updatedAt: cfg.updatedAt,
        },
      };
    },
  );

  app.patch(
    '/api/v1/admin/ai-provider-config',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async (request) => {
      const body = z
        .object({
          defaultProvider: z.enum(['gemini', 'nvidia']).optional(),
          paidUsersProvider: z.enum(['gemini', 'nvidia']).optional(),
          freeUsersProvider: z.enum(['gemini', 'nvidia']).optional(),
          geminiApiKey: z.string().optional(),
          nvidiaApiKey: z.string().optional(),
        })
        .parse(request.body ?? {});

      const updated = await updateAiProviderConfig(body);
      return {
        ok: true,
        data: {
          defaultProvider: updated.defaultProvider,
          paidUsersProvider: updated.paidUsersProvider,
          freeUsersProvider: updated.freeUsersProvider,
          hasGeminiApiKey: Boolean(updated.geminiApiKey),
          hasNvidiaApiKey: Boolean(updated.nvidiaApiKey),
          updatedAt: updated.updatedAt,
        },
      };
    },
  );

  // 2a-config. Firebase-backed Video Agent API keys (`nexora_system_config/video_agents`)
  app.get(
    '/api/v1/admin/video-agent-api-config',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async () => {
      const cfg = await getVideoAgentConfig(true);
      const mask = (v: string) => (v ? `${v.slice(0, 4)}***${v.slice(-4)} (set)` : '');
      return {
        ok: true,
        data: {
          hasTavusApiKey: Boolean(cfg.tavusApiKey),
          hasNuanceApiKey: Boolean(cfg.nuanceApiKey),
          tavusApiKeyPreview: mask(cfg.tavusApiKey),
          nuanceApiKeyPreview: mask(cfg.nuanceApiKey),
          nuanceApiUrl: cfg.nuanceApiUrl,
          updatedAt: cfg.updatedAt,
        },
      };
    },
  );

  app.patch(
    '/api/v1/admin/video-agent-api-config',
    { preHandler: [requireAdminOrFirebaseAdminAuth] },
    async (request) => {
      const body = z
        .object({
          tavusApiKey: z.string().optional(),
          nuanceApiKey: z.string().optional(),
          nuanceApiUrl: z.string().optional(),
        })
        .parse(request.body ?? {});

      const updated = await updateVideoAgentConfig(body);
      return {
        ok: true,
        data: {
          hasTavusApiKey: Boolean(updated.tavusApiKey),
          hasNuanceApiKey: Boolean(updated.nuanceApiKey),
          nuanceApiUrl: updated.nuanceApiUrl,
          updatedAt: updated.updatedAt,
        },
      };
    },
  );

  // 2a-config. Firebase-backed WhatsApp Development vs LIVE switch (`nexora_system_config/whatsapp`)
  app.get('/api/v1/whatsapp/config', { preHandler: [requireAdminOrFirebaseAdminAuth] }, async () => {
    const cfg = await getWhatsAppRuntimeConfig(true);
    return {
      ok: true,
      data: {
        ...cfg,
        activeMode: cfg.whatsAppInDev ? 'DEVELOPMENT' : 'LIVE',
      },
    };
  });

  app.patch('/api/v1/whatsapp/config', { preHandler: [requireAdminOrFirebaseAdminAuth] }, async (request) => {
    const body = z
      .object({
        whatsAppInDev: z.boolean().optional(),
        livePhoneNumberId: z.string().min(5).optional(),
        liveBusinessNumber: z.string().min(5).optional(),
        devPhoneNumberId: z.string().min(5).optional(),
        devBusinessNumber: z.string().min(5).optional(),
        devAllowedPhones: z.array(z.string()).optional(),
        devNoticeMessage: z.string().min(5).max(800).optional(),
      })
      .parse(request.body ?? {});
    const updated = await setWhatsAppRuntimeConfig(body);
    return {
      ok: true,
      data: {
        ...updated,
        activeMode: updated.whatsAppInDev ? 'DEVELOPMENT' : 'LIVE',
      },
    };
  });

  // 2a. Official Meta WhatsApp Cloud API Webhook (Verification Handshake + Live Message Receiver)
  app.get('/api/v1/whatsapp/webhook', async (request, reply) => {
    const q = (request.query ?? {}) as Record<string, string | undefined>;
    const challenge = deps.whatsappService.verifyMetaWebhookChallenge(
      q['hub.mode'],
      q['hub.verify_token'],
      q['hub.challenge'],
    );
    if (challenge) {
      return reply.status(200).type('text/plain').send(challenge);
    }
    return reply.status(403).send({ ok: false, error: 'Meta WhatsApp webhook verification failed' });
  });

  app.post('/api/v1/whatsapp/webhook', async (request, reply) => {
    const sig = request.headers['x-hub-signature-256'] as string | undefined;
    const rawBody = (request as any).rawBody ?? JSON.stringify(request.body ?? {});
    if (!deps.whatsappService.verifyMetaWebhookSignature(rawBody, sig)) {
      return reply.status(401).send({ ok: false, error: 'Invalid Meta webhook signature' });
    }

    const payload = (request.body ?? {}) as Record<string, any>;
    // Acknowledge immediately to Meta (<1s) while agents execute cleanly in the background
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
      const stats = await deps.whatsappService.ingestMetaWebhook(payload);
      return reply.status(200).send({ ok: true, ...stats });
    }

    void deps.whatsappService.ingestMetaWebhook(payload).catch((err) => {
      logger.error({ err }, 'Unhandled error processing Meta WhatsApp webhook event');
    });
    return reply.status(200).send({ ok: true });
  });

  // 2b. WhatsApp Account Linking & Web <-> WhatsApp Sync Endpoints
  app.get('/api/v1/whatsapp/link/status', { preHandler: [requireAuthenticated] }, async (request) => {
    const q = z.object({ userUid: z.string().min(1) }).parse(request.query ?? {});
    const link = whatsappAuthService.findLinkByUserUid(q.userUid);
    const waStatus = deps.whatsappService.getStatus();
    const businessNumber = waStatus.connectedNumber || process.env.WHATSAPP_BUSINESS_NUMBER || '';
    const maskedPhone = link?.phoneE164
      ? `${link.phoneE164.slice(0, 4)}••••${link.phoneE164.slice(-4)}`
      : undefined;
    return {
      ok: true,
      data: {
        linked: Boolean(link),
        phoneMasked: maskedPhone,
        phoneE164: link?.phoneE164,
        email: link?.email,
        linkedAt: link?.linkedAt,
        businessNumber,
        gatewayStatus: waStatus.status,
      },
    };
  });

  app.post('/api/v1/whatsapp/link/create-code', { preHandler: [requireAuthenticated] }, async (request) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        email: z.string().optional(),
        displayName: z.string().optional(),
      })
      .parse(request.body ?? {});
    const waStatus = deps.whatsappService.getStatus();
    const created = whatsappAuthService.createWebLinkCode({
      userUid: body.userUid,
      email: body.email,
      displayName: body.displayName,
      businessNumber: waStatus.connectedNumber || process.env.WHATSAPP_BUSINESS_NUMBER || '',
    });
    return {
      ok: true,
      data: {
        ...created,
        businessNumber: waStatus.connectedNumber || process.env.WHATSAPP_BUSINESS_NUMBER || '',
        gatewayStatus: waStatus.status,
      },
    };
  });

  app.post('/api/v1/whatsapp/link/complete', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const body = z
      .object({
        token: z.string().min(6),
        userUid: z.string().min(1),
        email: z.string().optional(),
        displayName: z.string().optional(),
      })
      .parse(request.body ?? {});
    const res = whatsappAuthService.completeMagicLoginLink(body);
    if (!res.ok) {
      return reply.status(400).send({ ok: false, error: res.error });
    }

    // Proactively push a sleek Welcome Back interactive card showing synced CVs, docs, tasks & 1-tap buttons!
    try {
      const waStatus = deps.whatsappService.getStatus();
      if (waStatus.status === 'CONNECTED' && res.identity.phoneDigits) {
        const custResolved = await deps.repository.findOrCreateCustomerByWhatsApp({
          whatsappNumber: res.identity.phoneE164,
          whatsappJid: `${res.identity.phoneDigits}@s.whatsapp.net`,
          displayName: res.identity.displayName,
        });
        const welcomeCard = await whatsappConciergeService.buildAccountSyncedWelcomeCard({
          identity: res.identity,
          customerId: custResolved.customer.id,
          repository: deps.repository,
          headerTitle: 'Welcome to Nexora AI',
          headline: '*Your Details*',
        });
        await deps.whatsappService.sendInteractive(
          `${res.identity.phoneDigits}@s.whatsapp.net`,
          welcomeCard,
        );
      }
    } catch {
      // Non-fatal if WhatsApp socket is currently offline
    }

    return {
      ok: true,
      data: {
        linked: true,
        phoneE164: res.identity.phoneE164,
        userUid: res.identity.userUid,
        email: res.identity.email,
      },
    };
  });

  app.delete('/api/v1/whatsapp/link', { preHandler: [requireAuthenticated] }, async (request) => {
    const q = z.object({ userUid: z.string().min(1) }).parse(request.query ?? {});
    const unlinked = whatsappAuthService.unlinkPhoneForUser(q.userUid);
    return { ok: true, data: { unlinked } };
  });

  // 3. Customer Management Endpoints
  app.get('/api/v1/customers', { preHandler: [requireAdminAuth] }, async () => {
    const customers = await deps.customerService.listCustomers();
    return {
      ok: true,
      data: customers,
    };
  });

  app.get(
    '/api/v1/customers/:customerId/profile',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const profile = await deps.customerService.getProfileForTenant(customerId, customerId);
      return {
        ok: true,
        data: profile,
      };
    },
  );

  // 4. Conversation Management Endpoints
  app.get(
    '/api/v1/customers/:customerId/conversations/active',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const conversation = await deps.conversationService.getOrCreateActiveConversation(
        customerId,
      );
      const messages = await deps.repository.listConversationMessages(
        customerId,
        conversation.id,
        50,
      );
      return {
        ok: true,
        data: {
          conversation,
          messages,
        },
      };
    },
  );

  // 5. Project Management Endpoints
  app.get(
    '/api/v1/customers/:customerId/projects',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const projects = await deps.projectService.listCustomerProjects(customerId);
      return {
        ok: true,
        data: projects,
      };
    },
  );

  app.post(
    '/api/v1/customers/:customerId/projects',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request, reply) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const body = CreateProjectSchema.parse(request.body);
      const created = await deps.projectService.createGoalProject({
        customerId,
        ...body,
      });
      return reply.status(201).send({
        ok: true,
        data: created,
      });
    },
  );

  app.get(
    '/api/v1/customers/:customerId/projects/:projectId',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const params = z
        .object({ customerId: z.string().min(1), projectId: z.string().min(1) })
        .parse(request.params);
      const project = await deps.projectService.getProject(params.customerId, params.projectId);
      return {
        ok: true,
        data: project,
      };
    },
  );

  // 6. Task Management Endpoints
  app.get(
    '/api/v1/customers/:customerId/tasks',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const query = z.object({ projectId: z.string().optional() }).parse(request.query ?? {});
      const tasks = await deps.taskService.listTasksForCustomer(customerId, query.projectId);
      return {
        ok: true,
        data: tasks,
      };
    },
  );

  app.patch(
    '/api/v1/customers/:customerId/tasks/:taskId/status',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const params = z
        .object({ customerId: z.string().min(1), taskId: z.string().min(1) })
        .parse(request.params);
      const body = UpdateTaskStatusSchema.parse(request.body);
      const updated = await deps.taskService.markTaskStatus(
        params.customerId,
        params.taskId,
        body.status,
        body.resultPayload,
        body.errorMessage,
      );
      return {
        ok: true,
        data: updated,
      };
    },
  );

  // 7. Approval Management Endpoints
  app.get(
    '/api/v1/customers/:customerId/approvals',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const approvals = await deps.approvalService.listPendingApprovals(customerId);
      return {
        ok: true,
        data: approvals,
      };
    },
  );

  app.post(
    '/api/v1/customers/:customerId/approvals',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request, reply) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const body = CreateApprovalSchema.parse(request.body);
      const created = await deps.approvalService.requestCustomerApproval({
        customerId,
        ...body,
      });
      return reply.status(201).send({
        ok: true,
        data: created,
      });
    },
  );

  app.post(
    '/api/v1/customers/:customerId/approvals/:approvalId/respond',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const params = z
        .object({ customerId: z.string().min(1), approvalId: z.string().min(1) })
        .parse(request.params);
      const body = RespondApprovalSchema.parse(request.body);
      const result = await deps.approvalService.processCustomerApprovalReply({
        customerId: params.customerId,
        approvalId: params.approvalId,
        rawReply: body.reply,
      });
      return {
        ok: true,
        data: result,
      };
    },
  );

  // 8. Document Management Endpoints
  app.get(
    '/api/v1/customers/:customerId/documents',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const docs = await deps.documentService.listCustomerDocuments(customerId);
      return {
        ok: true,
        data: docs,
      };
    },
  );

  app.post(
    '/api/v1/customers/:customerId/documents',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request, reply) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const body = UploadDocumentJsonSchema.parse(request.body);
      const buffer = Buffer.from(body.contentBase64, 'base64');
      const stored = await deps.documentService.processAndStoreDocument({
        customerId,
        projectId: body.projectId,
        originalFileName: body.originalFileName,
        mimeType: body.mimeType,
        buffer,
      });
      return reply.status(201).send({
        ok: true,
        data: stored,
      });
    },
  );

  app.get(
    '/api/v1/customers/:customerId/documents/:documentId/download',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const params = z
        .object({ customerId: z.string().min(1), documentId: z.string().min(1) })
        .parse(request.params);
      const { document, plaintextBuffer } =
        await deps.documentService.getDecryptedDocumentForTenant(
          params.customerId,
          params.documentId,
        );
      return {
        ok: true,
        data: {
          document,
          contentBase64: plaintextBuffer.toString('base64'),
        },
      };
    },
  );

  // 9. Agent Execution Monitoring Endpoints
  app.get('/api/v1/executions', { preHandler: [requireAdminAuth] }, async () => {
    const executions = await deps.repository.listAgentExecutions();
    return {
      ok: true,
      data: executions,
    };
  });

  app.get(
    '/api/v1/customers/:customerId/executions',
    { preHandler: [requireTenantOrAdminAuth] },
    async (request) => {
      const { customerId } = CustomerIdParamSchema.parse(request.params);
      const executions = await deps.repository.listAgentExecutions(customerId);
      return {
        ok: true,
        data: executions,
      };
    },
  );

  // 10. System Administration Endpoints
  app.get('/api/v1/admin/overview', { preHandler: [requireAdminAuth] }, async () => {
    const customers = await deps.customerService.listCustomers();
    const executions = await deps.repository.listAgentExecutions(undefined, 100);
    const agents = agentRegistry.listAgents().map((a) => ({
      agentType: a.agentType,
      name: a.name,
      openclawAgentId: a.openclawAgentId,
      description: a.description,
      allowedTools: a.allowedTools,
      restrictedActions: a.restrictedActions,
    }));

    return {
      ok: true,
      data: {
        customerCount: customers.length,
        recentExecutionsCount: executions.length,
        whatsapp: deps.whatsappService.getStatus(),
        queues: deps.queueService.getQueueMetrics(),
        registeredAgents: agents,
      },
    };
  });

  app.get('/api/v1/admin/audit-logs', { preHandler: [requireAdminAuth] }, async (request) => {
    const query = z.object({ customerId: z.string().optional() }).parse(request.query ?? {});
    const logs = await deps.repository.listAuditLogs(query.customerId);
    return {
      ok: true,
      data: logs,
    };
  });

  // 11. Interactive React Web Console & OpenClaw Direct Bridge Endpoints
  const WebChatMessageSchema = z.object({
    userUid: z.string().optional(),
    phoneNumber: z.string().min(5).default('+447700900777'),
    conversationId: z.string().optional(),
    agentType: z.string().optional(),
    maxSubmissions: z.number().int().min(1).max(100).optional(),
    submissionMode: z.enum(['EMAIL_ONLY', 'FORM_ONLY', 'BOTH']).optional(),
    reviewBeforeSubmit: z.boolean().optional(),
    agentCall: z.boolean().optional(),
    costPerSubmissionCents: z.number().int().min(0).max(50000).optional(),
    deepThink: z.boolean().optional(),
    displayName: z.string().optional(),
    customerName: z.string().optional(),
    userEmail: z.string().optional(),
    text: z.string().optional(),
    message: z.string().optional(),
    attachment: z
      .object({
        fileName: z.string().min(1),
        mimeType: z.string().min(3),
        contentBase64: z.string().min(1),
      })
      .optional(),
    attachments: z
      .array(
        z.object({
          fileName: z.string().min(1),
          mimeType: z.string().min(3),
          contentBase64: z.string().min(1),
        }),
      )
      .optional(),
    attachedDocumentFileNames: z.array(z.string().min(1)).optional(),
    investorAttachDocs: z
      .object({
        includePitchDeck: z.boolean().default(true),
        includeBusinessPlan: z.boolean().default(false),
        includeOtherInvestorDocs: z.boolean().default(false),
        includePitchRoom: z.boolean().default(true),
        skipConflictingVcs: z.boolean().default(true),
      })
      .optional(),
    jobAttachPolicy: z
      .object({
        includeNexoraInterview: z.boolean().default(false),
        includeAssessmentTranscript: z.boolean().default(false),
        assignmentTranscriptId: z.string().optional(),
      })
      .optional(),
  });

    const handleWebChatMessage = async (request: any) => {
      const body = WebChatMessageSchema.parse(request.body);
      const baseDigits = body.phoneNumber.replace(/[^\d]/g, '') || '447700900777';
      // Isolate each UI conversation into its own clean session/project context
      const convDigits = body.conversationId
        ? body.conversationId.replace(/[^\d]/g, '').slice(-8)
        : '';
      const digits = convDigits ? `${baseDigits.slice(0, 7)}${convDigits}` : baseDigits;
      const senderJid = `${digits}@s.whatsapp.net`;
      const resolvedDisplayName = body.displayName || body.customerName || 'Web Console User';
      let resolvedText = body.text || body.message || '';
      const wantsDocDraftForProject = /\b(?:create|draft|build|generate|make|prepare|write)\b.{0,45}\b(?:pitch\s*deck|business\s*plan|proposal|dossier|sop|motivation\s*letter|cv|resume)\b/i.test(resolvedText);
      const isAgentCallBrowseRequest =
        body.agentCall === true &&
        !wantsDocDraftForProject &&
        /\b(?:jobs?|roles?|vacanc(?:y|ies)|companies|company|employers?|positions?|opportunit(?:y|ies)|careers?|employment|openings?|hiring|recruit(?:ers?|ing)?)\b/i.test(
          resolvedText,
        );

      const allUploads = [
        ...(body.attachments ?? []),
        ...(body.attachment ? [body.attachment] : []),
      ];

      let media = undefined;
      let messageType: 'TEXT' | 'PDF' | 'DOCUMENT' | 'IMAGE' | 'VOICE_NOTE' = 'TEXT';

      if (allUploads.length > 0) {
        const { customer } = await deps.customerService.resolveCustomerFromWhatsApp({
          senderNumberOrJid: senderJid,
          displayName: resolvedDisplayName,
        });

        const storedSessionFiles: Array<{ filename: string; path: string }> = [];
        const extractedSnippets: string[] = [];

        for (let idx = 0; idx < allUploads.length; idx++) {
          const item = allUploads[idx];
          const buffer = Buffer.from(item.contentBase64, 'base64');

          if (idx === 0) {
            media = {
              buffer,
              mimeType: item.mimeType,
              fileName: item.fileName,
              fileSizeBytes: buffer.byteLength,
            };
            if (item.mimeType.includes('pdf')) {
              messageType = 'PDF';
            } else if (item.mimeType.startsWith('image/')) {
              messageType = 'IMAGE';
            } else {
              messageType = 'DOCUMENT';
            }
          }

          try {
            const safeAttName = path.basename(item.fileName).replace(/[^a-zA-Z0-9._-]/g, '_');
            const attDir = path.resolve(
              process.cwd(),
              'node_modules',
              '.cache',
              'nexora-attachments',
              customer.id,
            );
            await fs.mkdir(attDir, { recursive: true });
            const attPath = path.join(attDir, `${Date.now()}-${safeAttName}`);
            await fs.writeFile(attPath, buffer);
            storedSessionFiles.push({
              filename: item.fileName,
              path: attPath,
            });

            const processed = await deps.documentService.processAndStoreDocument({
              customerId: customer.id,
              originalFileName: item.fileName,
              mimeType: item.mimeType,
              buffer,
            });
            if (idx > 0 && processed.extractedText) {
              extractedSnippets.push(
                `[Attached Reference Document (${item.fileName})]:\n${processed.extractedText.slice(0, 8000)}`,
              );
            }
          } catch {
            const fallbackText = await deps.documentService
              .extractTextOnly(buffer, item.mimeType, item.fileName)
              .catch(() => '');
            if (idx > 0 && fallbackText) {
              extractedSnippets.push(
                `[Attached Reference Document (${item.fileName})]:\n${fallbackText.slice(0, 8000)}`,
              );
            }
          }
        }

        if (storedSessionFiles.length > 0) {
          autonomousWorkerService.registerSessionAttachments(customer.id, storedSessionFiles);
        }
        if (extractedSnippets.length > 0) {
          resolvedText = resolvedText
            ? `${resolvedText}\n\n${extractedSnippets.join('\n\n')}`
            : extractedSnippets.join('\n\n');
        }
      }

      if (Array.isArray(body.attachedDocumentFileNames) && body.attachedDocumentFileNames.length > 0) {
        const { customer } = await deps.customerService.resolveCustomerFromWhatsApp({
          senderNumberOrJid: senderJid,
          displayName: resolvedDisplayName,
        });
        const extraFiles: Array<{ filename: string; path: string }> = [];
        for (const rawName of body.attachedDocumentFileNames) {
          const safeName = path.basename(rawName);
          const primary = path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents', safeName);
          const fallback = path.resolve(process.cwd(), 'storage', 'documents', safeName);
          const targetPath = (await fs.stat(primary).then(() => primary).catch(() => null))
            || (await fs.stat(fallback).then(() => fallback).catch(() => null));
          if (targetPath) {
            extraFiles.push({ filename: safeName, path: targetPath });
          }
        }
        if (extraFiles.length > 0) {
          autonomousWorkerService.registerSessionAttachments(customer.id, extraFiles);
        }
      }

      const validAgentTypes = new Set([
        'JOB_AGENT',
        'VISA_AGENT',
        'INVESTOR_AGENT',
        'BUSINESS_AGENT',
        'EDUCATION_AGENT',
        'RESEARCH_AGENT',
      ]);
      const preferredAgent =
        body.agentType && validAgentTypes.has(body.agentType)
          ? (body.agentType as any)
          : body.agentCall === true
            ? /\b(?:pitch\s*deck|business\s*plan|investors?|vcs?|funding|fundrais|venture|seed\s*round|pre-seed)\b/i.test(resolvedText)
              ? 'INVESTOR_AGENT'
              : /\b(?:grow\s*(?:my\s*)?business|b2b|leads?|clients?|customers?|outreach|partnerships?|sales)\b/i.test(resolvedText)
                ? 'BUSINESS_AGENT'
                : /\b(?:scholarships?|universit(?:y|ies)|admissions?|sop|statement\s*of\s*purpose)\b/i.test(resolvedText)
                  ? 'EDUCATION_AGENT'
                  : /\b(?:visas?|relocat(?:e|ion)|immigrat(?:e|ion)|sponsors?|work\s*permit)\b/i.test(resolvedText)
                    ? 'VISA_AGENT'
                    : isAgentCallBrowseRequest || /\b(?:jobs?|roles?|vacanc(?:y|ies)|cv|resume|hiring|employers?)\b/i.test(resolvedText)
                      ? 'JOB_AGENT'
                      : undefined
            : undefined;

      // Enforce credit limit before dispatching autonomous submissions
      const preResolved = await deps.repository.findOrCreateCustomerByWhatsApp({
        whatsappNumber: `+${digits}`,
        whatsappJid: senderJid,
        displayName: resolvedDisplayName,
      });
      if (body.conversationId) {
        autonomousWorkerService.registerSessionConversation(preResolved.customer.id, body.conversationId);
      }
      if (body.userUid) {
        autonomousWorkerService.registerSessionUserUid(preResolved.customer.id, body.userUid);
      }
      if (isAgentCallBrowseRequest && body.userUid) {
        const userDocs = platformStore.getState().supportingDocuments.filter((doc) => doc.userUid === body.userUid);
        const savedCv =
          userDocs.find((doc) => doc.agentType === 'JOB_AGENT' && doc.docType === 'CV') ||
          userDocs.find((doc) => doc.docType === 'CV');
        if (savedCv?.storedFileName) {
          const cvPath = path.resolve(
            process.cwd(),
            'node_modules',
            '.cache',
            'nexora-documents',
            path.basename(savedCv.storedFileName),
          );
          if (await fs.stat(cvPath).then(() => true).catch(() => false)) {
            autonomousWorkerService.registerSessionAttachments(preResolved.customer.id, [
              { filename: savedCv.fileName, path: cvPath },
            ]);
          }
        }
      }
      const chosenSubmissionMode = body.submissionMode || 'EMAIL_ONLY';
      autonomousWorkerService.registerSessionSubmissionMode(
        preResolved.customer.id,
        chosenSubmissionMode,
      );
      autonomousWorkerService.registerSessionReviewBeforeSubmit(
        preResolved.customer.id,
        Boolean(body.reviewBeforeSubmit),
      );
      if (body.investorAttachDocs) {
        autonomousWorkerService.registerSessionInvestorAttachPolicy(
          preResolved.customer.id,
          body.investorAttachDocs,
        );
      } else if (preferredAgent === 'INVESTOR_AGENT') {
        // IP-safe default: send Pitch Deck + Interactive AI Pitch Room only (keep full Business Plan NDA-gated)
        autonomousWorkerService.registerSessionInvestorAttachPolicy(preResolved.customer.id, {
          includePitchDeck: true,
          includeBusinessPlan: false,
          includeOtherInvestorDocs: false,
          includePitchRoom: true,
          skipConflictingVcs: true,
        });
      }
      if (body.jobAttachPolicy) {
        autonomousWorkerService.registerSessionJobAttachPolicy(
          preResolved.customer.id,
          body.jobAttachPolicy,
        );
      }
      autonomousWorkerService.registerSessionRealContact(preResolved.customer.id, {
        email: body.userEmail,
        phone: body.phoneNumber ? `+${digits}` : undefined,
      });
      const preWallet = await deps.repository.getCustomerWallet(preResolved.customer.id, body.userUid);
      const unitCostCents =
        typeof body.costPerSubmissionCents === 'number' && body.costPerSubmissionCents >= 0
          ? body.costPerSubmissionCents
          : await deps.repository.getAgentCostPerSubmissionCents(preferredAgent || 'JOB_AGENT');
      const maxAffordable =
        unitCostCents > 0 ? Math.min(100, Math.floor(preWallet.balanceCents / unitCostCents)) : 100;
      const effectiveMaxSubmissions = Math.max(
        0,
        Math.min(body.maxSubmissions ?? 5, maxAffordable),
      );
      const browseMaxSubmissions = isAgentCallBrowseRequest
        ? Math.max(effectiveMaxSubmissions, 5)
        : effectiveMaxSubmissions;

      const trimmedResolved = resolvedText.trim().toLowerCase();
      const isShortYesApproval =
        trimmedResolved.length <= 24 &&
        /^(?:yes|yeah|yep|yup|sure|ok|okay|please\s+do|proceed|go\s+ahead|submit|apply|do\s+it|confirm)\b/i.test(
          trimmedResolved,
        ) &&
        !/\b(?:no|not|don'?t|wait|cancel|stop|later|change|edit|modify|but|however|instead|focus|switch|for\s+now|let'?s|job\s+hunt|translate|what|how|why|where|when|who|can\s+you)\b/i.test(
          trimmedResolved,
        );
      const isApprovalSubmitMsg =
        isShortYesApproval ||
        /\b(?:approved\.?\s*please\s+submit|approve\s*(?:&|and)\s*submit|looks\s+good,?\s*(?:search\s+and\s+)?apply|confirm\s*(?:&|and)\s*submit|apply\s+on\s+candidate\s+behalf|submit\s+the\s+applications\s+now|yes,?\s*(?:submit|apply|send)|go\s+ahead\s+and\s+(?:apply|submit|send))\b/i.test(
          resolvedText,
        );
      const isBulkApprovalSubmit =
        isApprovalSubmitMsg &&
        effectiveMaxSubmissions >= 1 &&
        process.env.NODE_ENV !== 'test' &&
        !process.env.VITEST;
      // Agent-room calls must always pause at the live role review panel, even when the
      // caller is only asking to browse (including $0.00 credit accounts). This lets the call
      // read the matches aloud and requires an explicit in-call choice before any external application is sent.
      const isAgentCallReview =
        body.agentCall === true &&
        body.reviewBeforeSubmit === true &&
        (effectiveMaxSubmissions >= 1 || isAgentCallBrowseRequest) &&
        process.env.NODE_ENV !== 'test' &&
        !process.env.VITEST;

      const executeSubmissionFlow = async () => {
        const result = await deps.orchestratorService.handleIncomingWhatsAppMessage(
          {
            externalMessageId: `webchat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            senderJid,
            senderPhoneNumber: `+${digits}`,
            pushName: resolvedDisplayName,
            timestamp: new Date(),
            messageType,
            textContent: resolvedText,
            media,
          },
          {
            skipWhatsAppSend: true,
            preferredAgent,
            maxSubmissions: browseMaxSubmissions,
            deepThink: body.deepThink,
          },
        );

        const submittedCount = (result.submittedApplications ?? []).filter(
          (s) =>
            (s as { smtpStatus?: string }).smtpStatus === 'SENT' ||
            s.status === 'EMAIL_SENT' ||
            s.status === 'FORM_FILLED_AND_EMAILED' ||
            s.status === 'SUBMITTED' ||
            s.status === 'DISPATCHED_TO_PORTAL' ||
            Boolean((s as { browserFormProof?: { registrationCompleted?: boolean } }).browserFormProof?.registrationCompleted),
        ).length;
        const wallet =
          submittedCount > 0
            ? await deps.repository.deductSubmissionCredits(
                result.customerId,
                result.routedAgent,
                submittedCount,
                body.costPerSubmissionCents,
                body.userUid,
              )
            : await deps.repository.getCustomerWallet(result.customerId, body.userUid);

        const projects = await deps.projectService.listCustomerProjects(result.customerId);
        const approvals = await deps.approvalService.listPendingApprovals(result.customerId);
        const executions = await deps.repository.listAgentExecutions(result.customerId, 15);
        const messages = await deps.repository.listConversationMessages(
          result.customerId,
          result.conversationId,
          50,
        );

        return {
          ok: true,
          data: {
            replyText: result.responseText,
            response: result.responseText,
            responseText: result.responseText,
            detectedIntent: result.detectedIntent,
            routedAgentType: result.routedAgent,
            thinkingSummary: result.thinkingSummary,
            thinkingDurationMs: result.thinkingDurationMs,
            generatedDocument: result.generatedDocument,
            generatedDocuments: result.generatedDocuments,
            submittedApplications: result.submittedApplications,
            submissionTelemetry: result.submissionTelemetry,
            wallet,
            orchestration: result,
            messages,
            projects,
            approvals,
            executions,
          },
        };
      };

      if (isBulkApprovalSubmit || isAgentCallReview) {
        const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        bulkSubmissionJobs.set(jobId, {
          jobId,
          status: 'RUNNING',
          phase:
            preferredAgent === 'INVESTOR_AGENT'
              ? 'Matching verified VCs & preparing investor pitch outreach...'
              : 'Analyzing profile & discovering verified targets...',
          sentCount: 0,
          totalTarget: effectiveMaxSubmissions,
          startedAt: new Date().toISOString(),
        });
        autonomousWorkerService.registerProgressCallback(preResolved.customer.id, (update) => {
          const existing = bulkSubmissionJobs.get(jobId);
          if (existing && existing.status === 'RUNNING') {
            existing.phase = update.phase;
            existing.sentCount = update.sentCount;
            existing.totalTarget = update.totalTarget || effectiveMaxSubmissions;
            existing.latestTarget = update.latestTarget;
          }
        });

        autonomousWorkerService.registerVerificationCallback(preResolved.customer.id, (req) => {
          return new Promise((resolve) => {
            const verificationId = `ver-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            const existing = bulkSubmissionJobs.get(jobId);
            if (existing) {
              existing.phase =
                req.type === 'OTP'
                  ? `Waiting for your OTP code for ${req.targetName}...`
                  : req.type === 'EMAIL_LINK'
                    ? `Waiting for your email link confirmation for ${req.targetName}...`
                    : `Waiting for additional details/documents for ${req.targetName}...`;
              existing.pendingVerification = {
                id: verificationId,
                type: req.type,
                targetName: req.targetName,
                portalUrl: req.portalUrl,
                message: req.message,
                missingFields: req.missingFields,
                missingDocuments: req.missingDocuments,
              };
            }
            const timer = setTimeout(() => {
              pendingVerificationResolvers.delete(verificationId);
              const cur = bulkSubmissionJobs.get(jobId);
              if (cur && cur.pendingVerification?.id === verificationId) {
                cur.pendingVerification = undefined;
              }
              resolve({ skipped: true });
            }, 240_000);

            pendingVerificationResolvers.set(verificationId, (resp) => {
              clearTimeout(timer);
              pendingVerificationResolvers.delete(verificationId);
              const cur = bulkSubmissionJobs.get(jobId);
              if (cur && cur.pendingVerification?.id === verificationId) {
                cur.pendingVerification = undefined;
              }
              resolve(resp);
            });
          });
        });

        autonomousWorkerService.registerReviewCallback(preResolved.customer.id, (targets) => {
          return new Promise((resolve) => {
            const reviewId = `rev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            const existing = bulkSubmissionJobs.get(jobId);
            if (existing) {
              existing.phase = `Matched ${targets.length} vacancies — waiting for your review before submitting...`;
              existing.pendingJobReview = {
                id: reviewId,
                maxSubmissions: effectiveMaxSubmissions,
                targets,
              };
            }
            const timer = setTimeout(() => {
              pendingReviewResolvers.delete(reviewId);
              const cur = bulkSubmissionJobs.get(jobId);
              if (cur && cur.pendingJobReview?.id === reviewId) {
                cur.pendingJobReview = undefined;
              }
              resolve({ cancelled: true });
            }, 600_000);

            pendingReviewResolvers.set(reviewId, (resp) => {
              clearTimeout(timer);
              pendingReviewResolvers.delete(reviewId);
              const cur = bulkSubmissionJobs.get(jobId);
              if (cur && cur.pendingJobReview?.id === reviewId) {
                cur.pendingJobReview = undefined;
              }
              if ((resp as any).jobAttachPolicy) {
                autonomousWorkerService.registerSessionJobAttachPolicy(
                  preResolved.customer.id,
                  (resp as any).jobAttachPolicy,
                );
              }
              if (!resp.cancelled && resp.approvedIds?.length && maxAffordable <= 0) {
                resolve({ cancelled: true });
                return;
              }
              resolve(resp);
            });
          });
        });

        void executeSubmissionFlow()
          .then((payload) => {
            const existing = bulkSubmissionJobs.get(jobId);
            if (existing) {
              existing.status = 'COMPLETED';
              existing.phase = 'Completed';
              existing.pendingVerification = undefined;
              existing.pendingJobReview = undefined;
              existing.sentCount = payload.data.submittedApplications?.length ?? existing.sentCount;
              existing.completedAt = new Date().toISOString();
              existing.result = payload;
            }
          })
          .catch((err) => {
            const existing = bulkSubmissionJobs.get(jobId);
            if (existing) {
              existing.status = 'FAILED';
              existing.pendingVerification = undefined;
              existing.pendingJobReview = undefined;
              existing.error = err instanceof Error ? err.message : 'Bulk submission failed';
              existing.completedAt = new Date().toISOString();
            }
          })
          .finally(() => {
            autonomousWorkerService.clearProgressCallback(preResolved.customer.id);
            autonomousWorkerService.clearVerificationCallback(preResolved.customer.id);
            autonomousWorkerService.clearReviewCallback(preResolved.customer.id);
          });

        return {
          ok: true,
          data: {
            asyncJobId: jobId,
            status: 'RUNNING',
            totalTarget: effectiveMaxSubmissions,
            phase: 'Analyzing CV & discovering verified targets...',
          },
        };
      }

      return executeSubmissionFlow();
    };

    const pendingVerificationResolvers = new Map<
      string,
      (resp: {
        otpCode?: string;
        confirmed?: boolean;
        skipped?: boolean;
        fieldValues?: Record<string, string>;
        uploadedDocuments?: Record<string, { fileName: string; contentBase64: string }>;
        draftDocuments?: string[];
      }) => void
    >();

    const pendingReviewResolvers = new Map<
      string,
      (resp: { approvedIds?: string[]; cancelled?: boolean }) => void
    >();

    const bulkSubmissionJobs = new Map<
      string,
      {
        jobId: string;
        status: 'RUNNING' | 'COMPLETED' | 'FAILED';
        phase: string;
        sentCount: number;
        totalTarget: number;
        latestTarget?: string;
        pendingJobReview?: {
          id: string;
          maxSubmissions: number;
          targets: ReviewableTargetPromptItem[];
        };
        pendingVerification?: {
          id: string;
          type: 'OTP' | 'EMAIL_LINK' | 'MISSING_INFO';
          targetName: string;
          portalUrl: string;
          message: string;
          missingFields?: Array<{
            key: string;
            label: string;
            selector: string;
            inputType: 'text' | 'textarea' | 'select';
            placeholder?: string;
            options?: string[];
          }>;
          missingDocuments?: Array<{
            key: string;
            label: string;
            selector: string;
            accept?: string;
          }>;
        };
        startedAt: string;
        completedAt?: string;
        result?: any;
        error?: string;
      }
    >();

    app.get('/api/v1/webchat/job/:jobId', { preHandler: [requireAuthenticated] }, async (request, reply) => {
      const { jobId } = request.params as { jobId: string };
      const job = bulkSubmissionJobs.get(jobId);
      if (!job) {
        return reply.status(404).send({ ok: false, error: 'Background job not found' });
      }
      return { ok: true, data: job };
    });

    app.post('/api/v1/webchat/job/:jobId/verify', { preHandler: [requireAuthenticated] }, async (request, reply) => {
      const body = z
        .object({
          verificationId: z.string().min(1),
          otpCode: z.string().optional(),
          confirmed: z.boolean().optional(),
          skipped: z.boolean().optional(),
          fieldValues: z.record(z.string()).optional(),
          uploadedDocuments: z
            .record(z.object({ fileName: z.string(), contentBase64: z.string() }))
            .optional(),
          draftDocuments: z.array(z.string()).optional(),
        })
        .parse(request.body ?? {});

      const resolver = pendingVerificationResolvers.get(body.verificationId);
      if (!resolver) {
        return reply.status(404).send({ ok: false, error: 'Verification prompt already expired or resolved' });
      }
      resolver({
        otpCode: body.otpCode,
        confirmed: body.confirmed,
        skipped: body.skipped,
        fieldValues: body.fieldValues,
        uploadedDocuments: body.uploadedDocuments,
        draftDocuments: body.draftDocuments,
      });
      return { ok: true };
    });

    app.post('/api/v1/webchat/job/:jobId/review', { preHandler: [requireAuthenticated] }, async (request, reply) => {
      const body = z
        .object({
          reviewId: z.string().min(1),
          approvedIds: z.array(z.string()).optional(),
          cancelled: z.boolean().optional(),
          jobAttachPolicy: z
            .object({
              includeNexoraInterview: z.boolean().default(false),
              includeAssessmentTranscript: z.boolean().default(false),
              assignmentTranscriptId: z.string().optional(),
            })
            .optional(),
        })
        .parse(request.body ?? {});

      const resolver = pendingReviewResolvers.get(body.reviewId);
      if (!resolver) {
        return reply.status(404).send({ ok: false, error: 'Job review prompt already expired or resolved' });
      }
      resolver({
        approvedIds: body.approvedIds,
        cancelled: body.cancelled,
        ...(body.jobAttachPolicy ? { jobAttachPolicy: body.jobAttachPolicy } : {}),
      } as any);
      return { ok: true };
    });

    app.post('/api/v1/webchat/message', handleWebChatMessage);
    app.post('/api/v1/webchat/send', handleWebChatMessage);

    // Always-On Morning Autopilot ($0.10/job, 10 unique jobs/day) & Free 4-Day Auto Follow-Ups
    app.get('/api/v1/autopilot', { preHandler: [requireAuthenticated] }, async (request, reply) => {
      const q = request.query as { userUid?: string };
      if (!q.userUid) {
        return reply.status(400).send({ ok: false, error: 'userUid is required' });
      }
      const config = await autopilotService.getAutopilotConfig(q.userUid);
      return { ok: true, data: config };
    });

    app.get('/api/v1/autopilot/submissions', { preHandler: [requireAuthenticated] }, async (request, reply) => {
      const q = request.query as { userUid?: string };
      if (!q.userUid) {
        return reply.status(400).send({ ok: false, error: 'userUid is required' });
      }
      const allSubs = await platformStore.fetchFirestoreCollection('nexora_submissions');
      const items = allSubs
        .filter(
          (s) =>
            (s.userUid === q.userUid || s.userId === q.userUid) &&
            String(s.source || '').toUpperCase() === 'AUTOPILOT',
        )
        .sort((a, b) =>
          String(b.submittedAt || b.createdAt || '').localeCompare(
            String(a.submittedAt || a.createdAt || ''),
          ),
        );
      return { ok: true, data: items };
    });

    app.post('/api/v1/autopilot', { preHandler: [requireAuthenticated] }, async (request) => {
      const body = z
        .object({
          userUid: z.string().min(1),
          enabled: z.boolean().optional(),
          status: z.enum(['ACTIVE', 'PAUSED', 'HIRED', 'LOW_BALANCE']).optional(),
          agentTypes: z
            .array(z.enum(['JOB_AGENT', 'VISA_AGENT', 'INVESTOR_AGENT', 'EDUCATION_AGENT']))
            .min(1)
            .optional(),
          dailyLimit: z.number().int().min(1).max(25).optional(),
          runHourLocal: z.number().int().min(0).max(23).optional(),
        })
        .parse(request.body ?? {});
      const config = await autopilotService.updateAutopilotConfig(body.userUid, {
        enabled: body.enabled,
        status: body.status,
        agentTypes: body.agentTypes,
        dailyLimit: body.dailyLimit,
        runHourLocal: body.runHourLocal,
      });
      return { ok: true, data: config };
    });

    app.post('/api/v1/autopilot/run-now', { preHandler: [requireAuthenticated] }, async (request) => {
      const body = z
        .object({
          userUid: z.string().min(1),
          agentType: z.enum(['JOB_AGENT', 'VISA_AGENT', 'INVESTOR_AGENT', 'EDUCATION_AGENT']).optional(),
        })
        .parse(request.body ?? {});
      const result = await autopilotService.runMorningAutopilotForUser(body.userUid, true, body.agentType);
      return { ok: true, data: result };
    });

    app.post('/api/v1/autopilot/followups/run', { preHandler: [requireAdminOrFirebaseAdminAuth] }, async () => {
      const result = await autopilotService.runFreeFollowUpSweep();
      return { ok: true, data: result };
    });

    app.post('/api/v1/autopilot/followups/whatsapp/run', { preHandler: [requireAdminOrFirebaseAdminAuth] }, async () => {
      const result = await autopilotService.runWhatsAppFollowUpSweep();
      return { ok: true, data: result };
    });

  app.get('/api/v1/webchat/state', { preHandler: [requireAuthenticated] }, async (request) => {
    const query = z
      .object({
        phoneNumber: z.string().default('+447700900777'),
        conversationId: z.string().optional(),
        displayName: z.string().optional().default('Web Console User'),
      })
      .parse(request.query ?? {});

    const baseDigits = query.phoneNumber.replace(/[^\d]/g, '') || '447700900777';
    const convDigits = query.conversationId
      ? query.conversationId.replace(/[^\d]/g, '').slice(-8)
      : '';
    const scopedPhone = convDigits ? `+${baseDigits.slice(0, 7)}${convDigits}` : query.phoneNumber;

    const { customer, profile } = await deps.customerService.resolveCustomerFromWhatsApp({
      senderNumberOrJid: scopedPhone,
      displayName: query.displayName,
    });
    const conversation = await deps.conversationService.getOrCreateActiveConversation(
      customer.id,
    );
    const messages = await deps.repository.listConversationMessages(
      customer.id,
      conversation.id,
      50,
    );
    const projects = await deps.projectService.listCustomerProjects(customer.id);
    const approvals = await deps.approvalService.listPendingApprovals(customer.id);
    const documents = await deps.documentService.listCustomerDocuments(customer.id);
    const executions = await deps.repository.listAgentExecutions(customer.id, 15);
    const agents = agentRegistry.listAgents().map((a) => ({
      agentType: a.agentType,
      name: a.name,
      description: a.description,
      allowedTools: a.allowedTools,
    }));

    return {
      ok: true,
      data: {
        customer,
        profile,
        conversation,
        messages,
        projects,
        approvals,
        documents,
        executions,
        agents,
        whatsapp: deps.whatsappService.getStatus(),
      },
    };
  });

  const DirectOpenClawPromptSchema = z.object({
    customerId: z.string().default('web-studio-user'),
    agentType: z.nativeEnum(AgentType).default(AgentType.RESEARCH_AGENT),
    prompt: z.string().min(1),
    systemInstructions: z
      .string()
      .default('You are Nexora AI, an autonomous execution assistant in Nexora AI Studio.'),
    useLocalCli: z.boolean().optional().default(true),
  });

  app.post('/api/v1/openclaw/direct', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const body = DirectOpenClawPromptSchema.parse(request.body);
    const { evaluateRestrictedRequest } = await import('../core/permissions/security-guard');
    const guard = evaluateRestrictedRequest(body.prompt);
    if (guard.blocked) {
      return reply.status(403).send({
        ok: false,
        error: {
          code: guard.category || 'SECURITY_POLICY_BLOCKED',
          message: guard.userMessage || guard.reason,
        },
      });
    }
    const safeTenantId = body.customerId.replace(/[^a-zA-Z0-9_-]/g, '') || 'web_studio';
    const sessionKey = deps.openclawService.createConversationSessionKey(
      safeTenantId,
      'direct_studio',
      'main',
    );

    const workReport = await autonomousWorkerService.executeAutonomousTask({
      customerId: safeTenantId,
      agentType: body.agentType,
      userMessage: body.prompt,
      conversationHistory: [],
    });
    const formattedWork = autonomousWorkerService.formatReportForPromptAndDisplay(workReport);

    const output = await deps.openclawService.executeAgentTurn({
      customerId: safeTenantId,
      agentType: body.agentType,
      openclawAgentId: 'main',
      sessionKey,
      userMessage: body.prompt,
      systemInstructions: `${body.systemInstructions}\n\n${formattedWork.promptContextBlock}`,
      useLocalCli: body.useLocalCli,
    });

    const combinedText = `${output.responseText}\n\n---\n\n${formattedWork.markdownExecutionSummary}`;

    return {
      ok: true,
      data: {
        ...output,
        responseText: combinedText,
      },
    };
  });

  app.get('/api/v1/screenshots/:fileName', async (request, reply) => {
    const params = z.object({ fileName: z.string() }).parse(request.params);
    const safeName = path.basename(params.fileName);
    const isTestEnv = process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development' || Boolean(process.env.VITEST);
    if (!isTestEnv) {
      const token = (request.query as { token?: string } | undefined)?.token;
      if (!verifySignedAssetToken('screenshots', safeName, token)) {
        return reply.status(401).send({ ok: false, error: 'A valid signed URL is required' });
      }
    }
    const primaryPath = path.resolve(
      process.cwd(),
      'node_modules',
      '.cache',
      'nexora-screenshots',
      safeName,
    );
    const fallbackPath = path.resolve(process.cwd(), 'storage', 'screenshots', safeName);
    const buffer = await fs
      .readFile(primaryPath)
      .catch(() => fs.readFile(fallbackPath))
      .catch(() => null);
    if (!buffer) {
      return reply.status(404).send({ ok: false, error: 'Document not found' });
    }
    reply.header('Content-Type', 'image/png');
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    return reply.send(buffer);
  });

  const GeneratePlanSchema = z.object({
    companyName: z.string().min(1).default('Client Venture'),
    documentTitle: z.string().optional(),
    subtitle: z.string().optional(),
    founderName: z.string().min(1).default('Client Founder'),
    founderEmail: z.string().optional(),
    founderPhone: z.string().optional(),
    websiteUrl: z.string().optional(),
    location: z.string().optional(),
    industry: z.string().optional(),
    targetRaise: z.string().optional(),
    targetPages: z.number().int().min(1).max(30).optional().default(12),
    recipientEmail: z.string().optional(),
  });

  app.post('/api/v1/documents/generate-plan', { preHandler: [requireAuthenticated] }, async (request) => {
    const body = GeneratePlanSchema.parse(request.body ?? {});
    const bpOpts = await generateStructuredBusinessPlanWithAI(
      {
        companyName: body.companyName,
        founderName: body.founderName,
        founderEmail: body.founderEmail,
        founderPhone: body.founderPhone,
        websiteUrl: body.websiteUrl,
        targetRegion: body.location || 'Global',
        industry: body.industry || 'Technology & AI',
        targetRaise: body.targetRaise || '$250,000',
        targetPages: body.targetPages,
      },
      'web_doc_studio',
    );
    if (body.documentTitle) bpOpts.documentTitle = body.documentTitle;
    if (body.subtitle) bpOpts.subtitle = body.subtitle;
    if (body.recipientEmail) {
      bpOpts.recipientEmail = body.recipientEmail;
      bpOpts.skipAutoEmail = false;
    } else {
      bpOpts.skipAutoEmail = true;
    }
    const result = await documentGeneratorService.generateBusinessPlanPdf(bpOpts);
    return {
      ok: true,
      data: result,
    };
  });

  app.get('/api/v1/agents', async () => {
    const agents = await deps.repository.listAgents();
    return {
      ok: true,
      data: agents.map((a) => ({
        id: a.id,
        agentType: a.agentType,
        taskKey: a.taskKey,
        name: a.name,
        description: a.description,
        costPerSubmissionCents: a.costPerSubmissionCents,
        costPerSubmissionDollars: (a.costPerSubmissionCents / 100).toFixed(2),
        sortOrder: a.sortOrder,
        isActive: a.isActive,
      })),
    };
  });

  app.get('/api/v1/wallet', { preHandler: [requireAuthenticated] }, async (request) => {
    const q = z
      .object({
        phone: z.string().default('27000000000'),
        customerId: z.string().optional(),
        userUid: z.string().optional(),
      })
      .parse(request.query);

    let cid = q.customerId;
    if (!cid) {
      const digits = q.phone.replace(/\D/g, '') || '27000000000';
      const resolved = await deps.repository.findOrCreateCustomerByWhatsApp({
        whatsappNumber: `+${digits}`,
        whatsappJid: `${digits}@s.whatsapp.net`,
      });
      cid = resolved.customer.id;
    }

    const wallet = await deps.repository.getCustomerWallet(cid, q.userUid);
    const hasLoadedAccount = await deps.repository.hasLoadedPaidAccount(
      cid,
      q.userUid,
      (request as any).firebaseAccount?.email,
    );
    return { ok: true, data: { ...wallet, hasLoadedAccount } };
  });

  app.get('/api/v1/payments/paystack/packages', async () => {
    return {
      ok: true,
      data: {
        configured: paystackService.isConfigured(),
        currency: (process.env.PAYSTACK_CURRENCY || 'ZAR').toUpperCase(),
        packages: paystackService.getPackages().map((p) => ({
          ...p,
          charge: paystackService.computePaystackChargeAmount(p.creditCents),
        })),
      },
    };
  });

  app.post('/api/v1/payments/paystack/initialize', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const body = z
      .object({
        phone: z.string().default('27000000000'),
        email: z.string().email(),
        packageId: z.string().min(1),
        callbackUrl: z.string().url().optional(),
        userUid: z.string().optional(),
      })
      .parse(request.body);

    const account = (request as any).firebaseAccount as { uid?: string } | undefined;
    const requestedUid = body.userUid?.trim() || undefined;
    if (account?.uid && requestedUid && requestedUid !== account.uid) {
      return reply.status(403).send({
        ok: false,
        error: { code: 'FORBIDDEN', message: 'userUid does not match authenticated user' },
      });
    }
    const userUid = account?.uid || requestedUid;
    const digits = body.phone.replace(/\D/g, '') || '27000000000';
    const resolved = await deps.repository.findOrCreateCustomerByWhatsApp({
      whatsappNumber: `+${digits}`,
      whatsappJid: `${digits}@s.whatsapp.net`,
    });

    try {
      const init = await paystackService.initializeTransaction({
        customerId: resolved.customer.id,
        email: body.email,
        packageId: body.packageId,
        callbackUrl: body.callbackUrl,
        userUid,
      });
      return { ok: true, data: init };
    } catch (err) {
      return reply.status(400).send({
        ok: false,
        error: {
          code: 'PAYSTACK_INIT_ERROR',
          message: err instanceof Error ? err.message : 'Could not initialize Paystack checkout',
        },
      });
    }
  });

  app.get('/api/v1/payments/paystack/verify/:reference', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ reference: z.string().min(1) }).parse(request.params);
    const query = z.object({ phone: z.string().optional(), userUid: z.string().optional() }).parse(request.query);

    try {
      const verified = await paystackService.verifyTransaction(params.reference);
      if (!verified.paid) {
        return { ok: true, data: { ...verified, walletUpdated: false } };
      }

      let customerId = verified.customerId;
      if (!customerId && query.phone) {
        const digits = query.phone.replace(/\D/g, '') || '27000000000';
        const resolved = await deps.repository.findOrCreateCustomerByWhatsApp({
          whatsappNumber: `+${digits}`,
          whatsappJid: `${digits}@s.whatsapp.net`,
        });
        customerId = resolved.customer.id;
      }

      if (!customerId || verified.creditCents <= 0) {
        return { ok: true, data: { ...verified, walletUpdated: false } };
      }

      const account = (request as any).firebaseAccount as { uid?: string } | undefined;
      const targetUserUid = account?.uid || verified.userUid || query.userUid || undefined;
      const creditResult = await deps.repository.addWalletCredits(
        customerId,
        verified.creditCents,
        verified.reference,
        targetUserUid,
      );

      return {
        ok: true,
        data: {
          ...verified,
          walletUpdated: creditResult.credited,
          alreadyProcessed: creditResult.alreadyProcessed,
          balanceCents: creditResult.balanceCents,
          balanceDollars: creditResult.balanceDollars,
        },
      };
    } catch (err) {
      return reply.status(400).send({
        ok: false,
        error: {
          code: 'PAYSTACK_VERIFY_ERROR',
          message: err instanceof Error ? err.message : 'Paystack verification failed',
        },
      });
    }
  });

  app.post('/api/v1/payments/paystack/webhook', async (request, reply) => {
    const sig = request.headers['x-paystack-signature'] as string | undefined;
    const rawBody = (request as any).rawBody ?? JSON.stringify(request.body ?? {});
    if (!paystackService.verifyWebhookSignature(rawBody, sig)) {
      return reply.status(401).send({ ok: false, error: 'Invalid Paystack signature' });
    }

    const event = request.body as {
      event?: string;
      data?: {
        reference?: string;
        metadata?: { customerId?: string; creditCents?: number; userUid?: string };
      };
    };

    if (
      event?.event === 'charge.success' &&
      event.data?.reference &&
      event.data.metadata?.customerId &&
      event.data.metadata?.creditCents
    ) {
      const creditResult = await deps.repository.addWalletCredits(
        event.data.metadata.customerId,
        Number(event.data.metadata.creditCents),
        event.data.reference,
        event.data.metadata.userUid,
      );
      // Proactively push payment confirmation to user's WhatsApp if connected
      try {
        const cust = await deps.repository.getCustomerById(event.data.metadata.customerId).catch(() => null);
        const waStatus = deps.whatsappService.getStatus();
        if (creditResult.credited && cust?.whatsappJid && waStatus.status === 'CONNECTED') {
          await deps.whatsappService.sendText(
            cust.whatsappJid,
            `✅ *Paystack Top-Up Confirmed!*\nAdded $${(Number(event.data.metadata.creditCents) / 100).toFixed(2)} to your Nexora AI wallet.\n\n💳 *New Balance:* $${creditResult.balanceDollars}\nReply *MENU* to deploy any of your 5 AI Agents!`,
          );
        }
      } catch {
        // non-fatal
      }
    }

    return { ok: true };
  });

  app.get('/api/v1/jobs/search', { preHandler: [requireAuthenticated] }, async (request) => {
    const q = z
      .object({
        q: z.string().optional(),
        role: z.string().optional(),
        skills: z.string().optional(),
        country: z.string().optional(),
        targetCountry: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(25).default(10),
      })
      .parse(request.query);

    const data = await jobSearchApiService.searchJobs({
      role: q.q || q.role || 'Software Developer',
      skills: q.skills ? q.skills.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
      targetCountry: q.country || q.targetCountry,
      limit: q.limit,
    });
    return { ok: true, data };
  });

  app.get('/api/v1/visa/pathways', { preHandler: [requireAuthenticated] }, async (request) => {
    const q = z
      .object({
        destination: z.string().default('Germany'),
        nationality: z.string().optional(),
        role: z.string().default('Software Developer'),
        skills: z.string().optional(),
      })
      .parse(request.query);

    const [relocation, b2b] = await Promise.all([
      visaRelocationService.discoverRelocationTargets({
        destinationCountry: q.destination,
        nationality: q.nationality,
        role: q.role,
        skills: q.skills ? q.skills.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
      }),
      visaRelocationService.checkB2bVisaApi({
        nationality: q.nationality,
        destinationCountry: q.destination,
      }),
    ]);

    return { ok: true, data: { ...relocation, b2bStatus: b2b } };
  });

  app.get('/api/v1/submissions/replies', { preHandler: [requireAuthenticated] }, async () => {
    const data = await imapMonitorService.fetchRepliesAndInterviews();
    return { ok: true, data };
  });

  app.post('/api/v1/submissions/replies', { preHandler: [requireAuthenticated] }, async (request) => {
    const body = z
      .object({
        submissions: z
          .array(
            z.object({
              receiptId: z.string(),
              targetName: z.string(),
              contactEmail: z.string().optional(),
              deliveredToEmail: z.string().optional(),
              portalUrl: z.string().optional(),
              agentType: z.string().optional(),
            }),
          )
          .optional(),
        lookbackDays: z.number().int().min(1).max(60).optional(),
        userUid: z.string().optional(),
        phone: z.string().optional(),
      })
      .parse(request.body ?? {});

    const data = await imapMonitorService.fetchRepliesAndInterviews({
      submissions: body.submissions,
      lookbackDays: body.lookbackDays,
    });

    // Automatically refund the user for any bounced submission emails (idempotent per receiptId)
    const refundedReceipts: string[] = [];
    let updatedWallet: { balanceCents: number; balanceDollars: string } | undefined;
    if (data.bouncedReceiptIds.length > 0 && (body.userUid || body.phone)) {
      const digits = (body.phone || '27658016132').replace(/[^\d]/g, '') || '27658016132';
      const customerId = body.userUid || `webchat-${digits}`;
      for (const receiptId of data.bouncedReceiptIds) {
        const subMeta = body.submissions?.find(
          (s) => s.receiptId.toLowerCase() === receiptId.toLowerCase(),
        );
        const recorded = deps.repository.getDeliveredReceipt(receiptId);
        const refundCents = await deps.repository.getAgentCostPerSubmissionCents(
          (subMeta?.agentType as AgentType) || recorded?.agentType || AgentType.JOB_AGENT,
        );
        const creditRes = await deps.repository.addWalletCredits(
          recorded?.customerId || customerId,
          refundCents,
          `bounce-refund:${receiptId.toUpperCase()}`,
          recorded?.userUid || body.userUid,
        );
        if (creditRes.credited) {
          refundedReceipts.push(receiptId);
        }
        updatedWallet = {
          balanceCents: creditRes.balanceCents,
          balanceDollars: creditRes.balanceDollars,
        };
      }
    }

    return { ok: true, data: { ...data, refundedReceipts, wallet: updatedWallet } };
  });

  // Periodic background bounce-refund & interview-invite WhatsApp alert sweep for all agencies
  if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
    const notifiedInterviewIds = new Set<string>();
    const runBounceSweep = async () => {
      try {
        const res = await imapMonitorService.fetchRepliesAndInterviews({ lookbackDays: 7 });
        for (const receiptId of res.bouncedReceiptIds) {
          const recorded = deps.repository.getDeliveredReceipt(receiptId);
          if (!recorded) continue;
          const refundCents = await deps.repository.getAgentCostPerSubmissionCents(
            recorded.agentType,
          );
          const creditRes = await deps.repository.addWalletCredits(
            recorded.customerId,
            refundCents,
            `bounce-refund:${receiptId.toUpperCase()}`,
            recorded.userUid,
          );
          if (creditRes.credited && recorded.phoneDigits && deps.whatsappService) {
            await deps.whatsappService
              .sendText(
                recorded.phoneDigits,
                `💰 *Bounce Refund:* \`$${(refundCents / 100).toFixed(2)}\` was automatically refunded to your wallet because your email to ${recorded.targetEmail || 'the recipient'} (${receiptId}) bounced.\nNew Balance: \`$${creditRes.balanceDollars}\``,
              )
              .catch(() => undefined);
          }
        }

        for (const interview of res.interviews || []) {
          if (!interview.receiptId || notifiedInterviewIds.has(interview.id)) continue;
          const recorded = deps.repository.getDeliveredReceipt(interview.receiptId);
          if (!recorded?.phoneDigits || !deps.whatsappService) continue;
          notifiedInterviewIds.add(interview.id);
          const webBase = (
            process.env.PUBLIC_WEB_URL ||
            process.env.FRONTEND_URL ||
            'https://nexora.empirelabs.digital'
          ).replace(/\/+$/, '');
          await deps.whatsappService
            .sendText(
              recorded.phoneDigits,
              `🎉 *Interview Invite!* ${interview.companyName} replied regarding your application (${interview.receiptId}):\n_${interview.subject}_\n\nOpen ${webBase}/app or reply here to respond.`,
            )
            .catch(() => undefined);
        }
      } catch {
        // non-fatal
      }
    };
    const bounceSweepTimer = setInterval(
      () => void runExclusiveScheduledJob('bounce-sweep', 9 * 60 * 1000, runBounceSweep),
      10 * 60 * 1000,
    );
    bounceSweepTimer.unref();
    app.addHook('onClose', async () => {
      clearInterval(bounceSweepTimer);
    });
  }

  app.post('/api/v1/submissions/reply', { preHandler: [requireAuthenticated] }, async (request) => {
    const body = z
      .object({
        receiptId: z.string().min(1),
        to: z.string().email(),
        subject: z.string().min(1),
        message: z.string().min(1),
        companyName: z.string().optional(),
        senderName: z.string().optional(),
        inReplyTo: z.string().optional(),
        references: z.array(z.string()).optional(),
        attachments: z
          .array(
            z.object({
              fileName: z.string().min(1),
              mimeType: z.string().min(1),
              contentBase64: z.string().min(1),
            }),
          )
          .optional(),
      })
      .parse(request.body);

    const sent = await imapMonitorService.sendSubmissionFollowUp(body);
    return { ok: true, data: sent };
  });

  app.post('/api/v1/jobs/match-from-cv', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const body = z
      .object({
        cvFilePath: z.string().optional(),
        cvText: z.string().optional(),
        targetRole: z.string().optional(),
        additionalNotes: z.string().optional(),
        targetCountry: z.string().optional(),
        limit: z.number().int().min(1).max(20).optional(),
      })
      .parse(request.body ?? {});

    let cvText = (body.cvText || '').trim();
    if (!cvText && body.cvFilePath) {
      const resolvedPath = path.resolve(process.cwd(), body.cvFilePath);
      const buf = await fs.readFile(resolvedPath);
      if (resolvedPath.toLowerCase().endsWith('.pdf')) {
        const parsed = await pdfParse(buf);
        cvText = (parsed?.text || '').trim();
      } else {
        cvText = buf.toString('utf8').trim();
      }
    }

    if (!cvText) {
      return reply.status(400).send({ ok: false, error: 'Could not extract text from CV' });
    }

    const aiProfile = await extractCvJobProfileWithAI(
      cvText,
      body.targetRole,
      body.additionalNotes,
      'cv-match-api',
      body.targetCountry,
    );
    const searchRole = aiProfile?.primaryTitle || body.targetRole || 'Professional';
    const searchTitles = aiProfile?.matchingTitles || [searchRole];
    const limit = body.limit ?? 5;

    const searchRes = await jobSearchApiService.searchJobs({
      role: searchRole,
      searchTitles,
      skills: aiProfile?.coreSkills,
      candidateYearsExperience: aiProfile?.yearsExperience,
      cvText,
      isTechRole: aiProfile?.isTechRole,
      recommendedEmployers: aiProfile?.recommendedEmployers,
      targetCountry: body.targetCountry,
      limit,
    });

    return {
      ok: true,
      data: {
        extractedTextLength: cvText.length,
        extractedTextPreview: cvText.slice(0, 400),
        aiProfile,
        titlesUsed: searchTitles,
        sourcesUsed: searchRes.sourcesUsed,
        jobs: searchRes.jobs.slice(0, limit).map((j) => ({
          title: j.title,
          company: j.company,
          location: j.location,
          source: j.source,
          url: j.applyUrl || j.url,
          contactEmail: j.contactEmail,
          matchScore: j.matchScore,
        })),
      },
    };
  });

  app.post('/api/v1/documents/extract', { preHandler: [requireAuthenticated] }, async (request) => {
    const body = z
      .object({
        files: z
          .array(
            z.object({
              fileName: z.string().min(1),
              mimeType: z.string().default('application/octet-stream'),
              contentBase64: z.string().min(1),
            }),
          )
          .min(1)
          .max(10),
      })
      .parse(request.body);

    const results = await Promise.all(
      body.files.map(async (f) => {
        const buffer = Buffer.from(f.contentBase64, 'base64');
        const extractedText = await deps.documentService
          .extractTextOnly(buffer, f.mimeType, f.fileName)
          .catch(() => '');
        return {
          fileName: f.fileName,
          mimeType: f.mimeType,
          fileSizeBytes: buffer.byteLength,
          extractedText: extractedText.slice(0, 12000),
          charCount: extractedText.length,
        };
      }),
    );

    return { ok: true, data: results };
  });

  app.post('/api/v1/submissions/inbound-webhook', { preHandler: [requireAdminAuth] }, async (request) => {
    const body = z
      .object({
        from: z.string().min(1),
        to: z.string().optional(),
        subject: z.string().default('(No Subject)'),
        body: z.string().default(''),
        text: z.string().optional(),
        receiptId: z.string().optional(),
      })
      .parse(request.body);

    const saved = imapMonitorService.recordInboundWebhookReply({
      from: body.from,
      to: body.to,
      subject: body.subject,
      body: body.body || body.text || '',
      receiptId: body.receiptId,
    });
    return { ok: true, data: saved };
  });

  app.get('/api/v1/email/preview', async (_request, reply) => {
    const { previewApplicationEmailHtml } = await import('../tools/email.service');
    const html = previewApplicationEmailHtml();
    reply.header('Content-Type', 'text/html; charset=utf-8');
    return reply.send(html);
  });

  app.get('/api/v1/documents/download/:fileName', async (request, reply) => {
    const params = z.object({ fileName: z.string() }).parse(request.params);
    const safeName = path.basename(params.fileName);
    const isTestEnv = process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development' || Boolean(process.env.VITEST);
    if (!isTestEnv) {
      const token = (request.query as { token?: string } | undefined)?.token;
      if (!verifySignedAssetToken('documents', safeName, token)) {
        return reply.status(401).send({ ok: false, error: 'A valid signed URL is required' });
      }
    }
    const primaryPath = path.resolve(
      process.cwd(),
      'node_modules',
      '.cache',
      'nexora-documents',
      safeName,
    );
    const fallbackPath = path.resolve(process.cwd(), 'storage', 'documents', safeName);
    let buffer: Buffer | null = await fs
      .readFile(primaryPath)
      .catch(() => fs.readFile(fallbackPath))
      .catch(() => null);
    let contentType = safeName.toLowerCase().endsWith('.png')
      ? 'image/png'
      : /\.(jpe?g)$/i.test(safeName)
        ? 'image/jpeg'
        : safeName.toLowerCase().endsWith('.webp')
          ? 'image/webp'
          : 'application/pdf';
    if (!buffer) {
      const remote = await downloadFromFirebaseStorage(`documents/${safeName}`);
      if (remote) {
        buffer = remote.buffer;
        if (remote.contentType) contentType = remote.contentType;
      }
    }
    if (!buffer) {
      const matchedDoc = platformStore
        .getState()
        .supportingDocuments.find((d) => d.fileName === safeName || d.storedFileName === safeName);
      if (matchedDoc) {
        if (matchedDoc.downloadUrl && /^https?:\/\//i.test(matchedDoc.downloadUrl)) {
          return reply.redirect(matchedDoc.downloadUrl);
        }
        const remoteByStored = await downloadFromFirebaseStorage(`documents/${matchedDoc.storedFileName}`);
        if (remoteByStored) {
          buffer = remoteByStored.buffer;
          if (remoteByStored.contentType) contentType = remoteByStored.contentType;
        }
      }
    }
    if (!buffer) {
      return reply.status(404).send({ ok: false, error: 'Document not found' });
    }
    reply.header('Content-Type', contentType);
    reply.header('Content-Disposition', `inline; filename="${safeName}"`);
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    reply.header('Content-Security-Policy', 'frame-ancestors *');
    return reply.send(buffer);
  });

  registerPlatformRoutes(app, { openclawService: deps.openclawService, repository: deps.repository });
  registerHireAgentRoutes(app);

  app.post('/api/v1/tasks/delete', { preHandler: [requireAuthenticated] }, async (request) => {
    const body = z
      .object({
        conversationId: z.string().optional(),
        userUid: z.string().optional(),
        userEmail: z.string().optional(),
        receiptIds: z.array(z.string()).optional(),
      })
      .parse(request.body ?? {});

    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
      const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
      const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

      const deleteByCollection = async (
        collection: string,
        predicate: (fields: Record<string, any>, docName: string) => boolean,
      ) => {
        try {
          const res = await fetch(`${base}/${collection}?pageSize=300&key=${apiKey}`, {
            signal: AbortSignal.timeout(6000),
          });
          if (!res.ok) return;
          const json = (await res.json()) as {
            documents?: Array<{ name: string; fields?: Record<string, any> }>;
          };
          const toDelete = (json.documents || []).filter((d) =>
            predicate(d.fields || {}, d.name),
          );
          await Promise.all(
            toDelete.map((d) =>
              fetch(`https://firestore.googleapis.com/v1/${d.name}?key=${apiKey}`, {
                method: 'DELETE',
                signal: AbortSignal.timeout(5000),
              }).catch(() => undefined),
            ),
          );
        } catch {
          // non-fatal
        }
      };

      await Promise.all([
        deleteByCollection('nexora_submissions', (f) => {
          const conv = f.conversationId?.stringValue || '';
          const email = (f.customerEmail?.stringValue || '').toLowerCase();
          const targets: string[] = (f.targets?.arrayValue?.values || []).map(
            (v: any) => v.stringValue || '',
          );
          if (body.conversationId && conv === body.conversationId) return true;
          if (
            body.receiptIds?.length &&
            body.receiptIds.some((rid) => targets.some((t) => t.includes(rid)))
          ) {
            return true;
          }
          if (!body.conversationId && body.userEmail && email === body.userEmail.toLowerCase()) {
            return true;
          }
          return false;
        }),
        deleteByCollection('nexora_messages', (f) => {
          const conv = f.conversationId?.stringValue || '';
          return Boolean(body.conversationId && conv === body.conversationId);
        }),
      ]);
    }

    return { ok: true };
  });

  registerPitchRoomRoutes(app);
  registerClientEmailRoutes(app);
  registerVapiRoutes(app, {
    repository: deps.repository,
    customerService: deps.customerService,
    orchestratorService: deps.orchestratorService,
    whatsappService: deps.whatsappService,
  });
  registerLiveInterviewWebSocket(app);

  // ============================================================================
  // AI Sales & Marketing Agent ("Grow My Business" B2B Outreach & Auto-Reply)
  // ============================================================================

  app.post('/api/v1/grow-business/analyze-website', { preHandler: [requireAuthenticated] }, async (request) => {
    const body = z.object({ websiteUrl: z.string().min(3) }).parse(request.body ?? {});
    const data = await businessGrowthService.analyzeWebsiteForAutofill(body.websiteUrl);
    return { ok: true, data };
  });

  app.get('/api/v1/grow-business/campaigns', { preHandler: [requireAuthenticated] }, async (request) => {
    const q = z.object({ userUid: z.string().optional() }).parse(request.query ?? {});
    const campaigns = await businessGrowthService.listCampaigns(q.userUid);
    return { ok: true, data: campaigns };
  });

  const createCampaignJobs = new Map<
    string,
    {
      jobId: string;
      status: 'RUNNING' | 'DONE' | 'ERROR';
      step: number;
      phase: string;
      detail: string;
      percent: number;
      data?: any;
      error?: string;
      createdAt: number;
    }
  >();

  app.post('/api/v1/grow-business/campaigns', { preHandler: [requireAuthenticated] }, async (request) => {
    const body = z
      .object({
        userUid: z.string().min(1).default('guest-user'),
        ownerName: z.string().min(1),
        ownerEmail: z.string().email(),
        ownerWhatsApp: z.string().optional(),
        companyName: z.string().min(1),
        websiteUrl: z.string().optional(),
        companyProfileText: z.string().optional(),
        uploadedFile: z
          .object({
            fileName: z.string().min(1),
            mimeType: z.string().min(1),
            contentBase64: z.string().min(1),
          })
          .optional(),
        targetCustomer: z.string().min(2),
        targetRegion: z.string().optional(),
        bookingLink: z.string().optional(),
        representativeTwinEnabled: z.boolean().optional(),
        representativeFaceId: z.string().optional(),
        representativeFaceName: z.string().optional(),
        representativeFaceThumbnailUrl: z.string().optional(),
        representativeVoiceId: z.string().optional(),
        representativeVoiceName: z.string().optional(),
        representativeMaxMinutesPerCall: z.number().int().min(1).max(30).optional(),
        outreachMode: z.enum(['REVIEW_BEFORE_SEND', 'AUTO_SEND']).optional(),
        autoReplyMode: z.enum(['DRAFT_FOR_APPROVAL', 'AUTO_REPLY']).optional(),
        dailyLimit: z.number().int().min(1).max(50).optional(),
        reportHourLocal: z.number().int().min(0).max(23).optional(),
        async: z.boolean().optional(),
      })
      .parse(request.body ?? {});

    if (body.async) {
      const jobId = `bgjob-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      createCampaignJobs.set(jobId, {
        jobId,
        status: 'RUNNING',
        step: 0,
        phase: 'Starting Nexora AI Agent',
        detail: `Initializing campaign for ${body.companyName}...`,
        percent: 8,
        createdAt: Date.now(),
      });
      void businessGrowthService
        .createCampaignAndBuildKit(body, (update) => {
          const entry = createCampaignJobs.get(jobId);
          if (entry && entry.status === 'RUNNING') {
            entry.step = update.step;
            entry.phase = update.phase;
            entry.detail = update.detail;
            entry.percent = update.percent;
          }
        })
        .then((campaign) => {
          const entry = createCampaignJobs.get(jobId);
          if (entry) {
            entry.status = 'DONE';
            entry.step = 4;
            entry.phase = 'Campaign Ready';
            entry.detail = `"${campaign.companyName}" is ready.`;
            entry.percent = 100;
            entry.data = campaign;
          }
        })
        .catch((err: any) => {
          const entry = createCampaignJobs.get(jobId);
          if (entry) {
            entry.status = 'ERROR';
            entry.error = err?.message || 'Could not create campaign';
          }
        });

      return { ok: true, async: true, jobId, status: 'RUNNING' };
    }

    const campaign = await businessGrowthService.createCampaignAndBuildKit(body);
    return { ok: true, data: campaign };
  });

  app.get('/api/v1/grow-business/campaigns/jobs/:jobId', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ jobId: z.string().min(1) }).parse(request.params);
    const job = createCampaignJobs.get(params.jobId);
    if (!job) {
      return reply.status(404).send({ ok: false, error: 'Campaign build job not found' });
    }
    return {
      ok: true,
      jobId: job.jobId,
      status: job.status,
      step: job.step,
      phase: job.phase,
      detail: job.detail,
      percent: job.percent,
      data: job.data,
      error: job.error,
    };
  });

  app.patch('/api/v1/grow-business/campaigns/:id', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        status: z.enum(['ACTIVE', 'PAUSED', 'DRAFT']).optional(),
        outreachMode: z.enum(['REVIEW_BEFORE_SEND', 'AUTO_SEND']).optional(),
        autoReplyMode: z.enum(['DRAFT_FOR_APPROVAL', 'AUTO_REPLY']).optional(),
        dailyLimit: z.number().int().min(1).max(50).optional(),
        bookingLink: z.string().optional(),
        ownerName: z.string().optional(),
        ownerWhatsApp: z.string().optional(),
        companyKnowledgeText: z.string().optional(),
        appendContext: z.string().optional(),
        regenerateKit: z.boolean().optional(),
        targetCustomer: z.string().optional(),
        targetRegion: z.string().optional(),
        reportHourLocal: z.number().int().min(0).max(23).optional(),
        representativeTwinEnabled: z.boolean().optional(),
        representativeFaceId: z.string().optional(),
        representativeFaceName: z.string().optional(),
        representativeFaceThumbnailUrl: z.string().optional(),
        representativeVoiceId: z.string().optional(),
        representativeVoiceName: z.string().optional(),
        representativeMaxMinutesPerCall: z.number().int().min(1).max(30).optional(),
        emailSequence: z
          .array(
            z.object({
              step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
              delayDays: z.number().int().min(0).max(30),
              label: z.string(),
              subject: z.string(),
              body: z.string(),
            }),
          )
          .optional(),
        faqRules: z
          .array(
            z.object({
              id: z.string(),
              question: z.string(),
              approvedAnswer: z.string(),
            }),
          )
          .optional(),
        doNotPromiseRules: z.array(z.string()).optional(),
      })
      .parse(request.body ?? {});

    try {
      const updated = await businessGrowthService.updateCampaign(params.id, body);
      return { ok: true, data: updated };
    } catch {
      return reply.status(404).send({ ok: false, error: 'Campaign not found' });
    }
  });

  app.delete('/api/v1/grow-business/campaigns/:id', { preHandler: [requireAuthenticated] }, async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const deleted = await businessGrowthStore.deleteCampaign(params.id);
    return { ok: true, deleted };
  });

  app.post('/api/v1/grow-business/campaigns/:id/rebuild-kit', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    try {
      const updated = await businessGrowthService.rebuildOutreachKit(params.id);
      return { ok: true, data: updated };
    } catch {
      return reply.status(404).send({ ok: false, error: 'Campaign not found' });
    }
  });

  app.get('/api/v1/grow-business/campaigns/:id/leads', { preHandler: [requireAuthenticated] }, async (request) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const leads = await businessGrowthService.listLeads(params.id);
    return { ok: true, data: attachSignedScreenshotUrls(leads) };
  });

  app.post('/api/v1/grow-business/campaigns/:id/leads/manual', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        rawEmails: z.string().optional(),
        leads: z
          .array(
            z.object({
              email: z.string().email(),
              companyName: z.string().optional(),
              contactName: z.string().optional(),
              location: z.string().optional(),
            }),
          )
          .optional(),
        autoDispatch: z.boolean().optional(),
      })
      .parse(request.body ?? {});

    try {
      const result = await businessGrowthService.addManualLeads(params.id, body);
      return { ok: true, data: result };
    } catch (err) {
      return reply.status(400).send({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to add manual leads',
      });
    }
  });

  const discoverJobs = new Map<
    string,
    {
      jobId: string;
      campaignId: string;
      status: 'RUNNING' | 'DONE' | 'ERROR';
      data?: unknown;
      error?: string;
      createdAt: number;
    }
  >();

  app.post('/api/v1/grow-business/campaigns/:id/discover', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        limit: z.number().int().min(1).max(50).optional(),
        autoDispatch: z.boolean().optional(),
        async: z.boolean().optional(),
      })
      .parse(request.body ?? {});

    if (body.async) {
      const jobId = `disc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      discoverJobs.set(jobId, {
        jobId,
        campaignId: params.id,
        status: 'RUNNING',
        createdAt: Date.now(),
      });
      void businessGrowthService
        .discoverLeadsForCampaign(params.id, {
          limit: body.limit,
          autoDispatch: body.autoDispatch,
        })
        .then((result) => {
          const entry = discoverJobs.get(jobId);
          if (entry) {
            entry.status = 'DONE';
            entry.data = result;
          }
        })
        .catch((err: any) => {
          const entry = discoverJobs.get(jobId);
          if (entry) {
            entry.status = 'ERROR';
            entry.error = err?.message || 'Lead discovery failed';
          }
        });
      return { ok: true, async: true, jobId, status: 'RUNNING' };
    }

    try {
      const result = await businessGrowthService.discoverLeadsForCampaign(params.id, {
        limit: body.limit,
        autoDispatch: body.autoDispatch,
      });
      return { ok: true, data: result };
    } catch {
      return reply.status(404).send({ ok: false, error: 'Campaign not found' });
    }
  });

  app.get('/api/v1/grow-business/campaigns/:id/discover/:jobId', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1), jobId: z.string().min(1) }).parse(request.params);
    const job = discoverJobs.get(params.jobId);
    if (!job || job.campaignId !== params.id) {
      return reply.status(404).send({ ok: false, error: 'Discovery job not found' });
    }
    return {
      ok: true,
      jobId: job.jobId,
      status: job.status,
      data: job.data,
      error: job.error,
    };
  });

  app.post('/api/v1/grow-business/campaigns/:id/leads/approve', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        leadIds: z.array(z.string()).optional(),
        overrides: z
          .record(
            z.object({
              subject: z.string().optional(),
              body: z.string().optional(),
              contactEmail: z.string().email().optional(),
            }),
          )
          .optional(),
      })
      .parse(request.body ?? {});
    try {
      const result = await businessGrowthService.approveAndSendLeads(params.id, body);
      return { ok: true, data: attachSignedScreenshotUrls(result) };
    } catch {
      return reply.status(404).send({ ok: false, error: 'Campaign not found' });
    }
  });

  app.post('/api/v1/grow-business/campaigns/:id/leads/:leadId/skip', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1), leadId: z.string().min(1) }).parse(request.params);
    try {
      const lead = await businessGrowthService.skipLead(params.id, params.leadId);
      return { ok: true, data: attachSignedScreenshotUrls(lead) };
    } catch {
      return reply.status(404).send({ ok: false, error: 'Lead not found' });
    }
  });

  app.post('/api/v1/grow-business/campaigns/:id/poll-inbox', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    try {
      const result = await businessGrowthService.pollInboxAndAutoReply(params.id);
      return { ok: true, data: result };
    } catch {
      return reply.status(404).send({ ok: false, error: 'Campaign not found' });
    }
  });

  app.post('/api/v1/grow-business/campaigns/:id/social-posts', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    try {
      const posts = await businessGrowthService.generateSelfPromoSocialPosts(params.id);
      return { ok: true, data: posts };
    } catch {
      return reply.status(404).send({ ok: false, error: 'Campaign not found' });
    }
  });

  app.get('/api/v1/referrals/summary', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const query = z.object({ userUid: z.string().min(1) }).parse(request.query);
    if (!query.userUid || query.userUid === 'guest-user') {
      return reply.status(400).send({ ok: false, error: 'Valid signed-in userUid required' });
    }
    return { ok: true, data: deps.repository.getReferralSummary(query.userUid) };
  });

  app.post('/api/v1/referrals/claim', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        referrerUid: z.string().min(1),
      })
      .parse(request.body ?? {});
    const res = await deps.repository.claimReferralBonus(body.userUid, body.referrerUid);
    if (!res.claimed && res.reason === 'invalid_user') {
      return reply.status(400).send({ ok: false, error: 'Invalid user or referrer' });
    }
    return { ok: true, data: res };
  });

  app.post(
    '/api/v1/grow-business/campaigns/:id/leads/:leadId/approve-reply',
    { preHandler: [requireAuthenticated] }, async (request, reply) => {
      const params = z.object({ id: z.string().min(1), leadId: z.string().min(1) }).parse(request.params);
      const body = z
        .object({
          subject: z.string().optional(),
          body: z.string().optional(),
        })
        .parse(request.body ?? {});
      try {
        const lead = await businessGrowthService.approveAndSendLeadReply(
          params.id,
          params.leadId,
          body,
        );
        return { ok: true, data: attachSignedScreenshotUrls(lead) };
      } catch {
        return reply.status(404).send({ ok: false, error: 'Lead or campaign not found' });
      }
    },
  );

  app.post('/api/v1/grow-business/campaigns/:id/whatsapp-report', { preHandler: [requireAuthenticated] }, async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    try {
      const result = await businessGrowthService.sendDailyWhatsAppReport(params.id);
      return { ok: true, data: result };
    } catch {
      return reply.status(404).send({ ok: false, error: 'Campaign not found' });
    }
  });

  // Public AI Representative Sales Room Routes
  app.get('/api/v1/sales-room/:slug', async (request, reply) => {
    const params = z.object({ slug: z.string().min(1) }).parse(request.params);
    const room = await businessGrowthService.getPublicSalesRoom(params.slug);
    if (!room) {
      return reply.status(404).send({ ok: false, error: 'Sales Room not found' });
    }
    return { ok: true, data: room };
  });

  app.post('/api/v1/sales-room/:slug/chat', async (request, reply) => {
    const params = z.object({ slug: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        question: z.string().min(1),
        visitorName: z.string().optional(),
        history: z
          .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() }))
          .optional(),
      })
      .parse(request.body ?? {});

    const res = await businessGrowthService.answerSalesRoomQuestion(params.slug, body);
    if (!res.ok) {
      return reply.status(res.status || 404).send({ ok: false, error: res.error });
    }
    return { ok: true, data: { answer: res.answer, suggestedActions: res.suggestedActions } };
  });

  app.post('/api/v1/sales-room/:slug/tavus/start', async (request, reply) => {
    const params = z.object({ slug: z.string().min(1) }).parse(request.params);
    const body = z.object({ visitorName: z.string().optional() }).parse(request.body ?? {});
    const res = await businessGrowthService.startSalesRoomTwinCall(params.slug, body);
    if (!res.ok) {
      return reply.status(res.status || 500).send({ ok: false, error: res.error });
    }
    return {
      ok: true,
      data: {
        conversationId: res.conversationId,
        conversationUrl: res.conversationUrl,
        replicaId: res.replicaId,
        replicaName: res.replicaName,
        maxDurationSeconds: res.maxDurationSeconds,
      },
    };
  });

  app.post('/api/v1/sales-room/:slug/tavus/end', async (request) => {
    const body = z.object({ conversationId: z.string().min(1) }).parse(request.body ?? {});
    await businessGrowthService.endSalesRoomTwinCall(body.conversationId);
    return { ok: true };
  });

  app.post('/api/v1/sales-room/:slug/book', async (request, reply) => {
    const params = z.object({ slug: z.string().min(1) }).parse(request.params);
    const body = z
      .object({
        name: z.string().min(1),
        email: z.string().email(),
        company: z.string().optional(),
        phone: z.string().optional(),
        notes: z.string().optional(),
      })
      .parse(request.body ?? {});
    const res = await businessGrowthService.bookSalesRoomCallback(params.slug, body);
    if (!res.ok) {
      return reply.status(res.status || 404).send({ ok: false, error: res.error });
    }
    return { ok: true, data: res.lead };
  });

  return app;
}
