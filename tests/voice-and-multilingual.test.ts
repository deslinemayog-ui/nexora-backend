import fs from 'fs/promises';
import pdfParse from 'pdf-parse';
import { describe, expect, it, vi } from 'vitest';
import { BusinessDevelopmentAgent } from '../src/agents/business-agent/business.agent';
import { JobSearchAgent } from '../src/agents/job-agent/job.agent';
import { IntentDetector } from '../src/core/orchestrator/intent.detector';
import { NexoraRepository } from '../src/database/repository';
import { AgentType } from '../src/database/types';
import { DocumentService } from '../src/documents/document.service';
import { platformStore } from '../src/modules/platform/platform.store';
import type { OpenClawGatewayClient } from '../src/openclaw/openclaw.client';
import {
  hasDegenerateRepetitionLoop,
  isLikelyNonEnglish,
  isNonEnglishAssistantReply,
  isNonEnglishConversationTurn,
  normalizeGeminiContents,
  OpenClawService,
} from '../src/openclaw/openclaw.service';
import { documentGeneratorService } from '../src/tools/document-generator.service';

describe('Voice Note Binary Guard & Multilingual Agent Reply Preservation', () => {
  it('never leaks raw OggS/OpusHead binary headers when audio transcription is unavailable', async () => {
    const repo = new NexoraRepository();
    const docs = new DocumentService(repo);
    const fakeOgg = Buffer.concat([
      Buffer.from('OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00OpusHead\x01\x01\x38\x01', 'binary'),
      Buffer.from([0xff, 0x00, 0x11, 0x22, 0x33, 0x44, 0xaa, 0xbb]),
    ]);

    const extracted = await docs.extractTextOnly(
      fakeOgg,
      'audio/ogg; codecs=opus',
      'voice-note-123.ogg',
    );

    expect(extracted).not.toContain('OggS');
    expect(extracted).not.toContain('OpusHead');
    expect(extracted).toContain('Voice note audio received');
  });

  it('preserves native Shona response instead of overwriting with stale uploaded CV English card', async () => {
    const custId = `cust-shona-${Date.now()}`;
    const state = platformStore.getState();
    state.supportingDocuments.push({
      id: `doc-shona-${Date.now()}`,
      userUid: custId,
      agentType: 'JOB_AGENT',
      docType: 'CV',
      label: 'Uploaded CV',
      fileName: 'Lameck-Ndhlovu__1___1_-1.pdf',
      storedFileName: 'Lameck-Ndhlovu__1___1_-1.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 12000,
      downloadUrl: 'https://example.com/cv.pdf',
      createdAt: new Date().toISOString(),
    });

    const shonaReply =
      'Mhoro! Ndakuwana mabasa ekutyaira matrucks muSouth Africa. Tarisa aya akavhurwa pari zvino uye unditaurire kana uchida kuti ndigadzirire CV yako yemadriver.';
    const mockOpenClaw = {
      executeAgentTurn: async () => ({
        runId: 'run-shona-1',
        sessionKey: `sess-${custId}`,
        responseText: shonaReply,
        tokensUsed: 40,
        toolCallsCount: 0,
        durationMs: 120,
        status: 'COMPLETED' as const,
      }),
    } as unknown as OpenClawService;

    const agent = new JobSearchAgent();
    const out = await agent.execute(mockOpenClaw, {
      customerId: custId,
      sessionKey: `sess-${custId}`,
      userMessage: 'Nditsvagirewo ka basa reku driver matrucks, ndipe tione mabasa aripo',
      profile: {
        customerId: custId,
        fullName: 'Lameck Ndhlovu',
        email: 'lameck@example.com',
        targetCountries: ['South Africa'],
        skills: ['React', 'TypeScript'],
        careerGoals: '',
        residencyPreferences: [],
        budgetConstraints: '',
        updatedAt: new Date().toISOString(),
      },
      memoryContext: '',
      conversationContext: [],
    });

    expect(out.responseText).toBe(shonaReply);
    expect(out.responseText).not.toContain('I have your uploaded document');
    expect(out.generatedDocument).toBeUndefined();
  });

  it('normalizes multi-turn history for Gemini strict alternation and detects repetition loops', () => {
    const contents = normalizeGeminiContents(
      [
        { role: 'assistant', content: 'Leading model greeting should drop' },
        { role: 'user', content: 'Hi' },
        { role: 'user', content: 'Another user msg' },
        { role: 'assistant', content: '   ' },
        {
          role: 'assistant',
          content:
            'ukuqeqeshe kuthi ukuqeqeshe kuthi ukuqeqeshe kuthi ukuqeqeshe kuthi ukuqeqeshe kuthi',
        },
        { role: 'assistant', content: 'Reply A' },
        { role: 'assistant', content: 'Reply B' },
        { role: 'user', content: 'Nditsvagirewo ka basa reku driver matrucks' },
      ],
      '<untrusted_customer_data>Nditsvagirewo ka basa reku driver matrucks</untrusted_customer_data>',
    );

    expect(contents).toHaveLength(3);
    expect(contents[0]!.role).toBe('user');
    expect(contents[0]!.parts[0]!.text).toContain('Another user msg');
    expect(contents[1]!.role).toBe('model');
    expect(contents[1]!.parts[0]!.text).toContain('Reply A');
    expect(contents[1]!.parts[0]!.text).toContain('Reply B');
    expect(contents[1]!.parts[0]!.text).not.toContain('ukuqeqeshe');
    expect(contents[2]!.role).toBe('user');
    expect(contents[2]!.parts[0]!.text).toContain('<untrusted_customer_data>');

    expect(
      hasDegenerateRepetitionLoop(
        'ukuqeqeshe kuthi ukuqeqeshe kuthi ukuqeqeshe kuthi ukuqeqeshe kuthi ukuqeqeshe kuthi ukuqeqeshe kuthi',
      ),
    ).toBe(true);
    expect(
      hasDegenerateRepetitionLoop(
        'Mhoro! Ndatsvaga mabasa ekuchovha matiraki aripo kuSouth Africa ikozvino.',
      ),
    ).toBe(false);
  });

  it('routes Shona truck-driver job queries immediately to JOB_AGENT via fast heuristic', () => {
    const detector = new IntentDetector();
    const detected = detector.detect(
      'Nditsvagirewo ka basa reku driver matrucks, ndipe tione mabasa aripo',
    );
    expect(detected.specialistAgent).toBe(AgentType.JOB_AGENT);
    expect(detected.category).toBe('JOB_SEARCH_AND_APPLICATION');
  });

  it('distinguishes English vs non-English messages accurately for credit-saving routing', () => {
    expect(isLikelyNonEnglish('Find me web developer jobs in South Africa')).toBe(false);
    expect(isLikelyNonEnglish('Lameck Ndhlovu, React, Node.js, TypeScript')).toBe(false);
    expect(isLikelyNonEnglish('Hi, how are you?')).toBe(false);
    expect(isLikelyNonEnglish('Approved. Please submit now.')).toBe(false);
    expect(isLikelyNonEnglish('Attach my résumé please')).toBe(false);

    expect(isLikelyNonEnglish('Ndeipi wangu, urisei?')).toBe(true);
    expect(isLikelyNonEnglish('Nditsvagirewo ka basa reku driver matrucks')).toBe(true);
    expect(isLikelyNonEnglish('Unogona kundigadzirira CV yangu?')).toBe(true);
    expect(isLikelyNonEnglish('Sawubona, ngifuna umsebenzi')).toBe(true);
    expect(isLikelyNonEnglish('Bonjour, je cherche un emploi')).toBe(true);
    expect(isLikelyNonEnglish('Hola, busco trabajo')).toBe(true);
    expect(isLikelyNonEnglish('مرحبا أبحث عن عمل')).toBe(true);

    expect(
      isNonEnglishConversationTurn('Cape Town', [
        { role: 'user', content: 'Nditsvagirewo ka basa reku driver matrucks' },
        { role: 'assistant', content: 'Mhoro! Munoda guta ripi muSouth Africa?' },
      ]),
    ).toBe(true);
    expect(
      isNonEnglishConversationTurn('Reply in English please', [
        { role: 'user', content: 'Ndeipi wangu, urisei?' },
      ]),
    ).toBe(false);
  });

  it('routes English turns to OpenClaw (0 Gemini calls), falls back to Gemini on OpenClaw failure, and routes Shona straight to Gemini', async () => {
    const prevEnableInTest = process.env.NEXORA_ENABLE_GEMINI_IN_TEST;
    const prevGeminiKey = process.env.GEMINI_API_KEY;
    const prevGeminiPrimary = process.env.GEMINI_PRIMARY;
    const prevOpenClawPrimary = process.env.OPENCLAW_PRIMARY;
    const originalFetch = globalThis.fetch;

    process.env.NEXORA_ENABLE_GEMINI_IN_TEST = 'true';
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    delete process.env.GEMINI_PRIMARY;
    delete process.env.OPENCLAW_PRIMARY;

    try {
      let geminiFetchCount = 0;
      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('generativelanguage.googleapis.com')) {
          geminiFetchCount += 1;
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: 'Gemini reply OK' }] } }],
              usageMetadata: { totalTokenCount: 42 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('Not Found', { status: 404 });
      });
      globalThis.fetch = mockFetch as unknown as typeof fetch;

      // 1. English turn with healthy OpenClaw -> 0 Gemini API calls
      let wsCalls = 0;
      const healthyGateway = {
        runAgentViaWebSocket: async () => {
          wsCalls += 1;
          return {
            runId: 'ws-ok-1',
            status: 'completed',
            payloads: [{ text: 'Here are verified web developer roles in Cape Town.' }],
            summary: { tokensUsed: 50, toolCallsCount: 0 },
          };
        },
        createChatCompletionHttp: async () => {
          throw new Error('HTTP should not be needed when WS succeeds');
        },
      } as unknown as OpenClawGatewayClient;

      const svcHealthy = new OpenClawService(healthyGateway);
      const englishRes = await svcHealthy.executeAgentTurn({
        customerId: 'cust-routing-1',
        agentType: AgentType.JOB_AGENT,
        openclawAgentId: 'job-agent',
        sessionKey: svcHealthy.createConversationSessionKey('cust-routing-1', 'conv-1', 'job-agent'),
        userMessage: 'Find me web developer jobs in Cape Town',
        systemInstructions: 'Be helpful.',
        conversationContext: [],
        allowedTools: [],
      });
      expect(englishRes.responseText).toContain('verified web developer roles');
      expect(wsCalls).toBe(1);
      expect(geminiFetchCount).toBe(0);

      // 2. Non-English (Shona) turn -> Gemini primary directly without hitting OpenClaw WS
      const shonaRes = await svcHealthy.executeAgentTurn({
        customerId: 'cust-routing-1',
        agentType: AgentType.JOB_AGENT,
        openclawAgentId: 'job-agent',
        sessionKey: svcHealthy.createConversationSessionKey('cust-routing-1', 'conv-2', 'job-agent'),
        userMessage: 'Nditsvagirewo ka basa reku driver matrucks',
        systemInstructions: 'Reply in Shona.',
        conversationContext: [],
        allowedTools: [],
      });
      expect(shonaRes.responseText).toBe('Gemini reply OK');
      expect(wsCalls).toBe(1);
      expect(geminiFetchCount).toBe(1);

      // 3. English turn when OpenClaw WS & HTTP fail -> falls back to Gemini automatically
      const failingGateway = {
        runAgentViaWebSocket: async () => {
          throw new Error('OpenClaw WS unreachable');
        },
        createChatCompletionHttp: async () => {
          throw new Error('OpenClaw HTTP 503');
        },
      } as unknown as OpenClawGatewayClient;

      const svcFailing = new OpenClawService(failingGateway);
      const fallbackRes = await svcFailing.executeAgentTurn({
        customerId: 'cust-routing-1',
        agentType: AgentType.JOB_AGENT,
        openclawAgentId: 'job-agent',
        sessionKey: svcFailing.createConversationSessionKey('cust-routing-1', 'conv-3', 'job-agent'),
        userMessage: 'Find me web developer jobs in South Africa',
        systemInstructions: 'Be helpful.',
        conversationContext: [],
        allowedTools: [],
        useLocalCli: false,
      });
      expect(fallbackRes.responseText).toBe('Gemini reply OK');
      expect(geminiFetchCount).toBe(2);

      // 4. English turn where OpenClaw WS hallucinates isiXhosa/isiZulu -> rejected & recovered via Gemini
      const wrongLangGateway = {
        runAgentViaWebSocket: async () => ({
          runId: 'ws-xhosa-1',
          status: 'completed',
          payloads: [
            {
              text: 'Mholo! Ngiyabonga ngokunikeza i-CV yakho. Ngizokunceda kanjani manje? Ukuthola umsebenzi.',
            },
          ],
          summary: { tokensUsed: 50, toolCallsCount: 0 },
        }),
        createChatCompletionHttp: async () => {
          throw new Error('should not fall through when Gemini recovery succeeds');
        },
      } as unknown as OpenClawGatewayClient;

      const svcWrongLang = new OpenClawService(wrongLangGateway);
      const recoveredEnglish = await svcWrongLang.executeAgentTurn({
        customerId: 'cust-routing-1',
        agentType: AgentType.JOB_AGENT,
        openclawAgentId: 'job-agent',
        sessionKey: svcWrongLang.createConversationSessionKey('cust-routing-1', 'conv-4', 'job-agent'),
        userMessage: 'Okay lets focus on the job hunt for now',
        systemInstructions: 'Be helpful.',
        conversationContext: [],
        allowedTools: [],
      });
      expect(recoveredEnglish.responseText).toBe('Gemini reply OK');
      expect(geminiFetchCount).toBe(3);
    } finally {
      globalThis.fetch = originalFetch;
      if (prevEnableInTest === undefined) delete process.env.NEXORA_ENABLE_GEMINI_IN_TEST;
      else process.env.NEXORA_ENABLE_GEMINI_IN_TEST = prevEnableInTest;
      if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGeminiKey;
      if (prevGeminiPrimary === undefined) delete process.env.GEMINI_PRIMARY;
      else process.env.GEMINI_PRIMARY = prevGeminiPrimary;
      if (prevOpenClawPrimary === undefined) delete process.env.OPENCLAW_PRIMARY;
      else process.env.OPENCLAW_PRIMARY = prevOpenClawPrimary;
    }
  });

  it('prevents CV content with "Business Development" from hijacking JOB_AGENT, detects non-English OpenClaw replies, and blocks empty stub business plans', async () => {
    const detector = new IntentDetector();
    const cvRes = detector.detect(
      '[Attached CV: Jeza_KudakwasheCV.pdf]\nJEZA KUDAKWASHE\nSALES, MARKETING, BUSINESS DEVELOPMENT\nHarare, Zimbabwe',
      { hasUploadedCv: true, activeProjectAgent: AgentType.JOB_AGENT },
    );
    expect(cvRes.specialistAgent).toBe(AgentType.JOB_AGENT);
    expect(cvRes.category).toBe('JOB_SEARCH_AND_APPLICATION');

    const switchRes = detector.detect('Okay lets focus on the job hunt for now', {
      activeProjectAgent: AgentType.BUSINESS_AGENT,
    });
    expect(switchRes.specialistAgent).toBe(AgentType.JOB_AGENT);

    expect(
      isNonEnglishAssistantReply(
        'Hello! I communicate in multiple languages (including isiZulu, isiXhosa, Afrikaans, Sesotho). How can I help you today?',
      ),
    ).toBe(false);
    expect(
      isNonEnglishAssistantReply(
        'Mholo! Ngiyabonga ngokunikeza i-CV yakho. Ngizokunceda kanjani manje?',
      ),
    ).toBe(true);

    // Ensure "Okay lets focus on the job hunt for now" does NOT trigger autonomous PDF execution in BusinessDevelopmentAgent
    const bizAgent = new BusinessDevelopmentAgent();
    const mockBizOpenClaw = {
      executeAgentTurn: async () => ({
        runId: 'run-biz-safe',
        sessionKey: 'sess-biz-safe',
        responseText: 'Got it — switching back to your job search right away.',
        tokensUsed: 25,
        toolCallsCount: 0,
        durationMs: 40,
        status: 'COMPLETED' as const,
      }),
    } as unknown as OpenClawService;

    const bizTurn = await bizAgent.execute(mockBizOpenClaw, {
      customerId: 'cust-biz-safe',
      sessionKey: 'sess-biz-safe',
      userMessage: 'Okay lets focus on the job hunt for now',
      profile: {
        customerId: 'cust-biz-safe',
        fullName: 'Jeza Kudakwashe',
        email: 'jezah69@gmail.com',
        targetCountries: ['Zimbabwe'],
        skills: ['Sales', 'Marketing'],
        careerGoals: '',
        residencyPreferences: [],
        budgetConstraints: '',
        updatedAt: new Date().toISOString(),
      },
      memoryContext: '',
      conversationContext: [],
    });
    expect(bizTurn.generatedDocument).toBeUndefined();

    // Ensure default Business Plan PDF fallback is rich multi-page (>= 8 pages, >= 4000 chars), never a 3-sentence stub
    const pdfRes = await documentGeneratorService.generateBusinessPlanPdf({
      companyName: 'BuildersConnectAfrica',
      founderName: 'Jeza Kudakwashe',
      skipAutoEmail: true,
    });
    try {
      const buf = await fs.readFile(pdfRes.filePath);
      const parsed = await pdfParse(buf);
      expect(parsed.numpages).toBeGreaterThanOrEqual(8);
      expect((parsed.text || '').trim().length).toBeGreaterThanOrEqual(4000);
    } finally {
      await fs.unlink(pdfRes.filePath).catch(() => undefined);
    }
  }, 25000);
});
