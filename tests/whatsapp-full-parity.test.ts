import { describe, expect, it, vi } from 'vitest';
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
import { whatsappAccountSyncService } from '../src/channels/whatsapp/whatsapp-account-sync.service';
import { whatsappInboxService } from '../src/channels/whatsapp/whatsapp-inbox.service';
import { whatsappConciergeService } from '../src/channels/whatsapp/whatsapp-concierge.service';
import { autopilotService } from '../src/tools/autopilot.service';
import { env } from '../src/config/env';
import {
  buildMetaInteractiveObject,
  MetaCloudWhatsAppClient,
} from '../src/channels/whatsapp/meta-cloud.client';
import {
  clearWhatsAppRuntimeConfigCache,
  isBlockedByWhatsAppDevMode,
  resolveActivePhoneNumberId,
  setWhatsAppRuntimeConfig,
} from '../src/channels/whatsapp/whatsapp-config.service';
import {
  formatForWhatsApp,
  formatWhatsAppDocTitle,
  formatWhatsAppFileName,
  splitWhatsAppChunks,
} from '../src/channels/whatsapp/whatsapp.formatter';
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
    expect(menuRes.responseText).toContain('1️⃣ AI Job Agent');
    expect(menuRes.responseText).toContain('2️⃣ Find Investors');
    expect(menuRes.responseText).toContain('3️⃣ Grow My Business');
    expect(menuRes.responseText).toContain('4️⃣ AI Meeting Agent');
    expect(menuRes.responseText).toContain('Sign In & Sync');
    expect(menuRes.responseText).toContain('🔟 Call Me Now (Voice)');

    const starterCreditsRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wa-parity-starter-credits-1',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'claim',
    });
    expect(starterCreditsRes.responseText).toContain('Sign In & Claim $5');
    expect(starterCreditsRes.responseText).toContain('New accounts receive the credits automatically');

    const invMenuRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.menu.inv.1',
      senderJid: jid,
      senderPhoneNumber: phone,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Find Investors',
      interactiveId: 'NAV_AGENT_INVESTOR',
    });
    expect(invMenuRes.responseText).toContain('Investor & Pitch Studio');
    expect(invMenuRes.responseText).toContain('1️⃣ New Startup / Pitch');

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
      headers: { 'x-admin-api-key': env.ADMIN_API_KEY },
      payload: { whatsAppInDev: false },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().data.whatsAppInDev).toBe(false);
    expect(patchRes.json().data.activeMode).toBe('LIVE');
  });

  it('sends native Meta WhatsApp dropdowns/buttons/CTAs and syncs existing account CVs, documents, tasks & readable messages upon login', async () => {
    const graphPayloads: Array<{ url: string; body: any }> = [];
    const mockFetch: typeof fetch = (async (input: any, init?: any) => {
      const url = String(input);
      let parsedBody: any = init?.body;
      if (typeof parsedBody === 'string') {
        try {
          parsedBody = JSON.parse(parsedBody);
        } catch {
          // leave raw
        }
      }
      graphPayloads.push({ url, body: parsedBody });
      if (url.endsWith('/media')) {
        return new Response(JSON.stringify({ id: 'meta-media-doc-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${graphPayloads.length}` }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const capturedAgentPrompts: string[] = [];
    const metaClient = new MetaCloudWhatsAppClient({
      accessToken: 'EAAG-test-token',
      phoneNumberId: '1438809645986960',
      verifyToken: 'nexora_wa_verify_2026',
      businessNumber: '+15551453975',
      fetchImpl: mockFetch,
    });

    const app = await createNexoraApplication({
      useInMemoryStores: true,
      whatsappProvider: metaClient,
      openclawExecutor: async (input) => {
        capturedAgentPrompts.push(String(input.userMessage || ''));
        return {
          runId: `run-${Date.now()}`,
          sessionKey: input.sessionKey,
          responseText: `[${input.agentType}] Continued seamlessly using your synced account context!`,
          tokensUsed: 60,
          toolCallsCount: 1,
          durationMs: 15,
          status: 'COMPLETED',
        };
      },
    });
    await metaClient.start();

    // 1. Validate strict Meta Cloud API schema constraints on list, button, and cta_url builders
    const listObj = buildMetaInteractiveObject({
      kind: 'list',
      header: 'Nexora AI Workforce',
      body: 'Choose an option below',
      buttonLabel: 'Open Nexora Menu Now Very Long Label',
      sections: [
        {
          title: 'Very Long Section Title Exceeding 24 Chars',
          rows: Array.from({ length: 12 }, (_, i) => ({
            id: `ROW_${i}`,
            title: `Option Number ${i + 1} With Long Title`,
            description: 'A'.repeat(90),
          })),
        },
      ],
    }) as any;
    expect(listObj.type).toBe('list');
    expect(listObj.action.button.length).toBeLessThanOrEqual(20);
    expect(listObj.action.sections[0].title.length).toBeLessThanOrEqual(24);
    expect(listObj.action.sections[0].rows.length).toBe(10); // Meta strict max 10 rows!
    expect(listObj.action.sections[0].rows[0].title.length).toBeLessThanOrEqual(24);
    expect(listObj.action.sections[0].rows[0].description.length).toBeLessThanOrEqual(72);

    // 2. Seed an existing Web account with saved CV in Vault + previous Web Task with 6 messages
    const existingUid = 'firebase-existing-web-user-99';
    const existingEmail = 'lameck.web@nexora.africa';
    const phoneDigits = '27718996429';
    const jid = `${phoneDigits}@s.whatsapp.net`;

    platformStore.getState().supportingDocuments.unshift({
      id: 'sdoc-existing-cv-99',
      userUid: existingUid,
      agentType: 'JOB_AGENT',
      docType: 'CV',
      label: 'Senior Full-Stack CV',
      fileName: 'Lameck-Ndhlovu-CV.txt',
      storedFileName: 'Lameck-Ndhlovu-CV.txt',
      mimeType: 'text/plain',
      fileSizeBytes: 1842,
      downloadUrl: 'https://storage.googleapis.com/nexora-d7346.firebasestorage.app/documents/Lameck-Ndhlovu-CV.txt',
      createdAt: '2026-12-01T10:00:00.000Z',
    });

    whatsappAccountSyncService.seedTestAccountData({
      userUid: existingUid,
      profile: {
        displayName: 'Lameck Ndhlovu',
        email: existingEmail,
        location: 'Cape Town, South Africa',
        targetRole: 'Senior Full-Stack Engineer',
        cvFileName: 'Lameck-Ndhlovu-CV.txt',
        notes: 'Senior Full-Stack TypeScript, React, Node.js, Firebase & AI Architect with 9 years experience.',
      },
      tasks: [
        {
          id: 'conv-web-jobs-99',
          conversationId: 'conv-web-jobs-99',
          userId: existingUid,
          title: 'Senior Engineer Job Search',
          agentType: 'JOB_AGENT',
          status: 'IN_PROGRESS',
          lastMessageSnippet: 'Matched 5 verified remote roles in Cape Town & Europe.',
          updatedAt: '2026-12-02T14:30:00.000Z',
          targets: [
            { targetName: 'OfferZen — Staff Engineer', status: 'SUBMITTED', receiptId: 'SUB-991' },
          ],
          messages: [
            { id: 'm1', direction: 'INBOUND', content: 'Help me find Senior Full-Stack jobs in Cape Town', createdAt: '2026-12-02T14:00:00.000Z' },
            { id: 'm2', direction: 'OUTBOUND', content: 'Analysed your CV and prepared tailored ATS profile.', createdAt: '2026-12-02T14:05:00.000Z' },
            { id: 'm3', direction: 'INBOUND', content: 'Please also include Remote European roles', createdAt: '2026-12-02T14:10:00.000Z' },
            { id: 'm4', direction: 'OUTBOUND', content: 'Added Berlin & Amsterdam remote roles to your shortlist.', createdAt: '2026-12-02T14:15:00.000Z' },
            { id: 'm5', direction: 'INBOUND', content: 'Which roles have the best match score?', createdAt: '2026-12-02T14:20:00.000Z' },
            { id: 'm6', direction: 'OUTBOUND', content: 'Matched 5 verified remote roles in Cape Town & Europe.', createdAt: '2026-12-02T14:30:00.000Z' },
          ],
        },
      ],
    });

    // 3. Send MENU via Meta webhook -> verifies Graph API receives native `type: "interactive"` + `interactive.type === "list"` dropdown!
    await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/whatsapp/webhook',
      payload: {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'waba-test',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: { phone_number_id: '1438809645986960' },
                  contacts: [{ wa_id: phoneDigits, profile: { name: 'Lameck' } }],
                  messages: [
                    {
                      id: 'wamid.ui.menu.1',
                      from: phoneDigits,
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
    const menuGraphMsg = graphPayloads
      .filter((g) => g.url.endsWith('/messages') && g.body?.type === 'interactive')
      .pop();
    expect(menuGraphMsg?.body?.interactive?.type).toBe('list');
    expect(menuGraphMsg?.body?.interactive?.action?.button).toBe('Open Nexora Menu');
    expect(menuGraphMsg?.body?.interactive?.action?.sections?.length).toBe(2);
    const menuRows = (menuGraphMsg?.body?.interactive?.action?.sections || []).flatMap(
      (s: any) => s.rows || [],
    );
    expect(menuRows.length).toBeLessThanOrEqual(10);
    expect(menuRows.every((r: any) => typeof r.description === 'string' && r.description.length > 5)).toBe(true);

    const workspaceMoreRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.menu.more',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Autopilot & Account',
      interactiveId: 'NAV_WORKSPACE_MORE',
    });
    expect(workspaceMoreRes.responseText).toContain('Morning Autopilot');
    expect(workspaceMoreRes.responseText).toContain('Account & Web Sync');

    // 4. Link WhatsApp to existing Web account -> Welcome Back card immediately lists synced docs & tasks!
    const linkCode = whatsappAuthService.createWebLinkCode({
      userUid: existingUid,
      email: existingEmail,
      displayName: 'Lameck Ndhlovu',
    });
    const linkedRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.link.1',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: `LINK ${linkCode.code}`,
    });
    expect(linkedRes.responseText).toContain('Lameck Ndhlovu - CV');
    expect(linkedRes.responseText).toContain('Senior Engineer Job Search');
    const welcomeGraphMsg = graphPayloads
      .filter((g) => g.url.endsWith('/messages') && g.body?.type === 'interactive')
      .pop();
    expect(welcomeGraphMsg?.body?.interactive?.type).toBe('button');
    expect(welcomeGraphMsg?.body?.interactive?.action?.buttons?.map((b: any) => b.reply.id)).toEqual([
      'NAV_DOCS',
      'NAV_TASKS',
      'NAV_MENU',
    ]);

    // 5. Tap "My CVs & Docs" (`NAV_DOCS`) via native Meta interactive button webhook -> returns dropdown with saved CV!
    await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/whatsapp/webhook',
      payload: {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'waba-test',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: { phone_number_id: '1438809645986960' },
                  messages: [
                    {
                      id: 'wamid.ui.docs.1',
                      from: phoneDigits,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: 'interactive',
                      interactive: {
                        type: 'button_reply',
                        button_reply: { id: 'NAV_DOCS', title: 'My CVs & Docs' },
                      },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    const docsDropdown = graphPayloads
      .filter((g) => g.url.endsWith('/messages') && g.body?.type === 'interactive')
      .pop();
    expect(docsDropdown?.body?.interactive?.type).toBe('list');
    expect(docsDropdown?.body?.interactive?.action?.sections[0].rows[0].title).toContain('Lameck Ndhlovu');

    // 6. Tap "My Tasks" (`NAV_TASKS`) -> view task -> read page 0 (msgs 3-6) & page 1 (older msgs 1-2) -> resume task!
    const tasksListRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.tasks.1',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'My Tasks',
      interactiveId: 'NAV_TASKS',
    });
    expect(tasksListRes.responseText).toContain('Senior Engineer Job');

    const taskMsgsPage0 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.tasks.msgs0',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Read Messages',
      interactiveId: 'TASK_MSGS:0:0',
    });
    expect(taskMsgsPage0.responseText).toContain('Matched 5 verified remote roles');
    expect(taskMsgsPage0.responseText).toContain('Messages 3–6 of 6');

    const taskMsgsPage1 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.tasks.msgs1',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Older Messages',
      interactiveId: 'TASK_MSGS:0:1',
    });
    expect(taskMsgsPage1.responseText).toContain('Help me find Senior Full-Stack jobs in Cape Town');
    expect(taskMsgsPage1.responseText).toContain('Messages 1–2 of 6');

    // 7. Tap "Continue Task" (`TASK_RESUME:0`) then send a natural follow-up -> agent receives BOTH saved CV + prior Web messages!
    const resumeRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.tasks.resume',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Continue Task',
      interactiveId: 'TASK_RESUME:0',
    });
    expect(resumeRes.responseText).toContain('Task Resumed');

    const followUp = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.tasks.followup',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Shortlist the top 2 European remote roles from our earlier search',
    });
    expect(followUp.routedAgent).toBe(AgentType.JOB_AGENT);
    const lastPrompt = capturedAgentPrompts[capturedAgentPrompts.length - 1] || '';
    expect(lastPrompt).toContain('Lameck-Ndhlovu-CV.txt');
    expect(lastPrompt).toContain('Senior Engineer Job Search');
    expect(lastPrompt).toContain('Matched 5 verified remote roles');

    // 8. Brand intro on HI includes what Nexora does + direct Web link + hairline borders
    const hiIntro = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.hi.intro',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'hi',
    });
    expect(hiIntro.responseText).toContain('Welcome to Nexora AI!');
    expect(hiIntro.responseText).toContain('https://nexora.empirelabs.digital');
    expect(hiIntro.responseText).toContain('🔗 *Website*');
    expect(hiIntro.responseText).toContain('💰 *Wallet*');

    // 9. Web-only feature redirect (proctored assessment / company dashboard) returns native CTA URL button
    const webOnlyRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.webonly.1',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'I want to take my proctored skill assessment test',
    });
    expect(webOnlyRes.responseText).toContain('Proctored Skill Assessments');
    const webOnlyGraph = graphPayloads
      .filter((g) => g.url.endsWith('/messages') && g.body?.type === 'interactive')
      .pop();
    expect(webOnlyGraph?.body?.interactive?.type).toBe('cta_url');

    // 10. AI Redesign option + Submission Count selector work across ALL 4 submission agencies!
    const jobAgentPick = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.job.opts',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'AI Job Agent',
      interactiveId: 'NAV_AGENT_JOB',
    });
    expect(jobAgentPick.responseText).toContain('Redesign CV (AI)');

    const startRedesign = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.job.redesign.start',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Redesign CV (AI)',
      interactiveId: 'AI_REDESIGN:JOB_AGENT',
    });
    expect(startRedesign.responseText).toContain('Auto-Redesign Now');

    const runRedesign = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.job.redesign.run',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Auto-Redesign Now',
      interactiveId: 'REDESIGN_RUN',
    });
    expect(runRedesign.routedAgent).toBe(AgentType.JOB_AGENT);

    // Verify Submission Count Prompt asks user to type count and rejects amounts exceeding balance
    for (const ag of ['JOB_AGENT', 'VISA_AGENT', 'EDUCATION_AGENT'] as const) {
      const pickerRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
        externalMessageId: `wamid.ui.subpick.${ag}`,
        senderJid: jid,
        senderPhoneNumber: `+${phoneDigits}`,
        pushName: 'Lameck',
        timestamp: new Date(),
        messageType: 'TEXT',
        textContent: 'Apply / Submit',
        interactiveId: `SUBMIT_PICK:${ag}`,
      });
      expect(pickerRes.responseText).toContain('Enter Submission Count');
      expect(pickerRes.responseText).toContain('Max Affordable');
      const pickerGraph = graphPayloads
        .filter((g) => g.url.endsWith('/messages') && g.body?.type === 'interactive')
        .pop();
      expect(pickerGraph?.body?.interactive?.type).toBe('button');
    }

    // Typing a count above wallet balance rejects the submission
    const overBalanceRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.subpick.over',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: '999',
    });
    expect(overBalanceRes.responseText).toContain('Submission Rejected');
    expect(overBalanceRes.responseText).toContain('exceeds your current balance');

    // 11. Clean readable PDF naming (no underscores or 13-digit Unix timestamps), native Meta typing indicator & native greetings
    expect(formatWhatsAppFileName('nexora_ai_pitch_deck_1796363025449.pdf')).toBe('Nexora AI - Pitch Deck.pdf');
    expect(formatWhatsAppFileName('nexora_ai_business_plan_1796363031771.pdf')).toBe('Nexora AI - Business Plan.pdf');
    expect(formatWhatsAppFileName('lameck_ndhlovu_cv_1796242166579.pdf')).toBe('Lameck Ndhlovu - CV.pdf');
    expect(formatWhatsAppDocTitle('nexora_ai_pitch_deck_1796363025449.pdf')).toBe('Nexora AI - Pitch Deck');
    expect(formatForWhatsApp('Attached `nexora_ai_pitch_deck_1796363025449.pdf`')).toContain(
      '*Nexora AI - Pitch Deck.pdf*',
    );

    const typingPayloads = graphPayloads.filter(
      (g) => g.url.endsWith('/messages') && g.body?.typing_indicator?.type === 'text',
    );
    expect(typingPayloads.length).toBeGreaterThan(0);

    const zuluGreet = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.zulu.greet',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Sawubona',
    });
    expect(zuluGreet.responseText).toContain('Sawubona!');
    expect(zuluGreet.responseText).toContain('Send your CV (PDF or photo)');
    expect(zuluGreet.responseText).toContain('Send a voice note with your goal');
    const zuluMenuGraph = graphPayloads
      .filter((g) => g.url.endsWith('/messages') && g.body?.type === 'interactive')
      .pop();
    expect(zuluMenuGraph?.body?.interactive?.action?.button).toBe('Open Nexora Menu');
    const menuSections = zuluMenuGraph?.body?.interactive?.action?.sections || [];
    const aiAgentRows = menuSections[0]?.rows || [];
    expect(aiAgentRows.some((r: any) => r.id === 'NAV_AGENT_GROW' && String(r.title).includes('Grow My Business'))).toBe(true);
    expect(aiAgentRows.some((r: any) => r.id === 'NAV_AGENT_INVESTOR')).toBe(true);
    expect(aiAgentRows.every((r: any) => typeof r.description === 'string' && r.description.length > 5)).toBe(true);

    // In-WhatsApp Grow My Business Wizard + AI Twin Video Samples
    const growStart = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.grow.start',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'New Campaign',
      interactiveId: 'GROW_START',
    });
    expect(growStart.responseText).toContain('Step 1 of 3');

    const growStep2 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.grow.s2',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Empire Labs — AI recruitment automation',
    });
    expect(growStep2.responseText).toContain('Step 2 of 3');

    const growStep3 = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.grow.s3',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Recruitment agencies',
    });
    expect(growStep3.responseText).toContain('Step 3 of 3');

    const previewTwins = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.ui.meet.preview',
      senderJid: jid,
      senderPhoneNumber: `+${phoneDigits}`,
      pushName: 'Lameck',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Preview AI Twins',
      interactiveId: 'MEET_PREVIEW_TWINS',
    });
    expect(previewTwins.responseText).toContain('AI Twin Samples');

    // 12. Hidden Admin WhatsApp Inbox (/admin-whatsapp): auth enforcement, thread recording, manual reply & AI takeover pause
    const unauthThreads = await app.apiServer.inject({
      method: 'GET',
      url: '/api/v1/admin/whatsapp/threads',
    });
    expect(unauthThreads.statusCode).toBe(401);

    const authThreads = await app.apiServer.inject({
      method: 'GET',
      url: '/api/v1/admin/whatsapp/threads',
      headers: { 'x-admin-api-key': env.ADMIN_API_KEY },
    });
    expect(authThreads.statusCode).toBe(200);
    const listedThreads = authThreads.json().data.threads as Array<{ phoneDigits: string; aiPaused: boolean }>;
    expect(listedThreads.some((t) => t.phoneDigits === phoneDigits)).toBe(true);

    const adminSendRes = await app.apiServer.inject({
      method: 'POST',
      url: `/api/v1/admin/whatsapp/threads/${phoneDigits}/send`,
      headers: { 'x-admin-api-key': env.ADMIN_API_KEY },
      payload: {
        text: 'Hello from Lameck (Admin), handling your request personally.',
        pauseAi: true,
      },
    });
    expect(adminSendRes.statusCode).toBe(200);
    expect(adminSendRes.json().data.thread.aiPaused).toBe(true);
    expect(adminSendRes.json().data.latestMessage.senderKind).toBe('ADMIN');

    const outboundCountBeforePausedInbound = graphPayloads.length;
    await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/whatsapp/webhook',
      payload: {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'waba-test',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: { phone_number_id: '1438809645986960' },
                  messages: [
                    {
                      id: 'wamid.ui.paused.1',
                      from: phoneDigits,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: 'text',
                      text: { body: 'Thank you Lameck, checking back in!' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });

    // When AI is paused, inbound message is logged in the Admin Inbox WITHOUT triggering AI auto-reply
    expect(graphPayloads.length).toBe(outboundCountBeforePausedInbound);
    const threadMsgsRes = await app.apiServer.inject({
      method: 'GET',
      url: `/api/v1/admin/whatsapp/threads/${phoneDigits}/messages`,
      headers: { 'x-admin-api-key': env.ADMIN_API_KEY },
    });
    expect(threadMsgsRes.statusCode).toBe(200);
    const savedMsgs = threadMsgsRes.json().data.messages as Array<{ text: string; senderKind: string }>;
    expect(savedMsgs.some((m) => m.text === 'Thank you Lameck, checking back in!' && m.senderKind === 'USER')).toBe(
      true,
    );

    whatsappInboxService.clearForTests();
    whatsappAccountSyncService.clearTestAccountData();
  });

  it('shows unlinked users Sign In & Sync and explains that new accounts receive $5 starter credits', async () => {
    const app = await createNexoraApplication();
    vi.spyOn(app.whatsappService, 'sendInteractive').mockResolvedValue({
      externalMessageId: 'mock-claim-interactive',
      recipientJid: '27829998877@s.whatsapp.net',
      timestamp: new Date(),
      status: 'SENT',
    });
    vi.spyOn(app.whatsappService, 'sendText').mockResolvedValue({
      externalMessageId: 'mock-claim-text',
      recipientJid: '27829998877@s.whatsapp.net',
      timestamp: new Date(),
      status: 'SENT',
    });

    const phone = '27829998877';
    const jid = `${phone}@s.whatsapp.net`;
    // Simulate production's $0.00 initial wallet for an unclaimed/unlinked WhatsApp user
    await app.repository.deductSubmissionCredits(
      `wa_${phone}`,
      AgentType.JOB_AGENT,
      1,
      500,
      `wa_${phone}`,
    );

    // 1. New user opens menu -> sees the direct sign-in/sync action and starter-credit explanation.
    const menuRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.claim.menu.1',
      senderJid: jid,
      senderPhoneNumber: `+${phone}`,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'hi',
    });
    expect(menuRes.responseText).toContain('Sign In & Sync');
    expect(menuRes.responseText).toContain('New accounts receive $5.00 automatically');

    // 2. The old claim action now opens the same secure sign-in + sync flow.
    const signInStart = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.claim.start.1',
      senderJid: jid,
      senderPhoneNumber: `+${phone}`,
      pushName: 'Thabo',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Sign In & Sync',
      interactiveId: 'NAV_CLAIM_FREE:JOB_AGENT',
    });
    expect(signInStart.responseText).toContain('Sign In & Claim $5');
    expect(signInStart.responseText).toContain('$5.00 free starter credits');
    expect(signInStart.responseText).toContain('New accounts receive the credits automatically');
  });

  it('includes WhatsApp Status sharing instructions in post-submission message and sends 1-time follow-ups to unclaimed credit threads', async () => {
    whatsappInboxService.clearForTests();
    const app = await createNexoraApplication();
    vi.spyOn(app.whatsappService, 'sendInteractive').mockResolvedValue({
      externalMessageId: 'mock-followup-interactive',
      recipientJid: '27820004455@s.whatsapp.net',
      timestamp: new Date(),
      status: 'SENT',
    });
    vi.spyOn(app.whatsappService, 'sendText').mockResolvedValue({
      externalMessageId: 'mock-followup-text',
      recipientJid: '27820004455@s.whatsapp.net',
      timestamp: new Date(),
      status: 'SENT',
    });

    // 1. Post-submission message asks user to share on WhatsApp Status & to all contacts
    const postMsg = whatsappConciergeService.buildPostSubmissionButtons(AgentType.JOB_AGENT);
    expect(postMsg.body).toContain('WhatsApp Status');
    expect(postMsg.body).toContain('all your contacts');
    expect(postMsg.body).toContain('+27 10 510 2699');

    // 2. Seed an unclaimed $0.00 WhatsApp thread within the 24h window
    const unclaimedPhone = '27820004455';
    const unclaimedJid = `${unclaimedPhone}@s.whatsapp.net`;
    await app.repository.deductSubmissionCredits(
      `wa_${unclaimedPhone}`,
      AgentType.JOB_AGENT,
      1,
      500,
      `wa_${unclaimedPhone}`,
    );
    whatsappInboxService.recordInboundMessage({
      phoneOrJid: unclaimedJid,
      displayName: 'Lerato',
      text: 'Hi, I want to apply for jobs',
      externalMessageId: 'wamid.followup.1',
    });

    const firstSweep = await autopilotService.runWhatsAppFollowUpSweep();
    expect(firstSweep.checkedThreads).toBeGreaterThanOrEqual(1);
    expect(firstSweep.creditFollowUpsSent).toBe(1);

    const threadData = await whatsappInboxService.getThreadMessages(unclaimedPhone);
    const followUpMsg = threadData.messages.find((m) =>
      m.text.includes('sign in or create your Nexora account'),
    );
    expect(followUpMsg).toBeDefined();
    expect(followUpMsg?.text).toContain('$5.00 FREE starter credits');

    // 3. Running sweep again must deduplicate and send 0 follow-ups for the same thread
    const secondSweep = await autopilotService.runWhatsAppFollowUpSweep();
    expect(secondSweep.creditFollowUpsSent).toBe(0);
    expect(secondSweep.taskFollowUpsSent).toBe(0);
  });

  it('opens concise Nexora AI Menu on NAV_MENU without repeating welcome, removes backticks, and runs Grow Business + Find Investors', async () => {
    const app = await createNexoraApplication();
    const sendInteractiveSpy = vi
      .spyOn(app.whatsappService, 'sendInteractive')
      .mockResolvedValue({ externalMessageId: 'mock-menu-int', sentAt: new Date() });

    const phone = '27821112233';
    const jid = `${phone}@s.whatsapp.net`;
    whatsappAuthService.bindPhoneToWebAccount({
      phoneOrJid: phone,
      userUid: 'uid-menu-test-1',
      email: 'micky@nexora.test',
      displayName: 'Micky White',
    });

    // 1. Tapping Open Nexora Menu (NAV_MENU) returns concise menu (NOT the welcome wall) with zero backticks
    const menuRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.nav.menu.1',
      senderJid: jid,
      senderPhoneNumber: `+${phone}`,
      pushName: 'Micky',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Open Nexora Menu',
      interactiveId: 'NAV_MENU',
    });
    expect(menuRes.responseText).toContain('Nexora AI Menu');
    expect(menuRes.responseText).not.toContain('Welcome to Nexora AI!');
    expect(menuRes.responseText).not.toContain('`');
    expect(menuRes.responseText).toContain('2️⃣ Find Investors');
    expect(menuRes.responseText).toContain('3️⃣ Grow My Business');

    // 2. Grow My Business card + 3-step wizard works end-to-end without backticks
    const growCard = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.nav.grow.1',
      senderJid: jid,
      senderPhoneNumber: `+${phone}`,
      pushName: 'Micky',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: '3️⃣ Grow My Business',
      interactiveId: 'NAV_AGENT_GROW',
    });
    expect(growCard.responseText).toContain('Grow My Business');
    expect(growCard.responseText).not.toContain('`');

    // 3. Find Investors card opens Pitch Studio cleanly without backticks
    const invCard = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.nav.inv.1',
      senderJid: jid,
      senderPhoneNumber: `+${phone}`,
      pushName: 'Micky',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: '2️⃣ Find Investors',
      interactiveId: 'NAV_AGENT_INVESTOR',
    });
    expect(invCard.responseText).toContain('Investor & Pitch Studio');
    expect(invCard.responseText).not.toContain('`');
    expect(sendInteractiveSpy).toHaveBeenCalled();
  });
});
