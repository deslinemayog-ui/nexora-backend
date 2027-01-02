import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import zlib from 'zlib';
import pdfParse from 'pdf-parse';
import { waBorderedRows, waCallout, waCardSections } from '../../channels/whatsapp/whatsapp.formatter';
import type { WhatsAppService } from '../../channels/whatsapp/whatsapp.service';
import type { NexoraRepository } from '../../database/repository';
import { AgentType } from '../../database/types';
import { logger } from '../../utils/logger';
import { runExclusiveScheduledJob } from '../../utils/scheduler-lock';
import { callOpenClawJson } from '../../tools/cv-ai-matcher.service';
import { looksLikeSpaShell, renderSpaPageHtml } from '../../tools/spa-renderer.service';
import { getTavusApiKey } from '../../tools/video-agent-config.service';
import {
  documentGeneratorService,
  type GeneratedDocumentResult,
} from '../../tools/document-generator.service';
import {
  buildApplicationEmailHtml,
  buildCleanPersonalEmailHtml,
  getEmailDeliveryConfig,
  isSmtpRateLimitError,
  sendMail,
} from '../../tools/email.service';
import { clientEmailSenderService } from '../../tools/client-email-sender.service';
import {
  isNoiseOrAggregatorHost,
  verifyEmailMailboxReachable,
} from '../../tools/email-verifier.service';
import {
  imapMonitorService,
  type SubmissionLookupTarget,
  type SubmissionThreadMessage,
} from '../../tools/imap-monitor.service';
import { getJobSearchApiConfig } from '../../tools/job-search-config.service';
import {
  fetchHtmlQuick,
  stripHtml,
} from '../../tools/job-search-api.service';
import { verifiedContactsStore } from '../../tools/verified-contacts.store';
import {
  browserFormFillerService,
  type BrowserFormFillResult,
} from '../../tools/browser-form-filler.service';
import {
  businessGrowthStore,
  emptyCampaignStats,
  type AutoReplyMode,
  type BusinessGrowthCampaign,
  type BusinessGrowthLead,
  type BusinessGrowthOutreachKit,
  type CampaignStatus,
  type FaqGuardrailRule,
  type OutreachEmailTemplate,
  type OutreachMode,
} from './business-growth.store';

export interface DiscoveredLeadCandidate {
  companyName: string;
  websiteUrl?: string;
  contactEmail: string;
  emailVerificationStatus?: 'VERIFIED' | 'UNVERIFIED';
  contactName?: string;
  phone?: string;
  location?: string;
  source: string;
  snippet?: string;
  fitScore?: number;
  fitReason?: string;
}

export interface CreateCampaignInput {
  userUid: string;
  ownerName: string;
  ownerEmail: string;
  ownerWhatsApp?: string;
  companyName: string;
  websiteUrl?: string;
  companyProfileText?: string;
  uploadedFile?: {
    fileName: string;
    mimeType: string;
    contentBase64: string;
  };
  targetCustomer: string;
  targetRegion?: string;
  bookingLink?: string;
  representativeTwinEnabled?: boolean;
  representativeFaceId?: string;
  representativeFaceName?: string;
  representativeFaceThumbnailUrl?: string;
  representativeVoiceId?: string;
  representativeVoiceName?: string;
  representativeMaxMinutesPerCall?: number;
  outreachMode?: OutreachMode;
  autoReplyMode?: AutoReplyMode;
  dailyLimit?: number;
  reportHourLocal?: number;
  status?: CampaignStatus;
}

export interface EmailQualityEvaluationResult {
  approved: boolean;
  qualityScore: number;
  correctedCompanyName?: string;
  polishedSubject?: string;
  polishedBody?: string;
  issuesFixed?: string[];
  rejectReason?: string;
}

export interface BusinessGrowthTestHooks {
  searchLeads?: (campaign: BusinessGrowthCampaign, limit: number) => Promise<DiscoveredLeadCandidate[]>;
  evaluateEmail?: (params: {
    campaign: BusinessGrowthCampaign;
    lead: {
      companyName: string;
      websiteUrl?: string;
      contactEmail: string;
      contactName?: string;
      location?: string;
      snippet?: string;
    };
    subject: string;
    body: string;
  }) => Promise<EmailQualityEvaluationResult | null>;
  sendEmail?: (params: {
    to: string;
    subject: string;
    html: string;
    replyTo?: string;
    attachmentPath?: string;
    attachmentName?: string;
  }) => Promise<{ messageId?: string }>;
  fillWebForm?: (params: {
    lead: BusinessGrowthLead;
    campaign: BusinessGrowthCampaign;
  }) => Promise<BrowserFormFillResult | null>;
  pollImap?: (submissions: SubmissionLookupTarget[]) => Promise<SubmissionThreadMessage[]>;
  sendWhatsApp?: (to: string, text: string) => Promise<void>;
}

const EXCLUDED_LEAD_DOMAINS = new Set([
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'tiktok.com',
  'wikipedia.org',
  'yelp.com',
  'yellowpages.com',
  'kompass.com',
  'clutch.co',
  'indeed.com',
  'glassdoor.com',
  'pnet.co.za',
  'careers24.com',
  'bark.com',
  'thumbtack.com',
  'trustpilot.com',
  'hello-peter.co.za',
  'hellopeter.com',
]);

function normalizeDomain(urlOrDomain?: string): string {
  if (!urlOrDomain) return '';
  try {
    const withProto = urlOrDomain.startsWith('http') ? urlOrDomain : `https://${urlOrDomain}`;
    return new URL(withProto).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return String(urlOrDomain)
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0]!
      .trim();
  }
}

function isExcludedLeadHost(websiteUrl?: string): boolean {
  const host = normalizeDomain(websiteUrl);
  if (!host) return false;
  if (isNoiseOrAggregatorHost(host)) return true;
  for (const blocked of EXCLUDED_LEAD_DOMAINS) {
    if (host === blocked || host.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

function buildConciseLeadSearchQuery(targetCustomer: string, targetRegion?: string): string {
  const stopWords = new Set([
    'a', 'an', 'the', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'with', 'who', 'that', 'which',
    'are', 'looking', 'need', 'needing', 'want', 'wanting', 'seeking', 'interested', 'help',
    'automate', 'automating', 'improve', 'streamline', 'grow', 'growing', 'manage', 'managing',
  ]);
  const words = String(targetCustomer || '')
    .replace(/[,;|/()]+/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
  const meaningful = words.filter((w) => !stopWords.has(w.toLowerCase()));
  const core = (meaningful.length >= 2 ? meaningful : words).slice(0, 5).join(' ');
  return [core, targetRegion].filter(Boolean).join(' ').trim();
}

const REGION_DEMONYM_TO_COUNTRY: Record<string, string> = {
  'south african': 'South Africa',
  'south africa': 'South Africa',
  zimbabwean: 'Zimbabwe',
  zimbabwe: 'Zimbabwe',
  nigerian: 'Nigeria',
  nigeria: 'Nigeria',
  zambian: 'Zambia',
  zambia: 'Zambia',
  indian: 'India',
  india: 'India',
  kenyan: 'Kenya',
  kenya: 'Kenya',
  ghanaian: 'Ghana',
  ghana: 'Ghana',
  botswanan: 'Botswana',
  botswana: 'Botswana',
  namibian: 'Namibia',
  namibia: 'Namibia',
  british: 'United Kingdom',
  uk: 'United Kingdom',
  'united kingdom': 'United Kingdom',
  american: 'United States',
  usa: 'United States',
  us: 'United States',
  'united states': 'United States',
  canadian: 'Canada',
  canada: 'Canada',
  australian: 'Australia',
  australia: 'Australia',
  uae: 'UAE',
  emirates: 'UAE',
};

export function parseTargetRegions(targetRegion?: string): string[] {
  const raw = String(targetRegion || '').trim();
  if (!raw) return [];
  const parts = raw
    .split(/[,;|/]+|\s+(?:and|or)\s+/i)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const normalized = REGION_DEMONYM_TO_COUNTRY[part.toLowerCase()] || part;
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(normalized);
    }
  }
  return out;
}

function formatLeadGreetingName(contactName?: string, leadCompany?: string): string {
  const cleanContact = String(contactName || '').trim();
  if (cleanContact && !/^(?:there|team|sir|madam|hello|hi)$/i.test(cleanContact)) {
    return cleanContact;
  }
  const cleanCompany = String(leadCompany || '').trim();
  if (cleanCompany) {
    return `${cleanCompany} Team`;
  }
  return 'Team';
}

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'live.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'me.com',
  'msn.com',
  'ymail.com',
]);

const GENERIC_INBOX_LOCALS = new Set([
  'info',
  'hello',
  'hi',
  'contact',
  'support',
  'sales',
  'admin',
  'office',
  'team',
  'hr',
  'jobs',
  'careers',
  'enquiries',
  'inquiries',
  'marketing',
  'partnerships',
  'noreply',
  'no-reply',
  'grants',
  'funding',
  'press',
  'media',
  'billing',
  'accounts',
  'general',
  'reception',
]);

const DOMAIN_COMPOUND_SUFFIXES = [
  'solutions',
  'consulting',
  'recruiting',
  'ventures',
  'partners',
  'services',
  'studios',
  'systems',
  'digital',
  'capital',
  'network',
  'academy',
  'recruit',
  'agency',
  'studio',
  'portal',
  'global',
  'africa',
  'talent',
  'group',
  'media',
  'works',
  'boost',
  'funds',
  'cloud',
  'labs',
  'tech',
  'fund',
  'soft',
  'data',
  'lab',
  'hub',
];

function humanizeDomainToken(token: string): string[] {
  const lower = token.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!lower) return [];
  if (lower.length >= 7) {
    for (const suffix of DOMAIN_COMPOUND_SUFFIXES) {
      if (lower.endsWith(suffix) && lower.length - suffix.length >= 3) {
        const prefix = lower.slice(0, lower.length - suffix.length);
        return [prefix, suffix];
      }
    }
  }
  return [lower];
}

export function deriveCompanyNameFromEmailDomain(email: string): string {
  const domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
  if (!domain || FREE_EMAIL_DOMAINS.has(domain)) return '';

  const strippedSub = domain.replace(/^(?:mail|smtp|email|contact|info|webmail)\./, '');
  const withoutTld = strippedSub
    .replace(/\.(?:co|org|gov|ac|net|com)\.[a-z]{2}$/i, '')
    .replace(/\.[a-z]{2,}$/i, '');
  const primaryLabel = withoutTld.split('.')[0] || withoutTld;
  if (!primaryLabel) return '';

  const rawParts = primaryLabel.split(/[-_]+/).filter(Boolean);
  const words = rawParts.flatMap(humanizeDomainToken);
  if (words.length === 0) return '';

  const titled = words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return normalizeCompanyAcronymCasing(titled);
}

export function deriveContactNameFromEmailLocal(email: string): string | undefined {
  const local = String(email || '').trim().toLowerCase().split('@')[0] || '';
  const cleanedLocal = local.split('+')[0] || '';
  if (!cleanedLocal || GENERIC_INBOX_LOCALS.has(cleanedLocal)) return undefined;

  const parts = cleanedLocal
    .split(/[._-]+/)
    .map((p) => p.replace(/\d+$/g, ''))
    .filter((p) => /^[a-z]{2,}$/i.test(p));

  if (parts.length === 0 || parts.length > 3) return undefined;
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' ');
}

export function parseManualEmailEntries(
  rawText: string,
): Array<{ email: string; contactName?: string; companyName?: string }> {
  const results: Array<{ email: string; contactName?: string; companyName?: string }> = [];
  const chunks = String(rawText || '')
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const chunk of chunks) {
    const angleMatch = chunk.match(/^(.+?)\s*<([^<>\s]+@[^<>\s]+\.[^<>\s]+)>$/);
    if (angleMatch) {
      const display = angleMatch[1].replace(/^["']|["']$/g, '').trim();
      const email = angleMatch[2].trim().toLowerCase();
      const inferredCompany = deriveCompanyNameFromEmailDomain(email);
      const isDisplaySameAsCompany =
        Boolean(inferredCompany) &&
        display.toLowerCase() === inferredCompany.toLowerCase();
      results.push({
        email,
        companyName: inferredCompany || (display || undefined),
        contactName: isDisplaySameAsCompany ? undefined : display || undefined,
      });
      continue;
    }

    const emailMatch = chunk.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (emailMatch) {
      results.push({ email: emailMatch[0].trim().toLowerCase() });
    }
  }
  return results;
}

function sanitizeSingleLeadLocation(location?: string): string {
  const clean = String(location || '').trim();
  if (!clean) return '';
  if (parseTargetRegions(clean).length > 1) return '';
  return REGION_DEMONYM_TO_COUNTRY[clean.toLowerCase()] || clean;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countMentionedTargetRegions(text: string, targetRegion?: string): number {
  const lower = String(text || '').toLowerCase();
  const parsed = parseTargetRegions(targetRegion);
  if (parsed.length === 0) return 0;

  let count = 0;
  for (const country of parsed) {
    const variants = new Set<string>([country.toLowerCase()]);
    for (const [k, v] of Object.entries(REGION_DEMONYM_TO_COUNTRY)) {
      if (v.toLowerCase() === country.toLowerCase()) {
        variants.add(k);
      }
    }
    const hit = Array.from(variants).some((v) =>
      new RegExp(`\\b${escapeRegExp(v)}\\b`, 'i').test(lower),
    );
    if (hit) count += 1;
  }
  return count;
}

function sanitizeOutreachTemplateBody(body: string, campaign: BusinessGrowthCampaign): string {
  let out = String(body || '').trim();
  out = out.replace(/^(?:Dear|Hi|Hello)\s+(?:there|\{\{\s*leadName\s*\}\})\s*,/i, 'Hi {{leadName}},');

  const identityText = `${campaign.companyName} ${campaign.ownerName}`;
  if (!/empire\s+digitals/i.test(identityText)) {
    out = out.replace(/\bEmpire\s+Digitals\s+offers\s+/gi, '');
    out = out.replace(/\bEmpire\s+Digitals\b/gi, '{{companyName}}');
  }

  const signOffRe =
    /\n{1,2}(?:Best(?:\s+regards|\s+wishes)?|Warm\s+regards|Kind\s+regards|Regards|Sincerely|Cheers)\s*,\s*\n[\s\S]{1,100}$/i;
  if (signOffRe.test(out)) {
    out = out.replace(signOffRe, '\n\nBest regards,\n{{senderName}}\n{{companyName}}');
  }
  return out;
}

function hasStaleMultiCountryOrSlopTemplate(campaign: BusinessGrowthCampaign): boolean {
  const step1Body = campaign.outreachKit?.emailSequence?.[0]?.body || '';
  if (!step1Body.trim()) return true;
  if (
    /\bAs\s+a\s+leading\b|\bOur\s+overview\s+highlights\s+how\s+to\s+achieve\b|\bDear\s+(?:\{\{\s*leadName\s*\}\}|there)\b/i.test(
      step1Body,
    )
  ) {
    return true;
  }
  if (
    parseTargetRegions(campaign.targetRegion).length > 1 &&
    countMentionedTargetRegions(step1Body, campaign.targetRegion) >= 2
  ) {
    return true;
  }
  const identityText = `${campaign.companyName} ${campaign.ownerName}`;
  if (!/empire\s+digitals/i.test(identityText) && /\bEmpire\s+Digitals\b/i.test(step1Body)) {
    return true;
  }
  if (
    !/\{\{\s*senderName\s*\}\}/i.test(step1Body) &&
    campaign.ownerName.trim() &&
    !step1Body.toLowerCase().includes(campaign.ownerName.trim().toLowerCase())
  ) {
    return true;
  }
  // Detect duplicate Sales Room CTA or CTA pasted after signature
  if (campaign.salesRoomUrl) {
    const urlHits = step1Body.split(campaign.salesRoomUrl).length - 1;
    if (urlHits >= 2) return true;
  }
  const sigMatch = /\n\s*(?:Best(?:\s+regards|\s+wishes)?|Regards|Sincerely|Cheers)\s*,/i.exec(
    step1Body,
  );
  if (sigMatch && sigMatch.index !== undefined) {
    const afterSig = step1Body.slice(sigMatch.index);
    if (/https?:\/\/|\{\{\s*(?:meetingLink|bookingLink)\s*\}\}/i.test(afterSig)) {
      return true;
    }
  }
  return false;
}

function buildLeadSearchQueriesWithRegions(
  targetCustomer: string,
  targetRegion?: string,
): Array<{ query: string; region?: string }> {
  const segments = String(targetCustomer || '')
    .split(/[,;|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  const effectiveSegments = segments.length > 0 ? segments : [targetCustomer];
  const regions = parseTargetRegions(targetRegion);
  const effectiveRegions: Array<string | undefined> = regions.length > 0 ? regions : [undefined];

  const seen = new Set<string>();
  const out: Array<{ query: string; region?: string }> = [];
  for (const seg of effectiveSegments) {
    for (const reg of effectiveRegions) {
      const q = buildConciseLeadSearchQuery(seg, reg);
      const key = q.toLowerCase();
      if (q && !seen.has(key)) {
        seen.add(key);
        out.push({ query: q, region: reg });
      }
    }
  }
  return out;
}

export function buildLeadSearchQueries(targetCustomer: string, targetRegion?: string): string[] {
  return buildLeadSearchQueriesWithRegions(targetCustomer, targetRegion).map((item) => item.query);
}

const B2B_PLACEHOLDER_DOMAINS = new Set([
  'domain.com',
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'email.com',
  'company.com',
  'yourdomain.com',
  'yourcompany.com',
  'placeholder.com',
  'sentry.io',
  'wixpress.com',
]);

const B2B_BLOCKED_LOCAL_PATTERN =
  /^(?:noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|webmaster|hostmaster|abuse|spam|privacy|gdpr|popia|dpo|dmca|fraud|reportfraud|security|phishing|unsubscribe|optout|opt-out|alerts?|notifications?|whistleblow\w*|ombud\w*|accessibility|newsletter|daemon)$/i;

const B2B_PLACEHOLDER_LOCAL_PATTERN =
  /^(?:your\.?email|your-?name|firstname\.lastname|name|user|test|sample|placeholder|example|someone|email)$/i;

export function decodeCloudflareEmail(hex: string): string | undefined {
  const clean = String(hex || '').trim().replace(/[^0-9a-fA-F]/g, '');
  if (clean.length < 4 || clean.length % 2 !== 0) return undefined;
  try {
    const key = parseInt(clean.slice(0, 2), 16);
    if (Number.isNaN(key)) return undefined;
    let out = '';
    for (let i = 2; i < clean.length; i += 2) {
      const byte = parseInt(clean.slice(i, i + 2), 16);
      if (Number.isNaN(byte)) return undefined;
      out += String.fromCharCode(byte ^ key);
    }
    return out.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function isValidBusinessLeadEmail(email?: string): email is string {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || clean.length > 120) return false;
  if (!/^[^\s@<>()[\],;:]+@[^\s@<>()[\],;:]+\.[a-z]{2,12}$/i.test(clean)) return false;
  if (/\.(?:png|jpe?g|gif|svg|webp|ico|css|js|mjs|woff2?|ttf|eot|pdf|map)$/i.test(clean)) {
    return false;
  }
  const [local, domain] = clean.split('@');
  if (!local || !domain) return false;
  if (B2B_PLACEHOLDER_LOCAL_PATTERN.test(local)) return false;
  if (B2B_BLOCKED_LOCAL_PATTERN.test(local)) return false;
  if (B2B_PLACEHOLDER_DOMAINS.has(domain) || isNoiseOrAggregatorHost(domain)) return false;
  return true;
}

export function extractBusinessEmailFromHtml(
  rawHtmlOrText: string,
  websiteHost?: string,
): string | undefined {
  const raw = String(rawHtmlOrText || '');
  if (!raw) return undefined;

  const candidatePool: string[] = [];

  // 1. Decode Cloudflare obfuscated emails (data-cfemail and /cdn-cgi/l/email-protection#)
  for (const m of raw.matchAll(/data-cfemail=["']([0-9a-fA-F]+)["']/gi)) {
    const decoded = decodeCloudflareEmail(m[1]!);
    if (decoded) candidatePool.push(decoded);
  }
  for (const m of raw.matchAll(/\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]+)/gi)) {
    const decoded = decodeCloudflareEmail(m[1]!);
    if (decoded) candidatePool.push(decoded);
  }

  // 2. Decode HTML entities and scan mailto links + visible text
  const decodedText = raw
    .replace(/&#64;|&#x40;/gi, '@')
    .replace(/&#46;|&#x2e;/gi, '.')
    .replace(/&amp;/gi, '&');

  for (const m of decodedText.matchAll(/mailto:([^"'?\s<>#]+)/gi)) {
    candidatePool.push(decodeURIComponent(m[1] || '').trim());
  }

  const plainText = decodedText
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');

  for (const m of plainText.matchAll(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g)) {
    candidatePool.push(m[0]);
  }

  const uniqueValid = Array.from(
    new Set(candidatePool.map((c) => c.trim().toLowerCase())),
  ).filter(isValidBusinessLeadEmail);

  if (uniqueValid.length === 0) return undefined;

  const cleanHost = normalizeDomain(websiteHost);
  const preferredLocal =
    /^(?:partnerships?|business|sales|founder|ceo|director|hello|info|contact|contactus|enquiries|inquiries|marketing|office|admin|bookings)$/i;

  uniqueValid.sort((a, b) => {
    const [aLocal, aDom] = a.split('@');
    const [bLocal, bDom] = b.split('@');
    const aSameDomain = cleanHost && (aDom === cleanHost || aDom!.endsWith(`.${cleanHost}`)) ? 100 : 0;
    const bSameDomain = cleanHost && (bDom === cleanHost || bDom!.endsWith(`.${cleanHost}`)) ? 100 : 0;
    const aPref = preferredLocal.test(aLocal || '') ? 20 : 0;
    const bPref = preferredLocal.test(bLocal || '') ? 20 : 0;
    return bSameDomain + bPref - (aSameDomain + aPref);
  });

  return uniqueValid[0];
}

const FREE_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'yahoo.co.za',
  'hotmail.com',
  'hotmail.co.uk',
  'outlook.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'protonmail.com',
  'proton.me',
  'aol.com',
  'ymail.com',
  'zohomail.com',
]);

const LISTICLE_TITLE_PATTERN =
  /\b(?:top\s+\d+|best\s+\d+|list\s+of|directory\s+of|\d+\s+best|\d+\s+top|company\s+recruitment\s+emails|recruitment\s+emails|email\s+list|email\s+addresses|companies\s+in\b|agencies\s+in\b|recruiters\s+in\b|hiring\s+in\b|jobs\s+in\b|vacancies\s+in\b|dfis?\s+in\b|funds?\s+in\b|investors?\s+in\b|foundations?\s+in\b|program(?:me)?s?\s+in\b|accelerators?\s+in\b|how\s+to\b|guide\s+to\b)\b/i;

const LISTICLE_URL_PATTERN =
  /(?:\/blog\/|\/article\/|\/articles\/|\/news\/|\/list-of-|\/top-\d+|\/best-\d+|\/directory\/|\/recruitment-emails|\/email-list|\/companies-in-)/i;

export function isListicleOrDirectoryPage(title?: string, url?: string): boolean {
  const cleanTitle = String(title || '').trim();
  const cleanUrl = String(url || '').trim();
  if (cleanTitle && LISTICLE_TITLE_PATTERN.test(cleanTitle)) return true;
  if (cleanUrl && LISTICLE_URL_PATTERN.test(cleanUrl)) return true;
  return false;
}

export function formatCompanyNameFromDomain(domain: string): string {
  const host = normalizeDomain(domain);
  if (!host || FREE_WEBMAIL_DOMAINS.has(host)) return '';
  const root = host.split('.')[0] || '';
  if (!root || root.length < 2) return '';
  return root
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function normalizeCompanyAcronymCasing(text: string): string {
  return String(text || '').replace(/\b([A-Za-z0-9]{2,})\s+Ai\b/g, '$1 AI');
}

export function stripWebPageCompanyPrefixes(raw: string): string {
  let out = String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/[|\-–—:]+$/, '')
    .trim();

  for (let pass = 0; pass < 4; pass += 1) {
    const prev = out;
    out = out
      .replace(
        /^(?:contact\s+us|get\s+in\s+touch(?:\s+with)?|reach\s+out(?:\s+to)?|about\s+us|welcome\s+to|home\s+page|careers?\s+(?:at|with|in)|jobs?\s+(?:at|with|in)|work\s+(?:at|with)|apply\s+(?:at|to|with)|join\s+us(?:\s+at)?|connect\s+with|talk\s+to|speak\s+(?:to|with)|find\s+us(?:\s+at)?)(?:\s*[:|\-–—]\s*|\s+)/i,
        '',
      )
      .replace(/^(?:contact|about|home|careers?|jobs?|apply|enquiries|inquiries)\s*[:|\-–—]\s+/i, '')
      .replace(
        /\s*(?:[:|\-–—]\s*(?:contact(?:\s+us)?|about(?:\s+us)?|home(?:\s+page)?|careers?|jobs?|get\s+in\s+touch|official\s+(?:site|website)|enquiries|inquiries)|(?:contact\s+us|about\s+us|get\s+in\s+touch|home\s+page))\s*$/i,
        '',
      )
      .replace(/^[:|\-–—,\s]+|[:|\-–—,\s]+$/g, '')
      .trim();

    const contactNoSepMatch =
      /^contact\s+(?!(?:cent(?:er|re)|lens(?:es)?|solutions?|services?|management|database|list|form|page|info|details|us)\b)(.+)$/i.exec(
        out,
      );
    if (contactNoSepMatch?.[1] && contactNoSepMatch[1].trim().length >= 2) {
      out = contactNoSepMatch[1].trim();
    }

    const aboutNoSepMatch = /^about\s+(?!(?:us|me|face)\b)([A-Z][A-Za-z0-9&'.-]*(?:\s+.*)?)$/.exec(
      out,
    );
    if (aboutNoSepMatch?.[1] && aboutNoSepMatch[1].trim().length >= 2) {
      out = aboutNoSepMatch[1].trim();
    }

    if (out === prev) break;
  }

  return out.length >= 2 ? out : '';
}

function normalizeStandaloneCompanyName(rawTitle: string, websiteUrl: string): string {
  const clean = stripWebPageCompanyPrefixes(rawTitle);
  const genericPageTitle =
    /^(?:home|welcome|contact(?:\s+us|\s+details|\s+info(?:rmation)?)?|about(?:\s+us)?|our\s+team|meet\s+the\s+team|the\s+team|team|reach\s+us|get\s+in\s+touch|enquiries|inquiries|leadership|management|staff|index|main)$/i;
  if (
    !clean ||
    clean.length > 55 ||
    genericPageTitle.test(clean) ||
    isListicleOrDirectoryPage(clean)
  ) {
    return formatCompanyNameFromDomain(websiteUrl) || normalizeDomain(websiteUrl) || clean;
  }
  return clean;
}

function cleanExtractedCompanyLabel(raw: string): string {
  const stripped = String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\s*(?:\d{1,3}[.)]\s*|[-•*·]+\s*)/, '')
    .replace(/^(?:company|organization|organisation|agency|employer|firm|name)\s*[:\-–]\s*/i, '')
    .replace(/\s*(?:email|e-mail|mail|contact(?:\s+email)?|website|apply|hr|careers?)\s*[:\-–]?\s*$/i, '')
    .trim()
    .replace(/[:\-–|,/]+$/, '')
    .trim();

  const label = stripWebPageCompanyPrefixes(stripped);
  if (!label || label.length < 2 || label.length > 65) return '';
  if (/@/.test(label) || /^https?:\/\//i.test(label) || /^\+?\d[\d\s\-()]{5,}$/.test(label)) {
    return '';
  }
  if (/^(?:email|e-mail|contact(?:\s+us)?|website|home|about(?:\s+us)?|careers?|jobs?|hr|info|phone|tel|address|apply(?:\s+now)?|unknown|n\/a|none)$/i.test(label)) {
    return '';
  }
  if (isListicleOrDirectoryPage(label)) return '';
  return label;
}

function decodeHtmlEmailsInline(rawHtml: string): string {
  let out = String(rawHtml || '');
  out = out.replace(
    /<(?:a|span)\b[^>]*data-cfemail=["']([0-9a-fA-F]+)["'][^>]*>[\s\S]*?<\/(?:a|span)>/gi,
    (_m, hex) => decodeCloudflareEmail(hex) || ' ',
  );
  out = out.replace(/\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]+)/gi, (_m, hex) => {
    return decodeCloudflareEmail(hex) || ' ';
  });
  return out
    .replace(/&#64;|&#x40;/gi, '@')
    .replace(/&#46;|&#x2e;/gi, '.')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ');
}

export function extractDirectoryLeadsFromHtml(
  rawHtml: string,
  pageUrl: string,
  defaultLocation?: string,
): Array<{ companyName: string; contactEmail: string; websiteUrl: string; location?: string }> {
  if (!rawHtml) return [];
  const html = decodeHtmlEmailsInline(rawHtml)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');

  const results: Array<{
    companyName: string;
    contactEmail: string;
    websiteUrl: string;
    location?: string;
  }> = [];
  const seenEmails = new Set<string>();
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g;

  const pushLead = (rawLabel: string, rawEmail: string, hasStructuredLabel = true) => {
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!isValidBusinessLeadEmail(email) || seenEmails.has(email)) return;
    const emailDomain = email.split('@')[1] || '';
    const isWebmail = FREE_WEBMAIL_DOMAINS.has(emailDomain);

    let companyName = hasStructuredLabel ? cleanExtractedCompanyLabel(rawLabel) : '';
    if (!companyName) {
      if (isWebmail) return;
      companyName = formatCompanyNameFromDomain(emailDomain);
    }
    if (!companyName) return;

    seenEmails.add(email);
    const websiteUrl = !isWebmail && emailDomain ? `https://${emailDomain}` : pageUrl;
    results.push({
      companyName,
      contactEmail: email,
      websiteUrl,
      location: defaultLocation,
    });
  };

  // 1. HTML table rows: pair non-email cell(s) with email cell
  for (const rowMatch of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowHtml = rowMatch[1] || '';
    const cells = Array.from(rowHtml.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)).map((c) =>
      (c[1] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    );
    if (cells.length === 0) continue;
    const rowEmails = Array.from(rowHtml.matchAll(emailRegex)).map((m) => m[0]);
    if (rowEmails.length === 0) continue;
    const nonEmailCells = cells.filter((c) => c && !/@/.test(c));
    const candidateLabel = nonEmailCells[0] || '';
    for (const em of rowEmails) {
      pushLead(candidateLabel, em, true);
    }
  }

  // 2. HTML list items: <li><strong>Company</strong>: email</li> or <li>Company - email</li>
  for (const liMatch of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const liHtml = liMatch[1] || '';
    const emailsInLi = Array.from(liHtml.matchAll(emailRegex)).map((m) => m[0]);
    if (emailsInLi.length === 0) continue;
    const boldMatch = liHtml.match(/<(?:strong|b|h[1-6]|a)\b[^>]*>([\s\S]*?)<\/(?:strong|b|h[1-6]|a)>/i);
    const boldText = boldMatch ? boldMatch[1]!.replace(/<[^>]+>/g, ' ').trim() : '';
    const liPlain = liHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const beforeEmail = liPlain.split(emailsInLi[0]!)[0] || '';
    const hasBoldLabel = Boolean(boldText && !/@/.test(boldText) && cleanExtractedCompanyLabel(boldText));
    const hasDelimitedLabel = /[:\-–—|]\s*$/.test(beforeEmail);
    const candidateLabel = hasBoldLabel ? boldText : beforeEmail;
    for (const em of emailsInLi) {
      pushLead(candidateLabel, em, hasBoldLabel || hasDelimitedLabel);
    }
  }

  // 3. Heading/Bold blocks followed shortly by an email
  const headingRe = /<(?:h[1-6]|strong|b)\b[^>]*>([\s\S]*?)<\/(?:h[1-6]|strong|b)>/gi;
  for (const hMatch of html.matchAll(headingRe)) {
    const rawHeading = (hMatch[1] || '').replace(/<[^>]+>/g, ' ').trim();
    const label = cleanExtractedCompanyLabel(rawHeading);
    if (!label) continue;
    const startIdx = (hMatch.index || 0) + hMatch[0].length;
    const sliceAfter = html.slice(startIdx, startIdx + 500).split(/<(?:h[1-6]|strong|b)\b/i)[0] || '';
    const emailsAfter = Array.from(
      sliceAfter.replace(/<[^>]+>/g, ' ').matchAll(emailRegex),
    ).map((m) => m[0]);
    if (emailsAfter.length > 0 && emailsAfter.length <= 2) {
      pushLead(label, emailsAfter[0]!, true);
    }
  }

  // 4. Plain-text line pairs (e.g. "1. Kipps Employment Agency - info@kipps.co.zw")
  const blockText = html
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  for (const rawLine of blockText.split(/\n+/)) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line || line.length > 220) continue;
    const emMatch = line.match(emailRegex);
    if (!emMatch) continue;
    const email = emMatch[0]!;
    const beforeEmail = line.split(email)[0] || '';
    const hasDelimitedLabel = /[:\-–—|]\s*$/.test(beforeEmail);
    pushLead(beforeEmail, email, hasDelimitedLabel);
  }

  return results;
}

function todayYmd(): string {
  return new Date().toISOString().slice(0, 10);
}

const STALE_PUBLIC_WEB_REGEX = /https?:\/\/nexoraai\.empiredigitals\.org/gi;

export function getPublicWebBaseUrl(): string {
  return (
    process.env.PUBLIC_WEB_URL ||
    process.env.PUBLIC_WEB_APP_URL ||
    process.env.PUBLIC_APP_URL ||
    'https://nexora.empirelabs.digital'
  ).replace(/\/+$/, '');
}

function makeSalesRoomSlug(companyName: string): string {
  const base =
    String(companyName || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'sales';
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${base}-${suffix}`;
}

function extractDocxTextFromBuffer(buf: Buffer): string {
  try {
    let offset = 0;
    while (offset + 30 < buf.length) {
      if (buf.readUInt32LE(offset) !== 0x04034b50) {
        offset += 1;
        continue;
      }
      const method = buf.readUInt16LE(offset + 8);
      const compSize = buf.readUInt32LE(offset + 18);
      const nameLen = buf.readUInt16LE(offset + 26);
      const extraLen = buf.readUInt16LE(offset + 28);
      const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
      const dataStart = offset + 30 + nameLen + extraLen;
      if (name === 'word/document.xml' && compSize > 0 && dataStart + compSize <= buf.length) {
        const compData = buf.subarray(dataStart, dataStart + compSize);
        const xmlBuf = method === 8 ? zlib.inflateRawSync(compData) : compData;
        return xmlBuf
          .toString('utf8')
          .replace(/<\/w:p>/g, '\n')
          .replace(/<[^>]+>/g, ' ')
          .replace(/[ \t]+/g, ' ')
          .replace(/\n\s+/g, '\n')
          .trim()
          .slice(0, 18000);
      }
      offset = dataStart + Math.max(1, compSize);
    }
  } catch {
    // ignore invalid docx
  }
  return '';
}

function renderTemplate(text: string, vars: Record<string, string>): string {
  let out = String(text || '');
  for (const [k, v] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, 'gi'), v);
  }
  const safeGreeting = vars.leadName || formatLeadGreetingName(undefined, vars.leadCompany);
  out = out.replace(/\b(?:Dear|Hi|Hello)\s+there\s*,/gi, `Hi ${safeGreeting},`);
  return out;
}

function enforceSinglePreSignatureLink(
  body: string,
  effectiveLink?: string,
  repLabel?: string,
): { body: string; modified: boolean } {
  let out = String(body || '').trim();
  const original = out;
  const link = String(effectiveLink || '').trim();
  const hasHttpLink = /^https?:\/\//i.test(link);

  // Strip duplicate CTA / URL blocks appended after signature
  const sigRe = /\n\s*(?:Best(?:\s+regards|\s+wishes)?|Warm\s+regards|Kind\s+regards|Regards|Sincerely|Cheers)\s*,/i;
  const sigMatch = sigRe.exec(out);
  if (sigMatch && sigMatch.index !== undefined) {
    const beforeSig = out.slice(0, sigMatch.index).trimEnd();
    const afterSig = out.slice(sigMatch.index);
    const cleanedAfter = afterSig
      .split(/\n{2,}/)
      .filter((para, idx) => idx === 0 || !/https?:\/\/|\bspeak\s+live\b|\bmeeting\s+link\b/i.test(para))
      .join('\n\n')
      .trim();
    out = `${beforeSig}\n\n${cleanedAfter}`.trim();
  }

  // Deduplicate exact URL if it still appears more than once
  if (hasHttpLink && out.split(link).length - 1 > 1) {
    let seenFirst = false;
    out = out
      .split('\n')
      .filter((line) => {
        if (!line.includes(link)) return true;
        if (!seenFirst) {
          seenFirst = true;
          return true;
        }
        return false;
      })
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // Ensure the URL wasn't lost when stripping post-signature links
  if (hasHttpLink && !out.includes(link)) {
    const ctaLine = repLabel
      ? `If you'd like to explore how it works right away, you can speak live with our AI representative (${repLabel}'s AI Twin) here:\n${link}`
      : `You can explore more and connect directly here:\n${link}`;
    const postSigMatch = sigRe.exec(out);
    if (postSigMatch && postSigMatch.index !== undefined) {
      out = `${out.slice(0, postSigMatch.index).trimEnd()}\n\n${ctaLine}\n\n${out.slice(postSigMatch.index).trimStart()}`;
    } else {
      out = `${out}\n\n${ctaLine}`;
    }
  }

  return { body: out, modified: out !== original };
}

function plainTextToHtml(text: string): string {
  const escaped = String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const paragraphs = escaped
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 12px 0;line-height:1.55;">${p.replace(/\n/g, '<br/>')}</p>`)
    .join('');
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:14px;color:#0f172a;max-width:640px;">${paragraphs}</div>`;
}

export function classifyLeadReplyIntent(
  subject: string,
  body: string,
): 'BOUNCED' | 'AUTO_REPLY' | 'OPT_OUT' | 'MEETING_REQUEST' | 'INTERESTED' | 'QUESTION' {
  const combined = `${subject}\n${body}`.trim();
  if (
    /(?:delivery\s+status\s+notification|undeliverable|undelivered\s+mail|mail\s+delivery\s+failed|returned\s+mail|failure\s+notice|address\s+not\s+found|user\s+unknown|does\s+not\s+exist|550\s+5\.[014]\.\d|55[0234]\s|mailbox\s+unavailable|recipient\s+address\s+rejected|could\s+not\s+be\s+delivered|permanent\s+error|diagnostic-code:|final-recipient:|action:\s*failed|mailer-daemon|\[bounced)/i.test(
      combined,
    )
  ) {
    return 'BOUNCED';
  }
  if (
    /(?:\bauto[- ]?repl(?:y|ied)\b|\bautomatic\s+reply\b|\bautomated\s+response\b|\bauto[- ]?responder\b|\bout\s+of\s+(?:the\s+)?office\b|\booo\b|\baway\s+from\s+(?:the\s+)?office\b|\bon\s+(?:annual\s+)?leave\b|thank\s+you\s+for\s+(?:contacting|reaching\s+out|your\s+(?:email|message|enquiry|inquiry))|we\s+(?:have\s+)?received\s+your\s+(?:email|message|enquiry|inquiry|submission|request)|your\s+(?:ticket|request|case|enquiry|inquiry)\s+(?:has\s+been\s+|was\s+)?(?:received|logged|created)|(?:ticket|case|reference)\s*(?:#|id|no\.?)\s*[:#-]?\s*[a-z0-9-]+|do\s+not\s+reply\s+to\s+this\s+(?:automated\s+)?(?:email|message)|\bauto[- ]?generated\b)/i.test(
      combined,
    )
  ) {
    return 'AUTO_REPLY';
  }
  if (
    /\b(?:unsubscribe|stop|remove\s+me|not\s+interested|do\s+not\s+contact|opt[\s-]?out|no\s+thanks|take\s+me\s+off)\b/i.test(
      combined,
    )
  ) {
    return 'OPT_OUT';
  }
  if (
    /\b(?:book|schedule|calendar|calendly|slot|call\s+me|let'?s\s+(?:meet|chat|talk)|zoom|google\s+meet|teams|available\s+(?:on|next|tomorrow|this\s+week)|what\s+time)\b/i.test(
      combined,
    )
  ) {
    return 'MEETING_REQUEST';
  }
  if (
    /\b(?:interested|send\s+(?:more|info|pricing|proposal|quote|deck|brochure)|tell\s+me\s+more|sounds\s+(?:good|great|relevant)|pricing|how\s+much|rates|quote)\b/i.test(
      combined,
    )
  ) {
    return 'INTERESTED';
  }
  return 'QUESTION';
}

export class BusinessGrowthService {
  private repository: NexoraRepository | null = null;
  private whatsappService: WhatsAppService | null = null;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private testHooks: BusinessGrowthTestHooks = {};

  public bindServices(params: {
    repository?: NexoraRepository;
    whatsappService?: WhatsAppService;
  }): void {
    if (params.repository) this.repository = params.repository;
    if (params.whatsappService) this.whatsappService = params.whatsappService;
  }

  public setTestHooks(hooks: BusinessGrowthTestHooks): void {
    this.testHooks = { ...hooks };
  }

  public clearTestHooks(): void {
    this.testHooks = {};
  }

  /**
   * Starts the autonomous B2B Sales & Marketing scheduler (15-min tick in production):
   * daily SerpAPI lead discovery, Day-3/Day-7 follow-ups, Zoho/IMAP auto-replies, and daily Boss Reports.
   */
  public startScheduler(): void {
    if (this.schedulerTimer || process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    this.schedulerTimer = setInterval(() => {
      void runExclusiveScheduledJob('business-growth-tick', 14 * 60 * 1000, () =>
        this.runAutonomousTick(),
      );
    }, 15 * 60 * 1000);
    logger.info('Nexora Business Growth AI Sales & Marketing scheduler started (15-min tick)');
  }

  public stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  public async runAutonomousTick(now = new Date()): Promise<void> {
    await businessGrowthStore.ensureFresh(60_000);
    const active = businessGrowthStore.listCampaigns().filter((c) => c.status === 'ACTIVE');
    const today = todayYmd();
    const currentHour = now.getHours();

    for (const campaign of active) {
      try {
        if (campaign.lastDiscoveryDate !== today) {
          await this.discoverLeadsForCampaign(campaign.id, {
            limit: campaign.dailyLimit,
            autoDispatch: campaign.outreachMode === 'AUTO_SEND',
          });
          const refreshed = businessGrowthStore.getCampaign(campaign.id);
          if (refreshed) {
            refreshed.lastDiscoveryDate = today;
            businessGrowthStore.saveCampaign(refreshed);
          }
        }

        if (campaign.outreachMode === 'AUTO_SEND') {
          await this.runFollowUpSweep(campaign.id);
        }

        await this.pollInboxAndAutoReply(campaign.id);

        if (
          campaign.ownerWhatsApp &&
          campaign.lastReportDate !== today &&
          currentHour >= campaign.reportHourLocal
        ) {
          await this.sendDailyWhatsAppReport(campaign.id);
        }
      } catch (err) {
        logger.warn({ err, campaignId: campaign.id }, 'Autonomous growth campaign cycle failed');
      }
    }
  }

  public async listCampaigns(userUid?: string): Promise<BusinessGrowthCampaign[]> {
    await businessGrowthStore.ensureFresh();
    const list = businessGrowthStore.listCampaigns(userUid);
    for (const c of list) {
      this.ensureSalesRoomUrls(c);
    }
    return list;
  }

  public async getCampaign(campaignId: string): Promise<BusinessGrowthCampaign | undefined> {
    await businessGrowthStore.ensureFresh();
    const c = businessGrowthStore.getCampaign(campaignId);
    if (c) this.ensureSalesRoomUrls(c);
    return c;
  }

  private ensureSalesRoomUrls(campaign: BusinessGrowthCampaign): void {
    let changed = false;
    if (!campaign.salesRoomSlug) {
      campaign.salesRoomSlug = makeSalesRoomSlug(campaign.companyName);
      changed = true;
    }
    const baseUrl = getPublicWebBaseUrl();
    const expectedUrl = `${baseUrl}/sales-room/${campaign.salesRoomSlug}`;
    if (!campaign.salesRoomUrl || /nexoraai\.empiredigitals\.org/i.test(campaign.salesRoomUrl)) {
      campaign.salesRoomUrl = expectedUrl;
      changed = true;
    }
    if (campaign.outreachKit) {
      for (const tpl of campaign.outreachKit.emailSequence || []) {
        if (tpl.body && STALE_PUBLIC_WEB_REGEX.test(tpl.body)) {
          tpl.body = tpl.body.replace(STALE_PUBLIC_WEB_REGEX, baseUrl);
          changed = true;
        }
      }
      for (const faq of campaign.outreachKit.faqRules || []) {
        if (faq.approvedAnswer && STALE_PUBLIC_WEB_REGEX.test(faq.approvedAnswer)) {
          faq.approvedAnswer = faq.approvedAnswer.replace(STALE_PUBLIC_WEB_REGEX, baseUrl);
          changed = true;
        }
      }
      if (
        campaign.outreachKit.brochurePdf?.downloadUrl &&
        STALE_PUBLIC_WEB_REGEX.test(campaign.outreachKit.brochurePdf.downloadUrl)
      ) {
        campaign.outreachKit.brochurePdf.downloadUrl =
          campaign.outreachKit.brochurePdf.downloadUrl.replace(STALE_PUBLIC_WEB_REGEX, baseUrl);
        changed = true;
      }
    }
    if (typeof campaign.representativeTwinEnabled !== 'boolean') {
      campaign.representativeTwinEnabled = Boolean(campaign.representativeFaceId);
      changed = true;
    }
    if (changed) {
      businessGrowthStore.saveCampaign(campaign);
    }
  }

  public getEffectiveMeetingLink(campaign: BusinessGrowthCampaign): string | undefined {
    if (campaign.representativeTwinEnabled && campaign.salesRoomUrl) {
      return campaign.salesRoomUrl;
    }
    return campaign.bookingLink;
  }

  public async listLeads(campaignId: string): Promise<BusinessGrowthLead[]> {
    await businessGrowthStore.ensureFresh();
    const baseUrl = getPublicWebBaseUrl();
    const leads = businessGrowthStore.listLeads(campaignId);
    for (const lead of leads) {
      if (
        lead.status === 'PENDING_REVIEW' &&
        lead.draftBody &&
        STALE_PUBLIC_WEB_REGEX.test(lead.draftBody)
      ) {
        lead.draftBody = lead.draftBody.replace(STALE_PUBLIC_WEB_REGEX, baseUrl);
        businessGrowthStore.saveLead(lead);
      }
    }
    return leads;
  }

  public async createCampaignAndBuildKit(
    input: CreateCampaignInput,
    onProgress?: (update: { step: number; phase: string; detail: string; percent: number }) => void,
  ): Promise<BusinessGrowthCampaign> {
    await businessGrowthStore.ensureFresh();

    onProgress?.({
      step: 0,
      phase: 'Analyzing Company & Website',
      detail: input.websiteUrl?.trim()
        ? `Reading ${input.websiteUrl.trim()} and extracting your services...`
        : 'Processing your company profile and target audience...',
      percent: 15,
    });

    const extractedParts: string[] = [];
    if (input.companyProfileText?.trim()) {
      extractedParts.push(input.companyProfileText.trim());
    }

    if (input.uploadedFile?.contentBase64) {
      const uploadedText = await this.extractUploadedProfileText(input.uploadedFile);
      if (uploadedText) extractedParts.push(`Uploaded Company Profile:\n${uploadedText}`);
    }

    if (input.websiteUrl?.trim()) {
      const siteSummary = await this.scrapeWebsiteKnowledge(input.websiteUrl.trim());
      if (siteSummary) extractedParts.push(`Website Summary:\n${siteSummary}`);
    }

    const knowledgeText =
      extractedParts.join('\n\n').slice(0, 18000) ||
      `${input.companyName} serves ${input.targetCustomer}${input.targetRegion ? ` in ${input.targetRegion}` : ''}.`;

    const nowIso = new Date().toISOString();
    const salesRoomSlug = makeSalesRoomSlug(input.companyName);
    const salesRoomUrl = `${getPublicWebBaseUrl()}/sales-room/${salesRoomSlug}`;
    const representativeTwinEnabled =
      input.representativeTwinEnabled ?? Boolean(input.representativeFaceId?.trim());
    const representativeMaxMinutesPerCall = Math.max(
      1,
      Math.min(30, Math.round(input.representativeMaxMinutesPerCall ?? 5)),
    );

    const campaign: BusinessGrowthCampaign = {
      id: `bgc-${crypto.randomUUID().slice(0, 10)}`,
      userUid: input.userUid || 'guest-user',
      ownerName: input.ownerName.trim() || input.companyName.trim(),
      ownerEmail: input.ownerEmail.trim(),
      ownerWhatsApp: input.ownerWhatsApp?.trim() || undefined,
      companyName: input.companyName.trim(),
      websiteUrl: input.websiteUrl?.trim() || undefined,
      uploadedProfileFileName: input.uploadedFile?.fileName,
      companyKnowledgeText: knowledgeText,
      targetCustomer: input.targetCustomer.trim(),
      targetRegion: input.targetRegion?.trim() || undefined,
      bookingLink: input.bookingLink?.trim() || undefined,
      salesRoomSlug,
      salesRoomUrl,
      representativeTwinEnabled,
      representativeFaceId: input.representativeFaceId?.trim() || undefined,
      representativeFaceName: input.representativeFaceName?.trim() || undefined,
      representativeFaceThumbnailUrl: input.representativeFaceThumbnailUrl?.trim() || undefined,
      representativeVoiceId: input.representativeVoiceId?.trim() || undefined,
      representativeVoiceName: input.representativeVoiceName?.trim() || undefined,
      representativeMaxMinutesPerCall,
      outreachMode: input.outreachMode ?? 'REVIEW_BEFORE_SEND',
      autoReplyMode: input.autoReplyMode ?? 'DRAFT_FOR_APPROVAL',
      dailyLimit: Math.max(1, Math.min(50, Math.round(input.dailyLimit ?? 10))),
      status: input.status ?? 'ACTIVE',
      reportHourLocal: Math.max(0, Math.min(23, Math.round(input.reportHourLocal ?? 18))),
      stats: emptyCampaignStats(),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    campaign.outreachKit = await this.buildOutreachKit(campaign, onProgress);

    onProgress?.({
      step: 3,
      phase: 'Saving Campaign & AI Twin Sales Room',
      detail: `Syncing "${campaign.companyName}" and Live Sales Room (${campaign.salesRoomSlug}) to Firestore...`,
      percent: 94,
    });
    const saved = await businessGrowthStore.saveCampaignAndFlush(campaign);
    onProgress?.({
      step: 4,
      phase: 'Campaign Ready',
      detail: `"${campaign.companyName}" is live and ready to discover leads.`,
      percent: 100,
    });
    return saved;
  }

  public async rebuildOutreachKit(campaignId: string): Promise<BusinessGrowthCampaign> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);
    campaign.outreachKit = await this.buildOutreachKit(campaign);
    const saved = businessGrowthStore.saveCampaign(campaign);

    // Refresh pending review lead drafts so regenerated copy + updated sender name apply immediately
    const introTpl = campaign.outreachKit.emailSequence[0];
    if (introTpl) {
      const effectiveLink =
        this.getEffectiveMeetingLink(campaign) || 'reply directly to schedule';
      const displaySenderCompany = normalizeCompanyAcronymCasing(campaign.companyName);
      for (const lead of businessGrowthStore.listLeads(campaignId)) {
        if (lead.status !== 'PENDING_REVIEW') continue;
        const cleanLeadLoc = sanitizeSingleLeadLocation(lead.location);
        const cleanLeadCompany =
          normalizeStandaloneCompanyName(lead.companyName, lead.websiteUrl || '') ||
          lead.companyName;
        const vars = {
          leadCompany: cleanLeadCompany || 'your team',
          leadName: formatLeadGreetingName(lead.contactName, cleanLeadCompany),
          leadLocation: cleanLeadLoc,
          leadMarket: cleanLeadLoc,
          leadLocationPhrase: cleanLeadLoc ? ` in ${cleanLeadLoc}` : '',
          senderName: campaign.ownerName,
          companyName: displaySenderCompany,
          bookingLink: effectiveLink,
          meetingLink: effectiveLink,
        };
        const rawSubject = renderTemplate(introTpl.subject, vars);
        const rawBody = renderTemplate(introTpl.body, vars);
        const qa = await this.evaluateAndPolishLeadDraft(
          campaign,
          {
            companyName: cleanLeadCompany,
            websiteUrl: lead.websiteUrl,
            contactEmail: lead.contactEmail,
            contactName: lead.contactName,
            location: cleanLeadLoc,
            snippet: lead.snippet,
          },
          rawSubject,
          rawBody,
        );
        const nowIso = new Date().toISOString();
        lead.companyName = qa.companyName;
        lead.draftSubject = qa.subject;
        lead.draftBody = qa.body;
        lead.qaScore = qa.qualityScore;
        lead.qaReviewedAt = nowIso;
        lead.qaNotes = qa.issuesFixed;
        if (!qa.approved) {
          lead.status = 'SKIPPED';
        }
        lead.updatedAt = nowIso;
        businessGrowthStore.saveLead(lead);
      }
    }

    return saved;
  }

  public async updateCampaign(
    campaignId: string,
    patch: Partial<
      Pick<
        BusinessGrowthCampaign,
        | 'status'
        | 'outreachMode'
        | 'autoReplyMode'
        | 'dailyLimit'
        | 'bookingLink'
        | 'ownerName'
        | 'ownerWhatsApp'
        | 'companyKnowledgeText'
        | 'targetCustomer'
        | 'targetRegion'
        | 'reportHourLocal'
        | 'representativeTwinEnabled'
        | 'representativeFaceId'
        | 'representativeFaceName'
        | 'representativeFaceThumbnailUrl'
        | 'representativeVoiceId'
        | 'representativeVoiceName'
        | 'representativeMaxMinutesPerCall'
      >
    > & {
      appendContext?: string;
      regenerateKit?: boolean;
      emailSequence?: OutreachEmailTemplate[];
      faqRules?: FaqGuardrailRule[];
      doNotPromiseRules?: string[];
    },
  ): Promise<BusinessGrowthCampaign> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);

    this.ensureSalesRoomUrls(campaign);

    const prevOwnerName = campaign.ownerName;
    const prevTargetCustomer = campaign.targetCustomer;
    const prevTargetRegion = campaign.targetRegion;
    const prevKnowledgeText = campaign.companyKnowledgeText;

    if (patch.status) campaign.status = patch.status;
    if (patch.outreachMode) campaign.outreachMode = patch.outreachMode;
    if (patch.autoReplyMode) campaign.autoReplyMode = patch.autoReplyMode;
    if (typeof patch.dailyLimit === 'number') {
      campaign.dailyLimit = Math.max(1, Math.min(50, Math.round(patch.dailyLimit)));
    }
    if (patch.bookingLink !== undefined) campaign.bookingLink = patch.bookingLink.trim() || undefined;
    if (patch.ownerName !== undefined && patch.ownerName.trim()) {
      campaign.ownerName = patch.ownerName.trim();
    }
    if (patch.ownerWhatsApp !== undefined) {
      campaign.ownerWhatsApp = patch.ownerWhatsApp.trim() || undefined;
    }
    if (patch.companyKnowledgeText !== undefined && patch.companyKnowledgeText.trim()) {
      campaign.companyKnowledgeText = patch.companyKnowledgeText.trim().slice(0, 18000);
    }
    if (patch.appendContext !== undefined && patch.appendContext.trim()) {
      const extra = patch.appendContext.trim();
      const base = campaign.companyKnowledgeText?.trim() || '';
      campaign.companyKnowledgeText = (
        base ? `${base}\n\nAdditional Context:\n${extra}` : extra
      ).slice(0, 18000);
    }
    if (patch.targetCustomer !== undefined && patch.targetCustomer.trim()) {
      campaign.targetCustomer = patch.targetCustomer.trim();
    }
    if (patch.targetRegion !== undefined) {
      campaign.targetRegion = patch.targetRegion.trim() || undefined;
    }
    if (typeof patch.reportHourLocal === 'number') {
      campaign.reportHourLocal = Math.max(0, Math.min(23, Math.round(patch.reportHourLocal)));
    }
    if (typeof patch.representativeTwinEnabled === 'boolean') {
      campaign.representativeTwinEnabled = patch.representativeTwinEnabled;
    }
    if (patch.representativeFaceId !== undefined) {
      campaign.representativeFaceId = patch.representativeFaceId.trim() || undefined;
    }
    if (patch.representativeFaceName !== undefined) {
      campaign.representativeFaceName = patch.representativeFaceName.trim() || undefined;
    }
    if (patch.representativeFaceThumbnailUrl !== undefined) {
      campaign.representativeFaceThumbnailUrl =
        patch.representativeFaceThumbnailUrl.trim() || undefined;
    }
    if (patch.representativeVoiceId !== undefined) {
      campaign.representativeVoiceId = patch.representativeVoiceId.trim() || undefined;
    }
    if (patch.representativeVoiceName !== undefined) {
      campaign.representativeVoiceName = patch.representativeVoiceName.trim() || undefined;
    }
    if (typeof patch.representativeMaxMinutesPerCall === 'number') {
      campaign.representativeMaxMinutesPerCall = Math.max(
        1,
        Math.min(30, Math.round(patch.representativeMaxMinutesPerCall)),
      );
    }
    if (campaign.outreachKit) {
      if (Array.isArray(patch.emailSequence) && patch.emailSequence.length > 0) {
        campaign.outreachKit.emailSequence = patch.emailSequence.slice(0, 3);
      }
      if (Array.isArray(patch.faqRules)) {
        campaign.outreachKit.faqRules = patch.faqRules.slice(0, 12);
      }
      if (Array.isArray(patch.doNotPromiseRules)) {
        campaign.outreachKit.doNotPromiseRules = patch.doNotPromiseRules.filter(Boolean).slice(0, 12);
      }
    }

    const saved = businessGrowthStore.saveCampaign(campaign);
    const shouldAutoRebuild =
      Boolean(campaign.outreachKit) &&
      !(Array.isArray(patch.emailSequence) && patch.emailSequence.length > 0) &&
      (Boolean(patch.regenerateKit) ||
        saved.ownerName !== prevOwnerName ||
        saved.targetCustomer !== prevTargetCustomer ||
        saved.targetRegion !== prevTargetRegion ||
        saved.companyKnowledgeText !== prevKnowledgeText);
    if (shouldAutoRebuild) {
      return await this.rebuildOutreachKit(saved.id);
    }
    return saved;
  }

  private async extractUploadedProfileText(file: {
    fileName: string;
    mimeType: string;
    contentBase64: string;
  }): Promise<string> {
    try {
      const buf = Buffer.from(file.contentBase64, 'base64');
      if (!buf.length) return '';
      const lower = `${file.fileName} ${file.mimeType}`.toLowerCase();
      if (lower.includes('pdf')) {
        const parsed = await pdfParse(buf);
        return (parsed.text || '').replace(/\s+\n/g, '\n').trim().slice(0, 16000);
      }
      if (lower.includes('docx') || lower.includes('wordprocessingml')) {
        const docx = extractDocxTextFromBuffer(buf);
        if (docx) return docx;
      }
      return buf.toString('utf8').replace(/\0/g, '').trim().slice(0, 16000);
    } catch {
      return '';
    }
  }

  private extractHeadMetadata(html: string): string {
    const parts: string[] = [];
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch?.[1]) parts.push(`Title: ${titleMatch[1].replace(/\s+/g, ' ').trim()}`);

    const metaDesc =
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i)?.[1] ||
      html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1];
    if (metaDesc) parts.push(`Description: ${metaDesc.trim()}`);

    const keywords = html.match(/<meta[^>]+name=["']keywords["'][^>]+content=["']([^"']+)["']/i)?.[1];
    if (keywords) parts.push(`Keywords: ${keywords.trim()}`);

    const ldMatches = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
    for (const m of ldMatches.slice(0, 3)) {
      const rawJson = (m[1] || '').trim();
      if (rawJson) parts.push(`Structured Data: ${rawJson.slice(0, 1500)}`);
    }
    return parts.join('\n');
  }

  private async scrapeWebsiteKnowledge(websiteUrl: string): Promise<string> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return '';
    try {
      const home = await fetchHtmlQuick(websiteUrl, 5000);
      let homeHtml = home?.html || '';
      let resolvedUrl = home?.finalUrl || websiteUrl;
      const headMeta = homeHtml ? this.extractHeadMetadata(homeHtml) : '';

      if (!homeHtml || looksLikeSpaShell(homeHtml)) {
        const rendered = await renderSpaPageHtml(resolvedUrl, 8500).catch(() => null);
        if (rendered?.html) {
          homeHtml = rendered.html;
          resolvedUrl = rendered.finalUrl || resolvedUrl;
        }
      }

      if (!homeHtml) return headMeta;
      const baseText = stripHtml(homeHtml).slice(0, 5000);
      const origin = new URL(resolvedUrl).origin;
      const about = await fetchHtmlQuick(`${origin}/about`, 3500).catch(() => null);
      const aboutText =
        about?.html && !looksLikeSpaShell(about.html)
          ? stripHtml(about.html).slice(0, 2500)
          : '';
      return [headMeta, baseText, aboutText].filter(Boolean).join('\n\n').slice(0, 7500);
    } catch {
      return '';
    }
  }

  public async analyzeWebsiteForAutofill(rawUrl: string): Promise<{
    websiteUrl: string;
    companyName: string;
    targetCustomer: string;
    targetRegion: string;
    whatWeSell: string;
    pricingSummary: string;
    proofPoints: string;
  }> {
    const trimmed = rawUrl.trim();
    const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let hostLabel = 'Your Company';
    try {
      const u = new URL(normalizedUrl);
      const cleanHost = u.hostname.replace(/^www\./i, '').split('.')[0] || 'Company';
      hostLabel = cleanHost.charAt(0).toUpperCase() + cleanHost.slice(1);
    } catch {
      // keep fallback
    }

    const scraped = await this.scrapeWebsiteKnowledge(normalizedUrl);
    if (scraped) {
      const promptText = [
        'Extract a complete, crisp B2B campaign setup from this rendered company website text.',
        'Return strict JSON with ALL 6 keys populated cleanly:',
        '- companyName: exact brand/company name (string)',
        '- targetCustomer: 2-5 concise keywords for ideal B2B partners/buyers/clients (e.g. "Nightclubs, event venues, DJs & music promoters")',
        '- targetRegion: city/country or Global (e.g. "South Africa / Global")',
        '- whatWeSell: 2 clear sentences describing the product/service, key features, and value proposition (NO raw "Title:", "Keywords:", or JSON syntax)',
        '- pricingSummary: pricing model or free/paid tiers found on the site (e.g. "Free to join with in-app track bidding & creator monetization")',
        '- proofPoints: concrete traction/stats/platforms found on the site (e.g. "10K+ Active Users, 500+ Partner Clubs, 24/7 Streaming, iOS & Android apps")',
        `Website URL: ${normalizedUrl}`,
        `Rendered website content:\n${scraped.slice(0, 6500)}`,
      ].join('\n\n');

      const ai = (await callOpenClawJson(
        promptText,
        'grow-business-autofill',
        'Output ONLY a single valid JSON object with keys: companyName, targetCustomer, targetRegion, whatWeSell, pricingSummary, proofPoints.',
        25000,
      ).catch(() => null)) as {
        companyName?: string;
        targetCustomer?: string;
        targetRegion?: string;
        whatWeSell?: string;
        pricingSummary?: string;
        proofPoints?: string;
      } | null;

      if (ai && (ai.companyName || ai.whatWeSell)) {
        return {
          websiteUrl: normalizedUrl,
          companyName: String(ai.companyName || hostLabel).trim(),
          targetCustomer: String(ai.targetCustomer || 'B2B decision makers & growing companies').trim(),
          targetRegion: String(ai.targetRegion || 'Global').trim(),
          whatWeSell: String(ai.whatWeSell || '').trim(),
          pricingSummary: String(ai.pricingSummary || '').trim(),
          proofPoints: String(ai.proofPoints || '').trim(),
        };
      }

      // Clean deterministic fallback (never dump raw "Title: ... Keywords: ..." metadata)
      const descLine = scraped.match(/^Description:\s*(.+)$/m)?.[1]?.trim() || '';
      const cleanBody = scraped
        .replace(/^Title:.*$/gm, '')
        .replace(/^Description:.*$/gm, '')
        .replace(/^Keywords:.*$/gm, '')
        .replace(/^Structured Data:.*$/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
      const whatWeSellFallback = [descLine, cleanBody.slice(0, 260)]
        .filter(Boolean)
        .join(' ')
        .trim()
        .slice(0, 420);

      const proofMatches =
        cleanBody.match(/\b\d+[KMB+]?\+?\s+(?:Active\s+)?[A-Za-z][A-Za-z\s]{2,24}/g)?.slice(0, 4) || [];
      const pricingMatch =
        cleanBody.match(/(?:free to join|starting (?:at|from) [^.;]+|\$\d+[^.;]{0,40}|R\s?\d+[^.;]{0,40}|bid(?:ding)? system[^.;]{0,50})/i)?.[0] ||
        (/free/i.test(descLine) ? 'Free to join with creator/business monetization' : '');

      return {
        websiteUrl: normalizedUrl,
        companyName: hostLabel,
        targetCustomer: 'B2B partners, venues & growing brands',
        targetRegion: /south africa|\bZA\b/i.test(scraped) ? 'South Africa' : 'Global',
        whatWeSell: whatWeSellFallback,
        pricingSummary: pricingMatch ? pricingMatch.trim() : '',
        proofPoints: proofMatches.map((p) => p.trim()).join(' · '),
      };
    }

    return {
      websiteUrl: normalizedUrl,
      companyName: hostLabel,
      targetCustomer: 'B2B decision makers & growing companies',
      targetRegion: 'Global',
      whatWeSell: '',
      pricingSummary: '',
      proofPoints: '',
    };
  }

  private async evaluateAndPolishLeadDraft(
    campaign: BusinessGrowthCampaign,
    lead: {
      companyName: string;
      websiteUrl?: string;
      contactEmail: string;
      contactName?: string;
      location?: string;
      snippet?: string;
    },
    draftSubject: string,
    draftBody: string,
  ): Promise<{
    approved: boolean;
    qualityScore: number;
    companyName: string;
    subject: string;
    body: string;
    issuesFixed: string[];
    rejectReason?: string;
  }> {
    const issuesFixed: string[] = [];
    const rawCompany = String(lead.companyName || '').trim();
    const cleanCompany =
      normalizeStandaloneCompanyName(rawCompany, lead.websiteUrl || '') || rawCompany;

    if (!cleanCompany || cleanCompany.length < 2 || isListicleOrDirectoryPage(cleanCompany)) {
      return {
        approved: false,
        qualityScore: 0,
        companyName: cleanCompany || rawCompany,
        subject: draftSubject.trim(),
        body: draftBody.trim(),
        issuesFixed,
        rejectReason: 'Company name is a directory/article title, not a real business',
      };
    }

    let subject = String(draftSubject || '').trim();
    let body = String(draftBody || '').trim();

    if (cleanCompany !== rawCompany && rawCompany) {
      const rawRe = new RegExp(escapeRegExp(rawCompany), 'gi');
      subject = subject.replace(rawRe, cleanCompany);
      body = body.replace(rawRe, cleanCompany);
      issuesFixed.push('Cleaned webpage prefix from company name');
    }

    // Also scrub leftover phrasing like "at Contact Michael Page" if rawCompany differed slightly
    const strippedViaHelper = stripWebPageCompanyPrefixes(rawCompany);
    if (strippedViaHelper && strippedViaHelper !== rawCompany) {
      const hiBrokenRe = new RegExp(
        `\\b(Hi|Hello|Dear)\\s+${escapeRegExp(rawCompany)}(\\s+Team)?\\s*,`,
        'gi',
      );
      body = body.replace(hiBrokenRe, `$1 ${cleanCompany}$2,`);
    }

    const displaySenderCompany = normalizeCompanyAcronymCasing(campaign.companyName.trim());
    const casedSubject = normalizeCompanyAcronymCasing(subject);
    const casedBody = normalizeCompanyAcronymCasing(body);
    if (casedSubject !== subject || casedBody !== body) {
      subject = casedSubject;
      body = casedBody;
      issuesFixed.push('Normalized brand acronym casing');
    }

    const safeGreeting = formatLeadGreetingName(lead.contactName, cleanCompany);
    const fixedGreetingBody = body.replace(/^\s*(?:Dear|Hi|Hello)\s+there\s*,/im, `Hi ${safeGreeting},`);
    if (fixedGreetingBody !== body) {
      body = fixedGreetingBody;
      issuesFixed.push('Replaced generic greeting with recipient company team greeting');
    }

    const effectiveLink = this.getEffectiveMeetingLink(campaign) || '';
    const repLabel = campaign.representativeFaceName || campaign.ownerName;
    const linkPass = enforceSinglePreSignatureLink(
      body,
      /^https?:\/\//i.test(effectiveLink) ? effectiveLink : undefined,
      repLabel,
    );
    if (linkPass.modified) {
      body = linkPass.body;
      issuesFixed.push('Enforced single pre-signature meeting link');
    }

    let companyName = cleanCompany;
    let qualityScore = 88;
    let aiResult: EmailQualityEvaluationResult | null = null;

    if (this.testHooks.evaluateEmail) {
      try {
        aiResult = await this.testHooks.evaluateEmail({
          campaign,
          lead: {
            ...lead,
            companyName,
          },
          subject,
          body,
        });
      } catch (err) {
        logger.warn({ err, companyName }, 'evaluateEmail test hook failed; using deterministic QA');
      }
    } else if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      const prompt = `Review and QA-proofread this B2B cold outreach email before it is queued or sent.

RECIPIENT METADATA:
- Extracted Company Name: ${companyName}
- Website: ${lead.websiteUrl || 'N/A'}
- Contact Email: ${lead.contactEmail}
- Target Customer Description: ${campaign.targetCustomer}
- Lead Location: ${lead.location || 'N/A'}
${lead.snippet ? `- Page Snippet: ${lead.snippet}` : ''}

SENDER IDENTITY (DO NOT CHANGE OR INVENT):
- Sender Name: ${campaign.ownerName}
- Sender Company: ${displaySenderCompany}
- Meeting / Sales Room Link (MUST appear ONCE before "Best regards," if URL): ${effectiveLink || 'Reply directly to schedule'}

CURRENT DRAFT:
Subject: ${subject}

Body:
${body}

QA CHECKLIST:
1. COMPANY NAME VERIFICATION: Is "${companyName}" a real business/agency (not a scraped webpage title like "Contact Michael Page Africa", "About Us", a blog article title, or generic junk)? Strip any remaining navigation words into "correctedCompanyName", OR set "approved": false with "rejectReason" if it is NOT a real business or relevant prospect.
2. NATURAL HUMAN PROOFREADING: Rewrite any robotic, awkward, or unnatural phrasing (e.g. "at Contact X", weird greetings, broken grammar, casing bugs like "Nexora Ai" -> "Nexora AI", or multi-country lists). Keep the email persuasive, sharp, concise (100-150 words), with bullet points preserved where helpful.
3. LINK & SIGN-OFF HYGIENE: Ensure the meeting/Sales Room link appears ONCE right before "Best regards," and NEVER after the sign-off. Sign off cleanly with "${campaign.ownerName}" and "${displaySenderCompany}". Never leave any "{{...}}" template tags.

Return ONLY valid JSON matching:
{
  "approved": true,
  "qualityScore": 92,
  "correctedCompanyName": "${companyName}",
  "polishedSubject": "...",
  "polishedBody": "...",
  "issuesFixed": ["short list of fixes made, or empty array"],
  "rejectReason": "only when approved is false"
}`;

      try {
        const rawAi = await callOpenClawJson(
          prompt,
          campaign.userUid || campaign.id,
          'You are an executive B2B email QA editor and deliverability reviewer. Output ONLY valid JSON. Never include markdown fences.',
          10000,
        );
        if (rawAi && typeof rawAi === 'object') {
          aiResult = {
            approved: rawAi.approved !== false,
            qualityScore: Number.isFinite(Number(rawAi.qualityScore))
              ? Math.max(0, Math.min(100, Math.round(Number(rawAi.qualityScore))))
              : 85,
            correctedCompanyName:
              typeof rawAi.correctedCompanyName === 'string'
                ? rawAi.correctedCompanyName.trim()
                : undefined,
            polishedSubject:
              typeof rawAi.polishedSubject === 'string'
                ? rawAi.polishedSubject.trim()
                : undefined,
            polishedBody:
              typeof rawAi.polishedBody === 'string' ? rawAi.polishedBody.trim() : undefined,
            issuesFixed: Array.isArray(rawAi.issuesFixed)
              ? rawAi.issuesFixed.map(String).filter(Boolean).slice(0, 8)
              : [],
            rejectReason:
              typeof rawAi.rejectReason === 'string' ? rawAi.rejectReason.trim() : undefined,
          };
        }
      } catch (err) {
        logger.warn({ err, companyName }, 'AI email QA evaluator failed; using deterministic QA');
      }
    }

    if (aiResult) {
      if (Number.isFinite(aiResult.qualityScore)) {
        qualityScore = Math.max(0, Math.min(100, Math.round(aiResult.qualityScore)));
      }
      if (Array.isArray(aiResult.issuesFixed)) {
        for (const note of aiResult.issuesFixed) {
          if (note && !issuesFixed.includes(note)) issuesFixed.push(note);
        }
      }

      if (aiResult.approved === false) {
        return {
          approved: false,
          qualityScore,
          companyName,
          subject,
          body,
          issuesFixed,
          rejectReason: aiResult.rejectReason || 'Rejected by AI email QA evaluator',
        };
      }

      if (aiResult.correctedCompanyName) {
        const cleanedCorrected =
          stripWebPageCompanyPrefixes(aiResult.correctedCompanyName) ||
          aiResult.correctedCompanyName.trim();
        if (
          cleanedCorrected.length >= 2 &&
          cleanedCorrected.length <= 65 &&
          !isListicleOrDirectoryPage(cleanedCorrected)
        ) {
          companyName = cleanedCorrected;
        }
      }

      if (
        aiResult.polishedSubject &&
        aiResult.polishedSubject.length >= 4 &&
        aiResult.polishedSubject.length <= 140 &&
        !/\{\{|\}\}/.test(aiResult.polishedSubject)
      ) {
        subject = normalizeCompanyAcronymCasing(aiResult.polishedSubject);
      }

      if (
        aiResult.polishedBody &&
        aiResult.polishedBody.length >= 60 &&
        !/\{\{|\}\}/.test(aiResult.polishedBody)
      ) {
        const identityText = `${campaign.companyName} ${campaign.ownerName}`;
        const introducedEmpire =
          !/empire\s+digitals/i.test(identityText) &&
          /\bEmpire\s+Digitals\b/i.test(aiResult.polishedBody);
        const droppedHttpLink =
          /^https?:\/\//i.test(effectiveLink) && !aiResult.polishedBody.includes(effectiveLink);

        if (!introducedEmpire && !droppedHttpLink) {
          const postAiLinkPass = enforceSinglePreSignatureLink(
            normalizeCompanyAcronymCasing(aiResult.polishedBody),
            /^https?:\/\//i.test(effectiveLink) ? effectiveLink : undefined,
            repLabel,
          );
          body = postAiLinkPass.body;
        }
      }
    }

    return {
      approved: true,
      qualityScore,
      companyName,
      subject,
      body,
      issuesFixed,
    };
  }

  private async buildOutreachKit(
    campaign: BusinessGrowthCampaign,
    onProgress?: (update: { step: number; phase: string; detail: string; percent: number }) => void,
  ): Promise<BusinessGrowthOutreachKit> {
    onProgress?.({
      step: 1,
      phase: 'Crafting Outreach Emails & FAQs',
      detail: `Writing personalized 3-step sequence & FAQ auto-replies for ${campaign.targetCustomer}...`,
      percent: 45,
    });
    this.ensureSalesRoomUrls(campaign);
    const fallbackKit = this.buildFallbackOutreachKit(campaign);
    const effectiveLink = this.getEffectiveMeetingLink(campaign);
    const repLabel = campaign.representativeFaceName || campaign.ownerName;

    const parsedRegions = parseTargetRegions(campaign.targetRegion);
    const singleMarket = parsedRegions.length === 1 ? parsedRegions[0] : '';

    const twinInstruction = campaign.representativeTwinEnabled
      ? `REPRESENTATIVE AI TWIN SALES ROOM: ${campaign.salesRoomUrl} (AI Representative: ${repLabel}).
Include a natural human invitation in Step 1 and Step 3: "If you'd like to explore how it works right away, you can speak live with our AI representative (${repLabel}'s AI Twin) here:" followed immediately by {{meetingLink}}.`
      : '';

    const prompt = `Write a sharp, credible, high-converting B2B cold outreach kit JSON for "${campaign.companyName}".
TARGET CUSTOMER: ${campaign.targetCustomer}
${singleMarket ? `PRIMARY MARKET: ${singleMarket}` : 'MARKET SCOPE: Multi-country individual outreach (each lead receives a 1-to-1 email — NEVER list multiple countries or nationalities in the email copy!)'}
MEETING / SALES ROOM LINK: ${effectiveLink || 'Reply to email to schedule'}
${twinInstruction}
SENDER SIGN-OFF NAME (ONLY USE THIS NAME / {{senderName}}): ${campaign.ownerName}
COMPANY KNOWLEDGE / BROCHURE / WEBSITE:
${campaign.companyKnowledgeText.slice(0, 7500)}

STRICT COPYWRITING RULES:
1. NEVER write "Dear there", "Hi there", "As a leading...", "I hope this email finds you well", or paste multi-country lists into the email.
2. NEVER quote internal taglines awkwardly like "Our overview highlights how to achieve '...'". State concrete capabilities directly and persuasively.
3. NEVER invent any person's name (such as "Micky" or random first names) or any company name other than {{companyName}}. Always use {{leadName}} for the greeting and sign off with {{senderName}} and {{companyName}}.
4. Use a clean scannable structure for Step 1 (110–145 words):
   - Line 1: "Hi {{leadName}},"
   - Hook (1–2 crisp sentences): Name the specific operational pain for {{leadCompany}} (e.g. qualified outreach, screening, and manual follow-up slowing growth).
   - Solution + Outcomes: Introduce {{companyName}} in 1 clear sentence, followed by 3 concise bullet points ("• ...") showing concrete value grounded strictly in the company knowledge above.
   - Soft CTA: Mention the attached 2-page brochure and invite them cleanly to {{meetingLink}}.
   - Sign-off: "Best regards,\\n{{senderName}}\\n{{companyName}}"

Return ONLY valid JSON:
{
  "headline": "concise punchy 1-line value proposition (max 14 words)",
  "valueProposition": "2-sentence persuasive summary of the pain solved and business outcome",
  "services": ["3 to 5 core concrete deliverables or service pillars"],
  "proofPoints": ["3 to 4 realistic credibility/ROI highlights grounded strictly in the source text"],
  "pricingSummary": "1 concise sentence on pricing or engagement model (never invent fake discounts)",
  "emailSequence": [
    {
      "step": 1,
      "delayDays": 0,
      "label": "Initial Personalized Intro",
      "subject": "short B2B subject mentioning {{leadCompany}} (no spammy ALL CAPS, max 8 words)",
      "body": "110-145 word personalized B2B email following ALL 4 strict rules above, starting with Hi {{leadName}}, mentioning {{leadCompany}} & our attached 2-page brochure, ending with CTA {{meetingLink}} and signing off {{senderName}} / {{companyName}}"
    },
    {
      "step": 2,
      "delayDays": 3,
      "label": "Day 3 Value Follow-Up",
      "subject": "Re: Quick follow-up for {{leadCompany}}",
      "body": "concise 65-85 word follow-up starting with Hi {{leadName}}, sharing 1 specific ROI angle for {{leadCompany}} and inviting them to {{meetingLink}}, signed {{senderName}}"
    },
    {
      "step": 3,
      "delayDays": 7,
      "label": "Day 7 Brief Closing Check-In",
      "subject": "Closing the loop — {{companyName}} x {{leadCompany}}",
      "body": "polite 55-word final check-in starting with Hi {{leadName}}, inviting them to {{meetingLink}} when the timing is right, signed {{senderName}}"
    }
  ],
  "faqRules": [
    {"id": "faq-pricing", "question": "How does pricing work?", "approvedAnswer": "concise accurate answer based on company knowledge"},
    {"id": "faq-onboarding", "question": "How fast can we get started?", "approvedAnswer": "concise onboarding timeline answer"},
    {"id": "faq-scope", "question": "What services are included?", "approvedAnswer": "concise scope summary"},
    {"id": "faq-meeting", "question": "Can we schedule a call?", "approvedAnswer": "Direct AI Sales Room or calendar meeting link"}
  ],
  "doNotPromiseRules": [
    "Never invent unapproved discounts, custom guarantees, or legal/regulatory promises not stated in the company vault.",
    "Always escalate custom enterprise RFPs or contract negotiations to the founder."
  ]
}`;

    const ai = await callOpenClawJson(
      prompt,
      campaign.userUid || campaign.id,
      'You are an elite B2B revenue operations strategist. Output ONLY valid JSON matching the exact schema requested. Never include markdown fences.',
      45000,
    );

    const parsedSequence: OutreachEmailTemplate[] = (
      Array.isArray(ai?.emailSequence) && ai.emailSequence.length >= 2
        ? ai.emailSequence.slice(0, 3).map((e: any, idx: number) => ({
            step: (idx + 1) as 1 | 2 | 3,
            delayDays: Number.isFinite(Number(e?.delayDays)) ? Number(e.delayDays) : idx * 3,
            label: String(e?.label || fallbackKit.emailSequence[idx]?.label || `Step ${idx + 1}`),
            subject: String(
              e?.subject || fallbackKit.emailSequence[idx]?.subject || 'Quick introduction',
            ),
            body: sanitizeOutreachTemplateBody(
              String(e?.body || fallbackKit.emailSequence[idx]?.body || ''),
              campaign,
            ),
          }))
        : fallbackKit.emailSequence
    ).map((tpl, idx) => {
      const hasMultiCountrySlop =
        parsedRegions.length > 1 && countMentionedTargetRegions(tpl.body, campaign.targetRegion) >= 2;
      const hasSlopPhrase = /\bAs\s+a\s+leading\b|\bOur\s+overview\s+highlights\s+how\s+to\s+achieve\b/i.test(
        tpl.body,
      );
      if (hasMultiCountrySlop || hasSlopPhrase) {
        return fallbackKit.emailSequence[idx] || tpl;
      }
      return tpl;
    });

    // Guarantee that if Representative AI Twin is enabled, step 1 includes the Sales Room link ONCE before signature
    if (campaign.representativeTwinEnabled && campaign.salesRoomUrl && parsedSequence[0]) {
      const step1Body = parsedSequence[0].body;
      const hasUrl =
        step1Body.includes(campaign.salesRoomUrl) ||
        /\{\{\s*(?:meetingLink|bookingLink)\s*\}\}/i.test(step1Body);
      if (!hasUrl) {
        const ctaSentence = `If you'd like to explore how it works right away, speak live with our AI representative (${repLabel}'s AI Twin) here:\n${campaign.salesRoomUrl}`;
        const sigMatch = /\n{1,2}(?:Best(?:\s+regards|\s+wishes)?|Regards|Sincerely|Cheers)\s*,/i.exec(
          step1Body,
        );
        const updatedBody = sigMatch
          ? `${step1Body.slice(0, sigMatch.index).trim()}\n\n${ctaSentence}\n\n${step1Body.slice(sigMatch.index).trim()}`
          : `${step1Body.trim()}\n\n${ctaSentence}`;
        parsedSequence[0] = {
          ...parsedSequence[0],
          body: updatedBody,
        };
      }
    }

    const parsedFaqRules: FaqGuardrailRule[] =
      Array.isArray(ai?.faqRules) && ai.faqRules.length > 0
        ? ai.faqRules.slice(0, 8).map((r: any, idx: number) => ({
            id: String(r?.id || `faq-${idx + 1}`),
            question: String(r?.question || ''),
            approvedAnswer: String(r?.approvedAnswer || ''),
          }))
        : fallbackKit.faqRules;

    if (campaign.representativeTwinEnabled && campaign.salesRoomUrl) {
      const meetingRuleIdx = parsedFaqRules.findIndex((r) => r.id === 'faq-meeting');
      const twinAnswer = `If you are ready to hear more, please click the meeting link below to speak live with ${campaign.companyName}'s AI representative: ${campaign.salesRoomUrl}`;
      if (meetingRuleIdx >= 0 && !parsedFaqRules[meetingRuleIdx]!.approvedAnswer.includes(campaign.salesRoomUrl)) {
        parsedFaqRules[meetingRuleIdx] = {
          ...parsedFaqRules[meetingRuleIdx]!,
          approvedAnswer: twinAnswer,
        };
      } else if (meetingRuleIdx < 0) {
        parsedFaqRules.push({
          id: 'faq-meeting',
          question: 'Can we schedule a call or demo?',
          approvedAnswer: twinAnswer,
        });
      }
    }

    const parsedKit: BusinessGrowthOutreachKit = {
      headline:
        typeof ai?.headline === 'string' && ai.headline.trim()
          ? ai.headline.trim()
          : fallbackKit.headline,
      valueProposition:
        typeof ai?.valueProposition === 'string' && ai.valueProposition.trim()
          ? ai.valueProposition.trim()
          : fallbackKit.valueProposition,
      services:
        Array.isArray(ai?.services) && ai.services.length > 0
          ? ai.services.map(String).filter(Boolean).slice(0, 6)
          : fallbackKit.services,
      proofPoints:
        Array.isArray(ai?.proofPoints) && ai.proofPoints.length > 0
          ? ai.proofPoints.map(String).filter(Boolean).slice(0, 5)
          : fallbackKit.proofPoints,
      pricingSummary:
        typeof ai?.pricingSummary === 'string' && ai.pricingSummary.trim()
          ? ai.pricingSummary.trim()
          : fallbackKit.pricingSummary,
      emailSequence: parsedSequence,
      faqRules: parsedFaqRules,
      doNotPromiseRules:
        Array.isArray(ai?.doNotPromiseRules) && ai.doNotPromiseRules.length > 0
          ? ai.doNotPromiseRules.map(String).filter(Boolean).slice(0, 8)
          : fallbackKit.doNotPromiseRules,
    };

    try {
      onProgress?.({
        step: 2,
        phase: 'Designing 2-Page Visual Brochure PDF',
        detail: `Rendering custom brochure PDF for ${campaign.companyName}...`,
        percent: 75,
      });
      const brochurePdf = await documentGeneratorService.generateCompanyBrochurePdf({
        companyName: campaign.companyName,
        headline: parsedKit.headline,
        valueProposition: parsedKit.valueProposition,
        services: parsedKit.services,
        proofPoints: parsedKit.proofPoints,
        pricingSummary: parsedKit.pricingSummary,
        targetCustomer: campaign.targetCustomer,
        location: campaign.targetRegion,
        websiteUrl: campaign.websiteUrl,
        bookingLink: effectiveLink,
        contactName: campaign.ownerName,
        contactEmail: campaign.ownerEmail,
        contactPhone: campaign.ownerWhatsApp,
      });
      parsedKit.brochurePdf = brochurePdf;
    } catch (err) {
      logger.warn({ err, campaignId: campaign.id }, 'Could not compile 2-page brochure PDF');
    }

    return parsedKit;
  }

  private buildFallbackOutreachKit(campaign: BusinessGrowthCampaign): BusinessGrowthOutreachKit {
    const company = campaign.companyName;
    const target = campaign.targetCustomer;
    const parsedRegions = parseTargetRegions(campaign.targetRegion);
    const singleRegion = parsedRegions.length === 1 ? parsedRegions[0]! : '';
    const regionAlreadyInTarget =
      Boolean(singleRegion) && target.toLowerCase().includes(singleRegion.toLowerCase());
    const regionLabel = singleRegion && !regionAlreadyInTarget ? ` in ${singleRegion}` : '';
    const snippet = campaign.companyKnowledgeText
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260);
    const repLabel = campaign.representativeFaceName || campaign.ownerName;
    const effectiveLink = this.getEffectiveMeetingLink(campaign);

    const ctaLine =
      campaign.representativeTwinEnabled && campaign.salesRoomUrl
        ? `If you are ready to hear more, please click the meeting link below to speak live with our AI representative (${repLabel}'s AI Twin):\n${campaign.salesRoomUrl}`
        : campaign.bookingLink
          ? `Book a quick 15-minute intro directly here: ${campaign.bookingLink}`
          : `Just reply to this email with two times that work this week for a quick 15-minute call.`;

    const followUpCta =
      campaign.representativeTwinEnabled && campaign.salesRoomUrl
        ? `You can test it anytime or speak live with ${repLabel}'s AI Representative here:\n${campaign.salesRoomUrl}`
        : ctaLine;

    return {
      headline: `Helping ${target}${regionLabel} convert faster with less manual overhead`,
      valueProposition: `${company} partners with ${target}${regionLabel} to automate repetitive outreach and convert more opportunities without expanding headcount. ${snippet}`,
      services: [
        `Autonomous End-to-End Execution tailored for ${target}`,
        'Consistent Daily Pipeline & Fast Follow-Up Workflows',
        'Dedicated Setup, Reporting & Guardrail Controls',
      ],
      proofPoints: [
        `Built specifically for ${target}${regionLabel}`,
        'Removes repetitive manual outreach & follow-up bottlenecks',
        'Live interactive demo + 2-page overview ready for your team',
      ],
      pricingSummary: `Transparent pay-as-you-go usage with flexible onboarding—custom plans scoped during discovery.`,
      emailSequence: [
        {
          step: 1,
          delayDays: 0,
          label: 'Initial Personalized Intro',
          subject: `Idea for {{leadCompany}} — faster pipeline without extra headcount`,
          body: `Hi {{leadName}},\n\nTeams working with ${target}${parsedRegions.length === 1 ? regionLabel : '{{leadLocationPhrase}}'} rarely struggle to find opportunities—the real bottleneck is the manual outreach, screening, and follow-up slowing down closings.\n\nAt ${company}, we built a system to take that repetitive workload off your team's plate so you can:\n• Reach verified decision-makers consistently every week without manual chasing\n• Keep prospects engaged with personalized follow-ups and instant Q&A\n• Review a concise 2-page overview (attached) tailored to how teams like {{leadCompany}} operate\n\n${ctaLine}\n\nBest regards,\n{{senderName}}\n${company}`,
        },
        {
          step: 2,
          delayDays: 3,
          label: 'Day 3 Value Follow-Up',
          subject: `Re: Quick question for {{leadCompany}} — ${company}`,
          body: `Hi {{leadName}},\n\nJust floating this back up in case it got buried this week. Happy to share how ${company} is supporting organizations like {{leadCompany}}${parsedRegions.length === 1 ? regionLabel : '{{leadLocationPhrase}}'}.\n\n${followUpCta}\n\nBest regards,\n{{senderName}}\n${company}`,
        },
        {
          step: 3,
          delayDays: 7,
          label: 'Day 7 Brief Closing Check-In',
          subject: `Should I close the loop? (${company} x {{leadCompany}})`,
          body: `Hi {{leadName}},\n\nLast quick note from me — if now isn't the right time for {{leadCompany}}, no worries at all. Otherwise, if you are ready to hear more, feel free to visit our meeting link anytime: ${effectiveLink || 'just reply here'}.\n\nWishing the {{leadCompany}} team a great week ahead.\n\n{{senderName}}\n${company}`,
        },
      ],
      faqRules: [
        {
          id: 'faq-pricing',
          question: 'How does pricing work?',
          approvedAnswer:
            'We offer straightforward monthly and project-based packages tailored after a brief 15-minute discovery call to understand your volume and goals.',
        },
        {
          id: 'faq-onboarding',
          question: 'How quickly can we start?',
          approvedAnswer:
            'Onboarding takes 48–72 hours once scope is confirmed on our kickoff call.',
        },
        {
          id: 'faq-meeting',
          question: 'Can we book a call or demo?',
          approvedAnswer:
            campaign.representativeTwinEnabled && campaign.salesRoomUrl
              ? `Yes — if you are ready to hear more, please click our meeting link to meet our AI representative right away: ${campaign.salesRoomUrl}`
              : campaign.bookingLink
                ? `Yes — you can pick a time directly on our calendar here: ${campaign.bookingLink}`
                : 'Yes — please reply with two convenient times this week and I will send a calendar invite right over.',
        },
      ],
      doNotPromiseRules: [
        'Never invent unapproved discounts, custom guarantees, or contract terms outside approved FAQs.',
        'Always include a clear booking option or handoff to the business owner for custom quotes.',
      ],
    };
  }

  public async discoverLeadsForCampaign(
    campaignId: string,
    options?: { limit?: number; autoDispatch?: boolean },
  ): Promise<{
    discovered: BusinessGrowthLead[];
    autoSentCount: number;
    skippedDuplicates: number;
    scannedSitesCount: number;
    message: string;
  }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);

    const desiredCount = Math.max(
      1,
      Math.min(50, Math.round(options?.limit ?? campaign.dailyLimit)),
    );
    const existingLeads = businessGrowthStore.listLeads(campaignId);
    const existingEmails = new Set(existingLeads.map((l) => l.contactEmail.toLowerCase()));
    const existingDomains = new Set(
      existingLeads.map((l) => normalizeDomain(l.websiteUrl)).filter(Boolean),
    );
    const ownDomain = normalizeDomain(campaign.websiteUrl);

    let searchMeta = { scannedSitesCount: 0, serpKeyMissing: false };
    let candidates: DiscoveredLeadCandidate[] = [];
    if (this.testHooks.searchLeads) {
      candidates = await this.testHooks.searchLeads(campaign, desiredCount);
      searchMeta.scannedSitesCount = candidates.length;
    } else {
      const liveRes = await this.searchLeadsViaSerpApiAndWeb(campaign, desiredCount, {
        existingDomains,
        ownDomain,
        existingCount: existingLeads.length,
      });
      candidates = liveRes.candidates;
      searchMeta = {
        scannedSitesCount: liveRes.scannedSitesCount,
        serpKeyMissing: liveRes.serpKeyMissing,
      };
    }

    if (!campaign.outreachKit || hasStaleMultiCountryOrSlopTemplate(campaign)) {
      campaign.outreachKit = await this.buildOutreachKit(campaign);
      businessGrowthStore.saveCampaign(campaign);
    }
    const kit = campaign.outreachKit;
    const introTpl = kit.emailSequence[0]!;
    const discovered: BusinessGrowthLead[] = [];
    let skippedDuplicates = 0;

    for (const c of candidates) {
      if (discovered.length >= desiredCount) break;
      const email = String(c.contactEmail || '')
        .trim()
        .toLowerCase();
      if (!isValidBusinessLeadEmail(email)) continue;
      if (verifiedContactsStore.isBlacklisted(email)) continue;

      const host = normalizeDomain(c.websiteUrl) || email.split('@')[1] || '';
      const emailDomain = email.split('@')[1] || '';
      if (ownDomain && (host === ownDomain || emailDomain === ownDomain)) continue;
      if (isExcludedLeadHost(host)) continue;

      const dedupeHost =
        emailDomain && !FREE_WEBMAIL_DOMAINS.has(emailDomain)
          ? emailDomain
          : c.source !== 'directory_article_extract' && !FREE_WEBMAIL_DOMAINS.has(host)
            ? host
            : '';

      if (existingEmails.has(email) || (dedupeHost && existingDomains.has(dedupeHost))) {
        skippedDuplicates += 1;
        continue;
      }

      const reachability = await verifyEmailMailboxReachable(email);
      if (!reachability.reachable) {
        verifiedContactsStore.blacklistEmail(email, reachability.reason);
        continue;
      }

      existingEmails.add(email);
      if (dedupeHost) existingDomains.add(dedupeHost);

      const effectiveLink =
        this.getEffectiveMeetingLink(campaign) || 'reply directly to schedule';
      const cleanLeadLoc = sanitizeSingleLeadLocation(c.location);
      const cleanCompanyName =
        normalizeStandaloneCompanyName(c.companyName, c.websiteUrl || '') || c.companyName.trim();
      const displaySenderCompany = normalizeCompanyAcronymCasing(campaign.companyName);
      const vars = {
        leadCompany: cleanCompanyName || host || 'your team',
        leadName: formatLeadGreetingName(c.contactName, cleanCompanyName),
        leadLocation: cleanLeadLoc,
        leadMarket: cleanLeadLoc,
        leadLocationPhrase: cleanLeadLoc ? ` in ${cleanLeadLoc}` : '',
        senderName: campaign.ownerName,
        companyName: displaySenderCompany,
        bookingLink: effectiveLink,
        meetingLink: effectiveLink,
      };

      const rawSubject = renderTemplate(introTpl.subject, vars);
      const rawBody = renderTemplate(introTpl.body, vars);
      const qa = await this.evaluateAndPolishLeadDraft(
        campaign,
        {
          companyName: cleanCompanyName,
          websiteUrl: c.websiteUrl,
          contactEmail: email,
          contactName: c.contactName,
          location: cleanLeadLoc,
          snippet: c.snippet,
        },
        rawSubject,
        rawBody,
      );

      if (!qa.approved) {
        logger.info(
          {
            campaignId: campaign.id,
            companyName: cleanCompanyName,
            contactEmail: email,
            rejectReason: qa.rejectReason,
          },
          'Skipping discovered B2B lead rejected by AI email QA evaluator',
        );
        continue;
      }

      const verificationStatus: 'VERIFIED' | 'UNVERIFIED' =
        c.emailVerificationStatus || 'VERIFIED';

      const nowIso = new Date().toISOString();
      const lead: BusinessGrowthLead = {
        id: `lead-${crypto.randomUUID().slice(0, 10)}`,
        campaignId: campaign.id,
        userUid: campaign.userUid,
        receiptId: businessGrowthStore.newReceiptId(),
        companyName: qa.companyName,
        websiteUrl: c.websiteUrl,
        contactEmail: email,
        emailVerificationStatus: verificationStatus,
        contactName: c.contactName?.trim() || undefined,
        phone: c.phone?.trim() || undefined,
        location: c.location?.trim() || campaign.targetRegion,
        source: c.source || 'web_search',
        snippet: c.snippet?.slice(0, 260),
        fitScore: typeof c.fitScore === 'number' ? c.fitScore : 82,
        fitReason:
          c.fitReason ||
          (verificationStatus === 'UNVERIFIED'
            ? `Matched "${campaign.targetCustomer}"${campaign.targetRegion ? ` in ${campaign.targetRegion}` : ''} — email not listed publicly on site; confirm or update email before sending.`
            : `Matched "${campaign.targetCustomer}"${campaign.targetRegion ? ` in ${campaign.targetRegion}` : ''} with verified domain email`),
        status: 'PENDING_REVIEW',
        sequenceStepSent: 0,
        draftSubject: qa.subject,
        draftBody: qa.body,
        qaScore: qa.qualityScore,
        qaReviewedAt: nowIso,
        qaNotes: qa.issuesFixed,
        thread: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      businessGrowthStore.saveLead(lead);
      discovered.push(lead);
    }

    campaign.lastDiscoveryDate = todayYmd();
    businessGrowthStore.saveCampaign(campaign);
    businessGrowthStore.recomputeCampaignStats(campaign.id);

    let autoSentCount = 0;
    const shouldAutoDispatch = options?.autoDispatch ?? campaign.outreachMode === 'AUTO_SEND';
    const verifiedDiscovered = discovered.filter(
      (d) => d.emailVerificationStatus !== 'UNVERIFIED',
    );
    if (shouldAutoDispatch && verifiedDiscovered.length > 0) {
      const sendRes = await this.approveAndSendLeads(campaign.id, {
        leadIds: verifiedDiscovered.map((d) => d.id),
      });
      autoSentCount = sendRes.sentCount;
    }

    const verifiedCount = verifiedDiscovered.length;
    const unverifiedCount = discovered.length - verifiedCount;
    const detailCounts =
      unverifiedCount > 0
        ? ` (${verifiedCount} verified, ${unverifiedCount} unverified awaiting email confirmation)`
        : '';

    const message = searchMeta.serpKeyMissing
      ? 'Live business search is temporarily unavailable on the server. Please try again shortly.'
      : discovered.length > 0
        ? `Discovered ${discovered.length} new B2B lead(s)${detailCounts}${autoSentCount ? ` and auto-sent ${autoSentCount}` : ' into Pending Review'}${skippedDuplicates ? ` (${skippedDuplicates} duplicate skipped)` : ''}.`
        : `Scanned ${searchMeta.scannedSitesCount} website(s) but found 0 new businesses to add${skippedDuplicates ? ` (${skippedDuplicates} duplicate skipped)` : ''}. Try broadening Target Customer or changing Target Region.`;

    return {
      discovered,
      autoSentCount,
      skippedDuplicates,
      scannedSitesCount: searchMeta.scannedSitesCount,
      message,
    };
  }

  public async addManualLeads(
    campaignId: string,
    input: {
      rawEmails?: string;
      leads?: Array<{
        email: string;
        companyName?: string;
        contactName?: string;
        location?: string;
      }>;
      autoDispatch?: boolean;
    },
  ): Promise<{
    added: BusinessGrowthLead[];
    skippedDuplicates: string[];
    invalidEmails: Array<{ email: string; reason: string }>;
    autoSentCount: number;
    message: string;
  }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);

    if (!campaign.outreachKit) {
      campaign.outreachKit = await this.buildOutreachKit(campaign);
      businessGrowthStore.saveCampaign(campaign);
    }

    const entries: Array<{
      email: string;
      companyName?: string;
      contactName?: string;
      location?: string;
    }> = [];

    if (input.rawEmails?.trim()) {
      entries.push(...parseManualEmailEntries(input.rawEmails));
    }
    if (Array.isArray(input.leads)) {
      for (const item of input.leads) {
        if (item?.email?.trim()) {
          entries.push({
            email: item.email.trim().toLowerCase(),
            companyName: item.companyName?.trim() || undefined,
            contactName: item.contactName?.trim() || undefined,
            location: item.location?.trim() || undefined,
          });
        }
      }
    }

    const existingEmails = new Set(
      businessGrowthStore
        .listLeads(campaignId)
        .map((l) => l.contactEmail.trim().toLowerCase()),
    );
    const seenBatch = new Set<string>();
    const added: BusinessGrowthLead[] = [];
    const skippedDuplicates: string[] = [];
    const invalidEmails: Array<{ email: string; reason: string }> = [];

    const introTpl = campaign.outreachKit.emailSequence[0];
    const effectiveLink =
      this.getEffectiveMeetingLink(campaign) || 'reply directly to schedule';
    const displaySenderCompany = normalizeCompanyAcronymCasing(campaign.companyName);

    for (const entry of entries.slice(0, 50)) {
      const email = entry.email.trim().toLowerCase();
      if (!email) continue;
      if (existingEmails.has(email) || seenBatch.has(email)) {
        skippedDuplicates.push(email);
        continue;
      }
      seenBatch.add(email);

      const reachability = await verifyEmailMailboxReachable(email);
      if (!reachability.reachable) {
        invalidEmails.push({ email, reason: reachability.reason });
        continue;
      }

      const domain = email.split('@')[1] || '';
      const inferredCompany =
        entry.companyName?.trim() ||
        deriveCompanyNameFromEmailDomain(email) ||
        '';
      const inferredContact =
        entry.contactName?.trim() || deriveContactNameFromEmailLocal(email);
      const cleanCompanyName = inferredCompany || inferredContact || 'your team';
      const cleanLeadLoc = sanitizeSingleLeadLocation(
        entry.location || campaign.targetRegion,
      );
      const websiteUrl =
        domain && !FREE_EMAIL_DOMAINS.has(domain) ? `https://${domain}` : undefined;

      const vars = {
        leadCompany: cleanCompanyName,
        leadName: formatLeadGreetingName(inferredContact, inferredCompany),
        leadLocation: cleanLeadLoc,
        leadMarket: cleanLeadLoc,
        leadLocationPhrase: cleanLeadLoc ? ` in ${cleanLeadLoc}` : '',
        senderName: campaign.ownerName,
        companyName: displaySenderCompany,
        bookingLink: effectiveLink,
        meetingLink: effectiveLink,
      };

      const rawSubject = introTpl
        ? renderTemplate(introTpl.subject, vars)
        : `Quick introduction from ${displaySenderCompany}`;
      const rawBody = introTpl
        ? renderTemplate(introTpl.body, vars)
        : `Hi ${vars.leadName},\n\nI wanted to share how ${displaySenderCompany} can help ${cleanCompanyName}.\n\nBest regards,\n${campaign.ownerName}\n${displaySenderCompany}`;

      const qa = await this.evaluateAndPolishLeadDraft(
        campaign,
        {
          companyName: cleanCompanyName,
          websiteUrl,
          contactEmail: email,
          contactName: inferredContact,
          location: cleanLeadLoc,
        },
        rawSubject,
        rawBody,
      );

      const nowIso = new Date().toISOString();
      const lead: BusinessGrowthLead = {
        id: `lead-${crypto.randomUUID().slice(0, 10)}`,
        campaignId: campaign.id,
        userUid: campaign.userUid,
        receiptId: businessGrowthStore.newReceiptId(),
        companyName: qa.companyName || cleanCompanyName,
        websiteUrl,
        contactEmail: email,
        emailVerificationStatus: 'VERIFIED',
        contactName: inferredContact,
        location: cleanLeadLoc || campaign.targetRegion,
        source: 'manual_entry',
        fitScore: 95,
        fitReason: `Manually targeted email (${email})`,
        status: 'PENDING_REVIEW',
        sequenceStepSent: 0,
        draftSubject: qa.subject,
        draftBody: qa.body,
        qaScore: qa.qualityScore,
        qaReviewedAt: nowIso,
        qaNotes: qa.issuesFixed,
        thread: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      businessGrowthStore.saveLead(lead);
      existingEmails.add(email);
      added.push(lead);
    }

    businessGrowthStore.recomputeCampaignStats(campaign.id);

    let autoSentCount = 0;
    const shouldAutoDispatch =
      input.autoDispatch ?? campaign.outreachMode === 'AUTO_SEND';
    if (shouldAutoDispatch && added.length > 0) {
      const sendRes = await this.approveAndSendLeads(campaign.id, {
        leadIds: added.map((l) => l.id),
      });
      autoSentCount = sendRes.sentCount;
    }

    const message =
      added.length > 0
        ? `Added ${added.length} target lead(s)${autoSentCount ? ` and sent ${autoSentCount}` : ' into Pending Review'}${skippedDuplicates.length ? ` (${skippedDuplicates.length} duplicate skipped)` : ''}${invalidEmails.length ? ` (${invalidEmails.length} invalid/unreachable)` : ''}.`
        : `No new leads added${skippedDuplicates.length ? ` (${skippedDuplicates.length} duplicate)` : ''}${invalidEmails.length ? ` (${invalidEmails.length} invalid/unreachable)` : ''}.`;

    return {
      added,
      skippedDuplicates,
      invalidEmails,
      autoSentCount,
      message,
    };
  }

  private async searchLeadsViaSerpApiAndWeb(
    campaign: BusinessGrowthCampaign,
    limit: number,
    context?: {
      existingDomains?: Set<string>;
      ownDomain?: string;
      existingCount?: number;
    },
  ): Promise<{
    candidates: DiscoveredLeadCandidate[];
    scannedSitesCount: number;
    serpKeyMissing: boolean;
  }> {
    const apiCfg = await getJobSearchApiConfig().catch(() => null);
    const serpKey = apiCfg?.serpApiKey || process.env.SERPAPI_KEY || '';
    if (!serpKey) {
      logger.warn({ campaignId: campaign.id }, 'SerpAPI key missing; cannot run live B2B lead search');
      return { candidates: [], scannedSitesCount: 0, serpKeyMissing: true };
    }

    const queryPairs = buildLeadSearchQueriesWithRegions(
      campaign.targetCustomer,
      campaign.targetRegion,
    );
    const primaryQuery =
      queryPairs[0]?.query || buildConciseLeadSearchQuery(campaign.targetCustomer, campaign.targetRegion);
    const startOffset = Math.min(40, Math.floor((context?.existingCount || 0) / 5) * 10);
    const rawTargets: Array<{
      companyName: string;
      websiteUrl: string;
      phone?: string;
      location?: string;
      source: string;
      snippet?: string;
    }> = [];
    const seenHosts = new Set<string>(context?.existingDomains ? Array.from(context.existingDomains) : []);
    if (context?.ownDomain) seenHosts.add(context.ownDomain);

    const addCandidate = (item: {
      companyName: string;
      websiteUrl?: string;
      phone?: string;
      location?: string;
      source: string;
      snippet?: string;
    }) => {
      if (!item.websiteUrl || isExcludedLeadHost(item.websiteUrl)) return;
      const host = normalizeDomain(item.websiteUrl);
      if (!host || seenHosts.has(host)) return;
      seenHosts.add(host);
      rawTargets.push({ ...item, websiteUrl: item.websiteUrl });
    };

    const runGoogleQuery = async (queryText: string, offset: number, queryRegion?: string) => {
      try {
        const params = new URLSearchParams({
          engine: 'google',
          q: `${queryText} email`,
          num: String(Math.min(20, Math.max(10, limit * 2))),
          ...(offset > 0 ? { start: String(offset) } : {}),
          api_key: serpKey,
        });
        const res = await fetch(`https://serpapi.com/search.json?${params.toString()}`, {
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          organic_results?: Array<{ link?: string; title?: string; snippet?: string }>;
          local_results?: {
            places?: Array<{
              title?: string;
              website?: string;
              links?: { website?: string };
              phone?: string;
              address?: string;
            }>;
          };
        };
        const fallbackLoc = queryRegion || sanitizeSingleLeadLocation(campaign.targetRegion) || undefined;
        for (const place of json.local_results?.places || []) {
          addCandidate({
            companyName: place.title || normalizeDomain(place.website || place.links?.website),
            websiteUrl: place.website || place.links?.website,
            phone: place.phone,
            location: place.address || fallbackLoc,
            source: 'local_directory',
          });
        }
        for (const org of json.organic_results || []) {
          addCandidate({
            companyName: (org.title || '').split(/[|\-–]/)[0]!.trim() || normalizeDomain(org.link),
            websiteUrl: org.link,
            location: fallbackLoc,
            source: 'web_directory',
            snippet: org.snippet,
          });
        }
      } catch (err) {
        logger.warn({ err, campaignId: campaign.id }, 'Live web search failed for lead discovery');
      }
    };

    if (queryPairs.length > 1) {
      await Promise.allSettled(
        queryPairs.slice(0, 5).map((pair, idx) =>
          runGoogleQuery(
            pair.query,
            idx === 0 ? startOffset : Math.max(0, startOffset - 10),
            pair.region,
          ),
        ),
      );
    } else if (primaryQuery) {
      await runGoogleQuery(primaryQuery, startOffset, queryPairs[0]?.region);
    }

    if (rawTargets.length < limit * 2 && primaryQuery) {
      try {
        const chosenPair =
          queryPairs.length > 1
            ? queryPairs[Math.floor((context?.existingCount || 0) / 5) % queryPairs.length]
            : queryPairs[0];
        const mapQuery = chosenPair?.query || primaryQuery;
        const mapParams = new URLSearchParams({
          engine: 'google_maps',
          q: mapQuery,
          type: 'search',
          api_key: serpKey,
        });
        const mapRes = await fetch(`https://serpapi.com/search.json?${mapParams.toString()}`, {
          signal: AbortSignal.timeout(12000),
        });
        if (mapRes.ok) {
          const mapJson = (await mapRes.json()) as {
            local_results?: Array<{
              title?: string;
              website?: string;
              phone?: string;
              address?: string;
              type?: string;
            }>;
          };
          for (const item of mapJson.local_results || []) {
            addCandidate({
              companyName: item.title || normalizeDomain(item.website),
              websiteUrl: item.website,
              phone: item.phone,
              location: item.address || chosenPair?.region || sanitizeSingleLeadLocation(campaign.targetRegion) || undefined,
              source: 'business_maps',
              snippet: item.type,
            });
          }
        }
      } catch {
        // optional enrichment source
      }
    }

    const targetsToScan = rawTargets.slice(0, Math.min(20, limit * 3));
    const enriched: DiscoveredLeadCandidate[] = [];
    const seenBatchEmails = new Set<string>();
    const batchSize = 5;
    for (let i = 0; i < targetsToScan.length && enriched.length < limit; i += batchSize) {
      const batch = targetsToScan.slice(i, i + batchSize);
      const settled = await Promise.allSettled(
        batch.map(async (target): Promise<DiscoveredLeadCandidate[]> => {
          const isDirectory = isListicleOrDirectoryPage(target.companyName, target.websiteUrl);
          if (isDirectory) {
            const page = await fetchHtmlQuick(target.websiteUrl, 6000).catch(() => null);
            const htmlPool = [page?.html || '', target.snippet || ''].filter(Boolean).join('\n');
            const extracted = extractDirectoryLeadsFromHtml(
              htmlPool,
              page?.finalUrl || target.websiteUrl,
              target.location,
            );
            return extracted.map((item) => ({
              companyName: item.companyName,
              websiteUrl: item.websiteUrl,
              contactEmail: item.contactEmail,
              emailVerificationStatus: 'VERIFIED' as const,
              location: item.location,
              source: 'directory_article_extract',
              fitScore: 83,
            }));
          }

          const cleanCompanyName = normalizeStandaloneCompanyName(
            target.companyName,
            target.websiteUrl,
          );
          const email = await this.findBusinessEmailFromWebsite(target.websiteUrl, target.snippet);
          if (email && isValidBusinessLeadEmail(email)) {
            return [
              {
                companyName: cleanCompanyName,
                websiteUrl: target.websiteUrl,
                contactEmail: email,
                emailVerificationStatus: 'VERIFIED' as const,
                phone: target.phone,
                location: target.location,
                source: target.source,
                snippet: target.snippet,
                fitScore: 84,
              },
            ];
          }
          // Strictly take real extracted emails — never generalize or fabricate info@<host> guesses.
          return [];
        }),
      );
      for (const r of settled) {
        if (r.status !== 'fulfilled') continue;
        for (const item of r.value) {
          if (enriched.length >= limit) break;
          const emKey = item.contactEmail.toLowerCase();
          if (seenBatchEmails.has(emKey)) continue;
          seenBatchEmails.add(emKey);
          enriched.push(item);
        }
      }
    }

    return {
      candidates: enriched,
      scannedSitesCount: targetsToScan.length,
      serpKeyMissing: false,
    };
  }

  private async findBusinessEmailFromWebsite(
    websiteUrl: string,
    snippet?: string,
  ): Promise<string | undefined> {
    const host = normalizeDomain(websiteUrl);
    if (snippet) {
      const fromSnippet = extractBusinessEmailFromHtml(snippet, host);
      if (isValidBusinessLeadEmail(fromSnippet)) return fromSnippet;
    }

    try {
      const page = await fetchHtmlQuick(websiteUrl, 5000);
      const resolvedHost = normalizeDomain(page?.finalUrl || websiteUrl) || host;
      if (page?.html) {
        const direct = extractBusinessEmailFromHtml(page.html, resolvedHost);
        if (isValidBusinessLeadEmail(direct)) return direct;
      }

      const origin = new URL(page?.finalUrl || websiteUrl).origin;
      const subPages = await Promise.allSettled(
        ['/contact', '/contact-us', '/about', '/about-us', '/get-in-touch'].map((suffix) =>
          fetchHtmlQuick(`${origin}${suffix}`, 3500),
        ),
      );
      for (const res of subPages) {
        if (res.status === 'fulfilled' && res.value?.html) {
          const found = extractBusinessEmailFromHtml(res.value.html, resolvedHost);
          if (isValidBusinessLeadEmail(found)) return found;
        }
      }
    } catch {
      // ignore unreachable website
    }
    return undefined;
  }

  private async dispatchEmail(params: {
    to: string;
    subject: string;
    bodyText: string;
    replyTo?: string;
    brochurePdf?: GeneratedDocumentResult;
    campaign: BusinessGrowthCampaign;
    lead: BusinessGrowthLead;
  }): Promise<{ messageId?: string; deliveredTo: string; isTestMode: boolean }> {
    const deliveryConfig = await getEmailDeliveryConfig();
    const isLiveSend =
      deliveryConfig.mode === 'LIVE' && deliveryConfig.isGrowMyBusinessLive === true;
    const actualTo = isLiveSend
      ? params.to
      : deliveryConfig.testRecipientEmail || 'info@empiredigitals.org';

    const { campaign, lead } = params;
    const brochurePath = params.brochurePdf?.filePath;
    const hasBrochureFile = brochurePath
      ? await fs
          .stat(brochurePath)
          .then((s) => s.isFile())
          .catch(() => false)
      : false;

    const basePublicUrl = getPublicWebBaseUrl();
    const rawBrochureUrl = params.brochurePdf?.downloadUrl;
    const resolvedBrochureUrl =
      rawBrochureUrl && rawBrochureUrl.startsWith('http')
        ? rawBrochureUrl
        : rawBrochureUrl
          ? `${basePublicUrl}${rawBrochureUrl.startsWith('/') ? '' : '/'}${rawBrochureUrl}`
          : undefined;

    const servicesSummary = campaign.outreachKit?.services?.slice(0, 3).join(' · ');
    const salesRoomUrl =
      campaign.representativeTwinEnabled && campaign.salesRoomUrl
        ? campaign.salesRoomUrl
        : undefined;
    const salesRoomRepName =
      campaign.representativeFaceName || campaign.ownerName;
    const effectiveLink = this.getEffectiveMeetingLink(campaign);

    const cleanOwner = campaign.ownerName?.trim();
    const cleanComp = campaign.companyName.trim();
    const senderHeader =
      cleanOwner && cleanOwner.toLowerCase() !== cleanComp.toLowerCase()
        ? `${cleanOwner} · ${cleanComp}`
        : cleanComp;

    const emailPayload = {
      applicantName: senderHeader,
      intendedRecipientEmail: params.to,
      platformName: campaign.companyName,
      platformCategory: 'BUSINESS_AGENT',
      agentType: AgentType.BUSINESS_AGENT,
      applicationUrl: campaign.websiteUrl || effectiveLink || basePublicUrl,
      referenceId: lead.receiptId,
      subject: params.subject,
      plainTextBody: params.bodyText,
      salesRoomUrl,
      salesRoomRepName,
      optOutNotice: `Reply STOP to opt out · Ref: ${lead.receiptId}`,
      documentLinks: hasBrochureFile && params.brochurePdf
        ? [
            {
              docType: 'BROCHURE',
              label: params.brochurePdf.docLabel || '2-Page Company Brochure PDF',
              fileName: params.brochurePdf.fileName,
              url: resolvedBrochureUrl,
            },
          ]
        : undefined,
      submittedFields: {
        Company: campaign.companyName,
        Target_Focus: campaign.targetCustomer,
        ...(campaign.websiteUrl ? { Website: campaign.websiteUrl } : {}),
        ...(servicesSummary ? { Core_Services: servicesSummary } : {}),
        Intended_Recipient: params.to,
      },
    };

    const hasCustomSender = campaign.userUid
      ? Boolean(
          await clientEmailSenderService
            .getRecord({ userUid: campaign.userUid })
            .catch(() => null),
        )
      : false;

    const finalHtml = hasCustomSender
      ? buildCleanPersonalEmailHtml(emailPayload)
      : buildApplicationEmailHtml(emailPayload, actualTo);

    const monitoredInbox =
      process.env.REPLY_TO_EMAIL ||
      process.env.IMAP_USER ||
      process.env.SMTP_USER ||
      'mrdocs@empiredigitals.org';
    const resolvedReplyTo = params.replyTo || monitoredInbox;

    if (this.testHooks.sendEmail) {
      const hookRes = await this.testHooks.sendEmail({
        to: actualTo,
        subject: params.subject,
        html: finalHtml,
        replyTo: resolvedReplyTo,
        ...(hasBrochureFile && brochurePath
          ? { attachmentPath: brochurePath, attachmentName: params.brochurePdf!.fileName }
          : {}),
      });
      return {
        messageId: hookRes.messageId,
        deliveredTo: actualTo,
        isTestMode: !isLiveSend,
      };
    }

    const res = await sendMail({
      to: actualTo,
      subject: params.subject,
      html: finalHtml,
      replyTo: resolvedReplyTo,
      senderUserUid: campaign.userUid,
      fromName: senderHeader,
      ...(hasBrochureFile && brochurePath
        ? {
            attachments: [
              {
                filename: params.brochurePdf!.fileName,
                path: brochurePath,
              },
            ],
          }
        : {}),
    });
    return {
      messageId: res.messageId,
      deliveredTo: actualTo,
      isTestMode: !isLiveSend,
    };
  }

  private async fillLeadContactForm(
    campaign: BusinessGrowthCampaign,
    lead: BusinessGrowthLead,
  ): Promise<BusinessGrowthLead['formProof'] | undefined> {
    const targetUrl = String(lead.websiteUrl || '').trim();
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return undefined;

    const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
    if (isTestEnv && !this.testHooks.fillWebForm) return undefined;

    try {
      const result = this.testHooks.fillWebForm
        ? await this.testHooks.fillWebForm({ lead, campaign })
        : await browserFormFillerService.fillWebFormAndCaptureProof({
            agentType: AgentType.BUSINESS_AGENT,
            applicantName: campaign.ownerName,
            companyName: campaign.companyName,
            email: campaign.ownerEmail,
            phone: campaign.ownerWhatsApp || '',
            websiteUrl: campaign.websiteUrl || campaign.salesRoomUrl || '',
            location: lead.location || campaign.targetRegion || 'International',
            stageOrRole: campaign.targetCustomer,
            targetRaiseOrSalary: campaign.outreachKit?.pricingSummary || 'Custom',
            oneLinePitch: campaign.outreachKit?.headline || lead.draftSubject,
            detailedPitch: lead.draftBody,
            targetPlatformName: lead.companyName,
            targetCategory: 'B2B Outreach & Partnership',
            targetApplicationUrl: targetUrl,
            referenceId: lead.receiptId,
            fileUploadPath: campaign.outreachKit?.brochurePdf?.filePath,
          });
      if (!result) return undefined;

      return {
        formDetectedOnLiveSite: result.formDetectedOnLiveSite,
        registrationCompleted: result.registrationCompleted,
        submitTriggered: result.submitTriggered,
        finalUrl: result.finalUrlAfterNavigation,
        screenshotFileName: result.screenshotFileName || undefined,
        confirmationText: result.confirmationText,
        blockedReason: result.blockedReason,
        fieldsFilledCount: result.fieldsFilled?.length || 0,
        submittedAt: result.completedAt || new Date().toISOString(),
      };
    } catch (err) {
      logger.warn(
        { err, campaignId: campaign.id, leadId: lead.id, websiteUrl: targetUrl },
        'Business Growth website contact form fill failed (continuing with email)',
      );
      return undefined;
    }
  }

  public async approveAndSendLeads(
    campaignId: string,
    params: {
      leadIds?: string[];
      overrides?: Record<string, { subject?: string; body?: string; contactEmail?: string }>;
    } = {},
  ): Promise<{ sentCount: number; sentLeadIds: string[]; errors: string[] }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);
    this.ensureSalesRoomUrls(campaign);

    const baseUrl = getPublicWebBaseUrl();
    const leads = businessGrowthStore.listLeads(campaignId);
    const targetSet = params.leadIds ? new Set(params.leadIds) : null;
    const toSend = leads.filter(
      (l) => l.status === 'PENDING_REVIEW' && (!targetSet || targetSet.has(l.id)),
    );

    const sentLeadIds: string[] = [];
    const errors: string[] = [];
    const isLiveSmtpBatch =
      !this.testHooks.sendEmail &&
      process.env.NODE_ENV !== 'test' &&
      !process.env.VITEST;

    for (let idx = 0; idx < toSend.length; idx += 1) {
      const lead = toSend[idx]!;
      const ov = params.overrides?.[lead.id];
      if (ov?.contactEmail?.trim() && isValidBusinessLeadEmail(ov.contactEmail.trim())) {
        lead.contactEmail = ov.contactEmail.trim().toLowerCase();
        lead.emailVerificationStatus = 'VERIFIED';
      }
      if (ov?.subject?.trim()) lead.draftSubject = ov.subject.trim();
      if (ov?.body?.trim()) lead.draftBody = ov.body.trim();
      if (lead.draftBody && STALE_PUBLIC_WEB_REGEX.test(lead.draftBody)) {
        lead.draftBody = lead.draftBody.replace(STALE_PUBLIC_WEB_REGEX, baseUrl);
      }

      if (!lead.qaReviewedAt && !ov?.subject?.trim() && !ov?.body?.trim()) {
        const qa = await this.evaluateAndPolishLeadDraft(
          campaign,
          {
            companyName: lead.companyName,
            websiteUrl: lead.websiteUrl,
            contactEmail: lead.contactEmail,
            contactName: lead.contactName,
            location: sanitizeSingleLeadLocation(lead.location),
            snippet: lead.snippet,
          },
          lead.draftSubject,
          lead.draftBody,
        );
        const nowQaIso = new Date().toISOString();
        lead.companyName = qa.companyName;
        lead.draftSubject = qa.subject;
        lead.draftBody = qa.body;
        lead.qaScore = qa.qualityScore;
        lead.qaReviewedAt = nowQaIso;
        lead.qaNotes = qa.issuesFixed;
        if (!qa.approved) {
          lead.status = 'SKIPPED';
          lead.updatedAt = nowQaIso;
          businessGrowthStore.saveLead(lead);
          errors.push(
            `${lead.companyName}: Blocked by AI email QA (${qa.rejectReason || 'low quality'})`,
          );
          continue;
        }
        lead.updatedAt = nowQaIso;
        businessGrowthStore.saveLead(lead);
      }

      if (sentLeadIds.length > 0 && isLiveSmtpBatch) {
        const jitterMs = 4000 + Math.floor(Math.random() * 3000);
        await new Promise((r) => setTimeout(r, jitterMs));
      }

      const cleanBody = lead.draftBody.trim();
      const formProof = await this.fillLeadContactForm(campaign, lead);
      if (formProof) {
        lead.formProof = formProof;
      }

      try {
        const sent = await this.dispatchEmail({
          to: lead.contactEmail,
          subject: lead.draftSubject,
          bodyText: cleanBody,
          brochurePdf: campaign.outreachKit?.brochurePdf,
          campaign,
          lead,
        });

        const nowIso = new Date().toISOString();
        lead.status = 'SENT';
        lead.sequenceStepSent = 1;
        lead.lastSentAt = nowIso;
        lead.nextFollowUpAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
        lead.thread.push({
          id: `out-${crypto.randomUUID().slice(0, 8)}`,
          direction: 'OUTBOUND',
          from: process.env.SMTP_FROM || campaign.ownerEmail,
          to: lead.contactEmail,
          subject: lead.draftSubject,
          body: cleanBody,
          createdAt: nowIso,
          externalMessageId: sent.messageId,
        });
        businessGrowthStore.saveLead(lead);

        imapMonitorService.recordOutboundMessage({
          receiptId: lead.receiptId,
          from: process.env.SMTP_FROM || campaign.ownerEmail,
          to: lead.contactEmail,
          subject: lead.draftSubject,
          body: cleanBody,
          companyName: lead.companyName,
          messageId: sent.messageId,
          receivedAt: nowIso,
        });

        sentLeadIds.push(lead.id);
      } catch (err: any) {
        if (isSmtpRateLimitError(err)) {
          const remaining = toSend.length - idx;
          errors.push(
            `${lead.companyName}: Mail provider temporarily rate-limited outbound sending (550 5.4.6). Paused batch with ${remaining} lead(s) safely kept in Pending Review — retry in 30–60 mins or configure RESEND_API_KEY.`,
          );
          break;
        }
        errors.push(`${lead.companyName}: ${err?.message || 'Send failed'}`);
      }
    }

    if (
      sentLeadIds.length > 0 &&
      this.repository &&
      campaign.userUid &&
      campaign.userUid !== 'guest-user'
    ) {
      await this.repository
        .deductSubmissionCredits(
          campaign.userUid,
          AgentType.BUSINESS_AGENT,
          sentLeadIds.length,
          undefined,
          campaign.userUid,
        )
        .catch(() => undefined);
    }

    businessGrowthStore.recomputeCampaignStats(campaignId);
    return { sentCount: sentLeadIds.length, sentLeadIds, errors };
  }

  public async skipLead(campaignId: string, leadId: string): Promise<BusinessGrowthLead> {
    await businessGrowthStore.ensureFresh();
    const lead = businessGrowthStore.getLead(leadId);
    if (!lead || lead.campaignId !== campaignId) throw new Error('Lead not found');
    lead.status = 'SKIPPED';
    lead.nextFollowUpAt = undefined;
    businessGrowthStore.saveLead(lead);
    businessGrowthStore.recomputeCampaignStats(campaignId);
    return lead;
  }

  public async runFollowUpSweep(
    campaignId: string,
    nowMs = Date.now(),
  ): Promise<{ followUpsSent: number; leadIds: string[] }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    if (!campaign || !campaign.outreachKit) return { followUpsSent: 0, leadIds: [] };

    const seq = campaign.outreachKit.emailSequence;
    const leads = businessGrowthStore.listLeads(campaignId);
    const eligible = leads.filter(
      (l) =>
        (l.status === 'SENT' || l.status === 'FOLLOWED_UP') &&
        l.sequenceStepSent >= 1 &&
        l.sequenceStepSent < 3 &&
        l.nextFollowUpAt &&
        Date.parse(l.nextFollowUpAt) <= nowMs,
    );

    const sentIds: string[] = [];
    for (const lead of eligible) {
      const nextStep = (lead.sequenceStepSent + 1) as 2 | 3;
      const tpl = seq[nextStep - 1];
      if (!tpl) continue;

      const effectiveLink =
        this.getEffectiveMeetingLink(campaign) || 'reply directly to schedule';
      const cleanLeadLoc = sanitizeSingleLeadLocation(lead.location);
      const vars = {
        leadCompany: lead.companyName,
        leadName: formatLeadGreetingName(lead.contactName, lead.companyName),
        leadLocation: cleanLeadLoc,
        leadMarket: cleanLeadLoc,
        leadLocationPhrase: cleanLeadLoc ? ` in ${cleanLeadLoc}` : '',
        senderName: campaign.ownerName,
        companyName: campaign.companyName,
        bookingLink: effectiveLink,
        meetingLink: effectiveLink,
      };
      const subject = renderTemplate(tpl.subject, vars);
      const bodyText = renderTemplate(tpl.body, vars).trim();

      try {
        const sent = await this.dispatchEmail({
          to: lead.contactEmail,
          subject,
          bodyText,
          campaign,
          lead,
        });
        const nowIso = new Date(nowMs).toISOString();
        lead.sequenceStepSent = nextStep;
        lead.status = 'FOLLOWED_UP';
        lead.lastSentAt = nowIso;
        lead.nextFollowUpAt =
          nextStep < 3
            ? new Date(nowMs + 4 * 24 * 60 * 60 * 1000).toISOString()
            : undefined;
        lead.thread.push({
          id: `fu-${crypto.randomUUID().slice(0, 8)}`,
          direction: 'OUTBOUND',
          from: process.env.SMTP_FROM || campaign.ownerEmail,
          to: lead.contactEmail,
          subject,
          body: bodyText,
          createdAt: nowIso,
          externalMessageId: sent.messageId,
        });
        businessGrowthStore.saveLead(lead);
        sentIds.push(lead.id);
      } catch (err) {
        logger.warn({ err, leadId: lead.id }, 'Follow-up send failed');
      }
    }

    businessGrowthStore.recomputeCampaignStats(campaignId);
    return { followUpsSent: sentIds.length, leadIds: sentIds };
  }

  public async pollInboxAndAutoReply(campaignId: string): Promise<{
    repliesProcessed: number;
    autoRepliedCount: number;
    draftedReplyCount: number;
    optedOutCount: number;
    bouncedCount: number;
    refundedCount: number;
    refundedCents: number;
    imapConnected: boolean;
    imapError?: string;
  }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);

    const deliveryConfig = await getEmailDeliveryConfig();
    const isLiveSend =
      deliveryConfig.mode === 'LIVE' && deliveryConfig.isGrowMyBusinessLive === true;
    const sharedTestEmail = (
      deliveryConfig.testRecipientEmail ||
      process.env.TEST_RECIPIENT_EMAIL ||
      'info@empiredigitals.org'
    ).toLowerCase();

    const leads = businessGrowthStore.listLeads(campaignId).filter((l) => l.sequenceStepSent >= 1);
    const lookupTargets: SubmissionLookupTarget[] = leads.map((l) => ({
      receiptId: l.receiptId,
      targetName: l.companyName,
      contactEmail: l.contactEmail,
      deliveredToEmail: isLiveSend ? l.contactEmail : sharedTestEmail,
      portalUrl: l.websiteUrl,
      agentType: 'BUSINESS_AGENT',
      messageIds: l.thread
        .filter((t) => t.direction === 'OUTBOUND' && t.externalMessageId)
        .map((t) => t.externalMessageId!),
    }));

    let inboundMessages: SubmissionThreadMessage[] = [];
    let imapConnected = true;
    let imapError: string | undefined;
    if (this.testHooks.pollImap) {
      inboundMessages = await this.testHooks.pollImap(lookupTargets);
    } else {
      const imapRes = await imapMonitorService.fetchRepliesAndInterviews({
        submissions: lookupTargets,
        lookbackDays: 14,
        limit: 40,
      });
      inboundMessages = imapRes.replies || [];
      imapConnected = imapRes.imapConnected;
      imapError = imapRes.error;
    }

    let repliesProcessed = 0;
    let autoRepliedCount = 0;
    let draftedReplyCount = 0;
    let optedOutCount = 0;
    let bouncedCount = 0;
    let refundedCount = 0;
    let refundedCents = 0;

    const refundBouncedLead = async (leadToRefund: BusinessGrowthLead): Promise<void> => {
      if (
        leadToRefund.bounceRefundedAt ||
        !this.repository ||
        !campaign.userUid ||
        campaign.userUid === 'guest-user'
      ) {
        return;
      }
      try {
        const unitCost = await this.repository.getAgentCostPerSubmissionCents(
          AgentType.BUSINESS_AGENT,
        );
        const creditRes = await this.repository.addWalletCredits(
          campaign.userUid,
          unitCost,
          `bounce-refund:${leadToRefund.receiptId.toUpperCase()}`,
          campaign.userUid,
        );
        leadToRefund.bounceRefundedAt = new Date().toISOString();
        if (creditRes.credited) {
          leadToRefund.bounceRefundedCents = unitCost;
          refundedCount += 1;
          refundedCents += unitCost;
        }
      } catch (err) {
        logger.warn(
          { err, campaignId: campaign.id, leadId: leadToRefund.id },
          'Failed to refund bounced Grow Business lead credits',
        );
      }
    };

    // Retroactively refund any already-bounced leads that were not yet refunded
    for (const existingLead of leads) {
      if (existingLead.status === 'BOUNCED' && !existingLead.bounceRefundedAt) {
        await refundBouncedLead(existingLead);
        businessGrowthStore.saveLead(existingLead);
      }
    }

    for (const msg of inboundMessages) {
      if (msg.direction !== 'INBOUND') continue;
      const fromEmailMatch = msg.from.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
      const fromEmail = fromEmailMatch?.[0]?.toLowerCase() || '';
      const fromDomain = fromEmail.split('@')[1] || '';
      const isFromSharedTestInbox = Boolean(fromEmail && fromEmail === sharedTestEmail);

      const intent = msg.isBounce
        ? 'BOUNCED'
        : classifyLeadReplyIntent(msg.subject, msg.body);

      const bodyLower = `${msg.subject}\n${msg.body}\n${msg.to}`.toLowerCase();
      const matchedLead =
        leads.find((l) => msg.receiptId && l.receiptId === msg.receiptId.toUpperCase()) ||
        (!isFromSharedTestInbox
          ? leads.find(
              (l) =>
                (fromEmail && l.contactEmail.toLowerCase() === fromEmail) ||
                (fromDomain && normalizeDomain(l.websiteUrl) === fromDomain),
            )
          : undefined) ||
        (intent === 'BOUNCED'
          ? leads.find(
              (l) => l.contactEmail && bodyLower.includes(l.contactEmail.toLowerCase()),
            )
          : undefined);
      if (!matchedLead) continue;

      const msgDedupeKey = msg.messageId || `${msg.subject}|${msg.receivedAt}`;
      const alreadyRecorded = matchedLead.thread.some(
        (t) =>
          t.direction === 'INBOUND' &&
          (t.externalMessageId === msgDedupeKey ||
            `${t.subject}|${t.createdAt}` === msgDedupeKey),
      );
      if (alreadyRecorded) continue;

      matchedLead.thread.push({
        id: `in-${crypto.randomUUID().slice(0, 8)}`,
        direction: 'INBOUND',
        from: msg.from,
        to: msg.to,
        subject: msg.subject,
        body: msg.body,
        createdAt: msg.receivedAt || new Date().toISOString(),
        intent,
        externalMessageId: msgDedupeKey,
      });
      matchedLead.nextFollowUpAt = undefined;

      if (intent === 'BOUNCED') {
        matchedLead.status = 'BOUNCED';
        matchedLead.pendingReplyDraft = undefined;
        bouncedCount += 1;
        if (matchedLead.contactEmail) {
          verifiedContactsStore.blacklistEmail(
            matchedLead.contactEmail,
            msg.bounceReason || msg.subject || 'Bounced / undeliverable',
          );
        }
        await refundBouncedLead(matchedLead);
        businessGrowthStore.saveLead(matchedLead);
        continue;
      }

      if (intent === 'AUTO_REPLY') {
        // Do NOT mark automated acknowledgments/OOO as INTERESTED and do NOT auto-reply to robots
        matchedLead.pendingReplyDraft = undefined;
        businessGrowthStore.saveLead(matchedLead);
        continue;
      }

      repliesProcessed += 1;

      if (intent === 'OPT_OUT') {
        matchedLead.status = 'OPTED_OUT';
        matchedLead.pendingReplyDraft = undefined;
        optedOutCount += 1;
        businessGrowthStore.saveLead(matchedLead);
        continue;
      }

      matchedLead.status =
        intent === 'MEETING_REQUEST'
          ? 'MEETING_BOOKED'
          : intent === 'INTERESTED'
            ? 'INTERESTED'
            : 'REPLIED';
      const replyDraft = await this.buildFaqGroundedReply(campaign, matchedLead, msg, intent);
      const replySubject = /^re:/i.test(msg.subject) ? msg.subject : `Re: ${msg.subject}`;

      if (campaign.autoReplyMode === 'AUTO_REPLY') {
        try {
          const sent = await this.dispatchEmail({
            to: fromEmail || matchedLead.contactEmail,
            subject: replySubject,
            bodyText: replyDraft,
            campaign,
            lead: matchedLead,
          });
          matchedLead.thread.push({
            id: `ar-${crypto.randomUUID().slice(0, 8)}`,
            direction: 'OUTBOUND',
            from: process.env.SMTP_FROM || campaign.ownerEmail,
            to: fromEmail || matchedLead.contactEmail,
            subject: replySubject,
            body: replyDraft,
            createdAt: new Date().toISOString(),
            externalMessageId: sent.messageId,
          });
          matchedLead.pendingReplyDraft = undefined;
          autoRepliedCount += 1;
        } catch (err) {
          logger.warn({ err, leadId: matchedLead.id }, 'Auto-reply email send failed; saving as draft');
          matchedLead.pendingReplyDraft = {
            subject: replySubject,
            body: replyDraft,
            intent,
            generatedAt: new Date().toISOString(),
          };
          draftedReplyCount += 1;
        }
      } else {
        matchedLead.pendingReplyDraft = {
          subject: replySubject,
          body: replyDraft,
          intent,
          generatedAt: new Date().toISOString(),
        };
        draftedReplyCount += 1;
      }

      businessGrowthStore.saveLead(matchedLead);
    }

    campaign.lastInboxPollAt = new Date().toISOString();
    businessGrowthStore.saveCampaign(campaign);
    businessGrowthStore.recomputeCampaignStats(campaignId);

    return {
      repliesProcessed,
      autoRepliedCount,
      draftedReplyCount,
      optedOutCount,
      bouncedCount,
      refundedCount,
      refundedCents,
      imapConnected,
      ...(imapError ? { imapError } : {}),
    };
  }

  public async approveAndSendLeadReply(
    campaignId: string,
    leadId: string,
    override?: { subject?: string; body?: string },
  ): Promise<BusinessGrowthLead> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    const lead = businessGrowthStore.getLead(leadId);
    if (!campaign || !lead || lead.campaignId !== campaignId) {
      throw new Error('Campaign or lead not found');
    }

    const effectiveLink = this.getEffectiveMeetingLink(campaign) || '';
    const draft = lead.pendingReplyDraft;
    const subject = override?.subject?.trim() || draft?.subject || `Re: ${lead.draftSubject}`;
    const body =
      override?.body?.trim() ||
      draft?.body ||
      `Hi ${formatLeadGreetingName(lead.contactName, lead.companyName)},\n\nThank you for your reply! ${effectiveLink ? `If you are ready to hear more, please click the meeting link below: ${effectiveLink}` : 'Please share two times this week that suit you for a quick call.'}\n\nBest regards,\n${campaign.ownerName}`;

    const sent = await this.dispatchEmail({
      to: lead.contactEmail,
      subject,
      bodyText: body,
      campaign,
      lead,
    });

    lead.thread.push({
      id: `ap-${crypto.randomUUID().slice(0, 8)}`,
      direction: 'OUTBOUND',
      from: process.env.SMTP_FROM || campaign.ownerEmail,
      to: lead.contactEmail,
      subject,
      body,
      createdAt: new Date().toISOString(),
      externalMessageId: sent.messageId,
    });
    lead.pendingReplyDraft = undefined;
    businessGrowthStore.saveLead(lead);
    businessGrowthStore.recomputeCampaignStats(campaignId);
    return lead;
  }

  private async buildFaqGroundedReply(
    campaign: BusinessGrowthCampaign,
    lead: BusinessGrowthLead,
    inbound: SubmissionThreadMessage,
    intent: 'MEETING_REQUEST' | 'INTERESTED' | 'QUESTION',
  ): Promise<string> {
    const kit = campaign.outreachKit || this.buildFallbackOutreachKit(campaign);
    const faqBlock = kit.faqRules
      .map((f) => `- Q: ${f.question}\n  Approved Answer: ${f.approvedAnswer}`)
      .join('\n');
    const guardBlock = kit.doNotPromiseRules.map((r) => `- ${r}`).join('\n');

    const effectiveLink = this.getEffectiveMeetingLink(campaign) || '';
    const aiPrompt = `Draft a concise, helpful B2B email reply on behalf of ${campaign.ownerName} at ${campaign.companyName} to ${lead.companyName}.
INBOUND EMAIL:
Subject: ${inbound.subject}
Body: ${inbound.body.slice(0, 1500)}

DETECTED INTENT: ${intent}
MEETING / SALES ROOM LINK: ${effectiveLink || 'Reply to confirm calendar invite'}

APPROVED FAQ ANSWERS (USE ONLY APPROVED FACTS):
${faqBlock}

STRICT DO-NOT-PROMISE RULES:
${guardBlock}

COMPANY KNOWLEDGE VAULT:
${campaign.companyKnowledgeText.slice(0, 2000)}

Return JSON ONLY:
{"body": "plain text email reply (80-130 words, warm, professional, includes the meeting link if appropriate, no markdown fences)"}`;

    const ai = await callOpenClawJson(
      aiPrompt,
      campaign.userUid || campaign.id,
      'You are an AI B2B sales representative strictly grounded in approved company FAQs and guardrails. Output ONLY valid JSON {"body": "..."}.',
      25000,
    );

    if (typeof ai?.body === 'string' && ai.body.trim().length > 20) {
      return ai.body.trim();
    }

    const lowerBody = `${inbound.subject}\n${inbound.body}`.toLowerCase();
    const matchedFaq = kit.faqRules.find((r) => {
      const qWords = r.question
        .toLowerCase()
        .split(/\W+/)
        .filter((w) => w.length >= 4);
      return qWords.some((w) => lowerBody.includes(w));
    });

    const parts = [
      `Hi ${formatLeadGreetingName(lead.contactName, lead.companyName)},`,
      '',
      `Thanks so much for getting back to us at ${campaign.companyName}!`,
      matchedFaq
        ? matchedFaq.approvedAnswer
        : `We'd love to walk the ${lead.companyName} team through how we help ${campaign.targetCustomer}.`,
      campaign.representativeTwinEnabled && campaign.salesRoomUrl
        ? `If you are ready to hear more, please click the meeting link below to speak live with our AI representative: ${campaign.salesRoomUrl}`
        : campaign.bookingLink
          ? `You can grab a convenient 15-minute slot directly on our calendar here: ${campaign.bookingLink}`
          : `Please let me know two times that suit you this week and I will send over a calendar invite.`,
      '',
      `Best regards,\n${campaign.ownerName}\n${campaign.companyName}`,
    ];
    return parts.join('\n');
  }

  public buildDailyWhatsAppReportText(campaign: BusinessGrowthCampaign): string {
    const s = businessGrowthStore.recomputeCampaignStats(campaign.id);
    const body = waCardSections([
      `*End-of-Day Boss Report · ${campaign.companyName}*`,
      waBorderedRows([
        ['Status', `\`${campaign.status}\` · ${campaign.outreachMode === 'AUTO_SEND' ? 'Auto-Send' : 'Review Queue'}`],
        ['Leads Found', `\`${s.leadsDiscovered}\` (${s.pendingReview} pending approval)`],
        ['Emails Sent', `\`${s.emailsSent}\` initial · \`${s.followUpsSent}\` follow-ups`],
        ['Replies', `\`${s.repliesReceived}\` total · \`${s.interestedLeads}\` interested`],
        ['Meetings Booked', `\`${s.meetingsBooked}\``],
      ]),
      waCallout(
        s.pendingReview > 0
          ? `${s.pendingReview} new matched B2B lead(s) are waiting in your Grow My Business queue.`
          : 'All discovered leads have been processed cleanly with strict FAQ guardrails.',
      ),
    ]);
    return body;
  }

  public async sendDailyWhatsAppReport(
    campaignId: string,
  ): Promise<{ sent: boolean; reportText: string }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);

    const reportText = this.buildDailyWhatsAppReportText(campaign);
    let sent = false;

    if (campaign.ownerWhatsApp) {
      if (this.testHooks.sendWhatsApp) {
        await this.testHooks.sendWhatsApp(campaign.ownerWhatsApp, reportText);
        sent = true;
      } else if (this.whatsappService) {
        await this.whatsappService.sendText(campaign.ownerWhatsApp, reportText);
        sent = true;
      }
    }

    campaign.lastReportDate = todayYmd();
    businessGrowthStore.saveCampaign(campaign);
    return { sent, reportText };
  }

  // ==================== PUBLIC AI TWIN SALES ROOM ====================

  public async getPublicSalesRoom(slug: string) {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaignBySalesRoomSlug(slug);
    if (!campaign) return null;
    this.ensureSalesRoomUrls(campaign);
    const kit = campaign.outreachKit || this.buildFallbackOutreachKit(campaign);

    return {
      id: campaign.id,
      salesRoomSlug: campaign.salesRoomSlug,
      salesRoomUrl: campaign.salesRoomUrl,
      companyName: campaign.companyName,
      ownerName: campaign.ownerName,
      websiteUrl: campaign.websiteUrl,
      bookingLink: campaign.bookingLink,
      targetCustomer: campaign.targetCustomer,
      targetRegion: campaign.targetRegion,
      representativeTwinEnabled: Boolean(campaign.representativeTwinEnabled),
      representativeFaceId: campaign.representativeFaceId,
      representativeFaceName: campaign.representativeFaceName || campaign.ownerName,
      representativeFaceThumbnailUrl: campaign.representativeFaceThumbnailUrl,
      representativeVoiceId: campaign.representativeVoiceId,
      representativeVoiceName: campaign.representativeVoiceName,
      representativeMaxMinutesPerCall: campaign.representativeMaxMinutesPerCall || 5,
      outreachKit: {
        headline: kit.headline,
        valueProposition: kit.valueProposition,
        services: kit.services,
        proofPoints: kit.proofPoints,
        pricingSummary: kit.pricingSummary,
        faqRules: kit.faqRules,
        brochurePdf: kit.brochurePdf
          ? {
              fileName: kit.brochurePdf.fileName,
              downloadUrl: kit.brochurePdf.downloadUrl,
              fileSizeBytes: kit.brochurePdf.fileSizeBytes,
              estimatedPages: kit.brochurePdf.estimatedPages,
              docLabel: kit.brochurePdf.docLabel,
            }
          : undefined,
      },
    };
  }

  public async answerSalesRoomQuestion(
    slug: string,
    params: {
      question: string;
      visitorName?: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    },
  ): Promise<{ ok: boolean; status?: number; error?: string; answer?: string; suggestedActions?: string[] }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaignBySalesRoomSlug(slug);
    if (!campaign) {
      return { ok: false, status: 404, error: 'Sales Room not found.' };
    }
    this.ensureSalesRoomUrls(campaign);
    const kit = campaign.outreachKit || this.buildFallbackOutreachKit(campaign);
    const repName = campaign.representativeFaceName || campaign.ownerName;

    const historyBlock = (params.history || [])
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'Prospect' : repName}: ${m.content.slice(0, 400)}`)
      .join('\n');

    const faqBlock = kit.faqRules
      .map((r) => `- Q: ${r.question}\n  A: ${r.approvedAnswer}`)
      .join('\n');
    const guardBlock = kit.doNotPromiseRules.map((r) => `- ${r}`).join('\n');

    const aiPrompt = `You are ${repName}, the official AI Sales Representative for ${campaign.companyName}, speaking live inside the ${campaign.companyName} Nexora AI Sales Room with ${params.visitorName || 'a prospective client'}.
Your mission is to clearly explain, pitch, and sell ${campaign.companyName}'s solution using ONLY verified facts below.

HEADLINE: ${kit.headline}
VALUE PROPOSITION: ${kit.valueProposition}
SERVICES: ${kit.services.join('; ')}
PROOF POINTS: ${kit.proofPoints.join('; ')}
PRICING SUMMARY: ${kit.pricingSummary || 'Custom scoped packages'}
TARGET CUSTOMER: ${campaign.targetCustomer}${campaign.targetRegion ? ` (${campaign.targetRegion})` : ''}

APPROVED FAQ ANSWERS:
${faqBlock}

STRICT DO-NOT-PROMISE GUARDRAILS:
${guardBlock}

COMPANY KNOWLEDGE VAULT:
${campaign.companyKnowledgeText.slice(0, 3500)}

${historyBlock ? `RECENT CONVERSATION:\n${historyBlock}\n` : ''}
PROSPECT QUESTION: ${params.question}

Return JSON ONLY:
{
  "answer": "Warm, persuasive, accurate 3-5 sentence sales response grounded strictly in the verified company info above, ending cleanly with a next step if appropriate.",
  "suggestedActions": ["short follow-up question 1", "short follow-up question 2"]
}`;

    const ai = await callOpenClawJson(
      aiPrompt,
      campaign.userUid || campaign.id,
      `You are ${repName}, a consultative AI sales representative for ${campaign.companyName}. Output ONLY valid JSON {"answer": "...", "suggestedActions": [...]}. Never invent unapproved discounts or false guarantees.`,
      25000,
    );

    if (typeof ai?.answer === 'string' && ai.answer.trim().length > 15) {
      return {
        ok: true,
        answer: ai.answer.trim(),
        suggestedActions: Array.isArray(ai.suggestedActions)
          ? ai.suggestedActions.map(String).filter(Boolean).slice(0, 3)
          : undefined,
      };
    }

    // Deterministic FAQ + Knowledge Vault fallback (used offline or in tests)
    const lowerQ = params.question.toLowerCase();
    const matchedFaq = kit.faqRules.find((r) => {
      const words = r.question
        .toLowerCase()
        .split(/\W+/)
        .filter((w) => w.length >= 4);
      return words.some((w) => lowerQ.includes(w));
    });

    const parts: string[] = [];
    if (matchedFaq) {
      parts.push(matchedFaq.approvedAnswer);
    } else if (/price|cost|pricing|how much|rate|package/i.test(lowerQ)) {
      parts.push(kit.pricingSummary || `We offer flexible engagement packages tailored for ${campaign.targetCustomer}.`);
    } else if (/start|onboard|timeline|long|when/i.test(lowerQ)) {
      parts.push(`We can typically onboard ${campaign.targetCustomer} within 48–72 hours after a quick discovery call.`);
    } else {
      parts.push(`${campaign.companyName} specializes in helping ${campaign.targetCustomer}. ${kit.valueProposition}`);
      if (kit.services.length > 0) {
        parts.push(`Our core deliverables include ${kit.services.slice(0, 3).join(', ')}.`);
      }
    }

    parts.push(
      campaign.bookingLink
        ? `If you'd like to move forward, you can request a tailored proposal right here or book directly at ${campaign.bookingLink}.`
        : `Feel free to use the Request Proposal / Book Human Follow-Up form on this page so ${campaign.ownerName} can follow up with exact next steps.`,
    );

    return {
      ok: true,
      answer: parts.join(' '),
      suggestedActions: [
        'How does pricing work?',
        'What deliverables are included?',
        'How quickly can we get started?',
      ],
    };
  }

  public async startSalesRoomTwinCall(
    slug: string,
    params: { visitorName?: string },
  ): Promise<{
    ok: boolean;
    status?: number;
    error?: string;
    conversationId?: string;
    conversationUrl?: string;
    replicaId?: string;
    replicaName?: string;
    maxDurationSeconds?: number;
  }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaignBySalesRoomSlug(slug);
    if (!campaign) {
      return { ok: false, status: 404, error: 'Sales Room not found.' };
    }
    this.ensureSalesRoomUrls(campaign);

    if (!campaign.representativeTwinEnabled) {
      return {
        ok: false,
        status: 403,
        error: 'Live Video AI Representative is not enabled for this Sales Room yet.',
      };
    }

    const tavusKey = await getTavusApiKey();
    if (!tavusKey) {
      return {
        ok: false,
        status: 503,
        error: 'Live video avatars require TAVUS_API_KEY in Firestore (nexora_system_config/video_agents) or on the server.',
      };
    }

    const replicaId = (campaign.representativeFaceId || 'r7473bbefa5d').trim();
    const replicaName = (campaign.representativeFaceName || campaign.ownerName || 'AI Representative').trim();
    const viewerLabel = (params.visitorName || 'Valued Guest').trim();
    const maxMinutes = Math.max(
      1,
      Math.min(30, Math.round(campaign.representativeMaxMinutesPerCall || 5)),
    );
    const maxDurationSeconds = maxMinutes * 60;
    const kit = campaign.outreachKit || this.buildFallbackOutreachKit(campaign);

    const systemPrompt = [
      `You are ${replicaName}, the official photorealistic AI Sales Representative for ${campaign.companyName}.`,
      `You are speaking live face-to-face with ${viewerLabel} inside the ${campaign.companyName} Live Sales Room.`,
      `COMPANY VALUE PROPOSITION: ${kit.headline}. ${kit.valueProposition}`,
      `CORE SERVICES: ${kit.services.join('; ')}`,
      `PROOF POINTS: ${kit.proofPoints.join('; ')}`,
      kit.pricingSummary ? `PRICING MODEL: ${kit.pricingSummary}` : '',
      `COMPANY KNOWLEDGE BASE:\n${campaign.companyKnowledgeText.slice(0, 2600)}`,
      `APPROVED FAQS:\n${kit.faqRules.map((f) => `- ${f.question}: ${f.approvedAnswer}`).join('\n')}`,
      `STRICT DO-NOT-PROMISE RULES:\n${kit.doNotPromiseRules.join('\n')}`,
      `\nSALES CALL RULES:`,
      `- Sound warm, confident, consultative, and persuasive in 2-4 natural spoken sentences per turn. Never read markdown symbols aloud.`,
      `- Clearly explain and sell ${campaign.companyName}'s offering, qualify the prospect's needs, and answer questions accurately from the facts above.`,
      `- Never invent unapproved discounts or guarantees. For custom quotes, invite them to submit their details in the Request Proposal form right beside the video or confirm a follow-up with ${campaign.ownerName}.`,
      `- SMART CALL WRAP-UP: This session has a strict ${maxMinutes}-minute cap. Whenever the prospect says goodbye, says they have no more questions, or is ready to wrap up, thank them warmly in one short sentence and finish by saying "Ending our session now." so the call closes automatically.`,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const personaPayload: Record<string, any> = {
        persona_name: `Sales Twin - ${campaign.companyName}`.slice(0, 80),
        pipeline_mode: 'full',
        system_prompt: systemPrompt.slice(0, 6000),
        context: `Company: ${campaign.companyName}. Target customer: ${campaign.targetCustomer}. Prospect: ${viewerLabel}.`,
        default_replica_id: replicaId,
      };
      if (campaign.representativeVoiceId) {
        personaPayload.layers = {
          tts: {
            voice_id: campaign.representativeVoiceId,
          },
        };
      }

      const personaRes = await fetch('https://tavusapi.com/v2/personas', {
        method: 'POST',
        headers: {
          'x-api-key': tavusKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(personaPayload),
        signal: AbortSignal.timeout(15000),
      });

      let personaId: string | undefined;
      if (personaRes.ok) {
        const pJson = (await personaRes.json()) as { persona_id?: string };
        personaId = pJson.persona_id;
      }

      const convPayload: Record<string, any> = {
        replica_id: replicaId,
        conversation_name: `Sales Room: ${campaign.companyName} — ${viewerLabel}`.slice(0, 100),
        conversational_context: systemPrompt.slice(0, 4000),
        custom_greeting: `Hi ${viewerLabel}! Welcome to ${campaign.companyName}. I'm ${replicaName}, your AI representative. Thank you for clicking through — I'd love to walk you through how we help ${campaign.targetCustomer} and answer any questions you have. What sparked your interest today?`,
        properties: {
          max_call_duration: maxDurationSeconds,
          participant_left_timeout: 15,
          participant_absent_timeout: 45,
        },
      };
      if (personaId) {
        convPayload.persona_id = personaId;
      }

      const convRes = await fetch('https://tavusapi.com/v2/conversations', {
        method: 'POST',
        headers: {
          'x-api-key': tavusKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(convPayload),
        signal: AbortSignal.timeout(15000),
      });

      if (!convRes.ok) {
        const errText = await convRes.text().catch(() => '');
        return {
          ok: false,
          status: 502,
          error: `Could not launch live AI Representative video call (${convRes.status}): ${errText.slice(0, 180)}`,
        };
      }

      const convJson = (await convRes.json()) as {
        conversation_id?: string;
        conversation_url?: string;
      };

      return {
        ok: true,
        conversationId: convJson.conversation_id,
        conversationUrl: convJson.conversation_url,
        replicaId,
        replicaName,
        maxDurationSeconds,
      };
    } catch (err: any) {
      return {
        ok: false,
        status: 502,
        error: err?.message || 'Failed to connect live AI Representative.',
      };
    }
  }

  public async endSalesRoomTwinCall(conversationId: string): Promise<void> {
    const tavusKey = await getTavusApiKey();
    if (!tavusKey || !conversationId) return;
    try {
      await fetch(`https://tavusapi.com/v2/conversations/${encodeURIComponent(conversationId)}/end`, {
        method: 'POST',
        headers: { 'x-api-key': tavusKey },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      // non-fatal
    }
  }

  public async bookSalesRoomCallback(
    slug: string,
    params: {
      name: string;
      email: string;
      company?: string;
      phone?: string;
      notes?: string;
    },
  ): Promise<{ ok: boolean; status?: number; error?: string; lead?: BusinessGrowthLead }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaignBySalesRoomSlug(slug);
    if (!campaign) {
      return { ok: false, status: 404, error: 'Sales Room not found.' };
    }
    this.ensureSalesRoomUrls(campaign);

    const email = params.email.trim().toLowerCase();
    const existingLeads = businessGrowthStore.listLeads(campaign.id);
    let lead = existingLeads.find((l) => l.contactEmail.toLowerCase() === email);
    const nowIso = new Date().toISOString();
    const noteBody = [
      `Sales Room follow-up requested by ${params.name.trim()}${params.company ? ` (${params.company.trim()})` : ''}.`,
      params.phone ? `Phone: ${params.phone.trim()}` : '',
      params.notes ? `Notes: ${params.notes.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    if (lead) {
      lead.status = 'MEETING_BOOKED';
      lead.contactName = lead.contactName || params.name.trim();
      if (params.phone?.trim()) lead.phone = params.phone.trim();
      lead.nextFollowUpAt = undefined;
      lead.thread.push({
        id: `sr-${crypto.randomUUID().slice(0, 8)}`,
        direction: 'INBOUND',
        from: `${params.name.trim()} <${email}>`,
        to: campaign.ownerEmail,
        subject: `Live Sales Room Callback Request — ${params.company || params.name}`,
        body: noteBody,
        createdAt: nowIso,
        intent: 'MEETING_REQUEST',
      });
      businessGrowthStore.saveLead(lead);
    } else {
      lead = {
        id: `lead-${crypto.randomUUID().slice(0, 10)}`,
        campaignId: campaign.id,
        userUid: campaign.userUid,
        receiptId: businessGrowthStore.newReceiptId(),
        companyName: params.company?.trim() || `${params.name.trim()}`,
        contactEmail: email,
        contactName: params.name.trim(),
        phone: params.phone?.trim() || undefined,
        location: campaign.targetRegion,
        source: 'ai_sales_room',
        fitScore: 95,
        fitReason: 'Booked live callback directly from AI Representative Sales Room',
        status: 'MEETING_BOOKED',
        sequenceStepSent: 0,
        draftSubject: `Sales Room Follow-Up — ${campaign.companyName}`,
        draftBody: noteBody,
        thread: [
          {
            id: `sr-${crypto.randomUUID().slice(0, 8)}`,
            direction: 'INBOUND',
            from: `${params.name.trim()} <${email}>`,
            to: campaign.ownerEmail,
            subject: `Live Sales Room Callback Request — ${params.company || params.name}`,
            body: noteBody,
            createdAt: nowIso,
            intent: 'MEETING_REQUEST',
          },
        ],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      businessGrowthStore.saveLead(lead);
    }

    businessGrowthStore.recomputeCampaignStats(campaign.id);

    if (campaign.ownerWhatsApp) {
      const alertText = `*New Sales Room Booking · ${campaign.companyName}*\nProspect: ${params.name.trim()}${params.company ? ` (${params.company.trim()})` : ''}\nEmail: ${email}${params.phone ? `\nPhone: ${params.phone.trim()}` : ''}${params.notes ? `\nNotes: ${params.notes.trim()}` : ''}`;
      if (this.testHooks.sendWhatsApp) {
        await this.testHooks.sendWhatsApp(campaign.ownerWhatsApp, alertText).catch(() => undefined);
      } else if (this.whatsappService) {
        await this.whatsappService.sendText(campaign.ownerWhatsApp, alertText).catch(() => undefined);
      }
    }

    return { ok: true, lead };
  }

  public async generateSelfPromoSocialPosts(campaignId: string): Promise<{
    linkedin: string;
    facebook: string;
    whatsapp: string;
    x: string;
  }> {
    await businessGrowthStore.ensureFresh();
    const campaign = businessGrowthStore.getCampaign(campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);
    this.ensureSalesRoomUrls(campaign);

    const link = this.getEffectiveMeetingLink(campaign) || getPublicWebBaseUrl();
    const headline = campaign.outreachKit?.headline || `${campaign.companyName} for ${campaign.targetCustomer}`;
    const valueProp = campaign.outreachKit?.valueProposition || campaign.companyKnowledgeText.slice(0, 260);
    const regionText = campaign.targetRegion ? ` across ${campaign.targetRegion}` : '';

    const fallback = {
      linkedin: `${headline}\n\n${valueProp}\n\nBuilt for ${campaign.targetCustomer}${regionText}.\n\nExplore our interactive overview & talk live with our AI representative:\n${link}`,
      facebook: `🚀 ${headline}\n\n${valueProp}\n\n👉 Try it live or connect with ${campaign.companyName} here: ${link}`,
      whatsapp: `*${campaign.companyName}*\n${headline}\n\n${valueProp}\n\nSee how it works live:\n${link}`,
      x: `${headline} — built for ${campaign.targetCustomer}${regionText}. See it live: ${link}`,
    };

    if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
      return fallback;
    }

    const ai = await callOpenClawJson(
      `Write 4 crisp, authentic promotional social posts for "${campaign.companyName}" targeting "${campaign.targetCustomer}"${regionText}.
VALUE PROPOSITION: ${valueProp}
CALL TO ACTION LINK (MUST include verbatim): ${link}
Return ONLY valid JSON:
{
  "linkedin": "120-180 word LinkedIn post with a strong hook and CTA link",
  "facebook": "80-120 word friendly Facebook post with CTA link",
  "whatsapp": "60-90 word WhatsApp Status/Channel broadcast using *bold* highlights and CTA link",
  "x": "max 260 char punchy X/Twitter post with CTA link"
}`,
      campaign.userUid || campaign.id,
      'You are a sharp B2B & community growth marketer. Output ONLY valid JSON.',
      12000,
    ).catch(() => null);

    return {
      linkedin: typeof ai?.linkedin === 'string' && ai.linkedin.trim() ? ai.linkedin.trim() : fallback.linkedin,
      facebook: typeof ai?.facebook === 'string' && ai.facebook.trim() ? ai.facebook.trim() : fallback.facebook,
      whatsapp: typeof ai?.whatsapp === 'string' && ai.whatsapp.trim() ? ai.whatsapp.trim() : fallback.whatsapp,
      x: typeof ai?.x === 'string' && ai.x.trim() ? ai.x.trim() : fallback.x,
    };
  }
}

export const businessGrowthService = new BusinessGrowthService();
