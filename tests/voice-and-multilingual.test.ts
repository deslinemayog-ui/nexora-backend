import { describe, expect, it } from 'vitest';
import { JobSearchAgent } from '../src/agents/job-agent/job.agent';
import { IntentDetector } from '../src/core/orchestrator/intent.detector';
import { NexoraRepository } from '../src/database/repository';
import { AgentType } from '../src/database/types';
import { DocumentService } from '../src/documents/document.service';
import { platformStore } from '../src/modules/platform/platform.store';
import {
  hasDegenerateRepetitionLoop,
  normalizeGeminiContents,
  type OpenClawService,
} from '../src/openclaw/openclaw.service';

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
});
