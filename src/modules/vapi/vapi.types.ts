import type { AgentType } from '../../database/types';

export interface VapiToolCall {
  id: string;
  type?: 'function' | string;
  function: {
    name: string;
    arguments: Record<string, unknown> | string;
  };
}

export interface VapiCallMeta {
  id?: string;
  type?: string;
  status?: string;
  phoneNumberId?: string;
  assistantId?: string;
  customer?: {
    number?: string;
    name?: string;
  };
  startedAt?: string;
  endedAt?: string;
}

export interface VapiServerMessage {
  type?: string;
  toolCallList?: VapiToolCall[];
  toolWithToolCallList?: Array<{
    toolCall?: VapiToolCall;
  }>;
  functionCall?: {
    name: string;
    parameters?: Record<string, unknown> | string;
  };
  call?: VapiCallMeta;
  status?: string;
  endedReason?: string;
  transcript?: string;
  summary?: string;
  recordingUrl?: string;
  durationSeconds?: number;
  artifact?: {
    transcript?: string;
    recordingUrl?: string;
    messages?: Array<{ role?: string; message?: string }>;
  };
  analysis?: {
    summary?: string;
    structuredData?: Record<string, unknown>;
  };
}

export interface VapiWebhookRequest {
  message?: VapiServerMessage;
}

export interface VapiToolResult {
  toolCallId: string;
  result?: string;
  error?: string;
}

export type VapiJobStatus = 'QUEUED' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';

export interface VapiApplicationJob {
  jobId: string;
  callId?: string;
  customerId: string;
  userUid: string;
  phoneDigits: string;
  phoneE164: string;
  callerName: string;
  callerEmail?: string;
  kind: 'APPLICATION_RUN' | 'DOCUMENT_BUILD';
  agency: AgentType;
  targetRoleOrField: string;
  targetCountry?: string;
  requestedSubmissions: number;
  status: VapiJobStatus;
  summary: string;
  submittedCount: number;
  skippedCount: number;
  documentFileName?: string;
  documentDownloadUrl?: string;
  cvConfirmedCharged?: boolean;
  attachmentPolicy?: {
    includeNexoraInterview: boolean;
    includeAssessmentTranscript: boolean;
    assignmentTranscriptId?: string;
  };
  submissions: Array<{
    receiptId: string;
    targetName: string;
    status: string;
    contactEmail?: string;
    applicationUrl?: string;
    submittedAt?: string;
  }>;
  remainingBalanceUsd?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface VapiCallRecord {
  callId: string;
  callerPhone?: string;
  phoneDigits?: string;
  userUid?: string;
  callerName?: string;
  status: string;
  endedReason?: string;
  durationSeconds?: number;
  summary?: string;
  transcript?: string;
  recordingUrl?: string;
  toolCallsUsed: string[];
  jobIds: string[];
  attachmentPolicy?: {
    includeNexoraInterview: boolean;
    includeAssessmentTranscript: boolean;
    assignmentTranscriptId?: string;
  };
  startedAt: string;
  endedAt?: string;
  updatedAt: string;
}
