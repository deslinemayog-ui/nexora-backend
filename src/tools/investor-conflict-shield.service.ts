import { callOpenClawJson } from './cv-ai-matcher.service';
import { fetchHtmlQuick, stripHtml } from './job-search-api.service';
import { logger } from '../utils/logger';

export interface ConflictShieldTargetInput {
  name: string;
  category?: string;
  portalUrl?: string;
  contactEmail?: string;
  focusSummary?: string;
  checkSizeOrBenefit?: string;
}

export interface PolymorphicThesisSlide {
  kicker: string;
  title: string;
  subtitle: string;
  bullets: string[];
  synergyNote: string;
}

export interface InvestorConflictAndPolymorphResult {
  vcName: string;
  conflictStatus: 'CLEAR' | 'MEDIUM' | 'HIGH';
  conflictReason: string;
  conflictingPortfolioCompany?: string;
  thesisAlignmentScore: number;
  customThesisSlide: PolymorphicThesisSlide;
}

/**
 * Known notable portfolio signals for top African & Global funds so Conflict Shield works
 * instantly even without live scraping, augmented by live /portfolio page inspection & AI reasoning.
 */
const KNOWN_PORTFOLIO_HINTS: Array<{
  vcPattern: RegExp;
  portfolioCompanies: Array<{ name: string; vertical: string; keywords: string[] }>;
  thesisAngle: string;
}> = [
  {
    vcPattern: /knife\s+capital/i,
    portfolioCompanies: [
      { name: 'DataProphet', vertical: 'Industrial AI', keywords: ['manufacturing', 'industrial ai', 'factory'] },
      { name: 'Quicket', vertical: 'Event Ticketing', keywords: ['ticketing', 'events'] },
      { name: 'Kuda / FinTech B2B', vertical: 'B2B SaaS & Scale', keywords: ['b2b saas'] },
    ],
    thesisAngle: 'B2B SaaS expansion from South Africa into global markets with repeatable unit economics & ARR growth.',
  },
  {
    vcPattern: /kalon\s+venture/i,
    portfolioCompanies: [
      { name: 'Sendmarc', vertical: 'Email Security', keywords: ['dmarc', 'cybersecurity', 'email security'] },
      { name: 'Mobiz', vertical: 'SMS Marketing', keywords: ['sms marketing', 'adtech'] },
      { name: 'Carscan', vertical: 'InsurTech AI', keywords: ['car inspection', 'insurtech', 'automotive'] },
    ],
    thesisAngle: 'Disruptive South African digital technology with high-margin software economics and Section 12J/VC discipline.',
  },
  {
    vcPattern: /launchpad|launch\s+africa/i,
    portfolioCompanies: [
      { name: 'OmniRetail', vertical: 'B2B Commerce', keywords: ['b2b commerce', 'fmcg'] },
      { name: 'Koko Networks', vertical: 'Clean Energy', keywords: ['clean energy', 'cooking fuel'] },
    ],
    thesisAngle: 'Pan-African B2B & B2B2C seed startups solving massive operational fragmentation across Africa.',
  },
  {
    vcPattern: /founders\s+factory\s+africa/i,
    portfolioCompanies: [
      { name: 'Envisionit Deep AI', vertical: 'Medical Imaging AI', keywords: ['radiology', 'medical imaging'] },
      { name: 'Lipaworld', vertical: 'Cross-Border Remittance', keywords: ['remittance', 'crypto wallet'] },
    ],
    thesisAngle: 'Venture-scale African technology startups pairing proprietary execution with continental distribution.',
  },
  {
    vcPattern: /4di\s+capital/i,
    portfolioCompanies: [
      { name: 'Aerobotics', vertical: 'AgriTech Drone AI', keywords: ['agriculture', 'drones', 'farming'] },
      { name: 'LifeCheq', vertical: 'WealthTech', keywords: ['personal finance', 'wealth advisory'] },
    ],
    thesisAngle: 'Early-stage high-growth mobile, enterprise software, and AI platforms with global scalability.',
  },
  {
    vcPattern: /havaic/i,
    portfolioCompanies: [
      { name: 'HearX', vertical: 'Hearing HealthTech', keywords: ['audiology', 'hearing aids'] },
      { name: 'Tanda', vertical: 'Retail FinTech', keywords: ['retail pos', 'merchant payments'] },
    ],
    thesisAngle: 'Post-revenue African startups with proven commercial demand ready to scale internationally.',
  },
  {
    vcPattern: /y\s+combinator|techstars|antler/i,
    portfolioCompanies: [],
    thesisAngle: 'High-velocity technical founders demonstrating rapid weekly iteration, real revenue, and massive global TAM.',
  },
  {
    vcPattern: /idc|industrial\s+development|naspers\s+foundry|savant/i,
    portfolioCompanies: [],
    thesisAngle: 'Transformative job creation, skills mobility, SME enablement, and scalable regional economic impact.',
  },
];

function buildDeterministicPolymorph(
  startup: {
    companyName: string;
    industry: string;
    fundingStage: string;
    targetRaise: string;
    traction?: string;
    summary?: string;
  },
  target: ConflictShieldTargetInput,
): InvestorConflictAndPolymorphResult {
  const hint = KNOWN_PORTFOLIO_HINTS.find((h) => h.vcPattern.test(target.name));
  const startupHay = `${startup.companyName} ${startup.industry} ${startup.summary || ''}`.toLowerCase();

  let conflictStatus: 'CLEAR' | 'MEDIUM' | 'HIGH' = 'CLEAR';
  let conflictReason = `No direct competing portfolio company detected at ${target.name}. Safe to pitch with teaser deck & watermarked Pitch Room.`;
  let conflictingPortfolioCompany: string | undefined;

  if (hint) {
    for (const pc of hint.portfolioCompanies) {
      const matchedKws = pc.keywords.filter((kw) => startupHay.includes(kw));
      if (matchedKws.length >= 2) {
        conflictStatus = 'HIGH';
        conflictingPortfolioCompany = pc.name;
        conflictReason = `Potential direct overlap with portfolio company ${pc.name} (${pc.vertical}) — matched on: ${matchedKws.join(', ')}. Shielded to protect IP.`;
        break;
      }
      if (matchedKws.length === 1) {
        conflictStatus = 'MEDIUM';
        conflictingPortfolioCompany = pc.name;
        conflictReason = `Adjacent vertical overlap with ${pc.name} (${pc.vertical}). Recommend IP-safe Teaser Deck + NDA-gated Pitch Room only.`;
      }
    }
  }

  const thesisAngle =
    hint?.thesisAngle ||
    target.focusSummary ||
    `High-conviction ${startup.fundingStage} execution in ${startup.industry} targeting scalable global distribution.`;

  const isImpactOrDfi = /idc|impact|foundation|dfi|development|grant/i.test(
    `${target.name} ${target.category || ''} ${target.focusSummary || ''}`,
  );
  const isAccelerator = /accelerator|combinator|techstars|antler|grindstone|500\s+global/i.test(
    `${target.name} ${target.category || ''}`,
  );

  const kpiBullets = isImpactOrDfi
    ? [
        `Direct socio-economic multiplier: unlocks measurable employment, cross-border mobility, and SME growth across ${startup.industry}.`,
        `Capital-efficient ${startup.targetRaise} ${startup.fundingStage} round aligned with regional capacity building.`,
        startup.traction
          ? `Validated real-world demand: ${startup.traction}.`
          : `Built for scalable local + international adoption with transparent auditability.`,
      ]
    : isAccelerator
      ? [
          `High-velocity founder execution: live production product in ${startup.industry} ready for rapid cohort acceleration.`,
          `Clear path from ${startup.fundingStage} (${startup.targetRaise}) to repeatable global revenue flywheel.`,
          startup.traction
            ? `Proven early momentum: ${startup.traction}.`
            : `Strong organic customer pull with low-CAC product-led distribution.`,
        ]
      : [
          `Direct thesis alignment with ${target.name}: ${thesisAngle.slice(0, 130)}`,
          `High-margin software & recurring unit economics structured for ${startup.fundingStage} (${startup.targetRaise}) scale.`,
          startup.traction
            ? `Verified commercial proof points: ${startup.traction}.`
            : `Defensible workflow moat combining proprietary data and autonomous execution.`,
        ];

  return {
    vcName: target.name,
    conflictStatus,
    conflictReason,
    conflictingPortfolioCompany,
    thesisAlignmentScore: conflictStatus === 'HIGH' ? 35 : conflictStatus === 'MEDIUM' ? 76 : 91,
    customThesisSlide: {
      kicker: `TAILORED FOR ${target.name.toUpperCase().slice(0, 36)}`,
      title: `Why ${startup.companyName} × ${target.name.split('—')[0]?.trim() || target.name}`,
      subtitle: `Polymorphic thesis-fit briefing prepared exclusively for ${target.name}`,
      bullets: kpiBullets,
      synergyNote: `IP-Safe Protocol: Watermarked preview tailored to ${target.name}’s investment mandate (${target.checkSizeOrBenefit || startup.fundingStage}). Full Business Plan & live financial sandbox unlock on 1-click Mutual NDA.`,
    },
  };
}

/**
 * Competitor Conflict Shield + Per-VC Polymorphic Deck Engine:
 * 1) Scans each VC's known portfolio & optional live /portfolio snippet for direct competitor overlap
 *    so founders NEVER accidentally leak strategy to a rival's investor.
 * 2) Generates a bespoke Per-VC Thesis Fit Slide tailored to each investor's exact fund mandate.
 */
export async function evaluateInvestorConflictsAndPolymorph(params: {
  startup: {
    companyName: string;
    industry: string;
    fundingStage: string;
    targetRaise: string;
    traction?: string;
    summary?: string;
  };
  targets: ConflictShieldTargetInput[];
  customerId?: string;
  enableLiveScrape?: boolean;
}): Promise<Map<string, InvestorConflictAndPolymorphResult>> {
  const results = new Map<string, InvestorConflictAndPolymorphResult>();
  if (params.targets.length === 0) return results;

  // Initialize fast deterministic baseline for every target
  for (const t of params.targets) {
    results.set(t.name, buildDeterministicPolymorph(params.startup, t));
  }

  if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
    return results;
  }

  // Optional fast live /portfolio snippet check (time-boxed 2.5s per VC, max 6 VCs in parallel)
  const portfolioSnippets = new Map<string, string>();
  if (params.enableLiveScrape !== false) {
    await Promise.allSettled(
      params.targets.slice(0, 6).map(async (t) => {
        if (!t.portalUrl || !/^https?:\/\//i.test(t.portalUrl)) return;
        try {
          const origin = new URL(t.portalUrl).origin;
          const page =
            (await fetchHtmlQuick(`${origin}/portfolio`, 2500)) ||
            (await fetchHtmlQuick(`${origin}/companies`, 2200)) ||
            (await fetchHtmlQuick(t.portalUrl, 2200));
          if (page?.html) {
            portfolioSnippets.set(t.name, stripHtml(page.html).slice(0, 600));
          }
        } catch {
          // non-fatal
        }
      }),
    );
  }

  // Single fast batched AI call for Competitor Conflict Shield + Per-VC Polymorphic Thesis Slides
  try {
    const prompt = `You are Nexora's Competitor Conflict Shield & Per-VC Polymorphic Pitch Deck Engine.

STARTUP BEING PITCHED:
- Company: ${params.startup.companyName}
- Industry: ${params.startup.industry}
- Stage & Raise: ${params.startup.fundingStage} | ${params.startup.targetRaise}
- Traction: ${params.startup.traction || 'Active commercial launch'}
- Summary: ${(params.startup.summary || '').slice(0, 700)}

TARGET INVESTORS (${params.targets.length}):
${JSON.stringify(
  params.targets.slice(0, 12).map((t, idx) => ({
    index: idx,
    name: t.name,
    category: t.category || 'VC / Investor',
    focus: (t.focusSummary || '').slice(0, 220),
    checkSize: t.checkSizeOrBenefit || '',
    livePortfolioSnippet: (portfolioSnippets.get(t.name) || '').slice(0, 320),
  })),
)}

For EACH investor:
1) Check if they are known to back a DIRECT competitor to ${params.startup.companyName} ("HIGH" conflict = direct rival in same exact category, "MEDIUM" = adjacent overlap, "CLEAR" = safe to pitch). Do NOT invent fake conflicts — mark "CLEAR" unless there is a genuine overlap!
2) Compute a realistic "thesisAlignmentScore" (50–98).
3) Create a sharp, bespoke "customThesisSlide" tailored specifically to why ${params.startup.companyName} fits THAT exact VC's mandate (3 punchy bullets + 1 synergyNote).

Return STRICT JSON ONLY:
{
  "evaluations": [
    {
      "index": 0,
      "conflictStatus": "CLEAR",
      "conflictReason": "1 crisp sentence explaining portfolio conflict check result",
      "conflictingPortfolioCompany": "",
      "thesisAlignmentScore": 92,
      "customThesisSlide": {
        "title": "Why ${params.startup.companyName} × [VC Short Name]",
        "subtitle": "1 concise subtitle linking startup to VC thesis",
        "bullets": ["Bullet 1", "Bullet 2", "Bullet 3"],
        "synergyNote": "1 concise note on portfolio fit & NDA-gated data room"
      }
    }
  ]
}`;

    const ai = await callOpenClawJson(
      prompt,
      params.customerId || 'conflict-shield',
      'You are an institutional VC Conflict-of-Interest Analyst & Pitch Strategist. Output ONLY valid JSON. Never fabricate portfolio conflicts.',
    );

    if (ai && Array.isArray(ai.evaluations)) {
      for (const item of ai.evaluations) {
        const idx = Number(item?.index);
        const target = params.targets[idx];
        if (!target) continue;
        const base = results.get(target.name)!;
        const status =
          item.conflictStatus === 'HIGH' || item.conflictStatus === 'MEDIUM' || item.conflictStatus === 'CLEAR'
            ? item.conflictStatus
            : base.conflictStatus;
        const score =
          typeof item.thesisAlignmentScore === 'number' &&
          item.thesisAlignmentScore >= 10 &&
          item.thesisAlignmentScore <= 100
            ? Math.round(item.thesisAlignmentScore)
            : base.thesisAlignmentScore;

        results.set(target.name, {
          vcName: target.name,
          conflictStatus: status,
          conflictReason:
            typeof item.conflictReason === 'string' && item.conflictReason.trim()
              ? item.conflictReason.trim()
              : base.conflictReason,
          conflictingPortfolioCompany:
            typeof item.conflictingPortfolioCompany === 'string' && item.conflictingPortfolioCompany.trim()
              ? item.conflictingPortfolioCompany.trim()
              : base.conflictingPortfolioCompany,
          thesisAlignmentScore: score,
          customThesisSlide:
            item.customThesisSlide && Array.isArray(item.customThesisSlide.bullets)
              ? {
                  kicker: `TAILORED FOR ${target.name.toUpperCase().slice(0, 36)}`,
                  title: String(item.customThesisSlide.title || base.customThesisSlide.title),
                  subtitle: String(item.customThesisSlide.subtitle || base.customThesisSlide.subtitle),
                  bullets: item.customThesisSlide.bullets.map(String).filter(Boolean).slice(0, 4),
                  synergyNote: String(item.customThesisSlide.synergyNote || base.customThesisSlide.synergyNote),
                }
              : base.customThesisSlide,
        });
      }
    }
  } catch (err) {
    logger.debug({ err }, 'AI conflict shield & polymorphic generation used deterministic baseline');
  }

  return results;
}
