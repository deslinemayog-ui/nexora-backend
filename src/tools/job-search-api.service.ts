import { logger } from '../utils/logger';
import { discoverAdditionalEmployersWithAI, filterJobsByCvFitWithAI } from './cv-ai-matcher.service';
import {
  discoverRelevantSubpageUrls,
  extractEmailCandidatesWithContext,
  isPreFilterValidEmail,
  mergeEmailCandidates,
  verifyRecipientEmailsWithAI,
  type EmailCandidateContext,
  type OutreachPurpose,
} from './email-verifier.service';
import { getJobSearchApiConfig } from './job-search-config.service';
import { looksLikeSpaShell, renderSpaPageHtml } from './spa-renderer.service';
import { verifiedContactsStore } from './verified-contacts.store';
import {
  detectAtsFromHtmlOrUrl,
  fetchCuratedMultiAtsJobs,
  fetchJobsFromDetectedAts,
  pickBestMatchingAtsJob,
  type DetectedAtsBoard,
} from './ats-jobs.service';

export interface JobApiListing {
  id: string;
  source:
  | 'linkedin'
  | 'serpapi_indeed'
  | 'serpapi_google_jobs'
  | 'indeed_jsearch'
  | 'indeed_publisher'
  | 'adzuna'
  | 'remotive'
  | 'arbeitnow'
  | 'jobicy'
  | 'themuse'
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'workable'
  | 'smartrecruiters'
  | 'recruitee'
  | 'breezy'
  | 'personio'
  | 'teamtailor'
  | 'workday'
  | 'himalayas'
  | 'jooble'
  | 'reed'
  | 'africa_rss'
  | 'remoteok'
  | 'weworkremotely'
  | 'company_direct';
  title: string;
  company: string;
  location: string;
  postedDate?: string;
  url: string;
  applyUrl: string;
  originalBoardUrl?: string;
  salary?: string;
  description: string;
  contactEmail?: string;
  emailCandidates?: EmailCandidateContext[];
  emailVerifiedByAi?: boolean;
  emailConfidence?: number;
  emailVerificationReason?: string;
  fitReason?: string;
  tags: string[];
  matchScore: number;
}

export interface JobSearchQuery {
  role: string;
  searchTitles?: string[];
  skills?: string[];
  candidateYearsExperience?: number;
  cvText?: string;
  isTechRole?: boolean;
  recommendedEmployers?: Array<{ name: string; websiteUrl: string }>;
  targetCountry?: string;
  limit?: number;
  page?: number;
  requireVerifiedEmail?: boolean;
  skipEnrichment?: boolean;
  purpose?: OutreachPurpose;
  customerId?: string;
  excludeEmails?: Set<string> | string[];
  excludeCompanies?: Set<string> | string[];
  onProgress?: (phase: string) => void;
}

export function stripHtml(html: string): string {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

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
  'jobrapido.',
  'careerjunction.',
  'whatjobs.',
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

function isAggregatorOrNoiseHost(hostOrEmail: string): boolean {
  const lower = hostOrEmail.toLowerCase();
  return AGGREGATOR_AND_NOISE_DOMAINS.some((d) => lower.includes(d));
}

export function isValidCompanyEmail(email?: string): email is string {
  return isPreFilterValidEmail(email);
}

export function getBingMarketParams(targetCountry?: string): string {
  const c = (targetCountry || '').toLowerCase();
  if (c.includes('south africa')) return '&mkt=en-ZA&cc=za';
  if (c.includes('uk') || c.includes('united kingdom') || c.includes('britain') || c.includes('england') || c.includes('scotland')) return '&mkt=en-GB&cc=gb';
  if (c.includes('ireland') || c.includes('dublin')) return '&mkt=en-IE&cc=ie';
  if (c.includes('canada')) return '&mkt=en-CA&cc=ca';
  if (c.includes('australia') || c.includes('sydney') || c.includes('melbourne')) return '&mkt=en-AU&cc=au';
  if (c.includes('new zealand') || c.includes('auckland')) return '&mkt=en-NZ&cc=nz';
  if (c.includes('germany') || c.includes('deutschland')) return '&mkt=de-DE&cc=de';
  if (c.includes('netherlands') || c.includes('amsterdam') || c.includes('holland')) return '&mkt=en-NL&cc=nl';
  if (c.includes('uae') || c.includes('dubai') || c.includes('emirates') || c.includes('abu dhabi')) return '&mkt=en-AE&cc=ae';
  if (c.includes('usa') || c.includes('united states')) return '&mkt=en-US&cc=us';
  return '';
}

function domainMatchesCompany(hostOrEmail: string, companyName: string): boolean {
  const cleanHost = hostOrEmail.toLowerCase().replace(/^.*@/, '').replace(/^www\./, '');
  const stopWords = new Set(['ltd', 'pty', 'inc', 'llc', 'group', 'company', 'services', 'solutions', 'southern', 'africa', 'south', 'global', 'consulting', 'consultants', 'limited']);
  const tokens = companyName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !stopWords.has(t));
  if (tokens.length === 0) return true;
  return tokens.some((t) => cleanHost.includes(t));
}

export function extractEmailFromText(text: string): string | undefined {
  const candidates = extractEmailCandidatesWithContext(text).map((c) => c.email);
  if (candidates.length === 0) return undefined;

  // Strongly prefer dedicated hiring/careers/HR/recruitment/talent addresses first
  const hiringPreferred = candidates.find((e) =>
    /^(careers?|jobs?|hr|human[-_.]?resources?|recruitment|recruit|talent|hiring|apply|people|cv|cvs|vacancies|opportunities|staffing)@/i.test(e),
  );
  if (hiringPreferred) return hiringPreferred;

  // Next prefer standard general inboxes over unrecognized arbitrary local parts
  const generalPreferred = candidates.find((e) =>
    /^(info|contact|hello|enquiries|inquiries|admin|office|reception)@/i.test(e),
  );
  return generalPreferred || candidates[0];
}

function unwrapDuckDuckGoUrl(rawHref: string): string {
  try {
    if (rawHref.includes('uddg=')) {
      const u = new URL(rawHref.startsWith('http') ? rawHref : `https://duckduckgo.com${rawHref}`);
      const target = u.searchParams.get('uddg');
      if (target && target.startsWith('http')) return target;
    }
  } catch {
    // ignore
  }
  return rawHref;
}

function decodeSearchResultUrl(rawHref: string): string {
  try {
    const cleanHref = String(rawHref || '').replace(/&amp;/g, '&').trim();
    if (cleanHref.includes('uddg=')) {
      const u = new URL(cleanHref.startsWith('http') ? cleanHref : `https://duckduckgo.com${cleanHref}`);
      const target = u.searchParams.get('uddg');
      if (target && target.startsWith('http')) return target;
    }
    if (cleanHref.includes('bing.com/ck/a')) {
      const u = new URL(cleanHref);
      const encoded = u.searchParams.get('u');
      if (encoded && encoded.startsWith('a1')) {
        const b64 = encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        const decoded = Buffer.from(b64, 'base64').toString('utf8');
        if (decoded.startsWith('http')) return decoded;
      }
    }
    return cleanHref;
  } catch {
    // ignore
  }
  return rawHref;
}

export function extractBingResults(html: string): Array<{ url: string; title: string }> {
  const results: Array<{ url: string; title: string }> = [];
  const seen = new Set<string>();
  const matches = [...html.matchAll(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  for (const m of matches) {
    const url = decodeSearchResultUrl(m[1].replace(/&amp;/g, '&'));
    if (!url.startsWith('http') || isAggregatorOrNoiseHost(url)) continue;
    try {
      const host = new URL(url).hostname.replace(/^www\./, '');
      if (seen.has(host)) continue;
      seen.add(host);
      results.push({ url, title: stripHtml(m[2]) });
    } catch {
      // ignore
    }
  }
  return results;
}

export async function fetchHtmlQuick(url: string, timeoutMs = 4500): Promise<{ finalUrl: string; html: string } | null> {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const html = await res.text();
    return { finalUrl: res.url || url, html };
  } catch {
    return null;
  }
}

const SPECIALTY_STACK_PATTERNS: Array<{ id: string; titleRegex: RegExp; candidateRegex: RegExp }> = [
  { id: 'rails', titleRegex: /\b(ruby\s+on\s+rails|rails|ruby)\b/i, candidateRegex: /\b(ruby|rails)\b/i },
  { id: 'php', titleRegex: /\b(php|laravel|symfony|wordpress|drupal|magento)\b/i, candidateRegex: /\b(php|laravel|symfony|wordpress|drupal|magento)\b/i },
  { id: 'dotnet', titleRegex: /\b(\.net|asp\.net|c#|csharp|blazor|xamarin)\b/i, candidateRegex: /\b(\.net|asp\.net|c#|csharp|blazor|xamarin)\b/i },
  { id: 'java', titleRegex: /\b(java(?!script)|spring\s*boot|j2ee|hibernate)\b/i, candidateRegex: /\b(java(?!script)|spring|j2ee|kotlin)\b/i },
  { id: 'python', titleRegex: /\b(python|django|flask|fastapi)\b/i, candidateRegex: /\b(python|django|flask|fastapi)\b/i },
  { id: 'golang', titleRegex: /\b(golang|\bgo\s+(?:developer|engineer|backend))\b/i, candidateRegex: /\b(golang|\bgo\b)\b/i },
  { id: 'rust', titleRegex: /\b(rust\s+(?:developer|engineer|systems))\b/i, candidateRegex: /\b(rust)\b/i },
  { id: 'scala', titleRegex: /\b(scala|elixir|erlang|clojure|haskell)\b/i, candidateRegex: /\b(scala|elixir|erlang|clojure|haskell)\b/i },
  { id: 'cpp', titleRegex: /\b(c\+\+|embedded\s+c|firmware)\b/i, candidateRegex: /\b(c\+\+|embedded|firmware)\b/i },
  { id: 'salesforce', titleRegex: /\b(salesforce|apex|sap\s+abap|sap\s+hana|servicenow|workday|dynamics\s*365)\b/i, candidateRegex: /\b(salesforce|apex|sap|servicenow|workday|dynamics)\b/i },
  { id: 'angular', titleRegex: /\b(angular)\b/i, candidateRegex: /\b(angular)\b/i },
  { id: 'vue', titleRegex: /\b(vue\.?js|nuxt)\b/i, candidateRegex: /\b(vue|nuxt)\b/i },
  { id: 'flutter', titleRegex: /\b(flutter|dart)\b/i, candidateRegex: /\b(flutter|dart)\b/i },
  { id: 'ios_native', titleRegex: /\b(swift|swiftui|uikit|objective-c|ios\s+(?:developer|engineer)|mobile\s+(?:developer|engineer)\s*[-–(]\s*ios)\b/i, candidateRegex: /\b(swift|swiftui|uikit|objective-c)\b/i },
  { id: 'android_native', titleRegex: /\b(kotlin|jetpack\s+compose|android\s+(?:developer|engineer)|mobile\s+(?:developer|engineer)\s*[-–(]\s*android)\b/i, candidateRegex: /\b(kotlin|jetpack\s+compose)\b/i },
  { id: 'data_ml', titleRegex: /\b(data\s+scientist|machine\s+learning|mlops|deep\s+learning|nlp\s+engineer)\b/i, candidateRegex: /\b(data\s+scien|machine\s+learning|pytorch|tensorflow|mlops)\b/i },
  { id: 'cyber_soc', titleRegex: /\b(soc\b|secops|devsecops|cyber\s*security|security\s+operations|threat\s+detection|siem|penetration\s+test|appsec|infosec)\b/i, candidateRegex: /\b(soc\b|secops|devsecops|cyber\s*security|siem|penetration|appsec|infosec)\b/i },
  { id: 'cobol', titleRegex: /\b(cobol|mainframe|fortran|delphi)\b/i, candidateRegex: /\b(cobol|mainframe|fortran|delphi)\b/i },
  { id: 'react_native', titleRegex: /\b(react[\s-]*native|expo\s+(?:developer|engineer)|cross[- ]?platform\s+mobile)\b/i, candidateRegex: /\b(react[\s-]*native|expo)\b/i },
  { id: 'mobile_generic', titleRegex: /\b(mobile\s+(?:app\s+)?(?:developer|engineer|architect)|ios\s*\/\s*android|android\s*\/\s*ios)\b/i, candidateRegex: /\b(react[\s-]*native|flutter|swift|swiftui|kotlin|ios|android|mobile\s+(?:app|dev|engineer)|xamarin|ionic|capacitor|expo)\b/i },
  { id: 'svelte', titleRegex: /\b(svelte|sveltekit)\b/i, candidateRegex: /\b(svelte|sveltekit)\b/i },
  { id: 'shopify', titleRegex: /\b(shopify\s+(?:developer|engineer|plus)|liquid\s+developer)\b/i, candidateRegex: /\b(shopify|liquid)\b/i },
  { id: 'devops_sre', titleRegex: /\b(devops\s+engineer|site\s+reliability\s+engineer|\bsre\b|kubernetes\s+engineer|terraform\s+engineer|cloud\s+infrastructure\s+engineer)\b/i, candidateRegex: /\b(devops|sre|site\s+reliability|kubernetes|k8s|terraform|ansible|helm)\b/i },
  { id: 'qa_automation', titleRegex: /\b(qa\s+(?:engineer|automation|analyst|tester)|test\s+automation\s+engineer|sdet|quality\s+assurance\s+engineer)\b/i, candidateRegex: /\b(qa\b|quality\s+assurance|sdet|selenium|cypress|playwright|test\s+automation)\b/i },
  { id: 'game_dev', titleRegex: /\b(unity\s+(?:developer|engineer)|unreal\s+engine|game\s+(?:developer|engineer|programmer))\b/i, candidateRegex: /\b(unity|unreal|godot|game\s+dev)\b/i },
  { id: 'blockchain_web3', titleRegex: /\b(solidity|web3\s+(?:developer|engineer)|blockchain\s+(?:developer|engineer)|smart\s+contract)\b/i, candidateRegex: /\b(solidity|web3|blockchain|smart\s+contract|ethereum)\b/i },
  { id: 'database_dba', titleRegex: /\b(database\s+administrator|\bdba\b|oracle\s+pl\/sql|sql\s+server\s+dba)\b/i, candidateRegex: /\b(dba\b|database\s+administrator|pl\/sql|oracle\s+db)\b/i },
  { id: 'bi_powerbi', titleRegex: /\b(power\s*bi\s+(?:developer|analyst)|tableau\s+developer|qlik|business\s+intelligence\s+developer)\b/i, candidateRegex: /\b(power\s*bi|tableau|qlik|business\s+intelligence)\b/i },
];

const DESCRIPTION_SPECIALTY_MISMATCH_PATTERNS: Array<{ id: string; descRegex: RegExp; candidateRegex: RegExp }> = [
  { id: 'mulesoft', descRegex: /\b(mulesoft|anypoint\s+platform|dataweave|ibm\s+iib|dell\s+boomi)\b/i, candidateRegex: /\b(mulesoft|anypoint|dataweave|boomi|ibm\s+iib)\b/i },
  { id: 'azure_integration', descRegex: /\b(azure\s+integration\s+services|azure\s+logic\s+apps|azure\s+service\s+bus|azure\s+api\s+management|bicep\s+or\s+arm)\b/i, candidateRegex: /\b(azure\s+integration|logic\s+apps|service\s+bus|bicep)\b/i },
  { id: 'rails_desc', descRegex: /\b(ruby\s+on\s+rails)\b/i, candidateRegex: /\b(ruby|rails)\b/i },
  { id: 'sap_sf_desc', descRegex: /\b(sap\s+abap|sap\s+hana|salesforce\s+apex|servicenow\s+developer)\b/i, candidateRegex: /\b(sap|salesforce|apex|servicenow)\b/i },
  { id: 'cobol_desc', descRegex: /\b(cobol|mainframe|as\/400|rpgle)\b/i, candidateRegex: /\b(cobol|mainframe|as\/400)\b/i },
  { id: 'java_enterprise', descRegex: /\b(spring\s*boot|maven\s+and\s+jenkins|junit|munit|groovy|hibernate|j2ee)\b/i, candidateRegex: /\b(java(?!script)|spring|maven|junit|groovy|kotlin)\b/i },
  { id: 'ios_swift_desc', descRegex: /\b(swift|swiftui|uikit|objective-c)\b/i, candidateRegex: /\b(swift|swiftui|uikit|objective-c)\b/i },
  { id: 'android_kotlin_desc', descRegex: /\b(kotlin|jetpack\s+compose)\b/i, candidateRegex: /\b(kotlin|jetpack\s+compose)\b/i },
  { id: 'cyber_soc_desc', descRegex: /\b(security\s+operations\s+center|agentic\s+soc|siem|soar|threat\s+hunting|incident\s+response\s+platform)\b/i, candidateRegex: /\b(soc\b|secops|siem|soar|cyber\s*security|threat\s+hunting)\b/i },
  {
    id: 'react_native_desc',
    descRegex:
      /\b(?:experience\s+(?:with|in)|proficient\s+in|strong\s+(?:knowledge\s+of|experience\s+in)|building\s+(?:mobile\s+)?apps?\s+(?:with|in)|must\s+have|required[^.\n]{0,40})\s*react[\s-]*native\b|\breact[\s-]*native\s+(?:developer|engineer|experience\s+is\s+(?:required|essential|mandatory))\b|(?:requirements?|skills?|tech\s*stack|qualifications?)[:\s]+[^.\n]{0,80}\breact[\s-]*native\b/i,
    candidateRegex: /\b(react[\s-]*native|expo)\b/i,
  },
  {
    id: 'flutter_desc',
    descRegex:
      /\b(?:experience\s+(?:with|in)|proficient\s+in|strong\s+(?:knowledge\s+of|experience\s+in)|must\s+have|required[^.\n]{0,40})\s*flutter\b|\bflutter\s+(?:developer|engineer|experience\s+is\s+(?:required|essential|mandatory))\b/i,
    candidateRegex: /\b(flutter|dart)\b/i,
  },
];

export function hasDisqualifyingStackMismatch(
  jobTitle: string,
  candidateSkills: string[] | undefined,
  candidateRole: string,
  jobDescription?: string,
  candidateCvText?: string,
): boolean {
  const candidateProfile = `${candidateRole} ${(candidateSkills || []).join(' ')} ${(candidateCvText || '').slice(0, 4000)}`;
  if (!candidateProfile.trim()) return false;
  for (const stack of SPECIALTY_STACK_PATTERNS) {
    if (stack.titleRegex.test(jobTitle) && !stack.candidateRegex.test(candidateProfile)) {
      return true;
    }
  }
  if (jobDescription) {
    for (const stack of DESCRIPTION_SPECIALTY_MISMATCH_PATTERNS) {
      if (stack.descRegex.test(jobDescription) && !stack.candidateRegex.test(candidateProfile)) {
        return true;
      }
    }
  }
  return false;
}

export function exceedsCandidateExperience(
  jobDescription: string,
  candidateYearsExperience?: number,
): boolean {
  if (!candidateYearsExperience || candidateYearsExperience <= 0 || !jobDescription) return false;
  const matches = [...jobDescription.matchAll(/\b(?:over\s+|minimum\s+(?:of\s+)?|at\s+least\s+)?(\d{1,2})\+?\s+years?(?:\s+of)?\s+(?:experience|in\s+)/gi)];
  for (const m of matches) {
    const reqYears = Number(m[1]);
    if (reqYears >= 5 && reqYears <= 25 && reqYears > candidateYearsExperience + 2) {
      return true;
    }
  }
  return false;
}

const GENERIC_ROLE_WORDS = new Set([
  'senior',
  'junior',
  'lead',
  'principal',
  'staff',
  'mid',
  'developer',
  'engineer',
  'specialist',
  'manager',
  'consultant',
  'dev',
  'software',
  'visa',
  'sponsorship',
  'sponsored',
  'relocation',
  'international',
  'abroad',
  'overseas',
  'registered',
  'certified',
  'licensed',
  'qualified',
  'skilled',
  'professional',
  'general',
  'full',
  'time',
  'part',
  'experienced',
]);

const NON_ENGINEERING_TITLE_REGEX =
  /\b(content\s+creator|youtube|tiktok|video\s+editor|social\s+media|copywriter|marketing|growth\s+marketer|seo\s+specialist|sales\s+rep|sales\s+manager|account\s+executive|business\s+development|bdr|sdr|recruiter|talent\s+acquisition|hr\s+manager|human\s+resources|customer\s+support|customer\s+success|call\s+center|graphic\s+designer|brand\s+designer|bookkeeper|accountant|payroll|receptionist|executive\s+assistant|virtual\s+assistant|legal\s+counsel|paralegal|nurse|nursing|midwife|caregiver|care\s*worker|carer|healthcare\s*assistant|hca|aged\s*care|home\s*care|domiciliary\s*care|support\s*worker|pharmacist|physiotherapist|occupational\s*therapist|doctor|physician|dentist|paramedic|radiographer|clinical\s*officer|teacher|teaching|lecturer|tutor|educator|headteacher|professor|early\s*childhood|teaching\s*assistant|electrician|plumber|mechanic|carpenter|welder|fitter|chef|cook|baker|hospitality|housekeeper|cleaner|driver|truck\s*driver|warehouse|construction|social\s*worker|agriculture|farmer|security\s*guard|writer|editor|journalist|community\s+manager)\b/i;

const NON_ENGINEERING_URL_REGEX =
  /\/(?:marketing|sales|customer-support|customer-service|writing|hr|human-resources|finance-legal|business|all-others)\//i;

const ENGINEERING_TITLE_SIGNAL_REGEX =
  /\b(dev|developer|software\s+engineer|systems\s+engineer|cloud\s+engineer|devops\s+engineer|data\s+engineer|ml\s+engineer|ai\s+engineer|qa\s+engineer|backend\s+engineer|frontend\s+engineer|full[- ]?stack\s+engineer|mobile\s+engineer|platform\s+engineer|site\s+reliability|programmer|software\s+architect|software|frontend|front-end|backend|back-end|full[- ]?stack|react|node\.?js|typescript|javascript|ios\s+dev|android\s+dev|tech\s+lead|cto)\b/i;

export function isNonEngineeringRoleTitle(role: string): boolean {
  return NON_ENGINEERING_TITLE_REGEX.test(String(role || ''));
}

export function isClearlyWrongProfessionalFamily(candidateRole: string, jobText: string): boolean {
  const candidate = String(candidateRole || '');
  const target = String(jobText || '');
  const candidateIsNonEngineering = isNonEngineeringRoleTitle(candidate);
  const targetIsSoftware =
    /\b(?:software|developer|programmer|react[\s-]*native|front[- ]?end|back[- ]?end|full[- ]?stack|mobile\s+(?:app\s+)?developer|devops|typescript|javascript|ios\s+developer|android\s+developer)\b/i.test(
      target,
    );
  const candidateIsEngineering =
    ENGINEERING_TITLE_SIGNAL_REGEX.test(candidate) && !candidateIsNonEngineering;
  const targetIsNonEngineering = isNonEngineeringRoleTitle(target);
  return (candidateIsNonEngineering && targetIsSoftware) || (candidateIsEngineering && targetIsNonEngineering);
}

export function scoreJobListing(
  job: Omit<JobApiListing, 'matchScore'>,
  query: JobSearchQuery,
): number {
  const candidateRoleIsClearlyNonEngineering = isNonEngineeringRoleTitle(query.role);
  const isCandidateEngineeringRole =
    !candidateRoleIsClearlyNonEngineering && typeof query.isTechRole === 'boolean'
      ? query.isTechRole
      : !candidateRoleIsClearlyNonEngineering && ENGINEERING_TITLE_SIGNAL_REGEX.test(query.role);
  if (isCandidateEngineeringRole) {
    if (
      NON_ENGINEERING_TITLE_REGEX.test(job.title) ||
      NON_ENGINEERING_URL_REGEX.test(job.url || '') ||
      NON_ENGINEERING_URL_REGEX.test(job.applyUrl || '')
    ) {
      return -100;
    }
    if (!ENGINEERING_TITLE_SIGNAL_REGEX.test(job.title)) {
      return -100;
    }
  } else {
    // Non-engineering candidate (e.g. Registered Nurse, Caregiver, Teacher, Electrician, Driver, Accountant):
    // NEVER give them software/engineering jobs, and require actual role-keyword overlap in title or body!
    const isSoftwareJob =
      /\b(software\s+(?:developer|engineer)|frontend|backend|full[- ]?stack|react|node\.?js|typescript|javascript|devops|kubernetes|programmer|mobile\s+developer)\b/i.test(
        job.title,
      ) || /\/software-dev\//i.test(job.url || '');
    if (isSoftwareJob) {
      return -100;
    }
    const rawRoleWords = query.role
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);
    const filteredRoleWords = rawRoleWords.filter((w) => !GENERIC_ROLE_WORDS.has(w));
    const candidateRoleWords = filteredRoleWords.length > 0 ? filteredRoleWords : rawRoleWords;
    if (candidateRoleWords.length > 0) {
      const hay = `${job.title} ${job.description} ${job.tags.join(' ')}`.toLowerCase();
      const hasRoleHit = candidateRoleWords.some((w) => hay.includes(w));
      if (!hasRoleHit) {
        return -100;
      }
    }
  }

  if (hasDisqualifyingStackMismatch(job.title, query.skills, query.role, job.description, query.cvText)) {
    return -100;
  }
  if (exceedsCandidateExperience(job.description, query.candidateYearsExperience)) {
    return -100;
  }

  let score = 10;
  const titleLower = job.title.toLowerCase();
  const bodyLower = `${job.title} ${job.description} ${job.tags.join(' ')}`.toLowerCase();
  const locLower = job.location.toLowerCase();

  const roleTokens = query.role
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  let nonGenericRoleMatches = 0;
  for (const token of roleTokens) {
    const isGeneric = GENERIC_ROLE_WORDS.has(token);
    if (titleLower.includes(token)) {
      score += isGeneric ? 4 : 20;
      if (!isGeneric) nonGenericRoleMatches += 1;
    } else if (bodyLower.includes(token)) {
      score += isGeneric ? 2 : 8;
      if (!isGeneric) nonGenericRoleMatches += 1;
    }
  }

  const genericSkills = new Set(['git', 'rest', 'sql', 'ci/cd', 'agile', 'scrum', 'aws']);
  let coreSkillMatches = 0;
  for (const skill of query.skills ?? []) {
    const s = skill.toLowerCase().trim();
    if (s.length < 2) continue;
    const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex =
      s === 'react' || s === 'react.js' || s === 'reactjs'
        ? /(?:^|[^a-z0-9])react(?:\.?js)?(?!\s*native\b)(?:$|[^a-z0-9])/i
        : s === 'java'
          ? /(?:^|[^a-z0-9])java(?!script\b)(?:$|[^a-z0-9])/i
          : s === 'go'
            ? /(?:^|[^a-z0-9])(?:golang|go\s+(?:developer|engineer|backend))(?:$|[^a-z0-9])/i
            : new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
    if (regex.test(job.title)) {
      score += 20;
      if (!genericSkills.has(s)) coreSkillMatches += 1;
    } else if (regex.test(bodyLower)) {
      score += 9;
      if (!genericSkills.has(s)) coreSkillMatches += 1;
    }
  }

  // If the job has a substantive description (>= 180 chars) and matches ZERO non-generic role tokens
  // AND fewer than 2 core candidate skills, disqualify it so irrelevant enterprise/middleware roles are skipped.
  const hasSpecificRoleTerms = roleTokens.some((t) => !GENERIC_ROLE_WORDS.has(t));
  if (
    job.description.length >= 180 &&
    hasSpecificRoleTerms &&
    nonGenericRoleMatches === 0 &&
    coreSkillMatches < 2
  ) {
    return -100;
  }

  if (query.targetCountry) {
    const countryLower = query.targetCountry.toLowerCase();
    if (locLower.includes(countryLower) || locLower.includes('remote') || locLower.includes('worldwide')) {
      score += 10;
    }
  }

  if (job.source === 'linkedin') {
    score += 8;
  } else if (
    job.source === 'greenhouse' ||
    job.source === 'lever' ||
    job.source === 'ashby' ||
    job.source === 'workable' ||
    job.source === 'smartrecruiters' ||
    job.source === 'recruitee' ||
    job.source === 'breezy' ||
    job.source === 'personio' ||
    job.source === 'teamtailor' ||
    job.source === 'workday'
  ) {
    score += 7;
  } else if (job.source === 'serpapi_indeed' || job.source === 'serpapi_google_jobs') {
    score += 7;
  } else if (job.source === 'indeed_jsearch' || job.source === 'indeed_publisher' || job.source === 'adzuna') {
    score += 5;
  }

  return score;
}

/**
 * Parses public LinkedIn guest job search HTML cards returned by
 * `/jobs-guest/jobs/api/seeMoreJobPostings/search`.
 */
export function parseLinkedInGuestCards(
  html: string,
  fallbackRole: string,
  fallbackLocation?: string,
): Array<Omit<JobApiListing, 'matchScore'>> {
  if (!html || typeof html !== 'string') return [];
  const cards = html.split(/<li\b[^>]*>/i).slice(1);
  const items: Array<Omit<JobApiListing, 'matchScore'>> = [];
  const seenIds = new Set<string>();

  for (const card of cards) {
    const jobId =
      card.match(/urn:li:jobPosting:(\d+)/i)?.[1] ||
      card.match(/jobs\/view\/[^"/?#]+-(\d+)/i)?.[1];
    const rawHref =
      card.match(/class="[^"]*base-card__full-link[^"]*"[^>]*href="([^"]+)"/i)?.[1] ||
      card.match(/href="(https?:\/\/[^"]*linkedin\.com\/jobs\/view\/[^"]+)"/i)?.[1];
    const rawTitle = card.match(/class="[^"]*base-search-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i)?.[1];
    const rawCompany = card.match(/class="[^"]*base-search-card__subtitle[^"]*"[^>]*>([\s\S]*?)<\/h4>/i)?.[1];
    const rawLocation = card.match(/class="[^"]*job-search-card__location[^"]*"[^>]*>([\s\S]*?)<\/span>/i)?.[1];
    const postedDate = card.match(/<time[^>]*datetime="([^"]+)"/i)?.[1]?.trim();
    const postedAgo = stripHtml(card.match(/<time[^>]*>([\s\S]*?)<\/time>/i)?.[1] || '');

    const title = stripHtml(rawTitle || '');
    const company = stripHtml(rawCompany || '');
    if (!title || !company) continue;
    // Skip obfuscated/masked placeholder cards if LinkedIn ever returns asterisks
    if (/^\*+$/.test(title.replace(/\s+/g, '')) || /^\*+$/.test(company.replace(/\s+/g, ''))) {
      continue;
    }

    const dedupeKey = jobId || `${company.toLowerCase()}::${title.toLowerCase()}`;
    if (seenIds.has(dedupeKey)) continue;
    seenIds.add(dedupeKey);

    const cleanUrl = (rawHref || 'https://www.linkedin.com/jobs')
      .replace(/&amp;/g, '&')
      .split('?')[0]!;
    const location = stripHtml(rawLocation || '') || fallbackLocation || 'Remote / International';
    const recencyLabel = postedAgo || (postedDate ? `posted ${postedDate}` : 'recently posted');

    items.push({
      id: `linkedin-${jobId || items.length}-${Date.now()}`,
      source: 'linkedin',
      title: title || fallbackRole,
      company,
      location,
      postedDate,
      url: cleanUrl,
      applyUrl: cleanUrl,
      description: `Active LinkedIn job opening (${recencyLabel}): ${title} at ${company} (${location}).`,
      tags: ['LinkedIn', ...(postedDate ? [postedDate] : [])],
    });
  }

  return items;
}

/**
 * Parses SerpAPI `google_jobs` results into normalized Nexora job listings,
 * preferring non-aggregator direct employer URLs when available and tagging Indeed results.
 */
export function parseSerpApiGoogleJobsResults(
  rawJobs: Array<Record<string, any>>,
  query: Pick<JobSearchQuery, 'role' | 'targetCountry'>,
  opts?: { indeedOnly?: boolean },
): Array<Omit<JobApiListing, 'matchScore'>> {
  if (!Array.isArray(rawJobs)) return [];
  const items: Array<Omit<JobApiListing, 'matchScore'>> = [];

  for (let idx = 0; idx < rawJobs.length; idx++) {
    const j = rawJobs[idx];
    if (!j || typeof j !== 'object') continue;
    const title = String(j.title || j.job_title || query.role || '').trim();
    const company = String(j.company_name || 'Hiring Company').trim();
    if (!title || !company) continue;

    const desc = stripHtml(j.description || '');
    const options = Array.isArray(j.apply_options)
      ? (j.apply_options as Array<{ title?: string; link?: string }>)
      : [];
    const directOpt = options.find((o) => o?.link && !isAggregatorOrNoiseHost(o.link));
    const fallbackOpt = options.find((o) => o?.link);
    const rawSourceLink = typeof j.source_link === 'string' && j.source_link.startsWith('http') ? j.source_link : '';
    const rawShareLink = typeof j.share_link === 'string' && j.share_link.startsWith('http') ? j.share_link : '';
    const chosenUrl =
      directOpt?.link ||
      (rawSourceLink && !isAggregatorOrNoiseHost(rawSourceLink) ? rawSourceLink : '') ||
      fallbackOpt?.link ||
      rawSourceLink ||
      rawShareLink ||
      'https://www.google.com/search?ibp=htl;jobs';

    const via = String(j.via || '');
    const extensions = Array.isArray(j.extensions)
      ? (j.extensions as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    const postedDate =
      (typeof j.detected_extensions?.posted_at === 'string' ? j.detected_extensions.posted_at : undefined) ||
      extensions.find((e) => /\b(ago|today|yesterday|hour|day|week)\b/i.test(e));
    const salary =
      typeof j.detected_extensions?.salary === 'string'
        ? j.detected_extensions.salary
        : extensions.find((e) => /[$£€R]\s*\d|per\s+(?:hour|month|year|annum)/i.test(e));
    const isIndeedListing = Boolean(opts?.indeedOnly || /\bindeed\b/i.test(via) || /\bindeed\./i.test(fallbackOpt?.link || rawSourceLink));
    const source: JobApiListing['source'] = isIndeedListing ? 'serpapi_indeed' : 'serpapi_google_jobs';

    items.push({
      id: `${source}-${Buffer.from(`${company}::${title}`).toString('base64').slice(0, 14)}-${idx}`,
      source,
      title,
      company,
      location: String(j.location || query.targetCountry || 'Remote').trim(),
      postedDate,
      url: chosenUrl,
      applyUrl: chosenUrl,
      originalBoardUrl: isAggregatorOrNoiseHost(chosenUrl) ? chosenUrl : fallbackOpt?.link || rawSourceLink || undefined,
      salary,
      description: desc.slice(0, 900),
      contactEmail: extractEmailFromText(desc),
      tags: Array.from(
        new Set([
          ...(isIndeedListing ? ['Indeed'] : ['Google Jobs']),
          ...(via ? [via] : []),
          ...extensions.slice(0, 4),
        ]),
      ),
    });
  }

  return items;
}

export class JobSearchApiService {
  /**
   * Queries all configured Job Search APIs (Indeed/JSearch, Adzuna, Remotive, Arbeitnow, Jobicy, The Muse)
   * in parallel, deduplicates, and ranks by candidate role/skills/location fit.
   */
  public async searchJobs(query: JobSearchQuery): Promise<{
    jobs: JobApiListing[];
    sourcesUsed: string[];
  }> {
    const limit = query.limit ?? 10;
    const sourcesUsed: string[] = [];
    const apiCfg = await getJobSearchApiConfig();

    const titlesToSearch = Array.from(
      new Set([query.role, ...(query.searchTitles || [])].map((t) => t.trim()).filter(Boolean)),
    ).slice(0, 4);
    const isTechRole =
      typeof query.isTechRole === 'boolean'
        ? query.isTechRole
        : ENGINEERING_TITLE_SIGNAL_REGEX.test(titlesToSearch.join(' ')) &&
          !NON_ENGINEERING_TITLE_REGEX.test(titlesToSearch.join(' '));

    const isGlobalTarget =
      !query.targetCountry ||
      /anywhere|worldwide|global|remote|international/i.test(query.targetCountry);
    const adzunaCountries = isGlobalTarget
      ? ['gb', 'us', 'za', 'ca']
      : [undefined];

    const tasks: Array<Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }>> = [];

    for (let titleIdx = 0; titleIdx < titlesToSearch.length; titleIdx++) {
      const title = titlesToSearch[titleIdx]!;
      const subQuery: JobSearchQuery = { ...query, role: title };
      // SerpAPI Google Jobs (+ Indeed query) on primary title to maximize coverage & conserve SerpAPI credits
      if (titleIdx === 0 && apiCfg.enableSerpApi && apiCfg.serpApiKey) {
        tasks.push(this.fetchSerpApiGoogleJobs(subQuery, apiCfg.serpApiKey, { indeedOnly: false }));
        if (apiCfg.enableSerpApiIndeedQuery) {
          tasks.push(this.fetchSerpApiGoogleJobs(subQuery, apiCfg.serpApiKey, { indeedOnly: true }));
        }
      }
      // Stagger & cap LinkedIn public guest queries (max 2 titles per search) to avoid 429 burst limits
      if (apiCfg.enableLinkedInGuest) {
        if (titleIdx === 0) {
          tasks.push(this.fetchLinkedInPublicJobs(subQuery));
        } else if (titleIdx === 1) {
          tasks.push(
            new Promise((r) => setTimeout(r, 650)).then(() => this.fetchLinkedInPublicJobs(subQuery)),
          );
        }
      }
      tasks.push(this.fetchDirectIndustryCompanies(subQuery));
      if (apiCfg.enableAdzuna && apiCfg.adzunaAppId && apiCfg.adzunaAppKey) {
        for (const cc of adzunaCountries) {
          const ccQuery: JobSearchQuery = cc
            ? {
                ...subQuery,
                targetCountry:
                  cc === 'gb'
                    ? 'United Kingdom'
                    : cc === 'us'
                      ? 'United States'
                      : cc === 'za'
                        ? 'South Africa'
                        : 'Canada',
              }
            : subQuery;
          tasks.push(this.fetchAdzuna(ccQuery, apiCfg.adzunaAppId, apiCfg.adzunaAppKey));
        }
      }
      if (apiCfg.enableJSearch && apiCfg.rapidApiKey) {
        tasks.push(this.fetchIndeedViaJSearch(subQuery, apiCfg.rapidApiKey));
      }
      if (apiCfg.indeedPublisherId) {
        tasks.push(this.fetchIndeedPublisher(subQuery, apiCfg.indeedPublisherId));
      }
      if (apiCfg.enableJooble && apiCfg.joobleApiKey) {
        tasks.push(this.fetchJooble(subQuery, apiCfg.joobleApiKey));
      }
      // Reed UK disabled for now
      if (isTechRole) {
        tasks.push(this.fetchRemotive(subQuery));
      }
    }

    tasks.push(this.fetchTheMuse(query), this.fetchAfricaJobFeeds(query), this.fetchMultiAtsBoards(query));
    if (isTechRole) {
      tasks.push(
        this.fetchArbeitnow(query),
        this.fetchJobicy(query),
        this.fetchHimalayas(query),
        this.fetchRemoteOk(query),
        this.fetchWeWorkRemotely(query),
        this.fetchGreenhouseBoards(query),
        this.fetchLeverBoards(query),
      );
    }

    const settled = await Promise.allSettled(tasks);
    const rawItems: Array<Omit<JobApiListing, 'matchScore'>> = [];

    for (const res of settled) {
      if (res.status === 'fulfilled' && res.value.items.length > 0) {
        sourcesUsed.push(res.value.source);
        rawItems.push(...res.value.items);
      }
    }

    // Deduplicate by normalized company + title
    const seen = new Set<string>();
    const scored: JobApiListing[] = [];

    for (const item of rawItems) {
      const key = `${item.company.toLowerCase().trim()}::${item.title.toLowerCase().trim()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const matchScore = scoreJobListing(item, query);
      if (matchScore < 0) continue; // Skip jobs requiring a primary stack not on the candidate's CV
      scored.push({
        ...item,
        matchScore,
      });
    }

    scored.sort((a, b) => b.matchScore - a.matchScore);

    if (query.skipEnrichment) {
      return {
        jobs: scored.slice(0, limit),
        sourcesUsed: Array.from(new Set(sourcesUsed)),
      };
    }

    const outreachPurpose: OutreachPurpose = query.purpose ?? 'JOB';

    const verifyJobEmailsBatch = async (jobsToCheck: JobApiListing[]): Promise<void> => {
      const needsCheck = jobsToCheck.filter(
        (j) =>
          j.matchScore >= 0 &&
          j.emailVerifiedByAi === undefined &&
          ((j.emailCandidates && j.emailCandidates.length > 0) || isValidCompanyEmail(j.contactEmail)),
      );
      if (needsCheck.length === 0) return;

      const verificationInputs = needsCheck.map((j) => {
        const candidates = mergeEmailCandidates(
          j.emailCandidates,
          j.contactEmail
            ? [
                {
                  email: j.contactEmail,
                  sourceUrl: j.applyUrl || j.url,
                  contextSnippet: j.description.slice(0, 240),
                },
              ]
            : [],
        );
        return {
          id: j.id,
          organizationName: j.company,
          websiteUrl: !isAggregatorOrNoiseHost(j.url)
            ? j.url
            : !isAggregatorOrNoiseHost(j.applyUrl)
              ? j.applyUrl
              : undefined,
          targetRoleOrTopic: j.title,
          country: j.location || query.targetCountry || 'Global',
          industryTags: Array.from(new Set([...(j.tags || []), query.role, ...(query.skills || []).slice(0, 6)])),
          purpose: outreachPurpose,
          pageSummary: j.description.slice(0, 180),
          candidates,
        };
      });

      const decisions = await verifyRecipientEmailsWithAI(verificationInputs, {
        customerId: query.customerId,
      });

      for (const j of needsCheck) {
        const decision = decisions.get(j.id);
        if (decision?.approved && decision.selectedEmail && isValidCompanyEmail(decision.selectedEmail)) {
          j.contactEmail = decision.selectedEmail;
          j.emailVerifiedByAi = true;
          j.emailConfidence = decision.confidence;
          j.emailVerificationReason = decision.reason;
          j.matchScore += 50;
        } else {
          j.contactEmail = undefined;
          j.emailVerifiedByAi = false;
          j.emailConfidence = decision?.confidence ?? 0;
          j.emailVerificationReason = decision?.reason ?? 'Rejected by AI email verification';
        }
      }
    };

    const enrichSingleJob = async (job: JobApiListing): Promise<void> => {
      const needsCompanySiteLookup =
        isAggregatorOrNoiseHost(job.applyUrl) || isAggregatorOrNoiseHost(job.url);

      if (
        job.emailVerifiedByAi === true &&
        isValidCompanyEmail(job.contactEmail) &&
        !needsCompanySiteLookup
      ) {
        return;
      }

      // 0. Instant lookup in Firestore Verified Contacts Directory by hiring company name (0ms for known LinkedIn/Adzuna/Jooble employers!)
      const knownOrg = verifiedContactsStore.findByOrganizationName(job.company, outreachPurpose);
      if (knownOrg && isValidCompanyEmail(knownOrg.email)) {
        job.contactEmail = knownOrg.email;
        job.emailVerifiedByAi = true;
        job.emailConfidence = knownOrg.confidence;
        job.emailVerificationReason = `Matched active ${job.source.toUpperCase()} vacancy to pre-verified directory contact (${knownOrg.reason})`;
        if (knownOrg.websiteUrl && isAggregatorOrNoiseHost(job.url)) {
          job.url = knownOrg.websiteUrl;
        }
        if ((knownOrg.sourceUrl || knownOrg.websiteUrl) && isAggregatorOrNoiseHost(job.applyUrl)) {
          job.originalBoardUrl = job.originalBoardUrl || job.applyUrl;
          job.applyUrl = knownOrg.sourceUrl || knownOrg.websiteUrl!;
        }
        job.matchScore += 55;
        return;
      }

      let gatheredCandidates: EmailCandidateContext[] = mergeEmailCandidates(
        job.emailCandidates,
        extractEmailCandidatesWithContext(job.description, { sourceUrl: job.url }),
        job.contactEmail
          ? [
              {
                email: job.contactEmail,
                sourceUrl: job.applyUrl || job.url,
                contextSnippet: job.description.slice(0, 240),
              },
            ]
          : [],
      );

      // 1. Scrape the job detail / Adzuna redirect page for real emails + context & fuller description
      //    (Skip direct scrape of LinkedIn/Indeed URLs since detail pages are login/challenge-gated; go straight to company website!)
      const isGateProtectedBoard =
        job.source === 'linkedin' || /linkedin\.com|indeed\./i.test(job.applyUrl || '');
      if (
        job.applyUrl &&
        job.applyUrl.startsWith('http') &&
        !isGateProtectedBoard &&
        gatheredCandidates.length === 0
      ) {
        const detailPage = await fetchHtmlQuick(job.applyUrl, 4500);
        if (detailPage) {
          const pageText = stripHtml(detailPage.html);
          const pageCandidates = extractEmailCandidatesWithContext(detailPage.html, {
            sourceUrl: detailPage.finalUrl,
          });
          gatheredCandidates = mergeEmailCandidates(gatheredCandidates, pageCandidates);
          if (pageText.length > job.description.length + 80) {
            job.description = pageText.slice(0, 1500);
          }
          if (detailPage.finalUrl && !isAggregatorOrNoiseHost(detailPage.finalUrl)) {
            if (isAggregatorOrNoiseHost(job.applyUrl)) {
              job.originalBoardUrl = job.originalBoardUrl || job.applyUrl;
            }
            job.applyUrl = detailPage.finalUrl;
          }
        }
      }

      // Re-score against the full scraped job description — drop if stack/experience mismatch revealed!
      const rescored = scoreJobListing(job, query);
      if (rescored < 0) {
        job.matchScore = -100;
        job.contactEmail = undefined;
        job.emailCandidates = [];
        job.emailVerifiedByAi = false;
        return;
      }
      job.matchScore = rescored;

      // 2. If still no candidate emails OR the apply link is on Indeed/LinkedIn/aggregator,
      //    look up the company's real website + careers/vacancies page!
      const genericCompany = /^(adzuna employer|hiring company|remote company|tech employer|indeed employer|your route to prosperity)$/i.test(
        job.company.trim(),
      );
      const stillAggregatorApply = isAggregatorOrNoiseHost(job.applyUrl) || isAggregatorOrNoiseHost(job.url);
      if ((gatheredCandidates.length === 0 || stillAggregatorApply) && !genericCompany) {
        const found = await this.findRealCompanyEmailViaWeb(
          job.company,
          query.targetCountry,
          outreachPurpose,
        );
        if (found?.candidates && found.candidates.length > 0) {
          gatheredCandidates = mergeEmailCandidates(gatheredCandidates, found.candidates);
        }
        if (found?.websiteUrl && isAggregatorOrNoiseHost(job.url) && !isAggregatorOrNoiseHost(found.websiteUrl)) {
          job.url = found.websiteUrl;
        }
        const resolvedCompanyApply = found?.careersUrl || found?.websiteUrl;
        if (
          resolvedCompanyApply &&
          isAggregatorOrNoiseHost(job.applyUrl) &&
          !isAggregatorOrNoiseHost(resolvedCompanyApply)
        ) {
          job.originalBoardUrl = job.originalBoardUrl || job.applyUrl;
          job.applyUrl = resolvedCompanyApply;
          job.matchScore += 8;
        }
      }

      job.emailCandidates = gatheredCandidates;
      if (gatheredCandidates.length === 0) {
        job.contactEmail = undefined;
        job.emailVerifiedByAi = false;
      }
    };

    const dedupeUniqueByCompanyAndEmail = (list: JobApiListing[]): JobApiListing[] => {
      const seenEmails = new Set<string>();
      const seenCompanies = new Set<string>();
      const out: JobApiListing[] = [];
      for (const j of list) {
        const emailKey = (j.contactEmail || '').trim().toLowerCase();
        const companyKey = j.company.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
        if (emailKey && seenEmails.has(emailKey)) continue;
        if (companyKey && companyKey.length >= 3 && seenCompanies.has(companyKey)) continue;
        if (emailKey) seenEmails.add(emailKey);
        if (companyKey && companyKey.length >= 3) seenCompanies.add(companyKey);
        out.push(j);
      }
      return out;
    };

    // Throttled enrichment (5 at a time) + batched AI email gatekeeper per chunk,
    // stopping the instant we reach `targetCount` unique AI-verified jobs (or resolved direct company URLs in FORM_ONLY)!
    const enrichDeadlineMs = Date.now() + Math.min(360_000, Math.max(60_000, limit * 5000));
    const enrichThrottledUntilTarget = async (
      pool: JobApiListing[],
      alreadyVerified: JobApiListing[],
      targetCount: number,
      deadlineMs = enrichDeadlineMs,
    ): Promise<void> => {
      const CHUNK_SIZE = 5;
      for (let i = 0; i < pool.length; i += CHUNK_SIZE) {
        if (Date.now() > deadlineMs) break;
        const readyJobs =
          query.requireVerifiedEmail === false
            ? [
                ...alreadyVerified,
                ...pool.filter(
                  (j) =>
                    j.matchScore >= 0 &&
                    Boolean(j.applyUrl && !isAggregatorOrNoiseHost(j.applyUrl)),
                ),
              ]
            : [
                ...alreadyVerified,
                ...pool.filter(
                  (j) =>
                    j.matchScore >= 0 &&
                    j.emailVerifiedByAi === true &&
                    isValidCompanyEmail(j.contactEmail),
                ),
              ];
        if (dedupeUniqueByCompanyAndEmail(readyJobs).length >= targetCount) break;
        const chunk = pool.slice(i, i + CHUNK_SIZE);
        await Promise.allSettled(chunk.map((job) => enrichSingleJob(job)));
        await verifyJobEmailsBatch(chunk);
      }
    };

    // Step 0: Pull instant, pre-verified contacts from Nexora's Firestore Verified Contacts Directory
    // (+ vetted ODC-BY careerLauncher seed for matching tech searches) while keeping room for fresh live discovery!
    const verifiedEmployerJobs: JobApiListing[] = [];
    const triedEmployerNames = new Set<string>();

    if (query.requireVerifiedEmail !== false) {
      await verifiedContactsStore.ensureFresh();
      const directoryCap = Math.max(1, Math.min(limit, Math.ceil(limit * 0.6)));
      const dirContacts = verifiedContactsStore.findMatchingVerifiedContacts({
        purpose: outreachPurpose,
        role: query.role,
        skills: query.skills,
        targetCountry: query.targetCountry,
        isTechRole,
        limit: directoryCap,
        excludeEmails: query.excludeEmails,
        excludeCompanies: query.excludeCompanies,
      });
      for (const rec of dirContacts) {
        if (!isValidCompanyEmail(rec.email)) continue;
        triedEmployerNames.add(rec.organizationName);
        verifiedEmployerJobs.push({
          id: `verified-dir-${rec.id}`,
          source: 'company_direct',
          title: `${query.role} — Direct Application`,
          company: rec.organizationName,
          location: rec.country || query.targetCountry || 'Global',
          url: rec.sourceUrl || rec.websiteUrl || `https://${rec.email.split('@')[1]}`,
          applyUrl: rec.sourceUrl || rec.websiteUrl || `https://${rec.email.split('@')[1]}`,
          description:
            rec.description ||
            `${query.role} direct application to ${rec.organizationName} (${rec.country}).`,
          contactEmail: rec.email,
          emailVerifiedByAi: true,
          emailConfidence: rec.confidence,
          emailVerificationReason: rec.reason,
          tags: [query.role, ...rec.industryTags.slice(0, 4)],
          matchScore: 95,
        });
      }
      if (verifiedEmployerJobs.length > 0) {
        sourcesUsed.push('verified_directory');
        query.onProgress?.(
          `Loaded ${verifiedEmployerJobs.length} instant pre-verified employer contact(s) — discovering additional live roles...`,
        );
      }
    }

    // Step A: Scrape AI-recommended real employers in parallel, extract ALL candidate emails + context
    // (with Playwright SPA fallback for JS-only career pages), and gatekeep via MX + AI verification!
    const scrapeEmployerBatch = async (
      employers: Array<{ name: string; websiteUrl: string }>,
      targetNeeded: number,
      roundLabel = 'Round 1',
    ): Promise<void> => {
      const CHUNK = 10;
      for (let i = 0; i < employers.length; i += CHUNK) {
        const verifiedSoFar = dedupeUniqueByCompanyAndEmail(verifiedEmployerJobs).length;
        if (verifiedSoFar >= targetNeeded) break;
        query.onProgress?.(
          `${roundLabel}: Scraping employer websites (${verifiedSoFar} / ${targetNeeded} AI-verified emails found)...`,
        );
        const slice = employers.slice(i, i + CHUNK);
        slice.forEach((e) => triedEmployerNames.add(e.name));
        const resChunk = await Promise.allSettled(
          slice.map(async (emp, idx): Promise<JobApiListing | null> => {
            let origin = '';
            try {
              origin = new URL(emp.websiteUrl).origin;
            } catch {
              return null;
            }
            const fixedSubUrls = [`${origin}/careers`, `${origin}/jobs`, `${origin}/contact`];
            const [careersPage, jobsPage, contactPage, homePage] = await Promise.all([
              fetchHtmlQuick(fixedSubUrls[0]!, 3000),
              fetchHtmlQuick(fixedSubUrls[1]!, 3000),
              fetchHtmlQuick(fixedSubUrls[2]!, 3000),
              fetchHtmlQuick(emp.websiteUrl, 3500),
            ]);

            // Discover up to 2 extra real careers/vacancies/contact subpages linked on the homepage
            const extraPages: Array<{ finalUrl: string; html: string }> = [];
            if (homePage?.html) {
              const discoveredUrls = discoverRelevantSubpageUrls(
                homePage.html,
                homePage.finalUrl,
                outreachPurpose,
                [...fixedSubUrls, emp.websiteUrl],
                2,
              );
              if (discoveredUrls.length > 0) {
                const fetchedExtras = await Promise.all(
                  discoveredUrls.map((u) => fetchHtmlQuick(u, 2800)),
                );
                for (const ep of fetchedExtras) {
                  if (ep) extraPages.push(ep);
                }
              }
            }

            const pages = [careersPage, jobsPage, ...extraPages, contactPage, homePage].filter(
              (p): p is NonNullable<typeof p> => Boolean(p),
            );
            let finalUrl = homePage?.finalUrl || emp.websiteUrl;
            let desc = `${query.role} application to ${emp.name} (${query.targetCountry || 'Direct Employer'}).`;

            const candidateLists: EmailCandidateContext[][] = [];
            let detectedAts: DetectedAtsBoard | null = null;
            for (const p of pages) {
              const clean = stripHtml(p.html);
              if (p === homePage && clean.length > 40) desc = clean.slice(0, 480);
              if (!detectedAts) {
                detectedAts = detectAtsFromHtmlOrUrl(p.html, p.finalUrl);
              }
              const extracted = extractEmailCandidatesWithContext(p.html, {
                sourceUrl: p.finalUrl,
              });
              if (extracted.length > 0) candidateLists.push(extracted);
            }

            // Auto-ATS Upgrade: if this employer uses Greenhouse/Lever/Ashby/Workable/SmartRecruiters/etc.,
            // pull their actual live open jobs JSON so we apply for a REAL open requisition instead of a generic pitch!
            let matchedAtsJob: Awaited<ReturnType<typeof pickBestMatchingAtsJob>> | undefined;
            if (detectedAts) {
              const atsPostings = await fetchJobsFromDetectedAts(detectedAts, emp.name, 4200);
              matchedAtsJob = pickBestMatchingAtsJob(atsPostings, {
                role: query.role,
                searchTitles: titlesToSearch,
                skills: query.skills,
                targetCountry: query.targetCountry,
              });
              if (matchedAtsJob) {
                const atsDescEmails = extractEmailCandidatesWithContext(matchedAtsJob.description, {
                  sourceUrl: matchedAtsJob.url,
                });
                if (atsDescEmails.length > 0) candidateLists.push(atsDescEmails);
              }
            }

            let mergedCandidates = mergeEmailCandidates(...candidateLists);

            // Playwright SPA Fallback: if raw fetch found 0 emails and a careers/contact/home page is a JS SPA shell, hydrate it!
            if (mergedCandidates.length === 0) {
              const spaPage = pages.find((p) => looksLikeSpaShell(p.html));
              if (spaPage) {
                const rendered = await renderSpaPageHtml(spaPage.finalUrl, 6500);
                if (rendered) {
                  const spaCandidates = extractEmailCandidatesWithContext(rendered.html, {
                    sourceUrl: rendered.finalUrl,
                  });
                  if (spaCandidates.length > 0) {
                    mergedCandidates = mergeEmailCandidates(spaCandidates);
                    finalUrl = rendered.finalUrl;
                  }
                }
              }
            }

            if (mergedCandidates.length === 0) {
              const found = await this.findRealCompanyEmailViaWeb(
                emp.name,
                query.targetCountry,
                outreachPurpose,
              );
              if (found?.candidates && found.candidates.length > 0) {
                mergedCandidates = mergeEmailCandidates(found.candidates);
                if (found.websiteUrl) finalUrl = found.websiteUrl;
              }
            }

            if (mergedCandidates.length === 0) return null;
            return {
              id: matchedAtsJob?.id || `employer-direct-${triedEmployerNames.size}-${idx}-${Date.now()}`,
              source: matchedAtsJob ? matchedAtsJob.provider : ('company_direct' as const),
              title: matchedAtsJob ? matchedAtsJob.title : `${query.role} — Direct Application`,
              company: emp.name,
              location: matchedAtsJob?.location || query.targetCountry || 'Direct Employer',
              postedDate: matchedAtsJob?.postedDate,
              salary: matchedAtsJob?.salary,
              url: matchedAtsJob?.url || finalUrl,
              applyUrl: matchedAtsJob?.applyUrl || finalUrl,
              description: matchedAtsJob?.description || desc,
              emailCandidates: mergedCandidates,
              tags: matchedAtsJob ? Array.from(new Set([query.role, ...matchedAtsJob.tags])) : [query.role],
              matchScore: matchedAtsJob ? 96 : 92,
            } satisfies JobApiListing;
          }),
        );

        const rawChunkJobs = resChunk
          .filter(
            (r): r is PromiseFulfilledResult<JobApiListing | null> =>
              r.status === 'fulfilled' && Boolean(r.value),
          )
          .map((r) => r.value!);

        if (rawChunkJobs.length > 0) {
          query.onProgress?.(
            `${roundLabel}: AI verifying ${rawChunkJobs.length} candidate employer email(s) (${verifiedSoFar} / ${targetNeeded} approved)...`,
          );
          await verifyJobEmailsBatch(rawChunkJobs);
          for (const verifiedJob of rawChunkJobs) {
            if (verifiedJob.emailVerifiedByAi === true && isValidCompanyEmail(verifiedJob.contactEmail)) {
              verifiedEmployerJobs.push(verifiedJob);
            }
          }
        }

        const updatedVerified = dedupeUniqueByCompanyAndEmail(verifiedEmployerJobs).length;
        query.onProgress?.(
          `${roundLabel}: Approved ${updatedVerified} / ${targetNeeded} AI-verified company emails so far...`,
        );
      }
    };

    // Step B (Active Job Postings FIRST): Screen fresh LinkedIn / Adzuna / Jooble / Greenhouse / Lever / Africa RSS
    // job openings against the candidate's CV ONCE, then enrich & AI-verify their hiring company emails!
    let approvedPool: JobApiListing[] = dedupeUniqueByCompanyAndEmail(scored);
    if (approvedPool.length > 0 && (query.cvText || (query.skills && query.skills.length > 0))) {
      approvedPool = await filterJobsByCvFitWithAI(
        {
          role: query.role,
          skills: query.skills,
          yearsExperience: query.candidateYearsExperience,
          cvText: query.cvText,
          customerId: query.customerId,
        },
        approvedPool.slice(0, 35),
      );
    }

    // Start enrichment timer AFTER CV-fit screening finishes so AI latency never eats the enrichment budget!
    const freshEnrichDeadlineMs = Date.now() + Math.min(240_000, Math.max(45_000, limit * 4000));
    const targetVerified = query.requireVerifiedEmail ? limit : Math.min(limit, 8);
    await enrichThrottledUntilTarget(approvedPool, verifiedEmployerJobs, targetVerified, freshEnrichDeadlineMs);

    // Step A (Direct Employers): If active job-board + directory matches haven't filled `limit`,
    // scrape AI-recommended employers & AI-verify their emails until `limit` is met!
    const verifiedAfterBoards = dedupeUniqueByCompanyAndEmail([
      ...approvedPool.filter((j) => j.matchScore >= 0 && j.emailVerifiedByAi === true && isValidCompanyEmail(j.contactEmail)),
      ...verifiedEmployerJobs,
    ]).length;
    if (
      verifiedAfterBoards < limit &&
      query.recommendedEmployers &&
      query.recommendedEmployers.length > 0
    ) {
      const remainingFromBoards = Math.max(1, limit - (verifiedAfterBoards - verifiedEmployerJobs.length));
      await scrapeEmployerBatch(query.recommendedEmployers, remainingFromBoards);
      if (verifiedEmployerJobs.length > 0) {
        sourcesUsed.push('employer_direct_scrape');
      }
    }

    // Combine active job-board verified matches (LinkedIn, Adzuna, Jooble, etc.) FIRST + direct verified employers
    approvedPool = dedupeUniqueByCompanyAndEmail([...approvedPool, ...verifiedEmployerJobs]);

    // Step C: If STILL short of `limit` unique AI-verified jobs, paginate LinkedIn, Adzuna & JSearch
    if (query.requireVerifiedEmail) {
      const getVerifiedSoFar = () =>
        dedupeUniqueByCompanyAndEmail(
          approvedPool.filter(
            (j) =>
              j.matchScore >= 0 &&
              j.emailVerifiedByAi === true &&
              isValidCompanyEmail(j.contactEmail),
          ),
        );

      const maxPages = limit > 30 ? 6 : limit > 10 ? 4 : 2;
      for (let page = 2; page <= maxPages && getVerifiedSoFar().length < limit && Date.now() < freshEnrichDeadlineMs; page++) {
        const pageTasks: Array<Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }>> = [];
        if (titlesToSearch[0] && apiCfg.enableLinkedInGuest) {
          pageTasks.push(this.fetchLinkedInPublicJobs({ ...query, role: titlesToSearch[0], page }));
        }
        for (const title of titlesToSearch) {
          for (const cc of adzunaCountries) {
            const pagedQuery: JobSearchQuery = {
              ...query,
              role: title,
              page,
              ...(cc
                ? {
                    targetCountry:
                      cc === 'gb'
                        ? 'United Kingdom'
                        : cc === 'us'
                          ? 'United States'
                          : cc === 'za'
                            ? 'South Africa'
                            : 'Canada',
                  }
                : {}),
            };
            if (apiCfg.enableAdzuna && apiCfg.adzunaAppId && apiCfg.adzunaAppKey) {
              pageTasks.push(this.fetchAdzuna(pagedQuery, apiCfg.adzunaAppId, apiCfg.adzunaAppKey));
            }
            if (apiCfg.enableJSearch && apiCfg.rapidApiKey) {
              pageTasks.push(this.fetchIndeedViaJSearch(pagedQuery, apiCfg.rapidApiKey));
            }
          }
        }
        if (pageTasks.length === 0) break;
        const pageSettled = await Promise.allSettled(pageTasks);
        let newCandidates: JobApiListing[] = [];
        for (const res of pageSettled) {
          if (res.status === 'fulfilled') {
            for (const item of res.value.items) {
              const key = `${item.company.toLowerCase().trim()}::${item.title.toLowerCase().trim()}`;
              if (seen.has(key)) continue;
              seen.add(key);
              const matchScore = scoreJobListing(item, query);
              if (matchScore < 0) continue;
              newCandidates.push({ ...item, matchScore });
            }
          }
        }
        newCandidates = dedupeUniqueByCompanyAndEmail(newCandidates);
        if (newCandidates.length === 0) break;

        await enrichThrottledUntilTarget(newCandidates, getVerifiedSoFar(), limit, freshEnrichDeadlineMs);
        approvedPool.push(...newCandidates);
      }

      // Step D: Dynamically request additional batches of unique real employers via Nexora AI
      // until we genuinely reach the user's exact requested count with AI-verified emails
      const maxExtraRounds = Math.min(12, Math.ceil(limit / 8) + 2);
      const stepDDeadlineMs = Date.now() + Math.min(480_000, Math.max(90_000, limit * 10_000));
      for (
        let round = 1;
        round <= maxExtraRounds && getVerifiedSoFar().length < limit && Date.now() < stepDDeadlineMs;
        round++
      ) {
        const currentFound = getVerifiedSoFar().length;
        const remainingNeeded = limit - currentFound;
        query.onProgress?.(
          `Found ${currentFound} / ${limit} AI-verified hiring emails — discovering batch ${round + 1} employers...`,
        );
        const alreadyKnownCompanies = [
          ...Array.from(triedEmployerNames),
          ...approvedPool.map((j) => j.company),
        ];
        const moreEmployers = await discoverAdditionalEmployersWithAI({
          role: query.role,
          matchingTitles: titlesToSearch,
          targetCountry: query.targetCountry,
          excludeCompanies: alreadyKnownCompanies,
          batchSize: Math.min(35, Math.max(20, remainingNeeded * 3)),
          customerId: query.customerId,
        });
        if (moreEmployers.length === 0) break;

        const beforeCount = verifiedEmployerJobs.length;
        await scrapeEmployerBatch(moreEmployers, limit, `Round ${round + 1}`);
        const newlyVerified = verifiedEmployerJobs.slice(beforeCount);
        if (newlyVerified.length > 0) {
          approvedPool = dedupeUniqueByCompanyAndEmail([...approvedPool, ...newlyVerified]);
        }
      }

      // Final top-up from Verified Contacts Directory if live scraping still ended short of `limit`
      if (getVerifiedSoFar().length < limit) {
        const needed = limit - getVerifiedSoFar().length;
        const usedEmails = new Set<string>([
          ...(query.excludeEmails ? Array.from(query.excludeEmails) : []),
          ...approvedPool.map((j) => (j.contactEmail || '').toLowerCase()).filter(Boolean),
        ]);
        const usedCompanies = new Set<string>([
          ...(query.excludeCompanies ? Array.from(query.excludeCompanies) : []),
          ...approvedPool.map((j) => j.company.toLowerCase()),
        ]);
        const topUp = verifiedContactsStore.findMatchingVerifiedContacts({
          purpose: outreachPurpose,
          role: query.role,
          skills: query.skills,
          targetCountry: query.targetCountry,
          isTechRole,
          limit: needed,
          excludeEmails: usedEmails,
          excludeCompanies: usedCompanies,
        });
        for (const rec of topUp) {
          if (!isValidCompanyEmail(rec.email)) continue;
          approvedPool.push({
            id: `verified-dir-topup-${rec.id}`,
            source: 'company_direct',
            title: `${query.role} — Direct Application`,
            company: rec.organizationName,
            location: rec.country || query.targetCountry || 'Global',
            url: rec.sourceUrl || rec.websiteUrl || `https://${rec.email.split('@')[1]}`,
            applyUrl: rec.sourceUrl || rec.websiteUrl || `https://${rec.email.split('@')[1]}`,
            description:
              rec.description ||
              `${query.role} direct application to ${rec.organizationName} (${rec.country}).`,
            contactEmail: rec.email,
            emailVerifiedByAi: true,
            emailConfidence: rec.confidence,
            emailVerificationReason: rec.reason,
            tags: [query.role, ...rec.industryTags.slice(0, 4)],
            matchScore: 93,
          });
        }
      }
    }

    const qualified = approvedPool.filter((j) => j.matchScore >= 0);
    // Final sweep: guarantee no unverified candidate email slips out of searchJobs
    await verifyJobEmailsBatch(qualified);
    qualified.sort((a, b) => b.matchScore - a.matchScore);

    // Prefer unique jobs (by company & email) that passed AI email verification!
    const withEmail = dedupeUniqueByCompanyAndEmail(
      qualified.filter((j) => j.emailVerifiedByAi === true && isValidCompanyEmail(j.contactEmail)),
    );
    const finalJobs = query.requireVerifiedEmail
      ? withEmail.slice(0, limit)
      : (withEmail.length >= limit
          ? withEmail
          : [...withEmail, ...dedupeUniqueByCompanyAndEmail(qualified.filter((j) => !j.emailVerifiedByAi || !isValidCompanyEmail(j.contactEmail)))]
        ).slice(0, limit);

    logger.info(
      {
        totalFound: scored.length,
        withVerifiedEmail: withEmail.length,
        returned: finalJobs.length,
        sourcesUsed,
      },
      'Aggregated & AI-verified live jobs',
    );

    return {
      jobs: finalJobs,
      sourcesUsed,
    };
  }

  /**
   * Fetches the latest publicly listed LinkedIn job postings (last 7 days, sorted newest-first)
   * via LinkedIn's unauthenticated guest search endpoint (zero login / zero API key required).
   * Hiring companies are then matched against Nexora's Verified Directory + AI Email Gatekeeper.
   */
  public async fetchLinkedInPublicJobs(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const isGlobal =
        !query.targetCountry ||
        /anywhere|worldwide|global|remote|international/i.test(query.targetCountry);
      const locationParam = isGlobal ? 'Worldwide' : query.targetCountry!.trim();
      const start = Math.max(0, ((query.page ?? 1) - 1) * 10);
      const remoteFilter = isGlobal ? '&f_WT=2' : '';
      // f_TPR=r604800 => posted within the last 7 days; sortBy=DD => newest first
      const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(query.role)}&location=${encodeURIComponent(locationParam)}&f_TPR=r604800&sortBy=DD${remoteFilter}&start=${start}`;

      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(6500),
      });
      if (!res.ok) return { source: 'linkedin', items: [] };
      const html = await res.text();
      const items = parseLinkedInGuestCards(html, query.role, query.targetCountry).slice(0, 12);
      return { source: 'linkedin', items };
    } catch {
      return { source: 'linkedin', items: [] };
    }
  }

  /**
   * Fetches live job openings (including Indeed-indexed roles) via SerpAPI `google_jobs`.
   */
  public async fetchSerpApiGoogleJobs(
    query: JobSearchQuery,
    apiKey: string,
    opts?: { indeedOnly?: boolean },
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    const fallbackSource = opts?.indeedOnly ? 'serpapi_indeed' : 'serpapi_google_jobs';
    try {
      const countryGlMap: Record<string, string> = {
        'south africa': 'za',
        sa: 'za',
        'united kingdom': 'gb',
        uk: 'gb',
        england: 'gb',
        scotland: 'gb',
        britain: 'gb',
        'united states': 'us',
        usa: 'us',
        us: 'us',
        canada: 'ca',
        australia: 'au',
        germany: 'de',
        deutschland: 'de',
        netherlands: 'nl',
        uae: 'ae',
        dubai: 'ae',
        ireland: 'ie',
        'new zealand': 'nz',
        nigeria: 'ng',
        kenya: 'ke',
        india: 'in',
      };
      const countryLower = (query.targetCountry || '').trim().toLowerCase();
      const gl = Object.entries(countryGlMap).find(([k]) => countryLower.includes(k))?.[1] || 'us';
      const countryHint =
        query.targetCountry && !/anywhere|worldwide|global|remote|international/i.test(query.targetCountry)
          ? query.targetCountry.trim()
          : '';
      const q = `${query.role}${countryHint ? ` ${countryHint}` : ''}${opts?.indeedOnly ? ' Indeed' : ''}`.trim();
      const url = `https://serpapi.com/search.json?engine=google_jobs&q=${encodeURIComponent(q)}&hl=en&gl=${encodeURIComponent(gl)}&api_key=${encodeURIComponent(apiKey)}`;

      const res = await fetch(url, { signal: AbortSignal.timeout(8500) });
      if (!res.ok) return { source: fallbackSource, items: [] };
      const json = (await res.json()) as { jobs_results?: Array<Record<string, any>> };
      const items = parseSerpApiGoogleJobsResults(json.jobs_results || [], query, opts).slice(0, 15);
      return { source: fallbackSource, items };
    } catch {
      return { source: fallbackSource, items: [] };
    }
  }

  private async fetchIndeedViaJSearch(
    query: JobSearchQuery,
    apiKey: string,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const countryIsoMap: Record<string, string> = {
        'south africa': 'za',
        sa: 'za',
        'united kingdom': 'gb',
        uk: 'gb',
        'united states': 'us',
        usa: 'us',
        us: 'us',
        canada: 'ca',
        australia: 'au',
        germany: 'de',
        nigeria: 'ng',
        kenya: 'ke',
        uae: 'ae',
        dubai: 'ae',
        ireland: 'ie',
        netherlands: 'nl',
        'new zealand': 'nz',
      };
      const countryLower = (query.targetCountry || '').trim().toLowerCase();
      const isoCountry = Object.entries(countryIsoMap).find(([k]) => countryLower.includes(k))?.[1];
      const q = `${query.role}${query.targetCountry && !/anywhere|worldwide|global/i.test(query.targetCountry) ? ` ${query.targetCountry}` : ''}`;
      const pageNum = Math.max(1, query.page ?? 1);
      const countryParam = isoCountry ? `&country=${encodeURIComponent(isoCountry)}` : '';
      const url = `https://jsearch.p.rapidapi.com/search-v2?query=${encodeURIComponent(q)}&page=${pageNum}&num_pages=1${countryParam}`;

      const res = await fetch(url, {
        headers: {
          'X-RapidAPI-Key': apiKey,
          'X-RapidAPI-Host': 'jsearch.p.rapidapi.com',
        },
        signal: AbortSignal.timeout(9500),
      });
      if (!res.ok) return { source: 'indeed_jsearch', items: [] };
      const json = (await res.json()) as {
        data?: Array<Record<string, any>> | { jobs?: Array<Record<string, any>> };
      };
      const rawJobs = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json?.data?.jobs)
          ? json.data.jobs
          : [];

      const items = rawJobs.slice(0, 12).map((j, idx) => {
        const desc = stripHtml(j.job_description || '');
        const options = Array.isArray(j.apply_options)
          ? (j.apply_options as Array<{ publisher?: string; apply_link?: string; is_direct?: boolean }>)
          : [];
        const directOpt =
          options.find((o) => o?.is_direct && o?.apply_link) ||
          options.find((o) => o?.apply_link && !isAggregatorOrNoiseHost(o.apply_link));
        const employerSite =
          typeof j.employer_website === 'string' && /^https?:\/\//i.test(j.employer_website)
            ? j.employer_website
            : undefined;
        const primaryApply =
          directOpt?.apply_link || j.job_apply_link || j.job_google_link || 'https://www.indeed.com';
        const bestUrl =
          isAggregatorOrNoiseHost(primaryApply) && employerSite ? employerSite : primaryApply;
        const company = j.employer_name || 'Hiring Company';
        const locationLabel =
          j.job_location ||
          [j.job_city, j.job_state, j.job_country].filter(Boolean).join(', ') ||
          query.targetCountry ||
          'Remote';

        return {
          id: `jsearch-${j.job_id || idx}`,
          source: 'indeed_jsearch' as const,
          title: j.job_title || query.role,
          company,
          location: locationLabel,
          url: bestUrl,
          applyUrl: bestUrl,
          salary: j.job_min_salary && j.job_max_salary ? `${j.job_min_salary}-${j.job_max_salary}` : undefined,
          description: desc.slice(0, 500),
          contactEmail: extractEmailFromText(desc),
          tags: Array.isArray(j.job_required_skills) ? j.job_required_skills : [],
        };
      });
      return { source: 'indeed_jsearch', items };
    } catch {
      return { source: 'indeed_jsearch', items: [] };
    }
  }

  private async fetchIndeedPublisher(
    query: JobSearchQuery,
    publisherId: string,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const countryMap: Record<string, string> = {
        'united states': 'us',
        usa: 'us',
        canada: 'ca',
        uk: 'gb',
        'united kingdom': 'gb',
        'south africa': 'za',
        germany: 'de',
      };
      const co = countryMap[(query.targetCountry || '').toLowerCase()] || 'us';
      const url = `https://api.indeed.com/ads/apisearch?publisher=${encodeURIComponent(publisherId)}&q=${encodeURIComponent(query.role)}&co=${co}&format=json&v=2&limit=10`;
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return { source: 'indeed_publisher', items: [] };
      const json = (await res.json()) as { results?: Array<Record<string, any>> };
      const items = (json.results || []).map((j, idx) => {
        const company = j.company || 'Indeed Employer';
        const applyUrl = j.url || 'https://www.indeed.com';
        const desc = stripHtml(j.snippet || '');
        return {
          id: `indeed-${j.jobkey || idx}`,
          source: 'indeed_publisher' as const,
          title: j.jobtitle || query.role,
          company,
          location: j.formattedLocation || query.targetCountry || 'Remote',
          url: applyUrl,
          applyUrl,
          description: desc,
          contactEmail: extractEmailFromText(desc),
          tags: [],
        };
      });
      return { source: 'indeed_publisher', items };
    } catch {
      return { source: 'indeed_publisher', items: [] };
    }
  }

  private async fetchAdzuna(
    query: JobSearchQuery,
    appId: string,
    appKey: string,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const countryMap: Record<string, string> = {
        'united states': 'us',
        usa: 'us',
        canada: 'ca',
        uk: 'gb',
        'united kingdom': 'gb',
        england: 'gb',
        scotland: 'gb',
        wales: 'gb',
        britain: 'gb',
        'south africa': 'za',
        germany: 'de',
        deutschland: 'de',
        australia: 'au',
        'new zealand': 'nz',
        netherlands: 'nl',
        holland: 'nl',
        france: 'fr',
        austria: 'at',
        switzerland: 'ch',
        singapore: 'sg',
        poland: 'pl',
        belgium: 'be',
        italy: 'it',
        spain: 'es',
        india: 'in',
        brazil: 'br',
      };
      const lowerCountry = (query.targetCountry || '').toLowerCase();
      const matchedEntry = Object.entries(countryMap).find(([k]) => lowerCountry.includes(k));
      const cc = matchedEntry?.[1] || 'gb';
      const pageNum = Math.max(1, query.page ?? 1);
      const url = `https://api.adzuna.com/v1/api/jobs/${cc}/search/${pageNum}?app_id=${encodeURIComponent(appId)}&app_key=${encodeURIComponent(appKey)}&what=${encodeURIComponent(query.role)}&results_per_page=15`;
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return { source: 'adzuna', items: [] };
      const json = (await res.json()) as { results?: Array<Record<string, any>> };
      const items = (json.results || []).map((j, idx) => {
        const company = j.company?.display_name || 'Adzuna Employer';
        const applyUrl = j.redirect_url || 'https://www.adzuna.com';
        const desc = stripHtml(j.description || '');
        return {
          id: `adzuna-${j.id || idx}`,
          source: 'adzuna' as const,
          title: j.title || query.role,
          company,
          location: j.location?.display_name || query.targetCountry || 'International',
          url: applyUrl,
          applyUrl,
          salary: j.salary_min && j.salary_max ? `${j.salary_min}-${j.salary_max}` : undefined,
          description: desc.slice(0, 500),
          contactEmail: extractEmailFromText(desc),
          tags: [],
        };
      });
      return { source: 'adzuna', items };
    } catch {
      return { source: 'adzuna', items: [] };
    }
  }

  private async fetchRemotive(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const searchTerm = (query.skills?.[0] || query.role.split(' ')[0] || 'software').trim();
      const categoryParam = ENGINEERING_TITLE_SIGNAL_REGEX.test(query.role) ? '&category=software-dev' : '';
      const url = `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(searchTerm)}${categoryParam}&limit=12`;
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return { source: 'remotive', items: [] };
      const json = (await res.json()) as { jobs?: Array<Record<string, any>> };
      const items = (json.jobs || []).slice(0, 10).map((j) => {
        const company = j.company_name || 'Remote Company';
        const applyUrl = j.url || 'https://remotive.com';
        const desc = stripHtml(j.description || '');
        return {
          id: `remotive-${j.id}`,
          source: 'remotive' as const,
          title: j.title || query.role,
          company,
          location: j.candidate_required_location || 'Remote / Worldwide',
          url: applyUrl,
          applyUrl,
          salary: j.salary || undefined,
          description: desc.slice(0, 500),
          contactEmail: extractEmailFromText(desc),
          tags: Array.isArray(j.tags) ? j.tags.slice(0, 6) : [],
        };
      });
      return { source: 'remotive', items };
    } catch {
      return { source: 'remotive', items: [] };
    }
  }

  private async fetchArbeitnow(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const res = await fetch('https://www.arbeitnow.com/api/job-board-api', {
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return { source: 'arbeitnow', items: [] };
      const json = (await res.json()) as { data?: Array<Record<string, any>> };
      const roleTokens = query.role
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !GENERIC_ROLE_WORDS.has(w));
      const filtered = (json.data || [])
        .filter((j) => {
          const t = `${j.title || ''} ${(j.tags || []).join(' ')}`.toLowerCase();
          return roleTokens.length > 0 ? roleTokens.some((tok) => t.includes(tok)) : t.includes(query.role.toLowerCase());
        })
        .slice(0, 10);

      const items = filtered.map((j, idx) => {
        const company = j.company_name || 'Tech Company';
        const applyUrl = j.url || 'https://www.arbeitnow.com';
        const desc = stripHtml(j.description || '');
        return {
          id: `arbeitnow-${j.slug || idx}`,
          source: 'arbeitnow' as const,
          title: j.title || query.role,
          company,
          location: j.location || (j.remote ? 'Remote' : 'Europe / International'),
          url: applyUrl,
          applyUrl,
          description: desc.slice(0, 500),
          contactEmail: extractEmailFromText(desc),
          tags: Array.isArray(j.tags) ? j.tags.slice(0, 6) : [],
        };
      });
      return { source: 'arbeitnow', items };
    } catch {
      return { source: 'arbeitnow', items: [] };
    }
  }

  /**
   * Queries curated public ATS JSON feeds across Ashby (with salary bands), Workable (including SA/Africa),
   * SmartRecruiters, and Recruitee — zero API key required.
   */
  private async fetchMultiAtsBoards(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const postings = await fetchCuratedMultiAtsJobs({
        role: query.role,
        searchTitles: query.searchTitles,
        skills: query.skills,
        targetCountry: query.targetCountry,
        maxResults: 20,
      });
      const items: Array<Omit<JobApiListing, 'matchScore'>> = postings.map((p) => ({
        id: p.id,
        source: p.provider,
        title: p.title,
        company: p.company,
        location: p.location,
        postedDate: p.postedDate,
        salary: p.salary,
        url: p.url,
        applyUrl: p.applyUrl,
        description: p.description,
        contactEmail: extractEmailFromText(p.description),
        tags: p.tags,
      }));
      return { source: 'multi_ats_json', items };
    } catch {
      return { source: 'multi_ats_json', items: [] };
    }
  }

  /**
   * Official Greenhouse Public Job Board JSON API (zero API key required).
   * Queries curated active public Greenhouse boards and filters by candidate role & skills.
   */
  private async fetchGreenhouseBoards(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    const boards = [
      { slug: 'monzo', company: 'Monzo' },
      { slug: 'stripe', company: 'Stripe' },
      { slug: 'cloudflare', company: 'Cloudflare' },
      { slug: 'vercel', company: 'Vercel' },
      { slug: 'gitlab', company: 'GitLab' },
      { slug: 'remotecom', company: 'Remote.com' },
      { slug: 'intercom', company: 'Intercom' },
      { slug: 'figma', company: 'Figma' },
    ];
    const tokens = `${query.role} ${(query.skills || []).slice(0, 6).join(' ')}`
      .toLowerCase()
      .split(/[^a-z0-9+#.]+/)
      .filter((t) => t.length >= 3 && !GENERIC_ROLE_WORDS.has(t));

    const results = await Promise.allSettled(
      boards.map(async (b) => {
        const res = await fetch(
          `https://boards-api.greenhouse.io/v1/boards/${b.slug}/jobs?content=true`,
          { signal: AbortSignal.timeout(5500) },
        );
        if (!res.ok) return [];
        const json = (await res.json()) as { jobs?: Array<Record<string, any>> };
        return (json.jobs || [])
          .filter((j) => {
            const hay = `${j.title || ''} ${j.location?.name || ''}`.toLowerCase();
            return tokens.length === 0 || tokens.some((tok) => hay.includes(tok));
          })
          .slice(0, 4)
          .map((j) => {
            const desc = stripHtml(j.content || '');
            return {
              id: `greenhouse-${b.slug}-${j.id}`,
              source: 'greenhouse' as const,
              title: String(j.title || query.role),
              company: b.company,
              location: String(j.location?.name || 'Remote / Hybrid'),
              url: String(j.absolute_url || `https://boards.greenhouse.io/${b.slug}`),
              applyUrl: String(j.absolute_url || `https://boards.greenhouse.io/${b.slug}`),
              description: desc.slice(0, 700),
              contactEmail: extractEmailFromText(desc),
              tags: [b.company, 'Greenhouse'],
            };
          });
      }),
    );

    const items = results
      .filter((r): r is PromiseFulfilledResult<any[]> => r.status === 'fulfilled')
      .flatMap((r) => r.value)
      .slice(0, 16);
    return { source: 'greenhouse', items };
  }

  /**
   * Official Lever Public Postings JSON API (zero API key required).
   */
  private async fetchLeverBoards(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    const boards = [
      { slug: 'netflix', company: 'Netflix' },
      { slug: 'spotify', company: 'Spotify' },
      { slug: 'plaid', company: 'Plaid' },
      { slug: 'palantir', company: 'Palantir' },
      { slug: 'wealthsimple', company: 'Wealthsimple' },
      { slug: 'paystack', company: 'Paystack' },
    ];
    const tokens = `${query.role} ${(query.skills || []).slice(0, 6).join(' ')}`
      .toLowerCase()
      .split(/[^a-z0-9+#.]+/)
      .filter((t) => t.length >= 3 && !GENERIC_ROLE_WORDS.has(t));

    const results = await Promise.allSettled(
      boards.map(async (b) => {
        const res = await fetch(`https://api.lever.co/v0/postings/${b.slug}?mode=json`, {
          signal: AbortSignal.timeout(5500),
        });
        if (!res.ok) return [];
        const jobs = (await res.json()) as Array<Record<string, any>>;
        if (!Array.isArray(jobs)) return [];
        return jobs
          .filter((j) => {
            const hay = `${j.text || ''} ${j.categories?.team || ''} ${j.categories?.location || ''}`.toLowerCase();
            return tokens.length === 0 || tokens.some((tok) => hay.includes(tok));
          })
          .slice(0, 4)
          .map((j) => {
            const desc = stripHtml(j.descriptionPlain || j.description || '');
            return {
              id: `lever-${b.slug}-${j.id}`,
              source: 'lever' as const,
              title: String(j.text || query.role),
              company: b.company,
              location: String(j.categories?.location || 'Remote / Hybrid'),
              url: String(j.hostedUrl || `https://jobs.lever.co/${b.slug}`),
              applyUrl: String(j.applyUrl || j.hostedUrl || `https://jobs.lever.co/${b.slug}`),
              description: desc.slice(0, 700),
              contactEmail: extractEmailFromText(desc),
              tags: [b.company, 'Lever'],
            };
          });
      }),
    );

    const items = results
      .filter((r): r is PromiseFulfilledResult<any[]> => r.status === 'fulfilled')
      .flatMap((r) => r.value)
      .slice(0, 14);
    return { source: 'lever', items };
  }

  /**
   * Official Himalayas Public Remote Jobs JSON API (zero API key required).
   */
  private async fetchHimalayas(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const res = await fetch('https://himalayas.app/jobs/api?limit=30', {
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return { source: 'himalayas', items: [] };
      const json = (await res.json()) as { jobs?: Array<Record<string, any>> };
      const tokens = `${query.role} ${(query.skills || []).slice(0, 6).join(' ')}`
        .toLowerCase()
        .split(/[^a-z0-9+#.]+/)
        .filter((t) => t.length >= 3 && !GENERIC_ROLE_WORDS.has(t));

      const items = (json.jobs || [])
        .filter((j) => {
          const hay = `${j.title || ''} ${(j.categories || []).join(' ')} ${j.excerpt || ''}`.toLowerCase();
          return tokens.length === 0 || tokens.some((tok) => hay.includes(tok));
        })
        .slice(0, 12)
        .map((j, idx) => {
          const desc = stripHtml(j.description || j.excerpt || '');
          const applyUrl = String(j.applicationLink || j.guid || 'https://himalayas.app/jobs');
          return {
            id: `himalayas-${j.guid || idx}`,
            source: 'himalayas' as const,
            title: String(j.title || query.role),
            company: String(j.companyName || 'Remote Employer'),
            location: Array.isArray(j.locationRestrictions) && j.locationRestrictions.length > 0
              ? j.locationRestrictions.join(', ')
              : 'Remote / Worldwide',
            url: applyUrl,
            applyUrl,
            salary: j.minSalary && j.maxSalary ? `${j.currency || '$'}${j.minSalary}-${j.maxSalary}` : undefined,
            description: desc.slice(0, 700),
            contactEmail: extractEmailFromText(desc),
            tags: Array.isArray(j.categories) ? j.categories.slice(0, 6) : [],
          };
        });
      return { source: 'himalayas', items };
    } catch {
      return { source: 'himalayas', items: [] };
    }
  }

  /**
   * Official Jooble Jobs REST API (covers 60+ countries including South Africa, UK, US, Canada, Germany).
   * Enabled automatically when JOOBLE_API_KEY is set in .env.
   */
  private async fetchJooble(
    query: JobSearchQuery,
    apiKey: string,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const res = await fetch(`https://jooble.org/api/${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          keywords: query.role,
          location:
            query.targetCountry && !/anywhere|worldwide|global|remote/i.test(query.targetCountry)
              ? query.targetCountry
              : '',
          page: String(query.page ?? 1),
        }),
        signal: AbortSignal.timeout(6500),
      });
      if (!res.ok) return { source: 'jooble', items: [] };
      const json = (await res.json()) as { jobs?: Array<Record<string, any>> };
      const items = (json.jobs || []).slice(0, 15).map((j, idx) => {
        const desc = stripHtml(j.snippet || '');
        const applyUrl = String(j.link || 'https://jooble.org');
        return {
          id: `jooble-${j.id || idx}`,
          source: 'jooble' as const,
          title: String(j.title || query.role),
          company: String(j.company || 'Jooble Employer'),
          location: String(j.location || query.targetCountry || 'International'),
          url: applyUrl,
          applyUrl,
          salary: j.salary ? String(j.salary) : undefined,
          description: desc.slice(0, 700),
          contactEmail: extractEmailFromText(desc),
          tags: [String(j.type || 'Full-time')],
        };
      });
      return { source: 'jooble', items };
    } catch {
      return { source: 'jooble', items: [] };
    }
  }

  /**
   * Official Reed.co.uk Jobs API (UK roles across all professions).
   * Enabled automatically when REED_API_KEY is set in .env.
   */
  private async fetchReedUk(
    query: JobSearchQuery,
    apiKey: string,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const authHeader = `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`;
      const skip = ((query.page ?? 1) - 1) * 15;
      const url = `https://www.reed.co.uk/api/1.0/search?keywords=${encodeURIComponent(query.role)}&resultsToTake=15&resultsToSkip=${skip}`;
      const res = await fetch(url, {
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(6500),
      });
      if (!res.ok) return { source: 'reed', items: [] };
      const json = (await res.json()) as { results?: Array<Record<string, any>> };
      const items = (json.results || []).map((j, idx) => {
        const desc = stripHtml(j.jobDescription || '');
        const applyUrl = String(j.jobUrl || 'https://www.reed.co.uk');
        return {
          id: `reed-${j.jobId || idx}`,
          source: 'reed' as const,
          title: String(j.jobTitle || query.role),
          company: String(j.employerName || 'UK Employer'),
          location: String(j.locationName || 'United Kingdom'),
          url: applyUrl,
          applyUrl,
          salary: j.minimumSalary && j.maximumSalary ? `£${j.minimumSalary}-£${j.maximumSalary}` : undefined,
          description: desc.slice(0, 700),
          contactEmail: extractEmailFromText(desc),
          tags: ['UK', 'Reed'],
        };
      });
      return { source: 'reed', items };
    } catch {
      return { source: 'reed', items: [] };
    }
  }

  private parseRssItems(xml: string): Array<{
    title: string;
    link: string;
    description: string;
    categories: string[];
  }> {
    const unwrapCdata = (s: string) =>
      s
        .replace(/^<!\[CDATA\[/i, '')
        .replace(/\]\]>$/, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#039;|&#39;/g, "'")
        .trim();

    const items: Array<{ title: string; link: string; description: string; categories: string[] }> = [];
    const blocks = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
    for (const block of blocks) {
      const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const linkMatch = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
      const contentMatch = block.match(/<content:encoded[^>]*>([\s\S]*?)<\/content:encoded>/i);
      const descMatch = block.match(/<description[^>]*>([\s\S]*?)<\/description>/i);
      const cats = [...block.matchAll(/<category[^>]*>([\s\S]*?)<\/category>/gi)].map((m) =>
        stripHtml(unwrapCdata(m[1] || '')),
      );
      const title = stripHtml(unwrapCdata(titleMatch?.[1] || ''));
      const link = unwrapCdata(linkMatch?.[1] || '').trim();
      const rawDesc = unwrapCdata(contentMatch?.[1] || descMatch?.[1] || '');
      if (title && link) {
        items.push({ title, link, description: rawDesc, categories: cats.filter(Boolean) });
      }
    }
    return items;
  }

  /**
   * Free, zero-key regional African job feeds covering South Africa, Zimbabwe, Nigeria,
   * Zambia, Ghana, Uganda, and Kenya (works for ALL professions — trades, tech, healthcare, finance).
   */
  private async fetchAfricaJobFeeds(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    const ALL_AFRICA_FEEDS: Array<{ country: string; matchKey: RegExp; name: string; url: string }> = [
      { country: 'South Africa', matchKey: /south\s*africa|\bza\b|\bsa\b/i, name: 'MyJobMag SA', url: 'https://www.myjobmag.co.za/jobsxml.xml' },
      { country: 'Zimbabwe', matchKey: /zimbabwe|\bzim\b|\bzw\b/i, name: 'VacancyBox Zimbabwe', url: 'https://vacancybox.co.zw/feed/' },
      { country: 'Nigeria', matchKey: /nigeria|\bng\b/i, name: 'MyJobMag Nigeria', url: 'https://www.myjobmag.com/jobsxml.xml' },
      { country: 'Zambia', matchKey: /zambia|\bzm\b/i, name: 'JobWebZambia', url: 'https://jobwebzambia.com/feed/' },
      { country: 'Ghana', matchKey: /ghana|\bgh\b/i, name: 'JobHouse Ghana', url: 'https://jobhouse.com.gh/feed/' },
      { country: 'Uganda', matchKey: /uganda|\bug\b/i, name: 'JobWebUganda', url: 'https://jobwebuganda.com/feed/' },
      { country: 'Kenya', matchKey: /kenya|\bke\b/i, name: 'MyJobMag Kenya', url: 'https://www.myjobmag.co.ke/jobsxml.xml' },
    ];

    const c = (query.targetCountry || '').trim();
    const matchedFeeds =
      !c || /anywhere|worldwide|global|remote|africa/i.test(c)
        ? ALL_AFRICA_FEEDS
        : ALL_AFRICA_FEEDS.filter((f) => f.matchKey.test(c));

    if (matchedFeeds.length === 0) {
      return { source: 'africa_rss', items: [] };
    }

    const searchTokens = `${query.role} ${(query.searchTitles || []).join(' ')} ${(query.skills || []).slice(0, 6).join(' ')}`
      .toLowerCase()
      .split(/[^a-z0-9+#.]+/)
      .filter((t) => t.length >= 3 && !GENERIC_ROLE_WORDS.has(t));

    const results = await Promise.allSettled(
      matchedFeeds.map(async (feed) => {
        const res = await fetch(feed.url, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) return [];
        const xml = await res.text();
        const parsed = this.parseRssItems(xml);

        return parsed
          .filter((item) => {
            if (searchTokens.length === 0) return true;
            const hay = `${item.title} ${stripHtml(item.description).slice(0, 500)} ${item.categories.join(' ')}`.toLowerCase();
            return searchTokens.some((tok) => hay.includes(tok));
          })
          .slice(0, 10)
          .map((item, idx) => {
            const cleanDesc = stripHtml(item.description);
            const emailInFeed = extractEmailFromText(item.description) || extractEmailFromText(cleanDesc);
            // Parse "Role at Company" pattern common on MyJobMag / VacancyBox / JobWeb feeds
            const atMatch = item.title.match(/\s+at\s+(.+)$/i);
            const titleClean = atMatch ? item.title.replace(/\s+at\s+.+$/i, '').trim() : item.title;
            const companyClean = atMatch?.[1]?.trim() || feed.name;
            return {
              id: `africa-${feed.country.toLowerCase().replace(/\s+/g, '')}-${idx}-${Date.now()}`,
              source: 'africa_rss' as const,
              title: titleClean,
              company: companyClean.slice(0, 70),
              location: feed.country,
              url: item.link,
              applyUrl: item.link,
              description: cleanDesc.slice(0, 800),
              contactEmail: emailInFeed,
              tags: [feed.country, feed.name, ...item.categories.slice(0, 3)],
            };
          });
      }),
    );

    const items = results
      .filter((r): r is PromiseFulfilledResult<any[]> => r.status === 'fulfilled')
      .flatMap((r) => r.value)
      .slice(0, 30);

    return { source: 'africa_rss', items };
  }

  /**
   * Official RemoteOK Public JSON API (zero API key required, global remote roles open to Africa).
   */
  private async fetchRemoteOk(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const res = await fetch('https://remoteok.com/api', {
        headers: { 'User-Agent': 'NexoraAI/1.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return { source: 'remoteok', items: [] };
      const rows = (await res.json()) as Array<Record<string, any>>;
      if (!Array.isArray(rows)) return { source: 'remoteok', items: [] };
      const tokens = `${query.role} ${(query.skills || []).slice(0, 6).join(' ')}`
        .toLowerCase()
        .split(/[^a-z0-9+#.]+/)
        .filter((t) => t.length >= 3 && !GENERIC_ROLE_WORDS.has(t));

      const items = rows
        .slice(1)
        .filter((j) => {
          if (!j?.position) return false;
          const hay = `${j.position || ''} ${(j.tags || []).join(' ')}`.toLowerCase();
          return tokens.length === 0 || tokens.some((tok) => hay.includes(tok));
        })
        .slice(0, 12)
        .map((j, idx) => {
          const desc = stripHtml(j.description || '');
          const applyUrl = String(j.apply_url || j.url || 'https://remoteok.com');
          return {
            id: `remoteok-${j.id || idx}`,
            source: 'remoteok' as const,
            title: String(j.position || query.role),
            company: String(j.company || 'RemoteOK Employer'),
            location: String(j.location || 'Remote / Worldwide'),
            url: applyUrl,
            applyUrl,
            salary: j.salary_min && j.salary_max ? `$${j.salary_min}-$${j.salary_max}` : undefined,
            description: desc.slice(0, 700),
            contactEmail: extractEmailFromText(desc),
            tags: Array.isArray(j.tags) ? j.tags.slice(0, 6) : ['Remote'],
          };
        });
      return { source: 'remoteok', items };
    } catch {
      return { source: 'remoteok', items: [] };
    }
  }

  /**
   * Official WeWorkRemotely Public RSS Feed (zero API key required).
   */
  private async fetchWeWorkRemotely(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const res = await fetch('https://weworkremotely.com/remote-jobs.rss', {
        headers: { 'User-Agent': 'NexoraAI/1.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return { source: 'weworkremotely', items: [] };
      const xml = await res.text();
      const parsed = this.parseRssItems(xml);
      const tokens = `${query.role} ${(query.skills || []).slice(0, 6).join(' ')}`
        .toLowerCase()
        .split(/[^a-z0-9+#.]+/)
        .filter((t) => t.length >= 3 && !GENERIC_ROLE_WORDS.has(t));

      const items = parsed
        .filter((item) => {
          const hay = `${item.title} ${item.categories.join(' ')}`.toLowerCase();
          return tokens.length === 0 || tokens.some((tok) => hay.includes(tok));
        })
        .slice(0, 12)
        .map((item, idx) => {
          const parts = item.title.split(':');
          const company = parts.length > 1 ? parts[0]!.trim() : 'Remote Employer';
          const title = parts.length > 1 ? parts.slice(1).join(':').trim() : item.title;
          const cleanDesc = stripHtml(item.description);
          return {
            id: `wwr-${idx}-${Date.now()}`,
            source: 'weworkremotely' as const,
            title,
            company,
            location: 'Remote / Worldwide',
            url: item.link,
            applyUrl: item.link,
            description: cleanDesc.slice(0, 700),
            contactEmail: extractEmailFromText(item.description) || extractEmailFromText(cleanDesc),
            tags: ['Remote', ...item.categories.slice(0, 4)],
          };
        });
      return { source: 'weworkremotely', items };
    } catch {
      return { source: 'weworkremotely', items: [] };
    }
  }

  private async fetchJobicy(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const tag = (query.skills?.[0] || query.role.split(' ')[0] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!tag) return { source: 'jobicy', items: [] };
      const url = `https://jobicy.com/api/v2/remote-jobs?count=12&tag=${encodeURIComponent(tag)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return { source: 'jobicy', items: [] };
      const json = (await res.json()) as { jobs?: Array<Record<string, any>> };
      const items = (json.jobs || []).slice(0, 10).map((j, idx) => {
        const company = j.companyName || 'Global Remote Co';
        const applyUrl = j.url || 'https://jobicy.com';
        const desc = stripHtml(j.jobExcerpt || j.jobDescription || '');
        return {
          id: `jobicy-${j.id || idx}`,
          source: 'jobicy' as const,
          title: j.jobTitle || query.role,
          company,
          location: j.jobGeo || 'Remote',
          url: applyUrl,
          applyUrl,
          description: desc.slice(0, 500),
          contactEmail: extractEmailFromText(desc),
          tags: Array.isArray(j.jobIndustry) ? j.jobIndustry : [],
        };
      });
      return { source: 'jobicy', items };
    } catch {
      return { source: 'jobicy', items: [] };
    }
  }

  /**
   * Searches Bing/DuckDuckGo + the company's real website (/careers, /jobs, /contact, discovered links)
   * and returns ALL context-rich candidate emails for the AI Email Gatekeeper to evaluate.
   */
  private async findRealCompanyEmailViaWeb(
    companyName: string,
    targetCountry?: string,
    purpose: OutreachPurpose = 'JOB',
  ): Promise<{ email?: string; candidates: EmailCandidateContext[]; websiteUrl?: string; careersUrl?: string } | null> {
    try {
      const candidateSites: string[] = [];
      const gatheredLists: EmailCandidateContext[][] = [];
      let bestWebsiteUrl: string | undefined;
      let bestCareersUrl: string | undefined;

      // 0. If the company name itself is a domain (e.g. "Lemon.io", "Turing.com"), check it directly first!
      const cleanBrand = companyName.trim();
      if (/^[a-z0-9-]+\.[a-z]{2,10}$/i.test(cleanBrand)) {
        candidateSites.push(`https://${cleanBrand.toLowerCase()}`);
      }

      const countryHint =
        targetCountry && !/anywhere|worldwide|global|remote/i.test(targetCountry) ? targetCountry : '';
      const q = `"${cleanBrand}" ${countryHint} careers OR recruitment OR contact email`.trim();

      // 1. Try Bing HTML search first (much higher rate-limit tolerance than DuckDuckGo HTML)
      const bingUrl = `https://www.bing.com/search?q=${encodeURIComponent(q)}${getBingMarketParams(countryHint)}`;
      const bing = await fetchHtmlQuick(bingUrl, 3500);
      if (bing) {
        const bingSnippetCandidates = extractEmailCandidatesWithContext(bing.html, {
          sourceUrl: bingUrl,
          pageTitle: `Bing search for ${cleanBrand}`,
        }).filter((c) => domainMatchesCompany(c.email, cleanBrand));
        if (bingSnippetCandidates.length > 0) {
          gatheredLists.push(bingSnippetCandidates);
        }
        const bingLinks = [...bing.html.matchAll(/<h2[^>]*><a[^>]+href="(https?:\/\/[^"]+)"/gi)]
          .map((m) => decodeSearchResultUrl(m[1]))
          .filter((u) => u.startsWith('http') && !isAggregatorOrNoiseHost(u) && domainMatchesCompany(u, cleanBrand));
        if (bingLinks[0]) bestWebsiteUrl = bingLinks[0];
        candidateSites.push(...bingLinks.slice(0, 2));
      }

      // 2. Fallback to DuckDuckGo HTML if Bing returned no matching company links
      if (candidateSites.length === 0) {
        const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
        const ddg = await fetchHtmlQuick(ddgUrl, 3500);
        if (ddg) {
          const ddgSnippetCandidates = extractEmailCandidatesWithContext(ddg.html, {
            sourceUrl: ddgUrl,
            pageTitle: `Search for ${cleanBrand}`,
          }).filter((c) => domainMatchesCompany(c.email, cleanBrand));
          if (ddgSnippetCandidates.length > 0) {
            gatheredLists.push(ddgSnippetCandidates);
          }
          const ddgLinks = [...ddg.html.matchAll(/class="result__a"[^>]*href="([^"]+)"/gi)]
            .map((m) => unwrapDuckDuckGoUrl(m[1]))
            .filter((u) => u.startsWith('http') && !isAggregatorOrNoiseHost(u) && domainMatchesCompany(u, cleanBrand));
          if (ddgLinks[0] && !bestWebsiteUrl) bestWebsiteUrl = ddgLinks[0];
          candidateSites.push(...ddgLinks.slice(0, 2));
        }
      }

      // 3. Scrape top matching company site + /vacancies, /careers, /jobs, /contact + discovered subpages
      const uniqueSites = Array.from(new Set(candidateSites)).slice(0, 2);
      for (const siteUrl of uniqueSites) {
        const page = await fetchHtmlQuick(siteUrl, 3000);
        if (!page) continue;
        if (!bestWebsiteUrl) bestWebsiteUrl = page.finalUrl;
        const pageCandidates = extractEmailCandidatesWithContext(page.html, {
          sourceUrl: page.finalUrl,
        });
        if (pageCandidates.length > 0) gatheredLists.push(pageCandidates);

        const homeAts = detectAtsFromHtmlOrUrl(page.html, page.finalUrl);
        if (homeAts?.rawBoardUrl && !bestCareersUrl) {
          bestCareersUrl = homeAts.rawBoardUrl;
        } else if (/\/(?:careers?|vacancies|jobs|apply)\b/i.test(page.finalUrl) && !bestCareersUrl) {
          bestCareersUrl = page.finalUrl;
        }

        try {
          const origin = new URL(page.finalUrl).origin;
          const fixedSubs = [`${origin}/vacancies`, `${origin}/careers`, `${origin}/jobs`, `${origin}/contact`];
          const discovered = discoverRelevantSubpageUrls(
            page.html,
            page.finalUrl,
            purpose,
            [page.finalUrl, ...fixedSubs],
            2,
          );
          const subPages = await Promise.all(
            [...fixedSubs, ...discovered].map((u) => fetchHtmlQuick(u, 2500)),
          );
          for (const subPage of subPages) {
            if (!subPage) continue;
            if (!bestCareersUrl && /\/(?:vacancies|careers?|jobs)\b/i.test(subPage.finalUrl)) {
              bestCareersUrl = subPage.finalUrl;
            }
            const subAts = detectAtsFromHtmlOrUrl(subPage.html, subPage.finalUrl);
            if (subAts?.rawBoardUrl && !bestCareersUrl) {
              bestCareersUrl = subAts.rawBoardUrl;
            }
            const subCandidates = extractEmailCandidatesWithContext(subPage.html, {
              sourceUrl: subPage.finalUrl,
            });
            if (subCandidates.length > 0) gatheredLists.push(subCandidates);
          }
        } catch {
          // ignore
        }
        if (mergeEmailCandidates(...gatheredLists).length > 0) {
          break;
        }
      }

      const merged = mergeEmailCandidates(...gatheredLists);
      if (merged.length === 0 && !bestWebsiteUrl && !bestCareersUrl) return null;
      return {
        email: merged[0]?.email,
        candidates: merged,
        websiteUrl: bestWebsiteUrl,
        careersUrl: bestCareersUrl || bestWebsiteUrl,
      };
    } catch {
      return null;
    }
  }

  /**
   * Discovers real hiring companies in the user's industry & location directly via web search
   * and collects all context-rich candidate emails across their careers/contact pages for AI verification.
   */
  private async fetchDirectIndustryCompanies(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const purpose: OutreachPurpose = query.purpose ?? 'JOB';
      const country =
        query.targetCountry && !/anywhere|worldwide|global|remote/i.test(query.targetCountry)
          ? query.targetCountry
          : '';
      const pageNum = Math.max(1, query.page ?? 1);
      const firstOffset = (pageNum - 1) * 10 + 1;
      const roleLower = query.role.toLowerCase();
      let orgKeywords = 'company OR agency OR services';
      if (/\b(nurse|nursing|midwife|clinical|hospital|medical|doctor|pharmacist|physio|radiographer|paramedic)\b/.test(roleLower)) {
        orgKeywords = 'hospital OR healthcare OR nursing staffing agency OR clinic';
      } else if (/\b(caregiver|care\s*worker|carer|healthcare\s*assistant|hca|aged\s*care|home\s*care|support\s*worker|domiciliary)\b/.test(roleLower)) {
        orgKeywords = 'care home OR home care OR aged care OR care agency';
      } else if (/\b(teacher|teaching|educator|lecturer|tutor|school|early\s*childhood|sen\s*teacher|headteacher)\b/.test(roleLower)) {
        orgKeywords = 'school OR international school OR academy OR education recruitment';
      } else if (/\b(cleaner|janitor|housekeep|facilities|security|guard|general\s*worker|reception|admin|cashier|packer|retail|porter|messenger|steward)\b/.test(roleLower)) {
        orgKeywords = 'vacancies OR staffing OR facilities OR hospitality OR recruitment agency';
      } else if (/\b(electrician|plumber|mechanic|welder|carpenter|chef|cook|hospitality|hotel|driver|construction|warehouse)\b/.test(roleLower)) {
        orgKeywords = 'company OR contractor OR workshop OR hotel OR recruitment agency';
      }
      const visaHint = query.purpose === 'VISA' ? 'visa sponsorship' : '';
      const qPrimary = `${query.role} ${visaHint} ${country} ${orgKeywords} careers OR recruitment email`.replace(/\s+/g, ' ').trim();
      const saSiteHint = /\bsouth africa\b|\bza\b/i.test(country) ? 'site:co.za ' : '';
      const qVacancyPages = `${saSiteHint}"${query.role}" ${country} (vacancies OR careers) apply`.replace(/\s+/g, ' ').trim();
      const marketParams = getBingMarketParams(country);

      const [bingPrimary, bingVacancies] = await Promise.all([
        fetchHtmlQuick(`https://www.bing.com/search?q=${encodeURIComponent(qPrimary)}&first=${firstOffset}${marketParams}`, 5000),
        fetchHtmlQuick(`https://www.bing.com/search?q=${encodeURIComponent(qVacancyPages)}&first=${firstOffset}${marketParams}`, 5000),
      ]);
      if (!bingPrimary && !bingVacancies) return { source: 'company_direct', items: [] };

      const linkMatches = [
        ...(bingVacancies
          ? [...bingVacancies.html.matchAll(/<h2[^>]*><a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
          : []),
        ...(bingPrimary
          ? [...bingPrimary.html.matchAll(/<h2[^>]*><a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
          : []),
      ];

      const targets: Array<{ url: string; title: string }> = [];
      const seenHosts = new Set<string>();
      for (const m of linkMatches) {
        const url = decodeSearchResultUrl(m[1]);
        if (!url.startsWith('http') || isAggregatorOrNoiseHost(url)) continue;
        try {
          const host = new URL(url).hostname.replace(/^www\./, '');
          if (seenHosts.has(host)) continue;
          seenHosts.add(host);
          targets.push({ url, title: stripHtml(m[2]) });
          if (targets.length >= 12) break;
        } catch {
          // ignore
        }
      }

      const settled = await Promise.allSettled(
        targets.map(async (t, idx) => {
          const page = await fetchHtmlQuick(t.url, 3800);
          if (!page) return null;
          const cleanText = stripHtml(page.html);
          const candidateLists: EmailCandidateContext[][] = [
            extractEmailCandidatesWithContext(page.html, { sourceUrl: page.finalUrl }),
          ];
          try {
            const origin = new URL(page.finalUrl).origin;
            const fixedSubs = [
              `${origin}/vacancies`,
              `${origin}/careers`,
              `${origin}/jobs`,
              `${origin}/contact`,
              `${origin}/contact-us`,
            ];
            const discovered = discoverRelevantSubpageUrls(
              page.html,
              page.finalUrl,
              purpose,
              [page.finalUrl, ...fixedSubs],
              1,
            );
            const subPages = await Promise.all(
              [...fixedSubs, ...discovered].map((u) => fetchHtmlQuick(u, 2800)),
            );
            for (const subPage of subPages) {
              if (!subPage) continue;
              const extracted = extractEmailCandidatesWithContext(subPage.html, {
                sourceUrl: subPage.finalUrl,
              });
              if (extracted.length > 0) candidateLists.push(extracted);
            }
          } catch {
            // ignore
          }

          const mergedCandidates = mergeEmailCandidates(...candidateLists);
          if (mergedCandidates.length === 0) return null;

          const titleParts = t.title
            .split(/[|\-–—:]/)
            .map((s) => s.trim())
            .filter(Boolean);
          const companyName =
            (titleParts.length > 1 ? titleParts[titleParts.length - 1] : titleParts[0]) ||
            new URL(page.finalUrl).hostname.replace(/^www\./, '');
          const isVacancyPath = /\/(?:vacanc|career|job)/i.test(page.finalUrl);
          const resolvedTitle =
            isVacancyPath && titleParts[0] && titleParts[0].length >= 5
              ? titleParts[0].slice(0, 85)
              : `${query.role} — Direct Application`;

          return {
            id: `direct-p${pageNum}-${idx}-${Date.now()}`,
            source: 'company_direct' as const,
            title: resolvedTitle,
            company: companyName.slice(0, 70),
            location: query.targetCountry || 'Direct Employer',
            url: page.finalUrl,
            applyUrl: page.finalUrl,
            description: cleanText.slice(0, 500),
            contactEmail: mergedCandidates[0]?.email,
            emailCandidates: mergedCandidates,
            tags: [query.role],
          };
        }),
      );

      const items = settled
        .filter(
          (r): r is PromiseFulfilledResult<NonNullable<any>> =>
            r.status === 'fulfilled' && Boolean(r.value),
        )
        .map((r) => r.value);

      return { source: 'company_direct', items };
    } catch {
      return { source: 'company_direct', items: [] };
    }
  }

  private async fetchTheMuse(
    query: JobSearchQuery,
  ): Promise<{ source: string; items: Array<Omit<JobApiListing, 'matchScore'>> }> {
    try {
      const roleLower = (query.role || '').toLowerCase();
      let category = 'Software Engineering';
      if (/\b(nurse|nursing|midwife|caregiver|care\s*worker|carer|healthcare|medical|clinical|doctor|pharmacist|physio|support\s*worker)\b/.test(roleLower)) {
        category = 'Healthcare';
      } else if (/\b(teacher|teaching|educator|lecturer|tutor|school|education|early\s*childhood)\b/.test(roleLower)) {
        category = 'Education';
      } else if (/\b(accountant|finance|financial|auditor|bookkeeper|bank)\b/.test(roleLower)) {
        category = 'Accounting';
      } else if (/\b(hospitality|hotel|chef|customer|support|receptionist|admin)\b/.test(roleLower)) {
        category = 'Customer Service';
      } else if (query.isTechRole === false || NON_ENGINEERING_TITLE_REGEX.test(query.role)) {
        return { source: 'themuse', items: [] };
      }
      const url = `https://www.themuse.com/api/public/jobs?category=${encodeURIComponent(category)}&page=1`;
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return { source: 'themuse', items: [] };
      const json = (await res.json()) as { results?: Array<Record<string, any>> };
      const items = (json.results || []).slice(0, 8).map((j, idx) => {
        const company = j.company?.name || 'Tech Employer';
        const applyUrl = j.refs?.landing_page || 'https://www.themuse.com';
        const desc = stripHtml(j.contents || '');
        const locs = Array.isArray(j.locations)
          ? j.locations.map((l: any) => l?.name).filter(Boolean).join(', ')
          : '';
        return {
          id: `themuse-${j.id || idx}`,
          source: 'themuse' as const,
          title: j.name || query.role,
          company,
          location: locs || 'USA / Global',
          url: applyUrl,
          applyUrl,
          description: desc.slice(0, 500),
          contactEmail: extractEmailFromText(desc),
          tags: [],
        };
      });
      return { source: 'themuse', items };
    } catch {
      return { source: 'themuse', items: [] };
    }
  }
}

export const jobSearchApiService = new JobSearchApiService();
