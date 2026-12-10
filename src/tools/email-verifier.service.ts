import dns from 'dns/promises';
import net from 'net';
import { AgentType } from '../database/types';
import { logger } from '../utils/logger';
import { callOpenClawJson } from './cv-ai-matcher.service';
import { verifiedContactsStore } from './verified-contacts.store';

export type OutreachPurpose = 'JOB' | 'VISA' | 'SCHOLARSHIP' | 'INVESTOR' | 'BUSINESS';

export interface EmailCandidateContext {
  email: string;
  sourceUrl?: string;
  pageTitle?: string;
  isMailto?: boolean;
  contextSnippet: string;
}

export interface EmailVerificationTarget {
  id: string;
  organizationName: string;
  websiteUrl?: string;
  targetRoleOrTopic?: string;
  country?: string;
  industryTags?: string[];
  purpose: OutreachPurpose;
  pageSummary?: string;
  candidates: EmailCandidateContext[];
}

export interface EmailVerificationDecision {
  id: string;
  approved: boolean;
  selectedEmail?: string;
  confidence: number;
  recipientType:
    | 'DEDICATED_TEAM'
    | 'NAMED_DECISION_MAKER'
    | 'GENERAL_SMB_INBOX'
    | 'REJECTED';
  reason: string;
  verifiedBy: 'AI' | 'CONSERVATIVE_FALLBACK' | 'BLOCKED_PREFILTER';
}

export type MxResolverFn = (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;
export type AiJsonRunnerFn = (
  prompt: string,
  customerId?: string,
  systemInstructions?: string,
) => Promise<Record<string, any> | null>;

const AGGREGATOR_AND_NOISE_DOMAINS = [
  'adzuna.',
  'remotive.com',
  'arbeitnow.com',
  'jobicy.com',
  'themuse.com',
  'indeed.com',
  'linkedin.com',
  'glassdoor.',
  'ziprecruiter.',
  'monster.',
  'careerjet.',
  'pnet.co.za',
  'careers24.com',
  'gumtree.',
  'bizcommunity.',
  'recruit.net',
  'jooble.',
  'talent.com',
  'neuvoo.',
  'simplyhired.',
  'sentry.io',
  'wixpress.com',
  'example.com',
  'schema.org',
  'w3.org',
  'googleapis.com',
  'cloudflare.com',
  'duckduckgo.com',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'youtube.com',
  'tiktok.com',
];

const PLACEHOLDER_EMAIL_DOMAINS = new Set([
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
  'adzuna.co.uk',
  'adzuna.com',
  'sentry.io',
  'wixpress.com',
  'verified-tech-partner.io',
  'fintech-scaleup.co.uk',
  'relocate-employer.com',
  'myworkday.com',
  'icims.com',
  'taleo.net',
]);

const PLACEHOLDER_EMAIL_LOCAL_PATTERN =
  /^(your\.?email|your-?name|firstname\.lastname|name|user|test|sample|placeholder|portal-intake|example|someone|email)$/i;

const HARD_BLOCKED_LOCAL_PATTERN =
  /^(?:noreply|no-reply|donotreply|mailer-daemon|postmaster|support|privacy|legal|dmca|reportfraud|fraud|abuse|security|phishing|whistleblow\w*|ethics|compliance|ombud\w*|complaints?|customercare|customer\.?care|customerservice|customer\.?service|clientcare|client\.?service|helpdesk|claims?|insureinfo|billing|accounts?|payments?|orders?|returns?|refunds?|reservations?|bookings?|press|media|pr|newsroom|communications?|comms|investor\.?relations?|ir|shareholders?|informationofficer|popia|gdpr|dpo|webmaster|hostmaster|ccc|care|feedback|unsubscribe|newsletter|marketing|alerts?|notifications?|mp-dev|contactus|sales|shop|store|eeo|accommodations?|accessibility)$/i;

const HARD_BLOCKED_SUBSTRING_PATTERN =
  /(?:privacy|dataprotection|data[-_.]?protection|gdpr|popia|dpo|compliance|legal|dmca|copyright|reportfraud|fraud|phishing|abuse|infosec|security|whistleblow|ethics|ombud|complaint|customercare|customer[-_.]?care|customer[-_.]?service|client[-_.]?care|client[-_.]?service|helpdesk|support|insureinfo|billing|refund|returns?|investor[-_.]?relations|information[-_.]?officer|accessibility|accessible|accommodat|disabilit|unsubscribe|opt[-_.]?out|no[-_.]?reply|do[-_.]?not[-_.]?reply|postmaster|webmaster|hostmaster|press|newsroom|media[-_.]?relations|renaultcare)/i;

const NEGATIVE_CONTEXT_PATTERN =
  /\b(?:do\s+not\s+send\s+(?:cv|cvs|resumes?|applications?)|no\s+(?:cv|cvs|resumes?|job\s+applications?)|we\s+do\s+not\s+accept\s+applications?\s+(?:by|via)\s+email|privacy\s+officer|data\s+protection|popia|gdpr|whistleblow|report\s+fraud|complaints?\s+only|customer\s+complaints?|website\s+(?:designed|built|developed|created|powered)\s+by|site\s+by|web\s+design\s+by|press\s+inquiries|media\s+inquiries|investor\s+relations|for\s+billing|for\s+invoices?|disability\s+accommodation|reasonable\s+accommodation)\b/i;

const PURPOSE_DEDICATED_LOCAL_PATTERNS: Record<OutreachPurpose, RegExp> = {
  JOB: /^(?:careers?|jobs?|hr|human[-_.]?resources?|recruitment|recruit(?:ers?|ing)?|recrutement|recrutamento|rrhh|karriere|bewerbung|talent|talentacquisition|hiring|apply|applications?|people|cv|cvs|vacancies|opportunities|staffing|resumes?|work|join(?:theteam)?|ta)$/i,
  VISA: /^(?:visas?|immigration|relocation|mobility|global[-_.]?mobility|consult(?:ation|ing)?|careers?|jobs?|talent|recruitment|hr|apply|enquiries|inquiries)$/i,
  SCHOLARSHIP: /^(?:admissions?|scholarships?|bursaries?|finaid|financial[-_.]?aid|fellowships?|grants?|study|grad(?:uate)?|international|scholars?|funding|apply)$/i,
  INVESTOR: /^(?:pitch(?:es)?|deals?|deal[-_.]?flow|invest(?:ments?|ors?)?|founders?|ventures?|accelerator|startups?|apply|applications?|submissions?|funding|seed|partners?)$/i,
  BUSINESS: /^(?:business|partnerships?|apply|enquiries|inquiries|info|contact|hello|office|admin)$/i,
};

const GENERAL_SMB_LOCAL_PATTERN = /^(?:info|contact|hello|enquiries|inquiries|admin|office|reception|team|general|mail)$/i;

export function mapAgentTypeToOutreachPurpose(agentType?: AgentType | string): OutreachPurpose {
  switch (agentType) {
    case AgentType.JOB_AGENT:
    case 'JOB_AGENT':
      return 'JOB';
    case AgentType.VISA_AGENT:
    case 'VISA_AGENT':
      return 'VISA';
    case AgentType.EDUCATION_AGENT:
    case 'EDUCATION_AGENT':
      return 'SCHOLARSHIP';
    case AgentType.INVESTOR_AGENT:
    case 'INVESTOR_AGENT':
      return 'INVESTOR';
    default:
      return 'BUSINESS';
  }
}

export function isNoiseOrAggregatorHost(hostOrEmail: string): boolean {
  const lower = String(hostOrEmail || '').toLowerCase();
  return AGGREGATOR_AND_NOISE_DOMAINS.some((d) => lower.includes(d));
}

/**
 * Layer 1 fast pre-filter: rejects invalid syntax, asset filenames, placeholders,
 * aggregator domains, and hard-blocked non-outreach departments (privacy, legal, fraud, etc.).
 */
export function isPreFilterValidEmail(email?: string): email is string {
  if (!email) return false;
  const clean = email.trim().toLowerCase();
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(clean)) return false;
  if (/\.(png|jpg|jpeg|gif|svg|webp|css|js|ico|woff|woff2|ttf|eot|map|json|xml)$/i.test(clean)) {
    return false;
  }
  const [localPart = '', domain = ''] = clean.split('@');
  if (localPart.length < 2 || localPart.length > 64) return false;
  if (PLACEHOLDER_EMAIL_LOCAL_PATTERN.test(localPart)) return false;
  if (HARD_BLOCKED_LOCAL_PATTERN.test(localPart)) return false;
  if (HARD_BLOCKED_SUBSTRING_PATTERN.test(localPart)) return false;
  if (PLACEHOLDER_EMAIL_DOMAINS.has(domain)) return false;
  if (isNoiseOrAggregatorHost(domain)) return false;
  if (verifiedContactsStore.isBlacklisted(clean)) return false;
  return true;
}

function cleanSnippetText(raw: string): string {
  return String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#039;|&apos;/gi, "'")
    .replace(/&#64;|&#x40;|&commat;/gi, '@')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeHtmlForEmailScan(rawHtml: string): string {
  return String(rawHtml || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/&#64;|&#x40;|&commat;/gi, '@');
}

function htmlToBlockSeparatedText(sanitizedHtml: string): string {
  return sanitizedHtml
    .replace(/<\/?(?:p|div|li|tr|td|th|h[1-6]|br|section|article|footer|header|nav|aside|blockquote|dt|dd)\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#039;|&apos;/gi, "'")
    .replace(/\s*\|\s*(?:\|\s*)+/g, ' | ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractHtmlTitle(html: string): string | undefined {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = m ? cleanSnippetText(m[1] || '') : '';
  return title ? title.slice(0, 120) : undefined;
}

function combineSnippets(existing: string, incoming: string, maxLen = 280): string {
  const a = existing.trim();
  const b = incoming.trim();
  if (!a) return b.slice(0, maxLen);
  if (!b) return a.slice(0, maxLen);
  const aLower = a.toLowerCase();
  const bLower = b.toLowerCase();
  if (aLower.includes(bLower.slice(0, 40))) return a.slice(0, maxLen);
  if (bLower.includes(aLower.slice(0, 40))) return b.slice(0, maxLen);
  // Keep both if they add different context (e.g. one mentions careers, another mentions warning/footer)
  const combined = `${a} // ${b}`;
  return combined.length <= maxLen ? combined : `${a.slice(0, 135)} // ${b.slice(0, 135)}`;
}

/**
 * Extracts ALL pre-filter-valid candidate emails from HTML or plain text
 * along with the surrounding visible text, anchor label, page title, and URL
 * so the AI Gatekeeper can judge what department/organization each email belongs to.
 */
export function extractEmailCandidatesWithContext(
  rawContent: string,
  options?: {
    sourceUrl?: string;
    pageTitle?: string;
    maxCandidates?: number;
  },
): EmailCandidateContext[] {
  if (!rawContent || typeof rawContent !== 'string') return [];

  const sanitized = sanitizeHtmlForEmailScan(rawContent);
  const pageTitle = options?.pageTitle || extractHtmlTitle(rawContent);
  const sourceUrl = options?.sourceUrl;
  const maxCandidates = options?.maxCandidates ?? 12;

  const map = new Map<string, EmailCandidateContext>();

  const upsert = (emailRaw: string, snippet: string, isMailto: boolean) => {
    const email = emailRaw.trim().replace(/[.,;:)>\]"']+$/, '').toLowerCase();
    if (!isPreFilterValidEmail(email)) return;
    const cleanSnippet = snippet.replace(/\s+/g, ' ').trim().slice(0, 280);
    const existing = map.get(email);
    if (!existing) {
      map.set(email, {
        email,
        sourceUrl,
        pageTitle,
        isMailto,
        contextSnippet: cleanSnippet || email,
      });
    } else {
      existing.isMailto = Boolean(existing.isMailto || isMailto);
      existing.contextSnippet = combineSnippets(existing.contextSnippet, cleanSnippet);
      if (!existing.sourceUrl && sourceUrl) existing.sourceUrl = sourceUrl;
      if (!existing.pageTitle && pageTitle) existing.pageTitle = pageTitle;
    }
  };

  // Pass 1: Extract mailto: anchors with anchor text + nearby HTML neighborhood
  const safeDecode = (s: string): string => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const mailtoAnchorRegex =
    /<a\b[^>]*href=["']mailto:([^"'?#\s]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let anchorMatch: RegExpExecArray | null;
  while ((anchorMatch = mailtoAnchorRegex.exec(sanitized)) !== null) {
    const rawAddr = safeDecode(anchorMatch[1] || '').split(',')[0] || '';
    const anchorText = cleanSnippetText(anchorMatch[2] || '');
    const startIdx = Math.max(0, anchorMatch.index - 220);
    const endIdx = Math.min(sanitized.length, anchorMatch.index + anchorMatch[0].length + 220);
    const surrounding = htmlToBlockSeparatedText(sanitized.slice(startIdx, endIdx));
    const snippet =
      anchorText && !surrounding.toLowerCase().includes(anchorText.toLowerCase())
        ? `[Link: ${anchorText}] ${surrounding}`
        : surrounding || anchorText;
    upsert(rawAddr, snippet, true);
  }

  // Pass 2: Extract any bare mailto: occurrences not inside <a> tags
  const bareMailtoRegex = /mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
  let bareMatch: RegExpExecArray | null;
  while ((bareMatch = bareMailtoRegex.exec(sanitized)) !== null) {
    const startIdx = Math.max(0, bareMatch.index - 180);
    const endIdx = Math.min(sanitized.length, bareMatch.index + bareMatch[0].length + 180);
    const surrounding = htmlToBlockSeparatedText(sanitized.slice(startIdx, endIdx));
    upsert(bareMatch[1] || '', surrounding, true);
  }

  // Pass 3: Scan visible block-separated text for all email addresses with 130 chars before & after
  const visibleText = htmlToBlockSeparatedText(sanitized);
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  let textMatch: RegExpExecArray | null;
  while ((textMatch = emailRegex.exec(visibleText)) !== null) {
    const addr = textMatch[0];
    const startIdx = Math.max(0, textMatch.index - 130);
    const endIdx = Math.min(visibleText.length, textMatch.index + addr.length + 130);
    const snippet = visibleText.slice(startIdx, endIdx).trim();
    upsert(addr, snippet, false);
  }

  return Array.from(map.values()).slice(0, maxCandidates);
}

function pagePriorityScore(sourceUrl?: string): number {
  const u = (sourceUrl || '').toLowerCase();
  if (/\/(?:careers?|jobs?|vacancies|recruitment|hiring|join|admissions?|scholarships?|bursaries|pitch|founders?|immigration|relocation)\b/.test(u)) {
    return 3;
  }
  if (/\/(?:apply|contact|team|about)\b/.test(u)) {
    return 2;
  }
  return 1;
}

/**
 * Merges candidate emails scraped across multiple pages of the same organization,
 * keeping the highest-priority source page and combining informative context snippets.
 */
export function mergeEmailCandidates(
  ...candidateLists: Array<EmailCandidateContext[] | undefined>
): EmailCandidateContext[] {
  const byEmail = new Map<string, EmailCandidateContext>();

  for (const list of candidateLists) {
    if (!list) continue;
    for (const item of list) {
      const email = item.email.trim().toLowerCase();
      if (!isPreFilterValidEmail(email)) continue;
      const existing = byEmail.get(email);
      if (!existing) {
        byEmail.set(email, { ...item, email });
      } else {
        const existingPri = pagePriorityScore(existing.sourceUrl);
        const incomingPri = pagePriorityScore(item.sourceUrl);
        if (incomingPri > existingPri) {
          existing.sourceUrl = item.sourceUrl;
          existing.pageTitle = item.pageTitle || existing.pageTitle;
        }
        existing.isMailto = Boolean(existing.isMailto || item.isMailto);
        existing.contextSnippet = combineSnippets(existing.contextSnippet, item.contextSnippet);
      }
    }
  }

  return Array.from(byEmail.values())
    .sort((a, b) => {
      const priDiff = pagePriorityScore(b.sourceUrl) - pagePriorityScore(a.sourceUrl);
      if (priDiff !== 0) return priDiff;
      return Number(Boolean(b.isMailto)) - Number(Boolean(a.isMailto));
    })
    .slice(0, 8);
}

/**
 * Discovers real same-origin subpages (e.g. /about/careers, /contact-us, /admissions, /pitch)
 * from a fetched homepage so we scrape actual hiring/admissions/pitch pages instead of relying on fixed paths.
 */
export function discoverRelevantSubpageUrls(
  homeHtml: string,
  baseUrl: string,
  purpose: OutreachPurpose,
  alreadyFetchedUrls: string[] = [],
  maxLinks = 2,
): string[] {
  if (!homeHtml || !baseUrl) return [];
  let baseOrigin = '';
  try {
    baseOrigin = new URL(baseUrl).origin;
  } catch {
    return [];
  }

  const fetchedSet = new Set(
    alreadyFetchedUrls.map((u) => u.trim().toLowerCase().replace(/\/+$/, '')),
  );
  fetchedSet.add(baseUrl.trim().toLowerCase().replace(/\/+$/, ''));

  const primaryRegexByPurpose: Record<OutreachPurpose, RegExp> = {
    JOB: /\b(?:careers?|jobs?|vacanc(?:y|ies)|join[- ]?(?:us|our[- ]?team)|work[- ]?with[- ]?us|hiring|recruit(?:ment|ing)?|talent|opportunities)\b/i,
    VISA: /\b(?:immigration|relocation|visas?|mobility|careers?|consult(?:ation)?)\b/i,
    SCHOLARSHIP: /\b(?:scholarships?|bursar(?:y|ies)|admissions?|financial[- ]?aid|funding|fellowships?|grants?|international)\b/i,
    INVESTOR: /\b(?:pitch|founders?|submit|ventures?|accelerator|apply|invest(?:ment|ing)?|team)\b/i,
    BUSINESS: /\b(?:partnerships?|apply|contact)\b/i,
  };
  const secondaryRegex = /\b(?:contact(?:[- ]?us)?|get[- ]?in[- ]?touch|apply)\b/i;
  const ignorePathRegex =
    /(?:\.(?:pdf|png|jpe?g|gif|svg|webp|zip|docx?|xlsx?|mp4|mp3)|\/(?:privacy|terms|cookie|legal|login|signin|signup|register|cart|checkout|blog|news|press|wp-content|wp-json))\b/i;

  const primaryRegex = primaryRegexByPurpose[purpose];
  const scored = new Map<string, number>();
  const linkRegex = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRegex.exec(homeHtml)) !== null) {
    const rawHref = (m[1] || '').trim();
    if (!rawHref || /^(?:mailto:|tel:|javascript:)/i.test(rawHref)) continue;
    const anchorText = cleanSnippetText(m[2] || '');
    let resolved: URL;
    try {
      resolved = new URL(rawHref, baseUrl);
    } catch {
      continue;
    }
    if (resolved.origin !== baseOrigin) continue;
    if (!/^https?:$/i.test(resolved.protocol)) continue;
    const normalized = `${resolved.origin}${resolved.pathname}`.replace(/\/+$/, '');
    const normLower = normalized.toLowerCase();
    if (fetchedSet.has(normLower)) continue;
    if (ignorePathRegex.test(resolved.pathname)) continue;

    const hay = `${resolved.pathname.replace(/[-_/]+/g, ' ')} ${anchorText}`;
    let score = 0;
    if (primaryRegex.test(hay)) score = 10;
    else if (secondaryRegex.test(hay)) score = 5;

    if (score > 0 && (!scored.has(normalized) || scored.get(normalized)! < score)) {
      scored.set(normalized, score);
    }
  }

  return Array.from(scored.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxLinks)
    .map(([url]) => url);
}

// Layer 2: Cached DNS MX verification
interface MxCacheEntry {
  valid: boolean;
  reason: string;
  checkedAt: number;
}
const MX_CACHE_TTL_MS = 60 * 60 * 1000;
const mxCache = new Map<string, MxCacheEntry>();

export function clearMxCacheForTest(): void {
  mxCache.clear();
}

export async function hasValidMailDomain(
  emailOrDomain: string,
  options?: {
    resolver?: MxResolverFn;
    timeoutMs?: number;
    skipCache?: boolean;
  },
): Promise<{ valid: boolean; reason: string }> {
  const domain = String(emailOrDomain || '')
    .trim()
    .toLowerCase()
    .replace(/^.*@/, '')
    .replace(/^www\./, '');
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    return { valid: false, reason: 'invalid_domain_syntax' };
  }
  if (PLACEHOLDER_EMAIL_DOMAINS.has(domain) || isNoiseOrAggregatorHost(domain)) {
    return { valid: false, reason: 'blocked_domain' };
  }

  const now = Date.now();
  if (!options?.skipCache) {
    const cached = mxCache.get(domain);
    if (cached && now - cached.checkedAt < MX_CACHE_TTL_MS) {
      return { valid: cached.valid, reason: cached.reason };
    }
  }

  // Avoid real network DNS calls in unit tests unless a custom resolver is explicitly supplied
  if (!options?.resolver && (process.env.NODE_ENV === 'test' || process.env.VITEST)) {
    return { valid: true, reason: 'test_mode_skip' };
  }

  const resolver = options?.resolver ?? dns.resolveMx;
  const timeoutMs = options?.timeoutMs ?? 3000;

  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const records = await Promise.race([
      resolver(domain),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('DNS MX timeout'), { code: 'ETIMEOUT' })), timeoutMs);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });

    const usableRecords = (records || []).filter(
      (r) => typeof r?.exchange === 'string' && r.exchange.trim() !== '' && r.exchange.trim() !== '.',
    );
    const result =
      usableRecords.length > 0
        ? { valid: true, reason: `mx_ok:${usableRecords[0]!.exchange}` }
        : { valid: false, reason: 'no_usable_mx_records' };

    if (!options?.skipCache) {
      mxCache.set(domain, { ...result, checkedAt: now });
    }
    return result;
  } catch (err: any) {
    const code = String(err?.code || '').toUpperCase();
    // Definite non-existent or non-mail domains
    if (code === 'ENOTFOUND' || code === 'NXDOMAIN' || code === 'ENODATA' || code === 'NODATA') {
      const result = { valid: false, reason: `dns_${code.toLowerCase()}` };
      if (!options?.skipCache) {
        mxCache.set(domain, { ...result, checkedAt: now });
      }
      return result;
    }
    // Transient timeout / resolver hiccup -> fail-open so temporary DNS slowness doesn't drop all targets
    return { valid: true, reason: `dns_transient_skip:${code || 'unknown'}` };
  }
}

export interface MailboxReachabilityResult {
  reachable: boolean;
  definitive: boolean;
  reason: string;
  mxHost?: string;
}

export type SmtpProbeFn = (
  mxHost: string,
  targetEmail: string,
  timeoutMs: number,
) => Promise<{ accepted: boolean; definitive: boolean; reason: string }>;

const mailboxProbeCache = new Map<string, MailboxReachabilityResult & { checkedAt: number }>();
const MAILBOX_PROBE_TTL_MS = 30 * 60 * 1000;

export function resetMailboxProbeCacheForTests(): void {
  mailboxProbeCache.clear();
}

async function defaultSmtpRcptProbe(
  mxHost: string,
  targetEmail: string,
  timeoutMs: number,
): Promise<{ accepted: boolean; definitive: boolean; reason: string }> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: mxHost, port: 25 });
    let settled = false;
    let buffer = '';
    let step: 'GREETING' | 'EHLO' | 'MAIL_FROM' | 'RCPT_TO' | 'DONE' = 'GREETING';

    const finish = (res: { accepted: boolean; definitive: boolean; reason: string }) => {
      if (settled) return;
      settled = true;
      try {
        socket.write('QUIT\r\n');
      } catch {
        // ignore
      }
      socket.destroy();
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({ accepted: true, definitive: false, reason: 'smtp_probe_timeout' });
    }, timeoutMs);

    socket.on('error', (err: any) => {
      clearTimeout(timer);
      finish({
        accepted: true,
        definitive: false,
        reason: `smtp_probe_unreachable:${String(err?.code || err?.message || 'err')}`,
      });
    });

    const handleReply = (code: number, line: string) => {
      if (step === 'GREETING') {
        if (code >= 200 && code < 400) {
          step = 'EHLO';
          socket.write('EHLO empiredigitals.org\r\n');
        } else {
          clearTimeout(timer);
          finish({ accepted: true, definitive: false, reason: `smtp_greeting_${code}` });
        }
      } else if (step === 'EHLO') {
        if (code >= 200 && code < 400) {
          step = 'MAIL_FROM';
          const sender = process.env.SMTP_FROM || 'mrdocs@empiredigitals.org';
          socket.write(`MAIL FROM:<${sender}>\r\n`);
        } else {
          clearTimeout(timer);
          finish({ accepted: true, definitive: false, reason: `smtp_ehlo_${code}` });
        }
      } else if (step === 'MAIL_FROM') {
        if (code >= 200 && code < 400) {
          step = 'RCPT_TO';
          socket.write(`RCPT TO:<${targetEmail}>\r\n`);
        } else {
          clearTimeout(timer);
          finish({ accepted: true, definitive: false, reason: `smtp_mail_from_${code}` });
        }
      } else if (step === 'RCPT_TO') {
        step = 'DONE';
        clearTimeout(timer);
        if (code === 250 || code === 251) {
          finish({ accepted: true, definitive: true, reason: 'smtp_rcpt_250' });
        } else if (code >= 550 && code <= 559) {
          finish({
            accepted: false,
            definitive: true,
            reason: `smtp_rcpt_${code}:${line.slice(0, 80)}`,
          });
        } else {
          finish({ accepted: true, definitive: false, reason: `smtp_rcpt_soft_${code}` });
        }
      }
    };

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const m = /^(\d{3})([\s-])(.*)$/.exec(line);
        if (!m) continue;
        // Wait for final line of multi-line SMTP response (space separator, not '-')
        if (m[2] === ' ') {
          handleReply(Number(m[1]), line);
        }
      }
    });
  });
}

/**
 * Verifies that an email address has valid MX records and (when reachable over port 25)
 * performs a read-only SMTP RCPT TO probe without sending any message.
 * Hard-rejects on missing/invalid MX or explicit 550-559 user-unknown SMTP rejections.
 */
export async function verifyEmailMailboxReachable(
  email: string,
  options?: {
    resolver?: MxResolverFn;
    smtpProbeFn?: SmtpProbeFn;
    timeoutMs?: number;
    skipCache?: boolean;
  },
): Promise<MailboxReachabilityResult> {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(clean)) {
    return { reachable: false, definitive: true, reason: 'invalid_email_syntax' };
  }

  const now = Date.now();
  if (!options?.skipCache) {
    const cached = mailboxProbeCache.get(clean);
    if (cached && now - cached.checkedAt < MAILBOX_PROBE_TTL_MS) {
      return {
        reachable: cached.reachable,
        definitive: cached.definitive,
        reason: cached.reason,
        mxHost: cached.mxHost,
      };
    }
  }

  const mxCheck = await hasValidMailDomain(clean, {
    resolver: options?.resolver,
    timeoutMs: options?.timeoutMs,
    skipCache: options?.skipCache,
  });
  if (!mxCheck.valid) {
    const res: MailboxReachabilityResult = {
      reachable: false,
      definitive: true,
      reason: mxCheck.reason,
    };
    if (!options?.skipCache) mailboxProbeCache.set(clean, { ...res, checkedAt: now });
    return res;
  }

  if (
    !options?.smtpProbeFn &&
    (process.env.NODE_ENV === 'test' || process.env.VITEST)
  ) {
    return { reachable: true, definitive: false, reason: 'test_mode_skip' };
  }

  const mxHost = mxCheck.reason.startsWith('mx_ok:')
    ? mxCheck.reason.slice('mx_ok:'.length).trim()
    : '';
  if (!mxHost) {
    return { reachable: true, definitive: false, reason: mxCheck.reason };
  }

  // Gate live port-25 SMTP RCPT TO probing behind ENABLE_SMTP_RCPT_PROBE=true
  // so default discovery protects VPS IP & domain reputation using safe DNS MX checks + bounce refunds.
  if (!options?.smtpProbeFn && process.env.ENABLE_SMTP_RCPT_PROBE !== 'true') {
    return { reachable: true, definitive: false, reason: 'smtp_probe_disabled_mx_ok', mxHost };
  }

  const probe = options?.smtpProbeFn ?? defaultSmtpRcptProbe;
  const probeRes = await probe(mxHost, clean, options?.timeoutMs ?? 3500).catch(() => ({
    accepted: true,
    definitive: false,
    reason: 'smtp_probe_error',
  }));

  const finalRes: MailboxReachabilityResult = {
    reachable: probeRes.accepted,
    definitive: probeRes.definitive,
    reason: probeRes.reason,
    mxHost,
  };
  if (!options?.skipCache && probeRes.definitive) {
    mailboxProbeCache.set(clean, { ...finalRes, checkedAt: now });
  }
  return finalRes;
}

function extractRootDomain(hostOrUrlOrEmail: string): string {
  let host = String(hostOrUrlOrEmail || '').trim().toLowerCase();
  if (!host) return '';
  if (host.includes('@')) {
    host = host.split('@')[1] || '';
  } else if (/^https?:\/\//.test(host)) {
    try {
      host = new URL(host).hostname.toLowerCase();
    } catch {
      return '';
    }
  }
  host = host.replace(/^www\./, '');
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return host;
  // Preserve multi-part country TLDs like .co.za, .co.uk, .com.au, .ac.za, .org.uk, .gov.za
  const lastTwo = parts.slice(-2).join('.');
  if (/^(?:co|org|ac|gov|edu|net|com)\.[a-z]{2}$/.test(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export function emailMatchesWebsiteOrOrg(
  email: string,
  websiteUrl?: string,
  organizationName?: string,
): boolean {
  const emailRoot = extractRootDomain(email);
  if (!emailRoot) return false;
  if (websiteUrl) {
    const siteRoot = extractRootDomain(websiteUrl);
    if (siteRoot && (emailRoot === siteRoot || emailRoot.endsWith(`.${siteRoot}`))) {
      return true;
    }
  }
  if (organizationName) {
    const stopWords = new Set([
      'ltd', 'pty', 'inc', 'llc', 'group', 'company', 'services', 'solutions',
      'southern', 'africa', 'south', 'global', 'consulting', 'consultants',
      'limited', 'agency', 'recruitment', 'staffing', 'international', 'holdings',
      'direct', 'application', 'the', 'and',
    ]);
    const tokens = organizationName
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !stopWords.has(t));
    if (tokens.length > 0 && tokens.some((tok) => emailRoot.includes(tok))) {
      return true;
    }
  }
  return false;
}

/**
 * Strict conservative fallback ONLY when the AI gatekeeper is unavailable/times out.
 * Never approves unrecognized random prefixes or mismatched third-party domains.
 */
function conservativeFallbackDecision(target: EmailVerificationTarget): EmailVerificationDecision {
  const dedicatedPattern = PURPOSE_DEDICATED_LOCAL_PATTERNS[target.purpose];

  // Rank candidates that match the organization's domain and have no negative context cues
  const cleanDomainMatches = target.candidates.filter(
    (c) =>
      isPreFilterValidEmail(c.email) &&
      !NEGATIVE_CONTEXT_PATTERN.test(c.contextSnippet) &&
      emailMatchesWebsiteOrOrg(c.email, target.websiteUrl, target.organizationName),
  );

  // 1. Dedicated purpose inbox on matching domain (e.g. careers@, jobs@, hr@, admissions@, pitch@)
  const dedicated = cleanDomainMatches.find((c) => {
    const local = c.email.split('@')[0] || '';
    return dedicatedPattern.test(local);
  });
  if (dedicated) {
    return {
      id: target.id,
      approved: true,
      selectedEmail: dedicated.email,
      confidence: 82,
      recipientType: 'DEDICATED_TEAM',
      reason: `Fallback: dedicated ${target.purpose.toLowerCase()} inbox on matching domain`,
      verifiedBy: 'CONSERVATIVE_FALLBACK',
    };
  }

  // 2. Clean general inbox (info@, hello@, contact@, enquiries@) ONLY on matching domain with clean context
  const generalSmb = cleanDomainMatches.find((c) => {
    const local = c.email.split('@')[0] || '';
    return GENERAL_SMB_LOCAL_PATTERN.test(local);
  });
  if (generalSmb) {
    return {
      id: target.id,
      approved: true,
      selectedEmail: generalSmb.email,
      confidence: 72,
      recipientType: 'GENERAL_SMB_INBOX',
      reason: 'Fallback: general contact inbox on matching organization domain with clean context',
      verifiedBy: 'CONSERVATIVE_FALLBACK',
    };
  }

  // 3. Dedicated purpose inbox even on an ATS/recruiter domain if context explicitly invites applications
  const explicitInvite = target.candidates.find((c) => {
    const local = c.email.split('@')[0] || '';
    return (
      isPreFilterValidEmail(c.email) &&
      !NEGATIVE_CONTEXT_PATTERN.test(c.contextSnippet) &&
      dedicatedPattern.test(local) &&
      /\b(?:send\s+(?:your\s+)?(?:cv|resume|application)|apply|submit|careers?|vacanc|hiring|admissions?|scholarship|pitch)\b/i.test(
        c.contextSnippet,
      )
    );
  });
  if (explicitInvite) {
    return {
      id: target.id,
      approved: true,
      selectedEmail: explicitInvite.email,
      confidence: 76,
      recipientType: 'DEDICATED_TEAM',
      reason: 'Fallback: dedicated application email with explicit submission context',
      verifiedBy: 'CONSERVATIVE_FALLBACK',
    };
  }

  return {
    id: target.id,
    approved: false,
    confidence: 20,
    recipientType: 'REJECTED',
    reason: 'Fallback rejected: no verified purpose-matched email on organization domain',
    verifiedBy: 'CONSERVATIVE_FALLBACK',
  };
}

function buildPurposeVerificationRules(purpose: OutreachPurpose): string {
  switch (purpose) {
    case 'JOB':
      return `Outreach Purpose: JOB APPLICATION (sending a candidate's CV & cover letter to apply for employment).
APPROVE (confidence 85-100, recipientType="DEDICATED_TEAM" or "NAMED_DECISION_MAKER"):
- Dedicated hiring/recruitment/careers/HR/talent/CV/apply email addresses belonging to the hiring company or recruitment agency (e.g. careers@, jobs@, hr@, recruitment@, talent@, cv@, apply@, people@).
- A named recruiter, HR manager, talent lead, or hiring manager whose page context indicates they handle hiring/recruitment.
APPROVE (confidence 72-84, recipientType="GENERAL_SMB_INBOX"):
- A general company inbox (info@, contact@, hello@, enquiries@, admin@, office@) ONLY IF:
  (a) the email domain clearly belongs to the target company (or an obvious small-business Gmail/Outlook explicitly listed as the workshop/company contact),
  (b) the organization is a small/mid-sized business, specialized recruitment agency, studio, consultancy, dealership, or workshop (NOT a giant multinational bank, telecom, airline, retail chain, or massive staffing megacorp), AND
  (c) the surrounding context does NOT restrict it to customer support, orders, sales, complaints, bookings, or forbid job applications.
REJECT (approved=false, confidence 0-55, recipientType="REJECTED"):
- ANY wrong department regardless of spelling: privacy/data-protection/POPIA/GDPR/DPO, legal/compliance/ethics/whistleblowing, fraud/security/abuse, customer care/support/helpdesk/complaints/ombud, sales/quotes/orders/bookings/reservations/shop/store, billing/accounts/invoices/credit, press/media/PR/editorial/newsroom, investor relations, webmaster/IT/accessibility, procurement/tenders/suppliers, franchise/branch bookings, or unrelated executives (CFO, PR director, etc.).
- ANY third-party email that does NOT belong to the employer (e.g. web design agency in footer "Website by ...", hosting/CMS/cookie vendor, news/blog author, partner organization).
- Generic customer-facing inboxes (info@, customercare@, service@) of giant consumer corporations/banks/telecoms/megacorps where emailed CVs are ignored.
- ANY email whose context explicitly says "do not send CVs/applications here" or "we do not accept applications by email".`;

    case 'VISA':
      return `Outreach Purpose: VISA & RELOCATION APPLICATION (contacting immigration/relocation consultancies or visa-sponsoring employers).
APPROVE (confidence 75-100):
- Immigration, visa, relocation, mobility, or consultation emails at genuine immigration/relocation firms (including info@/enquiries@/consult@ on an actual immigration consultancy's own domain).
- Careers/talent/recruitment/HR emails at visa-sponsoring employers.
REJECT (approved=false, confidence 0-55):
- Privacy/legal/DPO/compliance, complaints/support, press/media, billing/accounts, third-party web design/footer agency emails, or unrelated departments.`;

    case 'SCHOLARSHIP':
      return `Outreach Purpose: SCHOLARSHIP & UNIVERSITY ADMISSIONS INQUIRY (student applying for scholarships, bursaries, or graduate admission).
APPROVE (confidence 75-100):
- Admissions, scholarships, bursaries, financial aid, fellowships, grants, graduate studies, or international student office emails (or info@/enquiries@ on a dedicated scholarship foundation's domain).
REJECT (approved=false, confidence 0-55):
- University HR/careers/jobs emails (do NOT send student scholarship applications to university HR!), alumni fundraising/donations, IT helpdesk, campus security, press/media, privacy/FOIA/legal, billing, or third-party vendor/footer emails.`;

    case 'INVESTOR':
      return `Outreach Purpose: STARTUP FUNDRAISING / INVESTOR PITCH (founder submitting a pitch deck to VCs, accelerators, or angel networks).
APPROVE (confidence 75-100):
- Pitch, deal flow, founders, ventures, investments, accelerator, applications, or partner/associate emails (or hello@/info@/contact@ on a genuine VC fund, angel syndicate, or accelerator's own domain).
REJECT (approved=false, confidence 0-55):
- Portfolio company jobs/careers emails, HR/recruiting, LP legal/compliance/audit, privacy/DPO, press/media, customer support, or third-party web-agency footer emails.`;

    default:
      return `Outreach Purpose: BUSINESS PARTNERSHIP / OFFICIAL APPLICATION.
APPROVE official relevant contact/partnership/application emails on the organization's domain; REJECT privacy/legal/support/complaints/spam/third-party web-agency footer emails.`;
  }
}

/**
 * Layer 2 + Layer 3: Verifies a batch of target organizations and their context-extracted
 * candidate emails using cached DNS MX checks + ONE batched AI Gatekeeper call per 15 targets.
 *
 * Returns a Map keyed by target.id with the exact verification decision.
 */
export async function verifyRecipientEmailsWithAI(
  targets: EmailVerificationTarget[],
  options?: {
    customerId?: string;
    minConfidence?: number;
    mxResolver?: MxResolverFn;
    aiRunner?: AiJsonRunnerFn;
    skipMxCheck?: boolean;
  },
): Promise<Map<string, EmailVerificationDecision>> {
  const decisions = new Map<string, EmailVerificationDecision>();
  if (targets.length === 0) return decisions;

  await verifiedContactsStore.ensureFresh();

  const minConfidence = options?.minConfidence ?? 70;
  const aiRunner = options?.aiRunner ?? callOpenClawJson;

  // Step 1: Collect unique candidate domains and run cached MX verification in parallel
  const domainValidity = new Map<string, { valid: boolean; reason: string }>();
  if (!options?.skipMxCheck) {
    const uniqueDomains = new Set<string>();
    for (const t of targets) {
      for (const c of t.candidates) {
        if (!isPreFilterValidEmail(c.email)) continue;
        const dom = c.email.trim().toLowerCase().split('@')[1];
        if (dom) uniqueDomains.add(dom);
      }
    }
    await Promise.all(
      Array.from(uniqueDomains).map(async (dom) => {
        const res = await hasValidMailDomain(dom, { resolver: options?.mxResolver });
        domainValidity.set(dom, res);
      }),
    );
  }

  // Step 2: Filter each target's candidates by Layer 1 + Layer 2 MX check
  const targetsForAi: EmailVerificationTarget[] = [];
  for (const target of targets) {
    const surviving: EmailCandidateContext[] = [];
    const seen = new Set<string>();
    for (const c of target.candidates) {
      const email = c.email.trim().toLowerCase();
      if (seen.has(email)) continue;
      if (!isPreFilterValidEmail(email)) continue;
      const dom = email.split('@')[1] || '';
      if (!options?.skipMxCheck) {
        const mx = domainValidity.get(dom);
        if (mx && !mx.valid) {
          logger.debug({ org: target.organizationName, email, mxReason: mx.reason }, 'Rejected email: invalid mail domain MX');
          continue;
        }
      }
      seen.add(email);
      surviving.push({ ...c, email });
    }

    if (surviving.length === 0) {
      decisions.set(target.id, {
        id: target.id,
        approved: false,
        confidence: 0,
        recipientType: 'REJECTED',
        reason: 'No valid routable candidate emails survived pre-filter & DNS MX verification',
        verifiedBy: 'BLOCKED_PREFILTER',
      });
    } else {
      targetsForAi.push({ ...target, candidates: surviving.slice(0, 8) });
    }
  }

  if (targetsForAi.length === 0) return decisions;

  // Group by OutreachPurpose so each batched prompt has crisp, focused domain rules
  const byPurpose = new Map<OutreachPurpose, EmailVerificationTarget[]>();
  for (const t of targetsForAi) {
    const arr = byPurpose.get(t.purpose) || [];
    arr.push(t);
    byPurpose.set(t.purpose, arr);
  }

  const BATCH_SIZE = 15;
  for (const [purpose, groupTargets] of byPurpose.entries()) {
    const purposeRules = buildPurposeVerificationRules(purpose);

    for (let i = 0; i < groupTargets.length; i += BATCH_SIZE) {
      const batch = groupTargets.slice(i, i + BATCH_SIZE);

      const payloadForAi = batch.map((t) => ({
        id: t.id,
        organization: t.organizationName.slice(0, 100),
        website: t.websiteUrl || 'Unknown',
        roleOrTopic: (t.targetRoleOrTopic || '').slice(0, 100),
        pageSummary: (t.pageSummary || '').slice(0, 180),
        candidates: t.candidates.map((c) => ({
          email: c.email,
          sourceUrl: c.sourceUrl || '',
          isMailto: Boolean(c.isMailto),
          context: c.contextSnippet.slice(0, 240),
        })),
      }));

      const prompt = `You are a strict AI Email Recipient Verification Gatekeeper.
For EACH organization below, examine ALL candidate emails together with their source URL and surrounding page context, and decide whether there is a genuinely appropriate recipient email to send our outreach to.

${purposeRules}

STRICT RULES:
1. You MUST pick "selectedEmail" VERBATIM from that organization's provided "candidates" list (NEVER invent, guess, or modify an email address).
2. If multiple candidates are valid, pick the SINGLE BEST, most direct one (e.g. dedicated careers@/recruitment@/admissions@/pitch@ beats general info@).
3. If NO candidate is appropriate for this outreach purpose, set "approved": false, "selectedEmail": null, "recipientType": "REJECTED".
4. Be skeptical of emails whose domain does NOT match the organization (e.g. web design agencies, PR agencies, cookie/accessibility vendors, blog authors) UNLESS the context explicitly states it is the organization's official application inbox.
5. Set "confidence" from 0 to 100 (only set >= 70 when you are genuinely confident this inbox is appropriate).

Organizations to verify (${batch.length}):
${JSON.stringify(payloadForAi, null, 2)}

Return JSON ONLY matching this exact schema:
{
  "decisions": [
    {
      "id": "target-id",
      "approved": true,
      "selectedEmail": "exact-email-from-candidates-or-null",
      "confidence": 92,
      "recipientType": "DEDICATED_TEAM",
      "reason": "1 concise sentence explaining why this email was chosen or rejected"
    }
  ]
}`;

      const systemInstructions =
        'You are a strict JSON-only email recipient verification gatekeeper. Output ONLY a single valid JSON object matching the exact schema requested. Never invent emails not in the input. Never include markdown code fences or prose.';

      let parsed: Record<string, any> | null = null;
      try {
        parsed = await aiRunner(prompt, options?.customerId || 'email-verifier', systemInstructions);
      } catch (err) {
        logger.warn({ err, purpose, batchSize: batch.length }, 'AI email verification batch failed; using conservative fallback');
      }

      const aiMap = new Map<string, any>();
      if (parsed && Array.isArray(parsed.decisions)) {
        for (const item of parsed.decisions) {
          if (item && typeof item.id === 'string') {
            aiMap.set(item.id, item);
          }
        }
      }

      for (const target of batch) {
        const aiItem = aiMap.get(target.id);
        if (!aiItem) {
          // AI unavailable or skipped this item -> strict conservative fallback
          decisions.set(target.id, conservativeFallbackDecision(target));
          continue;
        }

        const candidateSet = new Map(target.candidates.map((c) => [c.email.toLowerCase(), c.email]));
        const rawSelected =
          typeof aiItem.selectedEmail === 'string' ? aiItem.selectedEmail.trim().toLowerCase() : '';
        const confidence =
          typeof aiItem.confidence === 'number' && Number.isFinite(aiItem.confidence)
            ? Math.max(0, Math.min(100, Math.round(aiItem.confidence)))
            : aiItem.approved
              ? 75
              : 20;
        const reason =
          typeof aiItem.reason === 'string' && aiItem.reason.trim()
            ? aiItem.reason.trim().slice(0, 220)
            : aiItem.approved
              ? 'Approved by AI recipient verification'
              : 'Rejected by AI recipient verification';
        const validRecipientTypes = new Set([
          'DEDICATED_TEAM',
          'NAMED_DECISION_MAKER',
          'GENERAL_SMB_INBOX',
          'REJECTED',
        ]);
        const recipientType: EmailVerificationDecision['recipientType'] =
          typeof aiItem.recipientType === 'string' && validRecipientTypes.has(aiItem.recipientType)
            ? (aiItem.recipientType as EmailVerificationDecision['recipientType'])
            : aiItem.approved
              ? 'DEDICATED_TEAM'
              : 'REJECTED';

        // Anti-hallucination & hard safety net check
        const exactCandidate = rawSelected ? candidateSet.get(rawSelected) : undefined;
        const passes =
          Boolean(aiItem.approved) &&
          Boolean(exactCandidate) &&
          isPreFilterValidEmail(exactCandidate) &&
          confidence >= minConfidence &&
          recipientType !== 'REJECTED';

        if (passes && exactCandidate) {
          decisions.set(target.id, {
            id: target.id,
            approved: true,
            selectedEmail: exactCandidate,
            confidence,
            recipientType,
            reason,
            verifiedBy: 'AI',
          });
          // Self-growing directory: persist high-confidence AI-verified contacts into Firestore for future instant reuse!
          if (confidence >= 75) {
            const matchedCand = target.candidates.find((c) => c.email.toLowerCase() === exactCandidate.toLowerCase());
            const derivedTags = [
              ...(target.industryTags || []),
              ...(target.targetRoleOrTopic || '')
                .toLowerCase()
                .split(/[^a-z0-9+#.-]+/)
                .filter((t) => t.length >= 3),
            ];
            verifiedContactsStore.recordVerifiedContact({
              email: exactCandidate,
              organizationName: target.organizationName,
              websiteUrl: target.websiteUrl,
              sourceUrl: matchedCand?.sourceUrl || target.websiteUrl,
              purpose: target.purpose,
              country: target.country || 'Global',
              industryTags: derivedTags,
              description: target.pageSummary,
              recipientType,
              confidence,
              reason,
              source: 'AI_VERIFIED',
            });
          }
        } else {
          const rejectReason =
            aiItem.approved && !exactCandidate
              ? `Rejected: AI returned email not found in scraped candidates (${rawSelected || 'none'})`
              : aiItem.approved && confidence < minConfidence
                ? `Rejected: AI confidence (${confidence}%) below threshold (${minConfidence}%) — ${reason}`
                : reason;
          decisions.set(target.id, {
            id: target.id,
            approved: false,
            confidence: aiItem.approved && !exactCandidate ? 0 : confidence,
            recipientType: 'REJECTED',
            reason: rejectReason,
            verifiedBy: 'AI',
          });
        }
      }
    }
  }

  // Log structured audit summary for observability
  let approvedCount = 0;
  let rejectedCount = 0;
  const rejectedSamples: Array<{ org: string; candidates: string[]; reason: string; verifiedBy: string }> = [];
  for (const t of targets) {
    const d = decisions.get(t.id);
    if (d?.approved) {
      approvedCount += 1;
    } else {
      rejectedCount += 1;
      if (rejectedSamples.length < 8) {
        rejectedSamples.push({
          org: t.organizationName,
          candidates: t.candidates.slice(0, 4).map((c) => c.email),
          reason: d?.reason || 'rejected',
          verifiedBy: d?.verifiedBy || 'AI',
        });
      }
    }
  }
  logger.info(
    {
      totalChecked: targets.length,
      approvedCount,
      rejectedCount,
      rejectedSamples,
    },
    'AI email recipient gatekeeper completed verification batch',
  );

  return decisions;
}
