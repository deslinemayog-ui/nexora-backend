import fs from 'fs/promises';
import path from 'path';
import pdfParse from 'pdf-parse';
import { describe, expect, it } from 'vitest';
import { platformStore } from '../src/modules/platform/platform.store';
import { autonomousWorkerService } from '../src/tools/autonomous-worker.service';
import { investorDiscoveryService } from '../src/tools/investor-discovery.service';
import {
  buildInvestorDocumentPackage,
  extractTextFromStoredInvestorDoc,
  parseStartupContextFromMessages,
} from '../src/tools/investor-documents.service';

describe('Find Investors — Dual Pitch Deck & Business Plan + BP Distillation + IP Controls', () => {
  it('generates both a 12-slide Pitch Deck PDF and a Business Plan PDF and saves both to Supporting Docs', async () => {
    const userUid = `test-investor-dual-${Date.now()}`;
    const startupPrompt = [
      'Thabo Mokoena is seeking investors for **FinPulse Africa** (Industry: FinTech & AI Treasury, Stage: Seed, Target Raise: $500,000).',
      'Target Investor Region: South Africa',
      'Contact: Email thabo@finpulse.africa, Phone +27 82 555 1234, Website: https://finpulse.africa.',
      'Current Traction / Metrics: 420 paying SMEs, $32,000 MRR, 18% MoM growth',
      'Startup & Business Plan Details:',
      'FinPulse automates real-time cashflow forecasting, FX hedging, and supplier invoice factoring for Southern African SMEs.',
    ].join('\n');

    const ctx = parseStartupContextFromMessages(startupPrompt, {
      founderName: 'Thabo Mokoena',
      founderEmail: 'thabo@finpulse.africa',
    });

    expect(ctx.companyName).toBe('FinPulse Africa');
    expect(ctx.fundingStage).toBe('Seed');
    expect(ctx.targetRaise).toBe('$500,000');
    expect(ctx.targetRegion).toBe('South Africa');
    expect(ctx.traction).toContain('420 paying SMEs');

    const pkg = await buildInvestorDocumentPackage({
      customerId: userUid,
      userUid,
      context: ctx,
      generatePitchDeck: true,
      generateBusinessPlan: true,
    });

    expect(pkg.pitchDeck).toBeDefined();
    expect(pkg.businessPlan).toBeDefined();
    expect(pkg.pitchDeck!.docKind).toBe('PITCH_DECK');
    expect(pkg.businessPlan!.docKind).toBe('BUSINESS_PLAN');
    expect(pkg.pitchDeck!.fileName).toContain('pitch_deck_');
    expect(pkg.businessPlan!.fileName).toContain('business_plan_');

    // Verify both PDFs actually parse with real content and multiple pages
    const deckParsed = await pdfParse(await fs.readFile(pkg.pitchDeck!.filePath));
    expect(deckParsed.numpages).toBeGreaterThanOrEqual(10);
    expect(deckParsed.text).toContain('FinPulse Africa');
    expect(deckParsed.text).toContain('$500,000');

    const planParsed = await pdfParse(await fs.readFile(pkg.businessPlan!.filePath));
    expect(planParsed.numpages).toBeGreaterThanOrEqual(2);
    expect(planParsed.text).toContain('FinPulse Africa');
    expect(planParsed.text).toContain('Executive Summary');

    // Verify both saved into platformStore.supportingDocuments under INVESTOR_AGENT
    const stored = platformStore
      .getState()
      .supportingDocuments.filter((d) => d.userUid === userUid && d.agentType === 'INVESTOR_AGENT');
    expect(stored.some((d) => d.docType === 'PITCH_DECK')).toBe(true);
    expect(stored.some((d) => d.docType === 'BUSINESS_PLAN')).toBe(true);

    // Cleanup synthetic test records
    platformStore.getState().supportingDocuments = platformStore
      .getState()
      .supportingDocuments.filter((d) => d.userUid !== userUid);
  }, 45000);

  it('reads an uploaded Business Plan and uses its contents to generate a Pitch Deck PDF', async () => {
    const userUid = `test-investor-bp2deck-${Date.now()}`;
    const cacheDir = path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents');
    await fs.mkdir(cacheDir, { recursive: true });
    const storedBpName = `test_koragrid_bp_${Date.now()}.txt`;
    const bpBody = [
      'KORAGRID MICRO-SOLAR BUSINESS PLAN',
      'Company: KoraGrid Micro-Solar',
      'Industry: CleanTech & Pay-As-You-Go Solar Energy',
      'Traction: 4,850 active rural households across Mpumalanga and Limpopo generating R1.4M monthly recurring revenue.',
      'Funding Ask: R12,000,000 Seed round for 2,000 additional smart battery micro-grids and IoT telemetry expansion.',
      'Secret Proprietary Hardware Spec: Custom BMS firmware with proprietary lithium-iron-phosphate balancing algorithms.',
    ].join('\n');
    await fs.writeFile(path.join(cacheDir, storedBpName), bpBody, 'utf8');

    const bpRecord = {
      id: `sdoc-test-${Date.now()}`,
      userUid,
      agentType: 'INVESTOR_AGENT' as const,
      docType: 'BUSINESS_PLAN',
      label: 'Business Plan / Financials',
      fileName: 'KoraGrid_Business_Plan.txt',
      storedFileName: storedBpName,
      mimeType: 'text/plain',
      fileSizeBytes: Buffer.byteLength(bpBody),
      downloadUrl: `/api/v1/documents/download/${encodeURIComponent(storedBpName)}`,
      createdAt: new Date().toISOString(),
    };
    platformStore.getState().supportingDocuments.unshift(bpRecord);

    const extracted = await extractTextFromStoredInvestorDoc(
      bpRecord.storedFileName,
      bpRecord.fileName,
    );
    expect(extracted).toContain('4,850 active rural households');
    expect(extracted).toContain('KoraGrid Micro-Solar');

    const pkg = await buildInvestorDocumentPackage({
      customerId: userUid,
      userUid,
      context: {
        companyName: 'KoraGrid Micro-Solar',
        founderName: 'Lindiwe Ndlovu',
        founderEmail: 'lindiwe@koragrid.co.za',
        industry: 'CleanTech & Solar',
        fundingStage: 'Seed',
        targetRaise: 'R12,000,000',
        targetRegion: 'South Africa',
      },
      generatePitchDeck: true,
      generateBusinessPlan: false,
    });

    expect(pkg.usedUploadedBusinessPlanAsSource).toBe(true);
    expect(pkg.pitchDeck).toBeDefined();
    expect(pkg.businessPlan).toBeUndefined();

    const deckParsed = await pdfParse(await fs.readFile(pkg.pitchDeck!.filePath));
    expect(deckParsed.text).toContain('KoraGrid Micro-Solar');

    // Cleanup
    platformStore.getState().supportingDocuments = platformStore
      .getState()
      .supportingDocuments.filter((d) => d.userUid !== userUid);
    await fs.unlink(path.join(cacheDir, storedBpName)).catch(() => undefined);
  }, 30000);

  it('defaults Investor Attachment Policy to IP-safe (Pitch Deck only, Business Plan private) and allows opt-in', () => {
    const sessionKey = `test-ip-policy-${Date.now()}`;
    const defaultPolicy = autonomousWorkerService.getSessionInvestorAttachPolicy(sessionKey);
    expect(defaultPolicy.includePitchDeck).toBe(true);
    expect(defaultPolicy.includeBusinessPlan).toBe(false);
    expect(defaultPolicy.includeOtherInvestorDocs).toBe(false);

    autonomousWorkerService.registerSessionInvestorAttachPolicy(sessionKey, {
      includePitchDeck: true,
      includeBusinessPlan: true,
      includeOtherInvestorDocs: false,
    });
    const optInPolicy = autonomousWorkerService.getSessionInvestorAttachPolicy(sessionKey);
    expect(optInPolicy.includePitchDeck).toBe(true);
    expect(optInPolicy.includeBusinessPlan).toBe(true);
  });

  it('discovers region- and sector-matched VCs, angels, and accelerators across South Africa and Global', async () => {
    const saInvestors = await investorDiscoveryService.discoverInvestors({
      industry: 'FinTech AI SaaS',
      fundingStage: 'Pre-Seed',
      targetCountry: 'South Africa',
      companyName: 'FinPulse Africa',
      targetRaise: '$250,000',
      limit: 12,
    });

    expect(saInvestors.length).toBeGreaterThanOrEqual(10);
    const topNames = saInvestors.slice(0, 8).map((i) => i.name);
    const hasSaFunds = topNames.some((n) =>
      /Kalon|HAVAÍC|Launch Africa|Founders Factory|Jozi Angels|Knife Capital|Grindstone|Newtown/i.test(n),
    );
    expect(hasSaFunds).toBe(true);
    expect(saInvestors.every((i) => Boolean(i.contactEmail && i.contactEmail.includes('@')))).toBe(true);
  });
});
