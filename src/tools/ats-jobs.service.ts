import { logger } from '../utils/logger';

export type AtsProvider =
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'workable'
  | 'smartrecruiters'
  | 'recruitee'
  | 'breezy'
  | 'personio'
  | 'teamtailor'
  | 'workday';

export interface DetectedAtsBoard {
  provider: AtsProvider;
  slug: string;
  region?: 'us' | 'eu' | 'de' | 'com';
  workdayShard?: string;
  workdaySite?: string;
  rawBoardUrl?: string;
}

export interface AtsJobPosting {
  id: string;
  provider: AtsProvider;
  title: string;
  company: string;
  location: string;
  department?: string;
  salary?: string;
  postedDate?: string;
  url: string;
  applyUrl: string;
  description: string;
  tags: string[];
}

const IGNORED_SUBDOMAINS = new Set([
  'www',
  'app',
  'api',
  'cdn',
  'static',
  'assets',
  'docs',
  'help',
  'support',
  'blog',
  'status',
  'embed',
  'jobs',
  'careers',
  'boards',
  'apply',
]);

function stripAtsHtml(raw: string): string {
  return String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#039;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isUsableSlug(slug?: string): slug is string {
  if (!slug) return false;
  const clean = slug.trim().toLowerCase();
  if (clean.length < 2 || clean.length > 70) return false;
  if (IGNORED_SUBDOMAINS.has(clean)) return false;
  if (/\.(js|css|png|jpg|svg|ico|woff|json|xml)$/i.test(clean)) return false;
  return true;
}

/**
 * Inspects any company's careers/jobs HTML or URL and auto-detects which of the
 * 10 major public ATS platforms (Greenhouse, Lever, Ashby, Workable, SmartRecruiters,
 * Recruitee, Breezy HR, Personio, Teamtailor, Workday) powers its job board.
 */
export function detectAtsFromHtmlOrUrl(
  htmlOrUrl: string,
  pageUrl?: string,
): DetectedAtsBoard | null {
  const hay = `${pageUrl || ''}\n${htmlOrUrl || ''}`;
  if (!hay.trim()) return null;

  // 1. Greenhouse (boards.greenhouse.io/{slug}, job-boards.greenhouse.io/{slug}, embed?for={slug}, boards-api)
  const ghEmbed = hay.match(/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/embed\/job_board[^"'\s]*[?&]for=([a-zA-Z0-9_-]{2,60})/i);
  if (isUsableSlug(ghEmbed?.[1])) {
    return {
      provider: 'greenhouse',
      slug: ghEmbed[1]!,
      rawBoardUrl: `https://boards.greenhouse.io/${ghEmbed[1]}`,
    };
  }
  const ghApi = hay.match(/boards-api\.greenhouse\.io\/v1\/boards\/([a-zA-Z0-9_-]{2,60})/i);
  if (isUsableSlug(ghApi?.[1])) {
    return {
      provider: 'greenhouse',
      slug: ghApi[1]!,
      rawBoardUrl: `https://boards.greenhouse.io/${ghApi[1]}`,
    };
  }
  const ghBoard = hay.match(/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/([a-zA-Z0-9_-]{2,60})/i);
  if (isUsableSlug(ghBoard?.[1])) {
    return {
      provider: 'greenhouse',
      slug: ghBoard[1]!,
      rawBoardUrl: `https://boards.greenhouse.io/${ghBoard[1]}`,
    };
  }

  // 2. Lever (US & EU)
  const leverMatch =
    hay.match(/api\.(eu\.)?lever\.co\/v0\/postings\/([a-zA-Z0-9_-]{2,60})/i) ||
    hay.match(/jobs\.(eu\.)?lever\.co\/([a-zA-Z0-9_-]{2,60})/i);
  if (isUsableSlug(leverMatch?.[2])) {
    const region = leverMatch[1] ? 'eu' : 'us';
    return {
      provider: 'lever',
      slug: leverMatch[2]!,
      region,
      rawBoardUrl: `https://jobs.${region === 'eu' ? 'eu.' : ''}lever.co/${leverMatch[2]}`,
    };
  }

  // 3. Ashby
  const ashbyMatch =
    hay.match(/api\.ashbyhq\.com\/posting-api\/job-board\/([a-zA-Z0-9_.-]{2,60})/i) ||
    hay.match(/jobs\.ashbyhq\.com\/([a-zA-Z0-9_.-]{2,60})/i);
  if (isUsableSlug(ashbyMatch?.[1])) {
    return {
      provider: 'ashby',
      slug: ashbyMatch[1]!,
      rawBoardUrl: `https://jobs.ashbyhq.com/${ashbyMatch[1]}`,
    };
  }

  // 4. Workable
  const workableMatch =
    hay.match(/apply\.workable\.com\/api\/v[13]\/widget\/accounts\/([a-zA-Z0-9_-]{2,60})/i) ||
    hay.match(/apply\.workable\.com\/([a-zA-Z0-9_-]{2,60})(?:\/|["'\s?]|$)/i);
  if (isUsableSlug(workableMatch?.[1])) {
    return {
      provider: 'workable',
      slug: workableMatch[1]!,
      rawBoardUrl: `https://apply.workable.com/${workableMatch[1]}`,
    };
  }

  // 5. SmartRecruiters
  const srMatch =
    hay.match(/api\.smartrecruiters\.com\/v1\/companies\/([a-zA-Z0-9_-]{2,60})/i) ||
    hay.match(/(?:jobs|careers)\.smartrecruiters\.com\/([a-zA-Z0-9_-]{2,60})/i);
  if (isUsableSlug(srMatch?.[1])) {
    return {
      provider: 'smartrecruiters',
      slug: srMatch[1]!,
      rawBoardUrl: `https://jobs.smartrecruiters.com/${srMatch[1]}`,
    };
  }

  // 6. Recruitee
  const recruiteeMatch = hay.match(/https?:\/\/([a-zA-Z0-9-]{2,60})\.recruitee\.com/i);
  if (isUsableSlug(recruiteeMatch?.[1])) {
    return {
      provider: 'recruitee',
      slug: recruiteeMatch[1]!,
      rawBoardUrl: `https://${recruiteeMatch[1]}.recruitee.com`,
    };
  }

  // 7. Breezy HR
  const breezyMatch = hay.match(/https?:\/\/([a-zA-Z0-9-]{2,60})\.breezy\.hr/i);
  if (isUsableSlug(breezyMatch?.[1])) {
    return {
      provider: 'breezy',
      slug: breezyMatch[1]!,
      rawBoardUrl: `https://${breezyMatch[1]}.breezy.hr`,
    };
  }

  // 8. Personio (.de or .com)
  const personioMatch = hay.match(/https?:\/\/([a-zA-Z0-9-]{2,60})\.jobs\.personio\.(de|com)/i);
  if (isUsableSlug(personioMatch?.[1])) {
    const tld = (personioMatch[2] || 'de').toLowerCase() as 'de' | 'com';
    return {
      provider: 'personio',
      slug: personioMatch[1]!,
      region: tld,
      rawBoardUrl: `https://${personioMatch[1]}.jobs.personio.${tld}`,
    };
  }

  // 9. Teamtailor
  const ttMatch = hay.match(/https?:\/\/([a-zA-Z0-9-]{2,60})\.teamtailor\.com/i);
  if (isUsableSlug(ttMatch?.[1])) {
    return {
      provider: 'teamtailor',
      slug: ttMatch[1]!,
      rawBoardUrl: `https://${ttMatch[1]}.teamtailor.com`,
    };
  }

  // 10. Workday ({tenant}.wd{N}.myworkdayjobs.com/{optional-locale}/{site})
  const wdMatch = hay.match(
    /https?:\/\/([a-zA-Z0-9-]{2,60})\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([a-zA-Z0-9_-]{2,80})/i,
  );
  if (isUsableSlug(wdMatch?.[1]) && wdMatch[2] && wdMatch[3]) {
    const site = wdMatch[3].replace(/\/.*$/, '');
    if (!/^(?:job|jobs|wday|login)$/i.test(site)) {
      return {
        provider: 'workday',
        slug: wdMatch[1]!,
        workdayShard: wdMatch[2].toLowerCase(),
        workdaySite: site,
        rawBoardUrl: `https://${wdMatch[1]}.${wdMatch[2].toLowerCase()}.myworkdayjobs.com/${site}`,
      };
    }
  }

  return null;
}

/**
 * Fetches normalized live job postings from ANY of the 10 supported public ATS JSON/XML endpoints.
 */
export async function fetchJobsFromDetectedAts(
  board: DetectedAtsBoard,
  companyName: string,
  timeoutMs = 5500,
): Promise<AtsJobPosting[]> {
  try {
    const slug = encodeURIComponent(board.slug);
    const headers = {
      'User-Agent': 'NexoraAI/1.0 (+https://nexora.empirelabs.digital)',
      Accept: 'application/json, application/xml, text/xml, */*',
    };

    switch (board.provider) {
      case 'greenhouse': {
        const res = await fetch(
          `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`,
          { headers, signal: AbortSignal.timeout(timeoutMs) },
        );
        if (!res.ok) return [];
        const json = (await res.json()) as { jobs?: Array<Record<string, any>> };
        return (json.jobs || []).map((j) => ({
          id: `gh-${board.slug}-${j.id}`,
          provider: 'greenhouse' as const,
          title: String(j.title || '').trim(),
          company: companyName,
          location: String(j.location?.name || 'Remote / Hybrid'),
          department: Array.isArray(j.departments)
            ? j.departments.map((d: any) => d?.name).filter(Boolean).join(', ')
            : undefined,
          postedDate: typeof j.updated_at === 'string' ? j.updated_at.slice(0, 10) : undefined,
          url: String(j.absolute_url || `https://boards.greenhouse.io/${board.slug}`),
          applyUrl: String(j.absolute_url || `https://boards.greenhouse.io/${board.slug}`),
          description: stripAtsHtml(j.content || '').slice(0, 900),
          tags: [companyName, 'Greenhouse'],
        })).filter((j) => Boolean(j.title));
      }

      case 'lever': {
        const host = board.region === 'eu' ? 'api.eu.lever.co' : 'api.lever.co';
        const res = await fetch(`https://${host}/v0/postings/${slug}?mode=json`, {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return [];
        const rows = (await res.json()) as Array<Record<string, any>>;
        if (!Array.isArray(rows)) return [];
        return rows.map((j) => ({
          id: `lever-${board.slug}-${j.id}`,
          provider: 'lever' as const,
          title: String(j.text || '').trim(),
          company: companyName,
          location: String(j.categories?.location || 'Remote / Hybrid'),
          department: j.categories?.team || j.categories?.department,
          postedDate:
            typeof j.createdAt === 'number' ? new Date(j.createdAt).toISOString().slice(0, 10) : undefined,
          url: String(j.hostedUrl || `https://jobs.lever.co/${board.slug}`),
          applyUrl: String(j.applyUrl || j.hostedUrl || `https://jobs.lever.co/${board.slug}`),
          description: stripAtsHtml(j.descriptionPlain || j.description || '').slice(0, 900),
          tags: [companyName, 'Lever', ...(j.categories?.team ? [String(j.categories.team)] : [])],
        })).filter((j) => Boolean(j.title));
      }

      case 'ashby': {
        const res = await fetch(
          `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`,
          { headers, signal: AbortSignal.timeout(timeoutMs) },
        );
        if (!res.ok) return [];
        const json = (await res.json()) as { jobs?: Array<Record<string, any>> };
        return (json.jobs || []).map((j, idx) => ({
          id: `ashby-${board.slug}-${j.id || idx}`,
          provider: 'ashby' as const,
          title: String(j.title || '').trim(),
          company: companyName,
          location: String(j.location || (j.isRemote ? 'Remote' : 'Global')),
          department: typeof j.department === 'string' ? j.department : undefined,
          salary:
            typeof j.compensation?.compensationTierSummary === 'string'
              ? j.compensation.compensationTierSummary
              : undefined,
          postedDate: typeof j.publishedAt === 'string' ? j.publishedAt.slice(0, 10) : undefined,
          url: String(j.jobUrl || `https://jobs.ashbyhq.com/${board.slug}`),
          applyUrl: String(j.applyUrl || j.jobUrl || `https://jobs.ashbyhq.com/${board.slug}`),
          description: stripAtsHtml(j.descriptionPlain || j.descriptionHtml || '').slice(0, 900),
          tags: [companyName, 'Ashby', ...(j.department ? [String(j.department)] : [])],
        })).filter((j) => Boolean(j.title));
      }

      case 'workable': {
        const res = await fetch(
          `https://apply.workable.com/api/v1/widget/accounts/${slug}`,
          { headers, signal: AbortSignal.timeout(timeoutMs) },
        );
        if (!res.ok) return [];
        const json = (await res.json()) as { jobs?: Array<Record<string, any>> };
        return (json.jobs || []).map((j, idx) => {
          const loc = [j.city, j.state, j.country].filter(Boolean).join(', ') || (j.telecommuting ? 'Remote' : 'Global');
          const applyUrl = String(j.url || j.shortlink || `https://apply.workable.com/${board.slug}`);
          return {
            id: `workable-${board.slug}-${j.shortcode || idx}`,
            provider: 'workable' as const,
            title: String(j.title || '').trim(),
            company: companyName,
            location: loc,
            department: typeof j.department === 'string' ? j.department : undefined,
            postedDate: typeof j.published_on === 'string' ? j.published_on.slice(0, 10) : undefined,
            url: applyUrl,
            applyUrl,
            description: stripAtsHtml(`${j.title || ''} — ${j.department || ''} (${loc}) ${j.employment_type || ''}`),
            tags: [companyName, 'Workable', ...(j.department ? [String(j.department)] : [])],
          };
        }).filter((j) => Boolean(j.title));
      }

      case 'smartrecruiters': {
        const res = await fetch(
          `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=50`,
          { headers, signal: AbortSignal.timeout(timeoutMs) },
        );
        if (!res.ok) return [];
        const json = (await res.json()) as { content?: Array<Record<string, any>> };
        return (json.content || []).map((j, idx) => {
          const loc =
            [j.location?.city, j.location?.region, j.location?.country].filter(Boolean).join(', ') ||
            (j.location?.remote ? 'Remote' : 'Global');
          const postingUrl = j.id
            ? `https://jobs.smartrecruiters.com/${board.slug}/${j.id}`
            : `https://jobs.smartrecruiters.com/${board.slug}`;
          return {
            id: `sr-${board.slug}-${j.id || idx}`,
            provider: 'smartrecruiters' as const,
            title: String(j.name || '').trim(),
            company: companyName,
            location: loc,
            department: j.department?.label || j.function?.label,
            postedDate: typeof j.releasedDate === 'string' ? j.releasedDate.slice(0, 10) : undefined,
            url: postingUrl,
            applyUrl: postingUrl,
            description: stripAtsHtml(`${j.name || ''} at ${companyName} (${loc}) — ${j.department?.label || ''}`),
            tags: [companyName, 'SmartRecruiters', ...(j.department?.label ? [String(j.department.label)] : [])],
          };
        }).filter((j) => Boolean(j.title));
      }

      case 'recruitee': {
        const res = await fetch(`https://${board.slug}.recruitee.com/api/offers/`, {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return [];
        const json = (await res.json()) as { offers?: Array<Record<string, any>> };
        return (json.offers || []).map((j, idx) => {
          const loc = String(j.location || [j.city, j.country].filter(Boolean).join(', ') || (j.remote ? 'Remote' : 'Global'));
          const url = String(j.careers_url || `https://${board.slug}.recruitee.com`);
          const applyUrl = String(j.careers_apply_url || url);
          return {
            id: `recruitee-${board.slug}-${j.id || idx}`,
            provider: 'recruitee' as const,
            title: String(j.title || '').trim(),
            company: companyName,
            location: loc,
            department: typeof j.department === 'string' ? j.department : undefined,
            postedDate: typeof j.created_at === 'string' ? j.created_at.slice(0, 10) : undefined,
            url,
            applyUrl,
            description: stripAtsHtml(j.description || j.requirements || '').slice(0, 900),
            tags: [companyName, 'Recruitee', ...(j.department ? [String(j.department)] : [])],
          };
        }).filter((j) => Boolean(j.title));
      }

      case 'breezy': {
        const res = await fetch(`https://${board.slug}.breezy.hr/json`, {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return [];
        const rows = (await res.json()) as Array<Record<string, any>>;
        if (!Array.isArray(rows)) return [];
        return rows.map((j, idx) => {
          const loc = String(j.location?.name || (j.location?.is_remote ? 'Remote' : 'Global'));
          const url = String(j.url || `https://${board.slug}.breezy.hr`);
          return {
            id: `breezy-${board.slug}-${j.id || idx}`,
            provider: 'breezy' as const,
            title: String(j.name || '').trim(),
            company: companyName,
            location: loc,
            department: typeof j.department === 'string' ? j.department : undefined,
            salary: typeof j.salary === 'string' && j.salary.trim() ? j.salary.trim() : undefined,
            postedDate: typeof j.creation_date === 'string' ? j.creation_date.slice(0, 10) : undefined,
            url,
            applyUrl: url,
            description: stripAtsHtml(`${j.name || ''} at ${companyName} (${loc}) — ${j.department || ''}`),
            tags: [companyName, 'Breezy'],
          };
        }).filter((j) => Boolean(j.title));
      }

      case 'personio': {
        const tld = board.region === 'com' ? 'com' : 'de';
        const res = await fetch(`https://${board.slug}.jobs.personio.${tld}/xml`, {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return [];
        const xml = await res.text();
        const blocks = xml.match(/<position>[\s\S]*?<\/position>/gi) || [];
        return blocks.map((blk, idx) => {
          const id = blk.match(/<id>([\s\S]*?)<\/id>/i)?.[1]?.trim() || String(idx);
          const title = stripAtsHtml(blk.match(/<name>([\s\S]*?)<\/name>/i)?.[1] || '');
          const office = stripAtsHtml(blk.match(/<office>([\s\S]*?)<\/office>/i)?.[1] || '') || 'Europe / Remote';
          const dept = stripAtsHtml(blk.match(/<department>([\s\S]*?)<\/department>/i)?.[1] || '') || undefined;
          const desc = stripAtsHtml(blk.match(/<jobDescriptions>([\s\S]*?)<\/jobDescriptions>/i)?.[1] || '').slice(0, 900);
          const created = blk.match(/<createdAt>([\s\S]*?)<\/createdAt>/i)?.[1]?.trim()?.slice(0, 10);
          const url = `https://${board.slug}.jobs.personio.${tld}/job/${id}`;
          return {
            id: `personio-${board.slug}-${id}`,
            provider: 'personio' as const,
            title,
            company: companyName,
            location: office,
            department: dept,
            postedDate: created,
            url,
            applyUrl: url,
            description: desc || `${title} at ${companyName} (${office})`,
            tags: [companyName, 'Personio'],
          };
        }).filter((j) => Boolean(j.title));
      }

      case 'teamtailor': {
        const res = await fetch(`https://${board.slug}.teamtailor.com/jobs.rss`, {
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return [];
        const xml = await res.text();
        const blocks = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
        return blocks.map((blk, idx) => {
          const title = stripAtsHtml(blk.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '');
          const link = stripAtsHtml(blk.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '') || `https://${board.slug}.teamtailor.com`;
          const desc = stripAtsHtml(blk.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '').slice(0, 900);
          return {
            id: `tt-${board.slug}-${idx}`,
            provider: 'teamtailor' as const,
            title,
            company: companyName,
            location: 'Remote / Hybrid',
            url: link,
            applyUrl: link,
            description: desc || `${title} at ${companyName}`,
            tags: [companyName, 'Teamtailor'],
          };
        }).filter((j) => Boolean(j.title));
      }

      case 'workday': {
        if (!board.workdayShard || !board.workdaySite) return [];
        const endpoint = `https://${board.slug}.${board.workdayShard}.myworkdayjobs.com/wday/cxs/${board.slug}/${board.workdaySite}/jobs`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            ...headers,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: '' }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return [];
        const json = (await res.json()) as { jobPostings?: Array<Record<string, any>> };
        return (json.jobPostings || []).map((j, idx) => {
          const extPath = String(j.externalPath || '');
          const url = extPath
            ? `https://${board.slug}.${board.workdayShard}.myworkdayjobs.com/${board.workdaySite}${extPath}`
            : `https://${board.slug}.${board.workdayShard}.myworkdayjobs.com/${board.workdaySite}`;
          const loc = String(j.locationsText || 'Global');
          return {
            id: `wd-${board.slug}-${idx}`,
            provider: 'workday' as const,
            title: String(j.title || '').trim(),
            company: companyName,
            location: loc,
            postedDate: typeof j.postedOn === 'string' ? j.postedOn : undefined,
            url,
            applyUrl: url,
            description: `${j.title || ''} at ${companyName} (${loc}).`,
            tags: [companyName, 'Workday'],
          };
        }).filter((j) => Boolean(j.title));
      }

      default:
        return [];
    }
  } catch (err) {
    logger.debug({ err, provider: board.provider, slug: board.slug }, 'ATS public JSON fetch skipped');
    return [];
  }
}

const GENERIC_WORDS = new Set([
  'senior',
  'junior',
  'lead',
  'staff',
  'principal',
  'mid',
  'engineer',
  'developer',
  'software',
  'manager',
  'specialist',
  'consultant',
  'and',
  'the',
  'for',
]);

/**
 * Picks the single best matching real live vacancy from a company's ATS postings
 * for a given candidate's target role, matching titles, skills, and country.
 */
export function pickBestMatchingAtsJob(
  postings: AtsJobPosting[],
  params: {
    role: string;
    searchTitles?: string[];
    skills?: string[];
    targetCountry?: string;
  },
): AtsJobPosting | undefined {
  if (postings.length === 0) return undefined;

  const titleTerms = [params.role, ...(params.searchTitles || [])]
    .join(' ')
    .toLowerCase()
    .split(/[^a-z0-9+#.-]+/)
    .filter((t) => t.length >= 3);
  const specificTerms = titleTerms.filter((t) => !GENERIC_WORDS.has(t));
  const skillTerms = (params.skills || [])
    .slice(0, 10)
    .map((s) => s.toLowerCase().trim())
    .filter((s) => s.length >= 2);
  const countryLower = (params.targetCountry || '').toLowerCase();
  const isSpecificCountry =
    Boolean(countryLower) && !/anywhere|worldwide|global|remote|international/.test(countryLower);

  let best: { job: AtsJobPosting; score: number } | undefined;
  for (const job of postings) {
    const titleLower = job.title.toLowerCase();
    const hay = `${job.title} ${job.department || ''} ${job.description}`.toLowerCase();
    const locLower = job.location.toLowerCase();

    let score = 0;
    let specificHits = 0;
    for (const term of titleTerms) {
      const isGen = GENERIC_WORDS.has(term);
      if (titleLower.includes(term)) {
        score += isGen ? 5 : 18;
        if (!isGen) specificHits += 1;
      } else if (hay.includes(term)) {
        score += isGen ? 2 : 7;
        if (!isGen) specificHits += 1;
      }
    }
    for (const skill of skillTerms) {
      if (titleLower.includes(skill)) {
        score += 14;
        specificHits += 1;
      } else if (hay.includes(skill)) {
        score += 6;
        specificHits += 1;
      }
    }

    if (specificTerms.length > 0 && specificHits === 0) continue;
    if (score < 12) continue;

    if (isSpecificCountry) {
      if (locLower.includes(countryLower) || locLower.includes('remote') || locLower.includes('anywhere')) {
        score += 12;
      }
    }

    if (!best || score > best.score) {
      best = { job, score };
    }
  }

  return best?.job;
}

/**
 * Curated high-hiring global & African/SA public ATS boards across Ashby, Workable,
 * SmartRecruiters, and Recruitee (zero API key, clean JSON feeds).
 */
export const CURATED_MULTI_ATS_BOARDS: Array<{
  company: string;
  board: DetectedAtsBoard;
  regions: string[];
}> = [
  // Ashby (fast-growing global remote & US/EU tech — includes salary bands!)
  { company: 'Linear', board: { provider: 'ashby', slug: 'linear' }, regions: ['global', 'europe', 'usa'] },
  { company: 'Ramp', board: { provider: 'ashby', slug: 'ramp' }, regions: ['global', 'usa'] },
  { company: 'Deel', board: { provider: 'ashby', slug: 'deel' }, regions: ['global', 'south africa', 'uk', 'europe', 'canada', 'usa'] },
  { company: 'Supabase', board: { provider: 'ashby', slug: 'supabase' }, regions: ['global', 'south africa', 'uk', 'europe', 'usa'] },
  { company: 'PostHog', board: { provider: 'ashby', slug: 'posthog' }, regions: ['global', 'uk', 'europe', 'usa'] },
  { company: 'ElevenLabs', board: { provider: 'ashby', slug: 'elevenlabs' }, regions: ['global', 'uk', 'europe', 'usa'] },
  { company: 'Notion', board: { provider: 'ashby', slug: 'notion' }, regions: ['global', 'usa', 'uk', 'europe'] },
  // Workable (includes South Africa / Africa & Global AI/fintech)
  { company: 'Hugging Face', board: { provider: 'workable', slug: 'huggingface' }, regions: ['global', 'europe', 'usa'] },
  { company: 'Yoco', board: { provider: 'workable', slug: 'yoco' }, regions: ['south africa', 'africa', 'global'] },
  { company: 'Stitch', board: { provider: 'workable', slug: 'stitch' }, regions: ['south africa', 'africa', 'global'] },
  { company: 'Luno', board: { provider: 'workable', slug: 'luno' }, regions: ['south africa', 'uk', 'global'] },
  // SmartRecruiters (global fintech/enterprise)
  { company: 'Wise', board: { provider: 'smartrecruiters', slug: 'Wise' }, regions: ['uk', 'europe', 'global', 'usa'] },
  { company: 'Bosch', board: { provider: 'smartrecruiters', slug: 'BoschGroup' }, regions: ['germany', 'europe', 'south africa', 'global'] },
  // Recruitee (EU / Remote tech)
  { company: 'Hotjar', board: { provider: 'recruitee', slug: 'hotjar' }, regions: ['global', 'europe', 'uk'] },
  { company: 'Mollie', board: { provider: 'recruitee', slug: 'mollie' }, regions: ['europe', 'netherlands', 'germany', 'uk', 'global'] },
];

/**
 * Queries relevant curated multi-ATS boards (Ashby, Workable, SmartRecruiters, Recruitee)
 * in parallel and filters postings matching the candidate's role, skills, and country.
 */
export async function fetchCuratedMultiAtsJobs(params: {
  role: string;
  searchTitles?: string[];
  skills?: string[];
  targetCountry?: string;
  maxResults?: number;
}): Promise<AtsJobPosting[]> {
  const countryLower = (params.targetCountry || '').toLowerCase();
  const isGlobal = !countryLower || /anywhere|worldwide|global|remote|international/.test(countryLower);

  const selectedBoards = CURATED_MULTI_ATS_BOARDS.filter((entry) => {
    if (isGlobal) return true;
    return entry.regions.some((r) => countryLower.includes(r) || r === 'global');
  }).slice(0, 12);

  const tokens = `${params.role} ${(params.searchTitles || []).join(' ')} ${(params.skills || []).slice(0, 6).join(' ')}`
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((t) => t.length >= 3 && !GENERIC_WORDS.has(t));

  const settled = await Promise.allSettled(
    selectedBoards.map(async (entry) => {
      const allPostings = await fetchJobsFromDetectedAts(entry.board, entry.company, 5000);
      return allPostings
        .filter((p) => {
          const hay = `${p.title} ${p.department || ''} ${p.location}`.toLowerCase();
          return tokens.length === 0 || tokens.some((tok) => hay.includes(tok));
        })
        .slice(0, 3);
    }),
  );

  const out: AtsJobPosting[] = [];
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value.length > 0) {
      out.push(...r.value);
    }
  }
  return out.slice(0, params.maxResults ?? 20);
}
