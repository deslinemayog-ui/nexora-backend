import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import zlib from 'zlib';
import pdfParse from 'pdf-parse';
import { platformStore, type PitchRoomRecord } from '../modules/platform/platform.store';
import { logger } from '../utils/logger';
import { callOpenClawJson } from './cv-ai-matcher.service';
import {
  documentGeneratorService,
  type BusinessPlanOptions,
  type DocumentSection,
  type GeneratedDocumentResult,
  type PitchDeckOptions,
  type PitchDeckSlide,
} from './document-generator.service';
import { downloadFromFirebaseStorage } from './firebase-storage.service';
import { pitchRoomService } from './pitch-room.service';

export interface StartupContextInput {
  companyName: string;
  founderName: string;
  founderEmail?: string;
  founderPhone?: string;
  industry?: string;
  fundingStage?: string;
  targetRaise?: string;
  targetRegion?: string;
  websiteUrl?: string;
  traction?: string;
  targetPages?: number;
  notes?: string;
  newKnowledgeNotes?: string;
  scrapedWebsiteSummary?: string;
  uploadedBusinessPlanText?: string;
  uploadedPitchDeckText?: string;
}

export interface InvestorPackageResult {
  pitchDeck?: GeneratedDocumentResult;
  businessPlan?: GeneratedDocumentResult;
  pitchRoom?: PitchRoomRecord;
  usedUploadedBusinessPlanAsSource: boolean;
  usedUploadedPitchDeckAsSource: boolean;
}

/**
 * Extracts readable text from a stored PDF, DOCX, or TXT/MD file.
 * If missing locally, downloads cleanly from Firebase Storage.
 */
export async function extractTextFromStoredInvestorDoc(
  storedFileName: string,
  originalFileName: string,
  explicitPath?: string,
): Promise<string> {
  const candidates = [
    explicitPath,
    path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents', path.basename(storedFileName)),
    path.resolve(process.cwd(), 'storage', 'documents', path.basename(storedFileName)),
  ].filter(Boolean) as string[];

  let buf: Buffer | null = null;
  for (const p of candidates) {
    buf = await fs.readFile(p).catch(() => null);
    if (buf && buf.length > 0) break;
  }

  if (!buf) {
    const remote = await downloadFromFirebaseStorage(`documents/${path.basename(storedFileName)}`).catch(() => null);
    if (remote?.buffer && remote.buffer.length > 0) {
      buf = remote.buffer;
      const cacheTarget = path.resolve(
        process.cwd(),
        'node_modules',
        '.cache',
        'nexora-documents',
        path.basename(storedFileName),
      );
      await fs.mkdir(path.dirname(cacheTarget), { recursive: true }).catch(() => undefined);
      await fs.writeFile(cacheTarget, buf).catch(() => undefined);
    }
  }

  if (!buf || buf.length === 0) return '';

  const lower = (originalFileName || storedFileName).toLowerCase();
  try {
    if (lower.endsWith('.pdf')) {
      const parsed = await pdfParse(buf);
      return (parsed.text || '').replace(/\s+\n/g, '\n').trim().slice(0, 22000);
    }
    if (lower.endsWith('.docx')) {
      // Lightweight DOCX XML text extraction without extra npm deps
      const text = extractDocxXmlText(buf);
      if (text.length > 40) return text.slice(0, 22000);
    }
    return buf.toString('utf8').replace(/\0/g, '').trim().slice(0, 22000);
  } catch (err) {
    logger.warn({ err, fileName: originalFileName }, 'Could not extract text from uploaded investor document');
    return '';
  }
}

function extractDocxXmlText(zipBuf: Buffer): string {
  // Scan local ZIP file headers for word/document.xml
  let offset = 0;
  while (offset + 30 < zipBuf.length) {
    if (zipBuf.readUInt32LE(offset) !== 0x04034b50) {
      offset += 1;
      continue;
    }
    const method = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    if (name === 'word/document.xml' && compSize > 0 && dataStart + compSize <= zipBuf.length) {
      const compData = zipBuf.subarray(dataStart, dataStart + compSize);
      const xmlBuf = method === 8 ? zlib.inflateRawSync(compData) : compData;
      return xmlBuf
        .toString('utf8')
        .replace(/<\/w:p>/g, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s+/g, '\n')
        .trim();
    }
    offset = dataStart + Math.max(1, compSize);
  }
  return '';
}

/**
 * Extracts structured startup metadata (company name, industry, stage, target raise,
 * region, website, traction, notes) from user messages and conversation history.
 */
export function parseStartupContextFromMessages(
  messagesText: string,
  fallback: {
    founderName?: string;
    founderEmail?: string;
    founderPhone?: string;
    targetRegion?: string;
    websiteUrl?: string;
  } = {},
): StartupContextInput {
  const clean = messagesText || '';

  const companyMatch =
    clean.match(/seeking investors for\s+\*\*([^*]+)\*\*/i) ||
    clean.match(/(?:Startup|Company)\s*(?:Name)?\s*[:=-]\s*\**([^\n|*]+)\**/i) ||
    clean.match(/for\s+\*\*([A-Z][A-Za-z0-9\s.&'-]{1,48})\*\*\s*\(Industry:/i);

  const industryMatch =
    clean.match(/Industry\s*(?:\/\s*Sector)?\s*[:=-]\s*([^,)\n|]+)/i);

  const stageMatch =
    clean.match(/(?:Funding\s+)?Stage\s*[:=-]\s*([^,)\n|]+)/i);

  const raiseMatch =
    clean.match(/Target\s+Raise\s*[:=-]\s*([^)\n|]+?)(?=(?:,\s+[A-Za-z]|[)\n|]|$))/i) ||
    clean.match(/raising\s+([$£€R]\s?[\d.,]+\s*(?:k|m|million|thousand)?)/i);

  const regionMatch =
    clean.match(/Target\s+(?:Investor\s+)?(?:Region|Country|Geography)\s*[:=-]\s*([^)\n|]+?)(?=(?:,\s+[A-Za-z]|[)\n|]|$))/i);

  const webMatch =
    clean.match(/Website\s*[:=-]\s*(https?:\/\/[^\s,)\]]+)/i) ||
    clean.match(/(https?:\/\/(?!www\.ycombinator|www\.techstars|localhost)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}[^\s,)\]]*)/i);

  const tractionMatch =
    clean.match(/(?:Current\s+)?Traction(?:\s*\/\s*(?:Revenue|Metrics))?\s*[:=-]\s*([^\n]+)/i);

  const emailMatch =
    clean.match(/Contact:\s*Email\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i) ||
    clean.match(/\b([a-zA-Z0-9._%+-]+@(?!nexora\.ai\b|example\.com\b)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/i);

  const phoneMatch =
    clean.match(/Phone\s*[:=]?\s*(\+?[\d][\d\s()-]{6,16}\d)/i);

  const notesMatch =
    clean.match(/Startup\s*&\s*Business\s*Plan\s*Details:\s*([\s\S]+?)(?:\n\[|$)/i);

  const pageMatch = clean.match(/\b(\d{1,2})\s*[-–]?\s*pages?\b/i);
  const parsedPages = pageMatch ? Number(pageMatch[1]) : undefined;
  const targetPages =
    parsedPages && Number.isFinite(parsedPages)
      ? Math.max(8, Math.min(25, Math.round(parsedPages)))
      : 15;

  return {
    companyName: companyMatch?.[1]?.trim() || fallback.founderName || 'Startup Venture',
    founderName: fallback.founderName || 'Founder',
    founderEmail: emailMatch?.[1]?.trim() || fallback.founderEmail,
    founderPhone: phoneMatch?.[1]?.trim() || fallback.founderPhone,
    industry: industryMatch?.[1]?.trim() || 'Technology & AI',
    fundingStage: stageMatch?.[1]?.trim() || 'Pre-Seed / Seed',
    targetRaise: raiseMatch?.[1]?.trim() || '$250,000',
    targetRegion: regionMatch?.[1]?.trim() || fallback.targetRegion || 'Global',
    websiteUrl: webMatch?.[1]?.trim() || fallback.websiteUrl,
    traction: tractionMatch?.[1]?.trim(),
    targetPages,
    notes: notesMatch?.[1]?.trim() || clean.slice(0, 3500),
  };
}

function buildFallbackPitchDeck(ctx: StartupContextInput): PitchDeckOptions {
  const company = ctx.companyName;
  const sector = ctx.industry || 'Technology';
  const stage = ctx.fundingStage || 'Pre-Seed / Seed';
  const raise = ctx.targetRaise || '$250,000';
  const region = ctx.targetRegion || 'Global';
  const srcHint = ctx.uploadedBusinessPlanText
    ? ctx.uploadedBusinessPlanText.slice(0, 600).replace(/\s+/g, ' ')
    : ctx.notes?.slice(0, 450).replace(/\s+/g, ' ') || `${company} is building scalable solutions in ${sector}.`;

  const slides: PitchDeckSlide[] = [
    {
      kicker: 'The Problem',
      title: `Behind every stalled dream in ${sector} is exhausting, broken friction`,
      subtitle: `Capable people and ambitious teams across ${region} lose months of momentum—not from lack of talent, but from manual chaos and slow intermediaries.`,
      bullets: [
        `Real human potential in ${sector} gets trapped in disjointed spreadsheets, manual paperwork, and unreturned inquiries.`,
        `Small teams and everyday professionals burn precious time and money on friction that should take minutes.`,
        `Existing incumbents are either built only for distant wealthy markets or too slow and costly for ${region}.`,
      ],
      callout: `Great ideas and careers shouldn't die silently in paperwork—${company} removes the friction so people can build and thrive.`,
    },
    {
      kicker: 'The Solution',
      title: `${company}: Turning human ambition directly into finished execution`,
      subtitle: srcHint.slice(0, 220),
      bullets: [
        `Built with empathy for busy founders and talent—delivering fast, tangible results in ${sector} from day one.`,
        `Effortless onboarding designed to convert hesitation into immediate, confidence-building outcomes.`,
        `Resilient, scalable architecture ready to expand from ${region} into high-growth global markets.`,
      ],
      callout: `You bring the vision and talent; ${company} handles the heavy execution lifting automatically.`,
    },
    {
      kicker: 'Product & Competitive Edge',
      title: 'Designed for speed, reliability & defensibility',
      bullets: [
        'End-to-end automated workflow replacing fragmented point tools.',
        'Data-driven feedback loop that compounds product quality as usage grows.',
        'Lean cloud infrastructure enabling strong software gross margins.',
      ],
      callout: 'Live product demos and technical walkthroughs available upon investor intro call.',
    },
    {
      kicker: 'Market Opportunity',
      title: `High-growth addressable demand in ${sector}`,
      metrics: [
        { label: 'TAM', value: 'Global Sector', note: `Expanding ${sector} spend` },
        { label: 'SAM', value: region, note: 'Primary regional focus' },
        { label: 'SOM (36 mo)', value: 'Core Beachhead', note: 'Direct target segment' },
      ],
      bullets: [
        `Digital transformation and mobile/cloud adoption are accelerating spend in ${sector}.`,
        `Initial beachhead in ${region} establishes strong unit economics before regional expansion.`,
      ],
    },
    {
      kicker: 'Business Model',
      title: 'Recurring, high-margin monetization',
      bullets: [
        'Predictable subscription / usage-based pricing aligned with customer value.',
        'Low customer acquisition friction via product-led onboarding and strategic partnerships.',
        'Strong expansion potential through tiered enterprise plans and add-on services.',
      ],
      metrics: [
        { label: 'Target Gross Margin', value: '70–85%', note: 'Scalable digital delivery' },
        { label: 'Revenue Model', value: 'Recurring', note: 'SaaS / Usage / Platform' },
        { label: 'Expansion Lever', value: 'B2B / Direct', note: 'Multi-tier accounts' },
      ],
    },
    {
      kicker: 'Traction & Validation',
      title: 'Early momentum and execution milestones',
      bullets: [
        ctx.traction || `Active founder-led execution and customer validation underway in ${region}.`,
        ctx.websiteUrl ? `Live digital presence & product showcase at ${ctx.websiteUrl}.` : 'Core MVP built and validated with early target users.',
        'Clear roadmap of commercial milestones unlocked by this financing round.',
      ],
    },
    {
      kicker: 'Go-To-Market Strategy',
      title: 'Disciplined customer acquisition flywheel',
      bullets: [
        'Phase 1 (0–6 mo): Founder-led direct sales, strategic pilot partners, and community referrals.',
        'Phase 2 (6–12 mo): Repeatable inbound funnel, channel partnerships, and case-study marketing.',
        'Phase 3 (12–24 mo): Regional expansion across key commercial hubs with dedicated GTM hires.',
      ],
    },
    {
      kicker: 'Competitive Landscape',
      title: `Why ${company} wins`,
      tableData: {
        headers: ['Capability', company, 'Legacy Incumbents', 'Manual / DIY'],
        rows: [
          ['Speed & Automation', 'Native end-to-end', 'Slow & fragmented', 'Manual effort'],
          ['Pricing Accessibility', 'Transparent & scalable', 'High enterprise fees', 'Hidden labor cost'],
          ['Regional Fit', `Built for ${region}`, 'Generic global tooling', 'Non-scalable'],
        ],
      },
    },
    {
      kicker: 'Financial Trajectory',
      title: 'Capital-efficient 3-year growth outlook',
      tableData: {
        headers: ['Metric', 'Year 1', 'Year 2', 'Year 3'],
        rows: [
          ['Focus', 'Product-Market Fit', 'Repeatable Growth', 'Regional Scale'],
          ['Revenue Drivers', 'Early Adopters & Pilots', 'Core B2B / Direct Plans', 'Enterprise & Expansion'],
          ['Gross Margin Target', '65–70%', '75%+', '80%+'],
        ],
      },
      callout: 'Detailed financial model & full Business Plan available under NDA / upon investor follow-up.',
    },
    {
      kicker: 'Leadership & Execution',
      title: `Founder-led commitment`,
      bullets: [
        `${ctx.founderName} — Founder & Leadership driving product vision, customer discovery, and execution.`,
        `Capital raised will add key engineering and growth talent aligned to revenue milestones.`,
        'Advisory support across industry domain, fundraising, and enterprise partnerships.',
      ],
    },
    {
      kicker: 'The Ask & Use of Funds',
      title: `Raising ${raise} (${stage})`,
      subtitle: 'Focused capital allocation designed to hit clear 18-month revenue and growth milestones.',
      metrics: [
        { label: 'Target Raise', value: raise, note: stage },
        { label: 'Runway Target', value: '18 Months', note: 'Milestone-driven' },
        { label: 'Primary Goal', value: 'Scale GTM', note: 'Product + Revenue' },
      ],
      tableData: {
        headers: ['Allocation Category', 'Share', 'Key Deliverables'],
        rows: [
          ['Product & Engineering', '45%', 'Core roadmap, reliability, scale infrastructure'],
          ['Growth & Customer Acquisition', '35%', 'GTM campaigns, sales pipeline, partnerships'],
          ['Operations & Compliance', '20%', 'Legal, hosting, working capital runway'],
        ],
      },
      callout: `Let’s connect: ${ctx.founderName} • ${ctx.founderEmail || ''} ${ctx.founderPhone ? `• ${ctx.founderPhone}` : ''} ${ctx.websiteUrl ? `• ${ctx.websiteUrl}` : ''}`,
    },
  ];

  return {
    companyName: company,
    tagline: `Transforming ${sector} with scalable innovation built for ${region}.`,
    founderName: ctx.founderName,
    founderEmail: ctx.founderEmail,
    founderPhone: ctx.founderPhone,
    websiteUrl: ctx.websiteUrl,
    location: region,
    industry: sector,
    fundingStage: stage,
    targetRaise: raise,
    slides,
  };
}

export function buildFallbackBusinessPlan(ctx: StartupContextInput): BusinessPlanOptions {
  const company = ctx.companyName;
  const sector = ctx.industry || 'Technology';
  const stage = ctx.fundingStage || 'Pre-Seed / Seed';
  const raise = ctx.targetRaise || '$250,000';
  const region = ctx.targetRegion || 'Global';
  const summaryBody = ctx.notes
    ? ctx.notes.slice(0, 1400)
    : `${company} is a ${stage} venture operating in ${sector} across ${region}, led by ${ctx.founderName}.`;

  const desiredPages = Math.max(15, ctx.targetPages ?? 15);
  const sections: DocumentSection[] = [
    {
      title: '1. Executive Summary & Investment Thesis',
      subheading: `Why ${company} exists, the human stakes & ${stage} raise summary`,
      content: `Every day in ${sector} across ${region}, talented individuals and promising teams watch hard-earned momentum stall—not because they lack skill or grit, but because complex paperwork, fragmented tools, and costly gatekeepers exhaust human willpower.\n\n${company} is raising ${raise} (${stage}) to eliminate that bottleneck permanently. ${summaryBody}\n\nBy uniting deep empathy for the end-user journey with autonomous execution and verifiable outcomes, ${company} turns overlooked human potential into a durable, high-margin software business.`,
      metricsGrid: [
        { label: 'Funding Stage', value: stage },
        { label: 'Target Raise', value: raise },
        { label: 'Primary Market', value: region },
      ],
      calloutBox: {
        title: 'Core Investment Thesis',
        text: `${company} unlocks massive underserved human & commercial demand in ${sector} with capital-efficient digital distribution, 75–85% blended gross margins, and execution software customers immediately feel relief using.`,
        type: 'highlight',
      },
    },
    {
      title: '2. Company Overview & Problem-Solution Fit',
      subheading: 'The human reality behind existing failures & why our solution resonates deeply',
      content: `Behind every missed opportunity in ${sector} is a deeply human bottleneck: capable people burning out on repetitive coordination, opaque gatekeepers, and unaffordable fees before their best work ever reaches the world. ${company} was built from first-hand frustration with that wasted potential.\n\nInstead of forcing users to wrestle with disconnected tools or abandon goals half-way through, ${company} listens once, drafts the heavy paperwork accurately, verifies requirements, and executes end-to-end from one calm, unified workspace.`,
      bulletPoints: [
        `Directly resolves high-frequency customer bottlenecks in ${sector}.`,
        'Streamlined user experience lowering onboarding friction and operational overhead by 10x.',
        'Built on scalable multi-tenant cloud architecture with defensible workflow integration.',
        'Clear alignment between product usage and direct economic ROI for customers.',
      ],
    },
    {
      title: '3. Product Architecture, Dual-Channel Delivery & Core Capabilities',
      subheading: 'Multi-channel execution across Web App and mobile messaging',
      content: `${company} delivers full feature parity across its Progressive Web App and native mobile messaging channels, synchronized via a unified identity, wallet, and document vault. Users complete complex workflows wherever they already spend time without sacrificing governance or auditability.`,
      bulletPoints: [
        'Unified identity, wallet balance, and document vault synchronized in real time across channels.',
        'Modular multi-agent orchestration for discovery, tailored drafting, verification, and submission.',
        'Strict human-in-the-loop review checkpoints before any external dispatch or submission.',
        'Zero single-channel platform dependency: full continuity on Web if any messaging API throttles.',
      ],
    },
    {
      title: '4. Proprietary Technology, Data Graph & Defensible Moat',
      subheading: 'Proprietary Action Layer & two-sided verification lock-in',
      content: `${company} is architected for multi-channel accessibility, high reliability, and continuous data compounding. Every completed workflow strengthens internal verification datasets, matching accuracy, and automation speed.\n\nKey technical components include deterministic Action Layer execution, closed-loop SMTP/IMAP reply telemetry, verified recipient reputation scoring, and two-sided portals across ${region} and global markets.`,
      bulletPoints: [
        'Modular agentic Action Layer enabling rapid expansion into adjacent high-value verticals.',
        'Real-time verification and quality control preventing spam and maximizing conversion rates.',
        'Multi-tenant isolation, audit receipts, and enterprise-grade security controls.',
        'Compounding data moat: closed-loop outcome telemetry improves matching intelligence continuously.',
      ],
      calloutBox: {
        title: 'Defensibility Advantage',
        text: 'Unlike shallow AI wrappers or one-sided browser bots, deep two-sided network lock-in, proctored credentials, and closed-loop verification graphs create durable switching costs.',
        type: 'info',
      },
    },
    {
      title: '5. Market Analysis: TAM / SAM / SOM & Regional Timing Window',
      subheading: `Addressable demand across ${region} and global markets`,
      content: `Demand across ${region} and global markets for modern ${sector} automation is accelerating rapidly due to smartphone penetration, cloud adoption, local payment rails, and rising cost sensitivity among both consumers and enterprises.\n\n${company} enters through a high-urgency beachhead where customers actively pay per outcome, establishing entrenched regional distribution ahead of slower US-centric incumbents.`,
      tableData: {
        headers: ['Market Tier', 'Scope', 'Strategic Driver'],
        rows: [
          ['TAM (Total Addressable)', `Global ${sector} Ecosystem`, 'Multi-billion dollar digital workflow & services spend'],
          ['SAM (Serviceable Available)', `${region} & Cross-Border Markets`, 'Rapid digital transformation & underserved SME/consumer demand'],
          ['SOM (36-Month Target)', 'Core High-Intent Beachhead', 'Direct-to-user prepaid credits + B2B enterprise portals'],
        ],
      },
      bulletPoints: [
        `High mobile-first adoption across ${region} favors instant-onboarding digital platforms.`,
        'Fragmented legacy incumbents leave substantial room for an automated category leader.',
        'Local digital payment rails unlock massive prepaid volume inaccessible to USD-card subscriptions.',
      ],
    },
    {
      title: '6. Competitive Landscape & Head-to-Head Positioning Matrix',
      subheading: `How ${company} outperforms Big Tech wrappers, legacy agencies & DIY tools`,
      content: `Existing competitors typically fall into two flawed extremes: expensive legacy consulting agencies that cannot scale, or one-sided consumer AI tools locked behind USD subscriptions that flood recipients with generic unverified output. ${company} bridges this gap by combining local pay-as-you-go software economics with a verified two-sided ecosystem.`,
      tableData: {
        headers: ['Dimension', company, 'Consumer AI Wrappers', 'Legacy Agencies / DIY'],
        rows: [
          ['Automation & Speed', 'End-to-end verified execution', 'One-sided unverified drafts/bots', 'Slow manual human brokers'],
          ['Pricing Accessibility', 'Prepaid micro-credits & local payments', 'High USD monthly subscriptions', 'Expensive retainers / hidden time'],
          ['Regional Localization', `Purpose-built for ${region} + Global`, 'US-first / ignores local rails', 'Geographically fragmented'],
          ['Network & Receipts', 'Two-sided portals & audit receipts', 'Zero recipient network or trust layer', 'Opaque black-box updates'],
        ],
      },
      bulletPoints: [
        '10x faster execution cycle compared to manual alternatives.',
        'Fraction of the cost of traditional agencies with full real-time transparency.',
        'Two-sided verification safeguards protect user reputation and boost recipient conversion.',
      ],
    },
    {
      title: '7. Go-To-Market, Viral Loops & Customer Acquisition Engine',
      subheading: 'Repeatable low-CAC distribution flywheel & B2B pull channels',
      content: `${company} combines Click-to-Chat performance campaigns, product-led viral attribution loops, partner referrals, and B2B portal pulls to acquire customers at low CAC and rapid payback.\n\nBy delivering immediate tangible value in the user's first session using starter credits, ${company} converts trials into repeat wallet top-ups and recurring organizational accounts.`,
      bulletPoints: [
        'Engine 1: High-intent short-form & Click-to-Chat performance ads strictly gated by cohort ROAS.',
        'Engine 2: Viral deliverable attribution embedded across shared Pitch Rooms, transcripts & reports.',
        'Engine 3: Zero-CAC candidate/user pull driven by verified B2B partner listings.',
        ctx.traction ? `Early signal: ${ctx.traction}` : 'Early beta validation confirming organic demand and multi-workflow repeat usage.',
      ],
      metricsGrid: [
        { label: 'Target Gross Margin', value: '76–84%', change: 'Software economics' },
        { label: 'Target CAC Payback', value: '< 45 Days', change: 'Prepaid wallet model' },
        { label: 'Distribution Flywheel', value: 'PLG + B2B', change: '4 acquisition engines' },
      ],
    },
    {
      title: '8. Business Model & Multi-Stream Monetization Architecture',
      subheading: 'Prepaid B2C micro-transactions + recurring B2B SaaS & outcome fees',
      content: `${company} monetizes through a dual-sided hybrid model combining prepaid pay-as-you-go transactional credits for individuals with recurring SaaS, screening-minute billing, and success-aligned fees for organizations. Upfront credit settlement eliminates receivables risk and funds variable AI/compute costs before execution.`,
      bulletPoints: [
        'B2C Prepaid Credits: Low-friction per-workflow pricing unlocks high conversion across emerging markets.',
        'Live Real-Time Services: Higher-margin hourly/per-minute live AI interaction packages.',
        'B2B Enterprise Portals: Screening subscriptions, verification workflows, and outcome placement splits.',
        'Zero bad debt: 100% of variable AI compute is pre-funded via wallet balance checks.',
      ],
    },
    {
      title: '9. Unit Economics, Pricing Discipline & Cash-Flow Dynamics',
      subheading: 'Milestone-gated burn discipline & positive contribution margin from transaction #1',
      content: `Every workflow executed on ${company} is priced dynamically against underlying LLM inference, rendering, and email/channel transport costs with automated budget guardrails. Combined with prepaid wallet collection, ${company} operates with negative working capital cycles and high contribution margins.`,
      tableData: {
        headers: ['Unit Economics Driver', 'Target Benchmark', 'Control Mechanism'],
        rows: [
          ['Blended Gross Margin', '76% – 84%', 'Live tiered LLM routing + strict compute ceilings'],
          ['Credit Default / Bad Debt', '0%', '100% upfront wallet deduction before execution'],
          ['Ad Spend Discipline', 'Cohort ROAS >= 3.5x', 'Tranche-gated marketing release per 30-day cohort'],
          ['Target Burn Multiple', '< 1.2x at scale', 'Automated cost caps + lean remote engineering core'],
        ],
      },
      bulletPoints: [
        'Dynamic cost-per-action ledger ensures zero underwater transactions across any currency corridor.',
        'Downside protection: discretionary paid acquisition throttles automatically if payback drifts beyond 60 days.',
      ],
    },
    {
      title: '10. 3-Year Target Financial Projections & Sensitivity Outlook',
      subheading: 'Illustrative operating targets anchored to capital-efficient growth',
      content: `The table below outlines ${company}'s illustrative post-launch financial targets as ${raise} unlocks commercial marketing, conversion optimization, and B2B enterprise onboarding. All future figures represent management operating targets rather than historical GAAP revenue.`,
      tableData: {
        headers: ['Target Operating Metric', 'Year 1 (Launch)', 'Year 2 (Scale)', 'Year 3 (Expansion)'],
        rows: [
          ['Primary Commercial Focus', 'Paid launch & PMF lock-in', 'Multi-channel B2C + B2B scale', 'Category leadership & Series A'],
          ['Revenue Mix', 'Prepaid credits + early B2B', 'B2C + Enterprise Portals + AI Video', 'Enterprise SaaS + API + Placements'],
          ['Target Gross Margin', '76%', '80%', '84%+'],
          ['Operating Posture', 'Disciplined ~$40k/mo net burn', 'Targeted GTM & eng expansion', 'Cash-flow optionality / Series A'],
        ],
      },
      bulletPoints: [
        'Prepaid wallet inflows cushion monthly operating burn as active cohort retention compounds.',
        'Interactive 36-month sensitivity sandbox available to NDA-verified investors inside the Pitch Room.',
      ],
    },
    {
      title: '11. Operational Scaling, Technology Infrastructure & Quality Assurance',
      subheading: 'Zero-vaporware production readiness & automated delivery verification',
      content: `Unlike pre-product concepts seeking funding to build a prototype, ${company} enters fundraising with core production infrastructure already engineered, deployed, and stress-tested. Dedicated post-raise engineering focuses strictly on throughput scaling, automated portal verification parsers, and enterprise SLA reliability.`,
      bulletPoints: [
        'Production cloud deployment with automated monitoring, retries, and webhook fault recovery.',
        'Closed-loop SMTP/IMAP reply tracking and delivery receipts eliminate manual verification overhead.',
        'Automated test suites covering parity, multi-tenant data isolation, and payment webhooks.',
        'Scalable Puppeteer/Chrome PDF synthesis and cloud object storage with CDN delivery.',
      ],
    },
    {
      title: '12. Regulatory Compliance, Data Security & Risk Mitigation Matrix',
      subheading: 'Proactive resolution of platform, regulatory, privacy & competitive risks',
      content: `${company} enforces strict multi-tenant data isolation, GDPR/POPIA-aligned consent flows, human review-before-submit guardrails, and channel redundancy to insulate both users and enterprise partners from regulatory, IP leakage, and platform dependency risks.`,
      tableData: {
        headers: ['Identified Risk', 'Mitigation Control Built Into Platform'],
        rows: [
          ['Messaging API / Channel Dependency', '100% Web App + Messaging channel parity sharing one live wallet & vault'],
          ['Big Tech / Incumbent Model Commoditization', 'Two-sided verified portals, closed-loop telemetry & local payment rails'],
          ['Portal Automation & Delivery Overhead', 'Direct in-network portals + deterministic parsers + IMAP/SMTP tracking'],
          ['Data Privacy & IP Protection', 'Strict tenant isolation, zero ad-data resale & NDA-gated investor rooms'],
        ],
      },
    },
    {
      title: '13. Leadership, 18-Month Milestone Roadmap & Use of Funds',
      subheading: `Disciplined deployment of ${raise} across 18–20 months of milestone runway`,
      content: `Led by ${ctx.founderName}, ${company} executes against strict quarterly KPI gates designed to convert live production infrastructure into category-defining commercial scale across ${region} and global markets.\n\nThe ${raise} raise provides 18–20 months of disciplined runway focused strictly on high-leverage customer acquisition, engineering reliability, and Series A readiness.`,
      tableData: {
        headers: ['Use of Funds Category', 'Allocation', 'Key 18-Month Deliverables'],
        rows: [
          ['Growth, Launch Ads & GTM (Tranche-Gated)', '40%', 'Click-to-Chat campaigns, B2B partner onboarding & conversion optimization'],
          ['Product, AI & Action-Layer Engineering', '35%', 'Deterministic portal connectors, throughput scaling & enterprise QA'],
          ['Operations, Compliance & Runway Reserve', '25%', 'Legal/regulatory filings, security audits, cloud reserve & working capital'],
        ],
      },
      bulletPoints: [
        'Months 1–4: Launch paid campaigns, validate Cohort 1 ROAS >= 3.5x, onboard initial verified partner cohort.',
        'Months 5–10: Expand viral referral loops and B2B recurring portal usage across core corridors.',
        'Months 11–18: Achieve institutional Series A metrics with durable organic + B2B cash-flow leverage.',
        `Contact: ${ctx.founderName}${ctx.founderEmail ? ` • ${ctx.founderEmail}` : ''}${ctx.founderPhone ? ` • ${ctx.founderPhone}` : ''}${ctx.websiteUrl ? ` • ${ctx.websiteUrl}` : ''}`,
      ],
    },
  ];

  return {
    companyName: company,
    documentTitle: `${company} — Comprehensive Business Plan`,
    subtitle: `${stage} Investment & Operational Strategy (${sector} • ${region})`,
    founderName: ctx.founderName,
    founderEmail: ctx.founderEmail,
    founderPhone: ctx.founderPhone,
    websiteUrl: ctx.websiteUrl,
    location: region,
    industry: sector,
    targetRaise: raise,
    targetPages: desiredPages,
    customSections: sections,
    skipAutoEmail: true,
  };
}

/**
 * Generates a VC-grade 12-slide Pitch Deck JSON via OpenClaw AI, using an uploaded
 * Business Plan as the authoritative primary source whenever provided!
 */
export async function generateStructuredPitchDeckWithAI(
  ctx: StartupContextInput,
  customerId: string,
): Promise<PitchDeckOptions> {
  const baselineBlock = ctx.uploadedBusinessPlanText
    ? `AUTHORITATIVE EXISTING BUSINESS PLAN CONTENT (baseline source of truth — preserve real facts, market data, product details, traction, team, and ask; distill into punchy teaser-level slides without dumping confidential trade secrets):\n${ctx.uploadedBusinessPlanText.slice(0, 12000)}`
    : ctx.uploadedPitchDeckText
      ? `EXISTING PITCH DECK CONTENT TO UPGRADE:\n${ctx.uploadedPitchDeckText.slice(0, 10000)}`
      : `STARTUP DETAILS & NOTES:\n${ctx.notes || 'No additional notes provided.'}`;

  const newKnowledgeBlock = ctx.newKnowledgeNotes?.trim()
    ? `\n\nMANDATORY NEW VERIFIED FOUNDER KNOWLEDGE & INVESTOR CHALLENGE DEFENSES (HIGHEST PRIORITY — MUST BE WOVEN DIRECTLY INTO THE RELEVANT SLIDES AND SUPERSEDES ANY OLDER, VAGUE, OR CONTRADICTORY CLAIMS ABOVE):\n${ctx.newKnowledgeNotes.slice(0, 8000)}`
    : ctx.notes && (ctx.uploadedBusinessPlanText || ctx.uploadedPitchDeckText)
      ? `\n\nLATEST FOUNDER NOTES & REQUESTED EDITS (INTEGRATE INTO RELEVANT SLIDES):\n${ctx.notes.slice(0, 4000)}`
      : '';

  const sourceBlock = `${baselineBlock}${newKnowledgeBlock}`;

  const prompt = `Create a sharp, investor-ready 11-slide Pitch Deck JSON (plus Cover = 12 slides total) for "${ctx.companyName}".

FOUNDER & VENTURE PROFILE:
- Company Name: ${ctx.companyName}
- Founder: ${ctx.founderName} (${ctx.founderEmail || 'email on request'}${ctx.founderPhone ? `, ${ctx.founderPhone}` : ''})
- Industry / Sector: ${ctx.industry || 'Technology'}
- Funding Stage: ${ctx.fundingStage || 'Pre-Seed / Seed'}
- Target Raise: ${ctx.targetRaise || '$250,000'}
- Target Region: ${ctx.targetRegion || 'Global'}
- Website: ${ctx.websiteUrl || 'N/A'}
- Traction: ${ctx.traction || 'See source notes'}
${ctx.scrapedWebsiteSummary ? `- Live Website Extract: ${ctx.scrapedWebsiteSummary.slice(0, 1800)}` : ''}

${sourceBlock}

INSTRUCTIONS:
- Return ONLY a valid JSON object matching this exact schema:
{
  "companyName": "string",
  "tagline": "1 punchy sentence (max 16 words) capturing what the startup does",
  "slides": [
    {
      "kicker": "short section label e.g. The Problem",
      "title": "compelling slide headline (max 12 words)",
      "subtitle": "optional 1-sentence insight",
      "bullets": ["3 to 5 concise, data-backed bullet points (max 22 words each)"],
      "metrics": [{"label": "string", "value": "string", "note": "short context"}],
      "tableData": {"headers": ["col1", "col2", "col3"], "rows": [["a", "b", "c"]]},
      "callout": "optional crisp bottom takeaway"
    }
  ]
}
- Produce exactly 11 content slides covering: (1) The Problem, (2) The Solution, (3) Product & How It Works, (4) Market Opportunity TAM/SAM/SOM (include metrics), (5) Business Model & Unit Economics (include metrics), (6) Traction & Validation, (7) Go-To-Market Strategy, (8) Competitive Landscape (include tableData), (9) 3-Year Financial Outlook (include tableData), (10) Team & Execution, (11) The Ask & Use of Funds (include metrics + allocation tableData + founder contact callout).
- EMOTIONAL STORYTELLING & INVESTOR CONVICTION (MANDATORY): Make investors *feel* the human stakes behind the numbers! Open Slide 1 (The Problem) with vivid, relatable human urgency—capture the real frustration, exhausted potential, or unfair barrier people face daily rather than cold corporate buzzwords. Infuse Slide 2 (The Solution), Team, and Vision slides with authentic founder passion, empathy, and moral urgency paired cleanly with verifiable market facts and crisp unit economics.
- Do NOT fabricate wild fake revenue numbers if the founder is pre-revenue — be honest and investor-credible.
- Keep it concise and teaser-grade so a founder can safely cold-email VCs without exposing proprietary source code or sensitive operational secrets.`;

  const ai = await callOpenClawJson(
    prompt,
    customerId,
    'You are a top-tier venture capital pitch deck strategist (Sequoia / YC style) known for pairing unforgettable emotional human storytelling with disciplined institutional rigor. Output ONLY valid JSON matching the exact schema requested. Never include markdown fences or prose.',
    65000,
  );

  if (ai && Array.isArray(ai.slides) && ai.slides.length >= 6) {
    const cleanSlides: PitchDeckSlide[] = ai.slides
      .slice(0, 15)
      .map((s: any, idx: number) => ({
        kicker: String(s?.kicker || `Slide ${idx + 2}`),
        title: String(s?.title || `${ctx.companyName} Overview`),
        subtitle: s?.subtitle ? String(s.subtitle) : undefined,
        bullets: Array.isArray(s?.bullets) ? s.bullets.map(String).filter(Boolean).slice(0, 6) : undefined,
        metrics: Array.isArray(s?.metrics)
          ? s.metrics
              .filter((m: any) => m?.label && m?.value)
              .slice(0, 4)
              .map((m: any) => ({
                label: String(m.label),
                value: String(m.value),
                note: m.note ? String(m.note) : undefined,
              }))
          : undefined,
        tableData:
          s?.tableData && Array.isArray(s.tableData.headers) && Array.isArray(s.tableData.rows)
            ? {
                headers: s.tableData.headers.map(String).slice(0, 6),
                rows: s.tableData.rows
                  .filter((r: any) => Array.isArray(r))
                  .slice(0, 6)
                  .map((r: any[]) => r.map(String).slice(0, 6)),
              }
            : undefined,
        callout: s?.callout ? String(s.callout) : undefined,
      }));

    return {
      companyName: String(ai.companyName || ctx.companyName),
      tagline: String(ai.tagline || `Transforming ${ctx.industry || 'Technology'} across ${ctx.targetRegion || 'Global'}.`),
      founderName: ctx.founderName,
      founderEmail: ctx.founderEmail,
      founderPhone: ctx.founderPhone,
      websiteUrl: ctx.websiteUrl,
      location: ctx.targetRegion || 'Global',
      industry: ctx.industry || 'Technology',
      fundingStage: ctx.fundingStage || 'Pre-Seed / Seed',
      targetRaise: ctx.targetRaise || '$250,000',
      slides: cleanSlides,
    };
  }

  return buildFallbackPitchDeck(ctx);
}

/**
 * Generates a deep multi-section Investor Business Plan JSON via OpenClaw AI
 * (can also expand from an uploaded Pitch Deck if provided).
 */
export async function generateStructuredBusinessPlanWithAI(
  ctx: StartupContextInput,
  customerId: string,
): Promise<BusinessPlanOptions> {
  const baselineParts = [
    ctx.uploadedBusinessPlanText
      ? `EXISTING BUSINESS PLAN CONTENT TO PRESERVE & UPGRADE:\n${ctx.uploadedBusinessPlanText.slice(0, 9000)}`
      : '',
    ctx.uploadedPitchDeckText
      ? `EXISTING PITCH DECK CONTENT (EXPAND INTO A FULL INVESTOR BUSINESS PLAN):\n${ctx.uploadedPitchDeckText.slice(0, 6000)}`
      : '',
    !ctx.uploadedBusinessPlanText && !ctx.uploadedPitchDeckText
      ? `STARTUP DETAILS & NOTES:\n${ctx.notes || 'No additional notes provided.'}`
      : '',
  ].filter(Boolean);

  const newKnowledgeBlock = ctx.newKnowledgeNotes?.trim()
    ? `MANDATORY NEW VERIFIED FOUNDER KNOWLEDGE & INVESTOR CHALLENGE DEFENSES (HIGHEST PRIORITY — MUST BE INTEGRATED THOROUGHLY ACROSS EXECUTIVE SUMMARY, BUSINESS MODEL, UNIT ECONOMICS, GTM, COMPETITIVE MOAT, TRACTION, AND ROADMAP; SUPERSEDES ANY OLDER OR WEAKER CLAIMS):\n${ctx.newKnowledgeNotes.slice(0, 8000)}`
    : ctx.notes && (ctx.uploadedBusinessPlanText || ctx.uploadedPitchDeckText)
      ? `LATEST FOUNDER NOTES & REQUESTED EDITS (INTEGRATE INTO RELEVANT SECTIONS):\n${ctx.notes.slice(0, 4000)}`
      : '';

  const sourceBlock = [...baselineParts, newKnowledgeBlock].filter(Boolean).join('\n\n');

  const desiredPages = Math.max(8, Math.min(25, ctx.targetPages ?? 15));
  const targetSectionCount = Math.max(8, desiredPages - 2);

  const prompt = `Create a thorough, investor-grade Business Plan JSON for "${ctx.companyName}" spanning ${desiredPages} total pages (${targetSectionCount} rich body sections plus Cover Page and Table of Contents).

FOUNDER & VENTURE PROFILE:
- Company Name: ${ctx.companyName}
- Founder: ${ctx.founderName} (${ctx.founderEmail || ''}${ctx.founderPhone ? `, ${ctx.founderPhone}` : ''})
- Industry / Sector: ${ctx.industry || 'Technology'}
- Funding Stage: ${ctx.fundingStage || 'Pre-Seed / Seed'}
- Target Raise: ${ctx.targetRaise || '$250,000'}
- Target Region: ${ctx.targetRegion || 'Global'}
- Website: ${ctx.websiteUrl || 'N/A'}
- Traction: ${ctx.traction || 'See notes'}
${ctx.scrapedWebsiteSummary ? `- Live Website Extract: ${ctx.scrapedWebsiteSummary.slice(0, 1800)}` : ''}

${sourceBlock}

INSTRUCTIONS:
- Return ONLY a valid JSON object matching this exact schema:
{
  "documentTitle": "string",
  "subtitle": "string",
  "sections": [
    {
      "title": "1. Executive Summary",
      "subheading": "optional subheading",
      "content": "2–3 crisp, concrete paragraphs tailored specifically to this startup",
      "bulletPoints": ["optional 3–5 concrete bullet points"],
      "metricsGrid": [{"label": "string", "value": "string", "change": "optional note"}],
      "tableData": {"headers": ["col1", "col2", "col3"], "rows": [["a", "b", "c"]]},
      "calloutBox": {"title": "optional title", "text": "optional highlight", "type": "highlight"}
    }
  ]
}
- EMOTIONAL CONVICTION + INSTITUTIONAL RIGOR (MANDATORY): Write with human heart as well as analytical precision. In Sections 1, 2, and 13 especially, bring out the lived human struggle, frustration, and personal conviction behind why this company had to be built—making the reader care deeply about the people served—while backing every strategic claim with structured tables, realistic unit economics, and honest metrics (never fabricate revenue or traction).
- Produce ${targetSectionCount} comprehensive institutional sections (scaling to fill ${desiredPages} total pages including Cover & TOC):
  1. Executive Summary & Investment Thesis (with metricsGrid & calloutBox)
  2. Company Overview & Problem-Solution Fit
  3. Product Architecture, Dual-Channel Delivery & Core Capabilities
  4. Proprietary Technology, Data Graph & Defensible Moat (with calloutBox)
  5. Market Analysis (TAM / SAM / SOM & Regional Timing Window with tableData)
  6. Competitive Landscape & Head-to-Head Positioning Matrix (with tableData)
  7. Go-To-Market, Viral Loops & Customer Acquisition Engine (with metricsGrid)
  8. Business Model & Multi-Stream Monetization Architecture
  9. Unit Economics, Pricing Discipline & Cash-Flow Dynamics (with tableData)
  10. 3-Year Target Financial Projections & Sensitivity Analysis (with tableData)
  11. Operational Scaling, Technology Infrastructure & Quality Assurance
  12. Regulatory Compliance, Data Security & Risk Mitigation Matrix (with tableData)
  13. Leadership, 18-Month Milestone Roadmap & Use of Funds (${ctx.targetRaise || '$250,000'} allocation tableData)${targetSectionCount > 13 ? `\n  14-${targetSectionCount}. Deep-Dive Vertical Expansion, Regional Localization & Sensitivity Appendices` : ''}.`;

  const ai = await callOpenClawJson(
    prompt,
    customerId,
    'You are a senior venture strategy partner writing an institutional-grade Business Plan that blends genuine human emotion and founder conviction with rigorous market and financial depth. Output ONLY valid JSON matching the exact schema requested. Never include markdown fences or prose.',
    65000,
  );

  if (ai && Array.isArray(ai.sections) && ai.sections.length >= 4) {
    const filteredRaw = ai.sections.filter(
      (s: any) =>
        !/^(?:\d+\.\s*)?(?:cover\s+page|table\s+of\s+contents)\s*$/i.test(
          String(s?.title || '').trim(),
        ),
    );
    if (filteredRaw.length >= 4) {
      const sections: DocumentSection[] = filteredRaw.slice(0, 24).map((s: any, idx: number) => {
        const cleanTitle = String(s?.title || '')
          .replace(/^\d+\.\s*/, '')
          .trim();
        return {
          title: cleanTitle ? `${idx + 1}. ${cleanTitle}` : `${idx + 1}. Strategic Overview`,
          subheading: s?.subheading ? String(s.subheading) : undefined,
          content: String(s?.content || ''),
          bulletPoints: Array.isArray(s?.bulletPoints)
            ? s.bulletPoints.map(String).filter(Boolean).slice(0, 8)
            : undefined,
          metricsGrid: Array.isArray(s?.metricsGrid)
            ? s.metricsGrid
                .filter((m: any) => m?.label && m?.value)
                .slice(0, 4)
                .map((m: any) => ({
                  label: String(m.label),
                  value: String(m.value),
                  change: m.change ? String(m.change) : undefined,
                }))
            : undefined,
          tableData:
            s?.tableData && Array.isArray(s.tableData.headers) && Array.isArray(s.tableData.rows)
              ? {
                  headers: s.tableData.headers.map(String).slice(0, 6),
                  rows: s.tableData.rows
                    .filter((r: any) => Array.isArray(r))
                    .slice(0, 8)
                    .map((r: any[]) => r.map(String).slice(0, 6)),
                }
              : undefined,
          calloutBox:
            s?.calloutBox && s.calloutBox.title && s.calloutBox.text
              ? {
                  title: String(s.calloutBox.title),
                  text: String(s.calloutBox.text),
                  type: 'highlight',
                }
              : undefined,
        };
      });

      return {
        companyName: ctx.companyName,
        documentTitle: String(ai.documentTitle || `${ctx.companyName} — Comprehensive Business Plan`),
        subtitle: String(
          ai.subtitle || `${ctx.fundingStage || 'Seed'} Investment & Operational Strategy (${ctx.industry || 'Tech'})`,
        ),
        founderName: ctx.founderName,
        founderEmail: ctx.founderEmail,
        founderPhone: ctx.founderPhone,
        websiteUrl: ctx.websiteUrl,
        location: ctx.targetRegion || 'Global',
        industry: ctx.industry || 'Technology',
        targetRaise: ctx.targetRaise || '$250,000',
        targetPages: Math.max(desiredPages, sections.length + 2),
        customSections: sections,
        skipAutoEmail: true,
      };
    }
  }

  return buildFallbackBusinessPlan(ctx);
}

/**
 * Generates Pitch Deck PDF, Business Plan PDF, or BOTH, automatically reading any
 * uploaded Business Plan to distill into a Pitch Deck (or Pitch Deck into a Business Plan),
 * and persists generated PDFs into Supporting Documents (INVESTOR_AGENT).
 */
export async function buildInvestorDocumentPackage(params: {
  customerId: string;
  userUid: string;
  context: StartupContextInput;
  generatePitchDeck: boolean;
  generateBusinessPlan: boolean;
  existingBusinessPlanDoc?: { storedFileName: string; fileName: string; path?: string };
  existingPitchDeckDoc?: { storedFileName: string; fileName: string; path?: string };
}): Promise<InvestorPackageResult> {
  const ctx: StartupContextInput = { ...params.context };
  let usedUploadedBusinessPlanAsSource = false;
  let usedUploadedPitchDeckAsSource = false;

  // Auto-discover saved investor docs from platformStore if not passed explicitly
  const savedInvestorDocs = platformStore
    .getState()
    .supportingDocuments.filter(
      (d) => d.userUid === params.userUid && d.agentType === 'INVESTOR_AGENT',
    );
  const resolvedBpDoc =
    params.existingBusinessPlanDoc ||
    savedInvestorDocs.find((d) => d.docType === 'BUSINESS_PLAN');
  const resolvedPdDoc =
    params.existingPitchDeckDoc ||
    savedInvestorDocs.find((d) => d.docType === 'PITCH_DECK');

  if (resolvedBpDoc && !ctx.uploadedBusinessPlanText) {
    const bpText = await extractTextFromStoredInvestorDoc(
      resolvedBpDoc.storedFileName,
      resolvedBpDoc.fileName,
      'path' in resolvedBpDoc ? resolvedBpDoc.path : undefined,
    );
    if (bpText.length >= 60) {
      ctx.uploadedBusinessPlanText = bpText;
      usedUploadedBusinessPlanAsSource = true;
      logger.info(
        { chars: bpText.length, fileName: resolvedBpDoc.fileName },
        'Extracted uploaded Business Plan text to drive Pitch Deck generation',
      );
    }
  }

  if (resolvedPdDoc && !ctx.uploadedPitchDeckText) {
    const pdText = await extractTextFromStoredInvestorDoc(
      resolvedPdDoc.storedFileName,
      resolvedPdDoc.fileName,
      'path' in resolvedPdDoc ? resolvedPdDoc.path : undefined,
    );
    if (pdText.length >= 60) {
      ctx.uploadedPitchDeckText = pdText;
      usedUploadedPitchDeckAsSource = true;
    }
  }

  const tasks: Array<Promise<void>> = [];
  let pitchDeck: GeneratedDocumentResult | undefined;
  let businessPlan: GeneratedDocumentResult | undefined;
  let capturedDeckOpts: PitchDeckOptions | undefined;
  let capturedBpOpts: BusinessPlanOptions | undefined;

  const persistInvestorDoc = (
    docType: 'PITCH_DECK' | 'BUSINESS_PLAN',
    label: string,
    doc: GeneratedDocumentResult,
  ): void => {
    try {
      const state = platformStore.getState();
      state.supportingDocuments = state.supportingDocuments.filter(
        (d) =>
          !(
            d.userUid === params.userUid &&
            d.agentType === 'INVESTOR_AGENT' &&
            d.docType === docType
          ),
      );
      state.supportingDocuments.unshift({
        id: `sdoc-${crypto.randomUUID().slice(0, 10)}`,
        userUid: params.userUid,
        agentType: 'INVESTOR_AGENT',
        docType,
        label,
        fileName: doc.fileName,
        storedFileName: doc.fileName,
        mimeType: 'application/pdf',
        fileSizeBytes: doc.fileSizeBytes,
        downloadUrl: doc.downloadUrl,
        createdAt: new Date().toISOString(),
      });
      platformStore.save();
    } catch (err) {
      logger.warn({ err, docType }, 'Failed to persist generated investor document in platformStore');
    }
  };

  if (params.generatePitchDeck) {
    tasks.push(
      (async () => {
        const deckOpts = await generateStructuredPitchDeckWithAI(ctx, params.customerId);
        capturedDeckOpts = deckOpts;
        pitchDeck = await documentGeneratorService.generatePitchDeckPdf(deckOpts);
        persistInvestorDoc('PITCH_DECK', 'Pitch Deck', pitchDeck);
      })(),
    );
  }

  if (params.generateBusinessPlan) {
    tasks.push(
      (async () => {
        const bpOpts = await generateStructuredBusinessPlanWithAI(ctx, params.customerId);
        capturedBpOpts = bpOpts;
        businessPlan = await documentGeneratorService.generateBusinessPlanPdf(bpOpts);
        persistInvestorDoc('BUSINESS_PLAN', 'Business Plan / Financials', businessPlan);
      })(),
    );
  }

  await Promise.all(tasks);

  // Automatically create or update the founder's living Interactive AI Pitch Room
  let pitchRoom: PitchRoomRecord | undefined;
  try {
    const slides =
      capturedDeckOpts?.slides && capturedDeckOpts.slides.length > 0
        ? capturedDeckOpts.slides
        : buildFallbackPitchDeck(ctx).slides;
    const privateKbParts = [
      ctx.newKnowledgeNotes ? `[VERIFIED FOUNDER KNOWLEDGE & INVESTOR CHALLENGE UPDATES]\n${ctx.newKnowledgeNotes.slice(0, 6000)}` : '',
      ctx.notes || '',
      ctx.uploadedBusinessPlanText ? ctx.uploadedBusinessPlanText.slice(0, 6000) : '',
      ctx.scrapedWebsiteSummary ? ctx.scrapedWebsiteSummary.slice(0, 1500) : '',
      capturedBpOpts?.customSections
        ? capturedBpOpts.customSections
            .map((s) => `${s.title}: ${s.content.slice(0, 500)} ${(s.bulletPoints || []).join('; ')}`)
            .join('\n')
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    pitchRoom = pitchRoomService.upsertPitchRoomFromInvestorPackage({
      userUid: params.userUid,
      context: ctx,
      slides,
      privateKnowledgeBase: privateKbParts || `${ctx.companyName} (${ctx.industry}, raising ${ctx.targetRaise}).`,
      pitchDeck,
      businessPlan,
      isPublic: true,
    });
  } catch (err) {
    logger.warn({ err }, 'Could not auto-create Interactive AI Pitch Room from investor package');
  }

  return {
    pitchDeck,
    businessPlan,
    pitchRoom,
    usedUploadedBusinessPlanAsSource,
    usedUploadedPitchDeckAsSource,
  };
}
