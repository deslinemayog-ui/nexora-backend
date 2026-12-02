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
      title: `Critical inefficiencies slowing down ${sector}`,
      subtitle: `Customers in ${region} face fragmented workflows, high operational costs, and slow turnaround times.`,
      bullets: [
        `Legacy processes in ${sector} rely on manual coordination and disjointed tools.`,
        `Small and mid-market teams lose significant revenue and time to avoidable bottlenecks.`,
        `Existing incumbents are either overly expensive or lack modern automation tailored for ${region}.`,
      ],
      callout: `${company} eliminates these bottlenecks with a focused, scalable product designed for immediate ROI.`,
    },
    {
      kicker: 'The Solution',
      title: `Introducing ${company}`,
      subtitle: srcHint.slice(0, 220),
      bullets: [
        `Purpose-built platform delivering faster execution and lower cost in ${sector}.`,
        `Intuitive onboarding designed for rapid customer adoption and high retention.`,
        `Scalable technical architecture built to expand across ${region} and global markets.`,
      ],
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

function buildFallbackBusinessPlan(ctx: StartupContextInput): BusinessPlanOptions {
  const company = ctx.companyName;
  const sector = ctx.industry || 'Technology';
  const stage = ctx.fundingStage || 'Pre-Seed / Seed';
  const raise = ctx.targetRaise || '$250,000';
  const region = ctx.targetRegion || 'Global';
  const summaryBody = ctx.notes
    ? ctx.notes.slice(0, 1400)
    : `${company} is a ${stage} venture operating in ${sector} across ${region}, led by ${ctx.founderName}.`;

  const sections: DocumentSection[] = [
    {
      title: '1. Executive Summary',
      subheading: `Investment thesis, product overview & ${stage} raise summary`,
      content: `${company} is raising ${raise} (${stage}) to scale its platform in ${sector} across ${region}. ${summaryBody}\n\nBy combining autonomous execution with verifiable user outcomes, ${company} converts fragmented, time-consuming workflows into a single scalable, revenue-generating software engine.`,
      metricsGrid: [
        { label: 'Funding Stage', value: stage },
        { label: 'Target Raise', value: raise },
        { label: 'Primary Market', value: region },
      ],
      calloutBox: {
        title: 'Core Investment Thesis',
        text: `${company} targets a massive underserved market in ${sector} with capital-efficient digital distribution, high gross margins, and immediate commercial demand.`,
        type: 'highlight',
      },
    },
    {
      title: '2. Company Overview & Problem-Solution Fit',
      subheading: 'Why existing solutions fail customers today',
      content: `Organizations and individuals in ${sector} struggle with fragmented manual workflows, high costs, slow turnaround times, and unreliable intermediaries. ${company} addresses this directly with an integrated, modern platform designed for measurable time-to-value.\n\nInstead of forcing users to stitch together multiple disconnected tools, ${company} automates discovery, document preparation, verification, and end-to-end execution from a single unified workspace.`,
      bulletPoints: [
        `Directly resolves high-frequency customer bottlenecks in ${sector}.`,
        'Streamlined user experience lowering onboarding friction and operational overhead by 10x.',
        'Built on scalable multi-tenant cloud architecture with defensible workflow integration.',
        'Clear alignment between product usage and direct economic ROI for customers.',
      ],
    },
    {
      title: '3. Product Architecture & Competitive Moat',
      subheading: 'Proprietary automation engine & defensible network effects',
      content: `${company} is architected for multi-channel accessibility, high reliability, and continuous data compounding. Every completed workflow strengthens internal verification datasets, matching accuracy, and automation speed.\n\nKey technical components include modular orchestration, real-time document synthesis, automated verification layers, and multi-channel user interfaces tailored for rapid adoption across ${region} and global markets.`,
      bulletPoints: [
        'Modular agentic / workflow architecture enabling rapid expansion into adjacent verticals.',
        'Real-time verification and quality control preventing spam and maximizing conversion rates.',
        'Multi-tenant isolation, audit receipts, and enterprise-grade security controls.',
        'Compounding data moat: every customer interaction improves matching intelligence and conversion.',
      ],
      calloutBox: {
        title: 'Defensibility Advantage',
        text: 'Unlike shallow wrappers, deep end-to-end workflow integration, verified contact/opportunity graphs, and transactional billing create high switching costs.',
        type: 'info',
      },
    },
    {
      title: '4. Market Opportunity & Regional Dynamics',
      subheading: `Addressable demand across ${region} and global markets`,
      content: `Demand across ${region} and global markets for modern ${sector} automation is accelerating rapidly due to smartphone penetration, cloud adoption, and rising cost sensitivity among both consumers and enterprises.\n\n${company} enters through a high-urgency beachhead where customers actively pay for outcomes, then expands horizontally into adjacent enterprise and cross-border segments.`,
      tableData: {
        headers: ['Market Tier', 'Scope', 'Strategic Driver'],
        rows: [
          ['TAM (Total Addressable)', `Global ${sector} Ecosystem`, 'Multi-billion dollar digital workflow & services spend'],
          ['SAM (Serviceable Available)', `${region} & Cross-Border Markets`, 'Rapid digital transformation & underserved SME/consumer demand'],
          ['SOM (36-Month Target)', 'Core High-Intent Beachhead', 'Direct-to-user credits + B2B enterprise partnerships'],
        ],
      },
      bulletPoints: [
        `High mobile-first adoption across ${region} favors lightweight, instant-onboarding digital platforms.`,
        'Fragmented legacy incumbents leave substantial room for an automated category leader.',
        'Cross-border pricing and digital payment rails enable scalable unit economics from day one.',
      ],
    },
    {
      title: '5. Competitive Landscape & Positioning Matrix',
      subheading: `How ${company} outperforms incumbents and manual alternatives`,
      content: `Existing competitors typically fall into two flawed extremes: expensive legacy consulting/agencies that cannot scale, or passive self-serve directories that leave all the execution work to the customer. ${company} bridges this gap by pairing software economics with autonomous execution.`,
      tableData: {
        headers: ['Dimension', company, 'Legacy Agencies / Incumbents', 'Manual / DIY Tools'],
        rows: [
          ['Automation & Speed', 'End-to-end autonomous execution', 'Slow, manual human brokers', 'Time-intensive DIY'],
          ['Pricing Accessibility', 'Transparent, usage-aligned tiers', 'High upfront retainers & fees', 'Hidden labor & error cost'],
          ['Regional Localization', `Purpose-built for ${region} + Global`, 'Generic or geographically locked', 'Fragmented patchwork'],
          ['Verification & Receipts', 'Real-time audit trail & status tracking', 'Opaque black-box updates', 'Zero centralized tracking'],
        ],
      },
      bulletPoints: [
        '10x faster execution cycle compared to manual alternatives.',
        'Fraction of the cost of traditional agencies with full transparency.',
        'Built-in verification safeguards protect user reputation and maximize response rates.',
      ],
    },
    {
      title: '6. Go-To-Market & Customer Acquisition Strategy',
      subheading: 'Repeatable distribution flywheel & partnership channels',
      content: `${company} combines product-led growth (PLG), viral referral loops, short-form performance marketing, and institutional B2B partnerships to acquire customers at low CAC and rapid payback.\n\nBy delivering immediate tangible value in the user's first session, ${company} converts free trials into paid transactional credits and recurring enterprise accounts.`,
      bulletPoints: [
        'Phase 1 (Months 1–6): Founder-led direct sales, viral product demos, and early adopter referral rewards.',
        'Phase 2 (Months 7–12): Paid digital acquisition optimized for <60-day CAC payback, plus B2B partner channels.',
        'Phase 3 (Months 13–24): Pan-regional and international market expansion with dedicated enterprise sales.',
        ctx.traction ? `Validated early momentum: ${ctx.traction}` : 'Early customer validation confirming strong organic demand and repeat usage.',
      ],
      metricsGrid: [
        { label: 'Target Gross Margin', value: '75–85%', change: 'Software economics' },
        { label: 'CAC Payback Target', value: '< 60 Days', change: 'Transactional + SaaS' },
        { label: 'Distribution Channels', value: 'PLG + B2B', change: 'Dual growth engine' },
      ],
    },
    {
      title: '7. Business Model, Unit Economics & 3-Year Financial Outlook',
      subheading: 'High-margin hybrid monetization & disciplined path to profitability',
      content: `${company} monetizes through a dual-sided model combining pay-as-you-go transactional credits/subscriptions for individuals with recurring SaaS & success-based billing for enterprise organizations. This structure produces immediate cash inflow while building predictable high-margin recurring revenue.`,
      tableData: {
        headers: ['Financial Metric', 'Year 1 (Launch)', 'Year 2 (Scale)', 'Year 3 (Expansion)'],
        rows: [
          ['Primary Focus', 'Product-Market Fit & Core Traction', 'Repeatable Multi-Channel Growth', 'Regional & Global Category Scale'],
          ['Revenue Streams', 'Usage Credits & Starter Plans', 'B2C Subscriptions + B2B Portals', 'Enterprise SaaS + Placement / API Fees'],
          ['Target Gross Margin', '72%', '78%', '82%+'],
          ['Operating Strategy', 'Lean founder-led execution', 'Targeted engineering & GTM hires', 'Cash-flow positive / Series A scale'],
        ],
      },
      bulletPoints: [
        'Prepaid credit wallet eliminates bad-debt risk and funds variable compute costs upfront.',
        'Enterprise subscriptions and outcome-based fees drive high lifetime value (LTV) and net revenue retention.',
        'Full 36-month spreadsheet financial model available in the investor data room upon diligence request.',
      ],
    },
    {
      title: '8. Execution Roadmap, Team, Risk Mitigation & Use of Funds',
      subheading: `Disciplined deployment of ${raise} across 18 months of milestone runway`,
      content: `Led by ${ctx.founderName}, ${company} executes against quarterly KPI gates designed to de-risk technical scalability, customer acquisition efficiency, and regulatory compliance across ${region} and global markets.\n\nThe ${raise} raise provides 18 months of disciplined runway focused strictly on high-leverage product delivery, verifiable revenue expansion, and Series A readiness.`,
      tableData: {
        headers: ['Use of Funds Category', 'Allocation', 'Key 18-Month Deliverables'],
        rows: [
          ['Product & AI Engineering', '45%', 'Core platform scaling, agent reliability, enterprise integrations & QA'],
          ['Sales, Marketing & GTM', '35%', 'Performance acquisition, B2B partnerships, brand & community growth'],
          ['Operations, Legal & Runway', '20%', 'Compliance, security audits, infrastructure reserve & working capital'],
        ],
      },
      bulletPoints: [
        'Q1–Q2: Deepen product automation, grow active paying base, and refine conversion funnel.',
        'Q3–Q4: Scale B2B partnerships, expand multi-region payment & localization support, add key hires.',
        'Months 13–18: Hit Series A revenue & retention benchmarks across primary and international markets.',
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
    targetPages: 10,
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
- Do NOT fabricate wild fake revenue numbers if the founder is pre-revenue — be honest and investor-credible.
- Keep it concise and teaser-grade so a founder can safely cold-email VCs without exposing proprietary source code or sensitive operational secrets.`;

  const ai = await callOpenClawJson(
    prompt,
    customerId,
    'You are a top-tier venture capital pitch deck strategist (Sequoia / YC style). Output ONLY valid JSON matching the exact schema requested. Never include markdown fences or prose.',
  );

  if (ai && Array.isArray(ai.slides) && ai.slides.length >= 6) {
    const cleanSlides: PitchDeckSlide[] = ai.slides
      .slice(0, 12)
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

  const prompt = `Create a thorough, investor-grade Business Plan JSON for "${ctx.companyName}".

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
- Produce 8 comprehensive sections:
  1. Executive Summary (with metricsGrid)
  2. Company Overview & Problem-Solution Fit
  3. Product Architecture & Competitive Moat
  4. Market Analysis (TAM / SAM / SOM & Regional Dynamics with tableData)
  5. Competitive Landscape Matrix (with tableData)
  6. Go-To-Market & Growth Strategy
  7. Business Model, Unit Economics & 3-Year Financial Projections (with tableData)
  8. Operations Roadmap, Risk Mitigation & Use of Funds (${ctx.targetRaise || '$250,000'} allocation tableData).`;

  const ai = await callOpenClawJson(
    prompt,
    customerId,
    'You are a senior venture strategy consultant writing an institutional-grade Business Plan. Output ONLY valid JSON matching the exact schema requested. Never include markdown fences or prose.',
  );

  if (ai && Array.isArray(ai.sections) && ai.sections.length >= 4) {
    const sections: DocumentSection[] = ai.sections.slice(0, 10).map((s: any, idx: number) => ({
      title: String(s?.title || `${idx + 1}. Strategic Overview`),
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
    }));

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
      targetPages: Math.max(10, sections.length + 2),
      customSections: sections,
      skipAutoEmail: true,
    };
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
