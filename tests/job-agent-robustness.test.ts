import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentType } from '../src/database/types';
import {
  AutonomousWorkerService,
  extractStructuredRoleAndSkills,
  isExpiredVacancyText,
  normalizeApplicationUrlKey,
  normalizeJobDedupeKey,
} from '../src/tools/autonomous-worker.service';
import {
  detectAtsProviderFromUrl,
  getAtsAdapterConfig,
} from '../src/tools/browser-form-filler.service';
import { platformStore } from '../src/modules/platform/platform.store';

describe('JOB_AGENT Robustness — ATS Adapters, Persistent Dedupe, Non-Tech Parsing & Telemetry', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const d of tempDirs.splice(0)) {
      await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('detects all 5 dedicated ATS providers and returns structured selector configs', () => {
    expect(detectAtsProviderFromUrl('https://boards.greenhouse.io/acme/jobs/123')).toBe('greenhouse');
    expect(detectAtsProviderFromUrl('https://jobs.lever.co/acme/abc-123')).toBe('lever');
    expect(detectAtsProviderFromUrl('https://jobs.ashbyhq.com/acme/role-1')).toBe('ashby');
    expect(detectAtsProviderFromUrl('https://apply.workable.com/acme/j/12345')).toBe('workable');
    expect(detectAtsProviderFromUrl('https://jobs.smartrecruiters.com/Acme/743999')).toBe('smartrecruiters');
    expect(detectAtsProviderFromUrl('https://company.com/careers')).toBeNull();

    const ghCfg = getAtsAdapterConfig('greenhouse');
    expect(ghCfg.firstNameSelectors).toContain('#first_name');
    expect(ghCfg.submitSelectors).toContain('#submit_app');
    const leverCfg = getAtsAdapterConfig('lever');
    expect(leverCfg.fullNameSelectors).toContain('input[name="name"]');
  });

  it('extracts structured roles & skills for non-tech CVs (Healthcare, Finance, Trades)', () => {
    const nurse = extractStructuredRoleAndSkills(
      `CURRICULUM VITAE\nRegistered Nurse (ICU)\nSANC registered nurse with 6 years of ICU, Emergency Care, Triage, OSCE, and BLS experience.`,
    );
    expect(nurse.role).toMatch(/Registered Nurse/i);
    expect(nurse.skills).toEqual(expect.arrayContaining(['ICU', 'Emergency Care', 'Triage', 'SANC', 'OSCE', 'BLS']));

    const accountant = extractStructuredRoleAndSkills(
      `Chartered Accountant\nExperience in IFRS, SARS, Tax Compliance, Payroll, Xero, and Audit.`,
    );
    expect(accountant.role).toMatch(/Chartered Accountant/i);
    expect(accountant.skills).toEqual(expect.arrayContaining(['IFRS', 'SARS', 'Tax Compliance', 'Payroll', 'Xero', 'Audit']));

    const trades = extractStructuredRoleAndSkills(
      `Red Seal Diesel Mechanic with 8 years in Heavy Vehicle, Electrical Diagnostics, HVAC, and OHS.`,
    );
    expect(trades.role).toMatch(/Diesel Mechanic/i);
    expect(trades.skills).toEqual(expect.arrayContaining(['Red Seal', 'Electrical Diagnostics', 'HVAC', 'OHS']));
  });

  it('persists cross-session job exclusions and emits transparent skip telemetry', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexora-job-robust-'));
    tempDirs.push(tmpDir);
    const worker = new AutonomousWorkerService(tmpDir);
    const customerId = 'job-robust-user-1';

    expect(isExpiredVacancyText('Sorry, this position has been filled and is no longer accepting applications.')).toBe(true);
    expect(isExpiredVacancyText('We are actively hiring a Senior Nurse in Manchester.')).toBe(false);
    expect(normalizeApplicationUrlKey('https://boards.greenhouse.io/acme/jobs/123/?utm_source=x')).toBe(
      'https://boards.greenhouse.io/acme/jobs/123',
    );
    expect(normalizeJobDedupeKey('Acme Health Ltd', 'Registered Nurse')).toBe('acme health::registered nurse');

    // Record prior session submission -> persists to disk across worker restarts
    await worker.recordPersistentJobExclusions(customerId, [
      {
        email: 'careers@alreadyapplied.co.uk',
        url: 'https://boards.greenhouse.io/already/jobs/99?ref=1',
        company: 'Already Applied Corp',
        title: 'Registered Nurse — Already Applied Corp',
      },
    ]);

    const workerAfterRestart = new AutonomousWorkerService(tmpDir);
    const loaded = await workerAfterRestart.loadPersistentJobExclusions(customerId);
    expect(loaded.emails.has('careers@alreadyapplied.co.uk')).toBe(true);
    expect(loaded.urls.has('https://boards.greenhouse.io/already/jobs/99')).toBe(true);
    expect(loaded.jobKeys.has('already applied::registered nurse already applied corp')).toBe(true);

    // Seed Nexora platform vacancies: 1 duplicate, 1 expired, 1 scam, 1 valid
    const pState = platformStore.getState();
    const orgId = `org-robust-${Date.now()}`;
    const nowIso = new Date().toISOString();
    pState.organisations.push({
      id: orgId,
      registeredName: 'Apex Health Group Ltd',
      tradingName: 'Apex Health Group',
      country: 'United Kingdom',
      businessAddress: '1 Harley Street, London, UK',
      description: 'Private healthcare provider',
      category: 'HIRING_COMPANY',
      contactFullName: 'Jane Doe',
      contactPosition: 'HR Director',
      businessEmail: 'hr@apexhealth.example',
      passwordHash: 'test-hash',
      telephone: '+442071234567',
      recruitmentEmail: 'careers@apexhealth.example',
      additionalRecipients: [],
      emailVerified: true,
      verificationDocs: [],
      status: 'VERIFIED',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const baseVac = {
      organisationId: orgId,
      organisationName: 'Apex Health Group',
      organisationCategory: 'HIRING_COMPANY' as const,
      vacancyType: 'FULL_TIME' as const,
      workArrangement: 'ON_SITE' as const,
      category: 'EMPLOYMENT' as const,
      location: 'London, UK',
      description: 'Nursing vacancy',
      requirements: 'Registered Nurse qualification',
      minYearsExperience: 2,
      requiredSkills: ['ICU', 'SANC'],
      requiresAssessment: false,
      passingScorePercent: 60,
      assessmentDurationMin: 30,
      status: 'PUBLISHED' as const,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    // Pre-seed one duplicate vacancy in persisted history
    await workerAfterRestart.recordPersistentJobExclusions(customerId, [
      {
        company: 'Duplicate ICU Nurse — Apex Health Group',
        title: 'Duplicate ICU Nurse — Apex Health Group',
      },
    ]);

    pState.vacancies.push(
      {
        ...baseVac,
        id: 'vac-dup-1',
        title: 'Duplicate ICU Nurse',
        description: 'Duplicate ICU Nurse vacancy already applied to previously.',
      },
      {
        ...baseVac,
        id: 'vac-expired-1',
        title: 'ICU Nurse (No longer accepting applications)',
        description: 'This position has been filled and applications are closed.',
      },
      {
        ...baseVac,
        id: 'vac-scam-1',
        title: 'Guaranteed Visa Nurse Role',
        description: 'Pay for visa processing fee upfront via WhatsApp only for guaranteed visa within 2 days.',
      },
      {
        ...baseVac,
        id: 'vac-valid-1',
        title: 'Senior ICU Nurse',
        description: 'Full-time ICU Nurse role with UK Skilled Worker sponsorship.',
      },
    );

    const report = await workerAfterRestart.executeAutonomousTask({
      customerId,
      agentType: AgentType.JOB_AGENT,
      userMessage: 'Approved. Please submit applications.\nTarget Role: Registered Nurse\n[Attached CV: nurse.pdf]',
      conversationHistory: [],
      customerName: 'Thandi Moyo',
      customerEmail: 'thandi@example.com',
      targetCountry: 'United Kingdom',
      maxSubmissions: 5,
    });

    expect(report.submissionTelemetry).toBeDefined();
    expect(report.submissionTelemetry!.byStatus.SKIPPED_DUPLICATE).toBeGreaterThanOrEqual(1);
    expect(report.submissionTelemetry!.byStatus.SKIPPED_EXPIRED).toBeGreaterThanOrEqual(1);
    expect(report.submissionTelemetry!.byStatus.SKIPPED_SCAM).toBeGreaterThanOrEqual(1);
    expect(report.submittedApplications.some((s) => s.targetName.includes('Senior ICU Nurse'))).toBe(true);
    expect(report.submittedApplications.some((s) => s.targetName.includes('Duplicate ICU Nurse'))).toBe(false);
    expect(report.submittedApplications.some((s) => s.targetName.includes('Guaranteed Visa Nurse'))).toBe(false);
    expect(report.submittedApplications.some((s) => s.targetName.includes('No longer accepting'))).toBe(false);
  }, 30000);
});
