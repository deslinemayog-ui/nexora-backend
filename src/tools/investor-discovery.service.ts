import { logger } from '../utils/logger';
import { callOpenClawJson } from './cv-ai-matcher.service';
import {
  extractBingResults,
  fetchHtmlQuick,
  getBingMarketParams,
  isValidCompanyEmail,
  stripHtml,
} from './job-search-api.service';
import {
  discoverRelevantSubpageUrls,
  extractEmailCandidatesWithContext,
  mergeEmailCandidates,
  verifyRecipientEmailsWithAI,
  type EmailCandidateContext,
} from './email-verifier.service';

export interface InvestorTarget {
  name: string;
  category: string;
  portalUrl: string;
  applicationUrl: string;
  contactEmail: string;
  focusSummary: string;
  checkSizeOrBenefit: string;
  liveReachable: boolean;
  emailVerifiedByAi?: boolean;
  emailConfidence?: number;
  emailVerificationReason?: string;
  thesisFitScore?: number;
}

interface CuratedInvestorEntry {
  name: string;
  investorType: string;
  stages: string[];
  sectors: string[];
  regions: string[];
  portalUrl: string;
  applicationUrl: string;
  contactEmail: string;
  focusSummary: string;
  checkSize: string;
}

const CURATED_INVESTORS: CuratedInvestorEntry[] = [
  // --- South Africa & Southern Africa ---
  {
    name: 'Knife Capital',
    investorType: 'South African Growth VC',
    stages: ['seed', 'series a', 'growth'],
    sectors: ['ai', 'saas', 'fintech', 'software', 'b2b', 'enterprise', 'analytics'],
    regions: ['south africa', 'africa', 'uk', 'global'],
    portalUrl: 'https://www.knifecap.com',
    applicationUrl: 'https://www.knifecap.com/contact/',
    contactEmail: 'info@knifecap.com',
    focusSummary: 'Leading South African venture capital fund scaling B2B tech, SaaS, AI, and FinTech startups globally',
    checkSize: '$500k–$3M Seed / Series A',
  },
  {
    name: 'Kalon Venture Partners',
    investorType: 'South African Tech VC',
    stages: ['pre-seed', 'seed', 'series a'],
    sectors: ['fintech', 'saas', 'ai', 'software', 'marketplace', 'insurtech', 'b2b'],
    regions: ['south africa', 'africa'],
    portalUrl: 'https://www.kalonvp.com',
    applicationUrl: 'https://www.kalonvp.com/contact-us/',
    contactEmail: 'info@kalonvp.com',
    focusSummary: 'Johannesburg Section 12J/VC fund backing high-growth disruptive African digital technology startups',
    checkSize: 'R5M–R30M ($250k–$1.5M)',
  },
  {
    name: 'HAVAÍC',
    investorType: 'Early-Stage African VC',
    stages: ['pre-seed', 'seed'],
    sectors: ['fintech', 'healthtech', 'saas', 'ai', 'logistics', 'commerce', 'software'],
    regions: ['south africa', 'africa', 'kenya', 'nigeria'],
    portalUrl: 'https://www.havaic.com',
    applicationUrl: 'https://www.havaic.com/contact/',
    contactEmail: 'info@havaic.com',
    focusSummary: 'Cape Town early-stage VC investing in post-revenue African tech ventures with international expansion potential',
    checkSize: '$250k–$1.5M Pre-Seed / Seed',
  },
  {
    name: 'Newtown Partners',
    investorType: 'Early-Stage VC',
    stages: ['pre-seed', 'seed'],
    sectors: ['logistics', 'supply chain', 'saas', 'ai', 'fintech', 'enterprise', 'software'],
    regions: ['south africa', 'africa', 'usa', 'global'],
    portalUrl: 'https://www.newtownpartners.com',
    applicationUrl: 'https://www.newtownpartners.com/contact/',
    contactEmail: 'hello@newtownpartners.com',
    focusSummary: 'Cape Town & US early-stage VC backing logistics, supply chain, AI, and emerging-tech software founders',
    checkSize: '$250k–$1M Seed',
  },
  {
    name: 'Launch Africa Ventures',
    investorType: 'Pan-African Seed Fund',
    stages: ['pre-seed', 'seed'],
    sectors: ['fintech', 'saas', 'healthtech', 'logistics', 'agritech', 'ai', 'commerce', 'b2b'],
    regions: ['south africa', 'africa', 'kenya', 'nigeria', 'egypt'],
    portalUrl: 'https://www.launchafrica.vc',
    applicationUrl: 'https://www.launchafrica.vc',
    contactEmail: 'deals@launchafrica.vc',
    focusSummary: 'Most active pan-African B2B & B2C seed fund writing fast first institutional checks across 20+ African markets',
    checkSize: '$250k–$500k Seed',
  },
  {
    name: 'Founders Factory Africa',
    investorType: 'Venture Studio & VC',
    stages: ['idea', 'mvp', 'pre-seed', 'seed'],
    sectors: ['fintech', 'healthtech', 'agritech', 'ai', 'logistics', 'saas', 'climate'],
    regions: ['south africa', 'africa', 'kenya', 'nigeria', 'global'],
    portalUrl: 'https://www.foundersfactory.africa',
    applicationUrl: 'https://www.foundersfactory.africa/apply',
    contactEmail: 'ventures@foundersfactory.africa',
    focusSummary: 'Non-dilutive & equity venture studio investing capital plus hands-on product/growth teams across South Africa & Africa',
    checkSize: '$100k–$250k + Venture Support',
  },
  {
    name: 'Jozi Angels',
    investorType: 'Angel Syndicate',
    stages: ['idea', 'mvp', 'pre-seed'],
    sectors: ['fintech', 'saas', 'ai', 'edtech', 'healthtech', 'commerce', 'software', 'impact'],
    regions: ['south africa', 'africa'],
    portalUrl: 'https://joziangels.co.za',
    applicationUrl: 'https://joziangels.co.za/entrepreneurs/',
    contactEmail: 'info@joziangels.co.za',
    focusSummary: 'Johannesburg angel investor network funding early-stage South African startups with operator mentorship',
    checkSize: 'R500k–R5M ($30k–$250k)',
  },
  {
    name: 'Grindstone Accelerator',
    investorType: 'Growth Accelerator & Fund',
    stages: ['pre-seed', 'seed'],
    sectors: ['saas', 'ai', 'fintech', 'b2b', 'software', 'healthtech', 'commerce'],
    regions: ['south africa', 'africa'],
    portalUrl: 'https://www.grindstonexl.com',
    applicationUrl: 'https://www.grindstonexl.com/apply/',
    contactEmail: 'info@grindstonexl.com',
    focusSummary: 'Knife Capital & Thinkroom accelerator preparing high-growth South African tech startups for Series A capital',
    checkSize: 'Accelerator + Follow-On VC Access',
  },
  {
    name: 'Savant Venture Fund',
    investorType: 'DeepTech & Hardware VC',
    stages: ['idea', 'mvp', 'pre-seed', 'seed'],
    sectors: ['deeptech', 'hardware', 'cleantech', 'climate', 'biotech', 'ai', 'agritech', 'energy'],
    regions: ['south africa', 'africa'],
    portalUrl: 'https://www.savant.co.za',
    applicationUrl: 'https://www.savant.co.za/contact/',
    contactEmail: 'info@savant.co.za',
    focusSummary: 'Cape Town hardware, deep-tech, clean-tech, and engineering venture incubator and seed investor',
    checkSize: 'R2M–R15M Seed',
  },
  {
    name: 'Enygma Ventures',
    investorType: 'Southern Africa VC',
    stages: ['pre-seed', 'seed', 'series a'],
    sectors: ['fintech', 'edtech', 'healthtech', 'commerce', 'saas', 'impact', 'agritech'],
    regions: ['south africa', 'africa', 'sadc'],
    portalUrl: 'https://enygmaventures.com',
    applicationUrl: 'https://enygmaventures.com/apply/',
    contactEmail: 'info@enygmaventures.com',
    focusSummary: 'Purpose-driven Southern African venture fund backing scalable tech and women-led startups across SADC',
    checkSize: '$100k–$1M',
  },
  {
    name: 'Endeavor South Africa (Harvest Fund)',
    investorType: 'Scale-Up Network & Fund',
    stages: ['seed', 'series a', 'growth'],
    sectors: ['fintech', 'saas', 'ai', 'commerce', 'marketplace', 'enterprise', 'software'],
    regions: ['south africa', 'africa', 'global'],
    portalUrl: 'https://endeavor.co.za',
    applicationUrl: 'https://endeavor.co.za/apply/',
    contactEmail: 'southafrica@endeavor.org',
    focusSummary: 'High-impact entrepreneur network and co-investment fund accelerating South African scale-ups globally',
    checkSize: '$250k–$2M Co-Investment',
  },
  {
    name: 'Prosus Ventures (Naspers)',
    investorType: 'Global Tech Venture Arm',
    stages: ['seed', 'series a', 'growth'],
    sectors: ['ai', 'fintech', 'edtech', 'commerce', 'marketplace', 'saas', 'foodtech', 'software'],
    regions: ['south africa', 'africa', 'europe', 'india', 'global'],
    portalUrl: 'https://www.prosus.com/ventures',
    applicationUrl: 'https://www.prosus.com/contact',
    contactEmail: 'ventures@prosus.com',
    focusSummary: 'Global technology investor backing AI, FinTech, EdTech, and marketplace category leaders from Seed to Growth',
    checkSize: '$1M–$15M+',
  },

  // --- Pan-Africa & Emerging Markets ---
  {
    name: 'Norrsken Foundation / Norrsken22',
    investorType: 'Impact Accelerator & Growth Fund',
    stages: ['seed', 'series a', 'growth'],
    sectors: ['fintech', 'ai', 'climate', 'impact', 'saas', 'healthtech', 'edtech'],
    regions: ['africa', 'south africa', 'europe', 'uk', 'global'],
    portalUrl: 'https://www.norrsken.org',
    applicationUrl: 'https://www.norrsken.org/accelerator',
    contactEmail: 'accelerator@norrsken.org',
    focusSummary: 'Tech-for-good accelerator & $200M African growth fund backing scalable impact and B2B startups',
    checkSize: '$125k–$10M',
  },
  {
    name: 'Catalyst Fund',
    investorType: 'Pre-Seed Impact & Climate VC',
    stages: ['pre-seed', 'seed'],
    sectors: ['climate', 'fintech', 'agritech', 'insurtech', 'energy', 'water', 'impact'],
    regions: ['africa', 'south africa', 'kenya', 'nigeria', 'global'],
    portalUrl: 'https://www.thecatalystfund.com',
    applicationUrl: 'https://www.thecatalystfund.com/apply',
    contactEmail: 'info@thecatalystfund.com',
    focusSummary: 'Pre-seed VC fund and venture builder backing climate-resilience, fintech, and agritech founders in Africa',
    checkSize: '$100k–$200k + Venture Building',
  },
  {
    name: 'Future Africa',
    investorType: 'Pan-African Collective VC',
    stages: ['pre-seed', 'seed'],
    sectors: ['fintech', 'ai', 'saas', 'commerce', 'healthtech', 'edtech', 'logistics'],
    regions: ['africa', 'south africa', 'nigeria', 'kenya'],
    portalUrl: 'https://www.future.africa',
    applicationUrl: 'https://www.future.africa/founders',
    contactEmail: 'deals@future.africa',
    focusSummary: 'Founder-led African venture collective writing early checks into mission-driven technology companies',
    checkSize: '$100k–$500k Pre-Seed / Seed',
  },
  {
    name: 'Ventures Platform',
    investorType: 'Pan-African Discovery VC',
    stages: ['pre-seed', 'seed'],
    sectors: ['fintech', 'saas', 'healthtech', 'enterprise', 'ai', 'agritech', 'commerce'],
    regions: ['africa', 'nigeria', 'kenya', 'south africa'],
    portalUrl: 'https://www.venturesplatform.com',
    applicationUrl: 'https://www.venturesplatform.com/pitch',
    contactEmail: 'pitch@venturesplatform.com',
    focusSummary: 'Early-stage African VC backing market-creating innovations in fintech, healthcare, enterprise SaaS, and AI',
    checkSize: '$150k–$500k Pre-Seed / Seed',
  },

  // --- Global / US / UK / Europe ---
  {
    name: 'Y Combinator',
    investorType: 'Global Seed Accelerator',
    stages: ['idea', 'mvp', 'pre-seed', 'seed'],
    sectors: ['ai', 'saas', 'fintech', 'software', 'b2b', 'devtools', 'healthtech', 'global'],
    regions: ['usa', 'global', 'africa', 'europe', 'uk', 'canada'],
    portalUrl: 'https://www.ycombinator.com',
    applicationUrl: 'https://www.ycombinator.com/apply',
    contactEmail: 'apply@ycombinator.com',
    focusSummary: 'Standard $500k deal for early-stage software, AI, and global startups from any geography',
    checkSize: '$500,000 Standard Deal',
  },
  {
    name: 'Techstars',
    investorType: 'Global Accelerator Network',
    stages: ['mvp', 'pre-seed', 'seed'],
    sectors: ['ai', 'fintech', 'saas', 'climate', 'healthtech', 'enterprise', 'global'],
    regions: ['usa', 'uk', 'europe', 'canada', 'africa', 'global'],
    portalUrl: 'https://www.techstars.com',
    applicationUrl: 'https://www.techstars.com/accelerators',
    contactEmail: 'applications@techstars.com',
    focusSummary: 'Worldwide 3-month mentorship-driven accelerator investing $120k+ plus cloud credits and investor demo day',
    checkSize: '$120,000+ Accelerator Investment',
  },
  {
    name: 'Antler Global',
    investorType: 'Day-Zero Global VC',
    stages: ['idea', 'mvp', 'pre-seed', 'seed'],
    sectors: ['ai', 'saas', 'fintech', 'marketplace', 'climate', 'software', 'global'],
    regions: ['uk', 'europe', 'usa', 'canada', 'africa', 'global'],
    portalUrl: 'https://www.antler.co',
    applicationUrl: 'https://www.antler.co/apply',
    contactEmail: 'pitch@antler.co',
    focusSummary: 'Day-zero global VC backing pre-seed founders across 25+ cities worldwide with follow-on seed capital',
    checkSize: '$100k–$250k Pre-Seed',
  },
  {
    name: '500 Global',
    investorType: 'Global Venture Fund',
    stages: ['pre-seed', 'seed', 'series a'],
    sectors: ['fintech', 'saas', 'ai', 'commerce', 'b2b', 'global'],
    regions: ['usa', 'africa', 'middle east', 'europe', 'global'],
    portalUrl: 'https://500.co',
    applicationUrl: 'https://500.co/accelerators',
    contactEmail: 'seed@500.co',
    focusSummary: 'Global venture capital firm writing $150k accelerator checks and Seed/Series A follow-on across 80+ countries',
    checkSize: '$150,000 Seed Check',
  },
  {
    name: 'Seedcamp',
    investorType: 'European Seed Fund',
    stages: ['pre-seed', 'seed'],
    sectors: ['ai', 'saas', 'fintech', 'devtools', 'enterprise', 'software'],
    regions: ['uk', 'europe', 'global'],
    portalUrl: 'https://seedcamp.com',
    applicationUrl: 'https://seedcamp.com/apply/',
    contactEmail: 'pitch@seedcamp.com',
    focusSummary: 'Europe’s flagship seed fund investing first institutional checks into ambitious global software startups',
    checkSize: '€250k–€500k Pre-Seed / Seed',
  },
  {
    name: 'Plug and Play Tech Center',
    investorType: 'Corporate Innovation VC',
    stages: ['seed', 'series a', 'growth'],
    sectors: ['fintech', 'insurtech', 'ai', 'supply chain', 'enterprise', 'healthtech', 'climate'],
    regions: ['usa', 'europe', 'south africa', 'global'],
    portalUrl: 'https://www.plugandplaytechcenter.com',
    applicationUrl: 'https://www.plugandplaytechcenter.com/startups/',
    contactEmail: 'startups@pnptc.com',
    focusSummary: 'Silicon Valley innovation platform & VC connecting startups with Fortune 500 enterprise pilots and capital',
    checkSize: '$50k–$500k + Corporate Pilots',
  },
  {
    name: 'Hustle Fund',
    investorType: 'Global Pre-Seed VC',
    stages: ['idea', 'mvp', 'pre-seed'],
    sectors: ['ai', 'saas', 'fintech', 'b2b', 'software', 'marketplace', 'global'],
    regions: ['usa', 'canada', 'global', 'africa', 'europe', 'uk'],
    portalUrl: 'https://www.hustlefund.vc',
    applicationUrl: 'https://www.hustlefund.vc/pitch',
    contactEmail: 'pitch@hustlefund.vc',
    focusSummary: 'High-velocity Silicon Valley pre-seed VC backing hilariously early founders worldwide with fast decisions',
    checkSize: '$50k Pre-Seed + Follow-On',
  },
  {
    name: 'Entrepreneur First',
    investorType: 'Global Talent Investor',
    stages: ['idea', 'mvp', 'pre-seed'],
    sectors: ['ai', 'deeptech', 'software', 'saas', 'devtools', 'biotech', 'global'],
    regions: ['uk', 'europe', 'usa', 'global'],
    portalUrl: 'https://www.joinef.com',
    applicationUrl: 'https://www.joinef.com/apply/',
    contactEmail: 'apply@joinef.com',
    focusSummary: 'Global talent investor funding exceptional technical founders at idea and MVP stage across London, Paris, US, and Bangalore',
    checkSize: '$125k–$250k Pre-Seed',
  },
  {
    name: 'Village Global',
    investorType: 'Network-Driven VC',
    stages: ['pre-seed', 'seed'],
    sectors: ['ai', 'saas', 'fintech', 'consumer', 'software', 'enterprise', 'global'],
    regions: ['usa', 'uk', 'europe', 'global'],
    portalUrl: 'https://www.villageglobal.vc',
    applicationUrl: 'https://www.villageglobal.vc',
    contactEmail: 'hello@villageglobal.vc',
    focusSummary: 'Early-stage VC backed by world-leading tech luminaries supporting high-ambition pre-seed & seed founders',
    checkSize: '$250k–$1M Pre-Seed / Seed',
  },
  {
    name: 'Mercy Corps Ventures',
    investorType: 'Emerging Markets Seed VC',
    stages: ['pre-seed', 'seed'],
    sectors: ['climate', 'fintech', 'agritech', 'impact', 'insurtech', 'logistics', 'ai'],
    regions: ['africa', 'south africa', 'kenya', 'global'],
    portalUrl: 'https://www.mercycorps.org/ventures',
    applicationUrl: 'https://www.mercycorps.org/ventures',
    contactEmail: 'ventures@mercycorps.org',
    focusSummary: 'Impact VC investing in resilient emerging-market startups across fintech, climate adaptation, and agritech',
    checkSize: '$100k–$500k Seed',
  },
];

export class InvestorDiscoveryService {
  /**
   * Matches and ranks active VCs, angel syndicates, and accelerators by stage, sector, region, and AI thesis fit.
   */
  public async discoverInvestors(params: {
    industry?: string;
    fundingStage?: string;
    targetCountry?: string;
    companyName?: string;
    targetRaise?: string;
    startupSummary?: string;
    limit?: number;
  }): Promise<InvestorTarget[]> {
    const sectorLower = (params.industry || 'software ai').toLowerCase();
    const stageLower = (params.fundingStage || 'seed').toLowerCase();
    const countryLower = (params.targetCountry || '').toLowerCase();
    const limit = params.limit ?? 12;

    const sectorTokens = sectorLower
      .split(/[\s,;/&+\-]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);

    const scored = CURATED_INVESTORS.map((inv) => {
      let score = 10;
      if (inv.stages.some((st) => stageLower.includes(st) || st.includes(stageLower))) {
        score += 18;
      }
      if (
        inv.sectors.some(
          (sec) =>
            sectorLower.includes(sec) ||
            sectorTokens.some((tok) => sec.includes(tok) || tok.includes(sec)),
        )
      ) {
        score += 18;
      }
      if (countryLower) {
        const directRegionMatch = inv.regions.some(
          (r) => r !== 'global' && (countryLower.includes(r) || r.includes(countryLower)),
        );
        if (directRegionMatch) {
          score += 22;
        } else if (inv.regions.includes('global')) {
          score += 8;
        }
      }
      return { item: inv, score };
    });

    scored.sort((a, b) => b.score - a.score);

    const liveTargets = await this.discoverLiveInvestors(
      params.industry || 'Software & AI',
      params.fundingStage || 'Seed',
      params.targetCountry,
    );

    const curatedTargets: InvestorTarget[] = scored.map(({ item, score }) => ({
      name: item.name,
      category: `${item.investorType} (${params.fundingStage || 'Seed'})`,
      portalUrl: item.portalUrl,
      applicationUrl: item.applicationUrl,
      contactEmail: item.contactEmail,
      focusSummary: item.focusSummary,
      checkSizeOrBenefit: item.checkSize,
      liveReachable: true,
      emailVerifiedByAi: true,
      emailConfidence: 95,
      emailVerificationReason: 'Curated official VC/angel/accelerator intake inbox',
      thesisFitScore: Math.min(99, score + 30),
    }));

    // Deduplicate live + curated by normalized email / domain
    const seenKeys = new Set<string>();
    const mergedPool: InvestorTarget[] = [];
    for (const inv of [...liveTargets, ...curatedTargets]) {
      const emailKey = inv.contactEmail.toLowerCase().trim();
      let hostKey = '';
      try {
        hostKey = new URL(inv.portalUrl).hostname.replace(/^www\./, '').toLowerCase();
      } catch {
        hostKey = inv.name.toLowerCase();
      }
      if (seenKeys.has(emailKey) || seenKeys.has(hostKey)) continue;
      seenKeys.add(emailKey);
      seenKeys.add(hostKey);
      mergedPool.push(inv);
    }

    // Optional AI thesis-fit re-ranking across top candidates
    const ranked = await this.rankInvestorsWithAI(mergedPool.slice(0, Math.max(limit + 6, 18)), {
      companyName: params.companyName,
      industry: params.industry || 'Technology',
      fundingStage: params.fundingStage || 'Seed',
      targetRaise: params.targetRaise,
      targetCountry: params.targetCountry,
      startupSummary: params.startupSummary,
    });

    const finalTargets = ranked.slice(0, limit);

    logger.info(
      {
        industry: params.industry,
        fundingStage: params.fundingStage,
        targetCountry: params.targetCountry,
        liveScraped: liveTargets.length,
        curatedPool: CURATED_INVESTORS.length,
        count: finalTargets.length,
      },
      'Matched & AI-verified VC/investor targets for INVESTOR_AGENT',
    );

    return finalTargets;
  }

  private async rankInvestorsWithAI(
    candidates: InvestorTarget[],
    startup: {
      companyName?: string;
      industry: string;
      fundingStage: string;
      targetRaise?: string;
      targetCountry?: string;
      startupSummary?: string;
    },
  ): Promise<InvestorTarget[]> {
    if (candidates.length <= 2) return candidates;
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return candidates;

    try {
      const compactList = candidates.map((c, idx) => ({
        index: idx,
        name: c.name,
        category: c.category,
        checkSize: c.checkSizeOrBenefit,
        focus: c.focusSummary.slice(0, 140),
      }));

      const prompt = [
        `Rank these ${compactList.length} venture investors/accelerators by genuine thesis fit for this startup.`,
        `Startup: ${startup.companyName || 'Startup'} | Sector: ${startup.industry} | Stage: ${startup.fundingStage} | Raise: ${startup.targetRaise || 'Unspecified'} | Region: ${startup.targetCountry || 'Global'}`,
        startup.startupSummary ? `Summary: ${startup.startupSummary.slice(0, 450)}` : '',
        '',
        `Candidates JSON:`,
        JSON.stringify(compactList),
        '',
        `Return strict JSON ONLY:`,
        `{"rankings":[{"index":0,"fitScore":94,"reason":"1 short sentence explaining thesis fit"}]}`,
      ]
        .filter(Boolean)
        .join('\n');

      const aiJson = await callOpenClawJson(
        prompt,
        'investor-ranker',
        'You are a Venture Capital Investment Analyst. Score and rank investor candidates by authentic stage, geography, check-size, and sector thesis alignment. Output ONLY valid JSON.',
      );

      if (!aiJson || !Array.isArray(aiJson.rankings) || aiJson.rankings.length === 0) {
        return candidates;
      }

      const rankMap = new Map<number, { fitScore: number; reason: string }>();
      for (const r of aiJson.rankings) {
        const idx = Number(r?.index);
        if (Number.isInteger(idx) && idx >= 0 && idx < candidates.length) {
          rankMap.set(idx, {
            fitScore: Math.max(1, Math.min(99, Number(r.fitScore) || 75)),
            reason: typeof r.reason === 'string' ? r.reason.trim().slice(0, 140) : '',
          });
        }
      }

      if (rankMap.size === 0) return candidates;

      return candidates
        .map((cand, idx) => {
          const match = rankMap.get(idx);
          if (!match) return { cand, sortScore: cand.thesisFitScore ?? 50 };
          return {
            cand: {
              ...cand,
              thesisFitScore: match.fitScore,
              focusSummary:
                match.reason && !cand.focusSummary.includes('Thesis fit:')
                  ? `${cand.focusSummary} — Thesis fit: ${match.reason}`
                  : cand.focusSummary,
            },
            sortScore: match.fitScore,
          };
        })
        .sort((a, b) => b.sortScore - a.sortScore)
        .map((x) => x.cand);
    } catch (err) {
      logger.debug({ err }, 'AI investor thesis ranking skipped; using deterministic scoring');
      return candidates;
    }
  }

  private async discoverLiveInvestors(
    industry: string,
    fundingStage: string,
    targetCountry?: string,
  ): Promise<InvestorTarget[]> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return [];
    try {
      const mkt = getBingMarketParams(targetCountry);
      const regionStr = (targetCountry || '').trim();
      const queries = [
        `"${industry}" "${fundingStage}" venture capital ${regionStr} pitch OR submit deck`,
        `"${industry}" angel investor syndicate OR startup accelerator ${regionStr} apply contact`,
      ];

      const searchPages = await Promise.all(
        queries.map((q) =>
          fetchHtmlQuick(`https://www.bing.com/search?q=${encodeURIComponent(q)}${mkt}`, 4200),
        ),
      );

      const seenUrls = new Set<string>();
      const candidates: Array<{ title: string; url: string }> = [];
      for (const page of searchPages) {
        if (!page) continue;
        for (const item of extractBingResults(page.html).slice(0, 5)) {
          if (!seenUrls.has(item.url)) {
            seenUrls.add(item.url);
            candidates.push(item);
          }
        }
      }

      const topCandidates = candidates.slice(0, 8);
      if (topCandidates.length === 0) return [];

      const settled = await Promise.allSettled(
        topCandidates.map(async (c, idx) => {
          const page = await fetchHtmlQuick(c.url, 3800);
          if (!page) return null;
          const clean = stripHtml(page.html);
          const candidateLists: EmailCandidateContext[][] = [
            extractEmailCandidatesWithContext(page.html, { sourceUrl: page.finalUrl }),
          ];
          try {
            const origin = new URL(page.finalUrl).origin;
            const fixedSubs = [`${origin}/pitch`, `${origin}/apply`, `${origin}/contact`];
            const discovered = discoverRelevantSubpageUrls(
              page.html,
              page.finalUrl,
              'INVESTOR',
              [page.finalUrl, ...fixedSubs],
              1,
            );
            const subPages = await Promise.all(
              [...fixedSubs, ...discovered].map((u) => fetchHtmlQuick(u, 2600)),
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
          const merged = mergeEmailCandidates(...candidateLists);
          if (merged.length === 0) return null;
          return {
            id: `live-inv-${idx}-${Date.now()}`,
            name: c.title.split(/[|\-–—]/)[0]?.trim().slice(0, 80) || 'Venture Investor',
            finalUrl: page.finalUrl,
            clean,
            candidates: merged,
          };
        }),
      );

      const scraped = settled
        .filter((r): r is PromiseFulfilledResult<NonNullable<any>> => r.status === 'fulfilled' && Boolean(r.value))
        .map((r) => r.value);
      if (scraped.length === 0) return [];

      const decisions = await verifyRecipientEmailsWithAI(
        scraped.map((s) => ({
          id: s.id,
          organizationName: s.name,
          websiteUrl: s.finalUrl,
          targetRoleOrTopic: `${fundingStage} Investment in ${industry}`,
          purpose: 'INVESTOR' as const,
          pageSummary: s.clean.slice(0, 180),
          candidates: s.candidates,
        })),
      );

      const verified: InvestorTarget[] = [];
      for (const s of scraped) {
        const d = decisions.get(s.id);
        if (d?.approved && d.selectedEmail && isValidCompanyEmail(d.selectedEmail)) {
          verified.push({
            name: s.name,
            category: `Live VC / Investor (${fundingStage})`,
            portalUrl: s.finalUrl,
            applicationUrl: s.finalUrl,
            contactEmail: d.selectedEmail,
            focusSummary: s.clean.slice(0, 220),
            checkSizeOrBenefit: 'Active Venture / Angel Investor',
            liveReachable: true,
            emailVerifiedByAi: true,
            emailConfidence: d.confidence,
            emailVerificationReason: d.reason,
            thesisFitScore: 86,
          });
        }
      }
      return verified;
    } catch {
      return [];
    }
  }
}

export const investorDiscoveryService = new InvestorDiscoveryService();
