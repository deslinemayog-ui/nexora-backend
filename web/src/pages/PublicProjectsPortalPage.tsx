import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Award,
  CheckCircle2,
  Eye,
  HeartHandshake,
  MapPin,
  Rocket,
  Search,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { NexoraLogo } from '../components/NexoraLogo';
import { InvestmentCommitteeSimulator } from '../components/InvestmentCommitteeSimulator';
import {
  loadUserCreditBalance,
  saveUserCreditBalanceCents,
  subscribeToAuthChanges,
} from '../firebase';
import type { User } from 'firebase/auth';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';

interface PublicProjectItem {
  id: string;
  slug: string;
  userUid?: string;
  companyName: string;
  tagline: string;
  industry: string;
  category: string;
  fundingStage: string;
  targetRaise: string;
  targetRaiseUsd: number;
  raisedUsd: number;
  pledgedUsd?: number;
  backerCount: number;
  founderName: string;
  location: string;
  acceptsDonations: boolean;
  totalViews: number;
  qaCount: number;
  icEvaluation?: { score: number; verdict: string };
}

interface PublicProjectsPortalPageProps {
  onNavigate: (to: string) => void;
}

const CATEGORIES = ['All', 'AI & SaaS', 'HealthTech', 'Climate & Energy', 'Fintech', 'EdTech', 'AgriTech', 'Social Impact'];

export const PublicProjectsPortalPage: React.FC<PublicProjectsPortalPageProps> = ({ onNavigate }) => {
  const [projects, setProjects] = useState<PublicProjectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState('All');
  const [search, setSearch] = useState('');
  const [studioProjectId, setStudioProjectId] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [walletBalanceDollars, setWalletBalanceDollars] = useState<string | null>(null);
  const currentUserUid = authUser?.uid || 'guest-founder';
  const [donateProject, setDonateProject] = useState<PublicProjectItem | null>(null);
  const [donateForm, setDonateForm] = useState({
    donorName: '',
    donorEmail: '',
    amountUsd: 25,
    supportType: 'DONATION' as 'DONATION' | 'ANGEL_PLEDGE' | 'GRANT',
    message: '',
  });
  const [donating, setDonating] = useState(false);
  const [donateReceipt, setDonateReceipt] = useState('');

  useEffect(() => {
    const unsub = subscribeToAuthChanges((u) => {
      setAuthUser(u);
      if (u) {
        setDonateForm((prev) => ({
          ...prev,
          donorName: prev.donorName || u.displayName || u.email?.split('@')[0] || '',
          donorEmail: prev.donorEmail || u.email || '',
        }));
        void loadUserCreditBalance(u.uid).then((bal) => {
          if (bal !== null) setWalletBalanceDollars(bal);
        });
      } else {
        setWalletBalanceDollars(null);
      }
    });
    return () => unsub();
  }, []);

  const redirectToLoginAndReturn = () => {
    try {
      sessionStorage.setItem(
        'nexora_auth_return_to',
        `${window.location.pathname}${window.location.search}`,
      );
    } catch {
      // ignore
    }
    onNavigate('/app?auth=1');
  };

  const fetchProjects = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (category !== 'All') qs.set('category', category);
      if (search.trim()) qs.set('search', search.trim());
      const res = await fetch(`${API_BASE}/api/v1/public/projects?${qs.toString()}`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        setProjects(json.data || []);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchProjects();
  }, [category]);

  const handleDonateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!donateProject) return;
    if (!authUser) {
      redirectToLoginAndReturn();
      return;
    }
    setDonating(true);
    setDonateReceipt('');
    try {
      const currentWalletCents =
        walletBalanceDollars !== null ? Math.round(Number(walletBalanceDollars) * 100) : undefined;
      const res = await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(donateProject.id)}/donate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          donorName: donateForm.donorName,
          donorEmail: donateForm.donorEmail,
          amountUsd: Number(donateForm.amountUsd) || 25,
          supportType: donateForm.supportType,
          message: donateForm.message || undefined,
          useWallet: true,
          userUid: authUser.uid,
          currentWalletCents,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        alert(json?.error || 'Could not process wallet donation.');
        return;
      }
      if (typeof json.data?.donorRemainingBalanceCents === 'number') {
        setWalletBalanceDollars(json.data.donorRemainingBalanceDollars);
        void saveUserCreditBalanceCents(authUser.uid, json.data.donorRemainingBalanceCents);
      }
      setProjects((prev) =>
        prev.map((p) =>
          p.id === donateProject.id
            ? {
                ...p,
                raisedUsd: json.data.updatedRaisedUsd ?? p.raisedUsd,
                pledgedUsd: json.data.updatedPledgedUsd ?? p.pledgedUsd,
                backerCount: json.data.updatedBackerCount ?? p.backerCount,
              }
            : p,
        ),
      );
      setDonateReceipt(
        `Confirmed! $${Number(donateForm.amountUsd).toLocaleString()} transferred from your Nexora wallet to ${donateProject.companyName}.`,
      );
    } finally {
      setDonating(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#05090e',
        color: '#f1f5f9',
        fontFamily: "'Montserrat', -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      {/* Header */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 40,
          backdropFilter: 'blur(16px)',
          background: 'rgba(5, 9, 14, 0.86)',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          padding: '13px 20px',
        }}
      >
        <div
          style={{
            maxWidth: '1240px',
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '14px',
            flexWrap: 'wrap',
          }}
        >
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/');
            }}
            style={{ textDecoration: 'none' }}
          >
            <NexoraLogo size="sm" showSubtitle={false} />
          </a>

          <nav style={{ display: 'flex', alignItems: 'center', gap: '16px', fontSize: '13px', fontWeight: 600, flexWrap: 'wrap' }}>
            <a
              href="/projects"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/projects');
              }}
              style={{ color: '#34d399', textDecoration: 'none', fontWeight: 800 }}
            >
              Projects &amp; AI Pitch Rooms
            </a>
            <a
              href="/vacancies"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/vacancies');
              }}
              style={{ color: '#cbd5e1', textDecoration: 'none' }}
            >
              Vacancies Portal
            </a>
            <button
              type="button"
              onClick={() => onNavigate('/app')}
              style={{
                padding: '8px 15px',
                borderRadius: '10px',
                background: 'linear-gradient(135deg, #10b981, #059669)',
                color: '#022c22',
                fontWeight: 800,
                fontSize: '12.5px',
                border: 'none',
                cursor: 'pointer',
              }}
            >
              Pitch Your Startup →
            </button>
          </nav>
        </div>
      </header>

      {/* Hero Banner */}
      <section style={{ maxWidth: '1240px', margin: '0 auto', padding: '44px 20px 24px' }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '7px',
            padding: '5px 12px',
            borderRadius: '999px',
            background: 'rgba(16,185,129,0.14)',
            border: '1px solid rgba(16,185,129,0.35)',
            color: '#6ee7b7',
            fontSize: '11px',
            fontWeight: 800,
            letterSpacing: '0.9px',
            textTransform: 'uppercase',
            marginBottom: '12px',
          }}
        >
          <Sparkles className="w-3.5 h-3.5" />
          Nexora Interactive AI Pitch Showcase &amp; Backing Portal
        </div>
        <h1
          style={{
            fontSize: 'clamp(28px, 4vw, 42px)',
            fontWeight: 900,
            letterSpacing: '-0.8px',
            margin: '0 0 10px',
            lineHeight: 1.15,
          }}
        >
          Discover Verified Ventures. Talk to Their AI Pitch Deck. Back the Future.
        </h1>
        <p style={{ fontSize: '15px', color: '#94a3b8', maxWidth: '720px', lineHeight: 1.6, margin: '0 0 24px' }}>
          Click any project to enter its living Interactive AI Pitch Room — ask the Founder Twin AI live diligence questions, sign a 1-click Mutual NDA to stress-test the financial sandbox, or donate &amp; back founders directly.
        </p>

        {/* Search + Category Filters */}
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '18px' }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void fetchProjects();
            }}
            style={{ flex: '1 1 280px', maxWidth: '420px', position: 'relative' }}
          >
            <Search
              className="w-4 h-4 text-slate-400"
              style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search startups, AI, HealthTech, Solar, founders..."
              style={{
                width: '100%',
                padding: '10px 14px 10px 36px',
                borderRadius: '11px',
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.12)',
                color: '#fff',
                fontSize: '13px',
                outline: 'none',
              }}
            />
          </form>
          <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap' }}>
            {CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                style={{
                  padding: '7px 13px',
                  borderRadius: '999px',
                  background: category === c ? '#10b981' : 'rgba(255,255,255,0.05)',
                  color: category === c ? '#022c22' : '#cbd5e1',
                  border: category === c ? 'none' : '1px solid rgba(255,255,255,0.1)',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {c}
              </button>
            ))}
          </div>
        </div>

        {/* Projects Grid */}
        {loading ? (
          <div style={{ padding: '60px 0', textAlign: 'center', color: '#94a3b8' }}>Loading live projects...</div>
        ) : projects.length === 0 ? (
          <div style={{ padding: '60px 20px', textAlign: 'center', color: '#94a3b8' }}>
            No matching projects found. Try selecting &ldquo;All&rdquo; categories.
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))',
              gap: '20px',
              marginTop: '10px',
            }}
          >
            {projects.map((p) => {
              const pct = Math.min(100, Math.round(((p.raisedUsd || 0) / Math.max(1, p.targetRaiseUsd)) * 100));
              return (
                <div
                  key={p.id}
                  style={{
                    borderRadius: '18px',
                    background: 'linear-gradient(155deg, rgba(15,23,42,0.95), rgba(11,18,32,0.95))',
                    border: '1px solid rgba(255,255,255,0.1)',
                    padding: '22px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: '16px',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                      <span
                        style={{
                          fontSize: '10.5px',
                          fontWeight: 800,
                          padding: '4px 10px',
                          borderRadius: '999px',
                          background: 'rgba(56,189,248,0.14)',
                          color: '#7dd3fc',
                          textTransform: 'uppercase',
                        }}
                      >
                        {p.category} • {p.fundingStage}
                      </span>
                      {p.icEvaluation && (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            fontSize: '10.5px',
                            fontWeight: 800,
                            color: '#6ee7b7',
                          }}
                        >
                          <Award className="w-3.5 h-3.5" />
                          Readiness {p.icEvaluation.score}/100
                        </span>
                      )}
                    </div>

                    <h2 style={{ fontSize: '20px', fontWeight: 800, margin: '0 0 6px', color: '#fff' }}>
                      {p.companyName}
                    </h2>
                    <p style={{ fontSize: '13px', color: '#cbd5e1', lineHeight: 1.55, margin: '0 0 12px' }}>
                      {p.tagline}
                    </p>

                    <div style={{ display: 'flex', gap: '12px', fontSize: '11.5px', color: '#94a3b8', flexWrap: 'wrap' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <Users className="w-3.5 h-3.5" /> {p.founderName}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <MapPin className="w-3.5 h-3.5" /> {p.location}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <Eye className="w-3.5 h-3.5" /> {p.totalViews || 1} views
                      </span>
                    </div>
                  </div>

                  {/* Funding Progress */}
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '5px', gap: '8px', flexWrap: 'wrap' }}>
                      <strong style={{ color: '#34d399' }}>
                        ${(p.raisedUsd || 0).toLocaleString()} raised
                        {(p.pledgedUsd || 0) > 0 && (
                          <span style={{ color: '#fbbf24', fontWeight: 700, marginLeft: '6px' }}>
                            (+${(p.pledgedUsd || 0).toLocaleString()} pledged)
                          </span>
                        )}
                      </strong>
                      <span style={{ color: '#94a3b8' }}>
                        of ${(p.targetRaiseUsd || 250000).toLocaleString()} ({pct}%)
                      </span>
                    </div>
                    <div style={{ height: '7px', borderRadius: '999px', background: 'rgba(255,255,255,0.08)', overflow: 'hidden', marginBottom: '12px' }}>
                      <div
                        style={{
                          width: `${pct > 0 ? Math.max(5, pct) : 0}%`,
                          height: '100%',
                          background: 'linear-gradient(90deg, #10b981, #38bdf8)',
                        }}
                      />
                    </div>

                    <div style={{ display: 'flex', gap: '8px', marginBottom: '8px' }}>
                      <button
                        type="button"
                        onClick={() => onNavigate(`/pitch-room/${p.slug}`)}
                        style={{
                          flex: 1,
                          padding: '10px 12px',
                          borderRadius: '10px',
                          background: 'linear-gradient(135deg, #6366f1, #4f46e5)',
                          color: '#fff',
                          fontWeight: 800,
                          fontSize: '12px',
                          border: 'none',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '6px',
                        }}
                      >
                        <Rocket className="w-3.5 h-3.5" />
                        Interactive AI Pitch
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!authUser) {
                            redirectToLoginAndReturn();
                            return;
                          }
                          setDonateReceipt('');
                          setDonateProject(p);
                        }}
                        style={{
                          padding: '10px 14px',
                          borderRadius: '10px',
                          background: 'rgba(16,185,129,0.16)',
                          border: '1px solid rgba(16,185,129,0.4)',
                          color: '#6ee7b7',
                          fontWeight: 800,
                          fontSize: '12px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                        }}
                      >
                        <HeartHandshake className="w-3.5 h-3.5" />
                        Back Project
                      </button>
                    </div>
                    {authUser?.uid && p.userUid && p.userUid === authUser.uid && (
                      <button
                        type="button"
                        onClick={() => setStudioProjectId(p.id)}
                        style={{
                          width: '100%',
                          padding: '8px 12px',
                          borderRadius: '10px',
                          background: 'rgba(139, 92, 246, 0.14)',
                          border: '1px solid rgba(167, 139, 250, 0.35)',
                          color: '#ddd6fe',
                          fontWeight: 700,
                          fontSize: '11.5px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '6px',
                        }}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Investor Readiness &amp; Pitch Studio
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Quick Donate Modal */}
      {donateProject && (
        <div
          onClick={() => setDonateProject(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            background: 'rgba(0,0,0,0.75)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleDonateSubmit}
            style={{
              width: '100%',
              maxWidth: '450px',
              background: '#0f172a',
              border: '1px solid rgba(16,185,129,0.4)',
              borderRadius: '18px',
              padding: '24px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 800, margin: 0 }}>
                Back / Donate to {donateProject.companyName}
              </h3>
              <button type="button" onClick={() => setDonateProject(null)} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            {donateReceipt ? (
              <div style={{ padding: '14px', borderRadius: '12px', background: 'rgba(16,185,129,0.14)', color: '#a7f3d0', fontSize: '13px' }}>
                <CheckCircle2 className="w-5 h-5 text-emerald-400 mb-2" />
                {donateReceipt}
              </div>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
                  {[25, 50, 100, 250].map((a) => (
                    <button
                      key={a}
                      type="button"
                      onClick={() => setDonateForm({ ...donateForm, amountUsd: a })}
                      style={{
                        padding: '8px',
                        borderRadius: '8px',
                        background: donateForm.amountUsd === a ? '#10b981' : 'rgba(255,255,255,0.07)',
                        color: donateForm.amountUsd === a ? '#022c22' : '#fff',
                        fontWeight: 800,
                        border: 'none',
                        cursor: 'pointer',
                      }}
                    >
                      ${a}
                    </button>
                  ))}
                </div>
                <input
                  required
                  placeholder="Your Name *"
                  value={donateForm.donorName}
                  onChange={(e) => setDonateForm({ ...donateForm, donorName: e.target.value })}
                  className="auth-input"
                />
                <input
                  required
                  type="email"
                  placeholder="Email Address *"
                  value={donateForm.donorEmail}
                  onChange={(e) => setDonateForm({ ...donateForm, donorEmail: e.target.value })}
                  className="auth-input"
                />
                <input
                  type="number"
                  min={1}
                  value={donateForm.amountUsd}
                  onChange={(e) => setDonateForm({ ...donateForm, amountUsd: Number(e.target.value) })}
                  className="auth-input"
                />
                <textarea
                  rows={2}
                  placeholder="Encouragement note for the founder (optional)"
                  value={donateForm.message}
                  onChange={(e) => setDonateForm({ ...donateForm, message: e.target.value })}
                  className="auth-input"
                />
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    background: 'rgba(16,185,129,0.1)',
                    border: '1px solid rgba(16,185,129,0.35)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: '12px',
                    color: '#a7f3d0',
                  }}
                >
                  <span>Your Nexora Wallet Balance</span>
                  <strong>${walletBalanceDollars ?? '0.00'}</strong>
                </div>
                <button
                  type="submit"
                  disabled={donating}
                  style={{
                    padding: '11px',
                    borderRadius: '10px',
                    background: 'linear-gradient(135deg, #10b981, #059669)',
                    color: '#022c22',
                    fontWeight: 800,
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {donating ? 'Processing...' : `Donate $${donateForm.amountUsd} from Wallet`}
                </button>
                {walletBalanceDollars !== null && Number(walletBalanceDollars) < Number(donateForm.amountUsd) && (
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        sessionStorage.setItem('nexora_auth_return_to', '/projects');
                      } catch {}
                      onNavigate('/app');
                    }}
                    style={{
                      padding: '8px',
                      borderRadius: '9px',
                      background: 'rgba(245,158,11,0.14)',
                      border: '1px solid rgba(251,191,36,0.4)',
                      color: '#fde68a',
                      fontSize: '11.5px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Insufficient wallet balance (${walletBalanceDollars}). Top Up Credits →
                  </button>
                )}
              </>
            )}
          </form>
        </div>
      )}

      {authUser?.uid && (
        <InvestmentCommitteeSimulator
          open={Boolean(studioProjectId)}
          onClose={() => setStudioProjectId(null)}
          userUid={authUser.uid}
          initialPitchRoomId={studioProjectId || undefined}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
};
