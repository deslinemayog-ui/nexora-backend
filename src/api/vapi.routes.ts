import crypto from 'crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../config/env';
import { requireAdminAuth } from '../middleware/auth.middleware';
import {
  buildNexoraVapiAssistantConfig,
  buildVapiToolDefinitions,
  createOutboundVapiCall,
  getVapiPublicBaseUrl,
  syncNexoraVapiAssistant,
} from '../modules/vapi/vapi.assistant-config';
import { VapiVoiceService, type VapiServiceDependencies } from '../modules/vapi/vapi.service';
import { whatsappVapiCallBridge } from '../modules/vapi/whatsapp-calling.bridge';
import { vapiStore } from '../modules/vapi/vapi.store';
import type { VapiWebhookRequest } from '../modules/vapi/vapi.types';

function verifyVapiSecret(request: FastifyRequest, reply: FastifyReply): boolean {
  const configuredSecret = (process.env.VAPI_WEBHOOK_SECRET || env.VAPI_WEBHOOK_SECRET || '').trim();
  const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  if (!configuredSecret) {
    if (isTestEnv) return true;
    void reply.status(401).send({
      ok: false,
      error: 'VAPI_WEBHOOK_SECRET is not configured.',
    });
    return false;
  }

  const incoming = String(request.headers['x-vapi-secret'] || '').trim();
  const a = Buffer.from(incoming, 'utf8');
  const b = Buffer.from(configuredSecret, 'utf8');
  const matches = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!matches) {
    void reply.status(401).send({
      ok: false,
      error: 'Invalid x-vapi-secret header.',
    });
    return false;
  }
  return true;
}

export function registerVapiRoutes(
  app: FastifyInstance,
  deps: VapiServiceDependencies,
): VapiVoiceService {
  const vapiService = new VapiVoiceService(deps);

  const healthHandler = async () => ({
    ok: true,
    service: 'nexora-vapi-voice-agent',
    assistantConfigured: Boolean(process.env.VAPI_ASSISTANT_ID || env.VAPI_ASSISTANT_ID),
    vapiApiConfigured: Boolean(process.env.VAPI_API_KEY || env.VAPI_API_KEY),
    whatsappCallingBridge: whatsappVapiCallBridge.getStatus(),
    timestamp: new Date().toISOString(),
  });

  // Health endpoints (matching both Nexora /api/v1/vapi/* and cyphercreative-backend /api/vapi/*)
  app.get('/api/v1/vapi/health', healthHandler);
  app.get('/api/vapi/health', healthHandler);

  // Main Vapi tool-calls webhook — always returns HTTP 200 `{ results: [...] }` per Vapi spec
  const toolsHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!verifyVapiSecret(request, reply)) return;
    const body = (request.body ?? {}) as VapiWebhookRequest;
    const output = await vapiService.handleToolCalls(body);
    return reply.status(200).send(output);
  };

  app.post('/api/v1/vapi/tools', toolsHandler);
  app.post('/api/vapi/tools', toolsHandler);
  app.post('/api/v1/vapi/users/phone', toolsHandler);
  app.post('/api/vapi/users/phone', toolsHandler);

  // Unified Vapi Server URL webhook (tool-calls, assistant-request, status-update, end-of-call-report)
  const webhookHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!verifyVapiSecret(request, reply)) return;
    const body = (request.body ?? {}) as VapiWebhookRequest;
    const output = await vapiService.handleServerWebhook(body);
    return reply.status(200).send(output);
  };

  app.post('/api/v1/vapi/webhook', webhookHandler);
  app.post('/api/vapi/webhook', webhookHandler);

  // Public blueprint endpoint so you can copy/paste or inspect exact Vapi Assistant + Tool JSON contracts
  app.get('/api/v1/vapi/blueprint', async (request) => {
    const q = z.object({ baseUrl: z.string().url().optional() }).parse(request.query ?? {});
    const resolvedBase = getVapiPublicBaseUrl(q.baseUrl);
    return {
      ok: true,
      data: {
        baseUrl: resolvedBase,
        endpoints: {
          health: `${resolvedBase}/api/v1/vapi/health`,
          tools: `${resolvedBase}/api/v1/vapi/tools`,
          webhook: `${resolvedBase}/api/v1/vapi/webhook`,
        },
        assistant: buildNexoraVapiAssistantConfig({ baseUrl: resolvedBase }),
        tools: buildVapiToolDefinitions(resolvedBase),
      },
    };
  });

  // Admin: list recent calls & voice-triggered application jobs
  app.get('/api/v1/vapi/calls', { preHandler: [requireAdminAuth] }, async (request) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).optional() }).parse(request.query ?? {});
    return {
      ok: true,
      data: vapiStore.listRecentCalls(q.limit ?? 50),
    };
  });

  app.get('/api/v1/vapi/jobs', { preHandler: [requireAdminAuth] }, async (request) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).optional() }).parse(request.query ?? {});
    return {
      ok: true,
      data: vapiStore.listRecentJobs(q.limit ?? 50),
    };
  });

  // Admin: one-click create or update the Nexora AI Voice Assistant in Vapi REST API
  app.post('/api/v1/vapi/sync-assistant', { preHandler: [requireAdminAuth] }, async (request, reply) => {
    const body = z
      .object({
        assistantId: z.string().optional(),
        baseUrl: z.string().url().optional(),
      })
      .parse(request.body ?? {});
    const res = await syncNexoraVapiAssistant(body);
    if (!res.ok) {
      return reply.status(400).send({ ok: false, error: res.error });
    }
    return { ok: true, data: res };
  });

  // Admin: initiate an outbound Vapi phone call
  app.post('/api/v1/vapi/outbound-call', { preHandler: [requireAdminAuth] }, async (request, reply) => {
    const body = z
      .object({
        customerNumber: z.string().min(7).max(25),
        customerName: z.string().max(120).optional(),
        assistantId: z.string().optional(),
        phoneNumberId: z.string().optional(),
      })
      .parse(request.body ?? {});
    const res = await createOutboundVapiCall(body);
    if (!res.ok) {
      return reply.status(400).send({ ok: false, error: res.error });
    }
    return { ok: true, data: res };
  });

  return vapiService;
}
