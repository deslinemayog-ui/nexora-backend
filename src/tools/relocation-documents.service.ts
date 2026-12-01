import crypto from 'crypto';
import { platformStore } from '../modules/platform/platform.store';
import { logger } from '../utils/logger';
import { callOpenClawJson } from './cv-ai-matcher.service';
import {
  documentGeneratorService,
  type GeneratedDocumentResult,
  type RelocationDossierOptions,
} from './document-generator.service';
import { extractTextFromStoredInvestorDoc } from './investor-documents.service';
import { generateStructuredCvOptionsWithAI } from './scholarship-and-cv-documents.service';
import {
  classifyOccupationSector,
  formatSectorLabel,
  getDisplayCountryName,
  getOccupationLicensingChecklist,
  normalizeCountryKey,
  visaRelocationService,
} from './visa-relocation.service';

export interface RelocationContextInput {
  applicantName: string;
  profession: string;
  nationality: string;
  destinationCountry: string;
  relocationPurpose: string;
  email?: string;
  phone?: string;
  notes?: string;
  uploadedCvText?: string;
}

const UNIVERSAL_OCCUPATION_PATTERN =
  /\b(registered\s+nurse|icu\s+nurse|theatre\s+nurse|pediatric\s+nurse|mental\s+health\s+nurse|clinical\s+nurse|enrolled\s+nurse|midwife|nurse|senior\s+care\s+worker|care\s+worker|caregiver|healthcare\s+assistant|health\s+care\s+assistant|aged\s+care\s+worker|home\s+care\s+worker|support\s+worker|carer|high\s+school\s+[a-z]+\s+teacher|secondary\s+[a-z]+\s+teacher|primary\s+school\s+teacher|primary\s+teacher|secondary\s+teacher|math(?:s|ematics)?\s+teacher|science\s+teacher|english\s+teacher|stem\s+teacher|sen\s+teacher|special\s+needs\s+teacher|early\s+childhood\s+teacher|esl\s+teacher|teacher|lecturer|educator|pharmacist|physiotherapist|occupational\s+therapist|radiographer|paramedic|doctor|physician|dentist|diesel\s+mechanic|automotive\s+mechanic|mechanic|electrician|plumber|welder|carpenter|head\s+chef|sous\s+chef|chef|cook|baker|truck\s+driver|hgv\s+driver|driver|hotel\s+manager|hospitality\s+manager|housekeeper|cleaner|security\s+guard|social\s+worker|chartered\s+accountant|accountant|civil\s+engineer|mechanical\s+engineer|electrical\s+engineer|senior\s+software\s+engineer|software\s+engineer|software\s+developer|full[- ]?stack\s+developer|mobile\s+developer|data\s+engineer|devops\s+engineer)\b/i;

export function parseRelocationContextFromMessages(
  messagesText: string,
  fallback: {
    applicantName?: string;
    email?: string;
    phone?: string;
    destinationCountry?: string;
  } = {},
): RelocationContextInput {
  const clean = messagesText || '';

  const nameMatch =
    clean.match(/^([A-Z][A-Za-z\s.'-]{2,45})\s+wants\s+to\s+relocate/im) ||
    clean.match(/(?:Applicant|Candidate|Full)\s*Name\s*[:=-]\s*([^\n|]+)/i);

  const destMatch =
    clean.match(/relocate\s+abroad\s+to\s+\*{0,2}([^*(\n|,]+?)\*{0,2}(?:\s*\(|\s+as\b|\n|$)/i) ||
    clean.match(/(?:Target\s+Country|Destination\s+Country|Target\s+Destination)\s*[:=-]\s*([^\n|]+)/i);

  const profExplicitMatch =
    clean.match(/(?:^|\n)\s*-?\s*\*{0,2}(?:Profession(?:\s*\/\s*(?:Target\s+)?Occupation)?|Target\s+(?:Job\s+)?Role|Occupation|Job\s+Title)\*{0,2}\s*[:=-]\s*\*{0,2}([^\n|*]+)\*{0,2}/i) ||
    clean.match(/relocate\s+abroad[^\n]*?\bas\s+(?:a|an)\s+\*{0,2}([A-Za-z][A-Za-z0-9\s/&+-]{2,50}?)\*{0,2}(?=\s*\(|\s+to\b|\.|,|\n|$)/i);

  const profFallbackMatch = clean.match(UNIVERSAL_OCCUPATION_PATTERN);
  const nationalityMatch = clean.match(/Nationality\s*[:=-]\s*([^,)\n|]+)/i);
  const purposeMatch = clean.match(/(?:Relocation\s+)?Purpose\s*[:=-]\s*([^)\n|]+)/i);

  const emailMatch =
    clean.match(/Contact:\s*Email\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i) ||
    clean.match(/\b([a-zA-Z0-9._%+-]+@(?!nexora\.ai\b)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/i);
  const phoneMatch =
    clean.match(/Phone\s*[:=]?\s*(\+?[\d\s\-()]{7,18}\d)/i) ||
    clean.match(/(\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4})/);

  const notesMatch = clean.match(
    /(?:Additional\s+Relocation[^:\n]*|Qualification\s+Info[^:\n]*|Additional\s+Notes[^:\n]*|Applicant\s+Background[^:\n]*)\s*:\s*([\s\S]+)/i,
  );
  const rawNotes = (notesMatch?.[1] || clean)
    .replace(/\[(?:DRAFT_RELOCATION_DOSSIER|DRAFT_CV|INTERVIEW_FIRST|DO_NOT_DRAFT_NEW_DOCUMENT)\]/gi, '')
    .trim();

  const profession = (
    profExplicitMatch?.[1] ||
    profFallbackMatch?.[0] ||
    'Skilled Professional'
  )
    .replace(/\*\*/g, '')
    .trim();

  return {
    applicantName: (nameMatch?.[1] || fallback.applicantName || 'Relocation Applicant').trim(),
    profession,
    nationality: nationalityMatch?.[1]?.trim() || 'South African / International',
    destinationCountry: getDisplayCountryName(destMatch?.[1] || fallback.destinationCountry),
    relocationPurpose: purposeMatch?.[1]?.trim() || 'Work / Skilled Employer Visa Sponsorship',
    email: emailMatch?.[1]?.trim() || fallback.email,
    phone: phoneMatch?.[1]?.trim() || fallback.phone,
    notes: rawNotes.slice(0, 5000),
  };
}

export async function buildRelocationDocumentPackage(params: {
  customerId: string;
  userUid: string;
  context: RelocationContextInput;
  generateDossier: boolean;
  generateRelocationCv: boolean;
}): Promise<{
  dossier?: GeneratedDocumentResult;
  relocationCv?: GeneratedDocumentResult;
  usedUploadedCv: boolean;
}> {
  const ctx: RelocationContextInput = { ...params.context };
  let usedUploadedCv = false;

  const savedVisaDocs = platformStore
    .getState()
    .supportingDocuments.filter(
      (d) =>
        (d.userUid === params.userUid || d.userUid === params.customerId) &&
        (d.agentType === 'VISA_AGENT' || d.docType === 'CV'),
    );
  const existingCvDoc = savedVisaDocs.find((d) => d.docType === 'CV');
  if (existingCvDoc && !ctx.uploadedCvText) {
    const txt = await extractTextFromStoredInvestorDoc(existingCvDoc.storedFileName, existingCvDoc.fileName);
    if (txt.length >= 40) {
      ctx.uploadedCvText = txt;
      usedUploadedCv = true;
    }
  }

  const sector = classifyOccupationSector(ctx.profession, `${ctx.notes || ''} ${ctx.uploadedCvText || ''}`);
  const sectorLabel = formatSectorLabel(sector);
  const countryKey = normalizeCountryKey(ctx.destinationCountry);
  const pathways = visaRelocationService.getVisaPathways(ctx.destinationCountry, ctx.profession, ctx.notes);
  const baseChecklist = getOccupationLicensingChecklist(sector, countryKey);

  const persistVisaDoc = (docType: string, label: string, doc: GeneratedDocumentResult): void => {
    try {
      const state = platformStore.getState();
      state.supportingDocuments = state.supportingDocuments.filter(
        (d) =>
          !(
            d.userUid === params.userUid &&
            d.agentType === 'VISA_AGENT' &&
            d.docType === docType
          ),
      );
      state.supportingDocuments.unshift({
        id: `sdoc-${crypto.randomUUID().slice(0, 10)}`,
        userUid: params.userUid,
        agentType: 'VISA_AGENT',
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
      logger.warn({ err, docType }, 'Failed to persist generated relocation doc');
    }
  };

  let dossier: GeneratedDocumentResult | undefined;
  let relocationCv: GeneratedDocumentResult | undefined;
  const tasks: Array<Promise<void>> = [];

  if (params.generateDossier) {
    tasks.push(
      (async () => {
        const prompt = `Draft a crisp, employer- and sponsor-ready International Relocation & Visa Pathway Dossier JSON for ${ctx.applicantName}.
NEVER invent licenses, exam scores, degrees, or employers not present in the applicant's background!

APPLICANT RELOCATION BRIEF:
- Full Name: ${ctx.applicantName}
- Profession / Target Occupation: ${ctx.profession}
- Sector: ${sectorLabel}
- Nationality: ${ctx.nationality}
- Target Destination: ${ctx.destinationCountry}
- Relocation Purpose: ${ctx.relocationPurpose}
- Primary Official Visa Routes: ${pathways.map((p) => p.pathwayName).join('; ')}
${ctx.uploadedCvText ? `\nUPLOADED CV EXTRACT:\n${ctx.uploadedCvText.slice(0, 3500)}` : ''}
\nAPPLICANT BACKGROUND & QUALIFICATIONS:\n${ctx.notes || 'Not provided'}

Return STRICT JSON ONLY:
{
  "headline": "1 crisp headline (max 15 words) tailored to this profession & destination",
  "executiveProfile": "2 strong, sponsor-facing paragraphs summarizing their verified qualifications, hands-on experience, licensing status, and readiness to relocate to ${ctx.destinationCountry}",
  "roadmapSteps": [
    {"title": "2-3 word step", "subtitle": "concise 6-9 word milestone tailored to this profession"}
  ],
  "sponsorshipPitchBullets": [
    "3-4 verified sponsor-ready highlights grounded in the applicant's actual experience"
  ],
  "calloutHighlight": "1 concise closing highlight confirming visa pathway readiness and immediate sponsorship availability"
}
Provide exactly 4 roadmapSteps.`;

        const ai = await callOpenClawJson(
          prompt,
          params.customerId,
          'You are an International Mobility & Visa Relocation Advisor supporting all professions (Nursing, Caregiving, Teaching, Skilled Trades, Healthcare, Business, Tech). Output ONLY valid JSON. Never fabricate credentials.',
        );

        const dossierOpts: RelocationDossierOptions = {
          applicantName: ctx.applicantName,
          profession: ctx.profession,
          sectorLabel,
          nationality: ctx.nationality,
          destinationCountry: ctx.destinationCountry,
          relocationPurpose: ctx.relocationPurpose,
          email: ctx.email,
          phone: ctx.phone,
          headline:
            (typeof ai?.headline === 'string' && ai.headline.trim()) ||
            `${ctx.profession} — International Relocation & Visa Sponsorship Candidate (${ctx.destinationCountry})`,
          executiveProfile:
            (typeof ai?.executiveProfile === 'string' && ai.executiveProfile.trim()) ||
            `${ctx.applicantName} is a dedicated ${ctx.profession} (${ctx.nationality}) seeking sponsored international relocation to ${ctx.destinationCountry} under the ${pathways[0]?.pathwayName || 'Skilled Work Visa'} route. ${ctx.notes ? ctx.notes.slice(0, 480) : `Bringing practical experience in ${sectorLabel}, ${ctx.applicantName} is preparing full regulatory and licensing documentation for rapid employer onboarding.`}`,
          roadmapSteps:
            Array.isArray(ai?.roadmapSteps) && ai.roadmapSteps.length >= 4
              ? ai.roadmapSteps.slice(0, 4).map((s: any) => ({
                  title: String(s?.title || 'Milestone'),
                  subtitle: String(s?.subtitle || ''),
                }))
              : undefined,
          pathways: pathways.map((p) => ({
            pathwayName: p.pathwayName,
            category: p.category,
            estimatedProcessing: p.estimatedProcessing,
            officialPortalUrl: p.officialPortalUrl,
            keyRequirements: p.keyRequirements,
          })),
          checklist: baseChecklist.map((c) => ({
            item: c.item,
            detail: c.detail,
            status: c.required ? 'Required' : 'Recommended',
          })),
          sponsorshipPitchBullets:
            Array.isArray(ai?.sponsorshipPitchBullets) && ai.sponsorshipPitchBullets.length > 0
              ? ai.sponsorshipPitchBullets.map(String).filter(Boolean).slice(0, 5)
              : [
                  `Targeted occupation: ${ctx.profession} (${sectorLabel}) eligible for ${pathways[0]?.pathwayName || 'employer visa sponsorship'}.`,
                  `Ready for structured onboarding, credential verification, and compliance checks in ${ctx.destinationCountry}.`,
                  `Actively pursuing licensed sponsors offering long-term international placement and relocation support.`,
                ],
          calloutHighlight:
            (typeof ai?.calloutHighlight === 'string' && ai.calloutHighlight.trim()) ||
            `Prepared for ${pathways[0]?.pathwayName || 'international sponsorship'} in ${ctx.destinationCountry} — ready for sponsor interviews, credential checks, and Certificate of Sponsorship / work permit processing.`,
        };

        dossier = await documentGeneratorService.generateRelocationDossierPdf(dossierOpts);
        persistVisaDoc('RELOCATION_DOSSIER', 'Relocation & Visa Pathway Dossier', dossier);
      })(),
    );
  }

  if (params.generateRelocationCv) {
    tasks.push(
      (async () => {
        const cvOpts = await generateStructuredCvOptionsWithAI(
          {
            candidateName: ctx.applicantName,
            targetRole: ctx.profession,
            email: ctx.email,
            phone: ctx.phone,
            location: `${ctx.nationality} → Relocating to ${ctx.destinationCountry}`,
            notes: ctx.notes,
            uploadedCvText: ctx.uploadedCvText,
          },
          params.customerId,
          false,
        );
        relocationCv = await documentGeneratorService.generateCvPdf(cvOpts);
        persistVisaDoc('CV', `${ctx.profession} — International Relocation CV`, relocationCv);
      })(),
    );
  }

  await Promise.all(tasks);
  return { dossier, relocationCv, usedUploadedCv };
}
