import { describe, expect, it, vi } from 'vitest';
import { createNexoraApplication } from '../src/main';
import { clientEmailSenderService } from '../src/tools/client-email-sender.service';
import { sendMail } from '../src/tools/email.service';
import { toWhatsAppJid } from '../src/channels/whatsapp/whatsapp.events';

describe('Per-Client Email Sender (Custom SMTP + Gmail/Outlook OAuth + Web & WhatsApp)', () => {
  it('encrypts SMTP credentials at rest, exposes masked config via API, and disconnects cleanly', async () => {
    const app = await createNexoraApplication();
    const uid = 'client-email-test-1';

    try {
      const saveRes = await app.apiServer.inject({
        method: 'POST',
        url: '/api/v1/email-sender/smtp',
        payload: {
          userUid: uid,
          email: 'founder@clientco.co.za',
          displayName: 'Thabo Founder',
          smtpHost: 'smtp.zoho.com',
          smtpPort: 465,
          smtpUser: 'founder@clientco.co.za',
          smtpPass: 'SuperSecretAppPass!99',
          verifyConnection: false,
        },
      });
      expect(saveRes.statusCode).toBe(200);
      const saveJson = saveRes.json();
      expect(saveJson.ok).toBe(true);
      expect(saveJson.data.connected).toBe(true);
      expect(saveJson.data.email).toBe('founder@clientco.co.za');
      expect(saveJson.data.provider).toBe('CUSTOM_SMTP');
      expect(JSON.stringify(saveJson)).not.toContain('SuperSecretAppPass!99');

      // Verify raw encrypted record never stores plaintext password
      const rawRec = await clientEmailSenderService.getRecord({ userUid: uid });
      expect(rawRec).toBeTruthy();
      expect(rawRec?.encryptedSecretsHex).toBeTruthy();
      expect(rawRec?.encryptedSecretsHex).not.toContain('SuperSecretAppPass');

      const getRes = await app.apiServer.inject({
        method: 'GET',
        url: `/api/v1/email-sender/config?userUid=${uid}`,
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.json().data.connected).toBe(true);

      const delRes = await app.apiServer.inject({
        method: 'DELETE',
        url: `/api/v1/email-sender/config?userUid=${uid}`,
      });
      expect(delRes.statusCode).toBe(200);
      expect(delRes.json().removed).toBe(true);

      const afterDel = await app.apiServer.inject({
        method: 'GET',
        url: `/api/v1/email-sender/config?userUid=${uid}`,
      });
      expect(afterDel.json().data.connected).toBe(false);
    } finally {
      await clientEmailSenderService.disconnect({ userUid: uid });
    }
  });

  it('routes sendMail through connected Gmail OAuth and Outlook OAuth senders', async () => {
    const originalFetch = globalThis.fetch;
    const gmailUid = 'gmail-oauth-user-1';
    const outlookUid = 'outlook-oauth-user-1';

    try {
      const fetchCalls: Array<{ url: string; auth?: string }> = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = (init?.headers || {}) as Record<string, string>;
        fetchCalls.push({ url, auth: headers.Authorization });
        if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
          return new Response(JSON.stringify({ id: 'gmail-msg-123' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('graph.microsoft.com/v1.0/me/sendMail')) {
          return new Response('', { status: 202 });
        }
        return new Response('Not Found', { status: 404 });
      }) as unknown as typeof fetch;

      await clientEmailSenderService.saveOAuthTokens({
        userUid: gmailUid,
        provider: 'GMAIL_OAUTH',
        email: 'candidate@gmail.com',
        displayName: 'Lameck',
        accessToken: 'ya29.test-gmail-token',
        refreshToken: '1//test-refresh',
        expiresInSeconds: 3600,
      });

      const gmailRes = await sendMail({
        to: 'hr@company.com',
        subject: 'Application from Gmail',
        html: '<p>Hello</p>',
        senderUserUid: gmailUid,
      });
      expect(gmailRes.status).toBe('SENT');
      expect(gmailRes.messageId).toBe('gmail-msg-123');
      expect(fetchCalls.some((c) => c.url.includes('gmail.googleapis.com') && c.auth === 'Bearer ya29.test-gmail-token')).toBe(true);

      await clientEmailSenderService.saveOAuthTokens({
        userUid: outlookUid,
        provider: 'OUTLOOK_OAUTH',
        email: 'agency@outlook.com',
        displayName: 'Agency Lead',
        accessToken: 'eyJ.test-outlook-token',
        refreshToken: 'M.test-refresh',
        expiresInSeconds: 3600,
      });

      const outlookRes = await sendMail({
        to: 'partner@firm.com',
        subject: 'Outreach from Outlook',
        html: '<p>Hi</p>',
        senderUserUid: outlookUid,
      });
      expect(outlookRes.status).toBe('SENT');
      expect(outlookRes.response).toContain('Microsoft Graph');
      expect(fetchCalls.some((c) => c.url.includes('graph.microsoft.com/v1.0/me/sendMail') && c.auth === 'Bearer eyJ.test-outlook-token')).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
      await clientEmailSenderService.disconnect({ userUid: gmailUid });
      await clientEmailSenderService.disconnect({ userUid: outlookUid });
    }
  });

  it('supports My Email Sender & SMTP setup directly on WhatsApp', async () => {
    const app = await createNexoraApplication();
    vi.spyOn(app.whatsappService, 'sendInteractive').mockResolvedValue({
      externalMessageId: 'mock-wa-interactive',
      recipientJid: '27820009911@s.whatsapp.net',
      timestamp: new Date(),
      status: 'SENT',
    });
    vi.spyOn(app.whatsappService, 'sendText').mockResolvedValue({
      externalMessageId: 'mock-wa-text',
      recipientJid: '27820009911@s.whatsapp.net',
      timestamp: new Date(),
      status: 'SENT',
    });
    const phone = '27820009911';
    const jid = toWhatsAppJid(phone);

    const openRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.email.sender.1',
      senderJid: jid,
      senderPhoneNumber: `+${phone}`,
      pushName: 'EmailTester',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'email sender',
    });
    expect(openRes.responseText).toContain('Connect Your Email');
    expect(openRes.responseText).toContain('/app?view=email-sender');

    const wizardRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.email.sender.2',
      senderJid: jid,
      senderPhoneNumber: `+${phone}`,
      pushName: 'EmailTester',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'Setup SMTP Here',
      interactiveId: 'NAV_EMAIL_SMTP',
    });
    expect(wizardRes.responseText).toContain('SMTP Setup');

    const saveWaRes = await app.orchestratorService.handleIncomingWhatsAppMessage({
      externalMessageId: 'wamid.email.sender.3',
      senderJid: jid,
      senderPhoneNumber: `+${phone}`,
      pushName: 'EmailTester',
      timestamp: new Date(),
      messageType: 'TEXT',
      textContent: 'smtp.zoho.com | 465 | me@myagency.co.za | SecretPass123',
    });
    expect(saveWaRes.responseText).toContain('Connected & Verified');
    expect(saveWaRes.responseText).toContain('me@myagency.co.za');

    await clientEmailSenderService.disconnect({ userUid: `wa_${phone}` });
  });
});
