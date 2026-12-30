import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import pdfParse from 'pdf-parse';
import { AgentType } from '../../database/types';
import type { NexoraRepository } from '../../database/repository';
import type { CustomerService } from '../../core/customer/customer.service';
import type { OrchestratorService } from '../../core/orchestrator/orchestrator.service';
import type { WhatsAppService } from '../../channels/whatsapp/whatsapp.service';
import {
  getPublicWebBaseUrl,
  whatsappAuthService,
  type ResolvedWhatsAppIdentity,
} from '../../channels/whatsapp/whatsapp-auth.service';
import { whatsappAccountSyncService } from '../../channels/whatsapp/whatsapp-account-sync.service';
import { formatWhatsAppFileName } from '../../channels/whatsapp/whatsapp.formatter';
import { env } from '../../config/env';
import { platformStore } from '../platform/platform.store';
import { autonomousWorkerService } from '../../tools/autonomous-worker.service';
import { sendMail } from '../../tools/email.service';
import { jobSearchApiService } from '../../tools/job-search-api.service';
import { paystackService } from '../../tools/paystack.service';
import { buildRelocationDocumentPackage } from '../../tools/relocation-documents.service';
import {
  buildRecruitmentCvPackage,
  buildScholarshipDocumentPackage,
  parseCandidateContextFromMessages,
  parseScholarshipContextFromMessages,
} from '../../tools/scholarship-and-cv-documents.service';
import { logger } from '../../utils/logger';
import {
  buildNexoraVapiAssistantConfig,
  buildNexoraVapiSystemPrompt,
} from './vapi.assistant-config';
import { vapiStore } from './vapi.store';
import type {
  VapiApplicationJob,
  VapiCallMeta,
  VapiToolCall,
  VapiToolResult,
  VapiWebhookRequest,
} from './vapi.types';

export interface VapiServiceDependencies {
  repository: NexoraRepository;
  customerService: CustomerService;
  orchestratorService: OrchestratorService;
  whatsappService: WhatsAppService;
}

/**
 * Normalizes SA & international phone numbers to digits-only E.164 (e.g. "065 801 6132" -> "27658016132",
 * "+27 65 801 6132" -> "27658016132", "+44 7700 900123" -> "447700900123").
 */
export function normalizeVapiPhone(raw?: string): { digits: string; e164: string; last4: string } {
  let digits = String(raw || '').split('@')[0]!.replace(/\D/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  // Convert South African local format 06x/07x/08x (10 digits) or 9-digit mobile to 27...
  if (digits.length === 10 && digits.startsWith('0') && /^[6-8]/.test(digits[1] || '')) {
    digits = `27${digits.slice(1)}`;
  } else if (digits.length === 9 && /^[6-8]/.test(digits[0] || '')) {
    digits = `27${digits}`;
  }
  const e164 = digits ? `+${digits}` : '';
  const last4 = digits.slice(-4);
  return { digits, e164, last4 };
}

export function normalizeAgencyType(raw?: unknown): AgentType {
  const s = String(raw || '').trim().toUpperCase();
  if (s === AgentType.EDUCATION_AGENT || /SCHOLAR|EDUCAT|STUDY|UNIV|DEGREE|BURSAR/.test(s)) {
    return AgentType.EDUCATION_AGENT;
  }
  if (s === AgentType.VISA_AGENT || /VISA|RELOCAT|IMMIGR|SPONSOR/.test(s)) {
    return AgentType.VISA_AGENT;
  }
  if (s === AgentType.INVESTOR_AGENT || /INVEST|FUND|VC|GRANT|ANGEL|CAPITAL|SEED/.test(s)) {
    return AgentType.INVESTOR_AGENT;
  }
  if (s === AgentType.BUSINESS_AGENT || /BUSINESS|GROW|LEAD|SALES|OUTREACH/.test(s)) {
    return AgentType.BUSINESS_AGENT;
  }
  return AgentType.JOB_AGENT;
}

function agencyFriendlyLabel(agentType: AgentType): string {
  switch (agentType) {
    case AgentType.EDUCATION_AGENT:
      return 'Scholarships & Education';
    case AgentType.VISA_AGENT:
      return 'International Visa & Relocation';
    case AgentType.INVESTOR_AGENT:
      return 'Funding, Grants & Investors';
    case AgentType.BUSINESS_AGENT:
      return 'Business Growth & Outreach';
    case AgentType.JOB_AGENT:
    default:
      return 'Job Applications';
  }
}

function parseArgsObject(rawArgs: unknown): Record<string, unknown> {
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs || '{}');
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  if (rawArgs && typeof rawArgs === 'object') {
    return rawArgs as Record<string, unknown>;
  }
  return {};
}

export function extractVapiToolCalls(body: VapiWebhookRequest): VapiToolCall[] {
  const msg = body?.message;
  if (!msg) return [];

  if (Array.isArray(msg.toolCallList) && msg.toolCallList.length > 0) {
    return msg.toolCallList;
  }

  if (Array.isArray(msg.toolWithToolCallList) && msg.toolWithToolCallList.length > 0) {
    return msg.toolWithToolCallList
      .map((entry) => entry?.toolCall)
      .filter((tc): tc is VapiToolCall => Boolean(tc && tc.function?.name));
  }

  if (msg.functionCall?.name) {
    return [
      {
        id: `fn-${crypto.randomUUID().slice(0, 8)}`,
        type: 'function',
        function: {
          name: msg.functionCall.name,
          arguments: msg.functionCall.parameters ?? {},
        },
      },
    ];
  }

  return [];
}

export class VapiVoiceService {
  private readonly deps: VapiServiceDependencies;
  private readonly lastOpportunitiesByCaller = new Map<
    string,
    {
      agency: AgentType;
      query: string;
      country: string;
      items: Array<{
        title: string;
        company?: string;
        location?: string;
        url?: string | null;
        snippet?: string;
      }>;
    }
  >();

  constructor(deps: VapiServiceDependencies) {
    this.deps = deps;
  }

  private saveLatestOpportunities(
    call: VapiCallMeta | undefined,
    payload: {
      agency: AgentType;
      query: string;
      country: string;
      items: Array<{
        title: string;
        company?: string;
        location?: string;
        url?: string | null;
        snippet?: string;
      }>;
    },
  ): void {
    if (payload.items.length === 0) return;
    if (call?.id) this.lastOpportunitiesByCaller.set(`call:${call.id}`, payload);
    const digits = normalizeVapiPhone(call?.customer?.number).digits;
    if (digits) this.lastOpportunitiesByCaller.set(`phone:${digits}`, payload);
    this.lastOpportunitiesByCaller.set('latest', payload);
  }

  private getLatestOpportunities(call: VapiCallMeta | undefined, phoneDigits?: string) {
    if (call?.id && this.lastOpportunitiesByCaller.has(`call:${call.id}`)) {
      return this.lastOpportunitiesByCaller.get(`call:${call.id}`);
    }
    if (phoneDigits && this.lastOpportunitiesByCaller.has(`phone:${phoneDigits}`)) {
      return this.lastOpportunitiesByCaller.get(`phone:${phoneDigits}`);
    }
    const callDigits = normalizeVapiPhone(call?.customer?.number).digits;
    if (callDigits && this.lastOpportunitiesByCaller.has(`phone:${callDigits}`)) {
      return this.lastOpportunitiesByCaller.get(`phone:${callDigits}`);
    }
    return this.lastOpportunitiesByCaller.get('latest');
  }

  /**
   * Resolves ONLY registered Nexora accounts from `users` (or web-linked `nexora_whatsapp_links`).
   * Unlinked WhatsApp-only chatters (`wa_*`) are NEVER exposed to Vapi.
   */
  private async resolveCaller(params: {
    phoneNumber?: string;
    email?: string;
    call?: VapiCallMeta;
    fallbackName?: string;
  }): Promise<
    | {
        found: true;
        identity: ResolvedWhatsAppIdentity;
        customerId: string;
        fullName: string;
        email?: string;
        phoneDigits: string;
        phoneE164: string;
        phoneLast4: string;
        profile: Awaited<ReturnType<CustomerService['getProfileForTenant']>>;
      }
    | {
        found: false;
        phoneDigits: string;
        phoneE164: string;
        phoneLast4: string;
        email?: string;
      }
  > {
    const rawPhone =
      (params.phoneNumber && String(params.phoneNumber).trim()) ||
      (params.call?.customer?.number && String(params.call.customer.number).trim()) ||
      '';
    const rawEmail = (params.email && String(params.email).trim().toLowerCase()) || '';

    const phone = normalizeVapiPhone(rawPhone);
    const registered = await whatsappAccountSyncService.findRegisteredUserByPhoneOrEmail({
      phoneDigits: phone.digits,
      phoneE164: phone.e164,
      email: rawEmail,
    });

    if (!registered) {
      return {
        found: false,
        phoneDigits: phone.digits,
        phoneE164: phone.e164,
        phoneLast4: phone.last4,
        email: rawEmail || undefined,
      };
    }

    const effectiveDigits =
      phone.digits || String(registered.phone || '').replace(/\D/g, '') || registered.userUid;
    const effectiveE164 = phone.e164 || registered.phone || (effectiveDigits ? `+${effectiveDigits}` : '');
    const displayNameHint =
      registered.displayName || params.fallbackName || params.call?.customer?.name || undefined;

    const identity: ResolvedWhatsAppIdentity = {
      phoneDigits: effectiveDigits,
      phoneE164: effectiveE164,
      userUid: registered.userUid,
      isWebLinked: true,
      email: registered.email || rawEmail || undefined,
      displayName: displayNameHint,
    };

    const { customer, profile } = await this.deps.customerService.resolveCustomerFromWhatsApp({
      senderNumberOrJid: effectiveDigits,
      displayName: displayNameHint,
    });

    // Bind session userUid so autonomousWorkerService & CV builders share the exact unified users/{uid}
    autonomousWorkerService.registerSessionUserUid(customer.id, registered.userUid);

    const resolvedName =
      registered.displayName ||
      (profile.fullName && !/^guest|customer|applicant/i.test(profile.fullName) ? profile.fullName : '') ||
      displayNameHint ||
      'Caller';
    const resolvedEmail = registered.email || rawEmail || profile.email || undefined;

    return {
      found: true,
      identity,
      customerId: customer.id,
      fullName: resolvedName,
      email: resolvedEmail,
      phoneDigits: effectiveDigits,
      phoneE164: effectiveE164,
      phoneLast4: phone.last4 || effectiveDigits.slice(-4),
      profile,
    };
  }

  private async getLiveAgencyPricing() {
    const [jobCents, eduCents, visaCents, bizCents] = await Promise.all([
      this.deps.repository.getAgentCostPerSubmissionCents(AgentType.JOB_AGENT),
      this.deps.repository.getAgentCostPerSubmissionCents(AgentType.EDUCATION_AGENT),
      this.deps.repository.getAgentCostPerSubmissionCents(AgentType.VISA_AGENT),
      this.deps.repository.getAgentCostPerSubmissionCents(AgentType.BUSINESS_AGENT),
    ]);
    return {
      JOB_AGENT: { cents: jobCents, usd: (jobCents / 100).toFixed(2) },
      EDUCATION_AGENT: { cents: eduCents, usd: (eduCents / 100).toFixed(2) },
      VISA_AGENT: { cents: visaCents, usd: (visaCents / 100).toFixed(2) },
      BUSINESS_AGENT: { cents: bizCents, usd: (bizCents / 100).toFixed(2) },
    };
  }

  private async resolveVaultDocumentBuffer(doc: {
    storedFileName?: string;
    fileName: string;
    downloadUrl?: string;
  }): Promise<Buffer | null> {
    const candidateNames = [doc.storedFileName, doc.fileName].filter(
      (n): n is string => Boolean(n && n.trim()),
    );
    for (const candidate of candidateNames) {
      const safeBase = path.basename(candidate);
      const localPaths = [
        path.resolve(process.cwd(), 'generated-documents', safeBase),
        path.resolve(process.cwd(), 'uploads/supporting-documents', safeBase),
      ];
      for (const p of localPaths) {
        const buf = await fs.readFile(p).catch(() => null);
        if (buf && buf.byteLength > 0) return buf;
      }
    }
    if (doc.downloadUrl && /^https?:\/\//i.test(doc.downloadUrl)) {
      try {
        const res = await fetch(doc.downloadUrl);
        if (res.ok) {
          const ab = await res.arrayBuffer();
          if (ab.byteLength > 0) return Buffer.from(ab);
        }
      } catch (err) {
        logger.warn({ err, url: doc.downloadUrl }, 'Failed to fetch remote document URL');
      }
    }
    return null;
  }

  private matchVaultDocument<T extends { docType: string; title: string; fileName: string }>(
    docs: T[],
    rawQuery: string,
    rawType: string,
  ): { matched: T | undefined; inferredType: string } {
    const inferredType =
      rawType ||
      (/pitch\s*deck|slide\s*deck|\bdeck\b/i.test(rawQuery)
        ? 'PITCH_DECK'
        : /business\s*plan/i.test(rawQuery)
          ? 'BUSINESS_PLAN'
          : /motivation|sop|statement\s*of\s*purpose|scholarship/i.test(rawQuery)
            ? 'MOTIVATION_LETTER'
            : /relocat|visa\s*dossier/i.test(rawQuery)
              ? 'RELOCATION_DOSSIER'
              : /\bcv\b|resume|curriculum\s*vitae/i.test(rawQuery)
                ? 'CV'
                : '');

    const queryTokens = rawQuery
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2);

    let matched = docs.find((d) => {
      if (inferredType && d.docType !== inferredType) return false;
      if (queryTokens.length === 0) return Boolean(inferredType);
      const hay = `${d.title} ${d.fileName} ${d.docType}`.toLowerCase();
      return queryTokens.every((t) => hay.includes(t));
    });

    if (!matched && inferredType) {
      matched = docs.find((d) => d.docType === inferredType);
    }

    if (!matched && queryTokens.length > 0 && !inferredType) {
      matched = docs.find((d) => {
        const hay = `${d.title} ${d.fileName}`.toLowerCase();
        return queryTokens.some((t) => hay.includes(t));
      });
    }

    return { matched, inferredType };
  }

  private async notifyCallerChannels(params: {
    phoneDigits: string;
    email?: string;
    subject: string;
    whatsappMessage: string;
    emailBody: string;
    pdfPath?: string;
    pdfBuffer?: Buffer;
    pdfFileName?: string;
    pdfCaption?: string;
    deliveryChannel?: 'whatsapp' | 'email' | 'both';
  }): Promise<void> {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;

    const channel = params.deliveryChannel || 'both';
    const sendWa = channel === 'both' || channel === 'whatsapp';
    const sendEmail = channel === 'both' || channel === 'email';

    const resolvedPdfBuffer =
      params.pdfBuffer && params.pdfBuffer.byteLength > 0
        ? params.pdfBuffer
        : params.pdfPath
          ? await fs.readFile(params.pdfPath).catch(() => null)
          : null;

    // 1. WhatsApp notification if real digits & WhatsApp gateway connected
    if (sendWa && /^\d{9,15}$/.test(params.phoneDigits)) {
      const jid = `${params.phoneDigits}@s.whatsapp.net`;
      try {
        await this.deps.whatsappService.sendText(jid, params.whatsappMessage);
        if (resolvedPdfBuffer && resolvedPdfBuffer.byteLength > 0 && params.pdfFileName) {
          await this.deps.whatsappService.sendMedia(jid, {
            buffer: resolvedPdfBuffer,
            mimeType: 'application/pdf',
            fileName: formatWhatsAppFileName(params.pdfFileName),
            caption: params.pdfCaption || params.pdfFileName,
          });
        }
      } catch (err) {
        logger.warn({ err, phoneDigits: params.phoneDigits }, 'Vapi WhatsApp follow-up notification failed');
      }
    }

    // 2. Email notification if email is on file
    if (sendEmail && params.email && params.email.includes('@')) {
      try {
        let attachments: Array<{ filename: string; content: Buffer; contentType: string }> | undefined;
        if (resolvedPdfBuffer && resolvedPdfBuffer.byteLength > 0 && params.pdfFileName) {
          attachments = [
            {
              filename: formatWhatsAppFileName(params.pdfFileName),
              content: resolvedPdfBuffer,
              contentType: 'application/pdf',
            },
          ];
        }
        const escapedHtml = params.emailBody
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/\n/g, '<br/>');
        await sendMail({
          to: params.email,
          subject: params.subject,
          html: `<div style="font-family:Montserrat,Arial,sans-serif;font-size:14px;line-height:1.6;color:#0f172a;">${escapedHtml}</div>`,
          attachments,
        });
      } catch (err) {
        logger.debug({ err, email: params.email }, 'Vapi email follow-up notification skipped');
      }
    }
  }

  /**
   * Executes a single Vapi tool call and returns Vapi's strict `{ toolCallId, result | error }` envelope.
   */
  public async executeToolCall(
    toolCall: VapiToolCall,
    call?: VapiCallMeta,
  ): Promise<VapiToolResult> {
    const toolCallId = toolCall.id || `tc-${crypto.randomUUID().slice(0, 8)}`;
    const name = (toolCall.function?.name || '').trim();
    const args = parseArgsObject(toolCall.function?.arguments);

    if (call?.id) {
      const callerPhone = call.customer?.number;
      const norm = normalizeVapiPhone(callerPhone);
      vapiStore.upsertCall(call.id, {
        callerPhone: norm.e164 || callerPhone,
        phoneDigits: norm.digits || undefined,
        toolCallsUsed: [name || 'unknown'],
      });
    }

    try {
      switch (name) {
        case 'get_caller_profile':
        case 'get_user_by_phone': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          const pricing = await this.getLiveAgencyPricing();
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                found: false,
                hasAccount: false,
                phoneLast4: caller.phoneLast4 || null,
                livePricingPerSubmissionUsd: {
                  jobs: pricing.JOB_AGENT.usd,
                  scholarships: pricing.EDUCATION_AGENT.usd,
                  visas: pricing.VISA_AGENT.usd,
                  businessGrowth: pricing.BUSINESS_AGENT.usd,
                },
                message:
                  'No registered Nexora AI account found in users for this caller (unlinked WhatsApp-only chats are not connected to Vapi). Ask if they already have a web account (check by email), or collect their full name and email and call update_caller_profile to create their unified account in users.',
              }),
            };
          }
          const [wallet, docs] = await Promise.all([
            this.deps.repository.getCustomerWallet(caller.customerId, caller.identity.userUid),
            whatsappAccountSyncService
              .listUserDocuments({
                userUid: caller.identity.userUid,
                email: caller.email,
                customerId: caller.customerId,
                repository: this.deps.repository,
              })
              .catch(() => []),
          ]);
          const recentJobs = vapiStore.listJobsForCaller({
            phoneDigits: caller.phoneDigits,
            userUid: caller.identity.userUid,
            limit: 5,
          });

          if (call?.id) {
            vapiStore.upsertCall(call.id, {
              userUid: caller.identity.userUid,
              callerName: caller.fullName,
            });
          }

          return {
            toolCallId,
            result: JSON.stringify({
              found: true,
              customerId: caller.customerId,
              userUid: caller.identity.userUid,
              fullName: caller.fullName,
              email: caller.email || null,
              phoneLast4: caller.phoneLast4 || null,
              isWebLinked: caller.identity.isWebLinked,
              currentOccupation: caller.profile.currentOccupation || null,
              countryOfResidence: caller.profile.countryOfResidence || null,
              nationality: caller.profile.nationality || null,
              targetCountries: caller.profile.targetCountries || [],
              skills: (caller.profile.skills || []).slice(0, 12),
              walletBalanceCents: wallet.balanceCents,
              walletBalanceUsd: wallet.balanceDollars,
              hasCvOnFile: docs.some((d) => d.docType === 'CV'),
              documents: docs.slice(0, 8).map((d) => ({
                docType: d.docType,
                title: d.title,
                fileName: formatWhatsAppFileName(d.fileName, d.title),
              })),
              recentVoiceJobsCount: recentJobs.length,
              livePricingPerSubmissionUsd: {
                jobs: pricing.JOB_AGENT.usd,
                scholarships: pricing.EDUCATION_AGENT.usd,
                visas: pricing.VISA_AGENT.usd,
                businessGrowth: pricing.BUSINESS_AGENT.usd,
              },
            }),
          };
        }

        case 'update_caller_profile': {
          const existingCaller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
            fallbackName: typeof args.fullName === 'string' ? args.fullName : undefined,
          });

          const fullName = typeof args.fullName === 'string' ? args.fullName.trim() : undefined;
          const email = typeof args.email === 'string' ? args.email.trim().toLowerCase() : undefined;
          const targetRole = typeof args.targetRole === 'string' ? args.targetRole.trim() : undefined;
          const targetCountry = typeof args.targetCountry === 'string' ? args.targetCountry.trim() : undefined;
          const location = typeof args.location === 'string' ? args.location.trim() : undefined;
          const address = typeof args.address === 'string' ? args.address.trim() : undefined;
          const nationality = typeof args.nationality === 'string' ? args.nationality.trim() : undefined;
          const yearsOfExperience =
            typeof args.yearsOfExperience === 'number' && Number.isFinite(args.yearsOfExperience)
              ? args.yearsOfExperience
              : undefined;
          const skills = Array.isArray(args.skills)
            ? args.skills.map((s) => String(s).trim()).filter(Boolean)
            : undefined;
          const experienceSummary =
            typeof args.experienceSummary === 'string' ? args.experienceSummary.trim() : undefined;
          const educationSummaryText =
            typeof args.educationSummary === 'string' ? args.educationSummary.trim() : undefined;
          const studyLevel = typeof args.studyLevel === 'string' ? args.studyLevel.trim() : undefined;
          const fieldOfStudy = typeof args.fieldOfStudy === 'string' ? args.fieldOfStudy.trim() : undefined;

          if (!existingCaller.found && !fullName && !email) {
            return {
              toolCallId,
              result: JSON.stringify({
                updated: false,
                requiresAccount: true,
                message: 'Please collect at least the caller full name and email address before creating their account in users.',
              }),
            };
          }

          const unifiedUser = await whatsappAccountSyncService.registerOrUpdateUserInFirestore({
            userUid: existingCaller.found ? existingCaller.identity.userUid : undefined,
            fullName: fullName || (existingCaller.found ? existingCaller.fullName : undefined),
            email: email || existingCaller.email,
            phoneDigits: existingCaller.phoneDigits,
            phoneE164: existingCaller.phoneE164,
            targetRole,
            targetCountry,
            location,
            nationality,
            source: 'vapi',
          });

          const caller = await this.resolveCaller({
            phoneNumber: existingCaller.phoneDigits || (typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined),
            email: unifiedUser.email || email,
            call,
            fallbackName: unifiedUser.displayName || fullName,
          });
          if (!caller.found) {
            return {
              toolCallId,
              error: 'Could not persist unified user account.',
            };
          }

          const updatedProfile = await this.deps.customerService.updateProfileFromExtractedData(
            caller.customerId,
            {
              ...(fullName ? { fullName } : {}),
              ...(email ? { email } : {}),
              ...(location ? { countryOfResidence: location } : {}),
              ...(nationality ? { nationality } : {}),
              ...(targetCountry ? { targetCountries: [targetCountry] } : {}),
              ...(targetRole ? { currentOccupation: targetRole } : {}),
              ...(yearsOfExperience !== undefined ? { yearsOfExperience } : {}),
              ...(skills && skills.length > 0 ? { skills } : {}),
              ...(educationSummaryText || studyLevel || fieldOfStudy
                ? {
                    educationSummary: {
                      summary: educationSummaryText,
                      studyLevel,
                      fieldOfStudy,
                    },
                  }
                : {}),
              ...(experienceSummary || address
                ? {
                    workExperience: {
                      summary: experienceSummary,
                      address,
                    },
                  }
                : {}),
            },
          );

          if (call?.id && fullName) {
            vapiStore.upsertCall(call.id, { callerName: fullName, userUid: caller.identity.userUid });
          }

          return {
            toolCallId,
            result: JSON.stringify({
              updated: true,
              accountCreatedInUsers: !existingCaller.found,
              userUid: caller.identity.userUid,
              fullName: updatedProfile.fullName || fullName || caller.fullName,
              email: updatedProfile.email || email || caller.email || null,
              currentOccupation: updatedProfile.currentOccupation || null,
              targetCountries: updatedProfile.targetCountries || [],
              skillsCount: (updatedProfile.skills || []).length,
              message: !existingCaller.found
                ? 'Created unified Nexora AI account in users and linked phone/wallet.'
                : 'Caller profile saved to unified Nexora AI users account.',
            }),
          };
        }

        case 'get_pricing_and_wallet': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users. Ask for their registered email or create their account via update_caller_profile first.',
              }),
            };
          }
          const [wallet, pricing] = await Promise.all([
            this.deps.repository.getCustomerWallet(caller.customerId, caller.identity.userUid),
            this.getLiveAgencyPricing(),
          ]);

          const calcMax = (unitCents: number) =>
            unitCents > 0 ? Math.floor(wallet.balanceCents / unitCents) : 100;

          return {
            toolCallId,
            result: JSON.stringify({
              callerName: caller.fullName,
              walletBalanceCents: wallet.balanceCents,
              walletBalanceUsd: wallet.balanceDollars,
              pricing: {
                GENERATED_CV_CONFIRMATION: {
                  label: 'Generated CV Confirmation',
                  unitPriceUsd: '0.50',
                },
                JOB_AGENT: {
                  label: 'Job Applications',
                  unitPriceUsd: pricing.JOB_AGENT.usd,
                  maxAffordableSubmissions: calcMax(pricing.JOB_AGENT.cents),
                },
                EDUCATION_AGENT: {
                  label: 'Scholarships & Education',
                  unitPriceUsd: pricing.EDUCATION_AGENT.usd,
                  maxAffordableSubmissions: calcMax(pricing.EDUCATION_AGENT.cents),
                },
                VISA_AGENT: {
                  label: 'International Visas & Relocation',
                  unitPriceUsd: pricing.VISA_AGENT.usd,
                  maxAffordableSubmissions: calcMax(pricing.VISA_AGENT.cents),
                },
                BUSINESS_AGENT: {
                  label: 'Business Growth & Outreach',
                  unitPriceUsd: pricing.BUSINESS_AGENT.usd,
                  maxAffordableSubmissions: calcMax(pricing.BUSINESS_AGENT.cents),
                },
              },
              bounceProtection:
                'Any bounced or undelivered application emails are automatically refunded back to the caller credit wallet.',
            }),
          };
        }

        case 'list_user_documents': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                count: 0,
                documents: [],
                message: 'No registered Nexora AI account found in users. Register or link the caller account first.',
              }),
            };
          }
          const docs = await whatsappAccountSyncService
            .listUserDocuments({
              userUid: caller.identity.userUid,
              email: caller.email,
              customerId: caller.customerId,
              repository: this.deps.repository,
            })
            .catch(() => []);

          return {
            toolCallId,
            result: JSON.stringify({
              count: docs.length,
              hasCv: docs.some((d) => d.docType === 'CV'),
              hasPitchDeck: docs.some((d) => d.docType === 'PITCH_DECK'),
              hasBusinessPlan: docs.some((d) => d.docType === 'BUSINESS_PLAN'),
              hasScholarshipDoc: docs.some(
                (d) => d.docType === 'MOTIVATION_LETTER' || d.docType === 'ACADEMIC_DOC',
              ),
              hasRelocationDossier: docs.some((d) => d.docType === 'RELOCATION_DOSSIER'),
              documents: docs.slice(0, 20).map((d) => ({
                id: d.id,
                docType: d.docType,
                agentType: d.agentType,
                title: d.title,
                fileName: formatWhatsAppFileName(d.fileName, d.title),
                createdAt: d.createdAt,
              })),
            }),
          };
        }

        case 'send_user_document': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users. Register or link the caller account first.',
              }),
            };
          }

          const rawQuery = String(
            args.documentQuery || args.documentType || args.fileName || args.title || '',
          ).trim();
          const rawType = String(args.documentType || '').trim().toUpperCase();
          const rawChannel = String(args.deliveryChannel || args.channel || 'both').trim().toLowerCase();
          const deliveryChannel: 'whatsapp' | 'email' | 'both' =
            rawChannel === 'whatsapp' || rawChannel === 'wa'
              ? 'whatsapp'
              : rawChannel === 'email' || rawChannel === 'mail'
                ? 'email'
                : 'both';
          const sendAll =
            Boolean(args.sendAll) ||
            /^(all|everything|all\s+documents|all\s+my\s+documents|all\s+files)$/i.test(rawQuery);

          // Guard: if the caller asked for scraped job/opportunity links rather than a vault document,
          // NEVER substitute a Pitch Deck or CV. Send the cached search results or direct VAPI to send_found_opportunities.
          if (
            !rawType &&
            /\b(links?|urls?|jobs?\s+found|vacancies|openings|scraped|opportunities|search\s+results)\b/i.test(
              rawQuery,
            ) &&
            !/\b(cv|resume|pitch\s*deck|business\s*plan|sop|motivation|dossier)\b/i.test(rawQuery)
          ) {
            const cached = this.getLatestOpportunities(call, caller.phoneDigits);
            if (cached && cached.items.length > 0) {
              const lines = cached.items.map((item, idx) => {
                const sub = [item.company, item.location].filter(Boolean).join(' · ');
                const link = item.url ? `\n🔗 ${item.url}` : '';
                return `${idx + 1}. *${item.title}*${sub ? `\n   ${sub}` : ''}${link}`;
              });
              const emailLines = cached.items.map((item, idx) => {
                const sub = [item.company, item.location].filter(Boolean).join(' · ');
                return `${idx + 1}. ${item.title}${sub ? ` (${sub})` : ''}${item.url ? `\n   ${item.url}` : ''}`;
              });
              await this.notifyCallerChannels({
                phoneDigits: caller.phoneDigits,
                email: caller.email,
                deliveryChannel,
                subject: `Nexora AI — Found ${agencyFriendlyLabel(cached.agency)} Links (${cached.query})`,
                whatsappMessage: `🔎 *Found ${agencyFriendlyLabel(cached.agency)} Links — ${cached.query} (${cached.country})*\n\n${lines.join('\n\n')}`,
                emailBody: `Hi ${caller.fullName},\n\nHere are the live links found for "${cached.query}" (${cached.country}):\n\n${emailLines.join('\n\n')}\n\n— Nexora AI`,
              });
              return {
                toolCallId,
                result: JSON.stringify({
                  ok: true,
                  sent: true,
                  kind: 'OPPORTUNITY_LINKS',
                  count: cached.items.length,
                  opportunities: cached.items,
                  message: `Sent ${cached.items.length} scraped opportunity link(s) to your ${deliveryChannel === 'email' ? `email (${caller.email})` : deliveryChannel === 'whatsapp' ? 'WhatsApp' : 'WhatsApp and email'}.`,
                }),
              };
            }
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                message:
                  'No scraped opportunity links are cached for this call yet. Run search_live_opportunities first and then call send_found_opportunities. Do NOT send a Pitch Deck or CV instead.',
              }),
            };
          }

          const docs = await whatsappAccountSyncService
            .listUserDocuments({
              userUid: caller.identity.userUid,
              email: caller.email,
              customerId: caller.customerId,
              repository: this.deps.repository,
            })
            .catch(() => []);

          if (deliveryChannel === 'email' && (!caller.email || !caller.email.includes('@'))) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                message: 'No email address is saved on this account. Ask for their email and save it with update_caller_profile, or send via WhatsApp instead.',
              }),
            };
          }

          if (sendAll) {
            const targets = rawType ? docs.filter((d) => d.docType === rawType) : docs;
            if (targets.length === 0) {
              return {
                toolCallId,
                result: JSON.stringify({
                  ok: false,
                  found: false,
                  sentCount: 0,
                  message: 'Your Nexora AI vault currently has no saved documents to send.',
                }),
              };
            }
            const sentItems: Array<{ title: string; fileName: string; docType: string }> = [];
            for (const doc of targets.slice(0, 15)) {
              const buf = await this.resolveVaultDocumentBuffer(doc);
              if (!buf || buf.byteLength === 0) continue;
              const displayFileName = formatWhatsAppFileName(doc.fileName, doc.title);
              await this.notifyCallerChannels({
                phoneDigits: caller.phoneDigits,
                email: caller.email,
                deliveryChannel,
                subject: `Your Nexora AI Document — ${doc.title}`,
                whatsappMessage: `📄 *${doc.title}* (${doc.docType.replace(/_/g, ' ')})`,
                emailBody: `Hi ${caller.fullName},\n\nAttached is your saved document "${doc.title}" (${displayFileName}) from your Nexora AI vault.\n\n— Nexora AI`,
                pdfBuffer: buf,
                pdfFileName: displayFileName,
                pdfCaption: doc.title,
              });
              sentItems.push({ title: doc.title, fileName: displayFileName, docType: doc.docType });
            }
            const destLabel =
              deliveryChannel === 'whatsapp'
                ? 'your WhatsApp'
                : deliveryChannel === 'email'
                  ? `your email (${caller.email})`
                  : `your WhatsApp${caller.email ? ` and email (${caller.email})` : ''}`;
            return {
              toolCallId,
              result: JSON.stringify({
                ok: sentItems.length > 0,
                sent: sentItems.length > 0,
                sentCount: sentItems.length,
                deliveryChannel,
                documents: sentItems,
                message:
                  sentItems.length > 0
                    ? `Sent ${sentItems.length} saved document(s) (${sentItems.map((s) => s.title).join(', ')}) to ${destLabel}.`
                    : 'Found documents in your vault, but their PDF files could not be loaded.',
              }),
            };
          }

          const { matched, inferredType } = this.matchVaultDocument(docs, rawQuery, rawType);
          if (!matched) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requested: rawQuery || inferredType || 'document',
                availableDocuments: docs.slice(0, 10).map((d) => ({
                  docType: d.docType,
                  title: d.title,
                  fileName: formatWhatsAppFileName(d.fileName, d.title),
                })),
                message: `No matching ${inferredType ? inferredType.replace(/_/g, ' ') : rawQuery || 'document'} was found in the caller vault. Do NOT send a different document type like a CV instead.`,
              }),
            };
          }

          const pdfBuffer = await this.resolveVaultDocumentBuffer(matched);
          const displayFileName = formatWhatsAppFileName(matched.fileName, matched.title);
          if (!pdfBuffer || pdfBuffer.byteLength === 0) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: true,
                title: matched.title,
                fileName: displayFileName,
                downloadUrl: matched.downloadUrl || null,
                message: `Found "${matched.title}" (${displayFileName}) in the vault, but the PDF file could not be loaded for attachment.`,
              }),
            };
          }

          await this.notifyCallerChannels({
            phoneDigits: caller.phoneDigits,
            email: caller.email,
            deliveryChannel,
            subject: `Your Nexora AI Document — ${matched.title}`,
            whatsappMessage: `📄 *${matched.title}*\n\nHere is your saved ${matched.docType.replace(/_/g, ' ')} from your Nexora AI vault, sent from your phone call.`,
            emailBody: `Hi ${caller.fullName},\n\nAttached is your saved document "${matched.title}" (${displayFileName}) from your Nexora AI vault.\n\n— Nexora AI`,
            pdfBuffer,
            pdfFileName: displayFileName,
            pdfCaption: matched.title,
          });

          const destLabel =
            deliveryChannel === 'whatsapp'
              ? 'your WhatsApp'
              : deliveryChannel === 'email'
                ? `your email (${caller.email})`
                : `your WhatsApp${caller.email ? ` and email (${caller.email})` : ''}`;

          return {
            toolCallId,
            result: JSON.stringify({
              ok: true,
              sent: true,
              deliveryChannel,
              docType: matched.docType,
              title: matched.title,
              fileName: displayFileName,
              sentToWhatsApp:
                (deliveryChannel === 'both' || deliveryChannel === 'whatsapp') &&
                /^\d{9,15}$/.test(caller.phoneDigits),
              sentToEmail:
                (deliveryChannel === 'both' || deliveryChannel === 'email') &&
                Boolean(caller.email && caller.email.includes('@')),
              message: `Sent "${matched.title}" (${displayFileName}) to ${destLabel}.`,
            }),
          };
        }

        case 'read_user_document': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users.',
              }),
            };
          }

          const rawQuery = String(
            args.documentQuery || args.documentType || args.fileName || args.title || '',
          ).trim();
          const rawType = String(args.documentType || '').trim().toUpperCase();

          const docs = await whatsappAccountSyncService
            .listUserDocuments({
              userUid: caller.identity.userUid,
              email: caller.email,
              customerId: caller.customerId,
              repository: this.deps.repository,
            })
            .catch(() => []);

          const { matched, inferredType } = this.matchVaultDocument(docs, rawQuery, rawType);
          if (!matched) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                availableDocuments: docs.slice(0, 10).map((d) => ({
                  docType: d.docType,
                  title: d.title,
                  fileName: formatWhatsAppFileName(d.fileName, d.title),
                })),
                message: `No matching ${inferredType ? inferredType.replace(/_/g, ' ') : rawQuery || 'document'} found in the vault.`,
              }),
            };
          }

          const buf = await this.resolveVaultDocumentBuffer(matched);
          const displayFileName = formatWhatsAppFileName(matched.fileName, matched.title);
          if (!buf || buf.byteLength === 0) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: true,
                title: matched.title,
                fileName: displayFileName,
                message: `Found "${matched.title}", but its file contents could not be loaded.`,
              }),
            };
          }

          let extractedText = '';
          let pageCount = 1;
          if (/\.pdf$/i.test(matched.fileName) || buf.subarray(0, 4).toString('ascii') === '%PDF') {
            try {
              const parsed = await pdfParse(buf);
              extractedText = String(parsed?.text || '').replace(/\s+/g, ' ').trim();
              pageCount = Number(parsed?.numpages || 1);
            } catch {
              extractedText = '';
            }
          } else {
            extractedText = buf.toString('utf8').replace(/\s+/g, ' ').trim();
          }

          return {
            toolCallId,
            result: JSON.stringify({
              ok: Boolean(extractedText),
              found: true,
              docType: matched.docType,
              title: matched.title,
              fileName: displayFileName,
              pageCount,
              contentPreview: extractedText.slice(0, 6000),
              truncated: extractedText.length > 6000,
              message: extractedText
                ? `Loaded "${matched.title}" (${pageCount} page(s)). Summarize or answer the caller's questions from contentPreview.`
                : `Found "${matched.title}", but it appears to be a scanned/image-only PDF with no extractable text.`,
            }),
          };
        }

        case 'request_whatsapp_documents': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users. Register or link the caller account with update_caller_profile before requesting WhatsApp documents.',
              }),
            };
          }
          const requestedList = Array.isArray(args.documentTypes)
            ? args.documentTypes.map((x) => String(x).trim()).filter(Boolean)
            : ['CV', 'Supporting Documents (Certificates, Work Permit, ID or Passport)'];
          const sendPromptNow = args.sendPromptNow !== false;
          const baselineTimestampIso = new Date().toISOString();

          const existingDocs = await whatsappAccountSyncService
            .listUserDocuments({
              userUid: caller.identity.userUid,
              email: caller.email,
              customerId: caller.customerId,
              repository: this.deps.repository,
            })
            .catch(() => []);

          let whatsappPromptSent = false;
          if (sendPromptNow && /^\d{9,15}$/.test(caller.phoneDigits)) {
            try {
              await this.notifyCallerChannels({
                phoneDigits: caller.phoneDigits,
                subject: 'Nexora AI — Send Your CV & Supporting Documents on WhatsApp',
                emailBody: '',
                whatsappMessage: [
                  `📎 *Nexora AI Phone Call — Send Your Documents Here*`,
                  '',
                  `Hi ${caller.fullName}, please reply to this WhatsApp chat with:`,
                  `• ${requestedList.join('\n• ')}`,
                  '',
                  `As soon as you send each PDF or photo here, your voice assistant will confirm it live on the call.`,
                ].join('\n'),
              });
              whatsappPromptSent = true;
            } catch (err) {
              logger.warn({ err }, 'Could not send WhatsApp document prompt during Vapi call');
            }
          }

          return {
            toolCallId,
            result: JSON.stringify({
              ok: true,
              whatsappPromptSent,
              baselineTimestampIso,
              existingDocumentsCount: existingDocs.length,
              existingDocuments: existingDocs.slice(0, 8).map((d) => ({
                docType: d.docType,
                title: d.title,
                fileName: formatWhatsAppFileName(d.fileName, d.title),
                createdAt: d.createdAt,
              })),
              nextStepHint:
                'Tell the caller to send their CV in the WhatsApp chat right now, and call wait_for_whatsapp_document with sinceIso set to baselineTimestampIso.',
            }),
          };
        }

        case 'wait_for_whatsapp_document': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                received: false,
                message: 'No registered Nexora AI account found in users.',
              }),
            };
          }
          const sinceRaw = typeof args.sinceIso === 'string' ? args.sinceIso.trim() : '';
          const parsedSince = sinceRaw ? Date.parse(sinceRaw) : Number.NaN;
          const sinceMs = Number.isFinite(parsedSince) ? parsedSince : Date.now() - 120_000;
          const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
          const requestedWaitSec = Number(args.waitSeconds ?? (isTestEnv ? 0.2 : 12));
          const maxWaitMs = Math.max(100, Math.min(18_000, requestedWaitSec * 1000));
          const pollIntervalMs = isTestEnv ? 50 : 1200;
          const deadline = Date.now() + maxWaitMs;

          let newlyReceived: Array<{
            docType: string;
            title: string;
            fileName: string;
            createdAt: string;
          }> = [];
          let latestDocs: Array<{
            docType: string;
            title: string;
            fileName: string;
            createdAt: string;
          }> = [];

          while (true) {
            await platformStore.ensureFresh(1_500).catch(() => undefined);
            const docs = await whatsappAccountSyncService
              .listUserDocuments({
                userUid: caller.identity.userUid,
                email: caller.email,
                customerId: caller.customerId,
                repository: this.deps.repository,
              })
              .catch(() => []);

            latestDocs = docs.map((d) => ({
              docType: d.docType,
              title: d.title,
              fileName: formatWhatsAppFileName(d.fileName, d.title),
              createdAt: d.createdAt,
            }));

            newlyReceived = latestDocs.filter((d) => {
              const t = Date.parse(d.createdAt || '');
              return Number.isFinite(t) && t > sinceMs;
            });

            if (newlyReceived.length > 0 || Date.now() >= deadline) {
              break;
            }
            await new Promise((r) => setTimeout(r, pollIntervalMs));
          }

          const hasCv = latestDocs.some((d) => d.docType === 'CV');
          const receivedCvNow = newlyReceived.some((d) => d.docType === 'CV');
          const hasSupportingDocs = latestDocs.some((d) => d.docType !== 'CV');
          const newestTs =
            newlyReceived
              .map((d) => Date.parse(d.createdAt || ''))
              .filter((n) => Number.isFinite(n))
              .sort((a, b) => b - a)[0] || Date.now();
          const nextSuggestedTimestampIso = new Date(newestTs + 1).toISOString();

          return {
            toolCallId,
            result: JSON.stringify({
              received: newlyReceived.length > 0,
              stillWaiting: newlyReceived.length === 0,
              newlyReceived,
              hasCv,
              hasSupportingDocs,
              nextSuggestedTimestampIso,
              allDocumentsCount: latestDocs.length,
              allDocuments: latestDocs.slice(0, 10),
              confirmationHint:
                newlyReceived.length === 0
                  ? 'No new file arrived yet. Tell the caller you are still listening on WhatsApp and ask them to let you know once they hit send.'
                  : receivedCvNow
                    ? `Confirm naturally that you just received their CV (${newlyReceived.map((d) => d.fileName).join(', ')}), and ask if they have any supporting documents like certificates, academic transcripts, work permit, ID, or passport to send on WhatsApp before applying.`
                    : `Confirm naturally that you received their supporting document(s): ${newlyReceived.map((d) => d.fileName).join(', ')}, and ask if they have any more documents or if they are ready to search/apply.`,
            }),
          };
        }

        case 'search_live_opportunities': {
          const agency = normalizeAgencyType(args.agency);
          const query = String(args.query || '').trim();
          const country = String(args.country || 'South Africa').trim();
          const limit = Math.max(1, Math.min(6, Number(args.limit || 4)));

          if (!query || query.length < 2) {
            return {
              toolCallId,
              error: 'query is required (e.g. target job role, scholarship field, or profession).',
            };
          }

          if (agency === AgentType.JOB_AGENT) {
            const searchRes = await Promise.race([
              jobSearchApiService
                .searchJobs({
                  role: query,
                  targetCountry: country,
                  limit,
                })
                .catch(() => ({ jobs: [], sourcesUsed: [] })),
              new Promise<{ jobs: Array<any>; sourcesUsed: string[]; timedOut?: boolean }>((resolve) =>
                setTimeout(() => resolve({ jobs: [], sourcesUsed: [], timedOut: true }), 7500),
              ),
            ]);
            const items = (searchRes.jobs || []).slice(0, limit).map((j) => ({
              title: j.title,
              company: j.company,
              location: j.location,
              salary: j.salary || null,
              url: j.applyUrl || j.url || null,
              source: j.source,
            }));

            if (items.length === 0) {
              const regionTerm = /^(global|worldwide|any|remote)$/i.test(country) ? '' : country;
              const webHits = await Promise.race([
                autonomousWorkerService
                  .searchLiveWeb(`${query} ${regionTerm}`.trim(), limit)
                  .catch(() => []),
                new Promise<Array<any>>((resolve) => setTimeout(() => resolve([]), 7000)),
              ]);
              if (webHits.length > 0) {
                const webItems = webHits.slice(0, limit).map((h) => ({
                  title: h.title,
                  url: h.url,
                  snippet: h.snippet?.slice(0, 180) || '',
                }));
                this.saveLatestOpportunities(call, {
                  agency,
                  query,
                  country,
                  items: webItems,
                });
                return {
                  toolCallId,
                  result: JSON.stringify({
                    agency,
                    query,
                    country,
                    count: webItems.length,
                    opportunities: webItems,
                    message: `Found ${webItems.length} live results matching ${query} in ${country}.`,
                  }),
                };
              }
            }

            this.saveLatestOpportunities(call, {
              agency,
              query,
              country,
              items,
            });
            return {
              toolCallId,
              result: JSON.stringify({
                agency,
                query,
                country,
                count: items.length,
                opportunities: items,
                message:
                  items.length > 0
                    ? `Found ${items.length} live job openings matching ${query} in ${country}.`
                    : `Live job boards are taking a moment to respond right now, but Nexora AI will run the full deep scan and match verified ${query} openings in ${country} as soon as you confirm submission.`,
              }),
            };
          }

          const regionTerm = /^(global|worldwide|any)$/i.test(country) ? '' : country;
          const webQuery =
            agency === AgentType.EDUCATION_AGENT
              ? `${query} scholarship ${regionTerm} fully funded apply`.trim()
              : agency === AgentType.INVESTOR_AGENT
                ? `${query} ${regionTerm} funding grants investors venture capital apply`.trim()
                : agency === AgentType.BUSINESS_AGENT
                  ? `${query} ${regionTerm} companies contact`.trim()
                  : `${query} visa sponsorship jobs ${regionTerm} licensed sponsors`.trim();
          const hits = await Promise.race([
            autonomousWorkerService.searchLiveWeb(webQuery, limit).catch(() => []),
            new Promise<Array<any>>((resolve) => setTimeout(() => resolve([]), 7500)),
          ]);
          const items = hits.slice(0, limit).map((h) => ({
            title: h.title,
            url: h.url,
            snippet: h.snippet?.slice(0, 180) || '',
          }));
          this.saveLatestOpportunities(call, {
            agency,
            query,
            country,
            items,
          });
          return {
            toolCallId,
            result: JSON.stringify({
              agency,
              query,
              country,
              count: items.length,
              opportunities: items,
              message:
                items.length > 0
                  ? `Found ${items.length} verified ${agencyFriendlyLabel(agency)} opportunities for ${query} in ${country}.`
                  : `Ready to run a deeper search for ${query} in ${country} as soon as the caller confirms.`,
            }),
          };
        }

        case 'send_found_opportunities': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users. Register or link the caller account first.',
              }),
            };
          }

          const rawChannel = String(args.deliveryChannel || args.channel || 'both').trim().toLowerCase();
          const deliveryChannel: 'whatsapp' | 'email' | 'both' =
            rawChannel === 'whatsapp' || rawChannel === 'wa'
              ? 'whatsapp'
              : rawChannel === 'email' || rawChannel === 'mail'
                ? 'email'
                : 'both';

          if (deliveryChannel === 'email' && (!caller.email || !caller.email.includes('@'))) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                message: 'No email address is saved on this account. Ask for their email or send via WhatsApp instead.',
              }),
            };
          }

          const passedItems = Array.isArray(args.opportunities)
            ? (args.opportunities as Array<any>)
                .map((o) => ({
                  title: String(o?.title || '').trim(),
                  company: o?.company ? String(o.company).trim() : undefined,
                  location: o?.location ? String(o.location).trim() : undefined,
                  url: o?.url ? String(o.url).trim() : null,
                  snippet: o?.snippet ? String(o.snippet).trim() : undefined,
                }))
                .filter((o) => o.title)
            : [];

          const cached = this.getLatestOpportunities(call, caller.phoneDigits);
          const items = passedItems.length > 0 ? passedItems : cached?.items || [];
          const label = cached
            ? `${agencyFriendlyLabel(cached.agency)} — ${cached.query} (${cached.country})`
            : 'Live Search Results';

          if (items.length === 0) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                sent: false,
                message: 'No search results found yet for this call. Call search_live_opportunities first.',
              }),
            };
          }

          const waLines = items.map((item, idx) => {
            const sub = [item.company, item.location].filter(Boolean).join(' · ');
            const link = item.url ? `\n🔗 ${item.url}` : '';
            return `${idx + 1}. *${item.title}*${sub ? `\n   ${sub}` : ''}${link}`;
          });
          const emailLines = items.map((item, idx) => {
            const sub = [item.company, item.location].filter(Boolean).join(' · ');
            return `${idx + 1}. ${item.title}${sub ? ` (${sub})` : ''}${item.url ? `\n   ${item.url}` : ''}`;
          });

          await this.notifyCallerChannels({
            phoneDigits: caller.phoneDigits,
            email: caller.email,
            deliveryChannel,
            subject: `Nexora AI — ${label}`,
            whatsappMessage: `🔎 *${label}*\n\n${waLines.join('\n\n')}`,
            emailBody: `Hi ${caller.fullName},\n\nHere are the live links found during your Nexora AI voice call (${label}):\n\n${emailLines.join('\n\n')}\n\n— Nexora AI`,
          });

          const destLabel =
            deliveryChannel === 'whatsapp'
              ? 'your WhatsApp'
              : deliveryChannel === 'email'
                ? `your email (${caller.email})`
                : `your WhatsApp${caller.email ? ` and email (${caller.email})` : ''}`;

          return {
            toolCallId,
            result: JSON.stringify({
              ok: true,
              sent: true,
              count: items.length,
              deliveryChannel,
              message: `Sent ${items.length} scraped link(s) to ${destLabel}.`,
            }),
          };
        }

        case 'generate_or_update_document': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users. Register the caller via update_caller_profile first.',
              }),
            };
          }
          const docType = String(args.documentType || 'CV').trim().toUpperCase();
          const instructions = String(args.instructions || '').trim();
          if (instructions.length < 10) {
            return {
              toolCallId,
              error: 'Please collect at least a brief summary of the caller background or edits in instructions.',
            };
          }

          const targetRole = String(
            args.targetRole || caller.profile.currentOccupation || 'Skilled Professional',
          ).trim();
          const targetCountry = String(
            args.targetCountry || caller.profile.targetCountries?.[0] || 'South Africa / Remote',
          ).trim();
          const studyLevel = typeof args.studyLevel === 'string' ? args.studyLevel.trim() : undefined;
          const fieldOfStudy = typeof args.fieldOfStudy === 'string' ? args.fieldOfStudy.trim() : undefined;

          const agency =
            docType === 'SCHOLARSHIP_SOP'
              ? AgentType.EDUCATION_AGENT
              : docType === 'RELOCATION_DOSSIER'
                ? AgentType.VISA_AGENT
                : AgentType.JOB_AGENT;

          const jobId = `VAPI-DOC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
          const now = new Date().toISOString();
          const job: VapiApplicationJob = vapiStore.saveJob({
            jobId,
            callId: call?.id,
            customerId: caller.customerId,
            userUid: caller.identity.userUid,
            phoneDigits: caller.phoneDigits,
            phoneE164: caller.phoneE164,
            callerName: caller.fullName,
            callerEmail: caller.email,
            kind: 'DOCUMENT_BUILD',
            agency,
            targetRoleOrField: fieldOfStudy || targetRole,
            targetCountry,
            requestedSubmissions: 0,
            status: 'IN_PROGRESS',
            summary: `Building ${docType} PDF for ${caller.fullName}...`,
            submittedCount: 0,
            skippedCount: 0,
            submissions: [],
            createdAt: now,
            updatedAt: now,
          });

          if (call?.id) {
            vapiStore.upsertCall(call.id, { jobIds: [jobId] });
          }

          // Run PDF synthesis asynchronously so Vapi responds immediately without voice lag
          void this.runDocumentBuildAsync({
            job,
            docType,
            instructions,
            targetRole,
            targetCountry,
            studyLevel,
            fieldOfStudy,
            nationality: caller.profile.nationality || undefined,
          });

          return {
            toolCallId,
            result: JSON.stringify({
              ok: true,
              jobId,
              status: 'IN_PROGRESS',
              documentType: docType,
              cvConfirmationFeeUsd: docType === 'CV' ? '0.50' : '0.00',
              message: `I am generating your ${docType.replace(/_/g, ' ')} PDF now. It will be saved to your Nexora vault and sent directly to your WhatsApp${caller.email ? ` and email (${caller.email})` : ''} within 20 to 30 seconds so you can review and confirm it.${docType === 'CV' ? ' Once you confirm you are happy with the generated CV, $0.50 is charged from your wallet.' : ''}`,
            }),
          };
        }

        case 'confirm_generated_cv': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users. Register or link the caller account first.',
              }),
            };
          }

          const confirmedByCaller = Boolean(args.confirmedByCaller);
          const requestedJobId = typeof args.jobId === 'string' ? args.jobId.trim() : '';
          const docJob = requestedJobId
            ? vapiStore.getJob(requestedJobId)
            : vapiStore
                .listJobsForCaller({
                  phoneDigits: caller.phoneDigits,
                  userUid: caller.identity.userUid,
                  limit: 10,
                })
                .find((j) => j.kind === 'DOCUMENT_BUILD');

          if (!confirmedByCaller) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                requiresConfirmation: true,
                cvPriceUsd: '0.50',
                jobId: docJob?.jobId || null,
                documentFileName: docJob?.documentFileName || null,
                message:
                  'Ask the caller to check the generated CV sent to their WhatsApp and email, and confirm they are happy with it ($0.50 will be charged once confirmed).',
              }),
            };
          }

          if (docJob?.cvConfirmedCharged) {
            const wallet = await this.deps.repository.getCustomerWallet(
              caller.customerId,
              caller.identity.userUid,
            );
            return {
              toolCallId,
              result: JSON.stringify({
                ok: true,
                alreadyCharged: true,
                chargedUsd: '0.00',
                remainingBalanceUsd: wallet.balanceDollars,
                jobId: docJob.jobId,
                documentFileName: docJob.documentFileName || null,
                message: 'This generated CV was already confirmed and charged ($0.50). Ready to apply!',
              }),
            };
          }

          const CV_PRICE_CENTS = 50;
          const wallet = await this.deps.repository.getCustomerWallet(
            caller.customerId,
            caller.identity.userUid,
          );
          if (wallet.balanceCents < CV_PRICE_CENTS) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                reason: 'INSUFFICIENT_CREDITS',
                walletBalanceUsd: wallet.balanceDollars,
                requiredUsd: '0.50',
                message: `Your current wallet balance is $${wallet.balanceDollars}, and confirming a generated CV costs $0.50. Ask if the caller wants you to call send_topup_link to add credits.`,
              }),
            };
          }

          const deduction = await this.deps.repository.deductSubmissionCredits(
            caller.customerId,
            AgentType.JOB_AGENT,
            1,
            CV_PRICE_CENTS,
            caller.identity.userUid,
          );

          if (docJob) {
            vapiStore.saveJob({
              ...docJob,
              cvConfirmedCharged: true,
              remainingBalanceUsd: deduction.remainingBalanceDollars,
            });
          }

          return {
            toolCallId,
            result: JSON.stringify({
              ok: true,
              chargedCents: deduction.chargedCents,
              chargedUsd: '0.50',
              remainingBalanceCents: deduction.remainingBalanceCents,
              remainingBalanceUsd: deduction.remainingBalanceDollars,
              jobId: docJob?.jobId || null,
              documentFileName: docJob?.documentFileName || null,
              message: `Confirmed your generated CV and charged $0.50. Remaining wallet balance is $${deduction.remainingBalanceDollars}.`,
            }),
          };
        }

        case 'set_attachment_policy': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users. Register or link the caller account first.',
              }),
            };
          }
          const includeNexoraInterview = Boolean(args.includeNexoraInterview);
          const includeAssessmentTranscript = Boolean(args.includeAssessmentTranscript);
          const assignmentTranscriptId = typeof args.assignmentTranscriptId === 'string' ? args.assignmentTranscriptId.trim() : undefined;

          if (call?.id) {
            vapiStore.upsertCall(call.id, {
              attachmentPolicy: {
                includeNexoraInterview,
                includeAssessmentTranscript,
                assignmentTranscriptId,
              },
            });
          }

          const summary = [];
          if (includeNexoraInterview) summary.push('Nexora practice interview recording');
          if (includeAssessmentTranscript) summary.push('employment assignment transcript');
          if (summary.length === 0) summary.push('no attachments');

          return {
            toolCallId,
            result: JSON.stringify({
              ok: true,
              attachmentPolicy: {
                includeNexoraInterview,
                includeAssessmentTranscript,
                assignmentTranscriptId,
              },
              message: `Attachment preferences saved: ${summary.join(', ')}. These will be included with your job applications when you're ready to submit.`,
            }),
          };
        }

        case 'submit_applications': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users. Register or link the caller account first.',
              }),
            };
          }
          const agency = normalizeAgencyType(args.agency);
          const targetRoleOrField = String(
            args.targetRoleOrField || caller.profile.currentOccupation || '',
          ).trim();
          const targetCountry = String(
            args.targetCountry || caller.profile.targetCountries?.[0] || 'South Africa',
          ).trim();
          const maxSubmissions = Math.max(1, Math.min(50, Math.round(Number(args.maxSubmissions || 5))));
          const additionalNotes = typeof args.additionalNotes === 'string' ? args.additionalNotes.trim() : '';
          const confirmedByCaller = Boolean(args.confirmedByCaller);

          // Resolve attachment policy: prefer explicit args, fall back to stored call policy
          const callRecord = call?.id ? vapiStore.getCall(call.id) : undefined;
          const storedPolicy = callRecord?.attachmentPolicy;
          const attachmentPolicy = {
            includeNexoraInterview:
              typeof args.includeNexoraInterview === 'boolean'
                ? args.includeNexoraInterview
                : storedPolicy?.includeNexoraInterview ?? false,
            includeAssessmentTranscript:
              typeof args.includeAssessmentTranscript === 'boolean'
                ? args.includeAssessmentTranscript
                : storedPolicy?.includeAssessmentTranscript ?? false,
            assignmentTranscriptId:
              typeof args.assignmentTranscriptId === 'string' && args.assignmentTranscriptId.trim()
                ? args.assignmentTranscriptId.trim()
                : storedPolicy?.assignmentTranscriptId,
          };

          if (!targetRoleOrField) {
            return {
              toolCallId,
              error: 'targetRoleOrField is required (ask the caller what job role, scholarship field, or visa profession they want to apply for).',
            };
          }

          const [wallet, unitCostCents, docs] = await Promise.all([
            this.deps.repository.getCustomerWallet(caller.customerId, caller.identity.userUid),
            this.deps.repository.getAgentCostPerSubmissionCents(agency),
            whatsappAccountSyncService
              .listUserDocuments({
                userUid: caller.identity.userUid,
                email: caller.email,
                customerId: caller.customerId,
                repository: this.deps.repository,
              })
              .catch(() => []),
          ]);

          const totalRequiredCents = unitCostCents * maxSubmissions;
          const maxAffordable =
            unitCostCents > 0 ? Math.floor(wallet.balanceCents / unitCostCents) : 50;

          if (!confirmedByCaller) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                requiresConfirmation: true,
                agency,
                agencyLabel: agencyFriendlyLabel(agency),
                targetRoleOrField,
                targetCountry,
                requestedSubmissions: maxSubmissions,
                unitPriceUsd: (unitCostCents / 100).toFixed(2),
                totalEstimatedUsd: (totalRequiredCents / 100).toFixed(2),
                walletBalanceUsd: wallet.balanceDollars,
                maxAffordable,
                message: `Please read the exact count (${maxSubmissions} ${agencyFriendlyLabel(agency)}) and total cost ($${(totalRequiredCents / 100).toFixed(2)}) aloud and get explicit verbal approval from the caller before calling submit_applications with confirmedByCaller: true.`,
              }),
            };
          }

          if (wallet.balanceCents < totalRequiredCents) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                reason: 'INSUFFICIENT_CREDITS',
                walletBalanceUsd: wallet.balanceDollars,
                unitPriceUsd: (unitCostCents / 100).toFixed(2),
                requestedSubmissions: maxSubmissions,
                totalRequiredUsd: (totalRequiredCents / 100).toFixed(2),
                maxAffordable,
                message:
                  maxAffordable > 0
                    ? `Your current wallet balance is $${wallet.balanceDollars}, which covers up to ${maxAffordable} ${agencyFriendlyLabel(agency)} submission${maxAffordable === 1 ? '' : 's'} at $${(unitCostCents / 100).toFixed(2)} each. Would you like to apply to ${maxAffordable} now, or should I send you a Paystack top-up link?`
                    : `Your current wallet balance is $${wallet.balanceDollars}, and each ${agencyFriendlyLabel(agency)} submission is $${(unitCostCents / 100).toFixed(2)}. Ask if the caller wants you to call send_topup_link to add credits right now.`,
              }),
            };
          }

          const hasCv = docs.some((d) => d.docType === 'CV');
          const hasProfileBackground =
            Boolean(caller.profile.workExperience) ||
            (caller.profile.skills && caller.profile.skills.length >= 2) ||
            additionalNotes.length >= 30;

          if (agency === AgentType.JOB_AGENT && !hasCv && !hasProfileBackground) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                reason: 'CV_REQUIRED',
                message:
                  'This caller does not have a CV on file yet. Ask 2-3 quick questions about their recent job experience, skills, and education, save with update_caller_profile, and either call generate_or_update_document or include those details in additionalNotes so Nexora can generate an ATS CV first.',
              }),
            };
          }

          const jobId = `VAPI-JOB-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
          const now = new Date().toISOString();
          const job: VapiApplicationJob = vapiStore.saveJob({
            jobId,
            callId: call?.id,
            customerId: caller.customerId,
            userUid: caller.identity.userUid,
            phoneDigits: caller.phoneDigits,
            phoneE164: caller.phoneE164,
            callerName: caller.fullName,
            callerEmail: caller.email,
            kind: 'APPLICATION_RUN',
            agency,
            targetRoleOrField,
            targetCountry,
            requestedSubmissions: maxSubmissions,
            attachmentPolicy,
            status: 'QUEUED',
            summary: `Queued ${maxSubmissions} ${agencyFriendlyLabel(agency)} applications for ${targetRoleOrField} in ${targetCountry}.`,
            submittedCount: 0,
            skippedCount: 0,
            submissions: [],
            createdAt: now,
            updatedAt: now,
          });

          if (call?.id) {
            vapiStore.upsertCall(call.id, { jobIds: [jobId] });
          }

          // Send immediate WhatsApp + Email confirmation so caller gets instant receipt while autonomous run executes
          void this.notifyCallerChannels({
            phoneDigits: caller.phoneDigits,
            email: caller.email,
            subject: `Nexora AI Voice Call — Applications Started (${jobId})`,
            whatsappMessage: [
              `🚀 *Nexora AI — Applications Started*`,
              `Ref: \`${jobId}\` · ${agencyFriendlyLabel(agency)}`,
              `Target: *${targetRoleOrField}* (${targetCountry})`,
              `Requested: *${maxSubmissions} submission${maxSubmissions === 1 ? '' : 's'}* (Est. $${(totalRequiredCents / 100).toFixed(2)})`,
              '',
              `Our autonomous AI workforce is matching verified targets and submitting now. You will receive your full itemized receipts here and by email as soon as the batch completes.`,
            ].join('\n'),
            emailBody: `Hi ${caller.fullName},\n\nYour Nexora AI phone call request has started!\n\nReference: ${jobId}\nAgency: ${agencyFriendlyLabel(agency)}\nTarget: ${targetRoleOrField} (${targetCountry})\nRequested Submissions: ${maxSubmissions} (Est. $${(totalRequiredCents / 100).toFixed(2)})\n\nOur autonomous AI workforce is matching verified targets and submitting on your behalf now. Your full itemized receipts will follow automatically once the batch completes, and any bounced emails are refunded to your credit wallet.\n\n— Nexora AI\n${getPublicWebBaseUrl()}/workspace`,
          });

          void this.runApplicationJobAsync({
            job,
            additionalNotes,
            autoBuildCvFirst: agency === AgentType.JOB_AGENT && !hasCv,
            profileSummary: [
              caller.profile.currentOccupation ? `Role: ${caller.profile.currentOccupation}` : '',
              caller.profile.skills?.length ? `Skills: ${caller.profile.skills.join(', ')}` : '',
              caller.profile.workExperience ? `Experience: ${JSON.stringify(caller.profile.workExperience)}` : '',
              caller.profile.educationSummary ? `Education: ${JSON.stringify(caller.profile.educationSummary)}` : '',
              additionalNotes,
            ]
              .filter(Boolean)
              .join('\n'),
          });

          return {
            toolCallId,
            result: JSON.stringify({
              ok: true,
              jobId,
              status: 'QUEUED',
              agency,
              agencyLabel: agencyFriendlyLabel(agency),
              targetRoleOrField,
              targetCountry,
              requestedSubmissions: maxSubmissions,
              estimatedTotalUsd: (totalRequiredCents / 100).toFixed(2),
              estimatedSeconds: 45,
              message: `Your ${maxSubmissions} ${agencyFriendlyLabel(agency)} applications for ${targetRoleOrField} in ${targetCountry} are now running under reference ${jobId}. Every receipt and reply will be sent to your WhatsApp${caller.email ? ` and ${caller.email}` : ''}, and any bounced email is automatically refunded.`,
            }),
          };
        }

        case 'check_application_status': {
          const jobId = typeof args.jobId === 'string' ? args.jobId.trim() : '';
          if (jobId) {
            const job = vapiStore.getJob(jobId);
            if (!job) {
              return {
                toolCallId,
                result: JSON.stringify({
                  found: false,
                  message: `No voice application job was found for reference ${jobId}.`,
                }),
              };
            }
            return {
              toolCallId,
              result: JSON.stringify({
                found: true,
                jobId: job.jobId,
                status: job.status,
                agency: job.agency,
                agencyLabel: agencyFriendlyLabel(job.agency),
                targetRoleOrField: job.targetRoleOrField,
                targetCountry: job.targetCountry,
                requestedSubmissions: job.requestedSubmissions,
                submittedCount: job.submittedCount,
                skippedCount: job.skippedCount,
                documentFileName: job.documentFileName || null,
                remainingBalanceUsd: job.remainingBalanceUsd || null,
                summary: job.summary,
                submissions: job.submissions.slice(0, 8),
                error: job.error || null,
              }),
            };
          }

          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                found: false,
                requiresAccount: true,
                recentJobs: [],
              }),
            };
          }
          const jobs = vapiStore.listJobsForCaller({
            phoneDigits: caller.phoneDigits,
            userUid: caller.identity.userUid,
            limit: 5,
          });
          const wallet = await this.deps.repository.getCustomerWallet(
            caller.customerId,
            caller.identity.userUid,
          );

          return {
            toolCallId,
            result: JSON.stringify({
              found: jobs.length > 0,
              callerName: caller.fullName,
              walletBalanceUsd: wallet.balanceDollars,
              recentJobs: jobs.map((j) => ({
                jobId: j.jobId,
                status: j.status,
                agencyLabel: agencyFriendlyLabel(j.agency),
                targetRoleOrField: j.targetRoleOrField,
                submittedCount: j.submittedCount,
                requestedSubmissions: j.requestedSubmissions,
                summary: j.summary,
                createdAt: j.createdAt,
              })),
            }),
          };
        }

        case 'send_topup_link': {
          const caller = await this.resolveCaller({
            phoneNumber: typeof args.phoneNumber === 'string' ? args.phoneNumber : undefined,
            email: typeof args.email === 'string' ? args.email : undefined,
            call,
          });
          if (!caller.found) {
            return {
              toolCallId,
              result: JSON.stringify({
                ok: false,
                found: false,
                requiresAccount: true,
                message: 'No registered Nexora AI account found in users. Register or link the caller account first before sending a top-up link.',
              }),
            };
          }
          const packageId = String(args.packageId || 'pack_10').trim();
          const pkg =
            paystackService.getPackages().find((p) => p.id === packageId) ||
            paystackService.getPackages()[1]!;
          const targetEmail =
            (typeof args.email === 'string' && args.email.includes('@') ? args.email.trim() : '') ||
            caller.email ||
            `${caller.phoneDigits}@nexora.empirelabs.digital`;
          const webWalletUrl = `${getPublicWebBaseUrl()}/workspace?tab=wallet&topup=${encodeURIComponent(pkg.id)}`;

          let checkoutUrl = webWalletUrl;
          let paymentProvider = 'nexora_portal';
          if (paystackService.isConfigured() && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
            try {
              const tx = await paystackService.initializeTransaction({
                customerId: caller.customerId,
                email: targetEmail,
                packageId: pkg.id,
                callbackUrl: `${getPublicWebBaseUrl()}/workspace?payment=success`,
              });
              checkoutUrl = tx.authorizationUrl;
              paymentProvider = 'paystack';
            } catch (err) {
              logger.warn({ err }, 'Paystack init failed during Vapi call; using Nexora wallet link');
            }
          }

          await this.notifyCallerChannels({
            phoneDigits: caller.phoneDigits,
            email: caller.email,
            subject: `Nexora AI Wallet Top-Up ($${pkg.creditDollars})`,
            whatsappMessage: `💳 *Nexora AI Wallet Top-Up*\n\nPackage: *${pkg.name} ($${pkg.creditDollars})*\nComplete your secure top-up here:\n${checkoutUrl}\n\nAs soon as payment completes, your credits are available immediately on Phone, WhatsApp, and Web.`,
            emailBody: `Hi ${caller.fullName},\n\nHere is your secure Nexora AI wallet top-up link for ${pkg.name} ($${pkg.creditDollars}):\n${checkoutUrl}\n\nOnce completed, your credits are available immediately across Phone, WhatsApp, and Web.\n\n— Nexora AI`,
          });

          return {
            toolCallId,
            result: JSON.stringify({
              ok: true,
              packageName: pkg.name,
              amountUsd: pkg.creditDollars,
              paymentProvider,
              checkoutUrl,
              deliveredVia: [
                /^\d{9,15}$/.test(caller.phoneDigits) ? 'WhatsApp' : null,
                caller.email ? `Email (${caller.email})` : null,
              ].filter(Boolean),
              message: `Sent the $${pkg.creditDollars} ${pkg.name} payment link to your WhatsApp${caller.email ? ' and email' : ''}. As soon as you complete it, I can submit your applications right away.`,
            }),
          };
        }

        default:
          return {
            toolCallId,
            error: `Unsupported Vapi tool: ${name || 'unknown'}`,
          };
      }
    } catch (err) {
      logger.error({ err, toolName: name }, 'Vapi tool execution failed');
      return {
        toolCallId,
        error: err instanceof Error ? err.message : 'Nexora AI could not complete that tool call.',
      };
    }
  }

  private async runDocumentBuildAsync(params: {
    job: VapiApplicationJob;
    docType: string;
    instructions: string;
    targetRole: string;
    targetCountry: string;
    studyLevel?: string;
    fieldOfStudy?: string;
    nationality?: string;
  }): Promise<void> {
    const { job } = params;
    try {
      let generatedFileName: string | undefined;
      let generatedFilePath: string | undefined;
      let generatedDownloadUrl: string | undefined;

      if (params.docType === 'SCHOLARSHIP_SOP') {
        const schCtx = parseScholarshipContextFromMessages(
          `Applicant Name: ${job.callerName}\nNationality: ${params.nationality || 'International'}\nStudy Level: ${params.studyLevel || "Master's Degree"}\nField of Study: ${params.fieldOfStudy || params.targetRole}\nTarget Country: ${params.targetCountry}\nAdditional Notes: ${params.instructions}`,
          {
            applicantName: job.callerName,
            email: job.callerEmail,
            phone: job.phoneE164,
            targetCountry: params.targetCountry,
          },
        );
        const pkg = await buildScholarshipDocumentPackage({
          customerId: job.customerId,
          userUid: job.userUid,
          context: schCtx,
          generateSop: true,
          generateAcademicCv: true,
        });
        const primary = pkg.sop || pkg.academicCv;
        generatedFileName = primary?.fileName;
        generatedFilePath = primary?.filePath;
        generatedDownloadUrl = primary?.downloadUrl;
      } else if (params.docType === 'RELOCATION_DOSSIER') {
        const pkg = await buildRelocationDocumentPackage({
          customerId: job.customerId,
          userUid: job.userUid,
          context: {
            applicantName: job.callerName,
            profession: params.targetRole,
            nationality: params.nationality || 'South African / International',
            destinationCountry: params.targetCountry,
            relocationPurpose: 'Work Visa & International Sponsorship',
            email: job.callerEmail,
            phone: job.phoneE164,
            notes: params.instructions,
          },
          generateDossier: true,
          generateRelocationCv: false,
        });
        generatedFileName = pkg.dossier?.fileName;
        generatedFilePath = pkg.dossier?.filePath;
        generatedDownloadUrl = pkg.dossier?.downloadUrl;
      } else {
        const candCtx = parseCandidateContextFromMessages(
          `Candidate Name: ${job.callerName}\nTarget Role: ${params.targetRole}\nTarget Location: ${params.targetCountry}\nCandidate Background: ${params.instructions}`,
          {
            candidateName: job.callerName,
            email: job.callerEmail,
            phone: job.phoneE164,
            location: params.targetCountry,
          },
        );
        candCtx.latestEditInstruction = params.instructions;
        const cvPdf = await buildRecruitmentCvPackage({
          customerId: job.customerId,
          userUid: job.userUid,
          context: candCtx,
        });
        generatedFileName = cvPdf.fileName;
        generatedFilePath = cvPdf.filePath;
        generatedDownloadUrl = cvPdf.downloadUrl;
      }

      vapiStore.saveJob({
        ...job,
        status: 'COMPLETED',
        documentFileName: generatedFileName,
        documentDownloadUrl: generatedDownloadUrl,
        summary: `Generated ${params.docType.replace(/_/g, ' ')} PDF (${generatedFileName || 'document.pdf'}) and saved to your vault.`,
        completedAt: new Date().toISOString(),
      });

      await this.notifyCallerChannels({
        phoneDigits: job.phoneDigits,
        email: job.callerEmail,
        subject: `Your Nexora AI ${params.docType.replace(/_/g, ' ')} PDF is Ready`,
        whatsappMessage: `📄 *Your ${params.docType.replace(/_/g, ' ')} PDF is Ready!*\n\nPrepared from your Nexora AI phone call and saved to your Supporting Documents vault. Open the attached PDF to review it or reply with any edits.`,
        emailBody: `Hi ${job.callerName},\n\nYour ${params.docType.replace(/_/g, ' ')} PDF from your Nexora AI voice call is ready and attached.\n\nReference: ${job.jobId}\n\n— Nexora AI`,
        pdfPath: generatedFilePath,
        pdfFileName: generatedFileName,
        pdfCaption: `${job.callerName} — ${params.docType.replace(/_/g, ' ')}`,
      });
    } catch (err) {
      logger.error({ err, jobId: job.jobId }, 'Vapi async document build failed');
      vapiStore.saveJob({
        ...job,
        status: 'FAILED',
        error: err instanceof Error ? err.message : 'Document generation failed',
        summary: 'Document generation encountered an error.',
        completedAt: new Date().toISOString(),
      });
    }
  }

  private async runApplicationJobAsync(params: {
    job: VapiApplicationJob;
    additionalNotes: string;
    autoBuildCvFirst: boolean;
    profileSummary: string;
  }): Promise<void> {
    const { job } = params;
    vapiStore.saveJob({
      ...job,
      status: 'IN_PROGRESS',
      summary: `Running ${job.requestedSubmissions} ${agencyFriendlyLabel(job.agency)} applications for ${job.targetRoleOrField}...`,
    });

    try {
      let generatedCvName: string | undefined;
      let generatedCvPath: string | undefined;

      if (params.autoBuildCvFirst) {
        const candCtx = parseCandidateContextFromMessages(
          `Candidate Name: ${job.callerName}\nTarget Role: ${job.targetRoleOrField}\nTarget Location: ${job.targetCountry || 'South Africa'}\nCandidate Background: ${params.profileSummary}`,
          {
            candidateName: job.callerName,
            email: job.callerEmail,
            phone: job.phoneE164,
            location: job.targetCountry,
          },
        );
        const cvPdf = await buildRecruitmentCvPackage({
          customerId: job.customerId,
          userUid: job.userUid,
          context: candCtx,
        });
        generatedCvName = cvPdf.fileName;
        generatedCvPath = cvPdf.filePath;
      }

      const approvalPrompt = [
        `APPROVE ${job.requestedSubmissions}`,
        `Apply on candidate behalf via Nexora AI Voice Agent (${job.jobId}).`,
        `Applicant Name: ${job.callerName}`,
        job.callerEmail ? `Applicant Email: ${job.callerEmail}` : '',
        job.phoneE164 ? `Applicant Phone: ${job.phoneE164}` : '',
        `Target Role / Field: ${job.targetRoleOrField}`,
        job.targetCountry ? `Target Country: ${job.targetCountry}` : '',
        generatedCvName ? `[APPROVED PDF: ${generatedCvName}]` : '',
        params.profileSummary ? `Background & Preferences:\n${params.profileSummary}` : '',
        'Yes, proceed and submit the applications now.',
      ]
        .filter(Boolean)
        .join('\n');

      const result = await this.deps.orchestratorService.handleIncomingWhatsAppMessage(
        {
          externalMessageId: `vapi-${job.jobId}`,
          senderJid: `${job.phoneDigits}@s.whatsapp.net`,
          senderPhoneNumber: job.phoneDigits,
          pushName: job.callerName,
          messageType: 'TEXT',
          textContent: approvalPrompt,
          timestamp: new Date(),
        },
        {
          skipWhatsAppSend: true,
          suppressRunReceipt: true,
          preferredAgent: job.agency,
          maxSubmissions: job.requestedSubmissions,
          jobAttachPolicy: job.attachmentPolicy,
        },
      );

      const submitted = (result.submittedApplications || []).map((s) => ({
        receiptId: s.receiptId,
        targetName: s.targetName,
        status: s.status,
        contactEmail: s.contactEmail,
        applicationUrl: s.applicationUrl,
        submittedAt: s.submittedAt,
      }));
      const wallet = await this.deps.repository.getCustomerWallet(job.customerId, job.userUid);
      const docName = result.generatedDocument?.fileName || generatedCvName;
      const docPath = result.generatedDocument?.filePath || generatedCvPath;

      const summaryText =
        submitted.length > 0
          ? `Submitted ${submitted.length} ${agencyFriendlyLabel(job.agency)} application${submitted.length === 1 ? '' : 's'} for ${job.targetRoleOrField} in ${job.targetCountry || 'target region'}. Remaining balance: $${wallet.balanceDollars}.`
          : result.responseText?.slice(0, 320) ||
            `Completed processing for ${job.targetRoleOrField}. Remaining balance: $${wallet.balanceDollars}.`;

      vapiStore.saveJob({
        ...job,
        status: 'COMPLETED',
        submittedCount: submitted.length,
        skippedCount: result.submissionTelemetry?.skippedCount || 0,
        submissions: submitted,
        documentFileName: docName,
        documentDownloadUrl: result.generatedDocument?.downloadUrl,
        remainingBalanceUsd: wallet.balanceDollars,
        summary: summaryText,
        completedAt: new Date().toISOString(),
      });

      const receiptLines = submitted
        .slice(0, 10)
        .map(
          (s, idx) =>
            `${idx + 1}. ${s.targetName}${s.contactEmail ? ` (${s.contactEmail})` : ''} — ${s.receiptId}`,
        )
        .join('\n');

      await this.notifyCallerChannels({
        phoneDigits: job.phoneDigits,
        email: job.callerEmail,
        subject: `Nexora AI Voice Applications Update (${job.jobId})`,
        whatsappMessage: [
          `✅ *Nexora AI Voice Call Applications Complete*`,
          `Ref: \`${job.jobId}\` · ${agencyFriendlyLabel(job.agency)}`,
          '',
          summaryText,
          receiptLines ? `\n*Submitted Targets:*\n${receiptLines}` : '',
          `\nRemaining Wallet Balance: *$${wallet.balanceDollars}*`,
        ]
          .filter(Boolean)
          .join('\n'),
        emailBody: `Hi ${job.callerName},\n\nHere is the summary of the applications you requested on your Nexora AI phone call (${job.jobId}):\n\n${summaryText}\n\n${receiptLines || 'See your Nexora AI portal for full details.'}\n\nRemaining Balance: $${wallet.balanceDollars}\nPortal: ${getPublicWebBaseUrl()}/workspace\n\n— Nexora AI`,
        pdfPath: docPath,
        pdfFileName: docName,
        pdfCaption: docName ? `${job.callerName} — Application Document` : undefined,
      });
    } catch (err) {
      logger.error({ err, jobId: job.jobId }, 'Vapi async application job failed');
      vapiStore.saveJob({
        ...job,
        status: 'FAILED',
        error: err instanceof Error ? err.message : 'Autonomous application run failed',
        summary: 'Application run encountered an error; no unverified submissions were charged.',
        completedAt: new Date().toISOString(),
      });
    }
  }

  /**
   * Handles Vapi tool-calls endpoint (`POST /api/v1/vapi/tools`).
   * Always returns `{ results: [...] }` with HTTP 200 per Vapi contract.
   */
  public async handleToolCalls(body: VapiWebhookRequest): Promise<{
    results: VapiToolResult[];
    error?: string;
  }> {
    const toolCalls = extractVapiToolCalls(body);
    if (toolCalls.length === 0) {
      return {
        results: [],
        error: 'No tool calls were included in the request.',
      };
    }

    const results: VapiToolResult[] = [];
    for (const tc of toolCalls) {
      results.push(await this.executeToolCall(tc, body?.message?.call));
    }
    return { results };
  }

  /**
   * Unified Vapi Server URL handler (`POST /api/v1/vapi/webhook`):
   * - `tool-calls` / `function-call`
   * - `assistant-request` (dynamic inbound caller recognition & personalized prompt!)
   * - `status-update`
   * - `end-of-call-report`
   */
  public async handleServerWebhook(body: VapiWebhookRequest): Promise<Record<string, unknown>> {
    const msg = body?.message;
    const type = (msg?.type || '').trim();

    if (type === 'tool-calls' || type === 'function-call' || extractVapiToolCalls(body).length > 0) {
      return this.handleToolCalls(body);
    }

    if (type === 'assistant-request') {
      const call = msg?.call;
      const callerPhone = call?.customer?.number;
      let callerHints: Parameters<typeof buildNexoraVapiSystemPrompt>[0] | undefined;

      if (callerPhone) {
        try {
          const caller = await this.resolveCaller({ phoneNumber: callerPhone, call });
          if (caller.found) {
            const [wallet, pricing, docs] = await Promise.all([
              this.deps.repository.getCustomerWallet(caller.customerId, caller.identity.userUid),
              this.getLiveAgencyPricing(),
              whatsappAccountSyncService
                .listUserDocuments({
                  userUid: caller.identity.userUid,
                  email: caller.email,
                  customerId: caller.customerId,
                  repository: this.deps.repository,
                })
                .catch(() => []),
            ]);
            callerHints = {
              callerName: caller.fullName !== 'Caller' ? caller.fullName : undefined,
              walletBalanceUsd: wallet.balanceDollars,
              hasCv: docs.some((d) => d.docType === 'CV'),
              jobPriceUsd: pricing.JOB_AGENT.usd,
              scholarshipPriceUsd: pricing.EDUCATION_AGENT.usd,
              visaPriceUsd: pricing.VISA_AGENT.usd,
              businessPriceUsd: pricing.BUSINESS_AGENT.usd,
            };
            if (call?.id) {
              vapiStore.upsertCall(call.id, {
                callerPhone: caller.phoneE164,
                phoneDigits: caller.phoneDigits,
                userUid: caller.identity.userUid,
                callerName: caller.fullName,
                status: 'ringing',
              });
            }
          }
        } catch (err) {
          logger.debug({ err }, 'Could not preload inbound Vapi caller hints');
        }
      }

      if (env.VAPI_ASSISTANT_ID) {
        const assistantCfg = buildNexoraVapiAssistantConfig({ callerHints });
        return {
          assistantId: env.VAPI_ASSISTANT_ID,
          assistantOverrides: {
            firstMessage: assistantCfg.firstMessage,
            model: assistantCfg.model,
          },
        };
      }

      return {
        assistant: buildNexoraVapiAssistantConfig({ callerHints }),
      };
    }

    if (type === 'status-update') {
      const callId = msg?.call?.id;
      if (callId) {
        const norm = normalizeVapiPhone(msg?.call?.customer?.number);
        vapiStore.upsertCall(callId, {
          callerPhone: norm.e164 || msg?.call?.customer?.number,
          phoneDigits: norm.digits || undefined,
          status: msg?.status || msg?.call?.status || 'updated',
        });
      }
      return { ok: true };
    }

    if (type === 'end-of-call-report') {
      const callId = msg?.call?.id || `call-${crypto.randomUUID().slice(0, 8)}`;
      const norm = normalizeVapiPhone(msg?.call?.customer?.number);
      const transcript = msg?.transcript || msg?.artifact?.transcript || undefined;
      const summary = msg?.summary || msg?.analysis?.summary || undefined;
      const recordingUrl = msg?.recordingUrl || msg?.artifact?.recordingUrl || undefined;

      vapiStore.upsertCall(callId, {
        callerPhone: norm.e164 || msg?.call?.customer?.number,
        phoneDigits: norm.digits || undefined,
        status: 'ended',
        endedReason: msg?.endedReason,
        durationSeconds: msg?.durationSeconds,
        summary,
        transcript: transcript?.slice(0, 12000),
        recordingUrl,
        endedAt: msg?.call?.endedAt || new Date().toISOString(),
      });

      return { ok: true, recorded: true, callId };
    }

    return { ok: true, ignoredType: type || 'unknown' };
  }
}
