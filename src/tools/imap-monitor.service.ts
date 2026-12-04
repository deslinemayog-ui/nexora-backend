import { ImapFlow } from 'imapflow';
import { logger } from '../utils/logger';
import { sendMail } from './email.service';
import { verifiedContactsStore } from './verified-contacts.store';

export interface SubmissionAttachmentSummary {
  fileName: string;
  mimeType: string;
  sizeBytes?: number;
}

export interface SubmissionThreadMessage {
  id: string;
  receiptId?: string;
  direction: 'OUTBOUND' | 'INBOUND';
  from: string;
  to: string;
  subject: string;
  body: string;
  receivedAt: string;
  isInterview: boolean;
  interviewSummary?: string;
  isBounce?: boolean;
  bounceReason?: string;
  companyName?: string;
  messageId?: string;
  attachments?: SubmissionAttachmentSummary[];
}

export interface InterviewAlert {
  id: string;
  receiptId?: string;
  companyName: string;
  from: string;
  subject: string;
  summary: string;
  receivedAt: string;
}

export interface SubmissionLookupTarget {
  receiptId: string;
  targetName: string;
  contactEmail?: string;
  deliveredToEmail?: string;
  portalUrl?: string;
  messageIds?: string[];
  agentType?: string;
}

const outboundThreadsByReceipt = new Map<string, SubmissionThreadMessage[]>();
const webhookInboundReplies: SubmissionThreadMessage[] = [];

export function detectBounceEmail(params: {
  subject: string;
  body: string;
  fromAddress?: string;
  rawSource?: string;
}): { isBounce: boolean; reason: string } {
  const fromLower = (params.fromAddress || '').toLowerCase();
  const subjectLower = (params.subject || '').toLowerCase();
  const combined = `${params.subject}\n${params.body}\n${(params.rawSource || '').slice(0, 4000)}`;

  const isBounceSender = /(?:mailer-daemon|postmaster|mail-delivery|bounce|daemon@)/i.test(fromLower);
  const isBounceSubject =
    /(?:delivery\s+status\s+notification|undelivered\s+mail|mail\s+delivery\s+failed|returned\s+mail|failure\s+notice|undeliverable|delivery\s+failure)/i.test(
      subjectLower,
    );
  const isBounceBody =
    /(?:550\s+5\.1\.1|address\s+not\s+found|recipient\s+address\s+rejected|user\s+unknown|mailbox\s+unavailable|domain\s+not\s+found|could\s+not\s+be\s+delivered|permanent\s+error|message\s+blocked|does\s+not\s+exist)/i.test(
      combined,
    );

  if (isBounceSender || isBounceSubject || (isBounceBody && /bounce|dsn|delivery|failed|undeliver/i.test(combined))) {
    const snippet =
      combined.match(
        /(?:550[^\n]{0,120}|address\s+not\s+found[^\n]{0,100}|recipient\s+address\s+rejected[^\n]{0,100}|user\s+unknown[^\n]{0,100}|mailbox\s+unavailable[^\n]{0,100})/i,
      )?.[0] || 'Email bounced / undeliverable';
    return { isBounce: true, reason: snippet.trim() };
  }
  return { isBounce: false, reason: '' };
}

/**
 * Detects automated replies indicating an inbox does not accept emailed CVs/applications
 * or is unmonitored, so Nexora automatically blacklists that address from future runs.
 */
export function detectPortalOnlyAutoReply(params: {
  subject: string;
  body: string;
  fromAddress?: string;
}): { isPortalOnly: boolean; reason: string } {
  const combined = `${params.subject}\n${params.body}`;
  const patterns: Array<[RegExp, string]> = [
    [
      /\b(?:do\s+not|cannot|can't|unable\s+to|no\s+longer)\s+accept\s+(?:job\s+)?(?:applications?|cvs?|resumes?)\s+(?:by|via|through)\s+email\b/i,
      'Auto-reply: does not accept applications/CVs via email',
    ],
    [
      /\b(?:please\s+apply\s+online|apply\s+(?:directly\s+)?(?:through|via|on)\s+our\s+(?:careers?|jobs?|recruitment|online)\s+(?:portal|website|page)|applications?\s+must\s+be\s+submitted\s+(?:online|through|via))\b/i,
      'Auto-reply: portal-only applications (email CVs not accepted)',
    ],
    [
      /\b(?:this\s+(?:email|mailbox|inbox|address)\s+is\s+(?:not\s+monitored|unmonitored)|unmonitored\s+(?:mailbox|inbox|email))\b/i,
      'Auto-reply: unmonitored mailbox',
    ],
    [
      /\b(?:do\s+not\s+send\s+(?:cvs?|resumes?|applications?)\s+to\s+this)\b/i,
      'Auto-reply: mailbox does not accept CV submissions',
    ],
  ];

  for (const [re, reason] of patterns) {
    if (re.test(combined)) {
      return { isPortalOnly: true, reason };
    }
  }
  return { isPortalOnly: false, reason: '' };
}

/**
 * Extracts the failed external recipient email from a bounce DSN (RFC 3464 headers or body).
 */
export function extractFailedRecipientFromBounce(params: {
  rawSource?: string;
  body?: string;
  matchedContactEmail?: string;
  ownAddresses?: string[];
}): string | undefined {
  const ownSet = new Set(
    [
      'mrdocs@empiredigitals.org',
      'info@empiredigitals.org',
      'nexora@empirelabs.digital',
      process.env.SMTP_USER,
      process.env.SMTP_FROM,
      process.env.IMAP_USER,
      process.env.TEST_RECIPIENT_EMAIL,
      ...(params.ownAddresses || []),
    ]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim().toLowerCase()),
  );

  const isExternalCandidate = (addr?: string): addr is string => {
    if (!addr) return false;
    const clean = addr.trim().toLowerCase().replace(/^[<"'(\s]+|[>"'),;.\s]+$/g, '');
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(clean)) return false;
    if (ownSet.has(clean)) return false;
    if (/^(?:mailer-daemon|postmaster|bounce)@/i.test(clean)) return false;
    return true;
  };

  const raw = params.rawSource || '';
  const dsnPatterns = [
    /Final-Recipient:\s*(?:rfc822;\s*)?([^\s\r\n<>]+@[^\s\r\n<>]+)/i,
    /Original-Recipient:\s*(?:rfc822;\s*)?([^\s\r\n<>]+@[^\s\r\n<>]+)/i,
    /X-Failed-Recipients:\s*([^\s\r\n,<>]+@[^\s\r\n,<>]+)/i,
  ];
  for (const re of dsnPatterns) {
    const m = raw.match(re);
    if (isExternalCandidate(m?.[1])) {
      return m![1]!.trim().toLowerCase().replace(/^[<"'(\s]+|[>"'),;.\s]+$/g, '');
    }
  }

  const combined = `${params.body || ''}\n${raw.slice(0, 6000)}`;
  const bodyPatterns = [
    /<([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})>\s*[:\s]*(?:550|551|553|554|user\s+unknown|does\s+not\s+exist|address\s+not\s+found|recipient\s+address\s+rejected)/i,
    /(?:failed\s+permanently|could\s+not\s+be\s+delivered\s+to|address\s+not\s+found|undeliverable\s+to)[\s:<>]*([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i,
  ];
  for (const re of bodyPatterns) {
    const m = combined.match(re);
    if (isExternalCandidate(m?.[1])) {
      return m![1]!.trim().toLowerCase();
    }
  }

  if (isExternalCandidate(params.matchedContactEmail)) {
    return params.matchedContactEmail.trim().toLowerCase();
  }
  return undefined;
}

export function isBusinessOutreachEmail(params: {
  subject?: string;
  body?: string;
  searchableText?: string;
  receiptId?: string;
  agentType?: string;
}): boolean {
  if (params.receiptId && /^BIZ-/i.test(params.receiptId.trim())) {
    return true;
  }
  if (params.agentType === 'BUSINESS_AGENT') {
    return true;
  }
  const combined = `${params.subject || ''}\n${params.body || ''}\n${params.searchableText || ''}`;
  return (
    /\bBIZ-[A-Z0-9]{6,10}\b/i.test(combined) ||
    /\bBusiness\s+Partnership\s*(?:&|&amp;)\s*Outreach\b/i.test(combined) ||
    /\bCompany\s+Overview\s*(?:&|&amp;)\s*Outreach\s+Summary\b/i.test(combined) ||
    /\bJoin\s+Live\s+AI\s+Sales\s+Meeting\b/i.test(combined) ||
    /\/sales-room\/[a-z0-9-]+/i.test(combined) ||
    /\bReply\s+STOP\s+to\s+opt\s+out\b/i.test(combined)
  );
}

/**
 * Classifies whether an inbound email represents an interview / shortlist invitation.
 */
export function classifyInterviewEmail(params: {
  subject: string;
  body: string;
  fromName?: string;
  fromAddress?: string;
  receiptId?: string;
  searchableText?: string;
  agentType?: string;
}): { isInterview: boolean; companyName: string; summary: string } {
  const fromLower = (params.fromAddress || '').toLowerCase();
  const combined = `${params.subject}\n${params.body}`;

  // Infer company name from sender display name, domain, or subject
  let companyName = (params.fromName || '').replace(/["<>]/g, '').trim();
  if (!companyName || /@/.test(companyName)) {
    const domain = (params.fromAddress || '').split('@')[1] || '';
    const domainRoot = domain.split('.')[0] || '';
    companyName = domainRoot
      ? domainRoot.charAt(0).toUpperCase() + domainRoot.slice(1)
      : 'Employer';
  }

  // Never classify Grow My Business B2B sales/outreach replies as job interviews
  if (isBusinessOutreachEmail(params)) {
    return {
      isInterview: false,
      companyName,
      summary: '',
    };
  }

  // Never classify automated no-reply digests / newsletters / security alerts as interview invitations
  if (
    /(?:no[-_.]?reply|noreply|newsletter|notification|marketing|updates@|hello@ollama\.com)/i.test(fromLower) ||
    /\b(?:unsubscribe|security alert|performance report|ad credit)\b/i.test(combined)
  ) {
    return {
      isInterview: false,
      companyName: (params.fromName || '').replace(/["<>]/g, '').trim() || 'Automated Sender',
      summary: '',
    };
  }

  const rejectionPattern =
    /\b(unfortunately|regret\s+to\s+inform|not\s+moving\s+forward|other\s+candidates|application\s+was\s+not\s+successful|position\s+has\s+been\s+filled|auto[- ]?reply|out\s+of\s+office)\b/i;

  const interviewPattern =
    /\b(interview|shortlist(?:ed)?|schedule\s+(?:a\s+)?(?:call|chat|meeting|time|interview)|calendly\.com|zoom\.us|teams\.microsoft\.com|meet\.google\.com|technical\s+(?:screen|assessment)|next\s+(?:step|round)|hiring\s+manager|would\s+like\s+(?:us\s+)?to\s+(?:speak|meet|connect|chat|have\s+an\s+interview))\b/i;

  const isInterview = interviewPattern.test(combined) && !rejectionPattern.test(combined);

  const cleanBody = params.body.replace(/\s+/g, ' ').trim();
  const summary = isInterview
    ? `${companyName} invited you to an interview/call: "${params.subject}"${cleanBody ? ` — ${cleanBody.slice(0, 140)}` : ''}`
    : cleanBody.slice(0, 140);

  return { isInterview, companyName, summary };
}

function normalizeMessageIdToken(id?: string): string {
  return String(id || '')
    .trim()
    .replace(/^<|>$/g, '')
    .toLowerCase();
}

function extractMessageIdTokens(raw?: string): Set<string> {
  const out = new Set<string>();
  const matches = String(raw || '').match(/<[^<>\s]+@[^<>\s]+>/g) || [];
  for (const m of matches) {
    const clean = normalizeMessageIdToken(m);
    if (clean) out.add(clean);
  }
  const bare = normalizeMessageIdToken(raw);
  if (bare && bare.includes('@') && !bare.includes(' ')) {
    out.add(bare);
  }
  return out;
}

/**
 * Matches an inbound email to a known submission receipt by:
 * 1) RFC 5322 In-Reply-To / References Message-ID match
 * 2) Exact SUB-XXXXXXXX or BIZ-XXXXXXXX receipt ID
 * 3) Reply ("Re:") targetName or quoted contactEmail match (including shared test inbox replies)
 * 4) Non-shared sender email match
 */
export function matchReplyToSubmission(
  reply: {
    subject: string;
    body: string;
    fromAddress: string;
    fromName: string;
    inReplyTo?: string;
    references?: string;
  },
  submissions: SubmissionLookupTarget[],
): SubmissionLookupTarget | undefined {
  if (submissions.length === 0) return undefined;

  const subjectLower = reply.subject.toLowerCase();
  const haystack = `${reply.subject}\n${reply.body}`.toLowerCase();
  const fromEmail = reply.fromAddress.toLowerCase();
  const isReSubject = /^re:/i.test(reply.subject.trim());

  // 0. Strict RFC 5322 In-Reply-To / References Message-ID match (handles replies even when body/subject are changed)
  const replyThreadIds = new Set<string>([
    ...extractMessageIdTokens(reply.inReplyTo),
    ...extractMessageIdTokens(reply.references),
  ]);
  if (replyThreadIds.size > 0) {
    for (const sub of submissions) {
      for (const mid of sub.messageIds || []) {
        const cleanMid = normalizeMessageIdToken(mid);
        if (cleanMid && replyThreadIds.has(cleanMid)) {
          return sub;
        }
      }
    }
  }

  // 1. Strict REF / Receipt ID match (e.g. SUB-1234ABCD or BIZ-1234ABCD)
  for (const sub of submissions) {
    if (sub.receiptId && haystack.includes(sub.receiptId.toLowerCase())) {
      return sub;
    }
  }

  // 2. Strict reply match: must be a reply ("Re:") and contain the exact targetName OR quoted contactEmail
  if (isReSubject) {
    const exactSubjectMatch = submissions.find((sub) => {
      const name = (sub.targetName || '').trim().toLowerCase();
      if (!name || name.length < 3) return false;
      if (name.length >= 6) return subjectLower.includes(name);
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|\\b)${escaped}(?:$|\\b)`, 'i').test(reply.subject);
    });
    if (exactSubjectMatch) {
      return exactSubjectMatch;
    }

    // Handles test-mode replies from info@empiredigitals.org where quoted body preserves "Intended Recipient: <lead@company.com>"
    const quotedEmailMatch = submissions.find(
      (sub) => sub.contactEmail && haystack.includes(sub.contactEmail.toLowerCase()),
    );
    if (quotedEmailMatch) {
      return quotedEmailMatch;
    }
  }

  // 3. Exact non-shared sender email match ONLY for actual replies ("Re:")
  const sharedTestEmail = (process.env.TEST_RECIPIENT_EMAIL || 'info@empiredigitals.org').toLowerCase();
  if (isReSubject && fromEmail && fromEmail !== sharedTestEmail) {
    for (const sub of submissions) {
      const contact = (sub.contactEmail || '').toLowerCase();
      const delivered = (sub.deliveredToEmail || '').toLowerCase();
      if ((contact && fromEmail === contact) || (delivered && fromEmail === delivered)) {
        return sub;
      }
    }
  }

  // 4. New-thread recruiter outreach (without a "Re:" prefix):
  // guard against shared test inboxes and automated no-reply/newsletter senders.
  const isAutomatedOrShared =
    !fromEmail ||
    fromEmail === sharedTestEmail ||
    /^(?:no[-_.]?reply|noreply|newsletter|marketing|digest|notifications?|mailer-daemon|postmaster)@/i.test(
      fromEmail,
    );

  if (!isAutomatedOrShared) {
    const fromDomain = fromEmail.split('@')[1] || '';
    const isFreeMail = /^(?:gmail|yahoo|outlook|hotmail|live|icloud|protonmail|aol)\./i.test(fromDomain);
    const fromNameLower = (reply.fromName || '').toLowerCase();
    const genericCompanyTokens = new Set([
      'jobs', 'job', 'team', 'hiring', 'careers', 'career', 'talent', 'recruit', 'recruitment',
      'group', 'limited', 'ltd', 'pty', 'inc', 'corp', 'company', 'services', 'solutions', 'global',
    ]);

    for (const sub of submissions) {
      const contact = (sub.contactEmail || '').toLowerCase();
      const delivered = (sub.deliveredToEmail || '').toLowerCase();
      const contactDomain = contact.split('@')[1] || '';
      const deliveredDomain = delivered.split('@')[1] || '';

      if (sub.targetName && sub.targetName.length >= 6 && subjectLower.includes(sub.targetName.toLowerCase())) {
        const domainMatches =
          !isFreeMail &&
          Boolean(fromDomain) &&
          ((contactDomain && fromDomain === contactDomain) ||
            (deliveredDomain && delivered !== sharedTestEmail && fromDomain === deliveredDomain));
        const companyTokens = sub.targetName
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter((t) => t.length >= 4 && !genericCompanyTokens.has(t));
        const senderNameMatches = companyTokens.some((tok) => fromNameLower.includes(tok));

        if (domainMatches || senderNameMatches) {
          return sub;
        }
      }

      if ((contact && fromEmail === contact) || (delivered && delivered !== sharedTestEmail && fromEmail === delivered)) {
        return sub;
      }
    }
  }

  return undefined;
}

function decodeQuotedPrintable(input: string): string {
  const unfolded = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    if (unfolded[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = unfolded.charCodeAt(i);
      if (code < 128) {
        bytes.push(code);
      } else {
        const utf8 = Buffer.from(unfolded[i]!, 'utf8');
        for (const b of utf8) bytes.push(b);
      }
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function extractReadableTextFromRawEmail(raw: string): string {
  // Split headers and body
  const splitIdx = raw.search(/\r?\n\r?\n/);
  const bodyPart = splitIdx >= 0 ? raw.slice(splitIdx).trim() : raw;

  // Prefer text/plain MIME section if present (capturing Content-Transfer-Encoding if specified)
  const plainMatch = bodyPart.match(
    /Content-Type:\s*text\/plain[^\n]*\r?\n(?:([^\n]*\r?\n)*?)\r?\n([\s\S]*?)(?:\r?\n--[a-zA-Z0-9_=-]+|$)/i,
  );
  const plainHeaders = plainMatch?.[1] ?? bodyPart.slice(0, 400);
  let text = plainMatch?.[2] ?? bodyPart;

  const isBase64 =
    /Content-Transfer-Encoding:\s*base64/i.test(plainHeaders) ||
    (/^[A-Za-z0-9+/=\s]{40,}$/.test(text.trim()) && !text.includes(' '));

  if (isBase64) {
    try {
      const cleaned = text.replace(/\s+/g, '');
      const decoded = Buffer.from(cleaned, 'base64').toString('utf8');
      if (decoded && /[a-zA-Z]{2,}/.test(decoded)) {
        text = decoded;
      }
    } catch {
      // keep original text if base64 decode fails
    }
  } else if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(plainHeaders) || /=C2=A0|=E2=80=|=3D/i.test(text)) {
    text = decodeQuotedPrintable(text);
  }

  // Strip HTML tags & MIME boundaries if it's HTML or multipart
  text = text
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r?\n--[a-zA-Z0-9_=-]+[\s\S]*$/m, '');

  // Strip quoted email reply chains (Zoho, Gmail, Outlook, Apple/Samsung Mail "From: ... Date: ... Subject:")
  text = text
    .replace(/\s*-{2,}\s*On\s+[\s\S]*?\bwrote\b[\s\S]*$/i, '')
    .replace(/\s*-{2,}\s*Original Message\s*-{2,}[\s\S]*$/i, '')
    .replace(/\s*On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[\s\S]*?\bwrote:\s*[\s\S]*$/i, '')
    .replace(/\s*From:\s*[\s\S]*?\b(?:Sent|Date)\s*:\s*[\s\S]*$/i, '')
    .replace(/\s*(?:Application Submission|Business Partnership & Outreach)\s*[•·-]\s*Ref\s+(?:SUB|BIZ)-[\s\S]*$/i, '')
    .replace(/\s*>+\s.*$/gm, '')
    .replace(/=\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return text.slice(0, 1800);
}

/**
 * Decodes text/plain and text/html MIME sections (including base64 & quoted-printable quoted chains)
 * WITHOUT stripping quoted threads, so BIZ-/SUB- receipt IDs and Intended Recipient lines always match.
 */
export function extractDecodedSearchText(raw: string): string {
  const sections: string[] = [raw.slice(0, 8000)];
  const partRegex =
    /Content-Type:\s*text\/(?:plain|html)[^\n]*\r?\n((?:[^\n]*\r?\n)*?)\r?\n([\s\S]*?)(?=\r?\n--[a-zA-Z0-9_=-]+|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = partRegex.exec(raw)) !== null) {
    const headers = match[1] || '';
    let content = match[2] || '';
    if (/Content-Transfer-Encoding:\s*base64/i.test(headers)) {
      try {
        const decoded = Buffer.from(content.replace(/\s+/g, ''), 'base64').toString('utf8');
        if (decoded && /[a-zA-Z0-9]{2,}/.test(decoded)) content = decoded;
      } catch {
        // ignore decode error
      }
    } else if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(headers) || /=3D|=C2=A0/i.test(content)) {
      content = decodeQuotedPrintable(content);
    }
    const stripped = content
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped) sections.push(stripped);
  }
  return sections.join('\n').slice(0, 40000);
}

export class ImapMonitorService {
  /**
   * Records an outbound email (initial application or user follow-up) into the submission thread.
   */
  public recordOutboundMessage(msg: Omit<SubmissionThreadMessage, 'id' | 'direction' | 'isInterview'>): SubmissionThreadMessage {
    const entry: SubmissionThreadMessage = {
      ...msg,
      id: `msg-out-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      direction: 'OUTBOUND',
      isInterview: false,
    };
    const key = msg.receiptId || msg.to.toLowerCase();
    const existing = outboundThreadsByReceipt.get(key) ?? [];
    existing.push(entry);
    outboundThreadsByReceipt.set(key, existing);
    return entry;
  }

  public getOutboundMessages(receiptId?: string): SubmissionThreadMessage[] {
    if (receiptId) {
      return outboundThreadsByReceipt.get(receiptId) ?? [];
    }
    return Array.from(outboundThreadsByReceipt.values()).flat();
  }

  /**
   * Records an inbound reply delivered via webhook (e.g. Cloudflare Email Routing, ImprovMX, or Resend)
   * so replies work even without paid IMAP on Zoho Free.
   */
  public recordInboundWebhookReply(params: {
    from: string;
    to?: string;
    subject: string;
    body: string;
    receiptId?: string;
    receivedAt?: string;
  }): SubmissionThreadMessage {
    const bounceCheck = detectBounceEmail({
      subject: params.subject,
      body: params.body,
      fromAddress: params.from,
    });
    const portalOnlyCheck = !bounceCheck.isBounce
      ? detectPortalOnlyAutoReply({
          subject: params.subject,
          body: params.body,
          fromAddress: params.from,
        })
      : { isPortalOnly: false, reason: '' };

    if (bounceCheck.isBounce) {
      const failedEmail = extractFailedRecipientFromBounce({ body: params.body });
      if (failedEmail) {
        verifiedContactsStore.blacklistEmail(failedEmail, bounceCheck.reason);
      }
    } else if (portalOnlyCheck.isPortalOnly && params.from) {
      const senderAddr = params.from.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/)?.[0];
      if (senderAddr) {
        verifiedContactsStore.blacklistEmail(senderAddr, portalOnlyCheck.reason);
      }
    }

    const receiptMatch =
      params.receiptId ||
      `${params.subject}\n${params.body}`.match(/\b(?:SUB|BIZ)-[A-Z0-9]{6,10}\b/i)?.[0];
    const isBizOutreach = isBusinessOutreachEmail({
      subject: params.subject,
      body: params.body,
      receiptId: receiptMatch,
    });

    const classification = bounceCheck.isBounce
      ? { isInterview: false, companyName: 'Mail Delivery Subsystem', summary: bounceCheck.reason }
      : classifyInterviewEmail({
          subject: params.subject,
          body: params.body,
          fromAddress: params.from,
          receiptId: receiptMatch,
        });

    const entry: SubmissionThreadMessage = {
      id: `wh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      receiptId: receiptMatch?.toUpperCase(),
      direction: 'INBOUND',
      from: params.from,
      to: params.to || process.env.REPLY_TO_EMAIL || process.env.SMTP_FROM || 'mrdocs@empiredigitals.org',
      subject: params.subject,
      body: params.body,
      receivedAt: params.receivedAt || new Date().toISOString(),
      isInterview: !bounceCheck.isBounce && !portalOnlyCheck.isPortalOnly && !isBizOutreach && classification.isInterview,
      interviewSummary:
        !bounceCheck.isBounce && !portalOnlyCheck.isPortalOnly && !isBizOutreach && classification.isInterview
          ? classification.summary
          : undefined,
      isBounce: bounceCheck.isBounce,
      bounceReason: bounceCheck.isBounce ? bounceCheck.reason : undefined,
      companyName: classification.companyName,
    };
    webhookInboundReplies.unshift(entry);
    return entry;
  }

  /**
   * Connects to Zoho IMAP (`imap.zoho.com:993`), reads recent INBOX replies, matches them
   * to submissions, flags interview invitations, and auto-blacklists bounced / portal-only emails.
   */
  public async fetchRepliesAndInterviews(params?: {
    submissions?: SubmissionLookupTarget[];
    lookbackDays?: number;
    limit?: number;
  }): Promise<{
    replies: SubmissionThreadMessage[];
    outboundMessages: SubmissionThreadMessage[];
    interviews: InterviewAlert[];
    bouncedReceiptIds: string[];
    blacklistedEmails: string[];
    imapConnected: boolean;
    error?: string;
  }> {
    const submissions = params?.submissions ?? [];
    const lookbackDays = params?.lookbackDays ?? 14;
    const limit = params?.limit ?? 30;
    const outboundMessages = this.getOutboundMessages();

    const imapUser = process.env.IMAP_USER || process.env.SMTP_USER || 'mrdocs@empiredigitals.org';
    const imapPass = process.env.IMAP_PASS || process.env.SMTP_PASS || 'eVc2YpPq1KFq';

    const client = new ImapFlow({
      host: process.env.IMAP_HOST || 'imap.zoho.com',
      port: Number(process.env.IMAP_PORT || 993),
      secure: true,
      auth: {
        user: imapUser,
        pass: imapPass,
      },
      logger: false,
    });

    const replies: SubmissionThreadMessage[] = [...webhookInboundReplies];
    const bouncedReceiptSet = new Set<string>();
    const blacklistedEmailSet = new Set<string>();
    const interviews: InterviewAlert[] = webhookInboundReplies
      .filter((r) => r.isInterview)
      .map((r) => ({
        id: `interview-${r.id}`,
        receiptId: r.receiptId,
        companyName: r.companyName || 'Employer',
        from: r.from,
        subject: r.subject,
        summary: r.interviewSummary || r.subject,
        receivedAt: r.receivedAt,
      }));

    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');

      try {
        const total = client.mailbox ? client.mailbox.exists : 0;
        if (total > 0) {
          const startSeq = Math.max(1, total - limit + 1);
          const range = `${startSeq}:${total}`;
          const cutoffMs = Date.now() - lookbackDays * 24 * 60 * 60 * 1000;
          const fetched: Array<{ uid: number; envelope: any; source?: Buffer }> = [];

          for await (const msg of client.fetch(range, { uid: true, envelope: true, source: true })) {
            fetched.push({ uid: msg.uid, envelope: msg.envelope, source: msg.source });
          }

          for (const message of fetched.reverse()) {
            const msgTime = message.envelope?.date ? new Date(message.envelope.date).getTime() : Date.now();
            if (msgTime < cutoffMs) continue;

            const uid = message.uid;
            const fromObj = message.envelope?.from?.[0];
            const fromAddress = fromObj?.address || '';
            const fromName = fromObj?.name || fromAddress;
            const subject = message.envelope?.subject || '(No Subject)';
            const receivedAt = message.envelope?.date
              ? new Date(message.envelope.date).toISOString()
              : new Date().toISOString();

            const rawSource = message.source ? message.source.toString('utf8') : '';
            const body = extractReadableTextFromRawEmail(rawSource);
            const searchableText = extractDecodedSearchText(rawSource);
            const headerBlock = rawSource.split(/\r?\n\r?\n/)[0] || '';
            const inReplyTo =
              message.envelope?.inReplyTo ||
              headerBlock.match(/^In-Reply-To:\s*(.+)$/im)?.[1]?.trim();
            const references = headerBlock
              .match(/^References:\s*([\s\S]*?)(?=\r?\n[^\s]|$)/im)?.[1]
              ?.replace(/\r?\n\s+/g, ' ')
              .trim();

            const bounceCheck = detectBounceEmail({
              subject,
              body,
              fromAddress,
              rawSource,
            });

            const portalOnlyCheck = !bounceCheck.isBounce
              ? detectPortalOnlyAutoReply({
                  subject,
                  body,
                  fromAddress,
                })
              : { isPortalOnly: false, reason: '' };

            // Closed-loop blacklist: ALWAYS blacklist hard-bounced recipients from DSN headers even before user filtering!
            if (bounceCheck.isBounce) {
              const failedEmail = extractFailedRecipientFromBounce({
                rawSource,
                body,
                ownAddresses: [imapUser],
              });
              if (failedEmail) {
                const blocked = verifiedContactsStore.blacklistEmail(failedEmail, bounceCheck.reason);
                if (blocked) blacklistedEmailSet.add(failedEmail);
              }
            }

            const hasReceiptOrThread =
              /^re:/i.test(subject.trim()) ||
              Boolean(inReplyTo) ||
              /\b(?:SUB|BIZ)-[A-Z0-9]{6,10}\b/i.test(searchableText);

            // Skip automated newsletters & bulk marketing emails (but NEVER skip bounces, portal auto-replies, or genuine Re:/receipt replies)
            const isNewsletterOrBulk =
              !bounceCheck.isBounce &&
              !portalOnlyCheck.isPortalOnly &&
              !hasReceiptOrThread &&
              (/(?:no[-_.]?reply|noreply|newsletter|marketing|updates@|hello@ollama\.com)/i.test(fromAddress) ||
                /\bList-Unsubscribe:/i.test(rawSource.slice(0, 4000)) ||
                /\b(?:unsubscribe|opted in to receive updates)\b/i.test(body));
            const isOwnOutbound =
              !bounceCheck.isBounce &&
              ((fromAddress && fromAddress.toLowerCase() === imapUser.toLowerCase() && !/^re:/i.test(subject) && !inReplyTo) ||
                /^\s*Dear Hiring Team at\b/i.test(body) ||
                /^\s*(?:Application Submission|Business Partnership & Outreach)\s*[•·-]\s*Ref\s+(?:SUB|BIZ)-/i.test(body));
            if (isNewsletterOrBulk || isOwnOutbound || (!body && !bounceCheck.isBounce)) {
              continue;
            }

            // Match against decoded searchable MIME text + In-Reply-To / References headers
            let matched = matchReplyToSubmission(
              {
                subject,
                body: `${body}\n${searchableText}`,
                fromAddress,
                fromName,
                inReplyTo,
                references,
              },
              submissions,
            );

            // For bounce DSNs or portal-only replies, also match by recipient email address in decoded MIME text
            if (!matched && (bounceCheck.isBounce || portalOnlyCheck.isPortalOnly) && submissions.length > 0) {
              const rawLower = searchableText.toLowerCase();
              matched = submissions.find(
                (sub) =>
                  (sub.contactEmail && rawLower.includes(sub.contactEmail.toLowerCase())) ||
                  (sub.deliveredToEmail &&
                    sub.deliveredToEmail.toLowerCase() !== (process.env.TEST_RECIPIENT_EMAIL || 'info@empiredigitals.org').toLowerCase() &&
                    rawLower.includes(sub.deliveredToEmail.toLowerCase())),
              );
            }

            // Closed-loop blacklist for portal-only / unmonitored auto-replies (e.g. "please apply on our portal only")
            if (portalOnlyCheck.isPortalOnly) {
              const targetToBan =
                matched?.contactEmail ||
                extractFailedRecipientFromBounce({ rawSource, body, ownAddresses: [imapUser] }) ||
                (fromAddress && !/(?:no[-_.]?reply|noreply)/i.test(fromAddress) ? fromAddress : undefined);
              if (targetToBan) {
                const blocked = verifiedContactsStore.blacklistEmail(targetToBan, portalOnlyCheck.reason, {
                  organizationName: matched?.targetName,
                });
                if (blocked) blacklistedEmailSet.add(targetToBan.toLowerCase());
              }
            } else if (bounceCheck.isBounce && matched?.contactEmail) {
              const blocked = verifiedContactsStore.blacklistEmail(matched.contactEmail, bounceCheck.reason, {
                organizationName: matched.targetName,
              });
              if (blocked) blacklistedEmailSet.add(matched.contactEmail.toLowerCase());
            }

            const isBizOutreach = isBusinessOutreachEmail({
              subject,
              body,
              searchableText,
              receiptId: matched?.receiptId,
              agentType: matched?.agentType,
            });

            // Skip unrelated inbox noise AND exclude business outreach replies when polling application submissions/interviews without explicit BIZ targets
            const looksLikeApplicationReply =
              !isBizOutreach &&
              (/\bSUB-[A-Z0-9]{6,10}\b/i.test(`${subject}\n${body}\n${searchableText}`) ||
                /\b(?:job\s+application|relocation|investor|scholarship\s+application)\b/i.test(subject));

            if (submissions.length > 0 ? !matched : !looksLikeApplicationReply) {
              continue;
            }

            if (bounceCheck.isBounce) {
              const bouncedId =
                matched?.receiptId ||
                `${subject}\n${body}\n${searchableText}`.match(/\b((?:SUB|BIZ)-[A-Z0-9]{6,10})\b/i)?.[1]?.toUpperCase();
              if (bouncedId) {
                bouncedReceiptSet.add(bouncedId);
              }
            }

            const classification = bounceCheck.isBounce
              ? { isInterview: false, companyName: matched?.targetName || 'Mail Delivery Subsystem', summary: bounceCheck.reason }
              : portalOnlyCheck.isPortalOnly
                ? { isInterview: false, companyName: matched?.targetName || fromName || 'Employer', summary: portalOnlyCheck.reason }
                : classifyInterviewEmail({
                    subject,
                    body,
                    fromName,
                    fromAddress,
                    receiptId: matched?.receiptId,
                    searchableText,
                    agentType: matched?.agentType,
                  });

            const companyName = matched?.targetName || classification.companyName;
            const isInterviewInvite = !isBizOutreach && classification.isInterview;
            const msgRecord: SubmissionThreadMessage = {
              id: `imap-${uid}`,
              receiptId: matched?.receiptId,
              direction: 'INBOUND',
              from: fromName !== fromAddress ? `${fromName} <${fromAddress}>` : fromAddress,
              to: imapUser,
              subject,
              body: bounceCheck.isBounce ? `[BOUNCED — AUTO-REFUNDED] ${bounceCheck.reason}\n${body}` : body,
              receivedAt,
              isInterview: isInterviewInvite,
              interviewSummary: isInterviewInvite ? classification.summary : undefined,
              isBounce: bounceCheck.isBounce,
              bounceReason: bounceCheck.isBounce ? bounceCheck.reason : undefined,
              companyName,
              messageId: message.envelope?.messageId,
            };

            replies.push(msgRecord);

            if (isInterviewInvite) {
              interviews.push({
                id: `interview-${uid}`,
                receiptId: matched?.receiptId,
                companyName,
                from: msgRecord.from,
                subject,
                summary: classification.summary,
                receivedAt,
              });
            }
          }
        }
      } finally {
        lock.release();
      }

      return {
        replies,
        outboundMessages,
        interviews,
        bouncedReceiptIds: Array.from(bouncedReceiptSet),
        blacklistedEmails: Array.from(blacklistedEmailSet),
        imapConnected: true,
      };
    } catch (err) {
      const imapErr = err as { responseText?: string; message?: string };
      const detailedError = imapErr?.responseText || imapErr?.message || 'IMAP connection unavailable';
      logger.warn({ err, detailedError }, 'Zoho IMAP inbox poll failed');
      return {
        replies,
        outboundMessages,
        interviews,
        bouncedReceiptIds: Array.from(bouncedReceiptSet),
        blacklistedEmails: Array.from(blacklistedEmailSet),
        imapConnected: false,
        error: detailedError,
      };
    } finally {
      await client.logout().catch(() => undefined);
    }
  }

  /**
   * Sends a user follow-up / reply email via Zoho SMTP and appends it to the submission thread.
   */
  public async sendSubmissionFollowUp(params: {
    receiptId: string;
    to: string;
    subject: string;
    message: string;
    companyName?: string;
    senderName?: string;
    inReplyTo?: string;
    references?: string[];
    attachments?: Array<{
      fileName: string;
      mimeType: string;
      contentBase64: string;
    }>;
  }): Promise<SubmissionThreadMessage> {
    const html = `
      <div style="font-family: Montserrat, Arial, sans-serif; color: #1e293b; line-height: 1.65;">
        <p>${params.message.replace(/\n/g, '<br/>')}</p>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0;"/>
        <p style="font-size:11px;color:#64748b;">
          Reference: <strong>${params.receiptId}</strong>${params.companyName ? ` • ${params.companyName}` : ''}<br/>
          Sent via Nexora AI Autonomous Workforce
        </p>
      </div>
    `;

    const safeTestRecipient = process.env.TEST_RECIPIENT_EMAIL?.trim();
    const actualRecipient = safeTestRecipient || params.to;

    const priorOutboundIds = (outboundThreadsByReceipt.get(params.receiptId) ?? [])
      .map((m) => m.messageId)
      .filter((id): id is string => Boolean(id));
    const mergedRefs = Array.from(new Set([...(params.references ?? []), ...priorOutboundIds]));
    const inReplyTo = params.inReplyTo || mergedRefs[mergedRefs.length - 1];

    const nodemailerAttachments = (params.attachments ?? []).map((att) => ({
      filename: att.fileName,
      content: Buffer.from(att.contentBase64, 'base64'),
      contentType: att.mimeType,
    }));

    const mailRes = await sendMail({
      to: actualRecipient,
      subject: params.subject,
      html,
      inReplyTo,
      references: mergedRefs.length > 0 ? mergedRefs : undefined,
      attachments: nodemailerAttachments.length > 0 ? nodemailerAttachments : undefined,
    });

    return this.recordOutboundMessage({
      receiptId: params.receiptId,
      from: process.env.SMTP_FROM || 'nexora@empirelabs.digital',
      to: actualRecipient,
      subject: params.subject,
      body: params.message,
      receivedAt: new Date().toISOString(),
      companyName: params.companyName,
      messageId: mailRes.messageId,
      attachments: (params.attachments ?? []).map((att) => ({
        fileName: att.fileName,
        mimeType: att.mimeType,
        sizeBytes: Buffer.from(att.contentBase64, 'base64').byteLength,
      })),
    });
  }
}

export const imapMonitorService = new ImapMonitorService();
