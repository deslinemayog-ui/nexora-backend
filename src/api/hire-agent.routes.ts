import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hireAgentService } from '../modules/hire-agent/hire-agent.service';

export function registerHireAgentRoutes(app: FastifyInstance): void {
  // 1. Public pricing & portal config
  app.get('/api/v1/hire-agent/config', async () => {
    return {
      ok: true,
      data: await hireAgentService.getConfig(),
    };
  });

  // 2. Live Tavus stock faces (16 phoenix-4.5 humans) + user's custom avatars
  app.get('/api/v1/hire-agent/faces', async (request) => {
    const q = z.object({ userUid: z.string().optional() }).parse(request.query || {});
    const data = await hireAgentService.listFaces(q.userUid);
    return { ok: true, data };
  });

  // 2b. Live Tavus stock voices + user's cloned voices
  app.get('/api/v1/hire-agent/voices', async (request) => {
    const q = z.object({ userUid: z.string().optional() }).parse(request.query || {});
    const data = await hireAgentService.listVoices(q.userUid);
    return { ok: true, data };
  });

  // 2c. Clone user's own voice (in-browser mic recording, uploaded audio, or public audio URL)
  app.post('/api/v1/hire-agent/voices', async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        email: z.string().optional(),
        voiceName: z.string().min(2).max(80),
        description: z.string().max(300).optional(),
        trainingAudioUrl: z.string().optional(),
        audioBase64: z.string().optional(),
        audioMimeType: z.string().optional(),
        voiceConsentConfirmed: z.boolean(),
      })
      .parse(request.body || {});
    try {
      const data = await hireAgentService.createClonedVoice(body);
      return { ok: true, data };
    } catch (err: any) {
      const status = /consent|short|valid HTTPS|limit/i.test(err?.message || '') ? 400 : 502;
      return reply.status(status).send({ ok: false, error: err?.message || 'Failed to clone voice' });
    }
  });

  // 3. Dashboard state for authenticated Google user
  app.get('/api/v1/hire-agent/dashboard', async (request, reply) => {
    const q = z
      .object({
        userUid: z.string().min(1),
        email: z.string().optional(),
        displayName: z.string().optional(),
        photoUrl: z.string().optional(),
      })
      .parse(request.query || {});
    try {
      const data = await hireAgentService.getDashboard(q);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Failed to load dashboard' });
    }
  });

  // 4. Create custom avatar (Phoenix-4.5 image-to-face or video-to-face, $49 from wallet)
  app.post('/api/v1/hire-agent/avatars', async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        email: z.string().optional(),
        faceName: z.string().min(2).max(80),
        sourceType: z.enum(['image', 'video']),
        trainImageUrl: z.string().optional(),
        trainVideoUrl: z.string().optional(),
        imageBase64: z.string().optional(),
        imageMimeType: z.string().optional(),
        defaultVoiceId: z.string().optional(),
        likenessConsentConfirmed: z.boolean(),
      })
      .parse(request.body || {});
    try {
      const data = await hireAgentService.createCustomAvatar(body);
      return { ok: true, data };
    } catch (err: any) {
      const status = /Insufficient credits|consent|valid public/i.test(err?.message || '') ? 400 : 502;
      return reply.status(status).send({ ok: false, error: err?.message || 'Failed to create custom avatar' });
    }
  });

  // 5. Create reusable AI Agent profile (provisions Tavus PAL + @tavusinvite.com email)
  app.post('/api/v1/hire-agent/agents', async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        email: z.string().optional(),
        name: z.string().min(2).max(60),
        roleTitle: z.string().max(80).optional(),
        faceId: z.string().min(3),
        faceName: z.string().min(1).max(80),
        faceThumbnailUrl: z.string().optional(),
        voiceId: z.string().optional(),
        voiceName: z.string().optional(),
        systemPrompt: z.string().min(10).max(5000),
        greeting: z.string().max(500).optional(),
        disclosureEnabled: z.boolean().optional(),
      })
      .parse(request.body || {});
    try {
      const data = await hireAgentService.createAgentProfile(body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(502).send({ ok: false, error: err?.message || 'Failed to create AI agent' });
    }
  });

  app.delete('/api/v1/hire-agent/agents/:id', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const q = z.object({ userUid: z.string().min(1) }).parse(request.query || {});
    const deleted = await hireAgentService.deleteAgentProfile(q.userUid, params.id);
    if (!deleted) {
      return reply.status(404).send({ ok: false, error: 'Agent not found' });
    }
    return { ok: true };
  });

  // 6. Schedule or immediately dispatch an AI agent into Google Meet / Zoom / Teams / Tavus room
  app.post('/api/v1/hire-agent/meetings', async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        userEmail: z.string().email(),
        agentId: z.string().optional(),
        agentName: z.string().min(1).max(80),
        faceId: z.string().min(3),
        faceName: z.string().min(1).max(80),
        faceThumbnailUrl: z.string().optional(),
        voiceId: z.string().optional(),
        voiceName: z.string().optional(),
        title: z.string().min(2).max(120),
        meetingUrl: z.string().optional(),
        dispatchMode: z.enum(['NOW', 'SCHEDULED']),
        scheduledFor: z.string().optional(),
        maxDurationMinutes: z.number().min(5).max(240),
        instructions: z.string().min(5).max(5000),
        greeting: z.string().max(500).optional(),
        disclosureEnabled: z.boolean().optional(),
      })
      .parse(request.body || {});
    try {
      const data = await hireAgentService.createMeeting(body);
      return { ok: true, data };
    } catch (err: any) {
      const status = /Insufficient credits|valid|future/i.test(err?.message || '') ? 400 : 502;
      return reply.status(status).send({ ok: false, error: err?.message || 'Failed to create meeting' });
    }
  });

  // 7. Join a scheduled meeting immediately
  app.post('/api/v1/hire-agent/meetings/:id/join-now', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    try {
      const data = await hireAgentService.dispatchMeeting(params.id);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Failed to dispatch meeting' });
    }
  });

  // 8. End a live meeting (with unused-minute refund) or cancel a scheduled meeting (full refund)
  app.post('/api/v1/hire-agent/meetings/:id/end', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ userUid: z.string().min(1) }).parse(request.body || {});
    try {
      const data = await hireAgentService.endOrCancelMeeting(body.userUid, params.id);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Failed to end meeting' });
    }
  });

  // 9. Refresh live status & transcript from Tavus
  app.post('/api/v1/hire-agent/meetings/:id/sync', async (request, reply) => {
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    try {
      const data = await hireAgentService.syncMeetingStatus(params.id);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Failed to sync meeting' });
    }
  });

  // 10. Paystack credit purchase & verification
  app.post('/api/v1/hire-agent/credits/checkout', async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        email: z.string().email(),
        packageId: z.string().min(1),
        callbackUrl: z.string().optional(),
      })
      .parse(request.body || {});
    try {
      const data = await hireAgentService.initializeCreditsCheckout(body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Paystack checkout failed' });
    }
  });

  app.post('/api/v1/hire-agent/credits/verify', async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        email: z.string().optional(),
        reference: z.string().min(3),
      })
      .parse(request.body || {});
    try {
      const data = await hireAgentService.verifyCreditsCheckout(body);
      return { ok: true, data };
    } catch (err: any) {
      return reply.status(400).send({ ok: false, error: err?.message || 'Verification failed' });
    }
  });

  // 11. Tavus webhooks (meeting shutdown, transcript, perception analysis, custom face ready)
  app.post('/api/v1/hire-agent/webhooks/tavus', async (request) => {
    const payload = (request.body || {}) as Record<string, any>;
    await hireAgentService.handleTavusWebhook(payload);
    return { ok: true };
  });

  // 12. Fallback local media serving for uploaded custom avatar images
  app.get('/api/v1/hire-agent/media/:fileName', async (request, reply) => {
    const params = z.object({ fileName: z.string().min(1) }).parse(request.params);
    const media = await hireAgentService.readLocalMedia(params.fileName);
    if (!media) {
      return reply.status(404).send({ ok: false, error: 'Media not found' });
    }
    reply.header('Content-Type', media.contentType);
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    return reply.send(media.buffer);
  });
}
