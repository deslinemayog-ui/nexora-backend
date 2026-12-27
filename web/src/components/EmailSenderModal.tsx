import React, { useEffect, useState } from 'react';
import { CheckCircle2, Mail, Send, ShieldCheck, Trash2, X } from 'lucide-react';

interface EmailSenderConfig {
  connected: boolean;
  provider?: 'CUSTOM_SMTP' | 'GMAIL_OAUTH' | 'OUTLOOK_OAUTH';
  email?: string;
  displayName?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  verified?: boolean;
  updatedAt?: string;
  oauthCapabilities?: {
    google: boolean;
    microsoft: boolean;
  };
}

interface EmailSenderModalProps {
  isOpen: boolean;
  onClose: () => void;
  userUid?: string | null;
  userEmail?: string | null;
  userName?: string | null;
  apiBaseUrl?: string;
}

const SMTP_PRESETS: Array<{ label: string; host: string; port: number; secure: boolean }> = [
  { label: 'Zoho Mail', host: 'smtp.zoho.com', port: 465, secure: true },
  { label: 'Gmail (App Password)', host: 'smtp.gmail.com', port: 465, secure: true },
  { label: 'Outlook / M365', host: 'smtp.office365.com', port: 587, secure: false },
  { label: 'Custom / cPanel', host: '', port: 465, secure: true },
];

export const EmailSenderModal: React.FC<EmailSenderModalProps> = ({
  isOpen,
  onClose,
  userUid,
  userEmail,
  userName,
  apiBaseUrl = '',
}) => {
  const [config, setConfig] = useState<EmailSenderConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [email, setEmail] = useState(userEmail || '');
  const [displayName, setDisplayName] = useState(userName || '');
  const [smtpHost, setSmtpHost] = useState('smtp.zoho.com');
  const [smtpPort, setSmtpPort] = useState('465');
  const [smtpSecure, setSmtpSecure] = useState(true);
  const [smtpUser, setSmtpUser] = useState(userEmail || '');
  const [smtpPass, setSmtpPass] = useState('');

  const apiFetch = (path: string, init?: RequestInit) => {
    const url = apiBaseUrl ? `${apiBaseUrl.replace(/\/+$/, '')}${path}` : path;
    return fetch(url, init);
  };

  const loadConfig = async () => {
    if (!userUid) return;
    setLoading(true);
    try {
      const res = await apiFetch(`/api/v1/email-sender/config?userUid=${encodeURIComponent(userUid)}`);
      const json = await res.json();
      if (json?.ok && json.data) {
        setConfig(json.data);
        if (json.data.email) setEmail(json.data.email);
        if (json.data.displayName) setDisplayName(json.data.displayName);
        if (json.data.smtpHost) setSmtpHost(json.data.smtpHost);
        if (json.data.smtpPort) setSmtpPort(String(json.data.smtpPort));
        if (typeof json.data.smtpSecure === 'boolean') setSmtpSecure(json.data.smtpSecure);
        if (json.data.smtpUser) setSmtpUser(json.data.smtpUser);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && userUid) {
      setFeedback(null);
      void loadConfig();
    }
  }, [isOpen, userUid]);

  if (!isOpen) return null;

  const handleSaveSmtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userUid) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/v1/email-sender/smtp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid,
          email: email.trim(),
          displayName: displayName.trim() || undefined,
          smtpHost: smtpHost.trim(),
          smtpPort: Number(smtpPort) || 465,
          smtpSecure,
          smtpUser: (smtpUser || email).trim(),
          smtpPass,
          verifyConnection: true,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Could not verify SMTP credentials.');
      }
      setConfig(json.data);
      setSmtpPass('');
      setFeedback({ type: 'ok', text: `Verified and connected ${json.data.email}!` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Failed to save SMTP settings.' });
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    if (!userUid) return;
    setTesting(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/v1/email-sender/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userUid }),
      });
      const json = await res.json();
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Test email failed.');
      }
      setFeedback({
        type: 'ok',
        text: `Test email sent from ${json.data.fromEmail} to ${json.data.sentTo}.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Failed to send test email.' });
    } finally {
      setTesting(false);
    }
  };

  const handleDisconnect = async () => {
    if (!userUid) return;
    setSaving(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/v1/email-sender/config?userUid=${encodeURIComponent(userUid)}`, {
        method: 'DELETE',
      });
      setConfig((prev) => ({
        connected: false,
        oauthCapabilities: prev?.oauthCapabilities,
      }));
      setFeedback({ type: 'ok', text: 'Disconnected. Nexora will use the default platform sender.' });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Failed to disconnect.' });
    } finally {
      setSaving(false);
    }
  };

  const startOAuth = (provider: 'google' | 'microsoft') => {
    if (!userUid) return;
    const returnUrl = `${window.location.origin}/app?view=email-sender`;
    const base = apiBaseUrl ? apiBaseUrl.replace(/\/+$/, '') : '';
    window.location.href = `${base}/api/v1/email-sender/oauth/${provider}/start?userUid=${encodeURIComponent(userUid)}&returnUrl=${encodeURIComponent(returnUrl)}`;
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(2, 6, 23, 0.78)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '540px',
          maxHeight: '90vh',
          overflowY: 'auto',
          background: '#0f172a',
          border: '1px solid #1e293b',
          borderRadius: '14px',
          padding: '22px',
          color: '#f8fafc',
        }}
      >
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <Mail className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-bold text-white m-0">Send From Your Own Email</h2>
              <p className="text-xs text-slate-400 m-0">
                Use your Gmail, Outlook, or business SMTP for applications &amp; outreach
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {!userUid ? (
          <div className="p-4 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300">
            Please sign in to connect your personal or business email sender.
          </div>
        ) : (
          <>
            <div
              className="p-3.5 rounded-xl mb-4"
              style={{
                background: config?.connected ? 'rgba(16, 185, 129, 0.1)' : '#111827',
                border: `1px solid ${config?.connected ? 'rgba(16, 185, 129, 0.35)' : '#1f2937'}`,
              }}
            >
              {loading ? (
                <div className="text-xs text-slate-400">Checking email sender status...</div>
              ) : config?.connected ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-emerald-300">
                        Sending from: {config.email}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Provider: {config.provider} · AES-256-GCM Encrypted
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSendTest}
                      disabled={testing}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white"
                      style={{ border: 'none', cursor: 'pointer' }}
                    >
                      <Send className="w-3 h-3 inline mr-1" />
                      {testing ? 'Sending...' : 'Test'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnect}
                      disabled={saving}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40"
                      style={{ cursor: 'pointer' }}
                    >
                      <Trash2 className="w-3 h-3 inline mr-1" />
                      Disconnect
                    </button>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-300">
                  <strong>Currently using:</strong> Nexora Default Sender. Connect your own inbox below so recipients see your real address.
                </div>
              )}
            </div>

            {feedback && (
              <div
                className="p-3 rounded-lg text-xs mb-4"
                style={{
                  background: feedback.type === 'ok' ? 'rgba(16,185,129,0.12)' : 'rgba(244,63,94,0.12)',
                  border: `1px solid ${feedback.type === 'ok' ? 'rgba(16,185,129,0.4)' : 'rgba(244,63,94,0.4)'}`,
                  color: feedback.type === 'ok' ? '#6ee7b7' : '#fda4af',
                }}
              >
                {feedback.text}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 mb-4">
              <button
                type="button"
                onClick={() => startOAuth('google')}
                disabled={!config?.oauthCapabilities?.google}
                className="py-2.5 px-3 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 disabled:opacity-45"
                style={{ cursor: config?.oauthCapabilities?.google ? 'pointer' : 'not-allowed' }}
                title={
                  config?.oauthCapabilities?.google
                    ? 'Connect Gmail with 1 click'
                    : 'Set GOOGLE_OAUTH_CLIENT_ID on server or use Custom SMTP below'
                }
              >
                Connect Gmail (OAuth)
              </button>
              <button
                type="button"
                onClick={() => startOAuth('microsoft')}
                disabled={!config?.oauthCapabilities?.microsoft}
                className="py-2.5 px-3 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 disabled:opacity-45"
                style={{ cursor: config?.oauthCapabilities?.microsoft ? 'pointer' : 'not-allowed' }}
                title={
                  config?.oauthCapabilities?.microsoft
                    ? 'Connect Outlook / Microsoft 365 with 1 click'
                    : 'Set MICROSOFT_OAUTH_CLIENT_ID on server or use Custom SMTP below'
                }
              >
                Connect Outlook (OAuth)
              </button>
            </div>

            <form onSubmit={handleSaveSmtp} className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
                  Custom SMTP (Zoho, Gmail App Password, cPanel)
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {SMTP_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      if (p.host) setSmtpHost(p.host);
                      setSmtpPort(String(p.port));
                      setSmtpSecure(p.secure);
                    }}
                    className="px-2 py-1 rounded text-[11px] bg-slate-800 text-slate-300 border border-slate-700"
                    style={{ cursor: 'pointer' }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Your Email Address *</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (!smtpUser || smtpUser === email) setSmtpUser(e.target.value);
                    }}
                    placeholder="you@company.com"
                    className="w-full px-3 py-2 rounded-lg text-xs bg-slate-900 border border-slate-700 text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Sender Display Name</label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Lameck Ndhlovu"
                    className="w-full px-3 py-2 rounded-lg text-xs bg-slate-900 border border-slate-700 text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="col-span-2">
                  <label className="block text-[11px] text-slate-400 mb-1">SMTP Host *</label>
                  <input
                    type="text"
                    required
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.zoho.com"
                    className="w-full px-3 py-2 rounded-lg text-xs bg-slate-900 border border-slate-700 text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Port *</label>
                  <input
                    type="number"
                    required
                    value={smtpPort}
                    onChange={(e) => {
                      setSmtpPort(e.target.value);
                      setSmtpSecure(e.target.value === '465');
                    }}
                    className="w-full px-3 py-2 rounded-lg text-xs bg-slate-900 border border-slate-700 text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">SMTP Username *</label>
                  <input
                    type="text"
                    required
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                    placeholder="you@company.com"
                    className="w-full px-3 py-2 rounded-lg text-xs bg-slate-900 border border-slate-700 text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Password / App Password *</label>
                  <input
                    type="password"
                    required
                    value={smtpPass}
                    onChange={(e) => setSmtpPass(e.target.value)}
                    placeholder="••••••••••••••••"
                    className="w-full px-3 py-2 rounded-lg text-xs bg-slate-900 border border-slate-700 text-white"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="w-full py-2.5 rounded-lg text-xs font-bold bg-cyan-600 hover:bg-cyan-500 text-white"
                style={{ border: 'none', cursor: 'pointer' }}
              >
                {saving ? 'Verifying & Encrypting...' : 'Verify & Save My Email Sender'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
};
