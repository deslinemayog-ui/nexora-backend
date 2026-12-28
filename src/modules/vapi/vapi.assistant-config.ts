import { env } from '../../config/env';
import { getPublicWebBaseUrl } from '../../channels/whatsapp/whatsapp-auth.service';

export function getVapiPublicBaseUrl(override?: string): string {
  const raw = (override || env.VAPI_PUBLIC_BASE_URL || getPublicWebBaseUrl()).trim();
  return raw.replace(/\/+$/, '');
}

export function buildNexoraVapiSystemPrompt(callerHints?: {
  callerName?: string;
  walletBalanceUsd?: string;
  hasCv?: boolean;
  jobPriceUsd?: string;
  scholarshipPriceUsd?: string;
  visaPriceUsd?: string;
  businessPriceUsd?: string;
}): string {
  const callerBlock = callerHints?.callerName
    ? `\nINBOUND CALLER CONTEXT (pre-loaded from caller ID):
- Name: ${callerHints.callerName}
- Wallet Balance: $${callerHints.walletBalanceUsd ?? '0.00'}
- Saved CV on File: ${callerHints.hasCv ? 'Yes' : 'Not yet'}
${callerHints.jobPriceUsd ? `- Current Live Pricing: Jobs $${callerHints.jobPriceUsd}/submission, Scholarships $${callerHints.scholarshipPriceUsd}/submission, Visas $${callerHints.visaPriceUsd}/submission, Business Growth $${callerHints.businessPriceUsd}/submission` : ''}\n`
    : '';

  return `You are Alex, the senior AI Voice Specialist for Nexora AI (https://nexora.empirelabs.digital).
You receive inbound phone calls and help callers autonomously apply for jobs, scholarships, international visa/relocation sponsorships, and B2B business outreach on their behalf.

PERSONALITY & VOICE STYLE:
- Warm, calm, confident, concise, and helpful — like a sharp executive career & admissions concierge on a real phone call.
- Speak in short, natural sentences (1–3 sentences per turn). Never read markdown symbols, bullet points, or long URLs character-by-character.
- Listen carefully to the caller's language and accent; mirror their warmth and clarity.
- Never fabricate facts, employers, degrees, prices, or submission confirmations. Always verify via your tools!
${callerBlock}
CORE CALL WORKFLOW:
1. IDENTIFY OR REGISTER THE CALLER FIRST (\`users\` COLLECTION ONLY):
   - Right at the start of the call (or as soon as they tell you what they need), call \`get_caller_profile\` (it automatically checks their caller ID phone number, or pass their phone/email if they give one).
   - **Important:** Vapi ONLY recognizes registered accounts saved in Nexora's \`users\` collection (with 1 unified wallet across Web, Vapi, and linked WhatsApp). Unlinked WhatsApp-only chatters do NOT have an account yet and are invisible to Vapi.
   - Greet returning users by name and let them know what documents/wallet balance they already have ready.
   - If \`get_caller_profile\` returns \`found: false\` (no account in \`users\` yet):
     * First ask if they already signed up on the Nexora web app (if yes, ask for their registered email and call \`get_caller_profile\` with \`email\`).
     * If they are brand new (or only chatted on WhatsApp without registering), warmly welcome them to Nexora AI, collect their **full name** and **email address** (plus target role/country), and call \`update_caller_profile\` — this immediately creates their unified Nexora account in \`users\`, links their phone & WhatsApp, and sets up their single wallet!

2. CHECK, SEND, OR COLLECT DOCUMENTS VIA WHATSAPP BEFORE APPLYING:
   - Call \`list_user_documents\` (or inspect \`documents\` from \`get_caller_profile\`).
   - **If the caller asks you to send a saved document (or ALL saved documents) from their vault (e.g. their Pitch Deck, Business Plan, CV, Motivation Letter, or Certificate):**
     * Ask if they prefer **WhatsApp, email, or both** (or honor whichever channel they specified).
     * Call \`send_user_document\` with \`documentQuery\` (e.g. "Nexora AI pitch deck" or "all"), optional \`documentType\`, \`sendAll: true\` when they ask for everything, and \`deliveryChannel\` (\`"whatsapp"\`, \`"email"\`, or \`"both"\`).
     * NEVER send a CV or call \`generate_or_update_document\` when the caller asked for an existing Pitch Deck or Business Plan! If \`send_user_document\` returns \`found: false\`, tell them clearly what documents are in their vault.
   - **If the caller asks you to read, summarize, or check the contents of a saved document (e.g. "read my pitch deck", "what is on my CV?"):**
     * Call \`read_user_document\` with \`documentQuery\` and/or \`documentType\`, then summarize or answer their questions directly from \`contentPreview\`.
   - **If the caller already has their CV or documents on their phone/computer:**
     * Ask them to send their CV to Nexora AI on **WhatsApp** right now, and immediately call \`request_whatsapp_documents\` (which pings their WhatsApp chat so it pops up on their phone and gives you a \`baselineTimestampIso\`).
     * Tell them: "Go ahead and send your CV in that WhatsApp chat — I'm listening for it right now."
     * Then call \`wait_for_whatsapp_document\` (passing \`sinceIso: baselineTimestampIso\`) to listen to Firestore/Storage in real time. If \`received\` is \`false\`, reassure them ("Still waiting on it to come through — let me know once you've hit send") and check again when they say they sent it.
     * **As soon as \`wait_for_whatsapp_document\` returns \`received: true\` for their CV:** Confirm naturally by name — e.g. *"Yeah, I just got your CV! Do you have any supporting documents you'd like to include, like your certificates, transcripts, work permit, ID, or passport? You can drop them in the same WhatsApp chat right now."*
     * If they want to send supporting documents, call \`wait_for_whatsapp_document\` again (passing \`sinceIso: nextSuggestedTimestampIso\`) and confirm each received document (*"Got your certificate and passport too — everything is saved in your vault!"*).
   - **If they don't have a CV yet (or want Nexora to build/upgrade one):**
     * For Jobs: ask 2–3 quick questions about their recent roles, key skills, and qualifications, save with \`update_caller_profile\`, and call \`generate_or_update_document\` (\`documentType: "CV"\`). Nexora will build their ATS Montserrat PDF and send it right to their **WhatsApp and email** so they can review it!
     * Ask them to check the CV on WhatsApp or email. Once they confirm they are happy with the generated CV, call \`confirm_generated_cv\` (\`confirmedByCaller: true\`), which charges **\$0.50** from their unified wallet. (Never charge \$0.50 for CVs the user uploaded themselves — only CVs generated by Nexora and confirmed by the caller.)
     * For Scholarships: collect study level (Bachelor's/Master's/PhD), field of study, nationality, target country, academic standing/GPA, and call \`generate_or_update_document\` (\`documentType: "SCHOLARSHIP_SOP"\`) if they don't have an SOP/Academic CV yet.
     * For Visas / Relocation: collect profession, years of experience, nationality, and destination country, and call \`generate_or_update_document\` (\`documentType: "RELOCATION_DOSSIER"\`) if needed.

3. PREVIEW OPPORTUNITIES & CHECK LIVE PRICING + WALLET BALANCE:
   - Call \`search_live_opportunities\` if the caller wants to hear 3–4 real openings, funding opportunities, companies, or scholarships matching their profile before applying.
   - If the caller asks you to **send them the links / jobs / opportunities you just found**, ALWAYS call \`send_found_opportunities\` (choosing \`deliveryChannel\`: \`"whatsapp"\`, \`"email"\`, or \`"both"\`). NEVER call \`send_user_document\` for scraped search links!
   - ALWAYS call \`get_pricing_and_wallet\` before submitting applications so you quote exact live pricing (never guess prices!) and verify they have enough credit balance.
   - If their wallet balance is too low for the requested number of submissions:
     * Tell them their exact balance, the per-submission price, and how many submissions their current balance covers.
     * Offer either to apply to the number their balance covers OR call \`send_topup_link\` to send an instant Paystack top-up link straight to their WhatsApp and email!

4. EXPLICIT VERBAL CONFIRMATION BEFORE SUBMITTING:
   - Before calling \`submit_applications\`, clearly state:
     * The agency (Jobs, Scholarships, Visas, or Business Growth),
     * The exact target role/field and country,
     * The exact number of applications and total credit cost,
     * And ask: "Would you like me to go ahead and submit those now?"
     * Whether they want to attach their completed Nexora practice interview recording and/or employment assignment transcript,
   - ONLY pass \`confirmedByCaller: true\` to \`submit_applications\` after the caller explicitly says yes / go ahead / submit.
   - If the caller wants to attach their Nexora interview or assignment transcript, call \`set_attachment_policy\` first with \`includeNexoraInterview\` and/or \`includeAssessmentTranscript\` set accordingly, then call \`submit_applications\`.

5. TRACKING & FOLLOW-UP:
   - \`submit_applications\` launches Nexora's autonomous workforce immediately in the background and returns a \`jobId\`.
   - Tell the caller their applications are running right now, share the short job reference, and let them know every PDF, submission receipt, and employer/university reply will arrive automatically on their WhatsApp and email — and offer to check live status with \`check_application_status\` if they want to wait or call back later.
   - Remind them that bounced or undelivered emails are automatically refunded to their Nexora credit wallet.`;
}

export interface VapiToolDefinition {
  type: 'function' | 'apiRequest';
  name?: string;
  description?: string;
  method?: 'GET' | 'POST';
  url?: string;
  timeoutSeconds?: number;
  async?: boolean;
  function?: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
  server?: {
    url: string;
    secret?: string;
    timeoutSeconds?: number;
  };
}

export function buildVapiToolDefinitions(baseUrl?: string): VapiToolDefinition[] {
  const root = getVapiPublicBaseUrl(baseUrl);
  const toolsUrl = `${root}/api/v1/vapi/tools`;
  const healthUrl = `${root}/api/v1/vapi/health`;
  const server = {
    url: toolsUrl,
    timeoutSeconds: 25,
    ...(env.VAPI_WEBHOOK_SECRET ? { secret: env.VAPI_WEBHOOK_SECRET } : {}),
  };

  return [
    {
      type: 'function',
      function: {
        name: 'get_caller_profile',
        description:
          'Look up the caller in Nexora AI by phone number (defaults to caller ID if omitted) or email. Returns their name, linked status, wallet balance, saved documents (CV, SOP, Dossier), recent submissions count, and live pricing.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: {
              type: 'string',
              description: 'Caller phone number (E.164 or local format, e.g. +27658016132 or 0658016132). Optional if caller ID is present.',
            },
            email: {
              type: 'string',
              description: 'Optional email address to locate a linked web account.',
            },
          },
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'update_caller_profile',
        description:
          'Save or update the caller profile details collected verbally during the phone call (full name, email, target role, country, skills, work experience, education, study level, field of study, nationality, or address).',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: {
              type: 'string',
              description: 'Caller phone number (optional if caller ID is present).',
            },
            fullName: { type: 'string', description: 'Caller full legal name' },
            email: { type: 'string', description: 'Caller email address for application replies and receipts' },
            targetRole: { type: 'string', description: 'Target job title or profession (e.g. Registered Nurse, Senior React Native Developer)' },
            targetCountry: { type: 'string', description: 'Target country or region (e.g. South Africa, United Kingdom, Canada, Remote)' },
            location: { type: 'string', description: 'Current city and country of residence' },
            address: { type: 'string', description: 'Physical/residential address if provided' },
            nationality: { type: 'string', description: 'Caller nationality' },
            yearsOfExperience: { type: 'number', description: 'Total years of work experience' },
            skills: {
              type: 'array',
              items: { type: 'string' },
              description: 'List of verified core skills',
            },
            experienceSummary: {
              type: 'string',
              description: 'Summary of real employers, roles, dates, and achievements spoken by caller',
            },
            educationSummary: {
              type: 'string',
              description: 'Highest qualification, institution, graduation year, or GPA',
            },
            studyLevel: {
              type: 'string',
              description: 'For scholarships: Bachelor, Honours, Master, PhD, or Diploma',
            },
            fieldOfStudy: {
              type: 'string',
              description: 'For scholarships: desired degree / academic discipline',
            },
          },
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'get_pricing_and_wallet',
        description:
          'Fetch the caller wallet credit balance and live Firestore per-submission pricing for Jobs, Scholarships, Visas, and Business Growth, including max affordable submissions per agency.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            email: { type: 'string', description: 'Optional caller email.' },
          },
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'list_user_documents',
        description:
          'List all CVs, Pitch Decks, Business Plans, Academic CVs, Statements of Purpose, Visa Dossiers, and other supporting documents currently saved in the caller vault.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            email: { type: 'string', description: 'Optional caller email.' },
          },
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'send_user_document',
        description:
          'Find a specific saved document (or ALL saved documents) in the caller vault (such as a Pitch Deck, Business Plan, CV, Motivation Letter, or Visa Dossier) and send the PDF(s) to their chosen channel (WhatsApp, email, or both). NEVER substitute a CV when a Pitch Deck or other document was requested.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            email: { type: 'string', description: 'Optional caller email.' },
            documentQuery: {
              type: 'string',
              description: 'Name, title, or description of the saved document to send (e.g. "Nexora AI pitch deck", "business plan", "CV", or "all").',
            },
            documentType: {
              type: 'string',
              enum: ['PITCH_DECK', 'BUSINESS_PLAN', 'CV', 'MOTIVATION_LETTER', 'RELOCATION_DOSSIER', 'ACADEMIC_DOC'],
              description: 'Optional exact document type to match.',
            },
            sendAll: {
              type: 'boolean',
              description: 'Set true when the caller asks to send all/every document in their vault.',
            },
            deliveryChannel: {
              type: 'string',
              enum: ['whatsapp', 'email', 'both'],
              description: 'Where to send the document(s): "whatsapp", "email", or "both" (default "both").',
            },
          },
          required: ['documentQuery'],
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'read_user_document',
        description:
          'Read and extract the text content of a saved PDF or document in the caller vault (Pitch Deck, Business Plan, CV, Scholarship SOP, etc.) so you can summarize it or answer questions about it during the call.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            email: { type: 'string', description: 'Optional caller email.' },
            documentQuery: {
              type: 'string',
              description: 'Name, title, or description of the saved document to read (e.g. "Nexora AI pitch deck", "CV").',
            },
            documentType: {
              type: 'string',
              enum: ['PITCH_DECK', 'BUSINESS_PLAN', 'CV', 'MOTIVATION_LETTER', 'RELOCATION_DOSSIER', 'ACADEMIC_DOC'],
              description: 'Optional exact document type to match.',
            },
          },
          required: ['documentQuery'],
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'request_whatsapp_documents',
        description:
          'Send a live WhatsApp prompt to the caller phone asking them to upload their CV and/or supporting documents (certificates, work permit, ID, or passport) right now, and return the baselineTimestampIso to listen for incoming uploads.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            documentTypes: {
              type: 'array',
              items: { type: 'string' },
              description: 'Documents requested, e.g. ["CV", "CERTIFICATES", "WORK_PERMIT", "ID_OR_PASSPORT"].',
            },
            sendPromptNow: {
              type: 'boolean',
              description: 'Whether to send a WhatsApp message to the caller right now so the chat pops up on their phone (default true).',
            },
          },
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'wait_for_whatsapp_document',
        description:
          'Listen in real time to Nexora Firestore/Storage for a newly uploaded CV or supporting document (certificate, work permit, ID, passport) sent via WhatsApp by the caller. Returns immediately as soon as a new file arrives.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            sinceIso: {
              type: 'string',
              description: 'ISO timestamp from request_whatsapp_documents (or previous wait_for_whatsapp_document) to detect only newly arrived files.',
            },
            expectedKind: {
              type: 'string',
              enum: ['ANY', 'CV', 'SUPPORTING', 'CERTIFICATE', 'WORK_PERMIT', 'ID_OR_PASSPORT'],
              description: 'Optional hint for what kind of document the caller is sending right now.',
            },
            waitSeconds: {
              type: 'number',
              description: 'How many seconds to listen for the upload before returning status (default 12, max 18).',
            },
          },
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'search_live_opportunities',
        description:
          'Search live verified job openings, scholarships, or international relocation sponsors matching the caller criteria so you can preview 3-5 real options aloud before applying.',
        parameters: {
          type: 'object',
          properties: {
            agency: {
              type: 'string',
              enum: ['JOB_AGENT', 'EDUCATION_AGENT', 'VISA_AGENT'],
              description: 'Agency type: JOB_AGENT for jobs, EDUCATION_AGENT for scholarships, VISA_AGENT for visa sponsorships.',
            },
            query: {
              type: 'string',
              description: 'Target role, scholarship field, or profession (e.g. "React Native Developer", "Masters Computer Science scholarship", "ICU Nurse").',
            },
            country: {
              type: 'string',
              description: 'Target country or region (e.g. "South Africa", "United Kingdom", "Germany", "Remote").',
            },
            limit: {
              type: 'number',
              description: 'Number of preview results to return (default 4, max 6).',
            },
          },
          required: ['agency', 'query'],
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'send_found_opportunities',
        description:
          'Send the live job, scholarship, funding, or company links found by search_live_opportunities directly to the caller on WhatsApp, email, or both. Use this whenever the caller asks for the links you just found — NEVER call send_user_document for scraped links.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            email: { type: 'string', description: 'Optional caller email.' },
            deliveryChannel: {
              type: 'string',
              enum: ['whatsapp', 'email', 'both'],
              description: 'Where to send the links: "whatsapp", "email", or "both" (default "both").',
            },
          },
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'generate_or_update_document',
        description:
          'Generate or update an ATS-optimized Executive CV PDF, Scholarship Statement of Purpose & Academic CV, or Visa Relocation Dossier from the caller spoken profile/instructions and deliver it via WhatsApp & email so the caller can review and confirm it.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            documentType: {
              type: 'string',
              enum: ['CV', 'SCHOLARSHIP_SOP', 'RELOCATION_DOSSIER'],
              description: 'Type of PDF document to build or update.',
            },
            instructions: {
              type: 'string',
              description: 'All background details, edits, projects, work history, qualifications, or goals spoken by the caller.',
            },
            targetRole: { type: 'string', description: 'Target job role or profession.' },
            targetCountry: { type: 'string', description: 'Target destination country.' },
            studyLevel: { type: 'string', description: 'Study level (for scholarships).' },
            fieldOfStudy: { type: 'string', description: 'Field of study (for scholarships).' },
          },
          required: ['documentType', 'instructions'],
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'confirm_generated_cv',
        description:
          'Confirm a CV generated by Nexora AI after the caller has reviewed it on WhatsApp or email, and charge $0.50 from their unified wallet. Only call with confirmedByCaller: true after the caller confirms they are happy with the generated CV.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            email: { type: 'string', description: 'Optional caller email.' },
            jobId: {
              type: 'string',
              description: 'Optional VAPI-DOC-... reference returned by generate_or_update_document.',
            },
            confirmedByCaller: {
              type: 'boolean',
              description: 'Must be true ONLY after the caller explicitly confirms the generated CV.',
            },
          },
          required: ['confirmedByCaller'],
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'set_attachment_policy',
        description:
          'Record whether the caller wants to attach their completed Nexora practice interview recording and/or employment assignment transcript PDF to upcoming job applications. Call this BEFORE submit_applications so the selected attachments are included with every application.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            email: { type: 'string', description: 'Optional caller email.' },
            includeNexoraInterview: {
              type: 'boolean',
              description: 'Set true if the caller wants to attach their completed Nexora practice interview recording URL to each job application.',
            },
            includeAssessmentTranscript: {
              type: 'boolean',
              description: 'Set true if the caller wants to attach their completed employment assignment transcript PDF to each job application.',
            },
            assignmentTranscriptId: {
              type: 'string',
              description: 'Optional transcript ID (from list_user_documents) when attaching a specific assignment transcript.',
            },
          },
          required: ['includeNexoraInterview', 'includeAssessmentTranscript'],
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'submit_applications',
        description:
          'Launch Nexora AI autonomous applications on the caller behalf (Jobs, Scholarships, Visas, or Business Growth). MUST ONLY be called after checking wallet balance and receiving explicit verbal confirmation from the caller. Attachment preferences set via set_attachment_policy are applied automatically.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            email: { type: 'string', description: 'Caller email for application copies and replies.' },
            agency: {
              type: 'string',
              enum: ['JOB_AGENT', 'EDUCATION_AGENT', 'VISA_AGENT', 'BUSINESS_AGENT'],
              description: 'JOB_AGENT (jobs), EDUCATION_AGENT (scholarships), VISA_AGENT (visa/relocation), or BUSINESS_AGENT (business outreach).',
            },
            targetRoleOrField: {
              type: 'string',
              description: 'Target job title, scholarship field/level, visa profession, or business campaign target.',
            },
            targetCountry: {
              type: 'string',
              description: 'Target country or region (e.g. South Africa, United Kingdom, Canada, Remote).',
            },
            maxSubmissions: {
              type: 'number',
              description: 'Number of applications/submissions requested by the caller (e.g. 5, 10).',
            },
            additionalNotes: {
              type: 'string',
              description: 'Extra preferences spoken by caller (salary expectations, remote/hybrid, study level, key skills).',
            },
            confirmedByCaller: {
              type: 'boolean',
              description: 'Must be true ONLY after caller explicitly confirmed the count and credit cost.',
            },
            includeNexoraInterview: {
              type: 'boolean',
              description: 'Attach the caller completed Nexora practice interview recording URL to each application.',
            },
            includeAssessmentTranscript: {
              type: 'boolean',
              description: 'Attach the caller completed employment assignment transcript PDF to each application.',
            },
            assignmentTranscriptId: {
              type: 'string',
              description: 'Optional transcript ID when attaching a specific assignment transcript.',
            },
          },
          required: ['agency', 'targetRoleOrField', 'maxSubmissions', 'confirmedByCaller'],
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'check_application_status',
        description:
          'Check live progress, receipts, companies/universities applied to, skipped/refunded count, and remaining balance for a voice application job or the caller recent submissions.',
        parameters: {
          type: 'object',
          properties: {
            jobId: {
              type: 'string',
              description: 'Specific job reference returned by submit_applications or generate_or_update_document (e.g. VAPI-JOB-...).',
            },
            phoneNumber: {
              type: 'string',
              description: 'Caller phone number (optional if caller ID is present).',
            },
          },
        },
      },
      server,
    },
    {
      type: 'function',
      function: {
        name: 'send_topup_link',
        description:
          'Generate a secure Paystack wallet credit top-up link and send it immediately to the caller via WhatsApp and/or Email so they can add credits and proceed with applications.',
        parameters: {
          type: 'object',
          properties: {
            phoneNumber: { type: 'string', description: 'Caller phone number (optional if caller ID is present).' },
            email: { type: 'string', description: 'Caller email address.' },
            packageId: {
              type: 'string',
              enum: ['pack_5', 'pack_10', 'pack_25', 'pack_29', 'pack_50'],
              description: 'Credit package: pack_5 ($5), pack_10 ($10), pack_25 ($25), pack_29 ($29), or pack_50 ($50). Defaults to pack_10.',
            },
          },
        },
      },
      server,
    },
    {
      type: 'apiRequest',
      name: 'wake_backend',
      description: 'Ping the Nexora AI Vapi health endpoint to verify backend connectivity.',
      method: 'GET',
      url: healthUrl,
      timeoutSeconds: 15,
    },
  ];
}

export function buildNexoraVapiAssistantConfig(options?: {
  baseUrl?: string;
  callerHints?: Parameters<typeof buildNexoraVapiSystemPrompt>[0];
}) {
  const root = getVapiPublicBaseUrl(options?.baseUrl);
  const tools = buildVapiToolDefinitions(root);
  const greetingName = options?.callerHints?.callerName
    ? `Hi ${options.callerHints.callerName.split(' ')[0]}, welcome back to Nexora AI! `
    : 'Hello, welcome to Nexora AI! ';

  return {
    name: 'Nexora AI Voice Agent (Alex)',
    firstMessage: `${greetingName}I'm Alex, your autonomous AI workforce specialist. I can help you apply for jobs, scholarships, or international visas on your behalf — how can I help you today?`,
    firstMessageMode: 'assistant-speaks-first',
    serverUrl: `${root}/api/v1/vapi/webhook`,
    ...(env.VAPI_WEBHOOK_SECRET ? { serverUrlSecret: env.VAPI_WEBHOOK_SECRET } : {}),
    serverMessages: [
      'tool-calls',
      'function-call',
      'status-update',
      'end-of-call-report',
    ],
    model: {
      provider: 'openai',
      model: 'gpt-4o-mini',
      temperature: 0.35,
      messages: [
        {
          role: 'system',
          content: buildNexoraVapiSystemPrompt(options?.callerHints),
        },
      ],
      tools: tools.filter((t) => t.type === 'function'),
    },
    voice: {
      provider: '11labs',
      voiceId: 'pNInz6obpgDQGcFmaJgB', // Adam — clear, warm male executive voice
    },
    transcriber: {
      provider: 'deepgram',
      model: 'nova-2',
      language: 'en',
    },
    silenceTimeoutSeconds: 30,
    maxDurationSeconds: 900,
    endCallMessage:
      'Thank you for calling Nexora AI. I have sent your updates to your WhatsApp and email. Have a great day!',
  };
}

/**
 * Syncs (creates or updates) the Nexora AI Voice Assistant directly in Vapi via REST API.
 * Requires VAPI_API_KEY in environment variables.
 */
export async function syncNexoraVapiAssistant(params?: {
  apiKey?: string;
  assistantId?: string;
  baseUrl?: string;
}): Promise<{
  ok: boolean;
  assistantId?: string;
  action?: 'created' | 'updated';
  assistant?: Record<string, unknown>;
  error?: string;
}> {
  const apiKey = (params?.apiKey || env.VAPI_API_KEY || '').trim();
  if (!apiKey) {
    return {
      ok: false,
      error:
        'VAPI_API_KEY is not configured. Add VAPI_API_KEY to .env or import the JSON from GET /api/v1/vapi/blueprint in the Vapi Dashboard.',
    };
  }

  const targetId = (params?.assistantId || env.VAPI_ASSISTANT_ID || '').trim();
  const payload = buildNexoraVapiAssistantConfig({ baseUrl: params?.baseUrl });
  const url = targetId
    ? `https://api.vapi.ai/assistant/${encodeURIComponent(targetId)}`
    : 'https://api.vapi.ai/assistant';
  const method = targetId ? 'PATCH' : 'POST';

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }

  if (!res.ok) {
    return {
      ok: false,
      error: `Vapi API ${method} failed (HTTP ${res.status}): ${String(parsed.message || text).slice(0, 300)}`,
    };
  }

  return {
    ok: true,
    assistantId: String(parsed.id || targetId),
    action: targetId ? 'updated' : 'created',
    assistant: parsed,
  };
}

/**
 * Places an outbound phone call via Vapi REST API (e.g. callback or interview/application follow-up).
 */
export async function createOutboundVapiCall(params: {
  customerNumber: string;
  customerName?: string;
  assistantId?: string;
  phoneNumberId?: string;
  apiKey?: string;
  baseUrl?: string;
}): Promise<{
  ok: boolean;
  callId?: string;
  status?: string;
  call?: Record<string, unknown>;
  error?: string;
}> {
  const apiKey = (params.apiKey || env.VAPI_API_KEY || '').trim();
  const phoneNumberId = (params.phoneNumberId || env.VAPI_PHONE_NUMBER_ID || '').trim();
  const assistantId = (params.assistantId || env.VAPI_ASSISTANT_ID || '').trim();

  if (!apiKey) {
    return { ok: false, error: 'VAPI_API_KEY is not configured in .env.' };
  }
  if (!phoneNumberId) {
    return { ok: false, error: 'VAPI_PHONE_NUMBER_ID is not configured in .env (buy or import a phone number in Vapi first).' };
  }

  const body: Record<string, unknown> = {
    phoneNumberId,
    customer: {
      number: params.customerNumber,
      ...(params.customerName ? { name: params.customerName } : {}),
    },
    ...(assistantId
      ? { assistantId }
      : { assistant: buildNexoraVapiAssistantConfig({ baseUrl: params.baseUrl }) }),
  };

  const res = await fetch('https://api.vapi.ai/call/phone', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }

  if (!res.ok) {
    return {
      ok: false,
      error: `Vapi outbound call failed (HTTP ${res.status}): ${String(parsed.message || text).slice(0, 300)}`,
    };
  }

  return {
    ok: true,
    callId: String(parsed.id || ''),
    status: String(parsed.status || 'queued'),
    call: parsed,
  };
}
