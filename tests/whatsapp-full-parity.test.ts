import { describe, expect, it } from 'vitest';
import { AgentType } from '../src/database/types';
import {
  ConnectionStateSnapshot,
  ConnectionUpdateHandler,
  DeliveryUpdateHandler,
  IncomingMessageHandler,
  IWhatsAppProvider,
  OutgoingMessageReceipt,
  OutgoingWhatsAppMessage,
} from '../src/channels/whatsapp/whatsapp.types';
import { whatsappAuthService } from '../src/channels/whatsapp/whatsapp-auth.service';
import { MetaCloudWhatsAppClient } from '../src/channels/whatsapp/meta-cloud.client';
import {
  clearWhatsAppRuntimeConfigCache,
  isBlockedByWhatsAppDevMode,
  resolveActivePhoneNumberId,
  setWhatsAppRuntimeConfig,
} from '../src/channels/whatsapp/whatsapp-config.service';
import { formatForWhatsApp, splitWhatsAppChunks } from '../src/channels/whatsapp/whatsapp.formatter';
import { createNexoraApplication } from '../src/main';
import { platformStore } from '../src/modules/platform/platform.store';
import { pitchRoomService } from '../src/tools/pitch-room.service';

class MockWhatsAppProvider implements IWhatsAppProvider {
  public readonly providerName = 'mock-baileys';
  public readonly sentMessages: OutgoingWhatsAppMessage[] = [];
  private incomingHandler?: IncomingMessageHandler;

  public async start(): Promise<void> {}
  public async stop(): Promise<void> {}

  public async sendMessage(payload: OutgoingWhatsAppMessage): Promise<OutgoingMessageReceipt> {
    this.sentMessages.push(payload);
    return {
      externalMessageId: `wa-out-${this.sentMessages.length}`,
      recipientJid: payload.recipientJidOrNumber,
      timestamp: new Date(),
      status: 'SENT',
    };
  }

  public async sendTypingIndicator(): Promise<void> {}
  public async markMessageRead(): Promise<void> {}

  public getConnectionState(): ConnectionStateSnapshot {
    return { status: 'CONNECTED', reconnectAttempts: 0, connectedNumber: '+27658016132' };
  }

  public onIncomingMessage(handler: IncomingMessageHandler): void {
    this.incomingHandler = handler;
  }

  public onDeliveryUpdate(_handler: DeliveryUpdateHandler): void {}
  public onConnectionUpdate(_handler: ConnectionUpdateHandler): void {}
}

describe('WhatsApp Full Web-Parity Workforce (Auth Sync + All 5 Agents + Pitch Studio + Meeting Agent)', () => {
  it('formats markdown cleanly into native WhatsApp syntax and splits long replies cleanly', () => {
    const formatted = formatForWhatsApp(
      `### Investor Package Ready\n\n**Nexora AI** built your [Pitch Deck](https://example.com/deck.pdf) and room \`/pitch-room/nexora-ai\`.\n\n- Bullet 1\n- Bullet 2`,
    );
    expect(formatted).toContain('*Investor Package Ready*');
    expect(formatted).toContain('*Nexora AI*');
    expect(formatted).toContain('Pitch Deck: https://example.com/deck.pdf');
    expect(formatted).toContain('/pitch-room/nexora-ai');
    expect(formatted).toContain('• Bullet 1');

    const longText = Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1}: ${'x'.repeat(50)}`).join('\n\n');
    const chunks = splitWhatsAppChunks(longText, 1000);
    expect(chunks.length).toBeGreaterThan(4);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(1000);
    }
  });

  it('supports all 3 WhatsApp login/sync flows (Web LINK code, Magic Link + proactive confirmation, and Email OTP)', async () => {
    const waProvider = new MockWhatsAppProvider();
    const app = await createNexoraApplication({
      useInMemoryStores: true,
      whatsappProvider: waProvider,
      openclawExecutor: async (input) => ({
        runId: `run-${Date.now()}`,
        sessionKey: input.sessionKey,
        responseText: `[${input.agentType}] Ready to execute.`,
        tokensUsed: 50,
        toolCallsCount: 0,
        durationMs: 10,
        status: 'COMPLETED',
      }),
    });

    const phone = '+27829990001';
    const jid = '27829990001@s.whatsapp.net';

    // 1. MENU shows all 5 agents
    const menuRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-parity-menu-1',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'MENU',
    });
    expect(menuRes.responseText).toContain('AI Job Agent');
    expect(menuRes.responseText).toContain('Visa & Relocation Agent');
    expect(menuRes.responseText).toContain('Investor Agent & Pitch Studio');
    expect(menuRes.responseText).toContain('Scholarship Agent');
    expect(menuRes.responseText).toContain('Get an AI Video Agent');

    // 2. Web -> WhatsApp 1-tap code (LINK NX-XXXXXX)
    const createCodeRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/whatsapp/link/create-code',
      payload: {
        userUid: 'firebase-uid-lameck-1',
        email: 'lameck@nexora.africa',
        displayName: 'Lameck Ndhlovu',
      },
    });
    expect(createCodeRes.statusCode).toBe(200);
    const createdCode = createCodeRes.json().data.code as string;
    expect(createdCode).toMatch(/^NX-/);
    expect(createCodeRes.json().data.waMeUrl).toContain('wa.me/27658016132');

    const redeemTurn = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-parity-link-1',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: `LINK ${createdCode}`,
    });
    expect(redeemTurn.responseText).toContain('WhatsApp Successfully Linked');
    expect(whatsappAuthService.resolveIdentity(phone).userUid).toBe('firebase-uid-lameck-1');

    // Status API reflects linked phone
    const statusRes = await app.apiServer.inject({
      method: 'GET',
      url: '/api/v1/whatsapp/link/status?userUid=firebase-uid-lameck-1',
    });
    expect(statusRes.json().data.linked).toBe(true);
    expect(statusRes.json().data.phoneE164).toBe(phone);

    // 3. WhatsApp -> Web Magic Link + API completion pushes confirmation to WhatsApp
    const phone2 = '+27829990002';
    const magic = whatsappAuthService.createMagicLoginLink(phone2);
    expect(magic.url).toContain('waLink=');
    const beforeCount = waProvider.sentMessages.length;

    const completeRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/whatsapp/link/complete',
      payload: {
        token: magic.token,
        userUid: 'firebase-uid-founder-2',
        email: 'founder2@nexora.africa',
        displayName: 'Naledi',
      },
    });
    expect(completeRes.statusCode).toBe(200);
    expect(whatsappAuthService.resolveIdentity(phone2).userUid).toBe('firebase-uid-founder-2');
    expect(waProvider.sentMessages.length).toBeGreaterThan(beforeCount);
    expect(waProvider.sentMessages[waProvider.sentMessages.length - 1]?.text).toContain('Nexora AI Account Linked');

    // 4. Zero-browser Email OTP inside WhatsApp
    const phone3 = '+27829990003';
    const otpReq = await whatsappAuthService.requestEmailOtp(phone3, 'otpuser@nexora.africa');
    expect(otpReq.ok).toBe(true);
    expect(otpReq.devCode).toMatch(/^\d{6}$/);

    const otpVerify = await whatsappAuthService.verifyEmailOtp(phone3, otpReq.devCode!);
    expect(otpVerify.ok).toBe(true);
    if (otpVerify.ok) {
      expect(otpVerify.identity.email).toBe('otpuser@nexora.africa');
    }
  });

  it('runs all 5 agents on WhatsApp including CV vault sync, in-WhatsApp Investor Challenge, Autopilot, and Agent #5 Meeting Agent dispatch', async () => {
    const waProvider = new MockWhatsAppProvider();
    const app = await createNexoraApplication({
      useInMemoryStores: true,
      whatsappProvider: waProvider,
      openclawExecutor: async (input) => ({
        runId: `run-${Date.now()}`,
        sessionKey: input.sessionKey,
        responseText: `[${input.agentType}] Processed: ${String(input.userMessage || '').slice(0, 80)}`,
        tokensUsed: 90,
        toolCallsCount: 1,
        durationMs: 20,
        status: 'COMPLETED',
      }),
    });

    const phone = '+27827778888';
    const jid = '27827778888@s.whatsapp.net';
    const linkedUid = 'firebase-wa-all5-uid';

    whatsappAuthService.bindPhoneToWebAccount({
      phoneOrJid: phone,
      userUid: linkedUid,
      email: 'ceo@nexoratest.africa',
      displayName: 'Thabo Mokoena',
    });

    // Seed a real Pitch Room owned by this account so Investor Challenge runs on it
    pitchRoomService.upsertPitchRoomFromInvestorPackage({
      userUid: linkedUid,
      context: {
        companyName: 'SolarGrid AI',
        founderName: 'Thabo Mokoena',
        founderEmail: 'ceo@nexoratest.africa',
        industry: 'Climate & Energy AI',
        fundingStage: 'Seed',
        targetRaise: '$500,000',
        targetRegion: 'South Africa',
        traction: '42 commercial solar microgrids live',
      },
      slides: [
        { kicker: '01 · VISION', title: 'SolarGrid AI — Predictive Microgrid Control', subtitle: 'Cut commercial outage downtime by 60%' },
        { kicker: '02 · TRACTION', title: '42 Live Sites', bullets: ['$18k MRR', '80% gross margin'] },
      ],
      privateKnowledgeBase: 'SolarGrid AI operates 42 commercial sites at $18k MRR with 80% gross margin.',
    });

    // AGENT 1 (JOB_AGENT): Select 1 + upload CV -> syncs into Supporting Docs Vault under linkedUid
    const jobPick = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-1',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: '1',
    });
    expect(jobPick.routedAgent).toBe(AgentType.JOB_AGENT);

    const cvBuf = Buffer.from(
      'Curriculum Vitae\nThabo Mokoena\nceo@nexoratest.africa\nExperience: 7 years TypeScript, Node.js, AWS\nEducation: BSc Computer Science',
      'utf8',
    );
    const cvUpload = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-2',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'DOCUMENT',
      textContent: 'Find Senior Node.js jobs in South Africa',
      media: {
        buffer: cvBuf,
        mimeType: 'text/plain',
        fileName: 'Thabo_CV.txt',
        fileSizeBytes: cvBuf.byteLength,
        sha256Hex: 'abc123',
        isVoiceNote: false,
      },
    });
    expect(cvUpload.routedAgent).toBe(AgentType.JOB_AGENT);
    const syncedVaultDoc = platformStore
      .getState()
      .supportingDocuments.find((d) => d.userUid === linkedUid && d.docType === 'CV');
    expect(syncedVaultDoc).toBeDefined();

    // AGENT 2 (VISA_AGENT): Shortcut 2
    const visaPick = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-3',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: '2',
    });
    expect(visaPick.routedAgent).toBe(AgentType.VISA_AGENT);
    expect(visaPick.responseText).toContain('Visa & Relocation Agent Active');

    // AGENT 3 (INVESTOR_AGENT + Full In-WhatsApp Investor Challenge -> Defend -> Score -> Harden -> Update Docs)
    const challengeStart = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-4',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'CHALLENGE',
    });
    expect(challengeStart.routedAgent).toBe(AgentType.INVESTOR_AGENT);
    expect(challengeStart.responseText).toContain('Investor Challenge Started — SolarGrid AI');

    const challengeDefend = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-5',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Our telemetry edge gateways capture real-time grid voltage faults that no public model sees, locking in 96% annual retention.',
    });
    expect(challengeDefend.responseText).toContain('1 defense(s) logged');

    const challengeScore = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-6',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'SCORE',
    });
    expect(challengeScore.responseText).toContain('/100');

    const challengeHarden = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-7',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'HARDEN',
    });
    expect(challengeHarden.responseText).toContain('Pitch Room Hardened');

    const updateDocs = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-8',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'UPDATE DOCS',
    });
    expect(updateDocs.routedAgent).toBe(AgentType.INVESTOR_AGENT);

    // AGENT 4 (EDUCATION_AGENT): Shortcut 4
    const eduPick = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-9',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: '4',
    });
    expect(eduPick.routedAgent).toBe(AgentType.EDUCATION_AGENT);
    expect(eduPick.responseText).toContain('Scholarship Agent Active');

    // AGENT 5 (MEETING_AGENT): Full 4-step wizard -> Dispatch live AI Video Agent -> MY MEETINGS -> END MEETING
    // Give user $20 credit first
    const cust = await app.repository.findOrCreateCustomerByWhatsApp({
      whatsappNumber: phone,
      whatsappJid: jid,
      displayName: 'Thabo',
    });
    await app.repository.addWalletCredits(cust.customer.id, 2000, 'test-wa-meet-topup', linkedUid);

    const m1 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-10',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: '5',
    });
    expect(m1.routedAgent).toBe(AgentType.MEETING_AGENT);
    expect(m1.responseText).toContain('Step 1 of 4');

    const m2 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-11',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: '1',
    });
    expect(m2.responseText).toContain('Step 2 of 4');

    const m3 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-12',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'NEW ROOM',
    });
    expect(m3.responseText).toContain('Step 3 of 4');

    const m4 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-13',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Pitch SolarGrid AI seed round to clean-energy angels and answer unit economics questions.',
    });
    expect(m4.responseText).toContain('Step 4 of 4');

    const m5 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-14',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: '15',
    });
    expect(m5.responseText).toContain('Confirm AI Video Agent Dispatch');

    const m6 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-15',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'DISPATCH',
    });
    expect(m6.routedAgent).toBe(AgentType.MEETING_AGENT);
    expect(m6.responseText).toContain('AI Video Agent Dispatched Live');

    const myMeetings = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-16',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'MY MEETINGS',
    });
    expect(myMeetings.responseText).toContain('Your AI Video Meetings');

    // WALLET, TOPUP & AUTOPILOT toggles
    const walletMsg = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-17',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'WALLET',
    });
    expect(walletMsg.responseText).toContain('Unified Nexora AI Wallet');

    const topupMsg = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-18',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'TOPUP',
    });
    expect(topupMsg.responseText).toContain('Paystack');

    const apToggle = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-5ag-19',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'AUTOPILOT INVESTORS',
    });
    expect(apToggle.responseText).toContain('INVESTOR_AGENT');
  });

  it('verifies Meta WhatsApp Cloud API webhook handshake, ingests inbound messages, and sends outbound text + PDF via Graph API', async () => {
    const graphCalls: Array<{ url: string; method?: string; body?: any }> = [];
    const mockFetch: typeof fetch = (async (input: any, init?: any) => {
      const url = String(input);
      graphCalls.push({ url, method: init?.method, body: init?.body });
      if (url.endsWith('/media')) {
        return new Response(JSON.stringify({ id: 'meta-media-pdf-99' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.out.123' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const metaClient = new MetaCloudWhatsAppClient({
      accessToken: 'EAAG-test-token',
      phoneNumberId: '109876543210',
      verifyToken: 'nexora_wa_verify_2026',
      businessNumber: '+27658016132',
      fetchImpl: mockFetch,
    });

    const app = await createNexoraApplication({
      useInMemoryStores: true,
      whatsappProvider: metaClient,
      openclawExecutor: async (input) => ({
        runId: `run-${Date.now()}`,
        sessionKey: input.sessionKey,
        responseText: `[${input.agentType}] Meta reply ok`,
        tokensUsed: 30,
        toolCallsCount: 0,
        durationMs: 10,
        status: 'COMPLETED',
      }),
    });
    await metaClient.start();

    // 1. GET /api/v1/whatsapp/webhook handshake returns hub.challenge on valid verify_token
    const verifyOk = await app.apiServer.inject({
      method: 'GET',
      url: '/api/v1/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nexora_wa_verify_2026&hub.challenge=CHALLENGE_9988',
    });
    expect(verifyOk.statusCode).toBe(200);
    expect(verifyOk.body).toBe('CHALLENGE_9988');

    const verifyBad = await app.apiServer.inject({
      method: 'GET',
      url: '/api/v1/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=NOPE',
    });
    expect(verifyBad.statusCode).toBe(403);

    // 2. POST /api/v1/whatsapp/webhook ingests incoming "MENU" and sends Graph API text reply!
    const postRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/whatsapp/webhook',
      payload: {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'waba-1',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  contacts: [{ wa_id: '27820001122', profile: { name: 'Sipho' } }],
                  messages: [
                    {
                      id: 'wamid.in.menu.1',
                      from: '27820001122',
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: 'text',
                      text: { body: 'MENU' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.json().processedMessages).toBe(1);
    expect(graphCalls.some((c) => c.url.includes('/109876543210/messages'))).toBe(true);

    // 3. Outbound PDF delivery uploads media to Graph API /media and sends document message
    const receipt = await app.whatsappService.sendMedia('27820001122@s.whatsapp.net', {
      buffer: Buffer.from('%PDF-1.4 fake pdf'),
      mimeType: 'application/pdf',
      fileName: 'Nexora_Pitch_Deck.pdf',
      caption: '12-Slide Pitch Deck',
    });
    expect(receipt.externalMessageId).toBe('wamid.out.123');
    expect(graphCalls.some((c) => c.url.includes('/109876543210/media'))).toBe(true);

    // 4. Firebase `whatsAppInDev` switch toggles cleanly between LIVE and DEVELOPMENT modes
    clearWhatsAppRuntimeConfigCache();
    const liveCfg = await setWhatsAppRuntimeConfig({
      whatsAppInDev: false,
      livePhoneNumberId: '1508433429015175',
      devPhoneNumberId: '1438809645986960',
      devAllowedPhones: ['27658016132'],
    });
    expect(resolveActivePhoneNumberId(liveCfg)).toBe('1508433429015175');
    expect(
      isBlockedByWhatsAppDevMode({
        cfg: liveCfg,
        senderDigits: '27820009999',
        inboundPhoneNumberId: '1508433429015175',
      }),
    ).toBe(false);

    const devCfg = await setWhatsAppRuntimeConfig({ whatsAppInDev: true });
    expect(resolveActivePhoneNumberId(devCfg)).toBe('1438809645986960');
    expect(
      isBlockedByWhatsAppDevMode({
        cfg: devCfg,
        senderDigits: '27820009999',
        inboundPhoneNumberId: '1508433429015175',
      }),
    ).toBe(true);
    expect(
      isBlockedByWhatsAppDevMode({
        cfg: devCfg,
        senderDigits: '27658016132',
        inboundPhoneNumberId: '1508433429015175',
      }),
    ).toBe(false);

    // Reset back to LIVE (`whatsAppInDev: false`) via API endpoint
    const patchRes = await app.apiServer.inject({
      method: 'PATCH',
      url: '/api/v1/whatsapp/config',
      payload: { whatsAppInDev: false },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().data.whatsAppInDev).toBe(false);
    expect(patchRes.json().data.activeMode).toBe('LIVE');
  });
});
