import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { platformStore } from '../modules/platform/platform.store';
import { logger } from '../utils/logger';
import { callOpenClawJson } from './cv-ai-matcher.service';
import {
  documentGeneratorService,
  type CvPdfOptions,
  type GeneratedDocumentResult,
  type ScholarshipSopOptions,
} from './document-generator.service';
import { extractTextFromStoredInvestorDoc } from './investor-documents.service';
import { classifyOccupationSector } from './visa-relocation.service';

export interface ScholarshipContextInput {
  applicantName: string;
  nationality?: string;
  email?: string;
  phone?: string;
  studyLevel: string;
  fieldOfStudy: string;
  targetCountry: string;
  academicStanding?: string;
  currentInstitution?: string;
  notes?: string;
  uploadedTranscriptText?: string;
  uploadedCvText?: string;
}

export interface CandidateCvContextInput {
  candidateName: string;
  explicitNameFound?: boolean;
  targetRole: string;
  email?: string;
  phone?: string;
  location?: string;
  address?: string;
  portfolioUrl?: string;
  notes?: string;
  latestEditInstruction?: string;
  uploadedCvText?: string;
  previousCvState?: CvPdfOptions | null;
  requestedPages?: number;
}

export function parseScholarshipContextFromMessages(
  messagesText: string,
  fallback: {
    applicantName?: string;
    email?: string;
    phone?: string;
    targetCountry?: string;
  } = {},
): ScholarshipContextInput {
  const clean = messagesText || '';

  const nameMatch =
    clean.match(/^([A-Z][A-Za-z\s.'-]{2,45})\s+is\s+applying\s+for\s+scholarships/im) ||
    clean.match(/(?:Applicant|Full|Candidate)\s*Name\s*[:=-]\s*([^\n|]+)/i);

  const nationalityMatch = clean.match(/Nationality\s*[:=-]\s*([^,)\n|]+)/i);
  const levelMatch = clean.match(/Study\s*Level\s*[:=-]\s*([^,)\n|]+)/i);
  const fieldMatch = clean.match(/Field(?:\s+of\s+Study)?\s*[:=-]\s*([^,)\n|]+)/i);
  const countryMatch = clean.match(/Target\s+Country\s*[:=-]\s*([^,)\n|]+)/i);
  const emailMatch =
    clean.match(/Contact:\s*Email\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i) ||
    clean.match(/\b([a-zA-Z0-9._%+-]+@(?!nexora\.ai\b)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/i);
  const phoneMatch =
    clean.match(/Phone\s*[:=]?\s*(\+?[\d\s\-()]{7,18}\d)/i) ||
    clean.match(/(\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4})/);
  const gpaMatch = clean.match(/(?:GPA|Average|Grade|Standing|Honours|Cum Laude|First Class)[^\n,.;]{0,40}/i);
  const instMatch = clean.match(/(?:University|College|Institute)\s+of\s+[A-Z][A-Za-z\s&-]{2,45}|[A-Z][A-Za-z\s&-]{2,35}\s+University/i);

  const notesMatch = clean.match(
    /(?:Academic\s+Background[^:\n]*|Additional\s+Notes[^:\n]*|Motivation[^:\n]*)\s*:\s*([\s\S]+)/i,
  );
  const rawNotes = (notesMatch?.[1] || clean)
    .replace(/\[(?:DRAFT_SOP|DRAFT_ACADEMIC_CV|INTERVIEW_FIRST|DO_NOT_DRAFT_NEW_DOCUMENT)\]/gi, '')
    .trim();

  return {
    applicantName: (nameMatch?.[1] || fallback.applicantName || 'Scholarship Applicant').trim(),
    nationality: nationalityMatch?.[1]?.trim() || 'South African / International',
    email: emailMatch?.[1]?.trim() || fallback.email,
    phone: phoneMatch?.[1]?.trim() || fallback.phone,
    studyLevel: levelMatch?.[1]?.trim() || "Master's Degree",
    fieldOfStudy: fieldMatch?.[1]?.trim() || 'Computer Science & Artificial Intelligence',
    targetCountry: countryMatch?.[1]?.trim() || fallback.targetCountry || 'United Kingdom / Europe',
    academicStanding: gpaMatch?.[0]?.trim().slice(0, 40) || 'Distinction / Strong Academic Standing',
    currentInstitution: instMatch?.[0]?.trim(),
    notes: rawNotes.slice(0, 4500),
  };
}

export function parseCandidateContextFromMessages(
  messagesText: string,
  fallback: {
    candidateName?: string;
    email?: string;
    phone?: string;
    location?: string;
  } = {},
): CandidateCvContextInput {
  const clean = messagesText || '';

  const nameStopWords = /^(?:and|not|a|an|from|in|to|for|but|instead|rather|please|boss|bro|address|phone|email|location|my|also|with|add|remove)$/i;
  const cleanCapturedName = (raw?: string): string => {
    if (!raw) return '';
    const words = raw
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean);
    const kept: string[] = [];
    for (const w of words) {
      if (nameStopWords.test(w)) break;
      kept.push(w.charAt(0).toUpperCase() + w.slice(1));
    }
    return kept.join(' ').trim();
  };

  const explicitNameChangeMatch = [
    ...clean.matchAll(
      /\b(?:change|update|set|use|correct|rename)\s+(?:my\s+|the\s+)?(?:full\s+)?name\s+(?:from\s+[A-Za-z][a-zA-Z'-]*(?:[ \t]+[A-Za-z][a-zA-Z'-]*){0,2}\s+)?(?:to|as)[ \t]+([A-Za-z][a-zA-Z'-]*(?:[ \t]+[A-Za-z][a-zA-Z'-]*){0,3})/gi,
    ),
  ].pop();
  const useInsteadMatch = [
    ...clean.matchAll(
      /\buse[ \t]+([A-Za-z][a-zA-Z'-]+(?:[ \t]+[A-Za-z][a-zA-Z'-]+){1,2})[ \t]+instead\s+of\s+[A-Za-z][a-zA-Z'-]+/gi,
    ),
  ].pop();
  const myNameIsMatch = [
    ...clean.matchAll(
      /\bmy\s+(?:full\s+)?name\s+is[ \t]+(?:not\s+\S+\s*,?\s*(?:it(?:'s|\s+is)|but)[ \t]+)?([A-Za-z][a-zA-Z'-]*(?:[ \t]+[A-Za-z][a-zA-Z'-]*){0,3})/gi,
    ),
  ].pop();
  const explicitName =
    cleanCapturedName(explicitNameChangeMatch?.[1]) ||
    cleanCapturedName(useInsteadMatch?.[1]) ||
    cleanCapturedName(myNameIsMatch?.[1]);
  const nameMatch =
    (explicitName ? [explicitName, explicitName] : null) ||
    clean.match(/^([A-Z][A-Za-z\s.'-]{2,45})\s+wants\s+help\s+applying\s+for\s+a\s+job/im) ||
    clean.match(/(?:Candidate|Full|Applicant)\s*Name\s*[:=-]\s*([^\n|]+)/i);
  const jobParenMatch = clean.match(/applying\s+for\s+a\s+job\s*\(\s*([^)]+?)\s+in\s+([^)]+)\)/i);
  const rolePhraseMatch = [...clean.matchAll(/\blooking\s+for\s+(?:a\s+|an\s+)?(?:(?:senior|junior|mid-level|lead|principal)\s+)?(?:role|position)\s+as\s+(?:a\s+|an\s+)?([A-Za-z0-9/+\s-]{3,65}?)(?:\s+(?:using|with|in|at|earning|and\s+I)\b|[.,\n]|$)/gi)].pop();
  const roleMatch =
    jobParenMatch?.[1] ||
    rolePhraseMatch?.[1] ||
    clean.match(/(?:Target\s+(?:Job\s+)?Role|Profession|Job\s+Title)\s*[:=-]\s*([^\n|]+)/i)?.[1];
  const locMatch =
    jobParenMatch?.[2] ||
    clean.match(/(?:Target\s+)?Location\s*[:=-]\s*([^\n|]+)/i)?.[1];
  const savedCvText =
    clean.match(
      /\[Existing Saved Document Content[^\]]*\]:\s*([\s\S]*?)(?=\n\[(?:REDESIGN_WITH_AI|DRAFT_CV)|$)/i,
    )?.[1]?.trim() || '';
  const withoutSavedDump = clean
    .replace(/\[Existing Saved Document Content[^\]]*\]:[\s\S]*?(?=\n\[(?:REDESIGN_WITH_AI|DRAFT_CV)|$)/gi, '')
    .trim();
  const parseSource = withoutSavedDump || clean;
  const addressMatch =
    parseSource.match(/(?:Physical\s+|Residential\s+|Home\s+)?Address\s*[:=-]\s*([^\n|.;]{5,120})/i) ||
    parseSource.match(/\bmy\s+address\s+is\s+([^\n.;]{5,120})/i);
  const emailCandidates = [
    ...parseSource.matchAll(/Contact:\s*Email\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10})\b/gi),
    ...parseSource.matchAll(/\b([a-zA-Z0-9._%+-]+@(?!nexora\.ai\b)[a-zA-Z0-9.-]+\.(?:com|co\.za|org|net|io|dev|ai|digital|edu|uk|ca|au))\b/gi),
  ]
    .map((m) => m[1]?.trim())
    .filter((e): e is string => Boolean(e && !/remoteremote|com[a-z]+\./i.test(e)));
  const cleanFallbackEmail =
    fallback.email && /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}$/.test(fallback.email.trim())
      ? fallback.email.trim()
      : undefined;
  const matchedEmail = emailCandidates[0] || cleanFallbackEmail;

  const phoneMatch =
    parseSource.match(/Phone\s*[:=]?\s*(\+?[\d\s\-()]{7,18}\d)/i) ||
    parseSource.match(/(\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4})/);
  const portfolioCandidates = [
    ...parseSource.matchAll(/(?:Portfolio|LinkedIn|GitHub)[^:\n]*:\s*((?:https?:\/\/|www\.)[^\s)\],]+)/gi),
    ...parseSource.matchAll(/\b((?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.(?:digital|dev|io|tech|ai|co\.za|com)\b(?:\/[^\s)\],]*)?)/gi),
  ]
    .map((m) => m[1]?.trim())
    .filter(
      (u): u is string =>
        Boolean(u) &&
        !/digitalcom|com[a-z]+\./i.test(u) &&
        (!matchedEmail || !matchedEmail.toLowerCase().includes(u.toLowerCase())),
    );
  const matchedPortfolio = portfolioCandidates[0];
  const notesMatch = withoutSavedDump.match(
    /(?:Candidate\s+Background[^:\n]*|Additional\s+Notes[^:\n]*|Work\s+Experience[^:\n]*)\s*:\s*([\s\S]+)/i,
  );
  const rawNotes = (notesMatch?.[1] || withoutSavedDump || clean)
    .replace(/\[(?:DRAFT_CV|REDESIGN_WITH_AI|INTERVIEW_FIRST|DO_NOT_DRAFT_NEW_DOCUMENT)\]/gi, '')
    .trim();
  // Keep the most recent 5000 chars so latest user edit instructions at the end are NEVER truncated!
  const boundedNotes = rawNotes.length > 5000 ? rawNotes.slice(-5000) : rawNotes;

  const pageMatch = clean.match(/\b(?:at\s+least\s+(?:a\s+)?)?(?:(1|2|3|4)|(one|two|three|four))\s*-?\s*pages?\b/i);
  const wordToNum: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };
  const requestedPages = pageMatch
    ? Math.max(1, Math.min(4, Number(pageMatch[1] || wordToNum[(pageMatch[2] || '').toLowerCase()] || 1)))
    : savedCvText
      ? 2
      : undefined;

  return {
    candidateName: (nameMatch?.[1] || fallback.candidateName || 'Candidate').trim(),
    explicitNameFound: Boolean(explicitName),
    targetRole: (roleMatch || 'Skilled Professional').trim(),
    email: matchedEmail,
    phone: phoneMatch?.[1]?.trim() || fallback.phone,
    location: (locMatch || fallback.location || 'South Africa / Remote').trim(),
    address: addressMatch?.[1]?.trim(),
    portfolioUrl: matchedPortfolio,
    notes: boundedNotes,
    uploadedCvText: savedCvText.slice(0, 24000) || undefined,
    requestedPages,
  };
}

function buildFallbackScholarshipSop(ctx: ScholarshipContextInput): ScholarshipSopOptions {
  return {
    applicantName: ctx.applicantName,
    nationality: ctx.nationality,
    email: ctx.email,
    phone: ctx.phone,
    studyLevel: ctx.studyLevel,
    fieldOfStudy: ctx.fieldOfStudy,
    targetCountry: ctx.targetCountry,
    academicStanding: ctx.academicStanding,
    currentInstitution: ctx.currentInstitution,
    headline: `Applicant for ${ctx.studyLevel} in ${ctx.fieldOfStudy} (${ctx.targetCountry})`,
    journeySteps: [
      {
        title: 'Academic Foundation',
        subtitle: ctx.currentInstitution || `Strong undergraduate foundation in ${ctx.fieldOfStudy}`,
      },
      {
        title: ctx.studyLevel,
        subtitle: `Advanced specialization in ${ctx.fieldOfStudy} (${ctx.targetCountry})`,
      },
      {
        title: 'Applied Research',
        subtitle: 'Translating technical & analytical skills into scalable real-world impact',
      },
      {
        title: 'Regional Impact',
        subtitle: `Building capacity and innovation for ${ctx.nationality || 'emerging'} communities`,
      },
    ],
    sections: [
      {
        title: '1. Academic Foundation & Motivation',
        body: `My decision to pursue a ${ctx.studyLevel} in ${ctx.fieldOfStudy} in ${ctx.targetCountry} grows directly out of my academic training and hands-on work solving real-world challenges. ${ctx.notes ? ctx.notes.slice(0, 650) : `Throughout my studies, I have maintained a strong academic record while focusing on rigorous problem-solving and applied innovation in ${ctx.fieldOfStudy}.`}`,
      },
      {
        title: '2. Leadership, Projects & Verified Achievements',
        body: `Beyond formal coursework, I have consistently sought high-impact projects that demonstrate initiative, technical depth, and collaborative leadership.`,
        bullets: [
          `Demonstrated academic rigor and practical execution across core areas of ${ctx.fieldOfStudy}.`,
          'Applied analytical and engineering methods to solve measurable community and organizational problems.',
          'Committed to mentorship, knowledge sharing, and ethical leadership within multidisciplinary teams.',
        ],
      },
      {
        title: `3. Why This ${ctx.studyLevel} Programme & ${ctx.targetCountry}`,
        body: `${ctx.targetCountry} offers world-leading research ecosystems, faculty mentorship, and cross-border academic collaboration in ${ctx.fieldOfStudy}. This scholarship provides the structured research environment needed to deepen my methodological expertise and connect with international scholars.`,
      },
      {
        title: '4. Post-Study Career Vision & Long-Term Impact',
        body: `Upon completing my ${ctx.studyLevel}, I plan to apply advanced methods in ${ctx.fieldOfStudy} to accelerate digital transformation, high-skill capacity building, and sustainable economic development—creating measurable long-term return on the scholarship committee’s investment.`,
      },
    ],
    calloutHighlight: `Committed to academic excellence, ethical research, and measurable post-graduation impact in ${ctx.fieldOfStudy}.`,
  };
}

export async function buildScholarshipDocumentPackage(params: {
  customerId: string;
  userUid: string;
  context: ScholarshipContextInput;
  generateSop: boolean;
  generateAcademicCv: boolean;
}): Promise<{
  sop?: GeneratedDocumentResult;
  academicCv?: GeneratedDocumentResult;
  usedUploadedTranscript: boolean;
}> {
  const ctx: ScholarshipContextInput = { ...params.context };
  let usedUploadedTranscript = false;

  const savedEduDocs = platformStore
    .getState()
    .supportingDocuments.filter(
      (d) =>
        (d.userUid === params.userUid || d.userUid === params.customerId) &&
        (d.agentType === 'EDUCATION_AGENT' || d.docType === 'CV' || d.docType === 'ACADEMIC_TRANSCRIPT'),
    );
  const transcriptDoc = savedEduDocs.find((d) => d.docType === 'ACADEMIC_TRANSCRIPT');
  const cvDoc = savedEduDocs.find((d) => d.docType === 'CV');

  if (transcriptDoc && !ctx.uploadedTranscriptText) {
    const txt = await extractTextFromStoredInvestorDoc(transcriptDoc.storedFileName, transcriptDoc.fileName);
    if (txt.length >= 40) {
      ctx.uploadedTranscriptText = txt;
      usedUploadedTranscript = true;
    }
  }
  if (cvDoc && !ctx.uploadedCvText) {
    const txt = await extractTextFromStoredInvestorDoc(cvDoc.storedFileName, cvDoc.fileName);
    if (txt.length >= 40) {
      ctx.uploadedCvText = txt;
    }
  }

  const persistEduDoc = (
    docType: string,
    label: string,
    doc: GeneratedDocumentResult,
  ): void => {
    try {
      const state = platformStore.getState();
      state.supportingDocuments = state.supportingDocuments.filter(
        (d) =>
          !(
            d.userUid === params.userUid &&
            d.agentType === 'EDUCATION_AGENT' &&
            d.docType === docType
          ),
      );
      state.supportingDocuments.unshift({
        id: `sdoc-${crypto.randomUUID().slice(0, 10)}`,
        userUid: params.userUid,
        agentType: 'EDUCATION_AGENT',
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
      logger.warn({ err, docType }, 'Failed to persist generated scholarship doc');
    }
  };

  let sop: GeneratedDocumentResult | undefined;
  let academicCv: GeneratedDocumentResult | undefined;
  const tasks: Array<Promise<void>> = [];

  if (params.generateSop) {
    tasks.push(
      (async () => {
        const prompt = `Draft a compelling, authentic, scholarship-winning Statement of Purpose (SOP) JSON for ${ctx.applicantName}.
NEVER invent degrees, GPAs, publications, or employers not grounded in the provided background!

APPLICANT PROFILE:
- Name: ${ctx.applicantName}
- Nationality: ${ctx.nationality || 'International'}
- Contact: ${ctx.email || ''} ${ctx.phone ? `| ${ctx.phone}` : ''}
- Study Level: ${ctx.studyLevel}
- Field of Study: ${ctx.fieldOfStudy}
- Target Country / Region: ${ctx.targetCountry}
- Academic Standing: ${ctx.academicStanding || 'Strong Academic Standing'}
- Current/Prior Institution: ${ctx.currentInstitution || 'See notes'}
${ctx.uploadedTranscriptText ? `\nUPLOADED ACADEMIC TRANSCRIPT EXTRACT:\n${ctx.uploadedTranscriptText.slice(0, 4000)}` : ''}
${ctx.uploadedCvText ? `\nUPLOADED CV EXTRACT:\n${ctx.uploadedCvText.slice(0, 3500)}` : ''}
\nAPPLICANT BACKGROUND, ACHIEVEMENTS & GOALS:\n${ctx.notes || 'Not provided'}

Return STRICT JSON ONLY:
{
  "headline": "1 concise academic headline (max 15 words)",
  "academicStanding": "short verified merit badge (max 28 chars, e.g. First Class Honours / 3.8 GPA)",
  "journeySteps": [
    {"title": "2-3 word step", "subtitle": "concise 6-10 word milestone"}
  ],
  "sections": [
    {
      "title": "1. Academic Foundation & Intellectual Motivation",
      "body": "2 crisp, persuasive paragraphs tailored specifically to this applicant",
      "bullets": ["optional 2-4 concrete verified highlights"]
    }
  ],
  "calloutHighlight": "1 memorable closing statement summarizing scholarship fit and post-study impact"
}
Provide exactly 4 journeySteps and 4 rich sections (Academic Foundation, Achievements & Leadership, Programme & Country Fit, Post-Study Vision & Impact).`;

        const ai = await callOpenClawJson(
          prompt,
          params.customerId,
          'You are an Oxford/Chevening/DAAD Admissions Advisor writing an authentic Statement of Purpose. Output ONLY valid JSON. Never fabricate degrees or scores.',
        );

        let sopOpts: ScholarshipSopOptions;
        if (ai && Array.isArray(ai.sections) && ai.sections.length >= 3) {
          sopOpts = {
            applicantName: ctx.applicantName,
            nationality: ctx.nationality,
            email: ctx.email,
            phone: ctx.phone,
            studyLevel: ctx.studyLevel,
            fieldOfStudy: ctx.fieldOfStudy,
            targetCountry: ctx.targetCountry,
            academicStanding: String(ai.academicStanding || ctx.academicStanding || 'Strong Standing').slice(0, 38),
            currentInstitution: ctx.currentInstitution,
            headline: String(ai.headline || `Applicant for ${ctx.studyLevel} in ${ctx.fieldOfStudy} (${ctx.targetCountry})`),
            journeySteps: Array.isArray(ai.journeySteps)
              ? ai.journeySteps.slice(0, 4).map((s: any) => ({
                  title: String(s?.title || 'Milestone'),
                  subtitle: String(s?.subtitle || ''),
                }))
              : undefined,
            sections: ai.sections.slice(0, 5).map((s: any, idx: number) => ({
              title: String(s?.title || `${idx + 1}. Academic Statement`),
              body: String(s?.body || ''),
              bullets: Array.isArray(s?.bullets) ? s.bullets.map(String).filter(Boolean).slice(0, 5) : undefined,
            })),
            calloutHighlight: ai.calloutHighlight ? String(ai.calloutHighlight) : undefined,
          };
        } else {
          sopOpts = buildFallbackScholarshipSop(ctx);
        }

        sop = await documentGeneratorService.generateScholarshipSopPdf(sopOpts);
        persistEduDoc('MOTIVATION_LETTER', 'Statement of Purpose / Motivation Letter', sop);
      })(),
    );
  }

  if (params.generateAcademicCv) {
    tasks.push(
      (async () => {
        const cvOpts = await generateStructuredCvOptionsWithAI(
          {
            candidateName: ctx.applicantName,
            targetRole: `${ctx.studyLevel} Candidate — ${ctx.fieldOfStudy}`,
            email: ctx.email,
            phone: ctx.phone,
            location: ctx.nationality || ctx.targetCountry,
            notes: [ctx.notes, ctx.uploadedTranscriptText, ctx.uploadedCvText].filter(Boolean).join('\n\n'),
          },
          params.customerId,
          true,
        );
        academicCv = await documentGeneratorService.generateCvPdf(cvOpts);
        persistEduDoc('CV', 'Academic CV', academicCv);
      })(),
    );
  }

  await Promise.all(tasks);
  return { sop, academicCv, usedUploadedTranscript };
}

export function extractPublicUrlsForCv(text: string): string[] {
  if (!text) return [];
  const matches = [
    ...text.matchAll(
      /(?:^|[\s(,;:])((?:https?:\/\/|www\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s),;\]]*)?|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:digital|dev|io|tech|ai|co\.za|com|org|net)(?:\/[^\s),;\]]*)?)/gi,
    ),
  ];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const m of matches) {
    const raw = (m[1] || '').replace(/[.,;:!?]+$/, '').trim();
    if (!raw || raw.includes('@')) continue;
    const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const parsed = new URL(normalized);
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host.startsWith('127.') ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        host.startsWith('169.254.') ||
        /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
        /com[a-z]+\./i.test(host)
      ) {
        continue;
      }
      if (!seen.has(parsed.origin + parsed.pathname)) {
        seen.add(parsed.origin + parsed.pathname);
        urls.push(parsed.toString());
        if (urls.length >= 3) break;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return urls;
}

async function fetchWebsiteSummariesForCv(urls: string[]): Promise<string> {
  if (urls.length === 0 || process.env.NODE_ENV === 'test' || process.env.VITEST) {
    return '';
  }
  const results = await Promise.all(
    urls.slice(0, 3).map(async (url) => {
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'NexoraAI-CV-Builder/1.0' },
          signal: AbortSignal.timeout(4500),
        });
        if (!res.ok) return null;
        const html = await res.text();
        const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim() || '';
        const metaDesc =
          html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1]?.trim() ||
          html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i)?.[1]?.trim() ||
          '';
        const bodyText = html
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 1200);
        if (!title && !metaDesc && !bodyText) return null;
        return `- URL: ${url}\n  Title: ${title || 'N/A'}\n  Description: ${metaDesc || 'N/A'}\n  Page Content: ${bodyText}`;
      } catch {
        return null;
      }
    }),
  );
  const valid = results.filter((r): r is string => Boolean(r));
  return valid.length > 0
    ? `\nLIVE WEBSITE CONTENT READ FROM CANDIDATE LINKS (use these real product/portfolio facts):\n${valid.join('\n')}\n`
    : '';
}

export async function generateStructuredCvOptionsWithAI(
  ctx: CandidateCvContextInput,
  customerId: string,
  isAcademic = false,
): Promise<CvPdfOptions> {
  const candidateUrls = extractPublicUrlsForCv(
    [ctx.latestEditInstruction, ctx.portfolioUrl, ctx.notes].filter(Boolean).join('\n'),
  );
  const websiteContentBlock = await fetchWebsiteSummariesForCv(candidateUrls);
  const combinedInstructions = `${ctx.latestEditInstruction || ''} ${ctx.notes || ''}`;
  const mentionsNexoraAsOwnProject =
    /\b(add|include|put|list|feature)\b.{0,35}\bnexora\b|\bnexora\b.{0,35}\b(as\s+(?:a|my)\s+project|project|portfolio|experience|worked\s+on|built|developed)\b/i.test(
      combinedInstructions,
    );
  const nexoraReferenceBlock = mentionsNexoraAsOwnProject
    ? `\nVERIFIED NEXORA AI PROJECT REFERENCE (use ONLY if the candidate asked to include Nexora AI as their project — keep it strictly separate from PlayMyJam or other apps):
- Project Name: Nexora AI (https://nexora.empirelabs.digital)
- What it is: Autonomous multi-agent AI workforce platform for end-to-end job applications, ATS-optimized CV synthesis, international visa/relocation dossiers, scholarship applications, and B2B lead discovery & outreach.
- Key Features: Meta WhatsApp Cloud API + React/TypeScript web portal parity, multi-agent orchestration (Job, Visa, Education, Business Growth, and Live AI Video Sales/Interview Rooms), automated browser/form submission (Playwright/Puppeteer), email deliverability & bounce refund protection, and Firestore/PostgreSQL persistence.
- Tech Stack: TypeScript, Node.js, Express, React, OpenClaw / Gemini AI, Playwright, Puppeteer, Firebase/Firestore, WhatsApp Cloud API.\n`
    : '';

  const prevState = ctx.previousCvState || null;
  ctx.requestedPages =
    ctx.requestedPages || (ctx.uploadedCvText?.trim() ? 2 : prevState?.requestedPages);
  const previousCvJsonBlock = prevState
    ? `\nCURRENT STRUCTURED CV JSON (SOURCE OF TRUTH — PRESERVE ALL UNCHANGED FIELDS & APPLY ONLY THE REQUESTED CHANGES):\n${JSON.stringify(prevState, null, 2).slice(0, 6500)}\n`
    : '';

  const effectiveHintName = ctx.explicitNameFound
    ? ctx.candidateName
    : prevState?.candidateName || ctx.candidateName;

  const prompt = `Create or update a crisp, ATS-optimized ${isAcademic ? 'Academic CV' : 'Executive CV / Resume'} JSON.
STRICT INTEGRITY RULE: Use ONLY real employers, roles, projects, education, dates, contact details, personal info, and skills from the candidate's current CV, existing uploaded CV, or conversation below. NEVER invent fake companies, degrees, employment dates, phone numbers, or addresses!
When redesigning a supplied CV, preserve all of its factual sections and details, including every personal project. Keep all prior verified content unless the user explicitly asks to remove it. Expand with specific detail from the source; never invent facts or compress the CV into a short summary.

CANDIDATE PROFILE HINTS (use as fallback only — ALWAYS override with LATEST USER EDIT REQUEST or verified CV details):
- Name Hint: ${effectiveHintName}${ctx.explicitNameFound ? ' (EXPLICITLY REQUESTED BY USER — MUST USE THIS EXACT NAME)' : ' (fallback only — if LATEST USER EDIT REQUEST or CV specifies a different full name, use THAT instead of a WhatsApp nickname)'}
- Target Role Hint: ${prevState?.targetRole || ctx.targetRole}
- Location Hint: ${prevState?.location || ctx.location || 'Remote / International'}
- Address Hint: ${ctx.address || prevState?.address || ''}
- Email Hint: ${ctx.email || prevState?.email || ''}
- Phone Hint: ${ctx.phone || prevState?.phone || ''}
- Portfolio / LinkedIn Hint: ${ctx.portfolioUrl || prevState?.portfolioUrl || ''}
${previousCvJsonBlock}${ctx.uploadedCvText ? `\nEXISTING CV TEXT (SOURCE REFERENCE — extract and preserve EVERY work role, personal project, qualification, and contact detail. Include every personal project in the output even if there are many):\n${ctx.uploadedCvText.slice(0, 24000)}` : ''}
${ctx.latestEditInstruction ? `\nLATEST USER EDIT REQUEST (HIGHEST PRIORITY — MUST BE APPLIED IN THIS VERSION):\n${ctx.latestEditInstruction.slice(0, 2500)}\n` : ''}${websiteContentBlock}${nexoraReferenceBlock}
\nBACKGROUND, PROJECTS & USER EDIT INSTRUCTIONS (MUST INCLUDE ALL REQUESTED EDITS, CONTACT INFO, PROJECTS, NAME, AND DEPTH):\n${ctx.notes || 'Not provided'}

CRITICAL RULES:
- CANDIDATE NAME: If LATEST USER EDIT REQUEST changes or states the candidate's name (e.g. "change my name from Micky to Lameck Ndhlovu", "my name is Lameck Ndhlovu"), set "candidateName" to that exact requested name! Otherwise preserve the full name from CURRENT STRUCTURED CV JSON / EXISTING CV TEXT and NEVER revert a full name back to a nickname like "Micky".
- CONTACT & PERSONAL DETAILS: Extract and preserve EVERY real address, phone number, email, location, portfolio/GitHub/LinkedIn URL, and personal detail (e.g. Address, Nationality, Availability, Languages, Driver's License, Work Authorization) provided in LATEST USER EDIT REQUEST, BACKGROUND, CURRENT STRUCTURED CV JSON, or EXISTING CV TEXT. Put the street/city address in "address", phone in "phone", email in "email", portfolio/LinkedIn in "portfolioUrl", and any additional personal info items as { "label", "value" } pairs in "personalDetails".
- APPLY EVERY REQUESTED EDIT: You MUST execute everything in LATEST USER EDIT REQUEST above while preserving all other unchanged sections from CURRENT STRUCTURED CV JSON:
  - If the user asks to REMOVE/DELETE any project, employer, or item (e.g. "Remove beMyPlus and valid from my project"), completely OMIT it from both "projects" and "experienceItems".
  - If the user says something is a "personal project, not professional work" (e.g. "PlayMyJam is my personal project not my professional work"), REMOVE it from "experienceItems" and place it ONLY in "projects" marked as a Personal Project / Creator.
  - If the user asks to add Nexora AI as a project and describe its features, add "Nexora AI" as its own standalone project entry in "projects" using the verified Nexora AI platform features (do NOT mash it into PlayMyJam or music/social commerce).
- WORK EXPERIENCE vs KEY PROJECTS MUST BE SEPARATE SECTIONS: Put formal employment/company roles in "experienceItems", and put software products, platforms, and portfolio builds (such as Nexora AI, MrDocs, PlayMyJam, etc.) in "projects" with structured highlights, tech stack, and URL. Never omit requested projects!
- TARGET PAGE COUNT: ${(ctx.requestedPages || prevState?.requestedPages) ? `Aim for ${ctx.requestedPages || prevState?.requestedPages} full page(s)` : 'Use 1 page for a concise CV, or up to 2 pages when the verified experience and qualifications need the space'}. When the user requests 2 or more pages, use the available verified detail to fill that target with relevant role achievements, education, projects, and skills; never pad with repetition or invented facts. For 3 pages, include the additional verified detail needed to make the third page useful. Keep bullets crisp and high-impact.

Return STRICT JSON ONLY:
{
  "candidateName": "exact full candidate name honoring any requested name change",
  "targetRole": "clear professional headline",
  "email": "verified email address or empty string",
  "phone": "verified phone number or empty string",
  "location": "city/country or Remote",
  "address": "full physical/residential address if provided, else empty string",
  "portfolioUrl": "portfolio / LinkedIn / GitHub URL if provided, else empty string",
  "personalDetails": [
    { "label": "e.g. Address / Nationality / Availability / LinkedIn / Driver's License", "value": "verified value" }
  ],
  "summary": "3-sentence impactful professional summary tailored to targetRole",
  "skills": ["8 to 18 concrete verified skills"],
  "experienceItems": [
    {
      "role": "Job Title",
      "company": "Company or Organization",
      "period": "e.g. 2022 – Present",
      "highlights": ["4-5 measurable action-verb bullet points"]
    }
  ],
  "projects": [
    {
      "name": "Project Name",
      "role": "Lead Developer / Creator (optional)",
      "url": "https://... (optional)",
      "description": "1-2 sentence executive overview of the product/problem solved",
      "tech": "Key tools/stack",
      "highlights": ["2-4 concrete technical/architecture & impact bullet points"]
    }
  ],
  "educationItems": [
    {
      "qualification": "Degree / Diploma",
      "institution": "University / College",
      "year": "Year or status"
    }
  ],
  "certifications": ["optional verified certifications or honours"]
}`;

  const ai = await callOpenClawJson(
    prompt,
    customerId,
    `You are an Executive International Recruiter & ATS Resume Specialist across ALL professions (Healthcare, Nursing, Caregiving, Teaching, Skilled Trades, Hospitality, Finance, and Technology). Build a clean, honest, high-impact ${isAcademic ? 'Academic CV' : 'CV'} JSON strictly from verified candidate facts. Output ONLY valid JSON.`,
  );

  const sector = classifyOccupationSector(ctx.targetRole, ctx.notes);
  const sectorFallbackSkills: Record<string, string[]> = {
    HEALTHCARE_NURSING: ['Patient Assessment & Care Planning', 'Medication Administration', 'Infection Control & Safeguarding', 'Clinical Documentation', 'Emergency & ICU Triage', 'Multidisciplinary Team Collaboration'],
    CAREGIVING: ['Elderly & Dementia Care', 'Personal Care & Daily Living Support', 'Safeguarding & Infection Control', 'Manual Handling & Mobility Assistance', 'Medication Prompting', 'Compassionate Communication'],
    TEACHING_EDUCATION: ['Curriculum Planning & Assessment', 'Classroom Management', 'Differentiated Instruction', 'Student Safeguarding & Welfare', 'Exam Preparation & Reporting', 'Parent & Stakeholder Engagement'],
    TRADES_HOSPITALITY: ['Preventative Maintenance & Diagnostics', 'Workplace Health & Safety (OHS)', 'Quality Assurance & Compliance', 'Tools & Equipment Operation', 'Team Coordination', 'Customer Service'],
    BUSINESS_FINANCE: ['Financial Reporting & Compliance', 'Stakeholder Management', 'Operational Analysis', 'Project Coordination', 'Risk Management', 'Strategic Planning'],
    TECH_ENGINEERING: ['TypeScript', 'Node.js', 'React', 'SQL', 'Cloud Architecture', 'Agile Delivery'],
    GENERAL: ['Communication & Collaboration', 'Problem Solving', 'Quality & Compliance', 'Time Management', 'Stakeholder Coordination', 'Continuous Improvement'],
  };

  const cleanField = (val: unknown): string | undefined => {
    if (typeof val !== 'string') return undefined;
    const t = val.trim();
    if (!t || /^(?:n\/a|none|not provided|unknown|null|undefined)$/i.test(t)) return undefined;
    return t;
  };
  const cleanEmailField = (val: unknown): string | undefined => {
    const t = cleanField(val);
    if (!t) return undefined;
    return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}$/.test(t) ? t : undefined;
  };
  const cleanUrlField = (val: unknown): string | undefined => {
    const t = cleanField(val);
    if (!t || /digitalcom|com[a-z]+\./i.test(t)) return undefined;
    return t;
  };
  const resolvedRequestedPages = ctx.requestedPages || prevState?.requestedPages;

  if (ai && typeof ai.summary === 'string' && Array.isArray(ai.experienceItems) && ai.experienceItems.length > 0) {
    const aiProjects: NonNullable<CvPdfOptions['projects']> = Array.isArray(ai.projects)
      ? ai.projects
          .filter((p: any) => p?.name && p?.description)
          .map((p: any) => ({
            name: String(p.name),
            role: p.role ? String(p.role) : undefined,
            url: p.url ? String(p.url) : undefined,
            description: String(p.description),
            tech: p.tech ? String(p.tech) : undefined,
            highlights: Array.isArray(p.highlights)
              ? p.highlights.map(String).filter(Boolean).slice(0, 4)
              : undefined,
          }))
      : [];
    const editText = `${ctx.latestEditInstruction || ''}\n${ctx.notes || ''}`;
    const removeAllProjects = /\b(?:remove|delete|omit|exclude)\s+(?:all|every)\s+(?:personal\s+)?projects\b/i.test(editText);
    const preservedProjects = removeAllProjects
      ? []
      : (prevState?.projects || []).filter((project) => {
          const escapedName = project.name.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&');
          return !new RegExp(`\\b(?:remove|delete|omit|exclude|take out)\\b[\\s\\S]{0,100}\\b${escapedName}\\b`, 'i').test(editText);
        });
    const resolvedProjects = [...aiProjects];
    for (const project of preservedProjects) {
      if (!resolvedProjects.some((candidate) => candidate.name.trim().toLowerCase() === project.name.trim().toLowerCase())) {
        resolvedProjects.push(project);
      }
    }
    const aiCandidateName = cleanField(ai.candidateName);
    const resolvedName = ctx.explicitNameFound
      ? ctx.candidateName
      : aiCandidateName || prevState?.candidateName || ctx.candidateName;
    const aiPersonalDetails = Array.isArray(ai.personalDetails)
      ? ai.personalDetails
          .filter((d: any) => cleanField(d?.label) && cleanField(d?.value))
          .slice(0, 8)
          .map((d: any) => ({ label: String(d.label).trim(), value: String(d.value).trim() }))
      : undefined;

    return {
      candidateName: resolvedName,
      targetRole: cleanField(ai.targetRole) || prevState?.targetRole || ctx.targetRole,
      email: cleanEmailField(ai.email) || ctx.email || prevState?.email,
      phone: cleanField(ai.phone) || ctx.phone || prevState?.phone,
      location: cleanField(ai.location) || prevState?.location || ctx.location,
      address: cleanField(ai.address) || ctx.address || prevState?.address,
      portfolioUrl: cleanUrlField(ai.portfolioUrl) || ctx.portfolioUrl || prevState?.portfolioUrl,
      personalDetails:
        aiPersonalDetails && aiPersonalDetails.length > 0
          ? aiPersonalDetails
          : prevState?.personalDetails,
      summary: String(ai.summary).trim(),
      skills: Array.isArray(ai.skills) && ai.skills.length > 0
        ? ai.skills.map(String).filter(Boolean).slice(0, 18)
        : (sectorFallbackSkills[sector] || sectorFallbackSkills.GENERAL!),
      experienceItems: ai.experienceItems.slice(0, 5).map((e: any) => ({
        role: String(e?.role || ctx.targetRole),
        company: String(e?.company || 'Verified Experience'),
        period: e?.period ? String(e.period) : undefined,
        highlights: Array.isArray(e?.highlights) && e.highlights.length > 0
          ? e.highlights.map(String).filter(Boolean).slice(0, 5)
          : ['Delivered measurable project outcomes aligned with organizational goals.'],
      })),
      projects: resolvedProjects,
      educationItems:
        Array.isArray(ai.educationItems) && ai.educationItems.length > 0
          ? ai.educationItems.slice(0, 4).map((ed: any) => ({
              qualification: String(ed?.qualification || 'Degree / Qualification'),
              institution: String(ed?.institution || ''),
              year: ed?.year ? String(ed.year) : undefined,
            }))
          : [{ qualification: 'Verified Academic Qualification', institution: 'Accredited Institution' }],
      certifications: Array.isArray(ai.certifications)
        ? ai.certifications.map(String).filter(Boolean).slice(0, 6)
        : undefined,
      isAcademic,
      requestedPages: resolvedRequestedPages,
    };
  }

  // If AI call failed/timed out (or test mode) but we already have a verified previous CV JSON state,
  // NEVER wipe out the user's real CV with placeholder text — preserve it and apply parsed edits!
  if (prevState) {
    return {
      ...prevState,
      candidateName: ctx.explicitNameFound ? ctx.candidateName : prevState.candidateName || ctx.candidateName,
      email: ctx.email || prevState.email,
      phone: ctx.phone || prevState.phone,
      location: ctx.location && ctx.location !== 'South Africa / Remote' ? ctx.location : prevState.location || ctx.location,
      address: ctx.address || prevState.address,
      portfolioUrl: ctx.portfolioUrl || prevState.portfolioUrl,
      isAcademic,
      requestedPages: resolvedRequestedPages,
    };
  }

  // Deterministic clean fallback grounded in provided notes (sector-aware!)
  const universalSkills = [
    'Patient Care', 'ICU', 'Emergency Care', 'Wound Care', 'Medication Administration', 'Infection Control', 'SANC', 'NMC', 'BLS', 'ACLS', 'Triage',
    'Elderly Care', 'Dementia Care', 'Safeguarding', 'First Aid', 'Manual Handling', 'Palliative Care', 'Home Care', 'Care Planning',
    'Curriculum Development', 'Classroom Management', 'Cambridge IGCSE', 'IB Curriculum', 'STEM Teaching', 'Lesson Planning', 'Special Educational Needs', 'SACE', 'QTS', 'TEFL',
    'Electrical Diagnostics', 'HVAC', 'Welding', 'Plumbing', 'OHS Compliance', 'Preventative Maintenance', 'Culinary Arts', 'Food Safety', 'HACCP',
    'TypeScript', 'JavaScript', 'React', 'React Native', 'Node.js', 'Next.js',
    'Python', 'PostgreSQL', 'AWS', 'Docker', 'Kubernetes', 'REST APIs',
    'Machine Learning', 'Data Science', 'SQL', 'Git', 'Cloud Architecture',
  ].filter((s) => new RegExp(`\\b${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(`${ctx.notes || ''} ${ctx.uploadedCvText || ''}`));

  return {
    candidateName: ctx.candidateName,
    targetRole: ctx.targetRole,
    email: ctx.email,
    phone: ctx.phone,
    location: ctx.location,
    portfolioUrl: ctx.portfolioUrl,
    summary:
      ctx.notes && ctx.notes.length >= 60
        ? ctx.notes.replace(/\s+/g, ' ').slice(0, 420)
        : `Dedicated ${ctx.targetRole} focused on delivering high standards of service, regulatory compliance, and measurable outcomes.`,
    skills: universalSkills.length >= 3 ? universalSkills.slice(0, 14) : (sectorFallbackSkills[sector] || sectorFallbackSkills.GENERAL!),
    experienceItems: [
      {
        role: ctx.targetRole,
        company: 'Professional Experience (Verified Profile)',
        highlights: [
          `Delivered consistent, high-standard execution aligned with ${ctx.targetRole} responsibilities.`,
          'Collaborated across multidisciplinary teams to maintain safety, quality, and strong outcomes.',
        ],
      },
    ],
    educationItems: [
      {
        qualification: isAcademic ? 'Honours / Undergraduate Degree' : 'Verified Professional / Higher Education Qualification',
        institution: 'Accredited Institution',
      },
    ],
    isAcademic,
    requestedPages: ctx.requestedPages,
  };
}

function getCvStateFilePath(userUid: string): string {
  const safeUid = (userUid || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return path.resolve(
    process.cwd(),
    'node_modules',
    '.cache',
    'nexora-documents',
    `cv_state_${safeUid}.json`,
  );
}

export async function loadLatestCvState(
  userUid: string,
): Promise<{ options: CvPdfOptions; savedAt: string; sourceCvText?: string } | null> {
  try {
    const raw = await fs.readFile(getCvStateFilePath(userUid), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed?.options && typeof parsed.options.candidateName === 'string') {
      return {
        options: parsed.options as CvPdfOptions,
        savedAt: String(parsed.savedAt || ''),
        sourceCvText: typeof parsed.sourceCvText === 'string' ? parsed.sourceCvText : undefined,
      };
    }
  } catch {
    // no persisted state yet
  }
  return null;
}

export async function saveLatestCvState(
  userUid: string,
  options: CvPdfOptions,
  sourceCvText?: string,
): Promise<void> {
  try {
    const statePath = getCvStateFilePath(userUid);
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(
      statePath,
      JSON.stringify({ savedAt: new Date().toISOString(), options, sourceCvText }, null, 2),
      'utf8',
    );
  } catch (err) {
    logger.warn({ err }, 'Failed to save structured CV JSON state');
  }
}

export async function buildRecruitmentCvPackage(params: {
  customerId: string;
  userUid: string;
  context: CandidateCvContextInput;
}): Promise<GeneratedDocumentResult> {
  let enrichedContext = params.context;
  const cached = await loadLatestCvState(params.userUid);
  // A newly uploaded external CV starts a new source of truth; otherwise retain
  // the original uploaded text even after generated PDFs replace the vault entry.
  const currentDoc = platformStore
    .getState()
    .supportingDocuments.find(
      (d) =>
        (d.userUid === params.userUid || d.userUid === params.customerId) &&
        d.docType === 'CV',
    );
  const isExternalNewerUpload = Boolean(
    currentDoc &&
      !/^[a-z0-9_]+_(?:academic_)?cv_\d{13}\.pdf$/i.test(currentDoc.storedFileName || '') &&
      cached?.savedAt &&
      new Date(currentDoc.createdAt).getTime() > new Date(cached.savedAt).getTime(),
  );
  if (!enrichedContext.previousCvState && cached && !isExternalNewerUpload) {
    enrichedContext = { ...enrichedContext, previousCvState: cached.options };
  }
  const sourceCvText = !isExternalNewerUpload
    ? cached?.sourceCvText || enrichedContext.uploadedCvText
    : enrichedContext.uploadedCvText;
  const cvTextParts = [sourceCvText, enrichedContext.uploadedCvText]
    .map((text) => text?.trim())
    .filter((text, index, all): text is string => Boolean(text) && all.indexOf(text) === index);
  enrichedContext = {
    ...enrichedContext,
    uploadedCvText: cvTextParts.join('\n\n--- Latest CV version ---\n\n').slice(0, 30000) || undefined,
  };

  const cvOpts = await generateStructuredCvOptionsWithAI(enrichedContext, params.customerId, false);
  const cvPdf = await documentGeneratorService.generateCvPdf(cvOpts);
  await saveLatestCvState(params.userUid, cvOpts, sourceCvText);

  try {
    const state = platformStore.getState();
    state.supportingDocuments = state.supportingDocuments.filter(
      (d) =>
        !(
          d.userUid === params.userUid &&
          d.agentType === 'JOB_AGENT' &&
          d.docType === 'CV'
        ),
    );
    state.supportingDocuments.unshift({
      id: `sdoc-${crypto.randomUUID().slice(0, 10)}`,
      userUid: params.userUid,
      agentType: 'JOB_AGENT',
      docType: 'CV',
      label: 'CV / Resume',
      fileName: cvPdf.fileName,
      storedFileName: cvPdf.fileName,
      mimeType: 'application/pdf',
      fileSizeBytes: cvPdf.fileSizeBytes,
      downloadUrl: cvPdf.downloadUrl,
      createdAt: new Date().toISOString(),
    });
    platformStore.save();
  } catch (err) {
    logger.warn({ err }, 'Failed to persist generated CV PDF to platformStore');
  }

  return cvPdf;
}
