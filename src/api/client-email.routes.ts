import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  clientEmailSenderService,
  getGoogleOAuthConfig,
  getMicrosoftOAuthConfig,
  signOAuthState,
  verifyOAuthState,
} from '../tools/client-email-sender.service';
import { sendMail } from '../tools/email.service';
import { getPublicWebBaseUrl } from '../channels/whatsapp/whatsapp-auth.service';

function getApiBaseUrlFromRequest(request: FastifyRequest): string {
  const configured = (
    process.env.API_PUBLIC_BASE_URL ||
    process.env.VAPI_PUBLIC_BASE_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  if (configured) return configured;
  const proto =
    (request.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() ||
    request.protocol ||
    'https';
  const host =
    (request.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() ||
    request.headers.host ||
    'localhost:3000';
  return `${proto}://${host}`;
}

function renderOAuthResultHtml(params: {
  ok: boolean;
  title: string;
  message: string;
  returnUrl?: string;
}): string {
  const safeRedirect = params.returnUrl && /^https?:\/\//i.test(params.returnUrl)
    ? params.returnUrl
    : `${getPublicWebBaseUrl()}/app?view=email-sender&email_connected=${params.ok ? '1' : '0'}`;
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${params.title}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0b0f19; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; }
    .card { max-width: 440px; width: 100%; background: #111827; border: 1px solid #1f2937; border-radius: 14px; padding: 28px; text-align: center; }
    h1 { font-size: 20px; margin: 0 0 10px; color: ${params.ok ? '#34d399' : '#f87171'}; }
    p { font-size: 14px; color: #cbd5e1; line-height: 1.5; margin: 0 0 20px; }
    a { display: inline-block; background: #2563eb; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-weight: 600; font-size: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${params.title}</h1>
    <p>${params.message}</p>
    <a href="${safeRedirect}">Return to Nexora AI</a>
  </div>
  <script>setTimeout(function(){ window.location.href = ${JSON.stringify(safeRedirect)}; }, 1800);</script>
</body>
</html>`;
}

export function registerClientEmailRoutes(app: FastifyInstance): void {
  // 1. Get current client email sender status
  app.get('/api/v1/email-sender/config', async (request, reply) => {
    const q = z
      .object({
        userUid: z.string().optional(),
        customerId: z.string().optional(),
      })
      .parse(request.query ?? {});
    if (!q.userUid && !q.customerId) {
      return reply.status(400).send({
        ok: false,
        error: 'userUid or customerId is required',
      });
    }
    const cfg = await clientEmailSenderService.getPublicConfig({
      userUid: q.userUid,
      customerId: q.customerId,
    });
    return { ok: true, data: cfg };
  });

  // 2. Save & verify Custom SMTP credentials
  app.post('/api/v1/email-sender/smtp', async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        customerId: z.string().optional(),
        email: z.string().email(),
        displayName: z.string().optional(),
        smtpHost: z.string().min(3),
        smtpPort: z.coerce.number().int().min(1).max(65535).default(465),
        smtpSecure: z.boolean().optional(),
        smtpUser: z.string().min(1),
        smtpPass: z.string().min(1),
        verifyConnection: z.boolean().optional().default(true),
      })
      .parse(request.body ?? {});

    try {
      await clientEmailSenderService.saveCustomSmtp(body);
      const cfg = await clientEmailSenderService.getPublicConfig({
        userUid: body.userUid,
        customerId: body.customerId,
      });
      return { ok: true, data: cfg };
    } catch (err: any) {
      return reply.status(400).send({
        ok: false,
        error: err?.message || 'Could not verify SMTP credentials. Check host, port, username, and password/app-password.',
      });
    }
  });

  // 3. Send a test email from the client's connected email
  app.post('/api/v1/email-sender/test', async (request, reply) => {
    const body = z
      .object({
        userUid: z.string().min(1),
        customerId: z.string().optional(),
        to: z.string().email().optional(),
      })
      .parse(request.body ?? {});

    const cfg = await clientEmailSenderService.getPublicConfig({
      userUid: body.userUid,
      customerId: body.customerId,
    });
    if (!cfg.connected || !cfg.email) {
      return reply.status(400).send({
        ok: false,
        error: 'No connected client email sender found for this account.',
      });
    }

    const recipient = body.to || cfg.email;
    try {
      const res = await sendMail({
        to: recipient,
        subject: 'Nexora AI — Your Custom Email Sender is Active',
        html: `<div style="font-family:Montserrat,Arial,sans-serif;font-size:14px;line-height:1.6;color:#0f172a;">
          <p>Hi${cfg.displayName ? ` ${cfg.displayName}` : ''},</p>
          <p>This is a live test email sent directly from your connected address <strong>${cfg.email}</strong> (${cfg.provider}) via Nexora AI.</p>
          <p>Your autonomous applications and outreach will now be delivered from your own email address.</p>
        </div>`,
        senderUserUid: body.userUid,
        senderCustomerId: body.customerId,
        fromName: cfg.displayName,
      });
      return { ok: true, data: { sentTo: res.to, fromEmail: cfg.email, messageId: res.messageId } };
    } catch (err: any) {
      return reply.status(400).send({
        ok: false,
        error: err?.message || 'Failed to send test email via your connected sender.',
      });
    }
  });

  // 4. Disconnect client email sender
  app.delete('/api/v1/email-sender/config', async (request, reply) => {
    const q = z
      .object({
        userUid: z.string().optional(),
        customerId: z.string().optional(),
      })
      .parse(request.query ?? {});
    if (!q.userUid && !q.customerId) {
      return reply.status(400).send({ ok: false, error: 'userUid or customerId is required' });
    }
    const removed = await clientEmailSenderService.disconnect({
      userUid: q.userUid,
      customerId: q.customerId,
    });
    return { ok: true, removed };
  });

  // 5. Google / Gmail OAuth2 Start
  app.get('/api/v1/email-sender/oauth/google/start', async (request, reply) => {
    const q = z
      .object({
        userUid: z.string().min(1),
        customerId: z.string().optional(),
        returnUrl: z.string().optional(),
      })
      .parse(request.query ?? {});

    const cfg = getGoogleOAuthConfig();
    if (!cfg) {
      return reply.status(501).send({
        ok: false,
        error: 'Google OAuth (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET) is not configured on the server. Use Custom SMTP with a Gmail App Password instead.',
      });
    }

    const redirectUri = `${getApiBaseUrlFromRequest(request)}/api/v1/email-sender/oauth/google/callback`;
    const state = signOAuthState({
      userUid: q.userUid,
      customerId: q.customerId,
      provider: 'google',
      returnUrl: q.returnUrl,
    });

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile');
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('state', state);

    return reply.redirect(authUrl.toString());
  });

  // 6. Google / Gmail OAuth2 Callback
  app.get('/api/v1/email-sender/oauth/google/callback', async (request: FastifyRequest, reply: FastifyReply) => {
    const q = (request.query ?? {}) as Record<string, string | undefined>;
    const state = verifyOAuthState(q.state || '');
    if (!state || state.provider !== 'google') {
      return reply.type('text/html').status(400).send(
        renderOAuthResultHtml({
          ok: false,
          title: 'Invalid OAuth Session',
          message: 'Your Google authorization link expired or was invalid. Please try connecting again.',
        }),
      );
    }

    if (q.error || !q.code) {
      return reply.type('text/html').status(400).send(
        renderOAuthResultHtml({
          ok: false,
          title: 'Gmail Connection Cancelled',
          message: q.error || 'Authorization was cancelled before completing.',
          returnUrl: state.returnUrl,
        }),
      );
    }

    const cfg = getGoogleOAuthConfig();
    if (!cfg) {
      return reply.type('text/html').status(500).send(
        renderOAuthResultHtml({
          ok: false,
          title: 'Server OAuth Not Configured',
          message: 'Google OAuth credentials are missing on the server.',
          returnUrl: state.returnUrl,
        }),
      );
    }

    try {
      const redirectUri = `${getApiBaseUrlFromRequest(request)}/api/v1/email-sender/oauth/google/callback`;
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: q.code,
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
        signal: AbortSignal.timeout(10000),
      });
      const tokenData = (await tokenRes.json()) as any;
      if (!tokenRes.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
      }

      const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
        signal: AbortSignal.timeout(8000),
      });
      const userData = (await userRes.json()) as any;
      const email = String(userData?.email || '').trim();
      if (!email) throw new Error('Could not read Gmail address from Google userinfo');

      await clientEmailSenderService.saveOAuthTokens({
        userUid: state.userUid,
        customerId: state.customerId,
        provider: 'GMAIL_OAUTH',
        email,
        displayName: userData?.name ? String(userData.name) : undefined,
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        expiresInSeconds: Number(tokenData.expires_in || 3600),
      });

      return reply.type('text/html').send(
        renderOAuthResultHtml({
          ok: true,
          title: 'Gmail Connected!',
          message: `Nexora AI will now send your applications and outreach from ${email}.`,
          returnUrl: state.returnUrl,
        }),
      );
    } catch (err: any) {
      return reply.type('text/html').status(500).send(
        renderOAuthResultHtml({
          ok: false,
          title: 'Gmail Connection Failed',
          message: err?.message || 'Could not complete Gmail OAuth.',
          returnUrl: state.returnUrl,
        }),
      );
    }
  });

  // 7. Microsoft / Outlook OAuth2 Start
  app.get('/api/v1/email-sender/oauth/microsoft/start', async (request, reply) => {
    const q = z
      .object({
        userUid: z.string().min(1),
        customerId: z.string().optional(),
        returnUrl: z.string().optional(),
      })
      .parse(request.query ?? {});

    const cfg = getMicrosoftOAuthConfig();
    if (!cfg) {
      return reply.status(501).send({
        ok: false,
        error: 'Microsoft OAuth (MICROSOFT_OAUTH_CLIENT_ID / MICROSOFT_OAUTH_CLIENT_SECRET) is not configured on the server. Use Custom SMTP instead.',
      });
    }

    const redirectUri = `${getApiBaseUrlFromRequest(request)}/api/v1/email-sender/oauth/microsoft/callback`;
    const state = signOAuthState({
      userUid: q.userUid,
      customerId: q.customerId,
      provider: 'microsoft',
      returnUrl: q.returnUrl,
    });

    const authUrl = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'offline_access Mail.Send User.Read');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('state', state);

    return reply.redirect(authUrl.toString());
  });

  // 8. Microsoft / Outlook OAuth2 Callback
  app.get('/api/v1/email-sender/oauth/microsoft/callback', async (request: FastifyRequest, reply: FastifyReply) => {
    const q = (request.query ?? {}) as Record<string, string | undefined>;
    const state = verifyOAuthState(q.state || '');
    if (!state || state.provider !== 'microsoft') {
      return reply.type('text/html').status(400).send(
        renderOAuthResultHtml({
          ok: false,
          title: 'Invalid OAuth Session',
          message: 'Your Microsoft authorization link expired or was invalid. Please try connecting again.',
        }),
      );
    }

    if (q.error || !q.code) {
      return reply.type('text/html').status(400).send(
        renderOAuthResultHtml({
          ok: false,
          title: 'Outlook Connection Cancelled',
          message: q.error_description || q.error || 'Authorization was cancelled before completing.',
          returnUrl: state.returnUrl,
        }),
      );
    }

    const cfg = getMicrosoftOAuthConfig();
    if (!cfg) {
      return reply.type('text/html').status(500).send(
        renderOAuthResultHtml({
          ok: false,
          title: 'Server OAuth Not Configured',
          message: 'Microsoft OAuth credentials are missing on the server.',
          returnUrl: state.returnUrl,
        }),
      );
    }

    try {
      const redirectUri = `${getApiBaseUrlFromRequest(request)}/api/v1/email-sender/oauth/microsoft/callback`;
      const tokenRes = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          code: q.code,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          scope: 'offline_access Mail.Send User.Read',
        }),
        signal: AbortSignal.timeout(10000),
      });
      const tokenData = (await tokenRes.json()) as any;
      if (!tokenRes.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
      }

      const meRes = await fetch('https://graph.microsoft.com/v1.0/me', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
        signal: AbortSignal.timeout(8000),
      });
      const meData = (await meRes.json()) as any;
      const email = String(meData?.mail || meData?.userPrincipalName || '').trim();
      if (!email) throw new Error('Could not read Outlook email address from Microsoft Graph');

      await clientEmailSenderService.saveOAuthTokens({
        userUid: state.userUid,
        customerId: state.customerId,
        provider: 'OUTLOOK_OAUTH',
        email,
        displayName: meData?.displayName ? String(meData.displayName) : undefined,
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        expiresInSeconds: Number(tokenData.expires_in || 3600),
      });

      return reply.type('text/html').send(
        renderOAuthResultHtml({
          ok: true,
          title: 'Outlook Connected!',
          message: `Nexora AI will now send your applications and outreach from ${email}.`,
          returnUrl: state.returnUrl,
        }),
      );
    } catch (err: any) {
      return reply.type('text/html').status(500).send(
        renderOAuthResultHtml({
          ok: false,
          title: 'Outlook Connection Failed',
          message: err?.message || 'Could not complete Outlook OAuth.',
          returnUrl: state.returnUrl,
        }),
      );
    }
  });
}
