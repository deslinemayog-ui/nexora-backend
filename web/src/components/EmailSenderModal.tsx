import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  Lock,
  Mail,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';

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
  onRequestSignIn?: () => void;
  userUid?: string | null;
  userEmail?: string | null;
  userName?: string | null;
  apiBaseUrl?: string;
}

const SMTP_PRESETS: Array<{ label: string; host: string; port: number; secure: boolean }> = [
  { label: 'Zoho Mail', host: 'smtp.zoho.com', port: 465, secure: true },
  { label: 'Gmail App Pass', host: 'smtp.gmail.com', port: 465, secure: true },
  { label: 'Outlook / M365', host: 'smtp.office365.com', port: 587, secure: false },
  { label: 'Custom / cPanel', host: '', port: 465, secure: true },
];

const GoogleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0 }}>
    <path
      fill="#EA4335"
      d="M12 10.2v3.9h5.4c-.2 1.3-1.5 3.9-5.4 3.9-3.2 0-5.9-2.7-5.9-6s2.7-6 5.9-6c1.8 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.5 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.8 9.1-9.2 0-.6-.1-1.1-.2-1.6H12z"
    />
  </svg>
);

const MicrosoftIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0 }}>
    <rect x="2" y="2" width="9" height="9" fill="#F25022" rx="1" />
    <rect x="13" y="2" width="9" height="9" fill="#7FBA00" rx="1" />
    <rect x="2" y="13" width="9" height="9" fill="#00A4EF" rx="1" />
    <rect x="13" y="13" width="9" height="9" fill="#FFB900" rx="1" />
  </svg>
);

export const EmailSenderModal: React.FC<EmailSenderModalProps> = ({
  isOpen,
  onClose,
  onRequestSignIn,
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
  const [activeTab, setActiveTab] = useState<'oauth' | 'smtp'>('oauth');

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
        if (json.data.provider === 'CUSTOM_SMTP') setActiveTab('smtp');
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

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '10px 12px',
    borderRadius: '10px',
    fontSize: '13px',
    background: '#090f1d',
    border: '1px solid #263248',
    color: '#f8fafc',
    outline: 'none',
    boxSizing: 'border-box',
  };

  const labelStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '11.5px',
    fontWeight: 600,
    color: '#94a3b8',
    marginBottom: '6px',
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(2, 6, 23, 0.8)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '580px',
          maxHeight: '90vh',
          overflowY: 'auto',
          background: '#0f172a',
          border: '1px solid #1e293b',
          borderRadius: '18px',
          boxShadow: '0 24px 60px rgba(0,0,0,0.55)',
          color: '#f8fafc',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '14px',
            padding: '20px 24px',
            borderBottom: '1px solid #1e293b',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '40px',
                height: '40px',
                borderRadius: '12px',
                background: 'rgba(16, 185, 129, 0.14)',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Mail className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <h2 style={{ fontSize: '16px', fontWeight: 700, color: '#fff', margin: 0 }}>
                Send From Your Own Email
              </h2>
              <p style={{ fontSize: '12px', color: '#94a3b8', margin: '3px 0 0' }}>
                Connect Gmail, Outlook, or your business SMTP for applications &amp; outreach
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            style={{
              width: '34px',
              height: '34px',
              borderRadius: '10px',
              background: '#1e293b',
              border: '1px solid #334155',
              color: '#cbd5e1',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div style={{ padding: '22px 24px', display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {!userUid ? (
            <div
              style={{
                padding: '20px',
                borderRadius: '12px',
                background: '#111827',
                border: '1px solid #1f2937',
                fontSize: '13px',
                color: '#cbd5e1',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <span>Please sign in to connect your Gmail, Outlook, or business SMTP email sender.</span>
              {onRequestSignIn && (
                <button
                  type="button"
                  onClick={onRequestSignIn}
                  style={{
                    alignSelf: 'flex-start',
                    padding: '9px 16px',
                    borderRadius: '9px',
                    fontSize: '12.5px',
                    fontWeight: 700,
                    background: 'linear-gradient(135deg, #0891b2, #059669)',
                    color: '#fff',
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  Sign In to Set Up Email
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Current Status Card */}
              <div
                style={{
                  padding: '16px 18px',
                  borderRadius: '14px',
                  background: config?.connected ? 'rgba(16, 185, 129, 0.08)' : '#131c2e',
                  border: `1px solid ${config?.connected ? 'rgba(16, 185, 129, 0.35)' : '#233046'}`,
                }}
              >
                {loading ? (
                  <div style={{ fontSize: '12.5px', color: '#94a3b8' }}>
                    Checking email sender status...
                  </div>
                ) : config?.connected ? (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <CheckCircle2 className="w-5 h-5 text-emerald-400" style={{ flexShrink: 0 }} />
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 700, color: '#6ee7b7' }}>
                          Sending from: {config.email}
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#94a3b8', marginTop: '2px' }}>
                          {config.provider} · AES-256-GCM Encrypted
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={handleSendTest}
                        disabled={testing}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '8px 13px',
                          borderRadius: '9px',
                          fontSize: '12px',
                          fontWeight: 600,
                          background: '#059669',
                          color: '#fff',
                          border: 'none',
                          cursor: 'pointer',
                        }}
                      >
                        <Send className="w-3.5 h-3.5" />
                        {testing ? 'Sending...' : 'Send Test'}
                      </button>
                      <button
                        type="button"
                        onClick={handleDisconnect}
                        disabled={saving}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '8px 13px',
                          borderRadius: '9px',
                          fontSize: '12px',
                          fontWeight: 600,
                          background: 'rgba(244, 63, 94, 0.14)',
                          color: '#fda4af',
                          border: '1px solid rgba(244, 63, 94, 0.35)',
                          cursor: 'pointer',
                        }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Disconnect
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '12.5px', color: '#cbd5e1' }}>
                    <Sparkles className="w-4 h-4 text-sky-400" style={{ flexShrink: 0 }} />
                    <span>
                      <strong>Current sender:</strong> Nexora Platform Default. Connect your inbox below so recipients see your real email.
                    </span>
                  </div>
                )}
              </div>

              {feedback && (
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: '10px',
                    fontSize: '12.5px',
                    background: feedback.type === 'ok' ? 'rgba(16,185,129,0.12)' : 'rgba(244,63,94,0.12)',
                    border: `1px solid ${feedback.type === 'ok' ? 'rgba(16,185,129,0.4)' : 'rgba(244,63,94,0.4)'}`,
                    color: feedback.type === 'ok' ? '#6ee7b7' : '#fda4af',
                  }}
                >
                  {feedback.text}
                </div>
              )}

              {/* Method Switcher Tabs */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '8px',
                  padding: '5px',
                  borderRadius: '12px',
                  background: '#090f1d',
                  border: '1px solid #1e293b',
                }}
              >
                <button
                  type="button"
                  onClick={() => setActiveTab('oauth')}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    padding: '10px 12px',
                    borderRadius: '9px',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    border: 'none',
                    cursor: 'pointer',
                    background: activeTab === 'oauth' ? '#1e293b' : 'transparent',
                    color: activeTab === 'oauth' ? '#fff' : '#94a3b8',
                  }}
                >
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  1-Click OAuth
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('smtp')}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    padding: '10px 12px',
                    borderRadius: '9px',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    border: 'none',
                    cursor: 'pointer',
                    background: activeTab === 'smtp' ? '#1e293b' : 'transparent',
                    color: activeTab === 'smtp' ? '#fff' : '#94a3b8',
                  }}
                >
                  <Server className="w-4 h-4 text-cyan-400" />
                  Custom SMTP
                </button>
              </div>

              {activeTab === 'oauth' ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <button
                    type="button"
                    onClick={() => startOAuth('google')}
                    disabled={!config?.oauthCapabilities?.google}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: '8px',
                      padding: '16px',
                      borderRadius: '14px',
                      background: '#131c2e',
                      border: '1px solid #263248',
                      color: '#fff',
                      textAlign: 'left',
                      opacity: config?.oauthCapabilities?.google ? 1 : 0.5,
                      cursor: config?.oauthCapabilities?.google ? 'pointer' : 'not-allowed',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '9px', fontSize: '13.5px', fontWeight: 700 }}>
                      <GoogleIcon />
                      <span>Connect Gmail</span>
                    </div>
                    <span style={{ fontSize: '11.5px', color: '#94a3b8', lineHeight: 1.4 }}>
                      Send directly from your Google / Workspace inbox
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => startOAuth('microsoft')}
                    disabled={!config?.oauthCapabilities?.microsoft}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: '8px',
                      padding: '16px',
                      borderRadius: '14px',
                      background: '#131c2e',
                      border: '1px solid #263248',
                      color: '#fff',
                      textAlign: 'left',
                      opacity: config?.oauthCapabilities?.microsoft ? 1 : 0.5,
                      cursor: config?.oauthCapabilities?.microsoft ? 'pointer' : 'not-allowed',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '9px', fontSize: '13.5px', fontWeight: 700 }}>
                      <MicrosoftIcon />
                      <span>Connect Outlook</span>
                    </div>
                    <span style={{ fontSize: '11.5px', color: '#94a3b8', lineHeight: 1.4 }}>
                      Send via Outlook.com or Microsoft 365
                    </span>
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSaveSmtp} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  {/* Presets */}
                  <div>
                    <div style={{ ...labelStyle, marginBottom: '8px' }}>
                      <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Quick Provider Presets</span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      {SMTP_PRESETS.map((p) => {
                        const active = p.host && smtpHost === p.host;
                        return (
                          <button
                            key={p.label}
                            type="button"
                            onClick={() => {
                              if (p.host) setSmtpHost(p.host);
                              setSmtpPort(String(p.port));
                              setSmtpSecure(p.secure);
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '7px 12px',
                              borderRadius: '8px',
                              fontSize: '11.5px',
                              fontWeight: 600,
                              background: active ? 'rgba(6, 182, 212, 0.16)' : '#131c2e',
                              border: `1px solid ${active ? '#06b6d4' : '#263248'}`,
                              color: active ? '#67e8f9' : '#cbd5e1',
                              cursor: 'pointer',
                            }}
                          >
                            <Server className="w-3 h-3" />
                            {p.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Email + Display Name */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    <div>
                      <label style={labelStyle}>
                        <Mail className="w-3.5 h-3.5 text-slate-400" />
                        <span>Email Address *</span>
                      </label>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          if (!smtpUser || smtpUser === email) setSmtpUser(e.target.value);
                        }}
                        placeholder="you@company.com"
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={labelStyle}>
                        <User className="w-3.5 h-3.5 text-slate-400" />
                        <span>Display Name</span>
                      </label>
                      <input
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Lameck Ndhlovu"
                        style={inputStyle}
                      />
                    </div>
                  </div>

                  {/* Host + Port */}
                  <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '12px' }}>
                    <div>
                      <label style={labelStyle}>
                        <Server className="w-3.5 h-3.5 text-slate-400" />
                        <span>SMTP Host *</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={smtpHost}
                        onChange={(e) => setSmtpHost(e.target.value)}
                        placeholder="smtp.zoho.com"
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={labelStyle}>
                        <Lock className="w-3.5 h-3.5 text-slate-400" />
                        <span>Port *</span>
                      </label>
                      <input
                        type="number"
                        required
                        value={smtpPort}
                        onChange={(e) => {
                          setSmtpPort(e.target.value);
                          setSmtpSecure(e.target.value === '465');
                        }}
                        style={inputStyle}
                      />
                    </div>
                  </div>

                  {/* Username + Password */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    <div>
                      <label style={labelStyle}>
                        <User className="w-3.5 h-3.5 text-slate-400" />
                        <span>SMTP Username *</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={smtpUser}
                        onChange={(e) => setSmtpUser(e.target.value)}
                        placeholder="you@company.com"
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={labelStyle}>
                        <KeyRound className="w-3.5 h-3.5 text-slate-400" />
                        <span>App Password *</span>
                      </label>
                      <input
                        type="password"
                        required
                        value={smtpPass}
                        onChange={(e) => setSmtpPass(e.target.value)}
                        placeholder="••••••••••••••••"
                        style={inputStyle}
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={saving}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      width: '100%',
                      padding: '12px 16px',
                      marginTop: '4px',
                      borderRadius: '11px',
                      fontSize: '13px',
                      fontWeight: 700,
                      background: 'linear-gradient(135deg, #0891b2, #059669)',
                      color: '#fff',
                      border: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    <ShieldCheck className="w-4 h-4" />
                    {saving ? 'Verifying & Encrypting...' : 'Verify & Save Email Sender'}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
