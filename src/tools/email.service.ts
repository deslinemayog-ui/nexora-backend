import fs from 'fs/promises';
import nodemailer, { type SendMailOptions as NodemailerSendMailOptions } from 'nodemailer';
import { logger } from '../utils/logger';
import { clientEmailSenderService } from './client-email-sender.service';

export interface EmailDeliveryConfig {
  mode: 'TEST' | 'LIVE';
  testRecipientEmail: string;
  isGrowMyBusinessLive: boolean;
  updatedAt: string;
}

let cachedEmailConfig: { config: EmailDeliveryConfig; fetchedAt: number } | null = null;

export function resetEmailDeliveryConfigForTests(): void {
  cachedEmailConfig = null;
}

export async function getEmailDeliveryConfig(forceRefresh = false): Promise<EmailDeliveryConfig> {
  const now = Date.now();
  if (!forceRefresh && cachedEmailConfig && now - cachedEmailConfig.fetchedAt < 10_000) {
    return cachedEmailConfig.config;
  }

  const fallback: EmailDeliveryConfig = {
    mode: process.env.EMAIL_DELIVERY_MODE === 'LIVE' ? 'LIVE' : 'TEST',
    testRecipientEmail: process.env.TEST_RECIPIENT_EMAIL || 'info@empiredigitals.org',
    isGrowMyBusinessLive: process.env.GROW_MY_BUSINESS_LIVE === 'true',
    updatedAt: new Date().toISOString(),
  };

  if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
    return cachedEmailConfig ? cachedEmailConfig.config : fallback;
  }

  try {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
    const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/nexora_system_config/email_delivery?key=${apiKey}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const json = (await res.json()) as { fields?: Record<string, any> };
      const modeVal = json.fields?.mode?.stringValue;
      const testEmailVal = json.fields?.testRecipientEmail?.stringValue;
      const hasGrowLiveField = json.fields?.isGrowMyBusinessLive !== undefined;
      const growLiveVal =
        typeof json.fields?.isGrowMyBusinessLive?.booleanValue === 'boolean'
          ? json.fields.isGrowMyBusinessLive.booleanValue
          : json.fields?.isGrowMyBusinessLive?.stringValue === 'true'
            ? true
            : fallback.isGrowMyBusinessLive;
      const updatedVal = json.fields?.updatedAt?.stringValue;
      const cfg: EmailDeliveryConfig = {
        mode: modeVal === 'LIVE' ? 'LIVE' : 'TEST',
        testRecipientEmail: testEmailVal || fallback.testRecipientEmail,
        isGrowMyBusinessLive: Boolean(growLiveVal),
        updatedAt: updatedVal || fallback.updatedAt,
      };
      cachedEmailConfig = { config: cfg, fetchedAt: now };
      if (!hasGrowLiveField) {
        await setEmailDeliveryConfig(cfg.mode, cfg.testRecipientEmail, cfg.isGrowMyBusinessLive);
      }
      return cfg;
    }
    if (res.status === 404) {
      await setEmailDeliveryConfig(
        fallback.mode,
        fallback.testRecipientEmail,
        fallback.isGrowMyBusinessLive,
      );
      return fallback;
    }
  } catch {
    // fallback if offline
  }
  return fallback;
}

export async function setEmailDeliveryConfig(
  mode: 'TEST' | 'LIVE',
  testRecipientEmail?: string,
  isGrowMyBusinessLive?: boolean,
): Promise<EmailDeliveryConfig> {
  const cleanEmail = (testRecipientEmail || process.env.TEST_RECIPIENT_EMAIL || 'info@empiredigitals.org').trim();
  const nextGrowLive =
    typeof isGrowMyBusinessLive === 'boolean'
      ? isGrowMyBusinessLive
      : (cachedEmailConfig?.config.isGrowMyBusinessLive ??
        (process.env.GROW_MY_BUSINESS_LIVE === 'true'));
  const cfg: EmailDeliveryConfig = {
    mode,
    testRecipientEmail: cleanEmail,
    isGrowMyBusinessLive: nextGrowLive,
    updatedAt: new Date().toISOString(),
  };
  cachedEmailConfig = { config: cfg, fetchedAt: Date.now() };

  if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
    try {
      const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
      const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
      const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/nexora_system_config/email_delivery?key=${apiKey}`;
      await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            mode: { stringValue: cfg.mode },
            testRecipientEmail: { stringValue: cfg.testRecipientEmail },
            isGrowMyBusinessLive: { booleanValue: cfg.isGrowMyBusinessLive },
            updatedAt: { stringValue: cfg.updatedAt },
          },
        }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // non-fatal
    }
  }
  return cfg;
}

export interface SendMailOptions {
  to: string;
  html: string;
  subject: string;
  replyTo?: string;
  inReplyTo?: string;
  references?: string | string[];
  attachments?: NodemailerSendMailOptions['attachments'];
  senderUserUid?: string;
  senderCustomerId?: string;
  fromName?: string;
}

let sharedSmtpTransporter: ReturnType<typeof nodemailer.createTransport> | null = null;

export function isSmtpRateLimitError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  const code = String((err as any)?.responseCode || (err as any)?.code || '').toLowerCase();
  return (
    /550\s*5\.4\.6|unusual\s+sending\s+activity|rate\s*limit|too\s+many\s+(?:messages|recipients|emails)|temporarily\s+deferred|try\s+after\s+some\s*time/i.test(
      msg,
    ) ||
    code === '421' ||
    code === '451'
  );
}

function getPooledSmtpTransporter(): ReturnType<typeof nodemailer.createTransport> {
  if (!sharedSmtpTransporter) {
    sharedSmtpTransporter = nodemailer.createTransport({
      pool: true,
      maxConnections: 1,
      maxMessages: 40,
      rateDelta: 15000,
      rateLimit: 1,
      host: process.env.SMTP_HOST || 'smtp.zoho.com',
      port: Number(process.env.SMTP_PORT || 465),
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : true,
      auth: {
        user: process.env.SMTP_USER || 'mrdocs@empiredigitals.org',
        pass: process.env.SMTP_PASS || 'eVc2YpPq1KFq',
      },
    });
  }
  return sharedSmtpTransporter;
}

async function sendViaResendApi(opts: SendMailOptions): Promise<{
  to: string;
  status: string;
  messageId?: string;
  response?: string;
}> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('RESEND_API_KEY is not configured');
  }
  const from =
    process.env.RESEND_FROM?.trim() ||
    process.env.SMTP_FROM ||
    'mrdocs@empiredigitals.org';
  const resolvedReplyTo =
    opts.replyTo || process.env.REPLY_TO_EMAIL || process.env.IMAP_USER || undefined;

  const encodedAttachments: Array<{ filename: string; content: string }> = [];
  for (const att of opts.attachments || []) {
    if (!att) continue;
    const filename = att.filename || 'attachment.pdf';
    if (att.content && Buffer.isBuffer(att.content)) {
      encodedAttachments.push({ filename, content: att.content.toString('base64') });
    } else if (typeof att.path === 'string' && att.path) {
      const buf = await fs.readFile(att.path).catch(() => null);
      if (buf) encodedAttachments.push({ filename, content: buf.toString('base64') });
    }
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [opts.to],
      subject: opts.subject,
      html: opts.html,
      ...(resolvedReplyTo ? { reply_to: resolvedReplyTo } : {}),
      ...(encodedAttachments.length > 0 ? { attachments: encodedAttachments } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });

  const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) {
    throw new Error(data.message || `Resend API HTTP ${res.status}`);
  }
  logger.info({ to: opts.to, subject: opts.subject, messageId: data.id }, 'Email sent via Resend API');
  return {
    to: opts.to,
    status: 'SENT',
    messageId: data.id,
    response: '250 OK (Resend API)',
  };
}

export const sendMail = async ({
  to,
  html,
  subject,
  replyTo,
  inReplyTo,
  references,
  attachments,
  senderUserUid,
  senderCustomerId,
  fromName,
}: SendMailOptions): Promise<{ to: string; status: string; messageId?: string; response?: string }> => {
  if (senderUserUid || senderCustomerId) {
    try {
      const clientRes = await clientEmailSenderService.trySendWithClientSender({
        userUid: senderUserUid,
        customerId: senderCustomerId,
        to,
        subject,
        html,
        replyTo,
        inReplyTo,
        references,
        fromName,
        attachments,
      });
      if (clientRes.handled) {
        return {
          to: clientRes.to,
          status: clientRes.status,
          messageId: clientRes.messageId,
          response: clientRes.response,
        };
      }
    } catch (clientErr) {
      logger.warn(
        { err: clientErr, senderUserUid, senderCustomerId, to },
        'Client email sender failed; falling back to Nexora default sender',
      );
    }
  }

  if (process.env.EMAIL_PROVIDER === 'resend' && process.env.RESEND_API_KEY?.trim()) {
    return sendViaResendApi({ to, html, subject, replyTo, inReplyTo, references, attachments });
  }

  try {
    return await new Promise((resolve, reject) => {
      const transporter = getPooledSmtpTransporter();

      const resolvedReplyTo = replyTo || process.env.REPLY_TO_EMAIL || process.env.IMAP_USER || undefined;

      let mailOptions: NodemailerSendMailOptions = {
        from: process.env.SMTP_FROM || 'mrdocs@empiredigitals.org',
        to,
        subject,
        html,
        ...(resolvedReplyTo ? { replyTo: resolvedReplyTo } : {}),
        ...(inReplyTo ? { inReplyTo } : {}),
        ...(references && references.length > 0 ? { references } : {}),
      };

      if (attachments && attachments.length > 0) {
        console.log('Adding attachments:', attachments);
        mailOptions = {
          ...mailOptions,
          attachments,
        };
      }

      transporter.sendMail(mailOptions, (error, info) => {
        if (error) {
          console.log('Error occurred: ' + error.message);
          logger.error({ err: error, to, subject }, 'Failed to send email via Zoho SMTP');
          reject(error);
        } else {
          console.log('Email sent: ' + info.response);
          logger.info(
            { to, subject, messageId: info.messageId, response: info.response },
            'Email sent successfully via Zoho SMTP',
          );
          resolve({
            to,
            status: 'SENT',
            messageId: info.messageId,
            response: info.response,
          });
        }
      });
    });
  } catch (smtpErr) {
    if (isSmtpRateLimitError(smtpErr) && process.env.RESEND_API_KEY?.trim()) {
      logger.warn({ to, subject }, 'SMTP rate-limited; failing over to Resend API');
      return sendViaResendApi({ to, html, subject, replyTo, inReplyTo, references, attachments });
    }
    throw smtpErr;
  }
};

export interface BehalfEmailPayload {
  applicantName: string;
  intendedRecipientEmail: string;
  platformName: string;
  platformCategory: string;
  agentType?: string;
  applicationUrl: string;
  referenceId: string;
  subject: string;
  plainTextBody: string;
  submittedFields: Record<string, string>;
  documentLinks?: Array<{ docType: string; label: string; fileName: string; url?: string }>;
  attachments?: NodemailerSendMailOptions['attachments'];
  pitchRoomUrl?: string;
  pitchRoomWatermark?: string;
  salesRoomUrl?: string;
  salesRoomRepName?: string;
  optOutNotice?: string;
  senderUserUid?: string;
  senderCustomerId?: string;
}

/**
 * Formats and sends an application/outreach email on behalf of the user (`applicantName`).
 * For safe testing, routes delivery to TEST_RECIPIENT_EMAIL (`info@empiredigitals.org`)
 * while preserving the intended recipient metadata in the email header and body.
 */
/**
 * Builds the application/outreach email HTML from a payload.
 * Edit this function to redesign the email layout and styling.
 */
export const buildApplicationEmailHtml = (
  payload: BehalfEmailPayload,
  _targetRecipient = process.env.TEST_RECIPIENT_EMAIL || 'info@empiredigitals.org',
): string => {
  const finalSubject = payload.subject;

  const formatFieldLabel = (key: string): string =>
    key
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());

  const formatRichInlineHtml = (raw: string): string => {
    const cleaned = String(raw || '').replace(/\*\*([^*]+)$/g, '$1');
    return escapeHtml(cleaned)
      .replace(/\*\*([^*]+)\*\*/g, '<strong style="color:#0f172a;font-weight:700;">$1</strong>')
      .replace(
        /`([^`]+)`/g,
        '<code style="background:#f1f5f9;color:#1e293b;padding:2px 6px;border-radius:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;">$1</code>',
      );
  };

  const hiddenKeys = new Set(['sent_on_behalf_of', 'submission_mode']);
  const fieldsRowsHtml = Object.entries(payload.submittedFields)
    .filter(([key]) => !hiddenKeys.has(key.toLowerCase()))
    .map(
      ([key, val]) => `
        <tr>
          <td style="padding: 11px 16px; border-bottom: 1px solid #e2e8f0; font-weight: 600; color: #475569; width: 32%; font-size: 13px; vertical-align: top;">${escapeHtml(formatFieldLabel(key))}</td>
          <td style="padding: 11px 16px; border-bottom: 1px solid #e2e8f0; color: #0f172a; font-size: 13px; line-height: 1.55;">${formatRichInlineHtml(val)}</td>
        </tr>`,
    )
    .join('');

  const bodyHtmlParagraphs = payload.plainTextBody
    .split('\n\n')
    .map(
      (para) =>
        `<p style="margin: 0 0 14px 0; line-height: 1.65; color: #1e293b; font-size: 14.5px;">${formatRichInlineHtml(para).replace(/\n/g, '<br/>')}</p>`,
    )
    .join('');

  const agentKey = (payload.agentType || payload.platformCategory || '').toUpperCase();
  const isVisa = agentKey.includes('VISA') || agentKey.includes('RELOCAT') || agentKey.includes('IMMIGRAT');
  const isEdu = agentKey.includes('EDUCATION') || agentKey.includes('SCHOLAR');
  const isInvestor = agentKey.includes('INVEST');
  const isBusiness = agentKey.includes('BUSINESS') || agentKey.includes('GROW');

  const docsHtml =
    payload.documentLinks && payload.documentLinks.length > 0
      ? `
      <div style="margin-top: 22px; border: 1px solid #cbd5e1; border-radius: 10px; overflow: hidden; background-color: #f8fafc;">
        <div style="padding: 10px 16px; background-color: #f1f5f9; border-bottom: 1px solid #e2e8f0; font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.7px; color: #334155;">
          ${isBusiness ? 'Attached Company Documents' : 'Verified Applicant Documents'} (${payload.documentLinks.length})
        </div>
        <div style="padding: 12px 16px; background-color: #ffffff;">
          ${payload.documentLinks
        .map(
          (d) => `
            <div style="padding: 8px 0; border-bottom: 1px solid #f1f5f9; font-size: 13px; display: flex; justify-content: space-between;">
              <span><strong style="color: #4f46e5;">[${escapeHtml(d.docType)}]</strong> ${escapeHtml(d.label || d.fileName)} <span style="color: #64748b;">(${escapeHtml(d.fileName)})</span></span>
              ${d.url && /^https?:\/\//i.test(d.url)
              ? ` — <a href="${escapeHtml(d.url)}" style="color: #2563eb; font-weight: 600; text-decoration: none;">Download</a>`
              : ''
            }
            </div>`,
        )
        .join('')}
        </div>
      </div>`
      : '';

  const pitchRoomHtml =
    payload.pitchRoomUrl && /^https?:\/\//i.test(payload.pitchRoomUrl)
      ? `
      <div style="margin-top: 22px; padding: 20px 22px; border-radius: 12px; background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 60%, #064e3b 100%); border: 1px solid #10b981; color: #ffffff;">
        <div style="font-size: 10.5px; text-transform: uppercase; letter-spacing: 1.2px; color: #6ee7b7; font-weight: 800; margin-bottom: 6px;">
          INTERACTIVE AI PITCH ROOM &bull; PRIVATE ACCESS
        </div>
        <div style="font-size: 16px; font-weight: 800; color: #ffffff; margin-bottom: 6px;">
          Talk Directly to the Pitch Deck &amp; Unlock NDA Data Room
        </div>
        <div style="font-size: 13px; color: #cbd5e1; line-height: 1.55; margin-bottom: 14px;">
          Explore tailored interactive slides, ask our Founder Twin AI live diligence questions, and unlock the full Business Plan &amp; 3-Year Interactive Financial Model via 1-click Mutual NDA.
          ${payload.pitchRoomWatermark ? `<br/><span style="color:#a7f3d0;font-size:11.5px;">Watermarked: ${escapeHtml(payload.pitchRoomWatermark)}</span>` : ''}
        </div>
        <a href="${escapeHtml(payload.pitchRoomUrl)}" style="display: inline-block; padding: 11px 20px; border-radius: 9px; background-color: #10b981; color: #022c22; font-weight: 800; font-size: 13.5px; text-decoration: none;">
          Launch Interactive AI Pitch Room &rarr;
        </a>
      </div>`
      : '';

  const salesRoomHtml =
    payload.salesRoomUrl && /^https?:\/\//i.test(payload.salesRoomUrl)
      ? `
      <div style="margin-top: 22px; padding: 20px 22px; border-radius: 12px; background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 60%, #064e3b 100%); border: 1px solid #10b981; color: #ffffff;">
        <div style="font-size: 10.5px; text-transform: uppercase; letter-spacing: 1.2px; color: #6ee7b7; font-weight: 800; margin-bottom: 6px;">
          INTERACTIVE AI SALES ROOM &bull; LIVE REPRESENTATIVE
        </div>
        <div style="font-size: 16px; font-weight: 800; color: #ffffff; margin-bottom: 6px;">
          Ready to Hear More? Speak Live with ${escapeHtml(payload.salesRoomRepName || payload.applicantName)}
        </div>
        <div style="font-size: 13px; color: #cbd5e1; line-height: 1.55; margin-bottom: 14px;">
          Click below to join our live Nexora AI Sales Meeting Room where our AI representative will walk you through our offering, answer your questions live, and help schedule next steps.
        </div>
        <a href="${escapeHtml(payload.salesRoomUrl)}" style="display: inline-block; padding: 11px 20px; border-radius: 9px; background-color: #10b981; color: #022c22; font-weight: 800; font-size: 13.5px; text-decoration: none;">
          Join Live AI Sales Meeting &rarr;
        </a>
      </div>`
      : '';

  const headerBadge = isVisa
    ? 'VISA & RELOCATION SUBMISSION'
    : isEdu
      ? 'SCHOLARSHIP & ADMISSIONS SUBMISSION'
      : isInvestor
        ? 'INVESTMENT & DEAL SUBMISSION'
        : isBusiness
          ? 'BUSINESS PARTNERSHIP & OUTREACH'
          : 'APPLICATION SUBMISSION';

  const headerRoleLabel = isBusiness ? 'From' : 'Applicant';
  const summaryHeading = isBusiness
    ? 'Company Overview &amp; Outreach Summary'
    : 'Applicant Profile &amp; Submission Summary';
  const publicWebBase = (
    process.env.PUBLIC_WEB_URL ||
    process.env.PUBLIC_WEB_APP_URL ||
    'https://nexora.empirelabs.digital'
  ).replace(/\/+$/, '');

  const ctaContent = isVisa
    ? {
      title: 'Immigration or Relocation Agency?',
      desc: 'Join <strong>Nexora AI</strong> to receive pre-screened relocation applicants with verified passports, permits, police clearances &amp; eligibility checklists — 10% commission only on accepted cases.',
      btn: 'Create Free Immigration Agency Portal',
      href: `${publicWebBase}/company/register`,
    }
    : isEdu
      ? {
        title: 'University or Scholarship Provider?',
        desc: 'Join <strong>Nexora AI</strong> to receive vetted student applicants with academic transcripts, statements of purpose &amp; verified credentials in one portal.',
        btn: 'Create Free Scholarship Portal',
        href: `${publicWebBase}/company/register`,
      }
      : isInvestor
        ? {
          title: 'VC Fund, Angel Investor, or Accelerator?',
          desc: 'Join <strong>Nexora AI</strong> to receive curated founder deal flow with pitch decks, financial models, and due diligence checklists.',
          btn: 'Create Free Investor Portal',
          href: `${publicWebBase}/company/register`,
        }
        : isBusiness
          ? {
            title: 'Want an Autonomous AI Sales &amp; Marketing Employee?',
            desc: 'Use <strong>Nexora AI</strong> to discover verified B2B leads daily, send tailored 2-page brochures, auto-reply to inquiries, and pitch prospects live with your AI Twin.',
            btn: 'Launch Grow My Business on Nexora AI',
            href: `${publicWebBase}/app?agent=GROW_BUSINESS`,
          }
          : {
            title: 'Hiring or Recruiting Top Talent?',
            desc: 'Join <strong>Nexora AI</strong> to receive AI-scored CVs (0–100%), verified candidate assessment transcripts, and schedule interviews in one click.',
            btn: 'Create Free Company Portal',
            href: `${publicWebBase}/company/register`,
          };

  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(finalSubject)}</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; margin: 0; color: #0f172a;">
  <div style="max-width: 660px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 5px 10px rgba(15, 23, 42, 0.08); border: 1px solid #e2e8f0;">
    
    <div style="background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 60%, #312e81 100%); color: #ffffff; padding: 28px 30px;">
      <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 1.4px; color: #38bdf8; font-weight: 700; margin-bottom: 8px;">
        ${headerBadge} &bull; REF ${escapeHtml(payload.referenceId)}
      </div>
      <h1 style="margin: 0; font-size: 22px; font-weight: 800; line-height: 1.3; color: #ffffff;">
        ${escapeHtml(payload.platformName)}
      </h1>
      <p style="margin: 8px 0 0 0; font-size: 14px; color: #cbd5e1;">
        ${headerRoleLabel}: <strong style="color: #ffffff;">${escapeHtml(payload.applicantName)}</strong>
      </p>
    </div>

    <div style="padding: 28px 30px;">
      ${bodyHtmlParagraphs}

      ${pitchRoomHtml}

      ${salesRoomHtml}

      ${docsHtml}

      ${fieldsRowsHtml
      ? `
      <div style="margin-top: 22px; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background-color: #f8fafc;">
        <div style="padding: 10px 16px; background-color: #f1f5f9; border-bottom: 1px solid #e2e8f0; font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.7px; color: #334155;">
          ${summaryHeading}
        </div>
        <table style="width: 100%; border-collapse: collapse; background-color: #ffffff;">
          <tbody>
            ${fieldsRowsHtml}
          </tbody>
        </table>
      </div>`
      : ''
    }
    </div>

    <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 20px 30px; font-size: 12.5px; color: #475569; text-align: center;">
      <p style="margin: 0 0 12px 0;">Prepared and submitted via <strong>Nexora AI</strong> on behalf of <strong>${escapeHtml(payload.applicantName)}</strong>.</p>
      <div style="margin-top: 10px; padding: 16px 20px; border-radius: 10px; background: linear-gradient(135deg, #eef2ff 0%, #e0e7ff 100%); border: 1px solid #c7d2fe; color: #1e293b;">
        <strong style="color: #3730a3; font-size: 13.5px;">${ctaContent.title}</strong><br/>
        <span style="display: inline-block; margin-top: 4px; line-height: 1.5;">${ctaContent.desc}</span><br/>
        <a href="${escapeHtml(ctaContent.href)}" style="display: inline-block; margin-top: 10px; padding: 9px 18px; border-radius: 8px; background-color: #4f46e5; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 12px;">${ctaContent.btn}</a>
      </div>
      ${
        payload.optOutNotice || isBusiness
          ? `<p style="margin: 14px 0 0 0; font-size: 11px; color: #94a3b8;">${escapeHtml(
              payload.optOutNotice || `Reply STOP to opt out · Ref: ${payload.referenceId}`,
            )}</p>`
          : ''
      }
    </div>
  </div>
</body>
</html>
  `.trim();
};

/**
 * Generates an email HTML preview with realistic dummy data (never sends an email).
 */
export const previewApplicationEmailHtml = (
  overrides?: Partial<BehalfEmailPayload>,
): string => {
  const dummyPayload: BehalfEmailPayload = {
    applicantName: 'Lameck Ndhlovu',
    intendedRecipientEmail: 'careers@stripe.com',
    platformName: 'Senior Software Developer — MASS Consultants',
    platformCategory: 'Software Engineering',
    applicationUrl: 'https://www.linkedin.com/in/lameck-ndhlovu-4b975489',
    referenceId: 'SUB-50039993',
    subject: 'Job Application: Senior Software Developer — MASS Consultants — Lameck Ndhlovu',
    plainTextBody: [
      'Dear Hiring Team at MASS Consultants,',
      'Please find attached the Curriculum Vitae (CV) for Lameck Ndhlovu in application for the Senior Software Developer position.',
      'Lameck brings 8+ years of experience delivering production React, TypeScript, Node.js, React Native, and AWS systems across fintech and enterprise telecom platforms.',
      'Please let us know if you would like to schedule an interview or require any additional details.',
      'Best regards,\nLameck Ndhlovu',
    ].join('\n\n'),
    submittedFields: {
      'Applicant Name': 'Lameck Ndhlovu',
      'Email': 'mickylyricalkartel@gmail.com',
      'Phone': '+27 65 801 6132',
      'Target Role': 'Senior Software Developer',
      'Portfolio / LinkedIn': 'https://www.linkedin.com/in/lameck-ndhlovu-4b975489',
      'Attached CV': 'Lameck_Ndhlovu_CV.pdf',
    },
    ...overrides,
  };

  return buildApplicationEmailHtml(dummyPayload);
};

export const buildCleanPersonalEmailHtml = (payload: BehalfEmailPayload): string => {
  const safeBody = payload.plainTextBody
    .trim()
    .split(/\n{2,}/)
    .map(
      (p) =>
        `<p style="margin: 0 0 14px 0; line-height: 1.65; color: #0f172a;">${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`,
    )
    .join('');

  const links: string[] = [];
  if (payload.pitchRoomUrl && /^https?:\/\//i.test(payload.pitchRoomUrl)) {
    links.push(
      `<p style="margin: 8px 0; font-size: 13.5px;"><a href="${escapeHtml(payload.pitchRoomUrl)}" style="color: #2563eb; text-decoration: underline;">View Interactive Pitch Room</a></p>`,
    );
  }
  if (payload.salesRoomUrl && /^https?:\/\//i.test(payload.salesRoomUrl)) {
    links.push(
      `<p style="margin: 8px 0; font-size: 13.5px;"><a href="${escapeHtml(payload.salesRoomUrl)}" style="color: #2563eb; text-decoration: underline;">Book / Join Live Meeting</a></p>`,
    );
  }
  const validDocs = (payload.documentLinks || []).filter((d) => d.url && /^https?:\/\//i.test(d.url));
  if (validDocs.length > 0) {
    links.push(
      validDocs
        .map(
          (d) =>
            `<p style="margin: 6px 0; font-size: 13.5px;">📎 <a href="${escapeHtml(d.url!)}" style="color: #2563eb; text-decoration: underline;">${escapeHtml(d.label || d.fileName)}</a></p>`,
        )
        .join(''),
    );
  }

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14.5px; line-height: 1.65; color: #0f172a; margin: 0; padding: 16px;">
  <div style="max-width: 640px;">
    ${safeBody}
    ${links.length > 0 ? `<div style="margin-top: 16px;">${links.join('')}</div>` : ''}
    ${
      payload.optOutNotice
        ? `<p style="margin: 24px 0 0 0; font-size: 11px; color: #94a3b8;">${escapeHtml(payload.optOutNotice)}</p>`
        : ''
    }
  </div>
</body>
</html>`.trim();
};

export const sendApplicationEmailOnBehalfOfUser = async (
  payload: BehalfEmailPayload,
): Promise<{
  deliveredTo: string;
  intendedRecipient: string;
  status: string;
  smtpResponse?: string;
  messageId?: string;
}> => {
  const deliveryConfig = await getEmailDeliveryConfig();
  const targetRecipient =
    deliveryConfig.mode === 'LIVE' && payload.intendedRecipientEmail?.includes('@')
      ? payload.intendedRecipientEmail
      : deliveryConfig.testRecipientEmail || 'info@empiredigitals.org';
  const finalSubject = payload.subject;
  const hasCustomSender =
    payload.senderUserUid || payload.senderCustomerId
      ? Boolean(
          await clientEmailSenderService
            .getRecord({ userUid: payload.senderUserUid, customerId: payload.senderCustomerId })
            .catch(() => null),
        )
      : false;
  const html = hasCustomSender
    ? buildCleanPersonalEmailHtml(payload)
    : buildApplicationEmailHtml(payload, targetRecipient);

  const res = await sendMail({
    to: targetRecipient,
    subject: finalSubject,
    html,
    attachments: payload.attachments,
    senderUserUid: payload.senderUserUid,
    senderCustomerId: payload.senderCustomerId,
    fromName: payload.applicantName,
  });

  return {
    deliveredTo: res.to,
    intendedRecipient: payload.intendedRecipientEmail,
    status: res.status,
    smtpResponse: res.response,
    messageId: res.messageId,
  };
};

function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
