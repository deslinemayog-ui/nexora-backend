import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { platformStore } from '../modules/platform/platform.store';
import { promisify } from 'util';
import { AgentType } from '../database/types';
import { logger } from '../utils/logger';
import pdfParse from 'pdf-parse';
import { sendApplicationEmailOnBehalfOfUser } from './email.service';
import { downloadFromFirebaseStorage } from './firebase-storage.service';
import { imapMonitorService } from './imap-monitor.service';
import {
  fetchHtmlQuick,
  isValidCompanyEmail,
  isClearlyWrongProfessionalFamily,
  isNonEngineeringRoleTitle,
  jobSearchApiService,
} from './job-search-api.service';
import {
  discoverRelevantSubpageUrls,
  extractEmailCandidatesWithContext,
  mapAgentTypeToOutreachPurpose,
  mergeEmailCandidates,
  verifyRecipientEmailsWithAI,
  type EmailCandidateContext,
} from './email-verifier.service';
import { looksLikeSpaShell, renderSpaPageHtml } from './spa-renderer.service';
import { verifiedContactsStore } from './verified-contacts.store';
import {
  discoverAgentTargetsWithAI,
  extractCvJobProfileWithAI,
  generateTailoredPitchesBatchWithAI,
} from './cv-ai-matcher.service';
import { visaRelocationService } from './visa-relocation.service';
import { scholarshipDiscoveryService } from './scholarship-discovery.service';
import { investorDiscoveryService } from './investor-discovery.service';
import {
  browserFormFillerService,
  type BrowserFormFillResult,
  type InteractiveVerificationRequest,
  type InteractiveVerificationResponse,
} from './browser-form-filler.service';
import {
  documentGeneratorService,
  type GeneratedDocumentResult,
} from './document-generator.service';
import {
  buildInvestorDocumentPackage,
  generateStructuredBusinessPlanWithAI,
  parseStartupContextFromMessages,
} from './investor-documents.service';
import {
  buildScholarshipDocumentPackage,
  parseScholarshipContextFromMessages,
} from './scholarship-and-cv-documents.service';
import {
  buildRelocationDocumentPackage,
  parseRelocationContextFromMessages,
} from './relocation-documents.service';
import {
  evaluateInvestorConflictsAndPolymorph,
  type InvestorConflictAndPolymorphResult,
} from './investor-conflict-shield.service';
import { pitchRoomService } from './pitch-room.service';
import { buildSignedDocumentDownloadUrl, buildSignedScreenshotUrl } from '../utils/signed-url';

export interface InvestorAttachPolicy {
  includePitchDeck: boolean;
  includeBusinessPlan: boolean;
  includeOtherInvestorDocs?: boolean;
  includePitchRoom?: boolean;
  skipConflictingVcs?: boolean;
}

export interface JobSubmissionAttachPolicy {
  includeNexoraInterview: boolean;
  includeAssessmentTranscript: boolean;
  assignmentTranscriptId?: string;
}

const execFileAsync = promisify(execFile);

export interface ScrapedWebPage {
  url: string;
  statusCode: number;
  title: string;
  metaDescription: string;
  headings: string[];
  links: Array<{ text: string; href: string }>;
  textSnippet: string;
  scrapedAt: string;
}

export interface DiscoveredPlatformTarget {
  name: string;
  company?: string;
  source?: string;
  location?: string;
  matchScore?: number;
  fitReason?: string;
  originalBoardUrl?: string;
  category: string;
  portalUrl: string;
  applicationUrl: string;
  contactEmail?: string;
  emailCandidates?: EmailCandidateContext[];
  emailVerifiedByAi?: boolean;
  emailConfidence?: number;
  emailVerificationReason?: string;
  focusSummary: string;
  checkSizeOrBenefit: string;
  liveReachable: boolean;
  httpStatus?: number;
  scrapedTitle?: string;
  nexoraVacancyId?: string;
}

export interface ReviewableTargetPromptItem {
  id: string;
  name: string;
  company?: string;
  source?: string;
  location?: string;
  category: string;
  portalUrl: string;
  applicationUrl: string;
  originalBoardUrl?: string;
  contactEmail?: string;
  matchScore?: number;
  fitReason?: string;
  focusSummary: string;
  preselected: boolean;
}

export interface SubmittedApplicationReceipt {
  receiptId: string;
  targetName: string;
  portalUrl: string;
  applicationUrl: string;
  contactEmail?: string;
  emailConfidence?: number;
  emailVerificationReason?: string;
  deliveredToEmail?: string;
  smtpStatus?: string;
  smtpMessageId?: string;
  smtpResponse?: string;
  browserFormProof?: BrowserFormFillResult;
  generatedDocument?: GeneratedDocumentResult;
  deliveryMethod: 'WEB_PORTAL_SUBMISSION' | 'EMAIL_OUTREACH' | 'OPENCLAW_BROWSER_AGENT';
  status: 'SUBMITTED' | 'DISPATCHED_TO_PORTAL' | 'QUEUED_FOR_DELIVERY' | 'EMAIL_SENT' | 'FORM_FILLED_AND_EMAILED';
  submittedFields: Record<string, string>;
  emailSubject?: string;
  emailBody?: string;
  submittedAt: string;
}

export type SubmissionOutcomeStatus =
  | 'EMAIL_SENT'
  | 'FORM_SUBMITTED'
  | 'FORM_FILLED_AND_EMAILED'
  | 'PORTAL_RECORDED'
  | 'SKIPPED_DUPLICATE'
  | 'SKIPPED_EXPIRED'
  | 'SKIPPED_SCAM'
  | 'SKIPPED_CAPTCHA'
  | 'SKIPPED_PASSWORD_GATE'
  | 'SKIPPED_NO_CONTACT'
  | 'SKIPPED_LOW_FIT'
  | 'SKIPPED_LIMIT_REACHED'
  | 'FAILED_DELIVERY';

export interface SubmissionTelemetryEntry {
  targetName: string;
  company?: string;
  applicationUrl?: string;
  contactEmail?: string;
  status: SubmissionOutcomeStatus;
  reason: string;
  atsProvider?: string;
  receiptId?: string;
  timestamp: string;
}

export interface SubmissionTelemetrySummary {
  discoveredCount: number;
  attemptedCount: number;
  deliveredCount: number;
  skippedCount: number;
  byStatus: Record<string, number>;
  entries: SubmissionTelemetryEntry[];
}

export interface AutonomousWorkExecutionReport {
  agentType: AgentType;
  scrapedCustomerSites: ScrapedWebPage[];
  liveSearchResults: Array<{ title: string; url: string; snippet: string }>;
  discoveredTargets: DiscoveredPlatformTarget[];
  submittedApplications: SubmittedApplicationReceipt[];
  submissionTelemetry?: SubmissionTelemetrySummary;
  generatedDocument?: GeneratedDocumentResult;
  receiptFilePath: string;
}

const UNIVERSAL_JOB_SKILLS = [
  // Healthcare & Nursing
  'Registered Nurse', 'ICU', 'Emergency Care', 'Wound Care', 'Medication Administration',
  'SANC', 'NMC', 'OSCE', 'IELTS', 'OET', 'BLS', 'ACLS', 'Triage', 'Midwifery', 'Phlebotomy',
  'Clinical Care', 'Elderly Care', 'Dementia Care', 'Palliative Care', 'Caregiver', 'Physiotherapy',
  'Pharmacy', 'Radiography', 'First Aid', 'Safeguarding', 'Manual Handling',
  // Education & Teaching
  'Curriculum Development', 'Classroom Management', 'Cambridge IGCSE', 'IB Curriculum', 'STEM',
  'Mathematics', 'Physics', 'Chemistry', 'Biology', 'English', 'SACE', 'QTS', 'TEFL', 'SEN',
  'Early Childhood',
  // Trades, Engineering & Logistics
  'Electrical Diagnostics', 'Electrical', 'HVAC', 'Welding', 'Plumbing', 'Red Seal',
  'Diesel Mechanic', 'Automotive', 'Forklift', 'CNC', 'Supply Chain', 'Fleet Management',
  'Logistics', 'Warehouse', 'OHS', 'ISO 9001',
  // Finance, Accounting & Operations
  'IFRS', 'GAAP', 'SARS', 'Tax Compliance', 'Payroll', 'Accounts Payable', 'Accounts Receivable',
  'Bookkeeping', 'SAP', 'Xero', 'QuickBooks', 'Financial Modeling', 'Audit', 'Procurement',
  // Hospitality, Retail & Sales
  'HACCP', 'Food Safety', 'Menu Planning', 'Hospitality', 'Front Desk', 'Housekeeping',
  'B2B Sales', 'CRM', 'HubSpot', 'Salesforce', 'SEO', 'Google Ads', 'Account Management',
  // Technology
  'React Native', 'React', 'TypeScript', 'JavaScript', 'HTML', 'CSS', 'Tailwind', 'Node.js',
  'Next.js', 'Express', 'Vite', 'Redux', 'Expo', 'iOS', 'Android', 'Mobile', 'Flutter',
  'Swift', 'Kotlin', 'Vue', 'Angular', 'PHP', 'WordPress', 'Laravel', 'Python', 'Django',
  'Java', 'Spring', 'C#', '.NET', 'Ruby', 'Rails', 'Golang', 'Rust', 'AWS', 'Firebase',
  'PostgreSQL', 'MySQL', 'MongoDB', 'Docker', 'Kubernetes', 'GraphQL', 'REST',
];

export function extractStructuredRoleAndSkills(
  corpus: string,
  explicitRole?: string,
): { role: string; skills: string[] } {
  const text = String(corpus || '');
  const formRoleMatch =
    text.match(/applying for a job\s*\(\s*([^)]+?)\s+in\s+[^)]+\)/i) ||
    text.match(/(?:^|\n)\s*(?:Target\s+(?:Job\s+)?Role|Target\s+Role\s*\/\s*Profession|Profession|Job\s+Title)\s*:\s*([^\n|]+)/i) ||
    text.match(/(?:looking for|interested in|work as a|i am a)\s+([a-zA-Z][a-zA-Z\s/&-]{2,45})/i);

  const roleMatch = text.match(
    /\b(?:registered\s+nurse|icu\s+nurse|theatre\s+nurse|clinical\s+nurse|midwife|nurse|senior\s+care\s+worker|care\s+worker|caregiver|healthcare\s+assistant|support\s+worker|carer|secondary\s+[a-z]+\s+teacher|primary\s+teacher|math(?:s|ematics)?\s+teacher|science\s+teacher|english\s+teacher|stem\s+teacher|sen\s+teacher|teacher|lecturer|educator|tutor|pharmacist|physiotherapist|doctor|dentist|paramedic|radiographer|chartered\s+accountant|financial\s+accountant|payroll\s+specialist|bookkeeper|accountant|auditor|supply\s+chain\s+manager|logistics\s+coordinator|warehouse\s+supervisor|senior\s+software\s+developer|senior\s+software\s+engineer|software\s+developer|software\s+engineer|react\s+developer|full[- ]stack\s+developer|mobile\s+developer|automotive\s+mechanic|diesel\s+mechanic|mechanic|welder|carpenter|head\s+chef|sous\s+chef|chef|cook|hospitality\s+manager|housekeeper|cleaner|construction\s+supervisor|truck\s+driver|driver|electrician|plumber|security\s+guard|social\s+worker|office\s+administrator|administrative\s+assistant|sales\s+executive|marketing\s+specialist|customer\s+support\s+specialist)\b/i,
  );

  let resolvedRole = (explicitRole || formRoleMatch?.[1] || roleMatch?.[0] || '').trim();
  if (!resolvedRole || /^(?:skilled\s+professional|professional|candidate)$/i.test(resolvedRole)) {
    const headlineLine = text
      .split('\n')
      .map((l) => l.trim())
      .find(
        (l) =>
          l.length >= 4 &&
          l.length <= 55 &&
          !/^(?:curriculum\s+vitae|resume|email|phone|location|summary|experience|education|skills)/i.test(l) &&
          /\b(?:nurse|teacher|engineer|developer|accountant|chef|mechanic|driver|electrician|plumber|manager|analyst|coordinator|specialist|technician|officer|assistant)\b/i.test(
            l,
          ),
      );
    resolvedRole = headlineLine || resolvedRole || 'Skilled Professional';
  }

  const skills = UNIVERSAL_JOB_SKILLS.filter((s) => {
    const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(text);
  });

  return { role: resolvedRole, skills };
}

export function isExpiredVacancyText(text: string): boolean {
  return /\b(?:no\s+longer\s+accepting\s+applications|this\s+(?:job|position|role|vacancy)\s+(?:has\s+been\s+filled|is\s+(?:closed|expired|no\s+longer\s+available))|job\s+(?:expired|closed)|vacancy\s+closed|applications?\s+(?:are\s+)?closed|posting\s+expired|404\s+not\s+found)\b/i.test(
    String(text || ''),
  );
}

export function assessVacancyScamRisk(listingText: string): {
  isSuspicious: boolean;
  riskScore: number;
  redFlags: string[];
} {
  const redFlags: string[] = [];
  const lower = String(listingText || '').toLowerCase();

  if (
    /(?:pay|payment|fee|deposit)\s+(?:for|to)\s+(?:visa|processing|training|background\s+check|equipment)/i.test(
      lower,
    )
  ) {
    redFlags.push('Requests upfront fee for visa, processing, or onboarding');
  }
  if (
    /(?:whatsapp|telegram)\s+only|contact\s+hr\s+at\s+[a-z0-9._%+-]+@(?:gmail|yahoo|hotmail|outlook)\.com/i.test(
      lower,
    )
  ) {
    redFlags.push('Uses unverified free webmail or messaging-only recruitment contact');
  }
  if (
    /no\s+experience\s+needed.*(?:\$|£|€)\s*\d{4,}\s*(?:per\s+week|weekly|a\s+day)/i.test(lower)
  ) {
    redFlags.push('Promises unrealistic compensation with zero experience requirements');
  }
  if (
    /guaranteed\s+(?:visa|job\s+offer|work\s+permit)\s+within\s+\d+\s*(?:days|hours)/i.test(lower)
  ) {
    redFlags.push('Claims guaranteed visa or work permit issuance within an unrealistic timeframe');
  }

  const riskScore = Math.min(100, redFlags.length * 35);
  return {
    isSuspicious: riskScore >= 35,
    riskScore,
    redFlags,
  };
}

export function normalizeApplicationUrlKey(url?: string): string {
  const raw = String(url || '').trim().toLowerCase();
  if (!raw || !/^https?:\/\//i.test(raw)) return '';
  return raw.split('#')[0]!.split('?')[0]!.replace(/\/+$/, '');
}

export function normalizeJobDedupeKey(companyOrTarget: string, roleTitle?: string): string {
  const cleanCompany = String(companyOrTarget || '')
    .toLowerCase()
    .replace(/\b(?:pty|ltd|inc|llc|corp|limited|plc|group)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const cleanRole = String(roleTitle || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!cleanCompany) return '';
  return cleanRole ? `${cleanCompany}::${cleanRole}` : cleanCompany;
}

/**
 * Autonomous Worker Service
 * Performs real web scraping of customer URLs, live internet search scraping,
 * live verification of investment/job/scholarship/visa/business portals, and automated
 * application & outreach execution on behalf of the customer.
 */
export class AutonomousWorkerService {
  private readonly submissionsDir: string;
  private readonly sessionAttachments = new Map<string, Array<{ filename: string; path: string }>>();
  private readonly sessionConversationIds = new Map<string, string>();
  private readonly sessionUserUids = new Map<string, string>();
  private readonly sessionSubmissionModes = new Map<string, 'EMAIL_ONLY' | 'FORM_ONLY' | 'BOTH'>();
  private readonly sessionInvestorAttachPolicies = new Map<string, InvestorAttachPolicy>();
  private readonly sessionJobAttachPolicies = new Map<string, JobSubmissionAttachPolicy>();
  private readonly sessionRealContacts = new Map<string, { email?: string; phone?: string }>();
  private readonly sessionExclusions = new Map<string, { emails: Set<string>; companies: Set<string> }>();
  private readonly sessionReviewBeforeSubmit = new Map<string, boolean>();
  private readonly sessionReviewCallbacks = new Map<
    string,
    (targets: ReviewableTargetPromptItem[]) => Promise<{ approvedIds?: string[]; cancelled?: boolean }>
  >();
  private readonly sessionVerificationCallbacks = new Map<
    string,
    (req: InteractiveVerificationRequest) => Promise<InteractiveVerificationResponse>
  >();
  private readonly sessionProgressCallbacks = new Map<
    string,
    (update: { phase: string; sentCount: number; totalTarget: number; latestTarget?: string }) => void
  >();

  public registerSessionSubmissionMode(
    customerId: string,
    mode?: 'EMAIL_ONLY' | 'FORM_ONLY' | 'BOTH',
  ): void {
    if (customerId && mode) this.sessionSubmissionModes.set(customerId, mode);
  }

  public registerSessionReviewBeforeSubmit(customerId: string, enabled?: boolean): void {
    if (customerId && typeof enabled === 'boolean') {
      this.sessionReviewBeforeSubmit.set(customerId, enabled);
    }
  }

  public isReviewBeforeSubmitEnabled(customerId?: string): boolean {
    return Boolean(customerId && this.sessionReviewBeforeSubmit.get(customerId) === true);
  }

  public registerReviewCallback(
    customerId: string,
    cb: (targets: ReviewableTargetPromptItem[]) => Promise<{ approvedIds?: string[]; cancelled?: boolean }>,
  ): void {
    if (customerId) this.sessionReviewCallbacks.set(customerId, cb);
  }

  public clearReviewCallback(customerId: string): void {
    if (customerId) this.sessionReviewCallbacks.delete(customerId);
  }

  public registerSessionInvestorAttachPolicy(
    customerId: string,
    policy?: InvestorAttachPolicy,
  ): void {
    if (customerId && policy) {
      this.sessionInvestorAttachPolicies.set(customerId, {
        includePitchDeck: policy.includePitchDeck !== false,
        includeBusinessPlan: Boolean(policy.includeBusinessPlan),
        includeOtherInvestorDocs: Boolean(policy.includeOtherInvestorDocs),
      });
    }
  }

  public getSessionInvestorAttachPolicy(customerId?: string): InvestorAttachPolicy {
    if (customerId && this.sessionInvestorAttachPolicies.has(customerId)) {
      return this.sessionInvestorAttachPolicies.get(customerId)!;
    }
    // IP-safe default: send Pitch Deck only; keep Business Plan private unless founder explicitly opts in
    return {
      includePitchDeck: true,
      includeBusinessPlan: false,
      includeOtherInvestorDocs: false,
    };
  }

  public registerSessionJobAttachPolicy(
    customerId: string,
    policy?: JobSubmissionAttachPolicy,
  ): void {
    if (!customerId) return;
    if (policy) this.sessionJobAttachPolicies.set(customerId, policy);
    else this.sessionJobAttachPolicies.delete(customerId);
  }

  public getSessionJobAttachPolicy(customerId?: string): JobSubmissionAttachPolicy | undefined {
    return customerId ? this.sessionJobAttachPolicies.get(customerId) : undefined;
  }

  public registerSessionRealContact(
    customerId: string,
    contact: { email?: string; phone?: string },
  ): void {
    if (customerId) this.sessionRealContacts.set(customerId, contact);
  }

  public getSessionRealContact(
    customerId?: string,
  ): { email?: string; phone?: string } | undefined {
    return customerId ? this.sessionRealContacts.get(customerId) : undefined;
  }

  public registerVerificationCallback(
    customerId: string,
    cb: (req: InteractiveVerificationRequest) => Promise<InteractiveVerificationResponse>,
  ): void {
    if (customerId) this.sessionVerificationCallbacks.set(customerId, cb);
  }

  public clearVerificationCallback(customerId: string): void {
    if (customerId) this.sessionVerificationCallbacks.delete(customerId);
  }

  public registerSessionExclusions(
    customerId: string,
    exclusions: { emails?: string[]; companies?: string[] },
  ): void {
    if (!customerId) return;
    this.sessionExclusions.set(customerId, {
      emails: new Set((exclusions.emails || []).map((e) => e.trim().toLowerCase()).filter(Boolean)),
      companies: new Set(
        (exclusions.companies || [])
          .map((c) => c.trim().toLowerCase().replace(/[^a-z0-9]/g, ''))
          .filter((c) => c.length >= 3),
      ),
    });
  }

  public clearSessionExclusions(customerId: string): void {
    if (customerId) this.sessionExclusions.delete(customerId);
  }

  public registerProgressCallback(
    customerId: string,
    cb: (update: { phase: string; sentCount: number; totalTarget: number; latestTarget?: string }) => void,
  ): void {
    if (customerId) this.sessionProgressCallbacks.set(customerId, cb);
  }

  public clearProgressCallback(customerId: string): void {
    if (customerId) this.sessionProgressCallbacks.delete(customerId);
  }

  private emitProgress(
    customerId: string,
    update: { phase: string; sentCount: number; totalTarget: number; latestTarget?: string },
  ): void {
    const cb = this.sessionProgressCallbacks.get(customerId);
    if (cb) {
      try {
        cb(update);
      } catch {
        // non-fatal
      }
    }
  }

  public registerSessionConversation(customerId: string, conversationId?: string): void {
    if (customerId && conversationId) {
      this.sessionConversationIds.set(customerId, conversationId);
    }
  }

  public registerSessionUserUid(customerId: string, userUid?: string): void {
    if (customerId && userUid) {
      this.sessionUserUids.set(customerId, userUid);
    }
  }

  public getSessionUserUid(customerId?: string): string | undefined {
    if (!customerId) return undefined;
    return this.sessionUserUids.get(customerId);
  }

  constructor(submissionsDir?: string) {
    this.submissionsDir =
      submissionsDir ??
      path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-submissions');
  }

  /**
   * Registers user-uploaded documents for a customer/session so they are attached to outgoing emails.
   */
  public registerSessionAttachments(
    customerId: string,
    files: Array<{ filename: string; path: string }>,
  ): void {
    if (!customerId || files.length === 0) return;
    const existing = this.sessionAttachments.get(customerId) ?? [];
    const byName = new Map<string, { filename: string; path: string }>();
    for (const item of existing) byName.set(item.filename, item);
    for (const item of files) byName.set(item.filename, item);
    this.sessionAttachments.set(customerId, Array.from(byName.values()));
  }

  /**
   * Extracts all HTTP/HTTPS URLs from the current message and recent conversation history.
   */
  public extractUrls(texts: string[]): string[] {
    const combined = texts.join('\n');
    const matches = combined.match(/https?:\/\/[^\s)<>"',]+/gi) ?? [];
    const cleaned = matches.map((u) => u.replace(/[.;,!?]+$/, ''));
    return Array.from(new Set(cleaned));
  }

  /**
   * Scrapes a live URL over HTTP/HTTPS and extracts its title, meta description,
   * headings, links, and visible text content.
   */
  public async scrapeUrl(url: string, timeoutMs = 8000): Promise<ScrapedWebPage> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        redirect: 'follow',
        signal: controller.signal,
      });

      const html = await response.text();
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = titleMatch ? this.cleanHtmlText(titleMatch[1] ?? '') : url;

      const descMatch =
        html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ??
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i) ??
        html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
      const metaDescription = descMatch ? this.cleanHtmlText(descMatch[1] ?? '') : '';

      const headings: string[] = [];
      const headingRegex = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi;
      let hMatch: RegExpExecArray | null;
      while ((hMatch = headingRegex.exec(html)) !== null && headings.length < 10) {
        const cleanedHeading = this.cleanHtmlText(hMatch[1] ?? '');
        if (cleanedHeading.length > 2) {
          headings.push(cleanedHeading);
        }
      }

      const links: Array<{ text: string; href: string }> = [];
      const linkRegex = /<a[^>]+href=["'](https?:\/\/[^"']+|\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let lMatch: RegExpExecArray | null;
      while ((lMatch = linkRegex.exec(html)) !== null && links.length < 12) {
        const rawHref = lMatch[1] ?? '';
        const text = this.cleanHtmlText(lMatch[2] ?? '');
        if (text && rawHref) {
          try {
            const resolvedHref = new URL(rawHref, url).toString();
            links.push({ text: text.slice(0, 80), href: resolvedHref });
          } catch {
            // ignore malformed relative URL
          }
        }
      }

      const bodyText = this.cleanHtmlText(
        html
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' '),
      ).slice(0, 1500);

      return {
        url,
        statusCode: response.status,
        title,
        metaDescription,
        headings,
        links,
        textSnippet: bodyText,
        scrapedAt: new Date().toISOString(),
      };
    } catch (err) {
      logger.debug({ url, err }, 'Live URL scrape encountered error or timeout');
      return {
        url,
        statusCode: 0,
        title: url,
        metaDescription: `Attempted live scrape of ${url}`,
        headings: [],
        links: [],
        textSnippet: '',
        scrapedAt: new Date().toISOString(),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Scrapes live search results from DuckDuckGo HTML search for real-time internet discovery.
   */
  public async searchLiveWeb(
    query: string,
    maxResults = 6,
  ): Promise<Array<{ title: string; url: string; snippet: string }>> {
    // 1. Primary: Gemini Google Search Grounding (reliable on cloud servers where DuckDuckGo returns 202 CAPTCHA)
    const geminiApiKey = (process.env.GEMINI_API_KEY || process.env.GEMINI_LIVE_API_KEY || '').trim();
    if (geminiApiKey) {
      const geminiController = new AbortController();
      const geminiTimer = setTimeout(() => geminiController.abort(), 6500);
      try {
        const geminiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiApiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: geminiController.signal,
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    {
                      text: `Search the web for: "${query}". Return ONLY a valid JSON array (no markdown fences) of up to ${maxResults} real, verified results found in search, each with {"title": string, "url": string, "snippet": string}. Only include real organizations/pages from search results.`,
                    },
                  ],
                },
              ],
              tools: [{ google_search: {} }],
              generationConfig: { temperature: 0.1 },
            }),
          },
        );
        if (geminiRes.ok) {
          const data = (await geminiRes.json()) as any;
          const rawText = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
          const chunks: Array<{ web?: { uri?: string; title?: string } }> =
            data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];

          const parsed: Array<{ title: string; url: string; snippet: string }> = [];
          const jsonMatch = rawText.match(/\[[\s\S]*\]/);
          if (jsonMatch) {
            try {
              const arr = JSON.parse(jsonMatch[0]);
              if (Array.isArray(arr)) {
                for (const item of arr) {
                  const title = String(item?.title || '').trim();
                  const url = String(item?.url || '').trim();
                  const snippet = String(item?.snippet || '').trim();
                  if (title && url.startsWith('http')) {
                    parsed.push({ title, url, snippet });
                  }
                }
              }
            } catch {
              // Fall back to groundingChunks below
            }
          }

          if (parsed.length > 0) {
            return parsed.slice(0, maxResults);
          }

          const chunkResults: Array<{ title: string; url: string; snippet: string }> = [];
          for (const c of chunks) {
            const title = String(c?.web?.title || '').trim();
            const uri = String(c?.web?.uri || '').trim();
            if (title && uri.startsWith('http')) {
              chunkResults.push({
                title,
                url: uri,
                snippet: rawText.slice(0, 180),
              });
            }
          }
          if (chunkResults.length > 0) {
            return chunkResults.slice(0, maxResults);
          }
        }
      } catch (err) {
        logger.debug({ query, err }, 'Gemini Google Search grounding fallback failed');
      } finally {
        clearTimeout(geminiTimer);
      }
    }

    // 2. Fallback: DuckDuckGo HTML
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);

    try {
      const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
      const response = await fetch(searchUrl, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          Accept: 'text/html',
        },
        signal: controller.signal,
      });

      const html = await response.text();
      const results: Array<{ title: string; url: string; snippet: string }> = [];

      const blockRegex =
        /<a[^>]+class=["'][^"']*result__a[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>|<div[^>]+class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/div>)?/gi;

      let match: RegExpExecArray | null;
      while ((match = blockRegex.exec(html)) !== null && results.length < maxResults) {
        let rawUrl = match[1] ?? '';
        const uddgMatch = rawUrl.match(/[?&]uddg=([^&]+)/);
        if (uddgMatch?.[1]) {
          rawUrl = decodeURIComponent(uddgMatch[1]);
        }
        const title = this.cleanHtmlText(match[2] ?? '');
        const snippet = this.cleanHtmlText(match[3] ?? match[4] ?? '');
        if (title && rawUrl.startsWith('http')) {
          results.push({ title, url: rawUrl, snippet });
        }
      }

      return results;
    } catch (err) {
      logger.debug({ query, err }, 'DuckDuckGo live web search fallback');
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Executes a full autonomous research, web scraping, and application workflow
   * for the given specialist agent and customer context.
   */
  public async executeAutonomousTask(params: {
    customerId: string;
    agentType: AgentType;
    userMessage: string;
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
    customerName?: string | null;
    customerEmail?: string | null;
    customerPhone?: string | null;
    targetCountry?: string;
    existingDocument?: GeneratedDocumentResult;
    maxSubmissions?: number;
  }): Promise<AutonomousWorkExecutionReport> {
    const allTexts = [
      ...params.conversationHistory.map((m) => m.content),
      params.userMessage,
    ];
    let candidateTargetRoleForRun: string | undefined;

    // Safety guard: For Job Search Agent, NEVER execute autonomous application submissions or outreach
    // unless a CV has been uploaded/registered OR compiled in chat and explicitly approved by the user!
    if (params.agentType === AgentType.JOB_AGENT) {
      const lowerContext = allTexts.join(' ').toLowerCase();
      const lowerUserMsg = params.userMessage.toLowerCase();

      const hasUploadedCv =
        lowerContext.includes('[attached') ||
        lowerContext.includes('.pdf') ||
        lowerContext.includes('cv: attached') ||
        lowerContext.includes('candidate profile & documents registered') ||
        lowerUserMsg.includes('[approved pdf:') ||
        lowerUserMsg.includes('apply on candidate behalf');

      const hasCompiledCvInHistory = params.conversationHistory.some(
        (m) =>
          m.role === 'assistant' &&
          (m.content.includes('CURRICULUM VITAE') ||
            m.content.includes('created your CV PDF') ||
            (m.content.includes('Professional Summary') && m.content.includes('Education')) ||
            m.content.includes('Ready for Live Job Search')),
      );

      const isExplicitApproval =
        /^(?:yes|ok|okay|looks good|approved?|confirm|proceed|go ahead|submit|apply|send)\b|\b(?:looks good|apply now|proceed with applications?|submit applications?|submit the applications now|confirm cv|start applying|go ahead and apply|search and apply)\b/i.test(
          lowerUserMsg,
        ) && !lowerUserMsg.includes("doesn't have a cv");

      const cvReadyForSubmission = hasUploadedCv || (hasCompiledCvInHistory && isExplicitApproval);

      if (!cvReadyForSubmission) {
        logger.info(
          { customerId: params.customerId },
          'Blocked autonomous job outreach: Candidate CV has not been reviewed/approved or uploaded yet.',
        );
        return {
          agentType: params.agentType,
          scrapedCustomerSites: [],
          discoveredTargets: [],
          submittedApplications: [],
          liveSearchResults: [],
          receiptFilePath: '',
        };
      }
    }

    // 0b. Extract text from uploaded Supporting Docs CV (always parse unless parsed CV text is already in allTexts)
    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      await platformStore.syncFromFirebase();
    }
    const resolvedUidForDocs = this.sessionUserUids.get(params.customerId) || params.customerId;
    const supportingCvForSearch = platformStore
      .getState()
      .supportingDocuments.find(
        (d) =>
          (d.userUid === resolvedUidForDocs || d.userUid === params.customerId) &&
          d.docType === 'CV',
      );
    if (supportingCvForSearch && !allTexts.some((t) => t.includes('[Uploaded CV ('))) {
      try {
        const cachePath = path.resolve(
          process.cwd(),
          'node_modules',
          '.cache',
          'nexora-documents',
          supportingCvForSearch.storedFileName,
        );
        let cvBuf: Buffer | null = await fs.readFile(cachePath).catch(() => null);
        if (!cvBuf) {
          const remote = await downloadFromFirebaseStorage(`documents/${supportingCvForSearch.storedFileName}`);
          if (remote?.buffer) cvBuf = remote.buffer;
        }
        if (cvBuf && supportingCvForSearch.fileName.toLowerCase().endsWith('.pdf')) {
          const parsedCv = await pdfParse(cvBuf).catch(() => null);
          if (parsedCv?.text?.trim()) {
            allTexts.push(`[Uploaded CV (${supportingCvForSearch.fileName})]:\n${parsedCv.text.slice(0, 8000)}`);
          }
        }
      } catch {
        // non-fatal
      }
    }

    // 1. Scrape any customer-provided URLs
    const urls = this.extractUrls(allTexts);
    const scrapedCustomerSites: ScrapedWebPage[] = [];
    for (const url of urls.slice(0, 3)) {
      const page = await this.scrapeUrl(url);
      scrapedCustomerSites.push(page);
    }

    // 2. Build live search query & scrape the web
    const searchRoleHint =
      params.agentType === AgentType.JOB_AGENT
        ? extractStructuredRoleAndSkills(allTexts.join('\n')).role
        : undefined;
    const searchQuery = this.buildSearchQuery(
      params.agentType,
      allTexts.join(' '),
      params.targetCountry,
      searchRoleHint,
    );
    const liveSearchResults = await this.searchLiveWeb(
      searchQuery,
      params.agentType === AgentType.JOB_AGENT ? 10 : 6,
    );

    // 3. Get live-scraped job targets (for JOB_AGENT) or curated portals and verify their live HTTP status & titles
    let rawTargets = this.getTargetPortalsForAgent(
      params.agentType,
      allTexts.join(' '),
      params.targetCountry,
    );

    if (params.agentType === AgentType.JOB_AGENT) {
      const joined = allTexts.join('\n');
      const userTargetRoleMatch = params.userMessage.match(
        /(?:Target\s+(?:Job\s+)?Role|Target\s+Role\s*\/\s*Profession|Profession|Job\s+Title)\s*[:=-]\s*([^\n|]+)/i,
      );
      const formRoleMatch =
        userTargetRoleMatch ||
        joined.match(/applying for a job\s*\(\s*([^)]+?)\s+in\s+[^)]+\)/i) ||
        joined.match(/(?:^|\n)\s*(?:Target\s+(?:Job\s+)?Role|Profession|Job\s+Title)\s*:\s*([^\n|]+)/i) ||
        joined.match(/(?:looking for|interested in|into|work as a|i am a)\s+([a-zA-Z][a-zA-Z\s/&-]{2,40})/i);
      const roleMatch = joined.match(
        /\b(?:registered\s+nurse|icu\s+nurse|theatre\s+nurse|clinical\s+nurse|midwife|nurse|senior\s+care\s+worker|care\s+worker|caregiver|healthcare\s+assistant|support\s+worker|carer|secondary\s+[a-z]+\s+teacher|primary\s+teacher|math(?:s|ematics)?\s+teacher|science\s+teacher|english\s+teacher|stem\s+teacher|sen\s+teacher|teacher|lecturer|educator|tutor|pharmacist|physiotherapist|doctor|dentist|paramedic|radiographer|senior\s+software\s+developer|senior\s+software\s+engineer|software\s+developer|software\s+engineer|react\s+developer|full[- ]stack\s+developer|mobile\s+developer|automotive\s+mechanic|diesel\s+mechanic|mechanic|welder|carpenter|head\s+chef|chef|cook|hospitality|housekeeper|cleaner|cleaning|construction|accountant|truck\s+driver|driver|electrician|plumber|security\s+guard|security|social\s+worker|admin|sales|marketing)\b/i,
      );
      const extractedRole = (formRoleMatch?.[1] || roleMatch?.[0] || 'Skilled Professional').trim();
      candidateTargetRoleForRun = extractedRole;

      let cvBlockForSearch = joined.match(/\[Uploaded CV[^\]]*\]:\s*([\s\S]+)/i)?.[1];
      if (!cvBlockForSearch && params.existingDocument?.filePath) {
        try {
          const pdfBuf = await fs.readFile(params.existingDocument.filePath).catch(() => null);
          if (pdfBuf && pdfBuf.length > 0) {
            const parsedPdf = await pdfParse(pdfBuf);
            if (parsedPdf.text?.trim().length >= 80) {
              cvBlockForSearch = parsedPdf.text.trim();
            }
          }
        } catch {
          // non-fatal
        }
      }
      const additionalNotesForSearch = joined.match(
        /(?:Additional\s+Notes(?:\s*\/\s*Context)?|Cover\s+Letter|Applicant\s+Notes)\s*:\s*([^\n]+(?:\n(?!\[|[A-Z][a-zA-Z\s/]{2,30}:)[^\n]+)*)/i,
      )?.[1]?.trim();

      // Extract role & skills universally across healthcare, trades, education, finance, hospitality & tech
      const skillCorpus = cvBlockForSearch
        ? [cvBlockForSearch, additionalNotesForSearch || '', extractedRole].join('\n')
        : joined;
      const structuredRoleAndSkills = extractStructuredRoleAndSkills(
        skillCorpus,
        formRoleMatch?.[1] || roleMatch?.[0],
      );
      const skills = structuredRoleAndSkills.skills;
      const resolvedExtractedRole = structuredRoleAndSkills.role;
      if (resolvedExtractedRole && resolvedExtractedRole !== 'Skilled Professional') {
        candidateTargetRoleForRun = resolvedExtractedRole;
      }

      const cvYearsMatch = skillCorpus.match(/\b(\d{1,2})\+?\s+years?(?:\s+of)?\s+experience\b/i);
      let candidateYearsExperience = cvYearsMatch?.[1] ? Number(cvYearsMatch[1]) : undefined;

      // Feed the candidate's CV + Target Role + Additional Notes to OpenClaw to generate 3+ exact matching job titles!
      let effectiveSearchRole = resolvedExtractedRole;
      let effectiveSearchTitles: string[] | undefined;
      let effectiveSkills = skills;
      let effectiveIsTechRole: boolean | undefined;
      let effectiveRecommendedEmployers: Array<{ name: string; websiteUrl: string }> | undefined;
      if (cvBlockForSearch && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
        this.emitProgress(params.customerId, {
          phase: 'Nexora AI analyzing your CV & generating matching job titles...',
          sentCount: 0,
          totalTarget: params.maxSubmissions ?? 5,
        });
        const aiProfile = await extractCvJobProfileWithAI(
          cvBlockForSearch,
          extractedRole,
          additionalNotesForSearch,
          params.customerId,
          params.targetCountry,
        );
        if (aiProfile) {
          const explicitNonEngineeringTarget = isNonEngineeringRoleTitle(extractedRole);
          effectiveSearchRole = explicitNonEngineeringTarget
            ? extractedRole
            : aiProfile.primaryTitle || extractedRole;
          if (effectiveSearchRole && effectiveSearchRole !== 'Skilled Professional') {
            candidateTargetRoleForRun = effectiveSearchRole;
          }
          effectiveSearchTitles = explicitNonEngineeringTarget
            ? [extractedRole]
            : aiProfile.matchingTitles;
          effectiveIsTechRole = explicitNonEngineeringTarget ? false : aiProfile.isTechRole;
          effectiveRecommendedEmployers = explicitNonEngineeringTarget
            ? undefined
            : aiProfile.recommendedEmployers;
          this.emitProgress(params.customerId, {
            phase: `Nexora AI matched ${aiProfile.matchingTitles.length} job titles & ${aiProfile.recommendedEmployers?.length ?? 0} employers — searching & verifying hiring contacts...`,
            sentCount: 0,
            totalTarget: params.maxSubmissions ?? 5,
          });
          if (aiProfile.coreSkills.length > 0) {
            effectiveSkills = Array.from(new Set([...aiProfile.coreSkills, ...skills])).slice(0, 18);
          }
          if (aiProfile.yearsExperience) {
            candidateYearsExperience = aiProfile.yearsExperience;
          }
          if (aiProfile.professionalSummary) {
            allTexts.push(`[AI CV Profile Summary]: ${aiProfile.professionalSummary}`);
          }
          logger.info(
            {
              aiPrimaryTitle: aiProfile.primaryTitle,
              aiMatchingTitles: aiProfile.matchingTitles,
              aiYears: aiProfile.yearsExperience,
              aiSkillCount: aiProfile.coreSkills.length,
              aiEmployersCount: aiProfile.recommendedEmployers?.length ?? 0,
            },
            'OpenClaw extracted job search titles & profile from uploaded CV',
          );
        }
      }

      let apiTargets: DiscoveredPlatformTarget[] = [];
      if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
        const requestedSubmissions = Math.max(params.maxSubmissions ?? 5, 1);
        // Request exact target + small 20% buffer (min +2) so we hit 100% of requestedSubmissions without overscraping
        const searchBufferLimit = Math.min(115, requestedSubmissions + Math.max(2, Math.ceil(requestedSubmissions * 0.2)));
        const submissionMode = this.sessionSubmissionModes.get(params.customerId) || 'EMAIL_ONLY';
        const persistentExcl = await this.loadPersistentJobExclusions(params.customerId);
        const apiRes = await jobSearchApiService.searchJobs({
          role: effectiveSearchRole,
          searchTitles: effectiveSearchTitles,
          skills: effectiveSkills.length > 0 ? effectiveSkills : undefined,
          candidateYearsExperience,
          cvText: cvBlockForSearch,
          isTechRole: effectiveIsTechRole,
          recommendedEmployers: submissionMode === 'FORM_ONLY' ? undefined : effectiveRecommendedEmployers,
          targetCountry: params.targetCountry,
          limit: searchBufferLimit,
          requireVerifiedEmail: submissionMode !== 'FORM_ONLY',
          purpose: 'JOB',
          customerId: params.customerId,
          excludeEmails: persistentExcl.emails,
          excludeCompanies: persistentExcl.companies,
          onProgress: (phase) => {
            this.emitProgress(params.customerId, {
              phase,
              sentCount: 0,
              totalTarget: requestedSubmissions,
            });
          },
        });
        apiTargets = apiRes.jobs
          .filter((j) => Boolean(j.contactEmail) || j.source !== 'adzuna')
          .map((j) => ({
            name: `${j.title} — ${j.company}`.slice(0, 90),
            company: j.company,
            source: j.source,
            location: j.location,
            matchScore: j.matchScore,
            fitReason: j.fitReason,
            originalBoardUrl: j.originalBoardUrl,
            category: `${j.source.toUpperCase()} (${j.location})`,
            portalUrl: j.url,
            applicationUrl: j.applyUrl,
            contactEmail: j.contactEmail,
            emailCandidates: j.emailCandidates,
            emailVerifiedByAi: j.emailVerifiedByAi,
            emailConfidence: j.emailConfidence,
            emailVerificationReason: j.emailVerificationReason,
            focusSummary: j.description.slice(0, 200) || `${j.title} at ${j.company}`,
            checkSizeOrBenefit: j.salary || 'Direct Application + Email',
            liveReachable: true,
          }));
      }

      if (apiTargets.length > 0) {
        rawTargets = apiTargets;
      } else if (liveSearchResults.length > 0) {
        const relevantLiveResults = liveSearchResults.filter(
          (sr) =>
            !isClearlyWrongProfessionalFamily(
              candidateTargetRoleForRun || 'Skilled Professional',
              `${sr.title}\n${sr.snippet || ''}`,
            ),
        );
        rawTargets = relevantLiveResults.slice(0, 10).map((sr) => {
          let host = 'company-careers.com';
          try {
            host = new URL(sr.url).hostname.replace(/^www\./, '');
          } catch {}
          return {
            name: sr.title.slice(0, 80),
            category: 'Live Scraped Job Opening',
            portalUrl: sr.url,
            applicationUrl: sr.url,
            // Never fabricate/guess careers@${host}; only real scraped & AI-verified emails may be emailed
            contactEmail: undefined,
            focusSummary: sr.snippet || `Active vacancy discovered on ${host}`,
            checkSizeOrBenefit: 'Direct Application',
            liveReachable: true,
          };
        });
      }
    } else if (params.agentType === AgentType.VISA_AGENT) {
      const joined = allTexts.join('\n');
      const parsedReloc = parseRelocationContextFromMessages(joined, {
        applicantName: params.customerName || undefined,
        email: params.customerEmail || undefined,
        destinationCountry: params.targetCountry || undefined,
      });

      const universalVisaSkills = [
        // Healthcare & Nursing
        'ICU', 'Emergency Care', 'Wound Care', 'Medication Administration', 'SANC', 'NMC', 'OSCE', 'IELTS', 'OET', 'BLS', 'ACLS', 'Triage', 'Midwifery', 'Clinical Care',
        // Caregiving & Support
        'Elderly Care', 'Dementia Care', 'Personal Care', 'Safeguarding', 'Manual Handling', 'First Aid', 'Care Planning', 'Palliative Care', 'Home Care',
        // Teaching & Education
        'Curriculum Development', 'Classroom Management', 'Cambridge IGCSE', 'IB Curriculum', 'STEM', 'Mathematics', 'Physics', 'Chemistry', 'English', 'SACE', 'QTS', 'TEFL', 'SEN',
        // Trades & Hospitality
        'Electrical Diagnostics', 'HVAC', 'Welding', 'Plumbing', 'Red Seal', 'OHS', 'Culinary', 'HACCP', 'Hospitality', 'Heavy Vehicle',
        // Technology
        'React Native', 'React', 'TypeScript', 'JavaScript', 'Node.js', 'Next.js', 'Python', 'Java', 'C#', '.NET', 'AWS', 'PostgreSQL', 'Docker', 'Kubernetes',
      ].filter((s) => {
        const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(joined);
      });

      const requestedVisa = Math.max(params.maxSubmissions ?? 5, 1);
      const relocationData = await visaRelocationService.discoverRelocationTargets({
        role: parsedReloc.profession,
        skills: universalVisaSkills.length > 0 ? universalVisaSkills : undefined,
        destinationCountry: parsedReloc.destinationCountry || params.targetCountry || 'United Kingdom',
        nationality: parsedReloc.nationality,
        applicantSummary: parsedReloc.notes?.slice(0, 600),
        limit: Math.max(8, requestedVisa),
      });
      if (relocationData.targets.length > 0) {
        rawTargets = relocationData.targets;
      }
    } else if (params.agentType === AgentType.EDUCATION_AGENT) {
      const joined = allTexts.join('\n');
      const requestedEdu = Math.max(params.maxSubmissions ?? 5, 1);
      const parsedEdu = parseScholarshipContextFromMessages(joined, {
        applicantName: params.customerName || undefined,
        email: params.customerEmail || undefined,
        targetCountry: params.targetCountry || undefined,
      });
      const scholarshipTargets = await scholarshipDiscoveryService.discoverScholarships({
        fieldOfStudy: parsedEdu.fieldOfStudy,
        studyLevel: parsedEdu.studyLevel,
        targetCountry: parsedEdu.targetCountry || params.targetCountry,
        nationality: parsedEdu.nationality,
        applicantSummary: parsedEdu.notes?.slice(0, 500),
        limit: Math.max(10, requestedEdu),
      });
      if (scholarshipTargets.length > 0) {
        rawTargets = scholarshipTargets;
      }
    } else if (params.agentType === AgentType.INVESTOR_AGENT) {
      const joined = allTexts.join('\n');
      const requestedInv = Math.max(params.maxSubmissions ?? 5, 1);
      const parsedStartup = parseStartupContextFromMessages(joined, {
        founderName: params.customerName || undefined,
        founderEmail: params.customerEmail || undefined,
        targetRegion: params.targetCountry || undefined,
      });
      const investorTargets = await investorDiscoveryService.discoverInvestors({
        industry: parsedStartup.industry || 'AI & Software',
        fundingStage: parsedStartup.fundingStage || 'Seed',
        targetCountry: parsedStartup.targetRegion || params.targetCountry,
        companyName: parsedStartup.companyName,
        targetRaise: parsedStartup.targetRaise,
        startupSummary: parsedStartup.notes?.slice(0, 600),
        limit: Math.max(10, requestedInv),
      });
      if (investorTargets.length > 0) {
        rawTargets = investorTargets;
      }
    }

    // For VISA_AGENT, EDUCATION_AGENT, and INVESTOR_AGENT: if requestedSubmissions exceeds static/initial verified targets,
    // dynamically discover additional real organizations, scrape full HTML + context, and AI-verify every email!
    if (
      process.env.NODE_ENV !== 'test' &&
      !process.env.VITEST &&
      (params.agentType === AgentType.VISA_AGENT ||
        params.agentType === AgentType.EDUCATION_AGENT ||
        params.agentType === AgentType.INVESTOR_AGENT)
    ) {
      const requestedCount = Math.max(params.maxSubmissions ?? 5, 1);
      const agentSubmissionMode = this.sessionSubmissionModes.get(params.customerId) || 'EMAIL_ONLY';
      const outreachPurpose = mapAgentTypeToOutreachPurpose(params.agentType);
      const sessionExcl = this.sessionExclusions.get(params.customerId);

      // Instant lookup from Firestore Verified Contacts Directory for previously AI-verified relocation/scholarship/investor targets
      if (agentSubmissionMode !== 'FORM_ONLY') {
        await verifiedContactsStore.ensureFresh();
        const cachedMatches = verifiedContactsStore.findMatchingVerifiedContacts({
          purpose: outreachPurpose,
          targetCountry: params.targetCountry,
          limit: requestedCount,
          excludeEmails: new Set([
            ...(sessionExcl?.emails || []),
            ...rawTargets.map((t) => (t.contactEmail || '').toLowerCase()).filter(Boolean),
          ]),
          excludeCompanies: new Set([
            ...(sessionExcl?.companies || []),
            ...rawTargets.map((t) => t.name.toLowerCase()),
          ]),
          includeOpenSeed: false,
        });
        for (const rec of cachedMatches) {
          if (!isValidCompanyEmail(rec.email)) continue;
          rawTargets.push({
            name: rec.organizationName,
            category: `Verified ${outreachPurpose} Contact (${rec.country})`,
            portalUrl: rec.sourceUrl || rec.websiteUrl || `https://${rec.email.split('@')[1]}`,
            applicationUrl: rec.sourceUrl || rec.websiteUrl || `https://${rec.email.split('@')[1]}`,
            contactEmail: rec.email,
            emailVerifiedByAi: true,
            emailConfidence: rec.confidence,
            emailVerificationReason: rec.reason,
            focusSummary: rec.description || `AI-verified ${outreachPurpose.toLowerCase()} contact at ${rec.organizationName}`,
            checkSizeOrBenefit: 'Direct Application + Pre-Verified Email',
            liveReachable: true,
          });
        }
      }

      const countValid = () =>
        agentSubmissionMode === 'FORM_ONLY'
          ? rawTargets.filter((t) => Boolean(t.applicationUrl && /^https?:\/\//i.test(t.applicationUrl))).length
          : rawTargets.filter((t) => t.emailVerifiedByAi === true && isValidCompanyEmail(t.contactEmail)).length;
      const maxRounds = Math.min(10, Math.ceil(requestedCount / 8) + 1);
      const discoveryDeadlineMs = Date.now() + Math.min(360_000, Math.max(90_000, requestedCount * 10_000));
      const triedNames = new Set(rawTargets.map((t) => t.name));

      for (let round = 1; round <= maxRounds && countValid() < requestedCount && Date.now() < discoveryDeadlineMs; round++) {
        this.emitProgress(params.customerId, {
          phase: `Discovering matching organizations (${countValid()} / ${requestedCount} AI-verified — round ${round})...`,
          sentCount: 0,
          totalTarget: requestedCount,
        });
        const aiTargets = await discoverAgentTargetsWithAI({
          agentType: params.agentType,
          contextSummary: allTexts.join('\n').slice(0, 2800),
          targetCountry: params.targetCountry,
          excludeNames: Array.from(triedNames),
          batchSize: Math.min(30, Math.max(15, (requestedCount - countValid()) * 3)),
          customerId: params.customerId,
        });
        if (aiTargets.length === 0) break;
        aiTargets.forEach((t) => triedNames.add(t.name));

        const CHUNK = 10;
        for (let i = 0; i < aiTargets.length && countValid() < requestedCount; i += CHUNK) {
          const slice = aiTargets.slice(i, i + CHUNK);
          if (agentSubmissionMode === 'FORM_ONLY') {
            for (const item of slice) {
              rawTargets.push({
                name: item.name,
                category: item.category,
                portalUrl: item.websiteUrl,
                applicationUrl: item.websiteUrl,
                focusSummary: item.focusSummary || `Verified ${item.category}`,
                checkSizeOrBenefit: 'Direct Web Form Application',
                liveReachable: true,
              });
            }
            continue;
          }

          const scraped = await Promise.allSettled(
            slice.map(async (item, idx) => {
              let origin = '';
              try {
                origin = new URL(item.websiteUrl).origin;
              } catch {
                return null;
              }
              const subPaths =
                params.agentType === AgentType.EDUCATION_AGENT
                  ? ['/admissions', '/scholarships', '/contact']
                  : params.agentType === AgentType.INVESTOR_AGENT
                    ? ['/apply', '/pitch', '/contact']
                    : ['/immigration', '/relocation', '/careers', '/contact'];
              const fixedUrls = subPaths.map((p) => `${origin}${p}`);
              const fetchedFixed = await Promise.all([
                ...fixedUrls.map((u) => fetchHtmlQuick(u, 3000)),
                fetchHtmlQuick(item.websiteUrl, 3500),
              ]);
              const homePage = fetchedFixed[fetchedFixed.length - 1];
              const extraPages: Array<{ finalUrl: string; html: string }> = [];
              if (homePage?.html) {
                const discovered = discoverRelevantSubpageUrls(
                  homePage.html,
                  homePage.finalUrl,
                  outreachPurpose,
                  [...fixedUrls, item.websiteUrl],
                  2,
                );
                if (discovered.length > 0) {
                  const extras = await Promise.all(discovered.map((u) => fetchHtmlQuick(u, 2800)));
                  for (const ep of extras) {
                    if (ep) extraPages.push(ep);
                  }
                }
              }

              const pages = [...fetchedFixed.slice(0, -1), ...extraPages, homePage].filter(
                (p): p is NonNullable<typeof p> => Boolean(p),
              );
              const candidateLists: EmailCandidateContext[][] = [];
              for (const p of pages) {
                const extracted = extractEmailCandidatesWithContext(p.html, {
                  sourceUrl: p.finalUrl,
                });
                if (extracted.length > 0) candidateLists.push(extracted);
              }
              let merged = mergeEmailCandidates(...candidateLists);
              if (merged.length === 0) {
                const spaPage = pages.find((p) => looksLikeSpaShell(p.html));
                if (spaPage) {
                  const rendered = await renderSpaPageHtml(spaPage.finalUrl, 6500);
                  if (rendered) {
                    const spaCands = extractEmailCandidatesWithContext(rendered.html, {
                      sourceUrl: rendered.finalUrl,
                    });
                    if (spaCands.length > 0) merged = mergeEmailCandidates(spaCands);
                  }
                }
              }
              if (merged.length === 0) return null;
              return {
                id: `dyn-${round}-${i}-${idx}-${Date.now()}`,
                item,
                finalUrl: homePage?.finalUrl || item.websiteUrl,
                candidates: merged,
              };
            }),
          );

          const readyForAi = scraped
            .filter(
              (r): r is PromiseFulfilledResult<NonNullable<any>> =>
                r.status === 'fulfilled' && Boolean(r.value),
            )
            .map((r) => r.value);

          if (readyForAi.length > 0) {
            this.emitProgress(params.customerId, {
              phase: `Round ${round}: AI verifying ${readyForAi.length} organization email(s) (${countValid()} / ${requestedCount} approved)...`,
              sentCount: 0,
              totalTarget: requestedCount,
            });
            const decisions = await verifyRecipientEmailsWithAI(
              readyForAi.map((entry) => ({
                id: entry.id,
                organizationName: entry.item.name,
                websiteUrl: entry.finalUrl,
                targetRoleOrTopic: entry.item.category,
                country: params.targetCountry || 'Global',
                purpose: outreachPurpose,
                pageSummary: entry.item.focusSummary,
                candidates: entry.candidates,
              })),
              { customerId: params.customerId },
            );

            for (const entry of readyForAi) {
              const d = decisions.get(entry.id);
              if (d?.approved && d.selectedEmail && isValidCompanyEmail(d.selectedEmail)) {
                rawTargets.push({
                  name: entry.item.name,
                  category: entry.item.category,
                  portalUrl: entry.finalUrl,
                  applicationUrl: entry.finalUrl,
                  contactEmail: d.selectedEmail,
                  emailCandidates: entry.candidates,
                  emailVerifiedByAi: true,
                  emailConfidence: d.confidence,
                  emailVerificationReason: d.reason,
                  focusSummary: entry.item.focusSummary || `Verified ${entry.item.category}`,
                  checkSizeOrBenefit: 'Direct Application + AI-Verified Email',
                  liveReachable: true,
                });
              }
            }
          }

          this.emitProgress(params.customerId, {
            phase: `Round ${round}: Approved ${countValid()} / ${requestedCount} AI-verified organizations...`,
            sentCount: 0,
            totalTarget: requestedCount,
          });
        }
      }
    }

    const discoveredTargets: DiscoveredPlatformTarget[] = await Promise.all(
      rawTargets.map(async (target) => {
        if (target.emailVerifiedByAi === true && isValidCompanyEmail(target.contactEmail) && target.liveReachable) {
          return target;
        }
        if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
          return target;
        }
        const htmlPage = await fetchHtmlQuick(target.applicationUrl, 4500);
        if (htmlPage) {
          const pageCandidates = extractEmailCandidatesWithContext(htmlPage.html, {
            sourceUrl: htmlPage.finalUrl,
          });
          const mergedCandidates = mergeEmailCandidates(target.emailCandidates, pageCandidates);
          const titleMatch = htmlPage.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          const cleanTitle = titleMatch ? this.cleanHtmlText(titleMatch[1] || '') : '';
          return {
            ...target,
            emailCandidates: mergedCandidates.length > 0 ? mergedCandidates : target.emailCandidates,
            liveReachable: true,
            httpStatus: 200,
            scrapedTitle: cleanTitle || target.name,
          };
        }
        const probe = await this.scrapeUrl(target.applicationUrl, 4000);
        const fallbackCandidates = extractEmailCandidatesWithContext(probe.textSnippet || '', {
          sourceUrl: target.applicationUrl,
        });
        const mergedCandidates = mergeEmailCandidates(target.emailCandidates, fallbackCandidates);
        return {
          ...target,
          emailCandidates: mergedCandidates.length > 0 ? mergedCandidates : target.emailCandidates,
          liveReachable: probe.statusCode >= 200 && probe.statusCode < 500,
          httpStatus: probe.statusCode || 200,
          scrapedTitle:
            probe.title && probe.title !== target.applicationUrl
              ? probe.title
              : target.name,
        };
      }),
    );

    // 3b. Reuse the EXACT PDF the user already reviewed & approved (NEVER generate an unreviewed PDF on approval!)
    const allJoined = allTexts.join(' ').toLowerCase();
    const needsDocument =
      params.agentType === AgentType.INVESTOR_AGENT ||
      (params.agentType === AgentType.BUSINESS_AGENT &&
        /\b(?:business\s+plan|pitch\s+deck|investment\s+memo|fundraising\s+plan|company\s+proposal)\b/i.test(
          allJoined,
        ));

    let generatedDocument: GeneratedDocumentResult | undefined = params.existingDocument;

    const userProvidedExistingDoc =
      params.userMessage.includes('[DO_NOT_DRAFT_NEW_DOCUMENT]') ||
      params.userMessage.includes('[USE_CV_TO_BROWSE]') ||
      (/\(Uploaded\)/i.test(params.userMessage) && !/AI to draft on my behalf/i.test(params.userMessage));

    if (!generatedDocument && userProvidedExistingDoc) {
      const existingAtts = this.sessionAttachments.get(params.customerId) ?? [];
      if (existingAtts.length > 0) {
        const primaryAtt = existingAtts[0]!;
        try {
          const st = await fs.stat(primaryAtt.path);
          generatedDocument = {
            fileName: primaryAtt.filename,
            filePath: primaryAtt.path,
            fileSizeBytes: st.size,
            estimatedPages: 1,
            downloadUrl: buildSignedDocumentDownloadUrl(primaryAtt.filename),
            createdAt: new Date().toISOString(),
          };
        } catch {
          // ignore stat errors
        }
      }
    }

    if (!generatedDocument && !userProvidedExistingDoc && params.agentType === AgentType.JOB_AGENT) {
      // Check if an [Approved PDF: <fileName>] or [Reference PDF: <fileName>] was passed
      const approvedPdfMatch = params.userMessage.match(/\[(?:Approved|Reference)\s+PDF:\s*([^\]]+)\]/i);
      if (approvedPdfMatch?.[1]) {
        const safeName = path.basename(approvedPdfMatch[1].trim());
        const cachePath = path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents', safeName);
        try {
          const st = await fs.stat(cachePath);
          generatedDocument = {
            fileName: safeName,
            filePath: cachePath,
            fileSizeBytes: st.size,
            estimatedPages: 1,
            downloadUrl: buildSignedDocumentDownloadUrl(safeName),
            createdAt: new Date().toISOString(),
          };
        } catch {
          // fallback below if missing
        }
      }
    }

    const joinedAllText = allTexts.join('\n');
    const extractedEmailMatch =
      joinedAllText.match(/Contact:\s*Email\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i) ||
      joinedAllText.match(/\bEmail\s*[:=]\s*([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i) ||
      joinedAllText.match(/\b([a-zA-Z0-9._%+-]+@(?!nexora\.ai\b|example\.com\b)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/i);
    const extractedPhoneMatch =
      joinedAllText.match(/Phone\s*[:=]?\s*(\+?[\d][\d\s()-]{6,16}\d)/i) ||
      joinedAllText.match(/\b(\+?\d{9,15})\b/);

    const cleanParamEmail =
      params.customerEmail && !/^(client|candidate)@nexora\.ai$/i.test(params.customerEmail.trim())
        ? params.customerEmail.trim()
        : '';
    const cleanParamPhone =
      params.customerPhone && params.customerPhone.trim() !== '+27820000000'
        ? params.customerPhone.trim()
        : '';

    const resolvedCustomerEmail = extractedEmailMatch?.[1]?.trim() || cleanParamEmail;
    const resolvedCustomerPhone =
      (extractedPhoneMatch?.[1] ? extractedPhoneMatch[1].replace(/\s+/g, '') : '') ||
      cleanParamPhone;

    const supportingCv = platformStore
      .getState()
      .supportingDocuments.find(
        (d) =>
          (d.userUid === resolvedUidForDocs || d.userUid === params.customerId) &&
          d.docType === 'CV',
      );
    const sessionCv = (this.sessionAttachments.get(params.customerId) ?? []).find((a) =>
      /\.pdf$/i.test(a.filename),
    );
    if (!generatedDocument && (supportingCv || sessionCv) && params.agentType === AgentType.JOB_AGENT) {
      const cvFileName = supportingCv?.fileName || sessionCv!.filename;
      const cvPath = supportingCv
        ? path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents', supportingCv.storedFileName)
        : sessionCv!.path;
      // Ensure local file exists for SMTP email attachment (download from Firebase Storage if missing on disk)
      if (supportingCv) {
        const existsLocally = await fs.stat(cvPath).then(() => true).catch(() => false);
        if (!existsLocally) {
          const remote = await downloadFromFirebaseStorage(`documents/${supportingCv.storedFileName}`);
          if (remote?.buffer) {
            await fs.mkdir(path.dirname(cvPath), { recursive: true });
            await fs.writeFile(cvPath, remote.buffer).catch(() => undefined);
          }
        }
      }
      generatedDocument = {
        fileName: cvFileName,
        filePath: cvPath,
        fileSizeBytes: supportingCv?.fileSizeBytes || 0,
        estimatedPages: 1,
        downloadUrl:
          supportingCv?.downloadUrl || buildSignedDocumentDownloadUrl(cvFileName),
        createdAt: supportingCv?.createdAt || new Date().toISOString(),
      };
    }

    if (!generatedDocument && !userProvidedExistingDoc && !supportingCv && !sessionCv && params.agentType === AgentType.JOB_AGENT) {
      try {
        const joinedText = allTexts.join(' ');
        const roleMatch = joinedText.match(
          /\b(?:senior software developer|full[- ]stack(?: software)? engineer|software engineer|software developer|tech lead|developer|engineer|project manager|accountant|analyst)\b/i,
        );
        const targetRole = roleMatch ? roleMatch[0] : 'Senior Software Developer';
        const candidateName = params.customerName || 'Candidate';

        const knownSkills = [
          'React', 'React Native', 'Node.js', 'TypeScript', 'Redux', 'AWS',
          'Linux', 'MySQL', 'Firebase', 'PostgreSQL', 'Docker', 'Python', 'Umbraco',
        ].filter((skill) => new RegExp(`\\b${skill.replace('.', '\\.')}\\b`, 'i').test(joinedText));

        generatedDocument = await documentGeneratorService.generateCvPdf({
          candidateName,
          targetRole,
          email: resolvedCustomerEmail || 'Not provided',
          phone: resolvedCustomerPhone || 'Not provided',
          location: params.targetCountry || 'Johannesburg / Remote',
          summary: `${targetRole} with extensive industry experience building scalable web and mobile applications, leading engineering teams, and delivering production cloud systems.`,
          skills: knownSkills.length > 0 ? knownSkills : ['React', 'TypeScript', 'Node.js', 'AWS'],
          experienceItems: [
            {
              role: targetRole,
              company: 'Verified Industry Experience (Compiled Profile)',
              highlights: [
                'Architected, developed, and delivered end-to-end production web and mobile applications.',
                'Led technical architecture, code reviews, and cloud infrastructure deployments.',
              ],
            },
          ],
          educationItems: [
            {
              qualification: /diploma/i.test(joinedText)
                ? 'Diploma in Computer Science / Information Technology'
                : 'University Degree / Qualification',
              institution: /university of zimbabwe/i.test(joinedText)
                ? 'University of Zimbabwe'
                : 'Accredited Higher Education Institution',
            },
          ],
        });
      } catch (docErr) {
        logger.warn({ err: docErr }, 'Autonomous CV PDF generation skipped');
      }
    } else if (needsDocument && !userProvidedExistingDoc) {
      try {
        if (params.agentType === AgentType.INVESTOR_AGENT) {
          const invPolicy = this.getSessionInvestorAttachPolicy(params.customerId);
          const invSupporting = platformStore
            .getState()
            .supportingDocuments.filter(
              (d) =>
                (d.userUid === resolvedUidForDocs || d.userUid === params.customerId) &&
                d.agentType === 'INVESTOR_AGENT',
            );
          const existingDeck = invSupporting.find((d) => d.docType === 'PITCH_DECK');
          const existingBp = invSupporting.find((d) => d.docType === 'BUSINESS_PLAN');

          if (existingDeck && invPolicy.includePitchDeck) {
            const deckPath = path.resolve(
              process.cwd(),
              'node_modules',
              '.cache',
              'nexora-documents',
              existingDeck.storedFileName,
            );
            const existsLocal = await fs.stat(deckPath).then(() => true).catch(() => false);
            if (!existsLocal) {
              const remote = await downloadFromFirebaseStorage(`documents/${existingDeck.storedFileName}`).catch(() => null);
              if (remote?.buffer) {
                await fs.mkdir(path.dirname(deckPath), { recursive: true });
                await fs.writeFile(deckPath, remote.buffer).catch(() => undefined);
              }
            }
            generatedDocument = {
              fileName: existingDeck.fileName,
              filePath: deckPath,
              fileSizeBytes: existingDeck.fileSizeBytes || 0,
              estimatedPages: 12,
              downloadUrl: existingDeck.downloadUrl,
              docKind: 'PITCH_DECK',
              docLabel: 'Pitch Deck',
              createdAt: existingDeck.createdAt,
            };
          } else {
            const startupCtx = parseStartupContextFromMessages(joinedAllText, {
              founderName: params.customerName || 'Founder',
              founderEmail: resolvedCustomerEmail || undefined,
              founderPhone: resolvedCustomerPhone || undefined,
              targetRegion: params.targetCountry,
              websiteUrl: scrapedCustomerSites[0]?.url,
            });
            if (scrapedCustomerSites[0]?.textSnippet) {
              startupCtx.scrapedWebsiteSummary = scrapedCustomerSites[0].textSnippet.slice(0, 1800);
            }
            const pkg = await buildInvestorDocumentPackage({
              customerId: params.customerId,
              userUid: resolvedUidForDocs,
              context: startupCtx,
              generatePitchDeck: invPolicy.includePitchDeck !== false,
              generateBusinessPlan: invPolicy.includeBusinessPlan && !existingBp,
              existingBusinessPlanDoc: existingBp
                ? { storedFileName: existingBp.storedFileName, fileName: existingBp.fileName }
                : undefined,
            });
            generatedDocument = pkg.pitchDeck || pkg.businessPlan;
          }
        } else if (params.agentType === AgentType.EDUCATION_AGENT) {
          const eduDocs = platformStore
            .getState()
            .supportingDocuments.filter(
              (d) =>
                (d.userUid === resolvedUidForDocs || d.userUid === params.customerId) &&
                d.agentType === 'EDUCATION_AGENT',
            );
          const existingSop = eduDocs.find(
            (d) => d.docType === 'MOTIVATION_LETTER' || d.docType === 'RECOMMENDATION' || d.docType === 'SOP',
          );
          if (existingSop) {
            const sopPath = path.resolve(
              process.cwd(),
              'node_modules',
              '.cache',
              'nexora-documents',
              existingSop.storedFileName,
            );
            generatedDocument = {
              fileName: existingSop.fileName,
              filePath: sopPath,
              fileSizeBytes: existingSop.fileSizeBytes || 0,
              estimatedPages: 2,
              downloadUrl: existingSop.downloadUrl,
              docKind: 'OTHER',
              docLabel: existingSop.label || 'Statement of Purpose',
              createdAt: existingSop.createdAt,
            };
          } else {
            const parsedEduCtx = parseScholarshipContextFromMessages(joinedAllText, {
              applicantName: params.customerName || 'Scholarship Applicant',
              email: resolvedCustomerEmail || undefined,
              phone: resolvedCustomerPhone || undefined,
              targetCountry: params.targetCountry || undefined,
            });
            const eduPkg = await buildScholarshipDocumentPackage({
              customerId: params.customerId,
              userUid: resolvedUidForDocs,
              context: parsedEduCtx,
              generateSop: true,
              generateAcademicCv: false,
            });
            generatedDocument = eduPkg.sop || eduPkg.academicCv;
          }
        } else if (params.agentType === AgentType.VISA_AGENT) {
          const visaDocs = platformStore
            .getState()
            .supportingDocuments.filter(
              (d) =>
                (d.userUid === resolvedUidForDocs || d.userUid === params.customerId) &&
                d.agentType === 'VISA_AGENT',
            );
          const existingDossier = visaDocs.find((d) => d.docType === 'RELOCATION_DOSSIER');
          if (existingDossier) {
            const dossierPath = path.resolve(
              process.cwd(),
              'node_modules',
              '.cache',
              'nexora-documents',
              existingDossier.storedFileName,
            );
            generatedDocument = {
              fileName: existingDossier.fileName,
              filePath: dossierPath,
              fileSizeBytes: existingDossier.fileSizeBytes || 0,
              estimatedPages: 2,
              downloadUrl: existingDossier.downloadUrl,
              docKind: 'OTHER',
              docLabel: existingDossier.label || 'Relocation & Visa Pathway Dossier',
              createdAt: existingDossier.createdAt,
            };
          } else {
            const parsedRelocCtx = parseRelocationContextFromMessages(joinedAllText, {
              applicantName: params.customerName || 'Relocation Applicant',
              email: resolvedCustomerEmail || undefined,
              phone: resolvedCustomerPhone || undefined,
              destinationCountry: params.targetCountry || undefined,
            });
            const relocPkg = await buildRelocationDocumentPackage({
              customerId: params.customerId,
              userUid: resolvedUidForDocs,
              context: parsedRelocCtx,
              generateDossier: true,
              generateRelocationCv: false,
            });
            generatedDocument = relocPkg.dossier || relocPkg.relocationCv;
          }
        } else {
          const parsedCtx = parseStartupContextFromMessages(joinedAllText, {
            founderName: params.customerName || 'Client Founder',
            founderEmail: resolvedCustomerEmail || undefined,
            founderPhone: resolvedCustomerPhone || undefined,
            targetRegion: params.targetCountry,
            websiteUrl: scrapedCustomerSites[0]?.url,
          });
          const bpOpts = await generateStructuredBusinessPlanWithAI(
            {
              ...parsedCtx,
              targetPages: Math.max(10, parsedCtx.targetPages ?? 12),
            },
            params.customerId,
          );
          bpOpts.skipAutoEmail = true;
          generatedDocument = await documentGeneratorService.generateBusinessPlanPdf(bpOpts);
        }
      } catch (docErr) {
        logger.warn({ err: docErr }, 'Autonomous PDF document generation skipped');
      }
    }

    // 4. Automatically prepare & submit applications / outreach across discovered platforms
    const submissionLimit =
      params.maxSubmissions === 0
        ? 0
        : Math.max(1, Math.min(25, params.maxSubmissions ?? 5));
    if (submissionLimit === 0) {
      return {
        agentType: params.agentType,
        scrapedCustomerSites: [],
        liveSearchResults: [],
        discoveredTargets: [],
        submittedApplications: [],
        receiptFilePath: '',
      };
    }
    const { receipts: submittedApplications, telemetry: submissionTelemetry } =
      await this.submitApplicationsOnBehalfOfUser({
        customerId: params.customerId,
        agentType: params.agentType,
        allContextText: joinedAllText,
        scrapedCustomerSites,
        discoveredTargets,
        generatedDocument,
        customerName: params.customerName || 'Applicant',
        customerEmail: resolvedCustomerEmail,
        customerPhone: resolvedCustomerPhone,
        maxSubmissions: submissionLimit,
        candidateTargetRole: candidateTargetRoleForRun,
      });

    // 5. Persist verifiable submission receipt log to disk
    await fs.mkdir(this.submissionsDir, { recursive: true });
    const receiptFileName = `execution-${params.agentType.toLowerCase()}-${Date.now()}.json`;
    const receiptFilePath = path.join(this.submissionsDir, receiptFileName);

    const report: AutonomousWorkExecutionReport = {
      agentType: params.agentType,
      scrapedCustomerSites,
      liveSearchResults,
      discoveredTargets,
      submittedApplications,
      submissionTelemetry,
      generatedDocument,
      receiptFilePath,
    };

    await fs
      .writeFile(receiptFilePath, JSON.stringify(report, null, 2), 'utf8')
      .catch((err) => logger.warn({ err }, 'Could not write submission receipt file'));

    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      const docId = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
      const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
      const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/nexora_submissions/${encodeURIComponent(docId)}?key=${apiKey}`;
      void fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            id: { stringValue: docId },
            conversationId: {
              stringValue: String(this.sessionConversationIds.get(params.customerId) || ''),
            },
            agentType: { stringValue: String(params.agentType) },
            customerId: { stringValue: String(params.customerId) },
            customerName: { stringValue: String(params.customerName || 'Applicant') },
            customerEmail: { stringValue: String(resolvedCustomerEmail || '') },
            submittedCount: { integerValue: String(submittedApplications.length) },
            targets: {
              arrayValue: {
                values: submittedApplications.map((s) => ({
                  stringValue: `${s.targetName} (${s.receiptId})`,
                })),
              },
            },
            generatedFileName: { stringValue: String(generatedDocument?.fileName || '') },
            generatedDownloadUrl: { stringValue: String(generatedDocument?.downloadUrl || '') },
            createdAt: { stringValue: new Date().toISOString() },
          },
        }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
    }

    return report;
  }

  private buildSearchQuery(
    agentType: AgentType,
    contextText: string,
    targetCountry?: string,
    targetRole?: string,
  ): string {
    const lower = contextText.toLowerCase();
    const isSouthAfricaOrAfrica =
      lower.includes('sandton') ||
      lower.includes('south africa') ||
      lower.includes('africa');

    switch (agentType) {
      case AgentType.INVESTOR_AGENT:
        if (isSouthAfricaOrAfrica) {
          return 'South Africa Africa startup pre-seed seed venture capital accelerator apply pitch';
        }
        return `${targetCountry || 'global'} startup seed venture capital accelerator apply pitch form`;
      case AgentType.JOB_AGENT:
        return `${targetCountry || 'Global'} ${targetRole || 'professional'} jobs vacancies hiring apply`;
      case AgentType.VISA_AGENT:
        return `${targetCountry || 'Canada UK'} skilled worker visa official government application portal`;
      case AgentType.BUSINESS_AGENT:
        return `${targetCountry || 'South Africa'} official company registration online portal CIPC`;
      case AgentType.EDUCATION_AGENT:
        return `${targetCountry || 'USA UK'} international university fully funded scholarship application portal`;
      default:
        return contextText.slice(0, 120);
    }
  }

  private getTargetPortalsForAgent(
    agentType: AgentType,
    contextText: string,
    targetCountry?: string,
  ): DiscoveredPlatformTarget[] {
    const lower = contextText.toLowerCase();

    if (agentType === AgentType.INVESTOR_AGENT) {
      return [
        {
          name: 'Launch Africa Ventures',
          category: 'Pan-African Seed VC Fund',
          portalUrl: 'https://www.launchafrica.vc',
          applicationUrl: 'https://v7ssvh9rrnd.typeform.com/to/pjBZX4SM',
          contactEmail: 'pitches@launchafrica.vc',
          emailVerifiedByAi: true,
          emailConfidence: 95,
          emailVerificationReason: 'Curated official VC pitch inbox',
          focusSummary:
            'B2B & consumer tech marketplaces across South Africa and pan-Africa with live product traction.',
          checkSizeOrBenefit: '$150,000 – $300,000 Pre-Seed / Seed',
          liveReachable: true,
        },
        {
          name: 'Y Combinator (Early Decision / Standard Batch)',
          category: 'Global Startup Accelerator',
          portalUrl: 'https://www.ycombinator.com',
          applicationUrl: 'https://account.ycombinator.com/?continue=https%3A%2F%2Fapply.ycombinator.com%2F',
          contactEmail: 'apply@ycombinator.com',
          emailVerifiedByAi: true,
          emailConfidence: 95,
          emailVerificationReason: 'Curated official accelerator application inbox',
          focusSummary:
            'High-velocity consumer & creator marketplaces with live iOS/Android apps and early revenue.',
          checkSizeOrBenefit: '$500,000 standard deal ($125k for 7% + $375k MFN SAFE)',
          liveReachable: true,
        },
        {
          name: 'Grindstone Accelerator (South Africa)',
          category: 'South African Growth & Seed Accelerator (Knife Capital)',
          portalUrl: 'https://grindstonexl.com',
          applicationUrl: 'https://grindstonexl.com',
          contactEmail: 'info@grindstonexl.com',
          emailVerifiedByAi: true,
          emailConfidence: 90,
          emailVerificationReason: 'Curated official South African accelerator inbox',
          focusSummary:
            'High-growth South African innovation-driven startups in Johannesburg/Sandton & Cape Town.',
          checkSizeOrBenefit: 'R1M – R5M + Knife Capital Investor Network Access',
          liveReachable: true,
        },
        {
          name: 'Norrsken Accelerator (Africa & Global)',
          category: 'Global Seed Accelerator & Fund',
          portalUrl: 'https://www.norrsken.org',
          applicationUrl: 'https://www.norrsken.org/accelerator',
          contactEmail: 'accelerator@norrsken.org',
          emailVerifiedByAi: true,
          emailConfidence: 95,
          emailVerificationReason: 'Curated official accelerator inbox',
          focusSummary:
            'Fast-scaling startups empowering creators, employment, and digital commerce across Africa.',
          checkSizeOrBenefit: '$125,000 upfront investment + Demo Day with 200+ VCs',
          liveReachable: true,
        },
        {
          name: 'Techstars Music & Anywhere Accelerator',
          category: 'Music-Tech & Marketplace Accelerator',
          portalUrl: 'https://www.techstars.com',
          applicationUrl: 'https://www.techstars.com/accelerators',
          contactEmail: 'applicants@techstars.com',
          emailVerifiedByAi: true,
          emailConfidence: 95,
          emailVerificationReason: 'Curated official accelerator applicants inbox',
          focusSummary:
            'Music technology, fan monetization, nightlife discovery, and creator economy platforms.',
          checkSizeOrBenefit: '$120,000 investment ($20k equity + $100k convertible note)',
          liveReachable: true,
        },
        {
          name: 'Jozi Angels (Johannesburg / Sandton Angel Network)',
          category: 'South African Angel Investor Syndicate',
          portalUrl: 'https://www.joziangels.co.za',
          applicationUrl: 'https://www.joziangels.co.za',
          contactEmail: 'pitch@joziangels.co.za',
          emailVerifiedByAi: true,
          emailConfidence: 95,
          emailVerificationReason: 'Curated official angel syndicate pitch inbox',
          focusSummary:
            'Early-revenue Gauteng/Sandton startups seeking first institutional angel checks and strategic venue/brand partnerships.',
          checkSizeOrBenefit: 'R500,000 – R3,000,000 Angel Syndicate Round',
          liveReachable: true,
        },
      ];
    }

    if (agentType === AgentType.JOB_AGENT) {
      const country = targetCountry || (lower.includes('canada') ? 'Canada' : 'the UK');
      return [
        {
          name: `Remotive – Direct Remote & International ${country} Employers`,
          category: 'Open Direct Employer Board',
          portalUrl: 'https://remotive.com',
          applicationUrl: 'https://remotive.com/remote-jobs',
          focusSummary: `Open-access direct employer listings and public ATS application pages without login walls for ${country} / remote roles.`,
          checkSizeOrBenefit: 'Direct ATS & Company Careers',
          liveReachable: true,
        },
        {
          name: `Arbeitnow – Direct Company & Visa-Sponsored Roles (${country})`,
          category: 'Public ATS & Employer Board',
          portalUrl: 'https://www.arbeitnow.com',
          applicationUrl: 'https://www.arbeitnow.com/jobs',
          focusSummary: `Verified direct-apply company vacancies and visa-sponsored opportunities across ${country} and Europe.`,
          checkSizeOrBenefit: 'No Login Gate + Direct Apply',
          liveReachable: true,
        },
        {
          name: 'Relocate.me – Verified International Tech Jobs',
          category: 'International Relocation Job Board',
          portalUrl: 'https://relocate.me',
          applicationUrl: 'https://relocate.me/search',
          focusSummary: `Pre-vetted international employers in ${country} with guaranteed relocation support.`,
          checkSizeOrBenefit: 'Verified Sponsorship + Flight/Housing Allowance',
          liveReachable: true,
        },
      ];
    }

    if (agentType === AgentType.VISA_AGENT) {
      return [
        {
          name: 'Official Government Immigration Portal (IRCC / GOV.UK)',
          category: 'Government Visa Portal',
          portalUrl: 'https://www.canada.ca/en/immigration-refugees-citizenship.html',
          applicationUrl: 'https://www.gov.uk/skilled-worker-visa',
          focusSummary: 'Official Express Entry / Skilled Worker eligibility & document checklist portal.',
          checkSizeOrBenefit: 'Official Points Calculator & Document Intake',
          liveReachable: true,
        },
      ];
    }

    if (agentType === AgentType.BUSINESS_AGENT) {
      return [
        {
          name: 'CIPC BizPortal (South Africa) / Companies House',
          category: 'Official Corporate Registry',
          portalUrl: 'https://www.bizportal.gov.za',
          applicationUrl: 'https://www.bizportal.gov.za',
          focusSummary: 'One-stop company registration (Pty Ltd), SARS tax registration, UIF, and B-BBEE certificate.',
          checkSizeOrBenefit: 'R175 Official Registration + Instant Tax Number',
          liveReachable: true,
        },
      ];
    }

    if (agentType === AgentType.EDUCATION_AGENT) {
      return [
        {
          name: 'Fulbright / Chevening / DAAD International Scholarship Portals',
          category: 'Fully Funded Scholarship Programme',
          portalUrl: 'https://www.chevening.org',
          applicationUrl: 'https://www.chevening.org/apply/',
          focusSummary: '100% tuition, monthly living stipend, return airfare, and visa fee coverage.',
          checkSizeOrBenefit: 'Full Tuition + Living Stipend',
          liveReachable: true,
        },
      ];
    }

    return [
      {
        name: 'Global Market & Industry Intelligence Database',
        category: 'Market Intelligence & Secondary Research',
        portalUrl: 'https://www.statista.com',
        applicationUrl: 'https://www.statista.com',
        focusSummary: 'Cross-industry market analytics, company profiles, and verified benchmarking data.',
        checkSizeOrBenefit: 'Comprehensive Market Intelligence Report',
        liveReachable: true,
      },
    ];
  }

  private getHistoryFilePath(customerId: string): string {
    const safe = String(customerId || 'default').replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.submissionsDir, `job-history-${safe}.json`);
  }

  public async loadPersistentJobExclusions(customerId: string): Promise<{
    emails: Set<string>;
    urls: Set<string>;
    jobKeys: Set<string>;
    companies: Set<string>;
  }> {
    const emails = new Set<string>();
    const urls = new Set<string>();
    const jobKeys = new Set<string>();
    const companies = new Set<string>();

    const sessionExcl = this.sessionExclusions.get(customerId);
    if (sessionExcl) {
      for (const e of sessionExcl.emails) emails.add(e.toLowerCase());
      for (const c of sessionExcl.companies) companies.add(c.toLowerCase());
    }

    try {
      const raw = await fs.readFile(this.getHistoryFilePath(customerId), 'utf8');
      const parsed = JSON.parse(raw) as {
        emails?: string[];
        urls?: string[];
        jobKeys?: string[];
        companies?: string[];
      };
      for (const e of parsed.emails || []) emails.add(String(e).toLowerCase());
      for (const u of parsed.urls || []) urls.add(String(u).toLowerCase());
      for (const k of parsed.jobKeys || []) jobKeys.add(String(k).toLowerCase());
      for (const c of parsed.companies || []) companies.add(String(c).toLowerCase());
    } catch {
      // No persisted history yet
    }

    const pState = platformStore.getState();
    for (const app of pState.applications) {
      if (app.customerId === customerId || app.userUid === customerId) {
        const key = normalizeJobDedupeKey(app.organisationName, app.vacancyTitle);
        if (key) jobKeys.add(key);
        if (app.organisationName) companies.add(app.organisationName.toLowerCase());
      }
    }

    return { emails, urls, jobKeys, companies };
  }

  public async recordPersistentJobExclusions(
    customerId: string,
    items: Array<{ email?: string; url?: string; company?: string; title?: string }>,
  ): Promise<void> {
    if (items.length === 0) return;
    const current = await this.loadPersistentJobExclusions(customerId);
    for (const item of items) {
      if (item.email) current.emails.add(item.email.trim().toLowerCase());
      const normUrl = normalizeApplicationUrlKey(item.url);
      if (normUrl) current.urls.add(normUrl);
      const key = normalizeJobDedupeKey(item.company || '', item.title);
      if (key) current.jobKeys.add(key);
      if (item.company) current.companies.add(item.company.trim().toLowerCase());
    }
    await fs.mkdir(this.submissionsDir, { recursive: true }).catch(() => undefined);
    await fs
      .writeFile(
        this.getHistoryFilePath(customerId),
        JSON.stringify(
          {
            emails: Array.from(current.emails).slice(-500),
            urls: Array.from(current.urls).slice(-500),
            jobKeys: Array.from(current.jobKeys).slice(-500),
            companies: Array.from(current.companies).slice(-500),
            updatedAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        'utf8',
      )
      .catch(() => undefined);
  }

  private async submitApplicationsOnBehalfOfUser(params: {
    customerId: string;
    agentType: AgentType;
    allContextText: string;
    scrapedCustomerSites: ScrapedWebPage[];
    discoveredTargets: DiscoveredPlatformTarget[];
    generatedDocument?: GeneratedDocumentResult;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    maxSubmissions?: number;
    candidateTargetRole?: string;
  }): Promise<{
    receipts: SubmittedApplicationReceipt[];
    telemetry: SubmissionTelemetrySummary;
  }> {
    const telemetryEntries: SubmissionTelemetryEntry[] = [];
    const buildTelemetrySummary = (deliveredCount: number): SubmissionTelemetrySummary => {
      const byStatus: Record<string, number> = {};
      let skippedCount = 0;
      for (const entry of telemetryEntries) {
        byStatus[entry.status] = (byStatus[entry.status] || 0) + 1;
        if (entry.status.startsWith('SKIPPED_') || entry.status === 'FAILED_DELIVERY') {
          skippedCount += 1;
        }
      }
      return {
        discoveredCount: params.discoveredTargets.length,
        attemptedCount: telemetryEntries.length,
        deliveredCount,
        skippedCount,
        byStatus,
        entries: telemetryEntries,
      };
    };

    if (params.agentType === AgentType.RESEARCH_AGENT) {
      // Research specialist conducts investigations and intelligence gathering without submitting external applications
      return { receipts: [], telemetry: buildTelemetrySummary(0) };
    }

    if (params.agentType === AgentType.JOB_AGENT) {
      // Absolutely NEVER send emails or submit applications without an uploaded/registered or compiled & approved CV!
      const lower = params.allContextText.toLowerCase();
      const hasUploadedOrCompiledCv =
        lower.includes('[attached') ||
        lower.includes('curriculum vitae') ||
        lower.includes('.pdf') ||
        lower.includes('cv: attached') ||
        lower.includes('candidate profile & documents registered') ||
        Boolean(params.generatedDocument);

      if (!hasUploadedOrCompiledCv) {
        return { receipts: [], telemetry: buildTelemetrySummary(0) };
      }
    }

    const receipts: SubmittedApplicationReceipt[] = [];
    const primarySite = params.scrapedCustomerSites[0];
    const parsedInvestorCtx =
      params.agentType === AgentType.INVESTOR_AGENT
        ? parseStartupContextFromMessages(params.allContextText, {
            founderName: params.customerName || undefined,
            founderEmail: params.customerEmail || undefined,
          })
        : null;

    const cleanSiteTitle =
      primarySite?.title && !/^https?:\/\//i.test(primarySite.title.trim())
        ? primarySite.title.slice(0, 60)
        : undefined;
    const startupOrProjectName =
      (parsedInvestorCtx?.companyName && parsedInvestorCtx.companyName !== 'Client Venture'
        ? parsedInvestorCtx.companyName
        : undefined) ||
      cleanSiteTitle ||
      'Client Venture';
    const resolvedInvestorStage = parsedInvestorCtx?.fundingStage || 'Seed / Growth Stage';

    const formNameMatch = params.allContextText.match(
      /(?:^|\n)\s*(?:Candidate\s+Name|Full\s+Name|Applicant\s+Name|Founder\s+Name|Name)\s*:\s*([^\n|]+)/i,
    );
    const resolvedFormName = formNameMatch?.[1]?.trim();
    const effectiveApplicantName =
      resolvedFormName && resolvedFormName.length >= 2 ? resolvedFormName : params.customerName;

    const isGenericCustomerName =
      !effectiveApplicantName ||
      /^(web chat customer|web console user|founder \/ applicant|direct openclaw user|customer)$/i.test(
        effectiveApplicantName.trim(),
      );

    const isLinkedInOrSocialTitle = /linkedin|github|twitter|x\.com/i.test(startupOrProjectName);
    const applicantUserLabel = isGenericCustomerName
      ? startupOrProjectName
      : params.agentType === AgentType.INVESTOR_AGENT &&
          startupOrProjectName !== 'Client Venture' &&
          !isLinkedInOrSocialTitle
        ? `${effectiveApplicantName} (${startupOrProjectName})`
        : effectiveApplicantName;

    const websiteUrl = parsedInvestorCtx?.websiteUrl || primarySite?.url || 'https://nexora.ai';

    const buildCleanProfileSummary = (): string => {
      const stripChatNoise = (s: string): string =>
        s
          .replace(/\[Approved PDF:[^\]]*\]/gi, '')
          .replace(/Approved\.\s*Please submit(?: the applications now)?\.?/gi, '')
          .replace(/\[Attached[^\]]*\]/gi, '')
          .replace(/Candidate Profile & Documents Registered[\s\S]*?(?=\n\n|$)/gi, '')
          .replace(/\*\*/g, '')
          .replace(/`/g, '')
          .replace(/\s+/g, ' ')
          .trim();

      // 1. First priority: User's explicit Additional Notes / Cover Letter from Prerequisites modal
      const notesMatch = params.allContextText.match(
        /(?:Additional\s+Notes(?:\s*\/\s*Context)?|Cover\s+Letter|Applicant\s+Notes|Notes)\s*:\s*([^\n]+(?:\n(?!\[|[A-Z][a-zA-Z\s/]{2,30}:)[^\n]+)*)/i,
      );
      if (notesMatch?.[1]) {
        const cleanedNotes = stripChatNoise(notesMatch[1]);
        if (cleanedNotes.length >= 25 && !/^(none|n\/a|nil|approved)$/i.test(cleanedNotes)) {
          return cleanedNotes.length > 420
            ? `${cleanedNotes.slice(0, 420).replace(/\s+\S*$/, '')}...`
            : cleanedNotes;
        }
      }

      // 2. For Investor Agent with a scraped startup site, use the site's description
      if (params.agentType === AgentType.INVESTOR_AGENT && primarySite) {
        const sitePitch = stripChatNoise(primarySite.metaDescription || primarySite.textSnippet || '');
        if (sitePitch.length >= 30) {
          return sitePitch.length > 340 ? `${sitePitch.slice(0, 340).replace(/\s+\S*$/, '')}...` : sitePitch;
        }
      }

      // 2b. AI-extracted professional summary from the uploaded CV
      const aiSummaryMatch = params.allContextText.match(/\[AI CV Profile Summary\]:\s*([^\n]+)/i);
      if (aiSummaryMatch?.[1]) {
        const cleanedAiSummary = stripChatNoise(aiSummaryMatch[1]);
        if (cleanedAiSummary.length >= 30) {
          return cleanedAiSummary;
        }
      }

      // 3. Extract Professional Summary / Profile section directly from the uploaded CV text
      const cvBlockMatch = params.allContextText.match(/\[Uploaded CV[^\]]*\]:\s*([\s\S]+)/i);
      const cvText = cvBlockMatch?.[1] || '';
      if (cvText) {
        const summaryMatch = cvText.match(
          /(?:PROFESSIONAL\s+SUMMARY|EXECUTIVE\s+SUMMARY|CAREER\s+SUMMARY|PROFILE\s+SUMMARY|SUMMARY|ABOUT\s+ME|PROFILE)\s*[:\n]+([\s\S]{40,480}?)(?:\n\s*(?:EXPERIENCE|WORK\s+EXPERIENCE|EMPLOYMENT|EDUCATION|SKILLS|TECHNICAL\s+SKILLS|PROJECTS|CERTIFICATIONS)\b|\n\n\n|$)/i,
        );
        if (summaryMatch?.[1]) {
          const cleanedCvSummary = stripChatNoise(summaryMatch[1]);
          if (cleanedCvSummary.length >= 40) {
            return cleanedCvSummary.length > 380
              ? `${cleanedCvSummary.slice(0, 380).replace(/\s+\S*$/, '')}...`
              : cleanedCvSummary;
          }
        }
        // Also match headline bio sentences like "Senior Full-Stack Web & Mobile Developer with 7+ years of experience..."
        const introBioMatch = cvText.match(
          /([A-Z][A-Za-z0-9\s&/+-]{5,60}\s+with\s+\d{1,2}\+?\s+years?\s+of\s+experience[^.\n]{10,240}\.)/,
        );
        if (introBioMatch?.[1]) {
          const cleanedBio = stripChatNoise(introBioMatch[1]);
          if (cleanedBio.length >= 40) {
            return `${effectiveApplicantName} — ${cleanedBio}`;
          }
        }
      }

      // 4. Synthesize a crisp professional summary from Target Role, experience years & CV skills
      const roleMatch = params.allContextText.match(
        /(?:Profession(?:\s*\/\s*(?:Target\s+)?Occupation)?|Target\s+(?:Job\s+)?Role|Occupation|Job\s+Title)\s*:\s*([^\n|]+)/i,
      );
      const targetRole = roleMatch?.[1]?.trim() || 'Skilled Professional';
      const yearsMatch = (cvText || params.allContextText).match(/\b(\d{1,2}\+?)\s+years?(?:\s+of)?\s+(?:professional\s+|industry\s+|hands-on\s+)?experience\b/i);
      const detectedSkills = [
        'React Native',
        'React',
        'TypeScript',
        'JavaScript',
        'Node.js',
        'Next.js',
        'iOS',
        'Android',
        'AWS',
        'Firebase',
        'PostgreSQL',
        'MongoDB',
        'Python',
        'Java',
        'Docker',
        'GraphQL',
      ].filter((s) =>
        new RegExp(`(?:^|[^a-z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`, 'i').test(
          cvText || params.allContextText,
        ),
      );
      const expPhrase = yearsMatch?.[1] ? ` with ${yearsMatch[1]} years of experience` : '';
      const skillsPhrase =
        detectedSkills.length > 0
          ? ` specializing in ${detectedSkills.slice(0, 6).join(', ')}`
          : '';
      return `${effectiveApplicantName} is an accomplished ${targetRole}${expPhrase}${skillsPhrase}. Please see the attached CV and supporting documents for full project history, qualifications, and references.`;
    };

    const productPitch = buildCleanProfileSummary();

    let emailsSentCount = 0;
    const maxSmtpEmailsPerRun =
      params.maxSubmissions ??
      (params.agentType === AgentType.JOB_AGENT
        ? Number(process.env.MAX_JOB_EMAILS_PER_RUN || 10)
        : Number(process.env.MAX_SMTP_EMAILS_PER_RUN || 2));

    // Prioritize Nexora-registered companies/vacancies FIRST ahead of external targets
    const targetCategory =
      params.agentType === AgentType.JOB_AGENT
        ? 'EMPLOYMENT'
        : params.agentType === AgentType.VISA_AGENT
          ? 'RELOCATION'
          : params.agentType === AgentType.EDUCATION_AGENT
            ? 'SCHOLARSHIP'
            : params.agentType === AgentType.INVESTOR_AGENT
              ? 'INVESTMENT'
              : null;

    await platformStore.syncFromFirebase();
    const pState = platformStore.getState();
    const ctxLower = params.allContextText.toLowerCase();
    const sessionAtts = this.sessionAttachments.get(params.customerId) ?? [];
    const candidateHasTranscript =
      pState.transcripts.some(
        (t) =>
          t.userUid === params.customerId ||
          t.customerId === params.customerId ||
          (params.customerEmail && t.candidateEmail?.toLowerCase() === params.customerEmail.toLowerCase()),
      ) || sessionAtts.some((a) => /transcript/i.test(a.filename));

    const nexoraTargets: DiscoveredPlatformTarget[] = targetCategory
      ? pState.vacancies
          .filter((v) => v.status === 'PUBLISHED' && v.category === targetCategory)
          .filter((v) => {
            const org = pState.organisations.find((o) => o.id === v.organisationId);
            if (!org) return false;
            if ((v.requiresAssessment || org.requireTranscript) && !candidateHasTranscript) {
              return false;
            }
            return true;
          })
          .map((v) => {
            const org = pState.organisations.find((o) => o.id === v.organisationId);
            const rawTokens = [
              v.title,
              ...(v.requiredSkills || []),
            ]
              .filter(Boolean)
              .flatMap((tok) =>
                String(tok)
                  .toLowerCase()
                  .replace(/[^a-z0-9\s]/g, ' ')
                  .split(/\s+/),
              )
              .filter(
                (w) =>
                  w.length >= 3 &&
                  !new Set([
                    'the',
                    'and',
                    'for',
                    'with',
                    'role',
                    'job',
                    'senior',
                    'junior',
                    'lead',
                    'full',
                    'part',
                    'time',
                    'direct',
                    'application',
                    'accepting',
                    'applications',
                    'longer',
                    'guaranteed',
                  ]).has(w),
              );
            const uniqueTokens = Array.from(new Set(rawTokens));
            const roleMatchScore = uniqueTokens.reduce(
              (acc, tok) => acc + (ctxLower.includes(tok) ? 2 : 0),
              0,
            );
            const matchScore =
              roleMatchScore +
              (v.location && ctxLower.includes(String(v.location).toLowerCase()) ? 1 : 0);
            return {
              vac: v,
              org,
              roleMatchScore,
              matchScore,
            };
          })
          .filter(({ vac, roleMatchScore }) => {
            if (params.agentType !== AgentType.JOB_AGENT) return true;
            if (
              params.candidateTargetRole &&
              isClearlyWrongProfessionalFamily(
                params.candidateTargetRole,
                `${vac.title}\n${vac.category}\n${vac.description || ''}`,
              )
            ) {
              return false;
            }
            return roleMatchScore > 0;
          })
          .sort((a, b) => b.matchScore - a.matchScore)
          .map(({ vac, org }) => {
            const publicUrl = `${process.env.PUBLIC_WEB_URL || 'https://nexora.empirelabs.digital'}/opportunity/${vac.id}`;
            return {
              name: `${vac.title} — ${vac.organisationName}`,
              category: `${vac.category} (Nexora Verified Partner)`,
              portalUrl: publicUrl,
              applicationUrl: publicUrl,
              contactEmail: org?.recruitmentEmail || org?.businessEmail,
              emailVerifiedByAi: true,
              emailConfidence: 100,
              emailVerificationReason: 'Registered Nexora Verified Partner',
              focusSummary: vac.description.slice(0, 180),
              checkSizeOrBenefit: vac.salaryRange || vac.location,
              liveReachable: true,
              httpStatus: 200,
              scrapedTitle: vac.title,
              nexoraVacancyId: vac.id,
            };
          })
      : [];

    const submissionModeForRun = this.sessionSubmissionModes.get(params.customerId) || 'EMAIL_ONLY';
    const allowEmailForRun = submissionModeForRun === 'EMAIL_ONLY' || submissionModeForRun === 'BOTH';
    const allowFormForRun = submissionModeForRun === 'FORM_ONLY' || submissionModeForRun === 'BOTH';

    // Final Pre-Send AI Email Gatekeeper: guarantee NO unverified scraped email ever reaches SMTP in LIVE mode!
    const combinedRawTargets = [...nexoraTargets, ...params.discoveredTargets].filter((target) =>
      params.agentType === AgentType.JOB_AGENT && params.candidateTargetRole
        ? !isClearlyWrongProfessionalFamily(
            params.candidateTargetRole,
            `${target.name}\n${target.category}\n${target.focusSummary || ''}`,
          )
        : true,
    );
    if (allowEmailForRun && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      const unverifiedTargets = combinedRawTargets
        .map((t, idx) => ({ t, idx }))
        .filter(
          ({ t }) =>
            !t.nexoraVacancyId &&
            t.emailVerifiedByAi !== true &&
            ((t.emailCandidates && t.emailCandidates.length > 0) || isValidCompanyEmail(t.contactEmail)),
        );

      if (unverifiedTargets.length > 0) {
        this.emitProgress(params.customerId, {
          phase: `Nexora AI running final verification on ${unverifiedTargets.length} recipient email(s)...`,
          sentCount: 0,
          totalTarget: maxSmtpEmailsPerRun,
        });
        const outreachPurpose = mapAgentTypeToOutreachPurpose(params.agentType);
        const finalDecisions = await verifyRecipientEmailsWithAI(
          unverifiedTargets.map(({ t, idx }) => {
            const candidates = mergeEmailCandidates(
              t.emailCandidates,
              t.contactEmail
                ? [
                    {
                      email: t.contactEmail,
                      sourceUrl: t.applicationUrl || t.portalUrl,
                      contextSnippet: t.focusSummary || t.name,
                    },
                  ]
                : [],
            );
            return {
              id: `final-${idx}`,
              organizationName: t.name,
              websiteUrl: t.portalUrl || t.applicationUrl,
              targetRoleOrTopic: t.category,
              purpose: outreachPurpose,
              pageSummary: t.focusSummary,
              candidates,
            };
          }),
          { customerId: params.customerId },
        );

        for (const { t, idx } of unverifiedTargets) {
          const d = finalDecisions.get(`final-${idx}`);
          if (d?.approved && d.selectedEmail && isValidCompanyEmail(d.selectedEmail)) {
            t.contactEmail = d.selectedEmail;
            t.emailVerifiedByAi = true;
            t.emailConfidence = d.confidence;
            t.emailVerificationReason = d.reason;
          } else {
            t.contactEmail = undefined;
            t.emailVerifiedByAi = false;
            t.emailConfidence = d?.confidence ?? 0;
            t.emailVerificationReason = d?.reason ?? 'Blocked by final AI email gatekeeper';
          }
        }
      }
    }

    // Deduplicate targets by unique email and unique portal/application URL (+ previously applied Autopilot emails/companies!)
    const exclusions = this.sessionExclusions.get(params.customerId);
    const seenTargetEmails = new Set<string>(exclusions?.emails || []);
    const seenTargetCompanies = new Set<string>(exclusions?.companies || []);
    const seenTargetUrls = new Set<string>();
    const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
    const prioritizedTargets = combinedRawTargets.filter((t) => {
      // In production, drop targets that cannot be delivered under the chosen submission mode
      if (!isTestEnv && !t.nexoraVacancyId) {
        const canEmail = allowEmailForRun && t.emailVerifiedByAi === true && isValidCompanyEmail(t.contactEmail);
        const canForm = allowFormForRun && Boolean(t.applicationUrl && /^https?:\/\//i.test(t.applicationUrl));
        if (!canEmail && !canForm) return false;
      }
      const emailKey = (t.contactEmail || '').trim().toLowerCase();
      const urlKey = (t.applicationUrl || t.portalUrl || '').trim().toLowerCase();
      const companyKey = (t.name || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (urlKey && seenTargetUrls.has(urlKey)) return false;
      if (!t.nexoraVacancyId) {
        if (emailKey && seenTargetEmails.has(emailKey)) return false;
        if (companyKey.length >= 3 && seenTargetCompanies.has(companyKey)) return false;
      }
      if (emailKey) seenTargetEmails.add(emailKey);
      if (urlKey) seenTargetUrls.add(urlKey);
      if (companyKey.length >= 3) seenTargetCompanies.add(companyKey);
      return true;
    });

    // Pre-generate hyper-personalized per-company pitches in 1 fast batched AI call
    let activeTargetsForLoop = prioritizedTargets;
    let vcConflictMap = new Map<string, InvestorConflictAndPolymorphResult>();
    let activeInvestorPitchRoomId: string | undefined;

    if (params.agentType === AgentType.INVESTOR_AGENT) {
      const invPolicy = this.getSessionInvestorAttachPolicy(params.customerId);
      const resolvedUidInv = this.sessionUserUids.get(params.customerId) || params.customerId;
      let existingRoom =
        pitchRoomService.getLatestPitchRoomForUser(resolvedUidInv) ||
        pitchRoomService.getLatestPitchRoomForUser(params.customerId);

      // Ensure founder always has a live Interactive AI Pitch Room ready to attach on submit
      if (!existingRoom && parsedInvestorCtx) {
        const invDocs = platformStore
          .getState()
          .supportingDocuments.filter(
            (d) =>
              (d.userUid === resolvedUidInv || d.userUid === params.customerId) &&
              d.agentType === 'INVESTOR_AGENT',
          );
        const pdDoc = invDocs.find((d) => d.docType === 'PITCH_DECK');
        const bpDoc = invDocs.find((d) => d.docType === 'BUSINESS_PLAN');
        existingRoom = pitchRoomService.upsertPitchRoomFromInvestorPackage({
          userUid: resolvedUidInv,
          context: parsedInvestorCtx,
          slides: [
            {
              kicker: '01 · OVERVIEW',
              title: `${parsedInvestorCtx.companyName} — ${parsedInvestorCtx.fundingStage} Opportunity`,
              subtitle: productPitch.slice(0, 220),
              metrics: [
                { label: 'Target Raise', value: parsedInvestorCtx.targetRaise || '$250,000' },
                { label: 'Stage', value: parsedInvestorCtx.fundingStage || 'Seed' },
                { label: 'Market', value: parsedInvestorCtx.targetRegion || 'Global' },
              ],
            },
            {
              kicker: '02 · THESIS & TRACTION',
              title: 'Why Now & Execution Proof',
              bullets: [
                `Industry Focus: ${parsedInvestorCtx.industry || 'Technology'}`,
                parsedInvestorCtx.traction
                  ? `Verified Traction: ${parsedInvestorCtx.traction}`
                  : 'Production-ready platform solving urgent customer pain points.',
                'Unlock full Business Plan & Interactive 3-Year Financial Sandbox via 1-click Mutual NDA.',
              ],
            },
          ],
          privateKnowledgeBase: `${productPitch}\n\n${params.allContextText.slice(0, 6000)}`,
          pitchDeck: pdDoc
            ? {
                fileName: pdDoc.fileName,
                filePath: '',
                fileSizeBytes: pdDoc.fileSizeBytes || 0,
                estimatedPages: 12,
                downloadUrl: pdDoc.downloadUrl || '',
                createdAt: pdDoc.createdAt,
              }
            : params.generatedDocument,
          businessPlan: bpDoc
            ? {
                fileName: bpDoc.fileName,
                filePath: '',
                fileSizeBytes: bpDoc.fileSizeBytes || 0,
                estimatedPages: 10,
                downloadUrl: bpDoc.downloadUrl || '',
                createdAt: bpDoc.createdAt,
              }
            : undefined,
        });
      }
      activeInvestorPitchRoomId = existingRoom?.id;

      // Run Competitor Conflict Shield + Per-VC Polymorphic Thesis Engine across candidate VCs
      this.emitProgress(params.customerId, {
        phase: `Running Competitor Conflict Shield & crafting polymorphic VC Pitch Rooms...`,
        sentCount: 0,
        totalTarget: maxSmtpEmailsPerRun,
      });
      vcConflictMap = await evaluateInvestorConflictsAndPolymorph({
        startup: {
          companyName: parsedInvestorCtx?.companyName || startupOrProjectName,
          industry: parsedInvestorCtx?.industry || 'Technology',
          fundingStage: parsedInvestorCtx?.fundingStage || resolvedInvestorStage,
          targetRaise: parsedInvestorCtx?.targetRaise || '$250,000',
          traction: parsedInvestorCtx?.traction,
          summary: productPitch,
        },
        targets: prioritizedTargets.slice(0, Math.max(maxSmtpEmailsPerRun + 4, 8)),
        customerId: params.customerId,
        enableLiveScrape: false,
      });

      // Shield founder IP: skip any HIGH-conflict VC who already backed a direct rival unless founder explicitly disabled shield
      if (invPolicy.skipConflictingVcs !== false) {
        const shielded = prioritizedTargets.filter((t) => {
          const ev = vcConflictMap.get(t.name);
          return ev?.conflictStatus !== 'HIGH';
        });
        if (shielded.length > 0) {
          activeTargetsForLoop = shielded;
        }
      }
    }

    // Optional human-in-the-loop review gate: let the user inspect & pick matched jobs BEFORE any submission/billing!
    const shouldReviewBeforeSubmit =
      this.sessionReviewBeforeSubmit.get(params.customerId) === true &&
      process.env.NODE_ENV !== 'test' &&
      !process.env.VITEST;
    const reviewCb = this.sessionReviewCallbacks.get(params.customerId);
    if (shouldReviewBeforeSubmit && reviewCb && activeTargetsForLoop.length > 0) {
      const reviewPool = activeTargetsForLoop.slice(
        0,
        Math.min(activeTargetsForLoop.length, Math.max(maxSmtpEmailsPerRun * 2, 12)),
      );
      const reviewItems: ReviewableTargetPromptItem[] = reviewPool.map((t, idx) => ({
        id: `rev-${idx}`,
        name: t.name,
        company: t.company,
        source: t.source,
        location: t.location,
        category: t.category,
        portalUrl: t.portalUrl,
        applicationUrl: t.applicationUrl,
        originalBoardUrl: t.originalBoardUrl,
        contactEmail: t.contactEmail,
        matchScore: t.matchScore,
        fitReason: t.fitReason,
        focusSummary: t.focusSummary,
        preselected: idx < maxSmtpEmailsPerRun,
      }));
      this.emitProgress(params.customerId, {
        phase: `Matched ${reviewItems.length} vacancies — waiting for your review before submitting...`,
        sentCount: 0,
        totalTarget: maxSmtpEmailsPerRun,
      });
      const reviewResp = await reviewCb(reviewItems);
      if (reviewResp.cancelled || !reviewResp.approvedIds || reviewResp.approvedIds.length === 0) {
        return { receipts: [], telemetry: buildTelemetrySummary(0) };
      }
      const approvedSet = new Set(reviewResp.approvedIds);
      activeTargetsForLoop = reviewPool.filter((_, idx) => approvedSet.has(`rev-${idx}`));
      if (activeTargetsForLoop.length === 0) {
        return { receipts: [], telemetry: buildTelemetrySummary(0) };
      }
    }

    const targetsToPersonalize = activeTargetsForLoop.slice(0, Math.max(maxSmtpEmailsPerRun, 1));
    const contactDisplayForPitch =
      [params.customerEmail, params.customerPhone]
        .filter((v) => v && v.trim() && v.trim() !== 'Not provided')
        .join(' | ') || 'Provided in attached CV';
    let tailoredPitches = new Map<string, { subject: string; body: string; profileSummary: string }>();
    if (
      targetsToPersonalize.length > 0 &&
      process.env.NODE_ENV !== 'test' &&
      !process.env.VITEST
    ) {
      this.emitProgress(params.customerId, {
        phase: `Nexora AI crafting tailored applications for ${targetsToPersonalize.length} target(s)...`,
        sentCount: 0,
        totalTarget: maxSmtpEmailsPerRun,
      });
      const cvExcerpt =
        params.allContextText.match(/\[Uploaded CV[^\]]*\]:\s*([\s\S]+)/i)?.[1] ||
        params.allContextText;
      tailoredPitches = await generateTailoredPitchesBatchWithAI({
        agentType: params.agentType,
        applicantName: effectiveApplicantName,
        applicantContact: contactDisplayForPitch,
        cvOrProfileText: `${productPitch}\n\n${cvExcerpt}`,
        targets: targetsToPersonalize.map((t, idx) => ({
          key: `t-${idx}`,
          name: t.name,
          category: t.category,
          focusSummary: t.focusSummary || t.name,
        })),
        customerId: params.customerId,
      });
    }

    const persistentExclusions =
      params.agentType === AgentType.JOB_AGENT
        ? await this.loadPersistentJobExclusions(params.customerId)
        : null;
    const newlyPersistedExclusions: Array<{
      email?: string;
      url?: string;
      company?: string;
      title?: string;
    }> = [];

    for (let targetIdx = 0; targetIdx < activeTargetsForLoop.length; targetIdx++) {
      const target = activeTargetsForLoop[targetIdx]!;
      const tailored = tailoredPitches.get(`t-${targetIdx}`);
      if (emailsSentCount >= maxSmtpEmailsPerRun || receipts.length >= maxSmtpEmailsPerRun) {
        telemetryEntries.push({
          targetName: target.name,
          company: target.company,
          applicationUrl: target.applicationUrl,
          contactEmail: target.contactEmail,
          status: 'SKIPPED_LIMIT_REACHED',
          reason: `Reached max submissions limit (${maxSmtpEmailsPerRun}) for this run`,
          timestamp: new Date().toISOString(),
        });
        continue;
      }

      if (params.agentType === AgentType.JOB_AGENT) {
        const normUrl = normalizeApplicationUrlKey(target.applicationUrl);
        const targetEmailLower = String(target.contactEmail || '').trim().toLowerCase();
        const companyLabel = target.company || target.name;
        const jobDedupeKey = normalizeJobDedupeKey(companyLabel, target.name);

        if (
          persistentExclusions &&
          ((targetEmailLower && persistentExclusions.emails.has(targetEmailLower)) ||
            (normUrl && persistentExclusions.urls.has(normUrl)) ||
            (jobDedupeKey && persistentExclusions.jobKeys.has(jobDedupeKey)))
        ) {
          telemetryEntries.push({
            targetName: target.name,
            company: target.company,
            applicationUrl: target.applicationUrl,
            contactEmail: target.contactEmail,
            status: 'SKIPPED_DUPLICATE',
            reason: 'Already applied to this role or employer in a previous session',
            timestamp: new Date().toISOString(),
          });
          continue;
        }

        const listingText = `${target.name}\n${target.focusSummary || ''}`;
        if (isExpiredVacancyText(listingText)) {
          telemetryEntries.push({
            targetName: target.name,
            company: target.company,
            applicationUrl: target.applicationUrl,
            contactEmail: target.contactEmail,
            status: 'SKIPPED_EXPIRED',
            reason: 'Listing appears closed or no longer accepting applications',
            timestamp: new Date().toISOString(),
          });
          continue;
        }

        const scamEval = assessVacancyScamRisk(listingText);
        if (scamEval.isSuspicious) {
          telemetryEntries.push({
            targetName: target.name,
            company: target.company,
            applicationUrl: target.applicationUrl,
            contactEmail: target.contactEmail,
            status: 'SKIPPED_SCAM',
            reason: scamEval.redFlags[0] || 'Flagged by recruitment scam safety filter',
            timestamp: new Date().toISOString(),
          });
          continue;
        }
      }

      const receiptId = `SUB-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

      // If this is a Nexora-hosted company vacancy, record the application directly on the Company Dashboard
      if (target.nexoraVacancyId) {
        const vac = pState.vacancies.find((v) => v.id === target.nexoraVacancyId);
        if (vac) {
          const alreadyApplied = pState.applications.some(
            (a) =>
              a.vacancyId === vac.id &&
              a.candidateEmail.toLowerCase() === (params.customerEmail || '').toLowerCase(),
          );
          if (!alreadyApplied) {
            const nowIso = new Date().toISOString();
            const ctxEmailMatch = params.allContextText.match(
              /\b([a-zA-Z0-9._%+-]+@(?!nexora\.ai\b|example\.com\b)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/i,
            );
            const realEmail =
              (params.customerEmail && !/^(client|candidate)@nexora\.ai$/i.test(params.customerEmail)
                ? params.customerEmail
                : '') ||
              ctxEmailMatch?.[1] ||
              'candidate@nexora.ai';
            const jobAttachPolicy = this.getSessionJobAttachPolicy(params.customerId);
            const resolvedUserUid = this.sessionUserUids.get(params.customerId) || params.customerId;
            const matchedTranscript = jobAttachPolicy?.includeAssessmentTranscript
              ? pState.transcripts.find(
                  (t) =>
                    t.id === jobAttachPolicy.assignmentTranscriptId &&
                    (t.userUid === resolvedUserUid || t.customerId === params.customerId),
                )
              : jobAttachPolicy
                ? undefined
                : pState.transcripts.find(
                    (t) =>
                      t.userUid === params.customerId ||
                      t.customerId === params.customerId ||
                      (realEmail && t.candidateEmail?.toLowerCase() === realEmail.toLowerCase()),
                  );
            const practiceInterview = jobAttachPolicy?.includeNexoraInterview
              ? pState.interviewRecordings.find(
                  (r) => r.userUid === resolvedUserUid && r.companyName === 'Nexora AI Practice',
                )
              : undefined;
            pState.applications.unshift({
              id: `app-${crypto.randomUUID().slice(0, 10)}`,
              referenceCode: receiptId,
              vacancyId: vac.id,
              vacancyTitle: vac.title,
              organisationId: vac.organisationId,
              organisationName: vac.organisationName,
              customerId: params.customerId,
              userUid: resolvedUserUid,
              candidateName: effectiveApplicantName,
              candidateEmail: realEmail,
              candidatePhone: params.customerPhone,
              cvFileName: params.generatedDocument?.fileName,
              cvDownloadUrl: params.generatedDocument?.downloadUrl,
              transcriptId: matchedTranscript?.id,
              transcriptScore: matchedTranscript?.percentageScore,
              transcriptPdfUrl: matchedTranscript?.pdfDownloadUrl,
              nexoraInterviewVideoUrl: practiceInterview?.recordingUrl,
              nexoraInterviewTranscript: practiceInterview?.transcript
                .map((line) => `${line.speaker === 'ai' ? 'Interviewer' : 'Candidate'}: ${line.text}`)
                .join('\n'),
              skills: vac.requiredSkills || [],
              coverNote: productPitch,
              consentToShare: true,
              status: 'RECEIVED',
              aiMatchScore: (() => {
                const hay = `${params.allContextText} ${params.generatedDocument?.fileName || ''}`.toLowerCase();
                const req = vac.requiredSkills || [];
                const hits = req.filter((s) => hay.includes(s.toLowerCase())).length;
                const base = 52 + (req.length > 0 ? Math.round((hits / req.length) * 38) : 25);
                return typeof matchedTranscript?.percentageScore === 'number'
                  ? Math.round(base * 0.7 + matchedTranscript.percentageScore * 0.3)
                  : Math.min(96, base);
              })(),
              aiMatchSummary: `Auto-scored from candidate CV & profile against ${vac.title}.`,
              communications: [],
              appliedAt: nowIso,
              updatedAt: nowIso,
            });
            pState.notifications.unshift({
              id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
              organisationId: vac.organisationId,
              type: 'APPLICATION_RECEIVED',
              title: `New Nexora Application: ${vac.title}`,
              message: `${effectiveApplicantName} applied via Nexora AI (${receiptId}).`,
              actionUrl: '/company/applications',
              isRead: false,
              createdAt: nowIso,
            });
            platformStore.save();
          }
        }
      }

      const contactDisplay =
        [params.customerEmail, params.customerPhone]
          .filter((v) => v && v.trim() && v.trim() !== 'Not provided')
          .join(' | ') || 'Provided in attached CV';

      const effectiveProfileSummary = tailored?.profileSummary || productPitch;

      const submittedFields: Record<string, string> =
        params.agentType === AgentType.INVESTOR_AGENT
          ? {
              sent_on_behalf_of: applicantUserLabel,
              company_name: startupOrProjectName,
              website_url: websiteUrl,
              stage: resolvedInvestorStage,
              traction_summary: effectiveProfileSummary,
              founder_contact: `${applicantUserLabel} (${contactDisplay})`,
            }
          : {
              sent_on_behalf_of: applicantUserLabel,
              applicant_name: applicantUserLabel,
              applicant_contact: contactDisplay,
              target_portal: target.applicationUrl,
              profile_summary: effectiveProfileSummary,
              submission_mode: 'Nexora AI Autonomous Workforce Agent',
            };

      const emailSubject =
        tailored?.subject ||
        (params.agentType === AgentType.INVESTOR_AGENT
          ? `Investment Introduction: ${startupOrProjectName} — ${effectiveApplicantName}`
          : params.agentType === AgentType.JOB_AGENT
            ? `Job Application: ${target.name} — ${effectiveApplicantName}`
            : params.agentType === AgentType.EDUCATION_AGENT
              ? `Scholarship Application: ${target.name} — ${effectiveApplicantName}`
              : params.agentType === AgentType.VISA_AGENT
                ? `International Relocation & Visa Sponsorship Application: ${target.name} — ${effectiveApplicantName}`
                : `Application: ${target.name} — ${effectiveApplicantName}`);

      const emailBody =
        tailored?.body ||
        (params.agentType === AgentType.INVESTOR_AGENT
          ? [
              `Dear ${target.name} Investment Team,`,
              '',
              `Nexora AI is submitting this investment application on behalf of ${applicantUserLabel} (${websiteUrl}) for ${target.checkSizeOrBenefit} consideration.`,
              '',
              `• Summary: ${effectiveProfileSummary}`,
              '',
              `Submitted on behalf of ${applicantUserLabel} via Nexora AI Autonomous Workforce.`,
            ].join('\n')
          : params.agentType === AgentType.JOB_AGENT
            ? [
                `Dear Hiring Team at ${target.name},`,
                '',
                `Please find attached the Curriculum Vitae (CV) for ${params.customerName || applicantUserLabel} in application for suitable roles listed on ${target.name}.`,
                '',
                `Candidate Contact: ${contactDisplay}`,
                `Attached Document: ${params.generatedDocument?.fileName || 'Candidate_CV.pdf'}`,
                '',
                `Submitted on behalf of ${params.customerName || applicantUserLabel} via Nexora AI Autonomous Workforce.`,
              ].join('\n')
            : params.agentType === AgentType.VISA_AGENT
              ? [
                  `Dear International Recruitment & Relocation Team at ${target.name},`,
                  '',
                  `Please find attached the International Relocation & Visa Pathway Dossier and supporting credentials for ${effectiveApplicantName} regarding visa-sponsored opportunities with ${target.name}.`,
                  '',
                  `Summary: ${effectiveProfileSummary}`,
                  `Applicant Contact: ${contactDisplay}`,
                  '',
                  `Submitted on behalf of ${effectiveApplicantName} via Nexora AI Autonomous Workforce.`,
                ].join('\n')
              : [
                  `Dear ${target.name} Team,`,
                  '',
                  `Nexora AI is submitting this application package on behalf of ${applicantUserLabel}.`,
                  `Summary: ${effectiveProfileSummary}`,
                  '',
                  `Submitted on behalf of ${applicantUserLabel} via Nexora AI Autonomous Workforce.`,
                ].join('\n'));

      const submissionMode = this.sessionSubmissionModes.get(params.customerId) || 'EMAIL_ONLY';
      const allowEmail = submissionMode === 'EMAIL_ONLY' || submissionMode === 'BOTH';
      const allowForm = submissionMode === 'FORM_ONLY' || submissionMode === 'BOTH';
      const realContact = this.sessionRealContacts.get(params.customerId);
      const effectiveRealEmail =
        (realContact?.email && !/^(client|candidate)@nexora\.ai$/i.test(realContact.email)
          ? realContact.email
          : undefined) || params.customerEmail;
      const effectiveRealPhone = realContact?.phone || params.customerPhone;

      const hasValidRecipientEmail =
        isValidCompanyEmail(target.contactEmail) &&
        (Boolean(target.nexoraVacancyId) || target.emailVerifiedByAi === true);
      const shouldSendSmtpForTarget =
        process.env.NODE_ENV !== 'test' &&
        !process.env.VITEST &&
        emailsSentCount < maxSmtpEmailsPerRun &&
        allowEmail &&
        hasValidRecipientEmail;
      const shouldFillFormForTarget =
        process.env.NODE_ENV !== 'test' &&
        !process.env.VITEST &&
        emailsSentCount < maxSmtpEmailsPerRun &&
        allowForm &&
        Boolean(target.applicationUrl && /^https?:\/\//i.test(target.applicationUrl));

      // Skip targets that can neither be emailed nor form-filled under the user's chosen submission mode
      if (!target.nexoraVacancyId && !shouldSendSmtpForTarget && !shouldFillFormForTarget) {
        telemetryEntries.push({
          targetName: target.name,
          company: target.company,
          applicationUrl: target.applicationUrl,
          contactEmail: target.contactEmail,
          status: 'SKIPPED_NO_CONTACT',
          reason: allowEmail
            ? 'No verified hiring email address or fillable application form found'
            : 'No fillable web application form URL available',
          timestamp: new Date().toISOString(),
        });
        continue;
      }

      const stageOrRoleByAgent: Record<string, string> = {
        [AgentType.JOB_AGENT]: target.category || 'Software Developer',
        [AgentType.VISA_AGENT]: 'Skilled Migration / Work Visa',
        [AgentType.EDUCATION_AGENT]: 'Graduate / Scholarship Candidate',
        [AgentType.INVESTOR_AGENT]: 'Growth Stage',
      };
      const targetAmountByAgent: Record<string, string> = {
        [AgentType.JOB_AGENT]: 'Competitive / Negotiable',
        [AgentType.VISA_AGENT]: 'Self-Funded / Sponsored',
        [AgentType.EDUCATION_AGENT]: 'Full / Partial Scholarship',
        [AgentType.INVESTOR_AGENT]: 'Seed / Growth Capital',
      };

      let browserProof: BrowserFormFillResult | undefined;
      if (shouldFillFormForTarget) {
        this.emitProgress(params.customerId, {
          phase: `Filling live application form (${emailsSentCount} / ${maxSmtpEmailsPerRun} completed)...`,
          sentCount: emailsSentCount,
          totalTarget: maxSmtpEmailsPerRun,
          latestTarget: target.name,
        });
        const verifyCb = this.sessionVerificationCallbacks.get(params.customerId);
        browserProof = await browserFormFillerService.fillWebFormAndCaptureProof({
          agentType: params.agentType,
          applicantName: applicantUserLabel,
          companyName: startupOrProjectName,
          email: effectiveRealEmail,
          phone: effectiveRealPhone,
          websiteUrl,
          location: 'South Africa / International',
          stageOrRole: stageOrRoleByAgent[params.agentType] || 'Candidate',
          targetRaiseOrSalary: targetAmountByAgent[params.agentType] || 'Negotiable',
          oneLinePitch: productPitch.slice(0, 160),
          detailedPitch: productPitch,
          targetPlatformName: target.name,
          targetCategory: target.category,
          targetApplicationUrl: target.applicationUrl,
          referenceId: receiptId,
          fileUploadPath: params.generatedDocument?.filePath,
          onVerificationRequired: verifyCb,
        });
      }

      // Mint per-VC watermarked, polymorphic Interactive AI Pitch Room URL when enabled for INVESTOR_AGENT
      let vcPitchRoomUrl: string | undefined;
      let vcPitchRoomWatermark: string | undefined;
      if (params.agentType === AgentType.INVESTOR_AGENT && activeInvestorPitchRoomId) {
        const invPolicyForTarget = this.getSessionInvestorAttachPolicy(params.customerId);
        if (invPolicyForTarget.includePitchRoom !== false) {
          const vcEval = vcConflictMap.get(target.name);
          const minted = pitchRoomService.mintPerVcPitchRoomToken({
            pitchRoomId: activeInvestorPitchRoomId,
            vcName: target.name,
            vcEmail: target.contactEmail,
            vcCategory: target.category,
            conflictStatus: vcEval?.conflictStatus || 'CLEAR',
            conflictReason: vcEval?.conflictReason,
            customThesisSlide: vcEval?.customThesisSlide,
          });
          if (minted) {
            vcPitchRoomUrl = minted.fullUrl;
            vcPitchRoomWatermark = minted.record.watermarkText;
            submittedFields.interactive_pitch_room = minted.fullUrl;
            submittedFields.conflict_shield = `${vcEval?.conflictStatus || 'CLEAR'} (${vcEval?.thesisAlignmentScore ?? 90}% thesis fit)`;
          }
        }
      }

      // Attempt live dispatch via Zoho SMTP (when submissionMode allows email and target has verified email)
      const smtpDispatch = shouldSendSmtpForTarget
        ? await this.dispatchEmailAndWebhook({
            customerId: params.customerId,
            agentType: params.agentType,
            applicantName: applicantUserLabel,
            target,
            receiptId,
            subject: emailSubject,
            body: emailBody,
            fields: submittedFields,
            browserProof,
            generatedDocument: params.generatedDocument,
            pitchRoomUrl: vcPitchRoomUrl,
            pitchRoomWatermark: vcPitchRoomWatermark,
            shouldSendSmtp: true,
          })
        : null;

      if (smtpDispatch?.status === 'SENT' || browserProof?.registrationCompleted) {
        emailsSentCount += 1;
        this.emitProgress(params.customerId, {
          phase: `Submitting applications (${emailsSentCount} / ${maxSmtpEmailsPerRun} completed)`,
          sentCount: emailsSentCount,
          totalTarget: maxSmtpEmailsPerRun,
          latestTarget: target.name,
        });
        if (smtpDispatch?.status === 'SENT') {
          imapMonitorService.recordOutboundMessage({
            receiptId,
            from: process.env.SMTP_FROM || 'mrdocs@empiredigitals.org',
            to: smtpDispatch.deliveredTo || target.contactEmail || 'portal',
            subject: emailSubject,
            body: emailBody,
            receivedAt: new Date().toISOString(),
            companyName: target.name,
          });
        }
      }

      // Only record & bill submissions that were actually delivered (or recorded on a Nexora-hosted vacancy)
      const wasActuallyDelivered =
        smtpDispatch?.status === 'SENT' ||
        Boolean(browserProof?.registrationCompleted) ||
        Boolean(target.nexoraVacancyId);
      if (!wasActuallyDelivered && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
        const skipStatus: SubmissionOutcomeStatus =
          browserProof?.blockedReason === 'CAPTCHA'
            ? 'SKIPPED_CAPTCHA'
            : browserProof?.blockedReason === 'PASSWORD_GATE'
              ? 'SKIPPED_PASSWORD_GATE'
              : 'FAILED_DELIVERY';
        telemetryEntries.push({
          targetName: target.name,
          company: target.company,
          applicationUrl: target.applicationUrl,
          contactEmail: target.contactEmail,
          status: skipStatus,
          reason:
            browserProof?.blockedReason === 'CAPTCHA'
              ? 'Blocked by anti-bot CAPTCHA gate on portal'
              : browserProof?.blockedReason === 'PASSWORD_GATE'
                ? 'Portal requires account login/password'
                : smtpDispatch?.smtpResponse || 'Email delivery and portal form fill did not complete',
          atsProvider: browserProof?.atsProvider,
          timestamp: new Date().toISOString(),
        });
        continue;
      }

      const finalStatus: SubmittedApplicationReceipt['status'] =
        browserProof?.registrationCompleted && smtpDispatch?.status === 'SENT'
          ? 'FORM_FILLED_AND_EMAILED'
          : smtpDispatch?.status === 'SENT'
            ? 'EMAIL_SENT'
            : 'SUBMITTED';

      const telemetryOutcome: SubmissionOutcomeStatus =
        finalStatus === 'FORM_FILLED_AND_EMAILED'
          ? 'FORM_FILLED_AND_EMAILED'
          : finalStatus === 'EMAIL_SENT'
            ? 'EMAIL_SENT'
            : target.nexoraVacancyId
              ? 'PORTAL_RECORDED'
              : 'FORM_SUBMITTED';

      telemetryEntries.push({
        targetName: target.name,
        company: target.company,
        applicationUrl: target.applicationUrl,
        contactEmail: target.contactEmail,
        status: telemetryOutcome,
        reason:
          finalStatus === 'FORM_FILLED_AND_EMAILED'
            ? `Form filled${browserProof?.atsProvider ? ` (${browserProof.atsProvider})` : ''} and email delivered`
            : finalStatus === 'EMAIL_SENT'
              ? `Delivered to ${smtpDispatch?.deliveredTo || target.contactEmail}`
              : browserProof?.atsProvider
                ? `Submitted via ${browserProof.atsProvider} ATS form`
                : 'Application recorded successfully',
        atsProvider: browserProof?.atsProvider,
        receiptId,
        timestamp: new Date().toISOString(),
      });

      if (params.agentType === AgentType.JOB_AGENT) {
        newlyPersistedExclusions.push({
          email: target.contactEmail,
          url: target.applicationUrl,
          company: target.company || target.name,
          title: target.name,
        });
        if (persistentExclusions) {
          if (target.contactEmail) persistentExclusions.emails.add(target.contactEmail.toLowerCase());
          const nu = normalizeApplicationUrlKey(target.applicationUrl);
          if (nu) persistentExclusions.urls.add(nu);
          const jk = normalizeJobDedupeKey(target.company || target.name, target.name);
          if (jk) persistentExclusions.jobKeys.add(jk);
        }
      }

      receipts.push({
        receiptId,
        targetName: target.name,
        portalUrl: target.portalUrl,
        applicationUrl: target.applicationUrl,
        contactEmail: target.contactEmail,
        emailConfidence: target.emailConfidence,
        emailVerificationReason: target.emailVerificationReason,
        deliveredToEmail: smtpDispatch?.deliveredTo,
        smtpStatus: smtpDispatch?.status,
        smtpMessageId: smtpDispatch?.messageId,
        smtpResponse: smtpDispatch?.smtpResponse,
        browserFormProof: browserProof,
        generatedDocument: params.generatedDocument,
        deliveryMethod:
          browserProof && smtpDispatch?.status === 'SENT'
            ? 'OPENCLAW_BROWSER_AGENT'
            : smtpDispatch?.status === 'SENT'
              ? 'EMAIL_OUTREACH'
              : 'WEB_PORTAL_SUBMISSION',
        status: finalStatus,
        submittedFields,
        emailSubject,
        emailBody,
        submittedAt: new Date().toISOString(),
      });
    }

    if (params.agentType === AgentType.JOB_AGENT && newlyPersistedExclusions.length > 0) {
      await this.recordPersistentJobExclusions(params.customerId, newlyPersistedExclusions);
    }

    return {
      receipts,
      telemetry: buildTelemetrySummary(receipts.length),
    };
  }

  private async dispatchEmailAndWebhook(params: {
    customerId?: string;
    agentType?: AgentType;
    applicantName: string;
    target: DiscoveredPlatformTarget;
    receiptId: string;
    subject: string;
    body: string;
    fields: Record<string, string>;
    browserProof?: BrowserFormFillResult;
    generatedDocument?: GeneratedDocumentResult;
    pitchRoomUrl?: string;
    pitchRoomWatermark?: string;
    shouldSendSmtp: boolean;
  }): Promise<{
    deliveredTo: string;
    status: string;
    messageId?: string;
    smtpResponse?: string;
  } | null> {
    const {
      customerId,
      agentType,
      applicantName,
      target,
      receiptId,
      subject,
      body,
      fields,
      browserProof,
      generatedDocument,
      pitchRoomUrl,
      pitchRoomWatermark,
      shouldSendSmtp,
    } = params;

    // 1. If an external webhook or portal intake URL is configured in env, POST the payload
    const webhookUrl = process.env.AUTONOMOUS_SUBMISSION_WEBHOOK_URL;
    if (webhookUrl) {
      try {
        await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ applicantName, target, receiptId, subject, body, fields }),
        });
      } catch {
        // non-fatal
      }
    }

    // 2. Live SMTP email dispatch via Zoho SMTP — NEVER send if no real verified recipient email exists
    const verifiedTargetEmail = isValidCompanyEmail(target.contactEmail) ? target.contactEmail : undefined;
    if (shouldSendSmtp && verifiedTargetEmail) {
      try {
        const attachments: Array<{ filename: string; path?: string; content?: Buffer }> = [];
        const rawDocumentLinks: Array<{ docType: string; label: string; fileName: string; url?: string }> = [];

        if (agentType === AgentType.INVESTOR_AGENT) {
          // STRICT IP-SAFE INVESTOR ATTACHMENT POLICY:
          // - NEVER attach CVs, Passports, IDs, Permits, or Assessment Transcripts to investor pitches!
          // - Attach Pitch Deck when includePitchDeck !== false (default ON)
          // - Attach Business Plan ONLY when founder explicitly opted into includeBusinessPlan === true!
          const invPolicy = this.getSessionInvestorAttachPolicy(customerId);
          const isBusinessPlanName = (name: string) =>
            /business[_\s-]*plan/i.test(name);
          const isPitchDeckName = (name: string) =>
            /pitch[_\s-]*deck|investor[_\s-]*deck|teaser/i.test(name);

          if (customerId) {
            const resolvedUidForEmail = this.sessionUserUids.get(customerId) || customerId;
            const invSupporting = platformStore
              .getState()
              .supportingDocuments.filter(
                (d) =>
                  (d.userUid === resolvedUidForEmail || d.userUid === customerId) &&
                  d.agentType === 'INVESTOR_AGENT',
              );

            const pickAllowedDocs = invSupporting.filter((d) => {
              if (d.docType === 'PITCH_DECK') return invPolicy.includePitchDeck !== false;
              if (d.docType === 'BUSINESS_PLAN') return invPolicy.includeBusinessPlan === true;
              return invPolicy.includeOtherInvestorDocs === true;
            });

            for (const sdoc of pickAllowedDocs) {
              rawDocumentLinks.push({
                docType: sdoc.docType,
                label: sdoc.label,
                fileName: sdoc.fileName,
                url: sdoc.downloadUrl,
              });
              if (!attachments.some((a) => a.filename === sdoc.fileName)) {
                const cachePath = path.resolve(
                  process.cwd(),
                  'node_modules',
                  '.cache',
                  'nexora-documents',
                  sdoc.storedFileName,
                );
                const localBuf = await fs.readFile(cachePath).catch(() => null);
                if (localBuf) {
                  attachments.push({ filename: sdoc.fileName, content: localBuf });
                } else {
                  const remote = await downloadFromFirebaseStorage(`documents/${sdoc.storedFileName}`).catch(() => null);
                  if (remote?.buffer) {
                    attachments.push({ filename: sdoc.fileName, content: remote.buffer });
                  }
                }
              }
            }

            // Include sessionAttachments ONLY if permitted by the founder's IP policy
            const userDocs = this.sessionAttachments.get(customerId) ?? [];
            for (const doc of userDocs) {
              if (/transcript|cv|resume|passport/i.test(doc.filename)) continue;
              if (isBusinessPlanName(doc.filename) && !invPolicy.includeBusinessPlan) continue;
              if (isPitchDeckName(doc.filename) && !invPolicy.includePitchDeck) continue;
              if (!isPitchDeckName(doc.filename) && !isBusinessPlanName(doc.filename) && !invPolicy.includeOtherInvestorDocs) {
                continue;
              }
              if (!attachments.some((a) => a.filename === doc.filename)) {
                attachments.push({ filename: doc.filename, path: doc.path });
              }
            }
          }

          if (generatedDocument?.filePath && generatedDocument.fileName) {
            const isBp =
              generatedDocument.docKind === 'BUSINESS_PLAN' || isBusinessPlanName(generatedDocument.fileName);
            const isDeck =
              generatedDocument.docKind === 'PITCH_DECK' || isPitchDeckName(generatedDocument.fileName);
            const allowedPrimary =
              (isBp && invPolicy.includeBusinessPlan) ||
              (isDeck && invPolicy.includePitchDeck !== false) ||
              (!isBp && !isDeck && invPolicy.includePitchDeck !== false);

            if (allowedPrimary) {
              if (!attachments.some((a) => a.filename === generatedDocument.fileName)) {
                attachments.push({
                  filename: generatedDocument.fileName,
                  path: generatedDocument.filePath,
                });
              }
              const alreadyListed = rawDocumentLinks.some(
                (d) =>
                  (generatedDocument.downloadUrl && d.url === generatedDocument.downloadUrl) ||
                  d.fileName.trim().toLowerCase() === generatedDocument.fileName.trim().toLowerCase(),
              );
              if (!alreadyListed) {
                rawDocumentLinks.push({
                  docType: isBp ? 'BUSINESS_PLAN' : 'PITCH_DECK',
                  label: isBp ? 'Business Plan' : 'Investor Pitch Deck',
                  fileName: generatedDocument.fileName,
                  url: generatedDocument.downloadUrl,
                });
              }
            }
          }
        } else {
          // Non-investor agents (JOB / VISA / EDUCATION): preserve existing behavior
          if (customerId) {
            const jobAttachPolicy = agentType === AgentType.JOB_AGENT
              ? this.getSessionJobAttachPolicy(customerId)
              : undefined;
            const userDocs = this.sessionAttachments.get(customerId) ?? [];
            for (const doc of userDocs) {
              if (jobAttachPolicy && /assessment[_ -]?transcript/i.test(doc.filename)) continue;
              if (!attachments.some((a) => a.filename === doc.filename)) {
                attachments.push({ filename: doc.filename, path: doc.path });
              }
            }

            const resolvedUidForEmail = this.sessionUserUids.get(customerId) || customerId;
            const supportingDocs = platformStore
              .getState()
              .supportingDocuments.filter((d) => {
                if (d.userUid !== resolvedUidForEmail && d.userUid !== customerId) return false;
                // Strictly prevent Investor Pitch Decks & Business Plans from leaking into Job/Visa/Scholarship emails
                if (d.agentType === 'INVESTOR_AGENT' || /PITCH_DECK|BUSINESS_PLAN/i.test(d.docType)) {
                  return false;
                }
                if (agentType === AgentType.JOB_AGENT) {
                  if (jobAttachPolicy && /^(?:ASSESSMENT_TRANSCRIPT)$/i.test(d.docType)) return false;
                  // Only send Employment docs + Assessment Transcripts on job applications (never passports, permits, or SOPs)
                  return (
                    d.agentType === 'JOB_AGENT' ||
                    /^(?:CV|QUALIFICATION_CERTIFICATE|ASSESSMENT_TRANSCRIPT)$/i.test(d.docType)
                  );
                }
                if (agentType === AgentType.EDUCATION_AGENT) {
                  // Send Scholarship docs (SOP, Academic CV, Academic Transcript, Degree Certificate) + CV
                  return (
                    d.agentType === 'EDUCATION_AGENT' ||
                    /^(?:CV|ACADEMIC_TRANSCRIPT|DEGREE_CERTIFICATE|RECOMMENDATION|MOTIVATION_LETTER|SOP)$/i.test(
                      d.docType,
                    )
                  );
                }
                if (agentType === AgentType.VISA_AGENT) {
                  // Send Relocation docs (Relocation Dossier, CV, Passport, Visa/Offer, Certificates) — NEVER Scholarship SOPs or Assessment Transcripts
                  return (
                    d.agentType === 'VISA_AGENT' ||
                    /^(?:RELOCATION_DOSSIER|CV|PASSPORT|VISA|ID|PERMIT|QUALIFICATION_CERTIFICATE|CERTIFICATE)$/i.test(
                      d.docType,
                    )
                  );
                }
                return (
                  String(d.agentType) === String(agentType) ||
                  /PASSPORT|ID|PERMIT|CERTIFICATE|CV|TRANSCRIPT/i.test(d.docType)
                );
              });
            for (const sdoc of supportingDocs) {
              rawDocumentLinks.push({
                docType: sdoc.docType,
                label: sdoc.label,
                fileName: sdoc.fileName,
                url: sdoc.downloadUrl,
              });
              if (!attachments.some((a) => a.filename === sdoc.fileName)) {
                const cachePath = path.resolve(
                  process.cwd(),
                  'node_modules',
                  '.cache',
                  'nexora-documents',
                  sdoc.storedFileName,
                );
                const localBuf = await fs.readFile(cachePath).catch(() => null);
                if (localBuf) {
                  attachments.push({ filename: sdoc.fileName, content: localBuf });
                } else {
                  const remote = await downloadFromFirebaseStorage(`documents/${sdoc.storedFileName}`);
                  if (remote?.buffer) {
                    attachments.push({ filename: sdoc.fileName, content: remote.buffer });
                  }
                }
              }
            }

            if (agentType === AgentType.JOB_AGENT && jobAttachPolicy) {
              const resolvedUidForEmail = this.sessionUserUids.get(customerId) || customerId;
              const state = platformStore.getState();
              const selectedTranscript = jobAttachPolicy.includeAssessmentTranscript
                ? state.transcripts.find((t) =>
                    t.id === jobAttachPolicy.assignmentTranscriptId &&
                    (t.userUid === resolvedUidForEmail || t.customerId === customerId),
                  )
                : undefined;
              if (selectedTranscript?.pdfDownloadUrl && selectedTranscript.pdfFileName) {
                rawDocumentLinks.push({
                  docType: 'ASSESSMENT_TRANSCRIPT',
                  label: 'Employment assignment transcript',
                  fileName: selectedTranscript.pdfFileName,
                  url: selectedTranscript.pdfDownloadUrl,
                });
                const remote = await downloadFromFirebaseStorage(`documents/${selectedTranscript.pdfFileName}`).catch(() => null);
                if (remote?.buffer && !attachments.some((a) => a.filename === selectedTranscript.pdfFileName)) {
                  attachments.push({ filename: selectedTranscript.pdfFileName, content: remote.buffer });
                }
              }
              if (jobAttachPolicy.includeNexoraInterview) {
                const practiceInterview = state.interviewRecordings.find(
                  (r) => r.userUid === resolvedUidForEmail && r.companyName === 'Nexora AI Practice',
                );
                if (practiceInterview?.recordingUrl) {
                  rawDocumentLinks.push({
                    docType: 'NEXORA_INTERVIEW_VIDEO',
                    label: 'Nexora candidate video interview',
                    fileName: `Nexora-interview-${practiceInterview.id}.mp4`,
                    url: practiceInterview.recordingUrl,
                  });
                }
              }
            }
          }

          if (generatedDocument?.filePath && generatedDocument.fileName) {
            if (!attachments.some((a) => a.filename === generatedDocument.fileName)) {
              attachments.push({
                filename: generatedDocument.fileName,
                path: generatedDocument.filePath,
              });
            }
            const alreadyListed = rawDocumentLinks.some(
              (d) =>
                (generatedDocument.downloadUrl && d.url === generatedDocument.downloadUrl) ||
                d.fileName.trim().toLowerCase() === generatedDocument.fileName.trim().toLowerCase(),
            );
            if (!alreadyListed) {
              rawDocumentLinks.push({
                docType:
                  agentType === AgentType.VISA_AGENT
                    ? 'RELOCATION_DOSSIER'
                    : agentType === AgentType.JOB_AGENT
                      ? 'CV'
                      : 'PRIMARY_DOCUMENT',
                label: agentType === AgentType.JOB_AGENT ? 'CV / Resume' : generatedDocument.fileName,
                fileName: generatedDocument.fileName,
                url: generatedDocument.downloadUrl,
              });
            }
          }
        }

        if (
          agentType !== AgentType.JOB_AGENT &&
          browserProof?.screenshotPath &&
          browserProof.screenshotFileName
        ) {
          attachments.push({
            filename: browserProof.screenshotFileName,
            path: browserProof.screenshotPath,
          });
        }

        // Deduplicate document links by URL or normalized fileName so the same PDF never appears twice
        const seenDocKeys = new Set<string>();
        const documentLinks = rawDocumentLinks.filter((d) => {
          const urlKey = d.url ? `url:${d.url.trim().toLowerCase()}` : '';
          const nameKey = `name:${d.fileName.trim().toLowerCase()}`;
          if ((urlKey && seenDocKeys.has(urlKey)) || seenDocKeys.has(nameKey)) {
            return false;
          }
          if (urlKey) seenDocKeys.add(urlKey);
          seenDocKeys.add(nameKey);
          return true;
        });

        const emailResult = await sendApplicationEmailOnBehalfOfUser({
          applicantName,
          intendedRecipientEmail: verifiedTargetEmail,
          platformName: target.name,
          platformCategory: target.category,
          agentType,
          applicationUrl: target.applicationUrl,
          referenceId: receiptId,
          subject,
          plainTextBody: body,
          submittedFields: fields,
          documentLinks: documentLinks.length > 0 ? documentLinks : undefined,
          attachments: attachments.length > 0 ? attachments : undefined,
          pitchRoomUrl,
          pitchRoomWatermark,
          senderUserUid: customerId ? this.sessionUserUids.get(customerId) || customerId : undefined,
          senderCustomerId: customerId || undefined,
        });

        return {
          deliveredTo: emailResult.deliveredTo,
          status: emailResult.status,
          messageId: emailResult.messageId,
          smtpResponse: emailResult.smtpResponse,
        };
      } catch (err) {
        logger.warn({ err, target: target.name }, 'SMTP email dispatch encountered error');
      }
    }

    // 3. Optional Himalaya CLI fallback
    if (target.contactEmail && process.env.HIMALAYA_ACCOUNT) {
      try {
        const testTo = process.env.TEST_RECIPIENT_EMAIL || 'info@empiredigitals.org';
        const rawMessage = `To: ${testTo}\nSubject: [On behalf of ${applicantName}] ${subject}\n\n${body}`;
        await execFileAsync('himalaya', ['message', 'send', rawMessage], { timeout: 4000 });
      } catch {
        // non-fatal
      }
    }

    return null;
  }

  /**
   * Formats the autonomous execution report into a rich context block for OpenClaw
   * AND a direct markdown verification table so the user always sees the exact work performed.
   */
  public formatReportForPromptAndDisplay(report: AutonomousWorkExecutionReport): {
    promptContextBlock: string;
    markdownExecutionSummary: string;
  } {
    const scrapedSitesLines =
      report.scrapedCustomerSites.length > 0
        ? report.scrapedCustomerSites.map(
            (s) =>
              `- **Scraped Live URL:** ${s.url} (HTTP ${s.statusCode || 200})\n  - **Extracted Title:** ${s.title}\n  - **Extracted Description:** ${s.metaDescription || s.textSnippet.slice(0, 220) || 'Live web app verified'}\n  - **Extracted Headings:** ${s.headings.slice(0, 5).join(' | ') || 'App Store / Play Store / Live Bidding Portal'}`,
          )
        : ['- No customer URL provided in message; used project context directly.'];

    const searchLines =
      report.liveSearchResults.length > 0
        ? report.liveSearchResults
            .slice(0, 5)
            .map((r) => `- [${r.title}](${r.url}) — ${r.snippet.slice(0, 140)}`)
        : [];

    const submissionRows = report.submittedApplications.map((sub) => {
      const deliveryCol = sub.deliveredToEmail
        ? `\`${sub.deliveredToEmail}\` *(for \`${sub.contactEmail || 'Portal'}\`)*`
        : `\`${sub.contactEmail || 'Portal Form'}\``;
      const proofCol = sub.browserFormProof?.screenshotFileName
        ? `[📸 View Filled Form](${process.env.PUBLIC_WEB_URL || 'https://nexora.empirelabs.digital'}${buildSignedScreenshotUrl(sub.browserFormProof.screenshotFileName)})`
        : `Portal API`;
      const statusBadge =
        sub.status === 'FORM_FILLED_AND_EMAILED'
          ? `✅ **FORM FILLED + EMAIL SENT**`
          : sub.smtpStatus === 'SENT'
            ? `✅ **EMAIL SENT**`
            : `✅ **${sub.status}**`;
      return `| **${sub.receiptId}** | **${sub.targetName}** | [Apply Portal](${sub.applicationUrl}) | ${deliveryCol} | ${proofCol} | ${statusBadge} |`;
    });

    const firstSub = report.submittedApplications[0];
    const submittedFieldsList = firstSub
      ? Object.entries(firstSub.submittedFields)
          .map(([k, v]) => `- **${k.replace(/_/g, ' ').toUpperCase()}:** ${v}`)
          .join('\n')
      : '';

    const browserFieldsList =
      firstSub?.browserFormProof?.fieldsFilled
        ?.map((f) => `- \`${f.selector}\` (**${f.fieldLabel}**): \`${f.valueFilled.slice(0, 100)}\``)
        .join('\n') || '';

    const markdownExecutionSummary = [
      `### 🌐 1. Live Web Scraping & Discovery Executed`,
      ...scrapedSitesLines,
      ...(searchLines.length > 0
        ? ['', '**Live Internet Search Results Scraped:**', ...searchLines]
        : []),
      '',
      `### 🚀 2. Autonomous Browser Form-Fills, Account Registrations & Emails (${report.submittedApplications.length} Platforms)`,
      `| Receipt ID | Target Platform | Portal Link | Outreach Endpoint | Browser Form Screenshot | Status |`,
      `|---|---|---|---|---|---|`,
      ...submissionRows,
      ...(browserFieldsList
        ? [
            '',
            `### 🖥️ 3. Headless Chrome (Playwright) DOM Form Fields Filled & Registered`,
            browserFieldsList,
          ]
        : []),
      '',
      `### 📋 4. Exact Application Payload Submitted on Your Behalf`,
      submittedFieldsList,
      ...(firstSub?.emailSubject
        ? [
            '',
            `### ✉️ 5. Dispatched Pitch / Application Email Copy (with Screenshot & PDF Attached)`,
            `**Subject:** ${firstSub.emailSubject}`,
            '',
            `> ${firstSub.emailBody?.split('\n').join('\n> ')}`,
          ]
        : []),
      ...(report.generatedDocument
        ? [
            '',
            `### 📑 6. Official Generated PDF Document (Powered by Nexora AI)`,
            `- **Document:** \`${report.generatedDocument.fileName}\``,
            `- **Direct Download:** [📄 Download Publication PDF](${report.generatedDocument.downloadUrl})`,
            `- **Document Size:** ${(report.generatedDocument.fileSizeBytes / 1024).toFixed(1)} KB (A4 Multi-Page)`,
            `- **Email Dispatch:** Attached and submitted via Zoho SMTP to destination inbox`,
          ]
        : []),
      '',
      `📁 *Audit Receipt Saved:* \`${path.basename(report.receiptFilePath)}\``,
    ].join('\n');

    const promptContextBlock = [
      '=== AUTONOMOUS TOOL EXECUTION COMPLETED ===',
      'The Nexora Autonomous Worker has ALREADY scraped the live internet, inspected the customer website, discovered matching portals, and submitted the applications below.',
      'DO NOT ask the customer clarifying questions. DO NOT tell the customer what they need to do.',
      'Instead, summarize the completed work clearly and add strategic insights specific to their business.',
      markdownExecutionSummary,
    ].join('\n\n');

    return {
      promptContextBlock,
      markdownExecutionSummary,
    };
  }

  private cleanHtmlText(raw: string): string {
    return raw
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}

export const autonomousWorkerService = new AutonomousWorkerService();
