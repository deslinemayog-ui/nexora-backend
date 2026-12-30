import fs from 'fs/promises';
import path from 'path';
import pdfParse from 'pdf-parse';
import { ActionCategory, AgentType, CustomerProfile, Project, Task } from '../database/types';
import { env } from '../config/env';
import { isLikelyNonEnglish, OpenClawService } from '../openclaw/openclaw.service';
import { ExecuteAgentTurnOutput } from '../openclaw/openclaw.types';
import { autonomousWorkerService } from '../tools/autonomous-worker.service';
import { autopilotService } from '../tools/autopilot.service';
import { documentGeneratorService, type GeneratedDocumentResult } from '../tools/document-generator.service';
import {
  buildInvestorDocumentPackage,
  parseStartupContextFromMessages,
} from '../tools/investor-documents.service';
import {
  buildRecruitmentCvPackage,
  buildScholarshipDocumentPackage,
  parseCandidateContextFromMessages,
  parseScholarshipContextFromMessages,
} from '../tools/scholarship-and-cv-documents.service';
import {
  buildRelocationDocumentPackage,
  parseRelocationContextFromMessages,
} from '../tools/relocation-documents.service';
import { formatWhatsAppFileName } from '../channels/whatsapp/whatsapp.formatter';
import { callOpenClawJson } from '../tools/cv-ai-matcher.service';
import { fetchHtmlQuick, jobSearchApiService, stripHtml } from '../tools/job-search-api.service';
import { platformStore } from '../modules/platform/platform.store';
import { downloadFromFirebaseStorage } from '../tools/firebase-storage.service';
import { logger } from '../utils/logger';

async function detectMultilingualJobPreviewIntent(
  msgRaw: string,
  customerId: string,
): Promise<{
  wantsJobPreview: boolean;
  role?: string;
  country?: string;
  detectedLanguage?: string;
} | null> {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return null;

  const prompt = `Analyze this user message (which may be in Shona/chiShona, isiZulu, isiXhosa, Ndebele, Sesotho, Setswana, Swahili, Afrikaans, French, Portuguese, Spanish, Arabic, Hindi, English, or mixed code-switching).
Distinguish carefully between Zimbabwean/Mozambican Shona (e.g. "nditsvagirewo", "basa", "mabasa", "reku", "ndipe", "tione", "aripo", "mhoro", "makadii") and South African isiZulu/isiXhosa ("ngifuna", "umsebenzi", "imisebenzi", "sawubona", "molo").

Tasks:
1. Identify the user's exact spoken/written language in "detectedLanguage" (for example: "Shona (chiShona)", "isiZulu", "isiXhosa", "Sesotho", "Swahili", "French", "Portuguese", "English").
2. Set "wantsJobPreview": true ONLY if the user is asking to find, search, or view available job openings. If true, set "role" to a clean English job title (e.g. "Truck Driver", "Web Developer", "General Cleaner") and "country" if mentioned (or "").

Return JSON ONLY:
{"wantsJobPreview": true, "role": "English Job Title", "country": "", "detectedLanguage": "Shona (chiShona)"}

User message: """${msgRaw}"""`;

  const geminiKey = (process.env.GEMINI_LIVE_API_KEY || process.env.GEMINI_API_KEY || '').trim();
  if (geminiKey && isLikelyNonEnglish(msgRaw)) {
    for (const model of ['gemini-3.5-flash-lite', 'gemini-3.5-flash']) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                temperature: 0.1,
                maxOutputTokens: 256,
                responseMimeType: 'application/json',
              },
            }),
            signal: AbortSignal.timeout(6000),
          },
        );
        if (!res.ok) continue;
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const rawText = (json.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
        if (rawText) {
          const parsed = JSON.parse(rawText.replace(/```(?:json)?|```/gi, '').trim());
          if (parsed && typeof parsed === 'object') {
            return {
              wantsJobPreview: Boolean(parsed.wantsJobPreview),
              role: typeof parsed.role === 'string' ? parsed.role.trim() : undefined,
              country: typeof parsed.country === 'string' ? parsed.country.trim() : undefined,
              detectedLanguage:
                typeof parsed.detectedLanguage === 'string' ? parsed.detectedLanguage.trim() : undefined,
            };
          }
        }
      } catch {
        // try next fast model or OpenClaw fallback
      }
    }
  }

  const parsed = await callOpenClawJson(prompt, customerId);
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    wantsJobPreview: Boolean(parsed.wantsJobPreview),
    role: typeof parsed.role === 'string' ? parsed.role.trim() : undefined,
    country: typeof parsed.country === 'string' ? parsed.country.trim() : undefined,
    detectedLanguage:
      typeof parsed.detectedLanguage === 'string' ? parsed.detectedLanguage.trim() : undefined,
  };
}

export interface PlannedTaskTemplate {
  stepOrder: number;
  title: string;
  description: string;
  assignedSpecialist: AgentType;
  requiresApproval?: boolean;
  actionCategory?: ActionCategory;
}

export interface AgentExecutionContext {
  customerId: string;
  sessionKey: string;
  userMessage: string;
  profile: CustomerProfile;
  memoryContext: string;
  conversationContext: Array<{ role: 'user' | 'assistant'; content: string }>;
  activeProject?: Project;
  activeTask?: Task;
  maxSubmissions?: number;
  deepThink?: boolean;
  whatsappReceiptHandledByResponse?: boolean;
  suppressRunReceipt?: boolean;
}

export interface ISpecialistAgent {
  readonly agentType: AgentType;
  readonly name: string;
  readonly openclawAgentId: string;
  readonly description: string;
  readonly allowedTools: string[];
  readonly restrictedActions: ActionCategory[];

  buildSystemInstructions(context: AgentExecutionContext, autonomousContext?: string): string;
  buildProjectTaskPlan(objective: string, targetCountry?: string): PlannedTaskTemplate[];
  execute(
    openclawService: OpenClawService,
    context: AgentExecutionContext,
  ): Promise<ExecuteAgentTurnOutput>;
}

// Stores the most recently compiled Deliverable Markdown & reviewed PDF per session
const latestDraftedDocBySession = new Map<string, string>();
const latestReviewedPdfBySession = new Map<string, GeneratedDocumentResult>();

export const CV_EDIT_OR_REGEN_INTENT_RE =
  /\b(?:regenerate|re-generate|recreate|rebuild|redesign|revamp|overhaul|rewrite|update|edit|change|modify|fix|polish|improve|expand|lengthen|shorten|redo|re-do|didn'?t\s+add|forgot\s+to\s+add|missed|missing|include|should\s+include|personal\s+project|not\s+(?:my\s+)?professional\s+work|my\s+(?:full\s+)?name\s+is|my\s+address\s+is|2\s*-?\s*page|two\s*-?\s*page|montserrat|font\s+is|looks\s+weak)\b|\b(?:add|remove|delete|drop|exclude|omit|move|put|insert)\b[^\n]{0,65}\b(?:qualification|qualifications|degree|diploma|certificate|certification|certifications|project|projects|skill|skills|experience|work|role|job|section|summary|portfolio|education|award|honour|detail|details|address|contact|contacts|phone|mobile|number|email|personal|info|information|location|linkedin|github|name|cv|resume)\b|\b(?:where\s+is|show\s+me|send\s+me|resend|re-send|attach|give\s+me)\b[^\n]{0,30}\b(?:the\s+|my\s+)?(?:cv|resume|pdf)\b/i;

export abstract class BaseSpecialistAgent implements ISpecialistAgent {
  public abstract readonly agentType: AgentType;
  public abstract readonly name: string;
  public abstract readonly openclawAgentId: string;
  public abstract readonly description: string;
  public abstract readonly allowedTools: string[];
  public abstract readonly restrictedActions: ActionCategory[];

  public abstract buildDomainRules(): string[];
  public abstract buildProjectTaskPlan(
    objective: string,
    targetCountry?: string,
  ): PlannedTaskTemplate[];

  public buildSystemInstructions(
    context: AgentExecutionContext,
    autonomousContext?: string,
  ): string {
    const profileSummary = [
      context.profile.fullName ? `Name: ${context.profile.fullName}` : null,
      context.profile.currentOccupation
        ? `Occupation: ${context.profile.currentOccupation}`
        : null,
      context.profile.yearsOfExperience !== null
        ? `Years of Experience: ${context.profile.yearsOfExperience}`
        : null,
      context.profile.skills.length > 0
        ? `Skills: ${context.profile.skills.join(', ')}`
        : null,
      context.profile.targetCountries.length > 0
        ? `Target Countries: ${context.profile.targetCountries.join(', ')}`
        : null,
    ]
      .filter(Boolean)
      .join(' | ');

    const activeProjectBlock = context.activeProject
      ? `Active Project: "${context.activeProject.title}" (Status: ${context.activeProject.status})`
      : 'No active project currently bound.';

    const activeTaskBlock = context.activeTask
      ? `Current Task Step #${context.activeTask.stepOrder}: "${context.activeTask.title}"`
      : '';

    const isPendingReview = this.needsReviewBeforeSubmit(context.userMessage, context);

    const deliverableGuidanceByAgent: Record<string, { label: string; requiredFields: string; template: string }> = {
      [AgentType.JOB_AGENT]: {
        label: 'CV / Resume',
        requiredFields:
          'Full Name, Email Address, Phone Number, Target Role, Target Location/Country, Work Experience, Technical Skills, and Education',
        template:
          '`# 📄 CURRICULUM VITAE — <Exact Candidate Name From Form/Profile>`, `## 🎯 Target Role`, `## 📍 Location & Availability`, `## 📞 Contact`, `## 👤 Professional Summary` (4-sentence executive summary highlighting impact, scale, and years of experience), `## 🛠️ Core Technical Skills` (richly categorized comma-separated technical skills), `## 💼 Work Experience` with `### <Company> — <Role>` and `**<Dates>**` followed by 4–6 detailed, quantified, achievement-oriented bullet points for EVERY company mentioned (never collapse employers into one generic entry), and `## 🎓 Education`',
      },
      [AgentType.VISA_AGENT]: {
        label: 'Relocation & Visa Pathway Dossier',
        requiredFields:
          'Full Name, Email/Contact, Occupation/Qualifications, and Target Destination (or Global/Open Relocation Goal). Do NOT block submission waiting for optional family details or exact timeline if the user already uploaded a Relocation/CV PDF or Supporting Documents (Passport/CV).',
        template:
          '`# 🌍 RELOCATION & VISA PATHWAY DOSSIER — <Name>`, `## 🎯 Target Destination & Visa Route`, `## 👤 Applicant Profile & Eligibility`, `## 💼 Professional & Academic Credentials`, `## 📋 Recommended Visa Pathways & Requirements`, `## 🗓️ Step-by-Step Relocation Timeline`, and `## 📑 Supporting Documents Checklist`',
      },
      [AgentType.INVESTOR_AGENT]: {
        label: 'Investor Pitch & Business Memorandum',
        requiredFields:
          'Founder Name, Email Address, Phone Number, Startup/Company Name, Industry/Sector, Problem & Solution, Traction/Stage, and Target Funding Amount & Use of Funds',
        template:
          '`# 🚀 INVESTOR PITCH & BUSINESS MEMORANDUM — <Company Name>`, `## 🎯 Executive Summary & Funding Ask`, `## 💡 Problem & Solution`, `## 📈 Market Opportunity & Traction`, `## 🛠️ Product & Competitive Advantage`, `## 👥 Founding Team`, and `## 💰 Financial Highlights & Use of Funds`',
      },
      [AgentType.EDUCATION_AGENT]: {
        label: 'Scholarship & Admissions Motivation Dossier',
        requiredFields:
          'Applicant Name, Email Address, Phone Number, Target Degree/Program, Target Countries/Universities, Academic Background/GPA, Achievements, and Career Goals',
        template:
          '`# 🎓 SCHOLARSHIP & ADMISSIONS DOSSIER — <Name>`, `## 🎯 Target Program & Countries`, `## 👤 Academic & Personal Profile`, `## 📝 Statement of Purpose / Motivation Letter`, `## 🏆 Academic Achievements & Leadership`, and `## 🌍 Career Impact & Goals`',
      },
    };

    const domainGuide = deliverableGuidanceByAgent[this.agentType] ?? deliverableGuidanceByAgent[AgentType.JOB_AGENT]!;

    const directiveBlock = isPendingReview
      ? [
          'REVIEW-BEFORE-SUBMIT DIRECTIVE (CRITICAL):',
          `- NEVER auto-apply, submit forms, or send emails to external recipients until the user has provided all required information, reviewed the drafted deliverable (${domainGuide.label}), and clicked Approve & Submit.`,
          `- Required info before submission can proceed: ${domainGuide.requiredFields}.`,
          `- If ANY of these details are missing, DO NOT dump a long bulleted questionnaire. Reply concisely in 1–2 friendly sentences asking the user to fill in the prerequisites form below (it will pre-fill any details already saved in their profile) or reply with the missing details. DO NOT tell the user to click Approve & Submit while details are still missing!`,
          `- As soon as you have all required details, immediately compile the complete, expanded, publication-grade deliverable in Markdown (${domainGuide.template}). Never fabricate employers, dates, traction metrics, or degrees, but expand professionally based on the user's stated facts.`,
          '- Only once the complete deliverable is presented above, ask the user to review everything and click **Approve & Submit** when ready.',
        ]
      : [
          'AUTONOMOUS EXECUTION DIRECTIVE (CRITICAL):',
          '- The user has reviewed and explicitly approved submission. Execute the task and use the live scraped web data, discovered portals, and submitted application receipts provided below.',
        ];

    const previousDocRef = latestDraftedDocBySession.get(context.sessionKey);
    const previousDocBlock = previousDocRef
      ? [
          'PREVIOUS COMPILED DELIVERABLE REFERENCE & PDF EDIT INSTRUCTIONS (CRITICAL):',
          '- The full content of the referenced PDF is provided right below.',
          '- DO NOT look for or try to open any .pdf file on disk, and NEVER say the PDF file is unavailable in the workspace.',
          `- Apply the user's requested edits directly to this reference document and output the COMPLETE, updated deliverable in Markdown (${domainGuide.template}).`,
          '- Nexora AI will automatically compile your updated Markdown output into the new PDF file.',
          '',
          previousDocRef,
        ].join('\n')
      : '';

    const deepThinkBlock = context.deepThink
      ? [
          'DEEP THINKING MODE (ENABLED):',
          '- Think carefully step-by-step before answering. Wrap your internal analysis (constraints, trade-offs, options, edge cases, and action plan) inside <thinking>...</thinking> tags.',
          '- Immediately after </thinking>, provide a clear, concise, actionable final response.',
        ].join('\n')
      : '';

    const resolvedUid =
      autonomousWorkerService.getSessionUserUid(context.customerId) || context.customerId;
    const supportingDocs = platformStore
      .getState()
      .supportingDocuments.filter(
        (d) =>
          d.userUid === resolvedUid ||
          d.userUid === context.customerId ||
          (context.sessionKey && context.sessionKey.includes(d.userUid)),
      );
    const supportingDocsBlock =
      supportingDocs.length > 0
        ? `User's Uploaded Supporting Documents (ALREADY ON FILE — DO NOT ask for these again):\n${supportingDocs
            .map((d) => `- ${d.docType}: ${d.label} (${d.fileName}) [${d.agentType}]`)
            .join('\n')}`
        : '';

    const uploadedCvDoc = supportingDocs.find((d) => d.docType === 'CV');
    const requestedAiRedesign =
      /\[(?:REDESIGN_WITH_AI|DRAFT_CV|DRAFT_RELOCATION_DOSSIER|DRAFT_SOP|DRAFT_ACADEMIC_CV|DRAFT_PITCH_DECK|DRAFT_BUSINESS_PLAN|UPDATE_INVESTOR_DOCUMENTS)\]/i.test(
        context.userMessage || '',
      ) ||
      /\b(?:redesign|rebuild|revamp|overhaul|upgrade|rewrite|recreate|polish|tailor|create\s+(?:a\s+)?new|draft\s+(?:a\s+)?new)\b[^\n]{0,45}\b(?:cv|resume|dossier|statement\s+of\s+purpose|sop|motivation\s+letter|pitch\s+deck|business\s+plan|document|pdf)\b/i.test(
        context.userMessage || '',
      );
    const cvRuleBlock = uploadedCvDoc
      ? requestedAiRedesign
        ? `USER EXPLICITLY REQUESTED AN AI REDESIGN OF THEIR SAVED DOCUMENT (${uploadedCvDoc.fileName}): Keep every real employer, role, date, metric, and qualification 100% factual (never fabricate), elevate layout/clarity/ATS keyword alignment, and output the COMPLETE publication-grade Markdown deliverable (${domainGuide.template}) so Nexora compiles their newly redesigned PDF!`
        : `USER ALREADY UPLOADED OWN CV (${uploadedCvDoc.fileName}): DO NOT draft, rewrite, or generate a new CV unless the user explicitly asks to redesign or tailor it. Use their uploaded CV as-is.`
      : '';

    const nativeLanguageBlock = [
      'NATIVE LANGUAGE & MULTILINGUAL DIRECTIVE (CRITICAL):',
      '- Automatically detect the language of the user’s latest message (including isiZulu, isiXhosa, Sesotho, Setswana, Sepedi, Xitsonga, Tshivenda, isiNdebele, Afrikaans, Shona, Swahili, French, Portuguese, Spanish, Arabic, Yoruba, Igbo, Hausa, Hindi, Nigerian Pidgin, German, or any other language).',
      '- Always reply warmly, clearly, and fluently in the EXACT SAME language the user used unless they explicitly ask you to switch languages.',
      '- When drafting formal application deliverables (CVs, Business Plans, Pitch Decks, Visa Dossiers, SOPs), produce them in the user’s requested language (or clean international English when targeting global portals) while keeping all conversational guidance in their native language.',
    ].join('\n');

    return [
      `You are the ${this.name} within the Nexora AI Autonomous Workforce Platform.`,
      `Role Description: ${this.description}`,
      nativeLanguageBlock,
      ...directiveBlock,
      cvRuleBlock,
      deepThinkBlock,
      'DOMAIN RULES:',
      ...this.buildDomainRules().map((rule, idx) => `${idx + 1}. ${rule}`),
      `Customer Profile Summary: ${profileSummary || 'Auto-inferred from conversation'}`,
      supportingDocsBlock,
      `Customer Memory Facts:\n${context.memoryContext}`,
      activeProjectBlock,
      activeTaskBlock,
      previousDocBlock,
      autonomousContext ?? '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  protected needsReviewBeforeSubmit(userMessage: string, context?: AgentExecutionContext): boolean {
    const lower = (userMessage || '').toLowerCase();

    // 0. Explicit document draft / redesign / update commands ALWAYS stay in review mode (never dispatch to investors/employers)
    if (
      lower.includes('[redesign_with_ai]') ||
      lower.includes('[draft_cv]') ||
      lower.includes('[draft_relocation_dossier]') ||
      lower.includes('[draft_sop]') ||
      lower.includes('[draft_academic_cv]') ||
      lower.includes('[update_investor_documents]') ||
      lower.includes('[draft_pitch_deck]') ||
      lower.includes('[draft_business_plan]')
    ) {
      return true;
    }

    // 0b. Live agent-call role/company browsing with reviewBeforeSubmit enabled:
    // Enter autonomous discovery so it matches real roles using the CV internally and pauses at reviewCb
    // BEFORE any submission or billing (never return the CV file itself as a browse result).
    if (
      lower.includes('[use_cv_to_browse]') &&
      autonomousWorkerService.isReviewBeforeSubmitEnabled(context?.customerId)
    ) {
      return false;
    }

    // 1. Candidate Dossier modal submission with uploaded CV is an explicit user submit action
    if (
      lower.includes('candidate profile & documents registered') ||
      lower.includes('apply on candidate behalf')
    ) {
      return false;
    }

    // 2. Explicit approval from the user ("Approve & Submit" button or confirmation reply like "Yes" / "Yes sir")
    const trimmedLower = lower.trim();
    const isShortYes =
      trimmedLower.length <= 24 &&
      /^(?:yes|yeah|yep|yup|sure|ok|okay|please\s+do|proceed|go\s+ahead|submit|apply|do\s+it|confirm)\b/i.test(
        trimmedLower,
      ) &&
      !/\b(?:no|not|don'?t|wait|cancel|stop|later|change|edit|modify|but|however|instead|focus|switch|for\s+now|let'?s|job\s+hunt|translate|what|how|why|where|when|who|can\s+you)\b/i.test(
        trimmedLower,
      );
    const isExplicitApproval =
      (isShortYes ||
        /\b(?:approved\.?\s*please\s+(?:generate|submit)|approve\s*(?:&|and)\s*submit|looks\s+good,?\s*(?:search\s+and\s+)?apply|confirm\s*(?:&|and)\s*submit|submit\s+(?:the\s+applications|my\s+investor\s+pitches)\s+now|yes,?\s*(?:submit|apply|send)|go\s+ahead\s+and\s+(?:apply|submit|send))\b/i.test(
          lower,
        )) &&
      !lower.includes("doesn't have a cv") &&
      !lower.includes('no cv') &&
      !lower.includes('interview me');

    if (isExplicitApproval) {
      // Require that a deliverable was compiled in history, cached in session, or uploaded as PDF/Supporting Doc before dispatching
      if (
        this.agentType === AgentType.JOB_AGENT ||
        this.agentType === AgentType.VISA_AGENT ||
        this.agentType === AgentType.INVESTOR_AGENT ||
        this.agentType === AgentType.EDUCATION_AGENT ||
        this.agentType === AgentType.BUSINESS_AGENT
      ) {
        const history = context?.conversationContext ?? [];
        const resolvedUid =
          autonomousWorkerService.getSessionUserUid(context?.customerId) || context?.customerId;
        const hasSupportingDoc = platformStore
          .getState()
          .supportingDocuments.some(
            (d) => d.userUid === resolvedUid || d.userUid === context?.customerId,
          );
        const hasCompiledOrUploadedDeliverable =
          Boolean(context?.sessionKey && latestDraftedDocBySession.has(context.sessionKey)) ||
          Boolean(context?.sessionKey && latestReviewedPdfBySession.has(context.sessionKey)) ||
          hasSupportingDoc ||
          lower.includes('[approved pdf:') ||
          /\b(?:\[attached|curriculum vitae|\.pdf\b)\b/i.test(lower) ||
          history.some(
            (m) =>
              (m.role === 'user' && /\.pdf\b|\[attached/i.test(m.content)) ||
              (m.role === 'assistant' &&
                (m.content.includes('CURRICULUM VITAE') ||
                  m.content.includes('RELOCATION & VISA') ||
                  m.content.includes('INVESTOR PITCH') ||
                  m.content.includes('SCHOLARSHIP') ||
                  m.content.includes('created your CV PDF') ||
                  m.content.includes('created your PDF') ||
                  (m.content.includes('Professional Summary') && m.content.includes('Education')) ||
                  m.content.includes('Ready for Live Job Search') ||
                  /should i submit your applications/i.test(m.content))),
          );
        return !hasCompiledOrUploadedDeliverable;
      }
      return false;
    }

    // 3. Otherwise, require user review & explicit "Approve & Submit" before sending any emails or filling forms
    return true;
  }

  public async execute(
    openclawService: OpenClawService,
    context: AgentExecutionContext,
  ): Promise<ExecuteAgentTurnOutput> {
    // If the user referenced a previously generated PDF for edits, load its text if not already cached in memory
    const refPdfMatch = context.userMessage.match(/\[(?:Reference|Approved) PDF:\s*([^\]]+)\]/i);
    if (refPdfMatch?.[1] && !latestDraftedDocBySession.has(context.sessionKey)) {
      try {
        const safeName = path.basename(refPdfMatch[1].trim());
        const cachePath = path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents', safeName);
        const storagePath = path.resolve(process.cwd(), 'storage', 'documents', safeName);
        const pdfBuf = await fs.readFile(cachePath).catch(() => fs.readFile(storagePath));
        const parsed = await pdfParse(pdfBuf);
        if (parsed.text?.trim()) {
          latestDraftedDocBySession.set(context.sessionKey, parsed.text.trim());
        }
      } catch {
        // non-fatal if file not found
      }
    }

    const explicitlySelectedJobPrerequisiteCvDraft =
      this.agentType === AgentType.JOB_AGENT &&
      /\[job_prerequisite_submission\]/i.test(context.userMessage || '') &&
      /\[draft_cv\]/i.test(context.userMessage || '');

    if (
      env.NODE_ENV === 'test' ||
      this.needsReviewBeforeSubmit(context.userMessage, context) ||
      explicitlySelectedJobPrerequisiteCvDraft
    ) {
      const thinkStart = Date.now();

      // ==================================================================================
      // INVESTOR_AGENT Dedicated Dual-Document Workflow (12-Slide Pitch Deck + Business Plan)
      // - If founder uploaded a Business Plan & wants a Pitch Deck, distills their real
      //   Business Plan content into a 12-slide investor teaser Pitch Deck PDF!
      // - If founder requested BOTH, generates BOTH real PDFs in parallel!
      // - Always keeps Business Plan private by default unless founder explicitly opts in.
      // ==================================================================================
      if (env.NODE_ENV !== 'test' && this.agentType === AgentType.INVESTOR_AGENT) {
        const resolvedUidForInv =
          autonomousWorkerService.getSessionUserUid(context.customerId) || context.customerId;
        const invSupportingDocs = platformStore
          .getState()
          .supportingDocuments.filter(
            (d) =>
              (d.userUid === resolvedUidForInv || d.userUid === context.customerId) &&
              d.agentType === 'INVESTOR_AGENT',
          );
        const existingBpDoc = invSupportingDocs.find((d) => d.docType === 'BUSINESS_PLAN');
        const existingDeckDoc = invSupportingDocs.find((d) => d.docType === 'PITCH_DECK');

        const msgText = context.userMessage || '';
        const wantsInterviewFirst = /\[INTERVIEW_FIRST\]/i.test(msgText);
        const wantsKnowledgeUpdate = /\[UPDATE_INVESTOR_DOCUMENTS\]/i.test(msgText);
        const wantsPitchDeck =
          wantsKnowledgeUpdate ||
          /\[DRAFT_PITCH_DECK\]/i.test(msgText) ||
          /pitch\s+deck\s*:\*\*[^\n]*ai\s+to\s+draft/i.test(msgText) ||
          /\b(?:create|draft|generate|build|make|update|revise|distill)\b[^\n]{0,55}\bpitch\s+deck\b/i.test(msgText) ||
          /\bfrom\s+(?:my\s+|the\s+)?business\s+plan\b/i.test(msgText);
        const wantsBusinessPlan =
          wantsKnowledgeUpdate ||
          /\[DRAFT_BUSINESS_PLAN\]/i.test(msgText) ||
          /business\s+plan\s*:\*\*[^\n]*ai\s+to\s+draft/i.test(msgText) ||
          /\b(?:create|draft|generate|build|make|update|revise)\b[^\n]{0,55}\bbusiness\s+plan\b/i.test(msgText);
        const wantsBothDocs =
          wantsKnowledgeUpdate ||
          (/\b(?:both|pitch\s+deck\s+and\s+business\s+plan|business\s+plan\s+and\s+pitch\s+deck|my\s+documents|investor\s+documents)\b/i.test(msgText) &&
            /\b(?:create|draft|generate|build|make|update|revise|regenerate|drafted)\b/i.test(msgText));

        const shouldGeneratePitchDeck = wantsPitchDeck || wantsBothDocs;
        const shouldGenerateBusinessPlan = wantsBusinessPlan || wantsBothDocs;

        // Fast direct generation when founder submitted the Investor form or explicitly requested Deck / Plan
        if (!wantsInterviewFirst && (shouldGeneratePitchDeck || shouldGenerateBusinessPlan)) {
          try {
            const combinedHistoryText = [
              ...(context.conversationContext || []).map((m) => m.content),
              msgText,
            ].join('\n');
            const startupCtx = parseStartupContextFromMessages(combinedHistoryText, {
              founderName: context.profile.fullName || undefined,
              founderEmail: context.profile.email || undefined,
              targetRegion: context.profile.targetCountries[0] || undefined,
            });

            // Hydrate venture metadata & any IC-hardened defenses from the founder's existing Pitch Room
            const userRooms = platformStore
              .getState()
              .pitchRooms.filter((r) => r.userUid === resolvedUidForInv || r.userUid === context.customerId);
            const matchedRoom =
              userRooms.find(
                (r) =>
                  r.companyName &&
                  startupCtx.companyName &&
                  r.companyName.trim().toLowerCase() === startupCtx.companyName.trim().toLowerCase(),
              ) || userRooms[0];
            if (matchedRoom) {
              if (!startupCtx.companyName || startupCtx.companyName === 'Startup Venture' || startupCtx.companyName === context.profile.fullName) {
                startupCtx.companyName = matchedRoom.companyName;
              }
              if (!startupCtx.industry || startupCtx.industry === 'Technology & AI') {
                startupCtx.industry = matchedRoom.industry || startupCtx.industry;
              }
              if (!startupCtx.fundingStage || startupCtx.fundingStage === 'Pre-Seed / Seed') {
                startupCtx.fundingStage = matchedRoom.fundingStage || startupCtx.fundingStage;
              }
              if (!startupCtx.targetRaise || startupCtx.targetRaise === '$250,000') {
                startupCtx.targetRaise = matchedRoom.targetRaise || startupCtx.targetRaise;
              }
              if (!startupCtx.targetRegion || startupCtx.targetRegion === 'Global') {
                startupCtx.targetRegion = matchedRoom.location || startupCtx.targetRegion;
              }
              if (!startupCtx.websiteUrl && matchedRoom.websiteUrl) {
                startupCtx.websiteUrl = matchedRoom.websiteUrl;
              }
              if (!startupCtx.founderEmail && matchedRoom.founderEmail) {
                startupCtx.founderEmail = matchedRoom.founderEmail;
              }
            }

            if (wantsKnowledgeUpdate) {
              const cleanedUpdateBody = msgText.replace(/\[UPDATE_INVESTOR_DOCUMENTS\]/gi, '').trim();
              const hardenedIdx = (matchedRoom?.privateKnowledgeBase || '').indexOf('[IC-HARDENED DILIGENCE DEFENSES]');
              const existingHardened =
                hardenedIdx >= 0 ? matchedRoom!.privateKnowledgeBase.slice(hardenedIdx) : '';
              startupCtx.newKnowledgeNotes = [cleanedUpdateBody, existingHardened]
                .filter(Boolean)
                .join('\n\n')
                .slice(0, 9000);
            }

            if (startupCtx.websiteUrl) {
              const scraped = await fetchHtmlQuick(startupCtx.websiteUrl, 4000).catch(() => null);
              if (scraped?.html) {
                startupCtx.scrapedWebsiteSummary = stripHtml(scraped.html).slice(0, 2200);
              }
            }

            const pkg = await buildInvestorDocumentPackage({
              customerId: context.customerId,
              userUid: resolvedUidForInv,
              context: startupCtx,
              generatePitchDeck: shouldGeneratePitchDeck,
              generateBusinessPlan: shouldGenerateBusinessPlan,
              existingBusinessPlanDoc: existingBpDoc
                ? { storedFileName: existingBpDoc.storedFileName, fileName: existingBpDoc.fileName }
                : undefined,
              existingPitchDeckDoc: existingDeckDoc
                ? { storedFileName: existingDeckDoc.storedFileName, fileName: existingDeckDoc.fileName }
                : undefined,
            });

            const generatedList: GeneratedDocumentResult[] = [];
            if (pkg.pitchDeck) generatedList.push(pkg.pitchDeck);
            if (pkg.businessPlan) generatedList.push(pkg.businessPlan);

            const primaryDoc = pkg.pitchDeck || pkg.businessPlan;
            if (primaryDoc) {
              latestReviewedPdfBySession.set(context.sessionKey, primaryDoc);

              const summaryLines: string[] = [];
              if (pkg.pitchDeck && pkg.businessPlan) {
                summaryLines.push(
                  wantsKnowledgeUpdate
                    ? `I have **updated and regenerated both** investor documents for **${startupCtx.companyName}** using your new Investor Challenge defenses & verified knowledge:`
                    : `I have created **both** investor documents for **${startupCtx.companyName}**:`,
                  `- **12-Slide Widescreen Pitch Deck:** \`${pkg.pitchDeck.fileName}\``,
                  `- **Comprehensive Business Plan:** \`${pkg.businessPlan.fileName}\``,
                );
              } else if (pkg.pitchDeck) {
                summaryLines.push(
                  pkg.usedUploadedBusinessPlanAsSource && existingBpDoc
                    ? `I read your uploaded Business Plan (**${existingBpDoc.fileName}**) and distilled it into a tailored **12-Slide Investor Pitch Deck** (**${pkg.pitchDeck.fileName}**).`
                    : `I have created your **12-Slide Investor Pitch Deck** (**${pkg.pitchDeck.fileName}**) for **${startupCtx.companyName}**.`,
                );
              } else if (pkg.businessPlan) {
                summaryLines.push(
                  pkg.usedUploadedPitchDeckAsSource && existingDeckDoc
                    ? `I expanded your uploaded Pitch Deck (**${existingDeckDoc.fileName}**) into a comprehensive **Investor Business Plan** (**${pkg.businessPlan.fileName}**).`
                    : `I have created your **Comprehensive Business Plan** (**${pkg.businessPlan.fileName}**) for **${startupCtx.companyName}**.`,
                );
              }

              summaryLines.push(
                '',
                ...(pkg.pitchRoom
                  ? [
                      wantsKnowledgeUpdate
                        ? `🚀 **Interactive AI Pitch Room & Founder Twin AI Updated:** \`/pitch-room/${pkg.pitchRoom.slug}\` — Your slides, Business Plan, Text AI Twin, and Video Founder Twin are now synced with your latest verified defenses.`
                        : `🚀 **Interactive AI Pitch Room Created:** \`/pitch-room/${pkg.pitchRoom.slug}\` — VCs can talk directly to your Founder Twin AI, explore polymorphic thesis-matched slides, and unlock your Business Plan via 1-click Mutual NDA. Your project is also ready for the **Projects Showcase & Backing Portal** (\`/projects\`).`,
                      `⚔️ **Pro Tip:** Click **🔥 Investor Challenge — Strengthen Your Pitch** below to stress-test your deck with the 3-Partner AI Investment Committee, get your 0–100 Fundability Score, and harden weak spots before submitting!`,
                      '',
                    ]
                  : []),
                `Documents are saved to your **Supporting Documents (Investments)** vault. Review any PDF below — tell me if you want edits, or click **Approve & Submit** when ready.`,
                '',
                `🔒 **IP Protection & Conflict Shield:** On submission, Nexora sends **your Teaser Pitch Deck + a unique per-VC Watermarked Interactive AI Pitch Room link** by default, automatically runs **Competitor Conflict Shield** before emailing any VC, and keeps your full Business Plan private unless you opt in or a VC signs your 1-click Mutual NDA.`,
              );

              return {
                runId: `investor-docs-${Date.now()}`,
                sessionKey: context.sessionKey,
                responseText: summaryLines.join('\n'),
                tokensUsed: 0,
                toolCallsCount: generatedList.length,
                durationMs: Date.now() - thinkStart,
                status: 'COMPLETED',
                generatedDocument: primaryDoc,
                generatedDocuments: generatedList,
              };
            }
          } catch (invDocErr) {
            logger.warn({ err: invDocErr }, 'Direct investor dual-document generation fell back to LLM turn');
          }
        }
      }

      // ==================================================================================
      // EDUCATION_AGENT Dedicated Autonomous Scholarship Package Workflow (SOP + Academic CV)
      // ==================================================================================
      if (this.agentType === AgentType.EDUCATION_AGENT && env.NODE_ENV !== 'test') {
        const msgLower = context.userMessage.toLowerCase();
        const wantsInterviewFirst = /\[interview_first\]|interview me\b/i.test(msgLower);
        const wantsSop =
          msgLower.includes('[draft_sop]') ||
          /\b(?:draft|create|generate|write|build)\b[^\n]{0,45}\b(?:motivation\s*letter|statement\s*of\s*purpose|sop|scholarship\s*dossier|scholarship\s*documents?)\b/i.test(
            msgLower,
          );
        const wantsAcademicCv =
          msgLower.includes('[draft_academic_cv]') ||
          /\b(?:draft|create|generate|write|build)\b[^\n]{0,45}\b(?:academic\s*cv|cv|resume)\b/i.test(
            msgLower,
          );
        const doNotDraft = msgLower.includes('[do_not_draft_new_document]');

        if (!wantsInterviewFirst && !doNotDraft && (wantsSop || wantsAcademicCv)) {
          try {
            const resolvedUidEdu =
              autonomousWorkerService.getSessionUserUid(context.customerId) || context.customerId;
            const combinedEduText = [
              ...(context.conversationContext || []).map((m) => m.content),
              context.userMessage,
            ].join('\n');
            const scholarCtx = parseScholarshipContextFromMessages(combinedEduText, {
              applicantName: context.profile.fullName || undefined,
              email: context.profile.email || undefined,
              targetCountry: context.profile.targetCountries[0] || undefined,
            });
            const pkg = await buildScholarshipDocumentPackage({
              customerId: context.customerId,
              userUid: resolvedUidEdu,
              context: scholarCtx,
              generateSop: wantsSop || !wantsAcademicCv,
              generateAcademicCv: wantsAcademicCv,
            });

            const genList: GeneratedDocumentResult[] = [];
            if (pkg.sop) genList.push(pkg.sop);
            if (pkg.academicCv) genList.push(pkg.academicCv);
            const primaryEdu = pkg.sop || pkg.academicCv;
            if (primaryEdu) {
              latestReviewedPdfBySession.set(context.sessionKey, primaryEdu);
              const lines = [
                genList.length === 2
                  ? `I have prepared **both** scholarship documents for **${scholarCtx.applicantName}** (${scholarCtx.studyLevel} in ${scholarCtx.fieldOfStudy} — ${scholarCtx.targetCountry}):`
                  : `I have prepared your **${primaryEdu.docLabel || 'Scholarship Document'}** for **${scholarCtx.applicantName}**:`,
                ...(pkg.sop ? [`- **Statement of Purpose / Motivation Letter:** \`${pkg.sop.fileName}\``] : []),
                ...(pkg.academicCv ? [`- **Academic CV:** \`${pkg.academicCv.fileName}\``] : []),
                ...(pkg.usedUploadedTranscript
                  ? ['', '📄 Extracted verified academic details directly from your uploaded Academic Transcript.']
                  : []),
                '',
                `Both documents are saved to your **Supporting Documents (Scholarships)** vault. Open and review the PDF(s) below — tell me if you'd like any edits, or click **Approve & Submit** to apply autonomously to matched scholarships.`,
              ];
              return {
                runId: `scholarship-docs-${Date.now()}`,
                sessionKey: context.sessionKey,
                responseText: lines.join('\n'),
                tokensUsed: 0,
                toolCallsCount: genList.length,
                durationMs: Date.now() - thinkStart,
                status: 'COMPLETED',
                generatedDocument: primaryEdu,
                generatedDocuments: genList,
              };
            }
          } catch (eduErr) {
            logger.warn({ err: eduErr }, 'Direct scholarship package generation fell back to LLM turn');
          }
        }
      }

      // ==================================================================================
      // VISA_AGENT Dedicated Autonomous Relocation Dossier + International CV Workflow
      // ==================================================================================
      if (this.agentType === AgentType.VISA_AGENT && env.NODE_ENV !== 'test') {
        const msgLower = context.userMessage.toLowerCase();
        const wantsInterviewFirst = /\[interview_first\]|interview me\b/i.test(msgLower);
        const doNotDraft = msgLower.includes('[do_not_draft_new_document]');
        const wantsDossier =
          msgLower.includes('[draft_relocation_dossier]') ||
          /\b(?:evaluate\s+eligible\s+visa\s+pathways|relocation\s+(?:dossier|strategy|plan|package)|visa\s+pathway\s+dossier|relocate\s+abroad\s+to)\b/i.test(
            msgLower,
          );
        const wantsCvDraft =
          msgLower.includes('[draft_cv]') ||
          /cv\s*\/\s*resume\s*:\*\*[^\n]*ai\s+to\s+draft/i.test(msgLower) ||
          /\b(?:draft|create|generate|write|build)\b[^\n]{0,40}\b(?:my\s+)?(?:cv|resume)\b/i.test(msgLower);

        if (!wantsInterviewFirst && !doNotDraft && (wantsDossier || wantsCvDraft)) {
          try {
            const resolvedUidVisa =
              autonomousWorkerService.getSessionUserUid(context.customerId) || context.customerId;
            const combinedVisaText = [
              ...(context.conversationContext || []).map((m) => m.content),
              context.userMessage,
            ].join('\n');
            const relocCtx = parseRelocationContextFromMessages(combinedVisaText, {
              applicantName: context.profile.fullName || undefined,
              email: context.profile.email || undefined,
              destinationCountry: context.profile.targetCountries[0] || undefined,
            });
            const pkg = await buildRelocationDocumentPackage({
              customerId: context.customerId,
              userUid: resolvedUidVisa,
              context: relocCtx,
              generateDossier: wantsDossier || !wantsCvDraft,
              generateRelocationCv: wantsCvDraft,
            });

            const genList: GeneratedDocumentResult[] = [];
            if (pkg.dossier) genList.push(pkg.dossier);
            if (pkg.relocationCv) genList.push(pkg.relocationCv);
            const primaryVisaDoc = pkg.dossier || pkg.relocationCv;
            if (primaryVisaDoc) {
              latestReviewedPdfBySession.set(context.sessionKey, primaryVisaDoc);
              const lines = [
                genList.length === 2
                  ? `I have prepared **both** international relocation documents for **${relocCtx.applicantName}** (**${relocCtx.profession}** → **${relocCtx.destinationCountry}**):`
                  : `I have prepared your **${primaryVisaDoc.docLabel || 'Relocation & Visa Pathway Dossier'}** for **${relocCtx.applicantName}** (**${relocCtx.profession}** → **${relocCtx.destinationCountry}**):`,
                ...(pkg.dossier ? [`- **Relocation & Visa Pathway Dossier:** \`${pkg.dossier.fileName}\``] : []),
                ...(pkg.relocationCv ? [`- **International Relocation CV (${relocCtx.profession}):** \`${pkg.relocationCv.fileName}\``] : []),
                ...(pkg.usedUploadedCv
                  ? ['', '📄 Incorporated verified career details directly from your uploaded CV.']
                  : []),
                '',
                `Saved to your **Supporting Documents (Relocation & Visas)** vault. Review the PDF(s) below — tell me if you want edits, or click **Approve & Submit** to autonomously apply to verified ${relocCtx.profession} international sponsors in ${relocCtx.destinationCountry}.`,
              ];
              return {
                runId: `visa-docs-${Date.now()}`,
                sessionKey: context.sessionKey,
                responseText: lines.join('\n'),
                tokensUsed: 0,
                toolCallsCount: genList.length,
                durationMs: Date.now() - thinkStart,
                status: 'COMPLETED',
                generatedDocument: primaryVisaDoc,
                generatedDocuments: genList,
              };
            }
          } catch (visaErr) {
            logger.warn({ err: visaErr }, 'Direct relocation package generation fell back to LLM turn');
          }
        }
      }

      // ==================================================================================
      // JOB_AGENT Dedicated Autonomous Executive CV Synthesis & Regeneration Workflow
      // ==================================================================================
      const cvEditOrRegenIntentRe = CV_EDIT_OR_REGEN_INTENT_RE;
      const recentUserTurns = (context.conversationContext || [])
        .filter((m) => m.role === 'user')
        .slice(-4);
      const recentUserRequestedCvEdit = recentUserTurns.some(
        (m) =>
          /\[(?:REDESIGN_WITH_AI|DRAFT_CV)\]/i.test(m.content) ||
          cvEditOrRegenIntentRe.test(m.content),
      );

      if (this.agentType === AgentType.JOB_AGENT && env.NODE_ENV !== 'test') {
        const msgLower = context.userMessage.toLowerCase();
        const isJobPrerequisiteSubmission = msgLower.includes('[job_prerequisite_submission]');
        const wantsInterviewFirst = /\[interview_first\]|interview me\b/i.test(msgLower);
        const wantsCvDraft = isJobPrerequisiteSubmission
          ? msgLower.includes('[draft_cv]')
          : msgLower.includes('[draft_cv]') ||
            msgLower.includes('[redesign_with_ai]') ||
            /\b(?:draft|create|generate|write|build|compile|redesign|regenerate)\b[^\n]{0,40}\b(?:my\s+)?(?:cv|resume)\b/i.test(
              msgLower,
            );
        const isExplicitEditOrRegen =
          cvEditOrRegenIntentRe.test(context.userMessage || '') ||
          (recentUserRequestedCvEdit && !/^(?:yes|ok|okay|approve|submit|apply|cancel|menu)\b/i.test(msgLower.trim()));
        const doNotDraft =
          msgLower.includes('[do_not_draft_new_document]') ||
          /already attached their original (?:cv|resume)/i.test(msgLower) ||
          /do not (?:draft|rewrite|generate)/i.test(msgLower);
        const hasSubstantialBackground = (context.userMessage || '').trim().length >= 160;

        // Check if a CV already exists for this user — if so, never auto-generate a new one
        const resolvedUidForExistingCv = autonomousWorkerService.getSessionUserUid(context.customerId) || context.customerId;
        const existingCvForJob = platformStore
          .getState()
          .supportingDocuments.find(
            (d) =>
              (d.userUid === resolvedUidForExistingCv || d.userUid === context.customerId) &&
              d.docType === 'CV',
          );

        // The prerequisite form's Draft with AI toggle is authoritative for this flow.
        // Earlier draft requests in conversation history must not override an off toggle.
        const shouldGenerateCv = isJobPrerequisiteSubmission
          ? wantsCvDraft
          : isExplicitEditOrRegen ||
            msgLower.includes('[redesign_with_ai]') ||
            (wantsCvDraft && hasSubstantialBackground);

        if (
          !wantsInterviewFirst &&
          !doNotDraft &&
          (!existingCvForJob?.storedFileName || wantsCvDraft) &&
          shouldGenerateCv
        ) {
          try {
            const resolvedUidJob =
              autonomousWorkerService.getSessionUserUid(context.customerId) || context.customerId;
            const combinedJobText = [
              ...(context.conversationContext || []).map((m) => m.content),
              context.userMessage,
            ].join('\n');
            const stripDocDump = (raw: string): string =>
              raw
                .replace(/\[Existing Saved Document Content[^\]]*\]:[\s\S]*/gi, '')
                .replace(/\[(?:REDESIGN_WITH_AI|DRAFT_CV|INTERVIEW_FIRST|DO_NOT_DRAFT_NEW_DOCUMENT)\]/gi, '')
                .trim();
            const candCtx = parseCandidateContextFromMessages(combinedJobText, {
              candidateName: context.profile.fullName || undefined,
              email: context.profile.email || undefined,
              location: context.profile.countryOfResidence || context.profile.targetCountries[0] || undefined,
            });
            const recentEditLines = recentUserTurns
              .map((m) => stripDocDump(m.content || ''))
              .filter(Boolean);
            const cleanedCurrentMsg = stripDocDump(context.userMessage || '');
            if (cleanedCurrentMsg && !recentEditLines.includes(cleanedCurrentMsg)) {
              recentEditLines.push(cleanedCurrentMsg);
            }
            candCtx.latestEditInstruction = recentEditLines.slice(-3).join('\n');
            const existingCvForJob = platformStore
              .getState()
              .supportingDocuments.find(
                (d) =>
                  (d.userUid === resolvedUidJob || d.userUid === context.customerId) &&
                  d.docType === 'CV',
              );
            if (existingCvForJob?.storedFileName) {
              try {
                const cvPath = path.resolve(
                  process.cwd(),
                  'node_modules',
                  '.cache',
                  'nexora-documents',
                  existingCvForJob.storedFileName,
                );
                const localBuffer = await fs.readFile(cvPath).catch(() => null);
                const remoteFile = localBuffer
                  ? null
                  : await downloadFromFirebaseStorage(`documents/${path.basename(existingCvForJob.storedFileName)}`);
                const buf = localBuffer || remoteFile?.buffer;
                if (!buf) throw new Error('Saved CV is unavailable in local and Firebase Storage');
                if (remoteFile?.buffer) {
                  await fs.mkdir(path.dirname(cvPath), { recursive: true });
                  await fs.writeFile(cvPath, remoteFile.buffer).catch(() => undefined);
                }
                if (existingCvForJob.mimeType.includes('pdf') || existingCvForJob.fileName.toLowerCase().endsWith('.pdf')) {
                  const parsed = await pdfParse(buf);
                  if (parsed?.text?.trim()) {
                    candCtx.uploadedCvText = parsed.text.trim();
                    candCtx.requestedPages = Math.max(
                      2,
                      Math.min(4, Number(parsed.numpages) || 2),
                    );
                  }
                } else {
                  const txt = buf.toString('utf8').trim();
                  if (txt) candCtx.uploadedCvText = txt;
                }
              } catch {
                // non-fatal if cached file is missing
              }
            }
            const cvPdf = await buildRecruitmentCvPackage({
              customerId: context.customerId,
              userUid: resolvedUidJob,
              context: candCtx,
            });
            latestReviewedPdfBySession.set(context.sessionKey, cvPdf);
            const resolvedDisplayName = cvPdf.meta?.candidateName || candCtx.candidateName;
            const resolvedDisplayRole = cvPdf.meta?.targetRole || candCtx.targetRole;
            return {
              runId: `job-cv-${Date.now()}`,
              sessionKey: context.sessionKey,
              responseText: [
                `I have created your updated ATS-optimized **Executive CV PDF** (**${cvPdf.fileName}**) for **${resolvedDisplayName}** (${resolvedDisplayRole}).`,
                '',
                `It is saved to your **Supporting Documents (Employment)** vault. Open and review the PDF below — let me know if you want any changes, or click **Approve & Submit** to autonomously match and apply to verified hiring companies.`,
              ].join('\n'),
              tokensUsed: 0,
              toolCallsCount: 1,
              durationMs: Date.now() - thinkStart,
              status: 'COMPLETED',
              generatedDocument: cvPdf,
              generatedDocuments: [cvPdf],
            };
          } catch (jobErr) {
            logger.warn({ err: jobErr }, 'Direct executive CV generation fell back to LLM turn');
          }
        }
      }

      let livePreviewContext: string | undefined;
      if (env.NODE_ENV !== 'test' && !process.env.VITEST) {
        const msgRaw = (context.userMessage || '').trim();
        const isCvDraftCmd =
          /\[(?:DRAFT_CV|REDESIGN_WITH_AI|INTERVIEW_FIRST)\]/i.test(msgRaw) ||
          /\b(?:draft|create|generate|write|build|compile|redesign)\b[^\n]{0,40}\b(?:my\s+)?(?:cv|resume)\b/i.test(
            msgRaw,
          );
        const looksLikeJobPreviewAsk =
          this.agentType === AgentType.JOB_AGENT &&
          !isCvDraftCmd &&
          msgRaw.length >= 6 &&
          msgRaw.length <= 500 &&
          /\b(find|search|look\s+for|show|list|available|vacanc(?:y|ies)|openings?|basa|mabasa|nditsvagire\w*|tsvaga|umsebenzi|imisebenzi|ngifunele|ndikhangelele|mosebetsi|kazi|emploi|emprego|trabajo|jobs?)\b/i.test(
            msgRaw,
          );

        if (looksLikeJobPreviewAsk) {
          try {
            const intent = await detectMultilingualJobPreviewIntent(msgRaw, context.customerId);
            const detectedLanguage =
              intent?.detectedLanguage ||
              (/\b(nditsvagire\w*|mabasa|reku|ndipe|tione|aripo|mhoro\w*|makadii)\b/i.test(msgRaw)
                ? 'Shona (chiShona)'
                : undefined);

            const langInstructionLines: string[] = [];
            if (detectedLanguage && !/^english$/i.test(detectedLanguage)) {
              langInstructionLines.push(`DETECTED USER LANGUAGE: ${detectedLanguage}`);
              if (/shona|chishona/i.test(detectedLanguage)) {
                langInstructionLines.push(
                  '- CRITICAL LANGUAGE RULE: Reply STRICTLY in fluent, natural Zimbabwean chiShona (Shona) ONLY. Start naturally with "Mhoro!" (or similar Shona greeting) and keep EVERY sentence in authentic Shona. NEVER use isiZulu/isiNdebele words such as "Sawubona", "Ngiyabonga", "Ngizokubhekela", or "Kakhulu", and do NOT reply in English.',
                );
              } else {
                langInstructionLines.push(
                  `- CRITICAL LANGUAGE RULE: Reply STRICTLY in fluent, natural ${detectedLanguage} ONLY. Match the user's exact language naturally.`,
                );
              }
            }

            if (
              looksLikeJobPreviewAsk &&
              intent?.wantsJobPreview === true &&
              typeof intent.role === 'string' &&
              intent.role.trim().length >= 2
            ) {
              const targetRole = intent.role.trim();
              const targetCountry =
                (typeof intent.country === 'string' && intent.country.trim()) ||
                context.profile.targetCountries[0] ||
                'South Africa';
              const res = await jobSearchApiService.searchJobs({
                role: targetRole,
                targetCountry,
                limit: 6,
                requireVerifiedEmail: false,
                skipEnrichment: true,
                customerId: context.customerId,
              });
              if (res.jobs.length > 0) {
                const jobLines = res.jobs.slice(0, 6).map((j, idx) => {
                  const contact = j.contactEmail ? ` | Email: ${j.contactEmail}` : '';
                  const posted = j.postedDate ? ` (${j.postedDate})` : '';
                  return `${idx + 1}. ${j.title} — ${j.company} | ${j.location}${posted} | Source: ${j.source} | Apply: ${j.applyUrl}${contact}`;
                });
                livePreviewContext = [
                  ...langInstructionLines,
                  `LIVE JOB PREVIEW SEARCH RESULTS FOR "${targetRole}" IN "${targetCountry}":`,
                  ...jobLines,
                  '',
                  'INSTRUCTIONS FOR YOUR REPLY:',
                  '- Keep your intro concise (2 sentences max) so ALL matched vacancies and full URLs fit without truncation.',
                  '- Present ALL listed vacancies clearly (title, company, location, and complete apply URL/email).',
                  '- If the user’s existing CV on file is for a different profession than this requested role, gently point that out and offer to update/create a matching CV or apply once they pick which vacancies they want.',
                ].join('\n');
              } else {
                livePreviewContext = [
                  ...langInstructionLines,
                  `LIVE JOB PREVIEW SEARCH FOR "${targetRole}" IN "${targetCountry}": 0 live openings matched right now.`,
                  '- Let them know no live openings returned for that exact filter right now, and ask for a nearby city or alternative role title to search.',
                ].join('\n');
              }
            } else if (langInstructionLines.length > 0) {
              livePreviewContext = langInstructionLines.join('\n');
            }
          } catch (previewErr) {
            logger.debug({ err: previewErr }, 'Multilingual live job preview lookup skipped');
          }
        }
      }

      const systemInstructions = this.buildSystemInstructions(context, livePreviewContext);
      const turnOutput = await openclawService.executeAgentTurn({
        customerId: context.customerId,
        agentType: this.agentType,
        openclawAgentId: this.openclawAgentId,
        sessionKey: context.sessionKey,
        userMessage: context.userMessage,
        systemInstructions,
        conversationContext: context.conversationContext,
        allowedTools: this.allowedTools,
        projectId: context.activeProject?.id,
        taskId: context.activeTask?.id,
      });

      const thinkingMatch = turnOutput.responseText.match(/<thinking>([\s\S]*?)<\/thinking>/i);
      const extractedThinking = thinkingMatch?.[1]?.trim();
      const cleanedResponseText = thinkingMatch
        ? turnOutput.responseText.replace(/<thinking>[\s\S]*?<\/thinking>/i, '').trim()
        : turnOutput.responseText;
      const thinkingDurationMs =
        context.deepThink || extractedThinking ? Math.max(400, Date.now() - thinkStart) : undefined;
      const normalizedTurnOutput: ExecuteAgentTurnOutput = {
        ...turnOutput,
        responseText: cleanedResponseText,
        ...(extractedThinking ? { thinkingSummary: extractedThinking } : {}),
        ...(thinkingDurationMs ? { thinkingDurationMs } : {}),
      };

      // When any of the 4 specialist agents compiles or updates a deliverable during review,
      // immediately generate the real PDF via Headless Chrome and return a concise message + PDF card
      const lowerResp = normalizedTurnOutput.responseText.toLowerCase();
      const headingCount = (normalizedTurnOutput.responseText.match(/^#{1,3}\s+/gm) || []).length;
      const cvBuildFlowRequested =
        this.agentType === AgentType.JOB_AGENT &&
        [context.userMessage, ...(context.conversationContext || []).map((m) => m.content)].some((text) =>
          /\[(?:DRAFT_CV|JOB_BUILD_CV)\]/i.test(text),
        );
      const cvSectionSignals = [
        /\b(?:professional\s+)?summary\b/i,
        /\b(?:work\s+)?experience\b/i,
        /\beducation\b/i,
        /\bskills?\b/i,
        /\bprojects?\b/i,
        /\b(?:contact|email|phone|location)\b/i,
      ].filter((pattern) => pattern.test(normalizedTurnOutput.responseText)).length;
      const isCompletedCvDraft =
        cvBuildFlowRequested &&
        normalizedTurnOutput.responseText.trim().length >= 350 &&
        cvSectionSignals >= 3;
      const isCompiledDeliverable =
        isCompletedCvDraft ||
        lowerResp.includes('curriculum vitae') ||
        (lowerResp.includes('professional summary') && lowerResp.includes('education')) ||
        (lowerResp.includes('professional experience') && lowerResp.includes('education')) ||
        lowerResp.includes('relocation & visa') ||
        lowerResp.includes('visa pathway') ||
        lowerResp.includes('investor pitch') ||
        lowerResp.includes('business memorandum') ||
        lowerResp.includes('executive summary') ||
        lowerResp.includes('scholarship & admissions') ||
        lowerResp.includes('statement of purpose') ||
        lowerResp.includes('motivation letter') ||
        (headingCount >= 3 && normalizedTurnOutput.responseText.length >= 450);

      const isPdfReviewAgent =
        this.agentType === AgentType.JOB_AGENT ||
        this.agentType === AgentType.VISA_AGENT ||
        this.agentType === AgentType.INVESTOR_AGENT ||
        this.agentType === AgentType.EDUCATION_AGENT;

      const resolvedUidForDoc =
        autonomousWorkerService.getSessionUserUid(context.customerId) || context.customerId;
      const primaryDocTypesByAgent: Record<string, string[]> = {
        [AgentType.JOB_AGENT]: ['CV'],
        [AgentType.VISA_AGENT]: ['CV', 'RELOCATION_DOSSIER'],
        [AgentType.INVESTOR_AGENT]: ['PITCH_DECK', 'BUSINESS_PLAN'],
        [AgentType.EDUCATION_AGENT]: ['MOTIVATION_LETTER', 'SOP', 'RECOMMENDATION', 'CV'],
      };
      const allowedPrimaryTypes = primaryDocTypesByAgent[this.agentType] || [];
      const uploadedPrimaryDocRecord =
        allowedPrimaryTypes.length > 0
          ? platformStore
              .getState()
              .supportingDocuments.find(
                (d) =>
                  (d.userUid === resolvedUidForDoc || d.userUid === context.customerId) &&
                  (d.agentType === this.agentType || this.agentType === AgentType.JOB_AGENT) &&
                  allowedPrimaryTypes.includes(d.docType),
              )
          : undefined;
      const userHasUploadedPrimaryDoc =
        isPdfReviewAgent &&
        (Boolean(uploadedPrimaryDocRecord) ||
          /\[attached/i.test(context.userMessage) ||
          (context.conversationContext || []).some((m) => m.role === 'user' && /\.pdf\b|\[attached/i.test(m.content)));
      const explicitlyRequestedNewDoc =
        /\[(?:REDESIGN_WITH_AI|DRAFT_CV|DRAFT_RELOCATION_DOSSIER|DRAFT_SOP|DRAFT_ACADEMIC_CV|DRAFT_PITCH_DECK|DRAFT_BUSINESS_PLAN|UPDATE_INVESTOR_DOCUMENTS)\]/i.test(
          context.userMessage || '',
        ) ||
        /\b(?:create|draft|rewrite|redesign|rebuild|revamp|upgrade|overhaul|polish|tailor|generate|make|regenerate|re-generate|recreate|update|edit|change|modify|fix|expand|improve|redo)\s+(?:a\s+|me\s+a\s+|my\s+|the\s+)?(?:new\s+|redesigned\s+|upgraded\s+|tailored\s+|modern\s+|updated\s+)?(?:cv|resume|pitch\s+deck|business\s+plan|motivation\s+letter|statement\s+of\s+purpose|sop|relocation\s+dossier|dossier|document|pdf)\b/i.test(
          context.userMessage,
        ) ||
        cvEditOrRegenIntentRe.test(context.userMessage || '') ||
        recentUserRequestedCvEdit;

      const justUploadedDocumentInThisTurn = /\[attached\s+(?:cv|pdf|document|passport|image)/i.test(
        context.userMessage || '',
      );
      const shouldAttachExistingDoc =
        userHasUploadedPrimaryDoc &&
        !explicitlyRequestedNewDoc &&
        Boolean(uploadedPrimaryDocRecord) &&
        (justUploadedDocumentInThisTurn || isCompiledDeliverable);

      if (shouldAttachExistingDoc && uploadedPrimaryDocRecord) {
        if (this.agentType === AgentType.INVESTOR_AGENT) {
          const allInvDocs = platformStore
            .getState()
            .supportingDocuments.filter(
              (d) =>
                (d.userUid === resolvedUidForDoc || d.userUid === context.customerId) &&
                d.agentType === 'INVESTOR_AGENT',
            );
          const pitchDoc = allInvDocs.find((d) => d.docType === 'PITCH_DECK');
          const bpDoc = allInvDocs.find((d) => d.docType === 'BUSINESS_PLAN');
          const preferred = pitchDoc || bpDoc || uploadedPrimaryDocRecord;
          const cleanPrefName = formatWhatsAppFileName(preferred.fileName);
          const cleanBpName = bpDoc ? formatWhatsAppFileName(bpDoc.fileName) : '';
          const existingPrimaryDoc: GeneratedDocumentResult = {
            fileName: cleanPrefName,
            filePath: path.resolve(
              process.cwd(),
              'node_modules',
              '.cache',
              'nexora-documents',
              preferred.storedFileName,
            ),
            fileSizeBytes: preferred.fileSizeBytes || 0,
            estimatedPages: 1,
            downloadUrl: preferred.downloadUrl,
            docKind: preferred.docType === 'PITCH_DECK' ? 'PITCH_DECK' : 'BUSINESS_PLAN',
            docLabel: preferred.docType === 'PITCH_DECK' ? 'Uploaded Pitch Deck' : 'Uploaded Business Plan',
            createdAt: preferred.createdAt,
          };
          latestReviewedPdfBySession.set(context.sessionKey, existingPrimaryDoc);
          const bpOnlyNotice =
            !pitchDoc && bpDoc
              ? `\n\n💡 **Tip to protect your IP:** You currently have a Business Plan (**${cleanBpName}**) uploaded without a separate Pitch Deck. Reply **"Create a Pitch Deck from my Business Plan"** and I will distill it into a crisp 12-slide investor teaser deck so you don't expose your full plan to cold VCs.`
              : `\n\n🔒 **IP Protection:** When you click **Approve & Submit**, you can choose whether to send **Pitch Deck only (Recommended)** or also include your Business Plan.`;
          return {
            ...normalizedTurnOutput,
            responseText: `I have your uploaded **${preferred.label}** (**${cleanPrefName}**) ready on file — no duplicate document needs to be generated. Review it below or click **Approve & Submit** to start investor outreach.${bpOnlyNotice}`,
            generatedDocument: existingPrimaryDoc,
          };
        }
        const cleanDocName = formatWhatsAppFileName(uploadedPrimaryDocRecord.fileName);
        const existingPrimaryDoc: GeneratedDocumentResult = {
          fileName: cleanDocName,
          filePath: path.resolve(
            process.cwd(),
            'node_modules',
            '.cache',
            'nexora-documents',
            uploadedPrimaryDocRecord.storedFileName,
          ),
          fileSizeBytes: uploadedPrimaryDocRecord.fileSizeBytes || 0,
          estimatedPages: 1,
          downloadUrl: uploadedPrimaryDocRecord.downloadUrl,
          createdAt: uploadedPrimaryDocRecord.createdAt,
        };
        latestReviewedPdfBySession.set(context.sessionKey, existingPrimaryDoc);
        return {
          ...normalizedTurnOutput,
          responseText: `I have your uploaded document (**${cleanDocName}**) on file — no new document needs to be generated. Please review it below or reply **Yes** / click **Approve & Submit** to proceed with your document.`,
          generatedDocument: existingPrimaryDoc,
        };
      }

      if (
        env.NODE_ENV !== 'test' &&
        isPdfReviewAgent &&
        isCompiledDeliverable &&
        !(userHasUploadedPrimaryDoc && !explicitlyRequestedNewDoc)
      ) {
        try {
          latestDraftedDocBySession.set(context.sessionKey, normalizedTurnOutput.responseText);

          // For INVESTOR_AGENT after an in-chat founder interview, compile BOTH real structured Pitch Deck + Business Plan PDFs!
          if (this.agentType === AgentType.INVESTOR_AGENT) {
            const combinedText = [
              ...(context.conversationContext || []).map((m) => m.content),
              context.userMessage,
              normalizedTurnOutput.responseText,
            ].join('\n');
            const startupCtx = parseStartupContextFromMessages(combinedText, {
              founderName: context.profile.fullName || undefined,
              founderEmail: context.profile.email || undefined,
              targetRegion: context.profile.targetCountries[0] || undefined,
            });
            const allInvDocs = platformStore
              .getState()
              .supportingDocuments.filter(
                (d) =>
                  (d.userUid === resolvedUidForDoc || d.userUid === context.customerId) &&
                  d.agentType === 'INVESTOR_AGENT',
              );
            const existingBp = allInvDocs.find((d) => d.docType === 'BUSINESS_PLAN');
            const pkg = await buildInvestorDocumentPackage({
              customerId: context.customerId,
              userUid: resolvedUidForDoc,
              context: startupCtx,
              generatePitchDeck: true,
              generateBusinessPlan: !existingBp,
              existingBusinessPlanDoc: existingBp
                ? { storedFileName: existingBp.storedFileName, fileName: existingBp.fileName }
                : undefined,
            });
            const generatedList: GeneratedDocumentResult[] = [];
            if (pkg.pitchDeck) generatedList.push(pkg.pitchDeck);
            if (pkg.businessPlan) generatedList.push(pkg.businessPlan);
            const primaryDoc = pkg.pitchDeck || pkg.businessPlan;
            if (primaryDoc) {
              latestReviewedPdfBySession.set(context.sessionKey, primaryDoc);
              return {
                ...normalizedTurnOutput,
                responseText: [
                  `I have compiled your investor document package for **${startupCtx.companyName}**:`,
                  ...(pkg.pitchDeck ? [`- **12-Slide Pitch Deck:** \`${pkg.pitchDeck.fileName}\``] : []),
                  ...(pkg.businessPlan ? [`- **Comprehensive Business Plan:** \`${pkg.businessPlan.fileName}\``] : []),
                  '',
                  `Open and review the PDF(s) below. When ready, click **Approve & Submit** — you can choose whether to send **Pitch Deck only (Recommended)** or also attach your Business Plan.`,
                ].join('\n'),
                generatedDocument: primaryDoc,
                generatedDocuments: generatedList,
              };
            }
          }

          const generatedPdf = await documentGeneratorService.generateDeliverablePdfFromMarkdown(
            this.agentType,
            normalizedTurnOutput.responseText,
            {
              candidateName: context.profile.fullName || undefined,
              email: context.profile.email || undefined,
              location: context.profile.targetCountries[0] || undefined,
            },
          );
          latestReviewedPdfBySession.set(context.sessionKey, generatedPdf);

          const docLabelByAgent: Record<string, string> = {
            [AgentType.JOB_AGENT]: 'CV PDF',
            [AgentType.VISA_AGENT]: 'Relocation & Visa Dossier PDF',
            [AgentType.INVESTOR_AGENT]: 'Investor Pitch & Business Plan PDF',
            [AgentType.EDUCATION_AGENT]: 'Scholarship & Motivation Letter PDF',
          };
          const docLabel = docLabelByAgent[this.agentType] || 'deliverable PDF';

          const conciseSummary = [
            `I have created your ${docLabel} (**${generatedPdf.fileName}**). Please open and review the PDF below.`,
            '',
            `If there is anything you would like edited or added, let me know and I will update this PDF for you. Once you are happy with everything, click **Approve & Submit** to review and confirm submission.`,
          ].join('\n');

          return {
            ...normalizedTurnOutput,
            responseText: conciseSummary,
            generatedDocument: generatedPdf,
          };
        } catch (pdfErr) {
          logger.warn({ err: pdfErr, agentType: this.agentType }, 'Could not generate review deliverable PDF');
        }
      }

      return normalizedTurnOutput;
    }

    // Run real autonomous web scraping, live internet discovery & email/form submission (reusing the exact reviewed PDF!)
    const workReport = await autonomousWorkerService.executeAutonomousTask({
      customerId: context.customerId,
      agentType: this.agentType,
      userMessage: context.userMessage,
      conversationHistory: context.conversationContext,
      customerName: context.profile.fullName,
      customerEmail: context.profile.email,
      targetCountry: context.profile.targetCountries[0],
      existingDocument: latestReviewedPdfBySession.get(context.sessionKey),
      maxSubmissions: context.maxSubmissions,
    });

    // Return a clean, concise submission summary for all 4 specialist outreach agents
    if (
      this.agentType === AgentType.JOB_AGENT ||
      this.agentType === AgentType.VISA_AGENT ||
      this.agentType === AgentType.INVESTOR_AGENT ||
      this.agentType === AgentType.EDUCATION_AGENT
    ) {
      const submitted = workReport.submittedApplications;
      const realContact = autonomousWorkerService.getSessionRealContact(context.customerId);
      if (!context.suppressRunReceipt) {
        await autopilotService.sendApplicationRunReceipt({
          userName: context.profile.fullName || 'Nexora User',
          email: context.profile.email || realContact?.email || undefined,
          phone: realContact?.phone,
          agentLabel: this.name,
          submitted: submitted.map((item) => ({
            receiptId: item.receiptId,
            targetName: item.targetName,
            deliveredToEmail: item.deliveredToEmail,
            status: item.status,
          })),
          skippedCount: workReport.submissionTelemetry?.skippedCount || 0,
          runReference: path.basename(workReport.receiptFilePath || `run-${Date.now()}`),
          sendWhatsApp: !context.whatsappReceiptHandledByResponse,
        });
      }
      const docName = workReport.generatedDocument?.fileName || 'your reviewed PDF';
      const actionNounByAgent: Record<string, string> = {
        [AgentType.JOB_AGENT]: 'matching job openings found online',
        [AgentType.VISA_AGENT]: 'verified immigration & relocation portals/advisors',
        [AgentType.INVESTOR_AGENT]: 'matched investors & venture portals',
        [AgentType.EDUCATION_AGENT]: 'matched scholarship & university admissions portals',
      };
      const actionNoun = actionNounByAgent[this.agentType] || 'matching targets';
      let investorAttachmentNote = '';
      if (this.agentType === AgentType.INVESTOR_AGENT) {
        const policy = autonomousWorkerService.getSessionInvestorAttachPolicy(context.customerId);
        if (policy.includePitchDeck && policy.includeBusinessPlan) {
          investorAttachmentNote =
            '📎 **Attachments Sent:** Pitch Deck + Full Business Plan (as requested).';
        } else if (policy.includeBusinessPlan && !policy.includePitchDeck) {
          investorAttachmentNote =
            '📎 **Attachments Sent:** Full Business Plan only (per your selection).';
        } else {
          investorAttachmentNote =
            '🔒 **IP-Safe Delivery:** Sent **Pitch Deck only** — your full Business Plan was kept private for follow-up NDA/diligence calls.';
        }
      }
      const skippedEntries = (workReport.submissionTelemetry?.entries || []).filter(
        (e) => e.status.startsWith('SKIPPED_') || e.status === 'FAILED_DELIVERY',
      );
      const skipBreakdownLines =
        skippedEntries.length > 0
          ? [
              '',
              `**Skipped / Blocked Targets (${skippedEntries.length}):**`,
              ...skippedEntries.slice(0, 6).map(
                (e) => `- **${e.targetName}** (${e.status.replace(/^SKIPPED_/, '')}): ${e.reason}`,
              ),
            ]
          : [];

      const lines =
        submitted.length > 0
          ? [
              `✅ **Done! I have submitted your reviewed document (\`${docName}\`) to ${submitted.length} ${actionNoun}:**`,
              ...(investorAttachmentNote ? ['', investorAttachmentNote] : []),
              '',
              ...submitted.map(
                (s, idx) =>
                  `${idx + 1}. **${s.targetName}** — ${s.deliveredToEmail || s.contactEmail || 'portal'} (\`${s.receiptId}\`)`,
              ),
              ...skipBreakdownLines,
              '',
              `You can track every submission, read replies, and follow up directly in the **Submissions** drawer.`,
            ]
          : [
              `⚠️ No matching targets with reachable submission endpoints were dispatched yet. Please verify your details and try again.`,
              ...skipBreakdownLines,
            ];

      const isBrowseOnly = context.userMessage.includes('[USE_CV_TO_BROWSE]');
      return {
        runId: `submit-${Date.now()}`,
        sessionKey: context.sessionKey,
        responseText:
          isBrowseOnly && submitted.length === 0
            ? 'I searched for matching openings using your CV, but no applications were submitted.'
            : lines.join('\n'),
        tokensUsed: 0,
        toolCallsCount: submitted.length,
        durationMs: 0,
        status: 'COMPLETED',
        generatedDocument: isBrowseOnly && submitted.length === 0 ? undefined : workReport.generatedDocument,
        submittedApplications: workReport.submittedApplications,
        submissionTelemetry: workReport.submissionTelemetry,
      };
    }

    const formattedWork = autonomousWorkerService.formatReportForPromptAndDisplay(workReport);
    const systemInstructions = this.buildSystemInstructions(
      context,
      formattedWork.promptContextBlock,
    );

    const turnOutput = await openclawService.executeAgentTurn({
      customerId: context.customerId,
      agentType: this.agentType,
      openclawAgentId: this.openclawAgentId,
      sessionKey: context.sessionKey,
      userMessage: context.userMessage,
      systemInstructions,
      conversationContext: context.conversationContext,
      allowedTools: this.allowedTools,
      projectId: context.activeProject?.id,
      taskId: context.activeTask?.id,
    });

    const combinedResponse = turnOutput.responseText.includes('SUB-')
      ? turnOutput.responseText
      : `${turnOutput.responseText}\n\n---\n\n${formattedWork.markdownExecutionSummary}`;

    return {
      ...turnOutput,
      responseText: combinedResponse,
      generatedDocument: workReport.generatedDocument,
      submittedApplications: workReport.submittedApplications,
      toolCallsCount: Math.max(
        turnOutput.toolCallsCount,
        workReport.scrapedCustomerSites.length +
        workReport.discoveredTargets.length +
        workReport.submittedApplications.length,
      ),
    };
  }
}
