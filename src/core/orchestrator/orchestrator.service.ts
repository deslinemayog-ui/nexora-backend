import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import {
  AgentType,
  ExecutionStatus,
  MessageType,
  Project,
  Task,
  TaskStatus,
} from '../../database/types';
import { agentRegistry, SpecialistAgentRegistry } from '../../agents/agent.registry';
import { CV_EDIT_OR_REGEN_INTENT_RE } from '../../agents/base.agent';
import { ApprovalService } from '../../approvals/approval.service';
import { WhatsAppService } from '../../channels/whatsapp/whatsapp.service';
import { IncomingWhatsAppMessage } from '../../channels/whatsapp/whatsapp.types';
import { whatsappAuthService } from '../../channels/whatsapp/whatsapp-auth.service';
import { whatsappAccountSyncService } from '../../channels/whatsapp/whatsapp-account-sync.service';
import { whatsappConciergeService } from '../../channels/whatsapp/whatsapp-concierge.service';
import {
  formatForWhatsApp,
  formatWhatsAppDocTitle,
  formatWhatsAppFileName,
  splitWhatsAppChunks,
} from '../../channels/whatsapp/whatsapp.formatter';
import { NexoraRepository } from '../../database/repository';
import { DocumentService } from '../../documents/document.service';
import { MemoryService } from '../../memory/memory.service';
import { platformStore } from '../../modules/platform/platform.store';
import { NotificationService } from '../../notifications/notification.service';
import { OpenClawService } from '../../openclaw/openclaw.service';
import { ProjectService } from '../../projects/project.service';
import { QueueService } from '../../queues/queue.service';
import { AgentTaskJobPayload } from '../../queues/queue.types';
import { TaskService } from '../../tasks/task.service';
import { autonomousWorkerService } from '../../tools/autonomous-worker.service';
import { downloadFromFirebaseStorage, uploadToFirebaseStorage } from '../../tools/firebase-storage.service';
import { logger } from '../../utils/logger';
import { ConversationService } from '../conversation/conversation.service';
import { CustomerService } from '../customer/customer.service';
import { DetectedIntent, IntentDetector, intentDetector } from './intent.detector';
import { evaluateRestrictedRequest } from '../permissions/security-guard';
import { buildSignedDocumentDownloadUrl } from '../../utils/signed-url';

export interface OrchestrationResult {
  customerId: string;
  conversationId: string;
  detectedIntent: DetectedIntent;
  routedAgent: AgentType;
  project?: Project;
  tasks?: Task[];
  responseText: string;
  openclawRunId?: string;
  wasDuplicate?: boolean;
  thinkingSummary?: string;
  thinkingDurationMs?: number;
  generatedDocument?: {
    fileName: string;
    filePath: string;
    fileSizeBytes: number;
    estimatedPages: number;
    downloadUrl: string;
    docKind?: 'PITCH_DECK' | 'BUSINESS_PLAN' | 'CV' | 'OTHER';
    docLabel?: string;
    createdAt: string;
  };
  generatedDocuments?: Array<{
    fileName: string;
    filePath: string;
    fileSizeBytes: number;
    estimatedPages: number;
    downloadUrl: string;
    docKind?: 'PITCH_DECK' | 'BUSINESS_PLAN' | 'CV' | 'OTHER';
    docLabel?: string;
    createdAt: string;
  }>;
  submittedApplications?: Array<{
    receiptId: string;
    targetName: string;
    portalUrl: string;
    applicationUrl: string;
    contactEmail?: string;
    status: string;
    submittedAt: string;
    browserFormProof?: unknown;
  }>;
  submissionTelemetry?: {
    discoveredCount: number;
    attemptedCount: number;
    deliveredCount: number;
    skippedCount: number;
    byStatus: Record<string, number>;
    entries: Array<{
      targetName: string;
      company?: string;
      applicationUrl?: string;
      contactEmail?: string;
      status: string;
      reason: string;
      atsProvider?: string;
      receiptId?: string;
      timestamp: string;
    }>;
  };
}

/**
 * Central Nexora AI Orchestrator (Section 6).
 * Coordinates the 10-step message lifecycle:
 * 1. Receive WhatsApp message
 * 2. Identify customer & tenant context
 * 3. Understand customer intent
 * 4. Distinguish simple questions vs. multi-step projects
 * 5. Create or resume persistent project & tasks
 * 6. Select appropriate specialist agent
 * 7. Delegate execution through OpenClaw in isolated tenant session
 * 8. Track execution progress & background jobs
 * 9. Store results, memories, and audit logs
 * 10. Send updates/responses to the customer through WhatsApp
 */
export class OrchestratorService {
  private readonly detector: IntentDetector;
  private readonly registry: SpecialistAgentRegistry;

  constructor(
    private readonly repository: NexoraRepository,
    private readonly whatsappService: WhatsAppService,
    private readonly openclawService: OpenClawService,
    private readonly customerService: CustomerService,
    private readonly conversationService: ConversationService,
    private readonly memoryService: MemoryService,
    private readonly projectService: ProjectService,
    private readonly taskService: TaskService,
    private readonly documentService: DocumentService,
    private readonly approvalService: ApprovalService,
    private readonly notificationService: NotificationService,
    private readonly queueService: QueueService,
    options?: {
      detector?: IntentDetector;
      registry?: SpecialistAgentRegistry;
    },
  ) {
    this.detector = options?.detector ?? intentDetector;
    this.registry = options?.registry ?? agentRegistry;

    this.registerBackgroundWorkers();
  }

  public bindToWhatsAppGateway(): void {
    this.whatsappService.onMessage(async (incoming) => {
      await this.handleIncomingWhatsAppMessage(incoming);
    });
  }

  private registerBackgroundWorkers(): void {
    this.queueService.registerProcessor<AgentTaskJobPayload>(
      'nexora-agent-execution',
      async (job, updateProgress) => {
        await updateProgress(25, 'Starting specialist agent task');
        const specialist = this.registry.getAgent(job.agentType);
        const profile = await this.customerService.getProfileForTenant(job.customerId);
        const memoryContext = await this.memoryService.buildMemoryContextPrompt(job.customerId);
        const projectBundle = await this.projectService.getProject(
          job.customerId,
          job.projectId,
        );
        const activeTask = projectBundle.tasks.find((t) => t.id === job.taskId);

        await updateProgress(50, 'Executing via OpenClaw');
        const output = await specialist.execute(this.openclawService, {
          customerId: job.customerId,
          sessionKey: job.openclawSessionKey,
          userMessage: job.prompt,
          profile,
          memoryContext,
          conversationContext: [],
          activeProject: projectBundle.project,
          activeTask,
        });

        await this.repository.recordAgentExecution({
          customerId: job.customerId,
          agentType: job.agentType,
          projectId: job.projectId,
          taskId: job.taskId,
          openclawSessionKey: job.openclawSessionKey,
          openclawRunId: output.runId,
          status: ExecutionStatus.COMPLETED,
          promptSummary: job.prompt,
          responseSummary: output.responseText,
          tokensUsed: output.tokensUsed,
          toolCallsCount: output.toolCallsCount,
          durationMs: output.durationMs,
        });

        await this.taskService.markTaskStatus(
          job.customerId,
          job.taskId,
          TaskStatus.COMPLETED,
          { summary: output.responseText },
        );

        await updateProgress(100, 'Completed');
        await this.notificationService.notifyCustomerProgress({
          customerId: job.customerId,
          recipientJid: job.recipientJid,
          projectId: job.projectId,
          title: `Task Update: ${activeTask?.title ?? 'Progress'}`,
          message: output.responseText,
        });
      },
    );
  }

  public async handleIncomingWhatsAppMessage(
    incoming: IncomingWhatsAppMessage,
    options?: { skipWhatsAppSend?: boolean; suppressRunReceipt?: boolean; preferredAgent?: AgentType; maxSubmissions?: number; deepThink?: boolean; jobAttachPolicy?: { includeNexoraInterview: boolean; includeAssessmentTranscript: boolean; assignmentTranscriptId?: string } },
  ): Promise<OrchestrationResult> {
    // Step 1: Check database-level deduplication
    const alreadyProcessed = await this.conversationService.isDuplicateMessage(
      incoming.externalMessageId,
    );
    if (alreadyProcessed) {
      logger.debug(
        { externalMessageId: incoming.externalMessageId },
        'Ignoring duplicate WhatsApp message in OrchestratorService',
      );
      const { customer } = await this.customerService.resolveCustomerFromWhatsApp({
        senderNumberOrJid: incoming.senderPhoneNumber,
        displayName: incoming.pushName,
      });
      const conv = await this.conversationService.getOrCreateActiveConversation(customer.id);
      return {
        customerId: customer.id,
        conversationId: conv.id,
        detectedIntent: {
          category: 'CONVERSATIONAL_FOLLOWUP',
          specialistAgent: AgentType.RESEARCH_AGENT,
          isMultiStepProject: false,
          confidence: 1,
        },
        routedAgent: AgentType.RESEARCH_AGENT,
        responseText: '',
        wasDuplicate: true,
      };
    }

    // Step 2: Identify Customer & Profile
    const { customer, profile } = await this.customerService.resolveCustomerFromWhatsApp({
      senderNumberOrJid: incoming.senderPhoneNumber,
      displayName: incoming.pushName,
    });

    if (
      incoming.pushName &&
      !/^(web chat customer|web console user|guest user|direct openclaw user|customer|applicant)$/i.test(
        incoming.pushName.trim(),
      ) &&
      profile.fullName !== incoming.pushName.trim()
    ) {
      profile.fullName = incoming.pushName.trim();
      await this.customerService.updateProfileFromExtractedData(customer.id, {
        fullName: incoming.pushName.trim(),
      });
    }

    const isRealWhatsAppTurn = !options?.skipWhatsAppSend;
    const waIdentity = isRealWhatsAppTurn
      ? whatsappAuthService.resolveIdentity(incoming.senderPhoneNumber, incoming.pushName)
      : null;

    if (isRealWhatsAppTurn && waIdentity) {
      autonomousWorkerService.registerSessionUserUid(customer.id, waIdentity.userUid);
      autonomousWorkerService.registerSessionSubmissionMode(customer.id, 'EMAIL_ONLY');
      autonomousWorkerService.registerSessionInvestorAttachPolicy(customer.id, {
        includePitchDeck: true,
        includeBusinessPlan: false,
        includeOtherInvestorDocs: false,
        includePitchRoom: true,
        skipConflictingVcs: true,
      });
      autonomousWorkerService.registerSessionRealContact(customer.id, {
        email: waIdentity.email || profile.email || undefined,
        phone: waIdentity.phoneE164,
      });
      if (waIdentity.email && !profile.email) {
        profile.email = waIdentity.email;
        await this.customerService.updateProfileFromExtractedData(customer.id, {
          email: waIdentity.email,
        });
      }
      if (waIdentity.displayName && !profile.fullName) {
        profile.fullName = waIdentity.displayName;
      }
      if (waIdentity.isWebLinked) {
        await whatsappAccountSyncService
          .hydrateCustomerProfileFromAccount({
            identity: waIdentity,
            customerId: customer.id,
            repository: this.repository,
          })
          .catch(() => null);
      }
    }

    let typingHeartbeat: ReturnType<typeof setInterval> | null = null;
    if (!options?.skipWhatsAppSend) {
      await this.whatsappService.setTyping(incoming.senderJid, true);
      typingHeartbeat = setInterval(() => {
        void this.whatsappService.setTyping(incoming.senderJid, true).catch(() => undefined);
      }, 18_000);
    }

    try {
      const conversation = await this.conversationService.getOrCreateActiveConversation(
        customer.id,
      );
      if (isRealWhatsAppTurn) {
        autonomousWorkerService.registerSessionConversation(customer.id, conversation.id);
      }

      // Process media attachment if present (CV, PDF, DOCX, Voice Note, Photo OCR)
      let effectiveText = incoming.textContent;
      let mediaDocumentId: string | undefined;
      let hasUploadedCv = false;

      if (incoming.media) {
        const processedDoc = await this.documentService.processAndStoreDocument({
          customerId: customer.id,
          projectId: conversation.activeProjectId ?? undefined,
          originalFileName: incoming.media.fileName,
          mimeType: incoming.media.mimeType,
          buffer: incoming.media.buffer,
        });

        mediaDocumentId = processedDoc.document.id;
        if (processedDoc.cvMetadata) {
          hasUploadedCv = true;
          await this.customerService.updateProfileFromExtractedData(customer.id, {
            email: processedDoc.cvMetadata.email,
            yearsOfExperience: processedDoc.cvMetadata.yearsOfExperience,
            skills: processedDoc.cvMetadata.skills,
            educationSummary: processedDoc.cvMetadata.educationSummary,
            workExperience: processedDoc.cvMetadata.workExperience,
          });
          if (isRealWhatsAppTurn && waIdentity && processedDoc.cvMetadata.email && !waIdentity.email) {
            whatsappAuthService.updateProfileForPhone(waIdentity.phoneDigits, {
              email: processedDoc.cvMetadata.email,
            });
            autonomousWorkerService.registerSessionRealContact(customer.id, {
              email: processedDoc.cvMetadata.email,
              phone: waIdentity.phoneE164,
            });
          }
        }

        // Sync WhatsApp uploaded PDF/DOCX/Image into unified Supporting Documents Vault so Web + all 5 agents can use it
        if (isRealWhatsAppTurn && waIdentity && !incoming.media.isVoiceNote) {
          await this.syncWhatsAppUploadToVault({
            userUid: waIdentity.userUid,
            fileName: incoming.media.fileName,
            mimeType: incoming.media.mimeType,
            buffer: incoming.media.buffer,
            extractedText: processedDoc.extractedText,
            isCv: hasUploadedCv,
            pinnedAgent: whatsappConciergeService.getPinnedAgent(waIdentity.phoneDigits),
          });
        }

        if (!effectiveText && processedDoc.extractedText) {
          effectiveText = incoming.media.isVoiceNote
            ? processedDoc.extractedText
            : `[Attached ${processedDoc.document.documentType}: ${processedDoc.document.originalFileName}]\n${processedDoc.extractedText}`;
        } else if (processedDoc.extractedText) {
          effectiveText = `${effectiveText}\n\n[Extracted Document Content (${processedDoc.document.documentType})]:\n${processedDoc.extractedText}`;
        }
      }

      if (!effectiveText || effectiveText.trim().length === 0) {
        effectiveText = `[Received ${incoming.messageType} message]`;
      }

      // Auto-capture email address mentioned naturally in WhatsApp chat so outbound apps use the user's real email
      if (isRealWhatsAppTurn && waIdentity && !waIdentity.email) {
        const emailInMsg = effectiveText.match(/\b([a-zA-Z0-9._%+-]+@(?!nexora\.ai\b|example\.com\b)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/i)?.[1];
        if (emailInMsg) {
          whatsappAuthService.updateProfileForPhone(waIdentity.phoneDigits, { email: emailInMsg });
          waIdentity.email = emailInMsg.toLowerCase();
          autonomousWorkerService.registerSessionRealContact(customer.id, {
            email: waIdentity.email,
            phone: waIdentity.phoneE164,
          });
        }
      }

      // WhatsApp Full-Parity Concierge Hub (Native Dropdowns, Buttons, Docs Vault, Task History, Login/Sync, Wallet, Autopilot, Investor Challenge, Meeting Agent)
      let effectivePreferredAgent = options?.preferredAgent;
      let effectiveMaxSubmissionsOverride = options?.maxSubmissions;
      let resumedFirestoreTaskId: string | undefined;
      let jobAttachments: { includeNexoraInterview: boolean; includeAssessmentTranscript: boolean; assignmentTranscriptId?: string } | undefined;

      if (isRealWhatsAppTurn && waIdentity) {
        autonomousWorkerService.registerSessionJobAttachPolicy(customer.id, undefined);
        const concierge = await whatsappConciergeService.handleIncoming({
          identity: waIdentity,
          customerId: customer.id,
          rawText: effectiveText,
          interactiveId: incoming.interactiveId,
          hasMedia: Boolean(incoming.media && !incoming.media.isVoiceNote),
          repository: this.repository,
        });

        if (concierge.handled && (concierge.interactive || concierge.replyText || concierge.mediaToSend?.length)) {
          const routedForLog = concierge.routedAgent || AgentType.RESEARCH_AGENT;
          await this.conversationService.recordInboundMessage({
            customerId: customer.id,
            conversationId: conversation.id,
            externalMessageId: incoming.externalMessageId,
            messageType: incoming.messageType as MessageType,
            content: effectiveText,
            mediaDocumentId,
            detectedIntent: 'CONVERSATIONAL_FOLLOWUP',
            routedAgentType: routedForLog,
          });

          let lastExtId = `wa-hub-${Date.now()}`;
          const formattedReply = formatForWhatsApp(concierge.replyText || '');

          // 1. Send any requested Vault / Task document files natively first
          if (concierge.mediaToSend && concierge.mediaToSend.length > 0) {
            for (const m of concierge.mediaToSend) {
              const mediaReceipt = await this.whatsappService.sendMedia(incoming.senderJid, m);
              lastExtId = mediaReceipt.externalMessageId;
            }
          }

          // 2. Send native Meta WhatsApp Interactive Dropdown / Buttons / CTA URL (with automatic text fallback)
          if (concierge.interactive) {
            const receipt = await this.whatsappService.sendInteractive(
              incoming.senderJid,
              concierge.interactive,
            );
            lastExtId = receipt.externalMessageId;
          } else if (formattedReply && !concierge.mediaToSend?.length) {
            const chunks = splitWhatsAppChunks(formattedReply);
            for (let i = 0; i < chunks.length; i++) {
              const receipt = await this.whatsappService.sendText(
                incoming.senderJid,
                chunks[i]!,
              );
              lastExtId = receipt.externalMessageId;
            }
          }

          // 3. Send optional follow-up quick-reply buttons (e.g. right after delivering a Vault PDF)
          if (concierge.followUpInteractive) {
            const followReceipt = await this.whatsappService.sendInteractive(
              incoming.senderJid,
              concierge.followUpInteractive,
            );
            lastExtId = followReceipt.externalMessageId;
          }

          await this.conversationService.recordOutboundMessage({
            customerId: customer.id,
            conversationId: conversation.id,
            externalMessageId: lastExtId,
            content: formattedReply,
            routedAgentType: routedForLog,
          });

          return {
            customerId: customer.id,
            conversationId: conversation.id,
            detectedIntent: {
              category: 'CONVERSATIONAL_FOLLOWUP',
              specialistAgent: routedForLog,
              isMultiStepProject: false,
              confidence: 1,
            },
            routedAgent: routedForLog,
            responseText: formattedReply,
          };
        }

        if (concierge.forwardToAgent) {
          effectiveText = concierge.forwardToAgent.prompt;
          effectivePreferredAgent = concierge.forwardToAgent.preferredAgent;
          if (typeof concierge.forwardToAgent.maxSubmissions === 'number') {
            effectiveMaxSubmissionsOverride = concierge.forwardToAgent.maxSubmissions;
          }
          if (concierge.forwardToAgent.activeFirestoreTaskId) {
            resumedFirestoreTaskId = concierge.forwardToAgent.activeFirestoreTaskId;
          }
          jobAttachments = concierge.forwardToAgent.jobAttachments;
          autonomousWorkerService.registerSessionJobAttachPolicy(customer.id, jobAttachments);
        }
      }

      // VAPI voice calls can pass attachment policy directly via options
      if (options?.jobAttachPolicy) {
        jobAttachments = options.jobAttachPolicy;
        autonomousWorkerService.registerSessionJobAttachPolicy(customer.id, jobAttachments);
      }

      // Security & Compliance Guardrail: Reject OS manipulation, unrelated file access, and certificate/gov doc edits
      const guard = evaluateRestrictedRequest(effectiveText);
      if (guard.blocked && guard.userMessage) {
        await this.repository.createAuditLog({
          customerId: customer.id,
          actorType: 'SYSTEM',
          actorId: guard.category || 'POLICY_BLOCK',
          action: 'RESTRICTED_REQUEST_REJECTED',
          resourceType: 'CONVERSATION',
          resourceId: conversation.id,
          details: {
            category: guard.category,
            reason: guard.reason,
          },
        });

        await this.conversationService.recordInboundMessage({
          customerId: customer.id,
          conversationId: conversation.id,
          externalMessageId: incoming.externalMessageId,
          messageType: incoming.messageType,
          content: effectiveText,
          mediaDocumentId,
          detectedIntent: guard.category || 'SECURITY_BLOCK',
          routedAgentType: AgentType.RESEARCH_AGENT,
        });

        await this.conversationService.recordOutboundMessage({
          customerId: customer.id,
          conversationId: conversation.id,
          content: guard.userMessage,
          routedAgentType: AgentType.RESEARCH_AGENT,
        });

        if (!options?.skipWhatsAppSend) {
          await this.whatsappService.sendText(incoming.senderJid, guard.userMessage);
        }

        return {
          customerId: customer.id,
          conversationId: conversation.id,
          detectedIntent: {
            category: 'SECURITY_BLOCK' as any,
            specialistAgent: AgentType.RESEARCH_AGENT,
            isMultiStepProject: false,
            confidence: 1,
          },
          routedAgent: AgentType.RESEARCH_AGENT,
          responseText: guard.userMessage,
        };
      }

      // Extract candidate full name if provided in third-person prompt e.g. "James Phiri wants you to help..."
      const nameMatch = effectiveText.match(/^([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)+)\s+wants you to help/i);
      if (nameMatch && nameMatch[1]) {
        const extractedName = nameMatch[1].trim();
        await this.customerService.updateProfileFromExtractedData(customer.id, {
          fullName: extractedName,
        });
      }

      // Check existing active project & pending approvals for this customer
      const pendingApprovals = await this.approvalService.listPendingApprovals(customer.id);
      let activeProjectBundle = conversation.activeProjectId
        ? await this.projectService
            .getProject(customer.id, conversation.activeProjectId)
            .catch(() => null)
        : null;

      // Step 3: Detect Intent (fast heuristic + AI semantic reasoning for indirect phrasing, typos, or native languages)
      const pinnedWaAgent =
        isRealWhatsAppTurn && waIdentity
          ? whatsappConciergeService.getPinnedAgent(waIdentity.phoneDigits)
          : undefined;
      const detected = await this.detector.detectWithAI(effectiveText, this.openclawService, {
        hasPendingApproval: pendingApprovals.length > 0,
        activeProjectAgent:
          effectivePreferredAgent ?? pinnedWaAgent ?? activeProjectBundle?.project.assignedSpecialist,
        hasUploadedCv,
        customerId: customer.id,
      });

      // When the caller explicitly pinned a specialist agent tab (e.g. Find Investors),
      // or uploaded a CV while pinned to AI Job Agent / Visa Agent on WhatsApp,
      // never let incidental words inside a CV/startup description hijack routing to another agent!
      const pinnedAgentOverride =
        effectivePreferredAgent ??
        (hasUploadedCv &&
        (pinnedWaAgent === AgentType.JOB_AGENT || pinnedWaAgent === AgentType.VISA_AGENT)
          ? pinnedWaAgent
          : undefined);
      if (
        pinnedAgentOverride &&
        detected.category !== 'APPROVAL_RESPONSE' &&
        detected.category !== 'PROJECT_STATUS_INQUIRY'
      ) {
        detected.specialistAgent = pinnedAgentOverride;
        const pinnedCategoryByAgent: Partial<Record<AgentType, typeof detected.category>> = {
          [AgentType.JOB_AGENT]: 'JOB_SEARCH_AND_APPLICATION',
          [AgentType.VISA_AGENT]: 'IMMIGRATION_AND_VISA',
          [AgentType.INVESTOR_AGENT]: 'INVESTOR_DISCOVERY',
          [AgentType.BUSINESS_AGENT]: 'BUSINESS_DEVELOPMENT',
          [AgentType.EDUCATION_AGENT]: 'EDUCATION_AND_SCHOLARSHIP',
          [AgentType.RESEARCH_AGENT]: 'GENERAL_RESEARCH',
          [AgentType.MEETING_AGENT]: 'AI_MEETING_AGENT',
        };
        const pinnedCategory = pinnedCategoryByAgent[pinnedAgentOverride];
        if (pinnedCategory) {
          detected.category = pinnedCategory;
        }
      }

      // Record inbound message in database
      const inboundRecord = await this.conversationService.recordInboundMessage({
        customerId: customer.id,
        conversationId: conversation.id,
        externalMessageId: incoming.externalMessageId,
        messageType: incoming.messageType as MessageType,
        content: effectiveText,
        mediaDocumentId,
        detectedIntent: detected.category,
        routedAgentType: detected.specialistAgent,
        projectId: activeProjectBundle?.project.id,
      });

      // Extract & store durable customer memory facts
      await this.memoryService.extractAndStoreImplicitFacts(
        customer.id,
        effectiveText,
        inboundRecord.id,
      );

      // Handle Approval Responses immediately if the customer is responding to a pending approval
      if (detected.category === 'APPROVAL_RESPONSE' && pendingApprovals.length > 0) {
        const latestApproval = pendingApprovals[0]!;
        const approvalResult = await this.approvalService.processCustomerApprovalReply({
          customerId: customer.id,
          approvalId: latestApproval.id,
          rawReply: incoming.textContent,
        });

        await this.conversationService.recordOutboundMessage({
          customerId: customer.id,
          conversationId: conversation.id,
          content: approvalResult.replyMessage,
          routedAgentType: detected.specialistAgent,
          projectId: latestApproval.projectId ?? undefined,
        });

        if (!options?.skipWhatsAppSend) {
          await this.whatsappService.sendText(incoming.senderJid, approvalResult.replyMessage);
        }

        return {
          customerId: customer.id,
          conversationId: conversation.id,
          detectedIntent: detected,
          routedAgent: detected.specialistAgent,
          project: activeProjectBundle?.project,
          tasks: activeProjectBundle?.tasks,
          responseText: approvalResult.replyMessage,
        };
      }

      // Step 4 & 5: Handle Project Status Inquiry / Continuation OR Create Persistent Project
      if (detected.category === 'PROJECT_STATUS_INQUIRY') {
        const matched = await this.projectService.findMatchingActiveProject(
          customer.id,
          effectiveText,
          conversation.activeProjectId,
          detected.specialistAgent,
        );
        if (matched) {
          activeProjectBundle = matched;
          await this.conversationService.bindActiveProject(
            customer.id,
            conversation.id,
            matched.project.id,
          );
        }
      } else if (detected.isMultiStepProject) {
        // Check if an identical active project already exists before creating a new one
        const existingMatch = await this.projectService.findMatchingActiveProject(
          customer.id,
          effectiveText,
          conversation.activeProjectId,
          detected.specialistAgent,
        );

        const isSameGoal =
          existingMatch &&
          existingMatch.project.assignedSpecialist === detected.specialistAgent &&
          (!detected.targetCountry ||
            existingMatch.project.title
              .toLowerCase()
              .includes(detected.targetCountry.toLowerCase()));

        if (isSameGoal && existingMatch) {
          activeProjectBundle = existingMatch;
        } else {
          activeProjectBundle = await this.projectService.createGoalProject({
            customerId: customer.id,
            title: detected.suggestedProjectTitle ?? 'Customer Goal Project',
            objective: effectiveText.slice(0, 300),
            description: `Multi-step goal initiated via WhatsApp: "${effectiveText.slice(0, 500)}"`,
            assignedSpecialist: detected.specialistAgent,
            targetCountry: detected.targetCountry,
          });

          await this.conversationService.bindActiveProject(
            customer.id,
            conversation.id,
            activeProjectBundle.project.id,
          );

          await this.repository.createAuditLog({
            customerId: customer.id,
            actorType: 'SYSTEM',
            actorId: 'orchestrator',
            action: 'PROJECT_CREATED',
            resourceType: 'Project',
            resourceId: activeProjectBundle.project.id,
            details: {
              title: activeProjectBundle.project.title,
              assignedSpecialist: detected.specialistAgent,
              taskCount: activeProjectBundle.tasks.length,
            },
          });
        }
      }

      // If CV was uploaded while a Job project is active and on Step 1 ("Obtain and analyse CV"), advance step 1
      if (
        hasUploadedCv &&
        activeProjectBundle &&
        activeProjectBundle.project.assignedSpecialist === AgentType.JOB_AGENT
      ) {
        const firstTask = activeProjectBundle.tasks.find((t) => t.stepOrder === 1);
        if (firstTask && firstTask.status !== TaskStatus.COMPLETED) {
          const advanced = await this.projectService.advanceProjectProgress(
            customer.id,
            activeProjectBundle.project.id,
            { cvAnalyzed: true, documentId: mediaDocumentId },
          );
          activeProjectBundle = {
            project: advanced.project,
            tasks: advanced.tasks,
          };
        }
      }

      // Step 6: Select Specialist Agent
      const pinnedAgent =
        isRealWhatsAppTurn && waIdentity
          ? whatsappConciergeService.getPinnedAgent(waIdentity.phoneDigits)
          : undefined;
      const isNaturalDocEdit =
        CV_EDIT_OR_REGEN_INTENT_RE.test(effectiveText) &&
        (pinnedAgent === AgentType.JOB_AGENT ||
          pinnedAgent === AgentType.VISA_AGENT ||
          pinnedAgent === AgentType.EDUCATION_AGENT ||
          detected.specialistAgent === AgentType.RESEARCH_AGENT ||
          detected.specialistAgent === AgentType.JOB_AGENT ||
          /\b(?:cv|resume|qualification|degree|diploma|certificate|montserrat|2\s*-?\s*page)\b/i.test(
            effectiveText,
          ));
      const routedAgentType =
        effectivePreferredAgent ??
        (isNaturalDocEdit
          ? pinnedAgent && pinnedAgent !== AgentType.RESEARCH_AGENT
            ? pinnedAgent
            : AgentType.JOB_AGENT
          : undefined) ??
        activeProjectBundle?.project.assignedSpecialist ??
        detected.specialistAgent;
      const specialistAgent = this.registry.getAgent(routedAgentType);

      // Compute wallet-backed maxSubmissions cap on WhatsApp (exact parity with Web)
      let resolvedMaxSubmissions = effectiveMaxSubmissionsOverride;
      if (isRealWhatsAppTurn && waIdentity) {
        const preWallet = await this.repository.getCustomerWallet(customer.id, waIdentity.userUid);
        const unitCostCents = await this.repository.getAgentCostPerSubmissionCents(routedAgentType);
        const maxAffordable =
          unitCostCents > 0 ? Math.min(100, Math.floor(preWallet.balanceCents / unitCostCents)) : 100;
        resolvedMaxSubmissions = Math.max(0, Math.min(effectiveMaxSubmissionsOverride ?? 5, maxAffordable));
      }

      // Immediate "Working on it" acknowledgement on WhatsApp before long submission runs
      if (
        isRealWhatsAppTurn &&
        !options?.skipWhatsAppSend &&
        Boolean(effectiveMaxSubmissionsOverride) &&
        (resolvedMaxSubmissions ?? 0) > 0
      ) {
        void this.whatsappService
          .sendText(
            incoming.senderJid,
            `⏳ Working on your ${resolvedMaxSubmissions} submission${resolvedMaxSubmissions === 1 ? '' : 's'} — scanning verified openings and preparing your tailored applications now...`,
          )
          .catch(() => undefined);
      }

      // Refresh profile & memory context
      const updatedProfile = await this.customerService.getProfileForTenant(customer.id);
      const memoryContext = await this.memoryService.buildMemoryContextPrompt(customer.id);
      const recentContext = await this.conversationService.getRecentContext(
        customer.id,
        conversation.id,
        10,
      );

      // Account Continuity: attach active saved CV/document & resumed Web/WhatsApp task history so logged-in users NEVER start from scratch!
      let agentPromptText = effectiveText;
      if (isRealWhatsAppTurn && waIdentity) {
        const wsCtx = whatsappConciergeService.getWorkspaceContext(waIdentity.phoneDigits);

        // If user is linked to an existing account and hasn't explicitly picked a doc yet, auto-load their saved CV for Job/Visa turns!
        let activeDoc = wsCtx?.activeDocument;
        if (
          !activeDoc &&
          !incoming.media &&
          waIdentity.isWebLinked &&
          (routedAgentType === AgentType.JOB_AGENT || routedAgentType === AgentType.VISA_AGENT)
        ) {
          const syncedDocs = await whatsappAccountSyncService
            .listUserDocuments({
              userUid: waIdentity.userUid,
              email: waIdentity.email,
              customerId: customer.id,
              repository: this.repository,
            })
            .catch(() => []);
          const existingCv = syncedDocs.find((d) => d.docType === 'CV');
          if (existingCv) {
            const cvText = await whatsappAccountSyncService.loadDocumentText(existingCv).catch(() => '');
            whatsappConciergeService.setActiveDocumentContext(waIdentity.phoneDigits, existingCv, cvText);
            activeDoc = { doc: existingCv, extractedText: cvText, attachedAtMs: Date.now() };
          }
        }

        if (activeDoc && !incoming.media) {
          if (activeDoc.doc.docType === 'CV') hasUploadedCv = true;
          const docExcerpt = activeDoc.extractedText
            ? activeDoc.extractedText.slice(0, 6000)
            : `(File registered on user's Nexora account: ${activeDoc.doc.fileName})`;
          agentPromptText = `${agentPromptText}\n\n[Active Saved Account Document — ${activeDoc.doc.fileName} (${activeDoc.doc.docType})]:\n${docExcerpt}`;
        }

        if (wsCtx?.activeTask) {
          const t = wsCtx.activeTask.task;
          if (t.source === 'WEB_FIRESTORE') {
            resumedFirestoreTaskId = resumedFirestoreTaskId || t.id;
          }
          const recentTaskHistory = t.messages
            .slice(-6)
            .map((m) => `${m.role === 'USER' ? 'User' : 'Assistant'}: ${m.content.slice(0, 400)}`)
            .join('\n');
          if (recentTaskHistory) {
            agentPromptText = `${agentPromptText}\n\n[Resumed Task Thread: "${t.title}" (${t.agentType}, Status: ${t.status}) — Previous Messages]:\n${recentTaskHistory}`;
          }
        }
      }

      const currentTask = activeProjectBundle?.tasks.find(
        (t) =>
          t.status === TaskStatus.IN_PROGRESS ||
          t.status === TaskStatus.WAITING_FOR_CUSTOMER ||
          t.status === TaskStatus.AWAITING_APPROVAL,
      );

      // Step 7 & 8: Delegate execution through OpenClaw in isolated tenant session
      const executionOutput = await specialistAgent.execute(this.openclawService, {
        customerId: customer.id,
        sessionKey: conversation.openclawSessionKey,
        userMessage: agentPromptText,
        profile: updatedProfile,
        memoryContext,
        conversationContext: recentContext,
        activeProject: activeProjectBundle?.project,
        activeTask: currentTask,
        maxSubmissions: resolvedMaxSubmissions,
        deepThink: options?.deepThink,
        whatsappReceiptHandledByResponse: isRealWhatsAppTurn,
        suppressRunReceipt: options?.suppressRunReceipt,
      });

      // Automatically advance project task steps when autonomous work has been executed
      // Note: Do NOT auto-advance past step 1 if the Job Agent is conducting a CV interview/intake
      if (activeProjectBundle && process.env.NODE_ENV !== 'test') {
        const isCvInterview =
          routedAgentType === AgentType.JOB_AGENT &&
          (/\b(?:doesn't have a cv|does not have a cv|don't have a cv|no cv|without a cv|interview me|draft.*(?:cv|resume)|build.*(?:cv|resume)|compile.*(?:cv|resume)|stage \d|target role|work experience|what i do|my education)\b/i.test(
            effectiveText,
          ) ||
          (activeProjectBundle.tasks.some((t) => t.stepOrder === 1 && t.status !== TaskStatus.COMPLETED) &&
           !/\b(?:looks good|apply now|proceed with applications?|submit applications?|confirm cv|start applying|go ahead and apply|search and apply)\b/i.test(
             effectiveText,
           )));

        if (!isCvInterview) {
          const stepsToComplete = Math.min(
            4,
            activeProjectBundle.tasks.filter((t) => t.status !== TaskStatus.COMPLETED && !t.requiresApproval).length,
          );
          for (let i = 0; i < stepsToComplete; i++) {
            const advanced = await this.projectService.advanceProjectProgress(
              customer.id,
              activeProjectBundle.project.id,
              { autonomousExecution: true, runId: executionOutput.runId },
            );
            activeProjectBundle = {
              project: advanced.project,
              tasks: advanced.tasks,
            };
          }
        }
      }

      // Step 9: Store AgentExecution & outbound message
      await this.repository.recordAgentExecution({
        customerId: customer.id,
        agentType: routedAgentType,
        projectId: activeProjectBundle?.project.id,
        taskId: currentTask?.id,
        openclawSessionKey: conversation.openclawSessionKey,
        openclawRunId: executionOutput.runId,
        status: ExecutionStatus.COMPLETED,
        promptSummary: effectiveText,
        responseSummary: executionOutput.responseText,
        tokensUsed: executionOutput.tokensUsed,
        toolCallsCount: executionOutput.toolCallsCount,
        durationMs: executionOutput.durationMs,
      });

      let finalResponseText =
        detected.category === 'PROJECT_STATUS_INQUIRY' && activeProjectBundle
          ? `${this.projectService.formatProjectStatusSummary(activeProjectBundle)}\n\n${executionOutput.responseText}`
          : executionOutput.responseText;

      // Record delivered submission receipts for automatic background bounce refunds (WhatsApp + Web)
      if (executionOutput.submittedApplications?.length) {
        for (const sub of executionOutput.submittedApplications) {
          if ((sub as { smtpStatus?: string }).smtpStatus === 'SENT' && sub.receiptId) {
            this.repository.recordDeliveredReceipt({
              receiptId: sub.receiptId,
              customerId: customer.id,
              userUid:
                waIdentity?.userUid ||
                (customer.id.startsWith('webchat-') ? undefined : customer.id),
              phoneDigits:
                waIdentity?.phoneDigits ||
                (incoming.senderPhoneNumber
                  ? incoming.senderPhoneNumber.replace(/[^\d]/g, '')
                  : undefined),
              agentType: routedAgentType,
              targetEmail: sub.contactEmail,
            });
          }
        }
      }

      // Deduct credits on WhatsApp autonomous submissions (exact 1:1 parity with Web!)
      let completedSubmissionsCount = 0;
      if (isRealWhatsAppTurn && waIdentity && executionOutput.submittedApplications?.length) {
        const submittedCount = executionOutput.submittedApplications.filter(
          (s) =>
            (s as { smtpStatus?: string }).smtpStatus === 'SENT' ||
            s.status === 'EMAIL_SENT' ||
            s.status === 'FORM_FILLED_AND_EMAILED' ||
            s.status === 'SUBMITTED' ||
            s.status === 'DISPATCHED_TO_PORTAL' ||
            Boolean((s as { browserFormProof?: { registrationCompleted?: boolean } }).browserFormProof?.registrationCompleted),
        ).length;
        completedSubmissionsCount = submittedCount;
        if (submittedCount > 0) {
          const deduction = await this.repository.deductSubmissionCredits(
            customer.id,
            routedAgentType,
            submittedCount,
            undefined,
            waIdentity.userUid,
          );
          finalResponseText += `\n\n💳 *Charged:* \`$${(deduction.chargedCents / 100).toFixed(2)}\` (${submittedCount} submission${submittedCount === 1 ? '' : 's'})\n💰 *Balance:* \`$${deduction.remainingBalanceDollars}\``;
        }
      }

      const docsToDeliver =
        executionOutput.generatedDocuments && executionOutput.generatedDocuments.length > 0
          ? executionOutput.generatedDocuments
          : executionOutput.generatedDocument
            ? [executionOutput.generatedDocument]
            : [];

      let outboundExternalId = `web-${Date.now()}`;
      if (!options?.skipWhatsAppSend) {
        const waBody = formatForWhatsApp(finalResponseText);
        const chunks = splitWhatsAppChunks(waBody);
        for (let i = 0; i < chunks.length; i++) {
          const receipt = await this.whatsappService.sendText(
            incoming.senderJid,
            chunks[i]!,
          );
          outboundExternalId = receipt.externalMessageId;
        }

        // Deliver every generated PDF directly as a native WhatsApp Document attachment!
        for (const doc of docsToDeliver) {
          try {
            const pdfBuf = await this.loadGeneratedPdfBuffer(doc.filePath, doc.fileName);
            if (pdfBuf && pdfBuf.byteLength > 0) {
              const cleanDocName = formatWhatsAppFileName(doc.fileName, doc.docLabel);
              const cleanDocTitle = formatWhatsAppDocTitle(doc.fileName, doc.docLabel);
              await this.whatsappService.sendMedia(incoming.senderJid, {
                buffer: pdfBuf,
                mimeType: 'application/pdf',
                fileName: cleanDocName,
                caption: `${cleanDocTitle} (${doc.estimatedPages} page${doc.estimatedPages === 1 ? '' : 's'})`,
              });
            }
          } catch (mediaErr) {
            logger.warn({ err: mediaErr, fileName: doc.fileName }, 'Could not send PDF media attachment on WhatsApp');
          }
        }

        // Follow completed submissions OR generated PDFs with clean native Quick-Reply Buttons
        if (completedSubmissionsCount > 0) {
          const subButtons = whatsappConciergeService.buildPostSubmissionButtons(routedAgentType);
          await this.whatsappService.sendInteractive(incoming.senderJid, subButtons).catch((btnErr) => {
            logger.debug({ err: btnErr }, 'Could not send post-submission action buttons');
          });
        } else if (docsToDeliver.length > 0) {
          const actionButtons = whatsappConciergeService.buildPostDeliverableButtons(routedAgentType);
          await this.whatsappService.sendInteractive(incoming.senderJid, actionButtons).catch((btnErr) => {
            logger.debug({ err: btnErr }, 'Could not send post-deliverable action buttons');
          });
        }
      }

      // Bidirectional Web Task Sync: if the user continued an existing Web task from WhatsApp, write the turn back to Firestore!
      if (isRealWhatsAppTurn && waIdentity && resumedFirestoreTaskId) {
        void whatsappAccountSyncService.appendTurnToFirestoreTask({
          taskId: resumedFirestoreTaskId,
          userUid: waIdentity.userUid,
          userMessage: effectiveText,
          agentMessage: finalResponseText,
          agentType: routedAgentType,
        });
      }

      await this.conversationService.recordOutboundMessage({
        customerId: customer.id,
        conversationId: conversation.id,
        externalMessageId: outboundExternalId,
        content: finalResponseText,
        routedAgentType,
        projectId: activeProjectBundle?.project.id,
      });

      return {
        customerId: customer.id,
        conversationId: conversation.id,
        detectedIntent: detected,
        routedAgent: routedAgentType,
        project: activeProjectBundle?.project,
        tasks: activeProjectBundle?.tasks,
        responseText: finalResponseText,
        openclawRunId: executionOutput.runId,
        thinkingSummary: executionOutput.thinkingSummary,
        thinkingDurationMs: executionOutput.thinkingDurationMs,
        generatedDocument: executionOutput.generatedDocument,
        generatedDocuments: executionOutput.generatedDocuments,
        submittedApplications: executionOutput.submittedApplications,
        submissionTelemetry: executionOutput.submissionTelemetry,
      };
    } finally {
      if (typingHeartbeat) {
        clearInterval(typingHeartbeat);
        typingHeartbeat = null;
      }
      if (!options?.skipWhatsAppSend) {
        await this.whatsappService.setTyping(incoming.senderJid, false);
      }
    }
  }

  private async loadGeneratedPdfBuffer(filePath: string, fileName: string): Promise<Buffer | null> {
    const safeName = path.basename(fileName);
    const candidates = [
      filePath,
      path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents', safeName),
      path.resolve(process.cwd(), 'storage', 'documents', safeName),
    ].filter(Boolean);

    for (const p of candidates) {
      const buf = await fs.readFile(p).catch(() => null);
      if (buf && buf.byteLength > 0) return buf;
    }

    const remote = await downloadFromFirebaseStorage(`documents/${safeName}`).catch(() => null);
    return remote?.buffer ?? null;
  }

  private async syncWhatsAppUploadToVault(params: {
    userUid: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
    extractedText: string;
    isCv: boolean;
    pinnedAgent?: AgentType;
  }): Promise<void> {
    try {
      const lowerName = params.fileName.toLowerCase();
      const lowerText = (params.extractedText || '').toLowerCase();
      let agentType: 'JOB_AGENT' | 'VISA_AGENT' | 'INVESTOR_AGENT' | 'EDUCATION_AGENT' = 'JOB_AGENT';
      let docType = 'OTHER';
      let label = params.fileName;

      if (params.isCv || /\b(cv|resume|curriculum\s+vitae)\b/.test(lowerName)) {
        agentType = params.pinnedAgent === AgentType.VISA_AGENT ? 'VISA_AGENT' : 'JOB_AGENT';
        docType = 'CV';
        label = 'Curriculum Vitae (WhatsApp Upload)';
      } else if (/\b(pitch|deck|slides)\b/.test(lowerName) || params.pinnedAgent === AgentType.INVESTOR_AGENT && /\bslide\b/.test(lowerText)) {
        agentType = 'INVESTOR_AGENT';
        docType = 'PITCH_DECK';
        label = 'Pitch Deck (WhatsApp Upload)';
      } else if (/\b(business\s*plan|executive\s+summary|financial)\b/.test(lowerName) || params.pinnedAgent === AgentType.INVESTOR_AGENT) {
        agentType = 'INVESTOR_AGENT';
        docType = 'BUSINESS_PLAN';
        label = 'Business Plan (WhatsApp Upload)';
      } else if (/\b(transcript|degree|academic|diploma|sop|motivation)\b/.test(lowerName) || params.pinnedAgent === AgentType.EDUCATION_AGENT) {
        agentType = 'EDUCATION_AGENT';
        docType = 'TRANSCRIPT';
        label = 'Academic Document (WhatsApp Upload)';
      } else if (params.pinnedAgent === AgentType.VISA_AGENT) {
        agentType = 'VISA_AGENT';
        docType = 'RELOCATION_DOSSIER';
        label = 'Relocation Document (WhatsApp Upload)';
      }

      const safeStoredName = `wa_${Date.now()}_${params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const cachePath = path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents', safeStoredName);
      await fs.mkdir(path.dirname(cachePath), { recursive: true }).catch(() => undefined);
      await fs.writeFile(cachePath, params.buffer).catch(() => undefined);

      const firebaseUrl =
        process.env.NODE_ENV !== 'test' && !process.env.VITEST
          ? await uploadToFirebaseStorage(`documents/${safeStoredName}`, params.buffer, params.mimeType).catch(() => null)
          : null;

      const state = platformStore.getState();
      state.supportingDocuments = state.supportingDocuments.filter(
        (d) => !(d.userUid === params.userUid && d.agentType === agentType && d.docType === docType),
      );
      state.supportingDocuments.unshift({
        id: `sdoc-${crypto.randomUUID().slice(0, 10)}`,
        userUid: params.userUid,
        agentType,
        docType,
        label,
        fileName: params.fileName,
        storedFileName: safeStoredName,
        mimeType: params.mimeType,
        fileSizeBytes: params.buffer.byteLength,
        downloadUrl: firebaseUrl || buildSignedDocumentDownloadUrl(safeStoredName),
        createdAt: new Date().toISOString(),
      });
      platformStore.save();
    } catch (err) {
      logger.warn({ err, fileName: params.fileName }, 'Non-fatal error syncing WhatsApp upload to Supporting Docs Vault');
    }
  }
}
