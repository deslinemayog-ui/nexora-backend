import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Briefcase,
  Building2,
  Check,
  ChevronDown,
  ClipboardCheck,
  GraduationCap,
  Lock,
  MessageCircle,
  Mic,
  PhoneCall,
  Plane,
  Rocket,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Video,
} from 'lucide-react';
import { NexoraIcon, NexoraLogo } from '../components/NexoraLogo';
import { loadOrSeedFirestoreAgents } from '../firebase';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';
const NEXORA_WHATSAPP_NUMBER_DISPLAY = '+27 10 510 2699';
const NEXORA_WHATSAPP_WA_ME = 'https://wa.me/27105102699?text=Hi';
const NEXORA_DIRECT_PHONE_DISPLAY = '+27 (87) 723 9507';

interface LandingPageProps {
  onNavigate: (path: string) => void;
}

const wrap: React.CSSProperties = {
  maxWidth: '1120px',
  margin: '0 auto',
  padding: '0 clamp(18px, 4vw, 32px)',
};

const whiteCard: React.CSSProperties = {
  background: '#ffffff',
  border: '1px solid #e2e8f0',
  borderRadius: '16px',
  boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04)',
};

export const LandingPage: React.FC<LandingPageProps> = ({ onNavigate }) => {
  const [heroTab, setHeroTab] = useState<'autopilot' | 'interview' | 'shortlist'>('autopilot');
  const [audienceTrack, setAudienceTrack] = useState<'individuals' | 'business' | 'employers'>('individuals');
  const [audienceTab, setAudienceTab] = useState<'candidates' | 'companies'>('candidates');
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [livePricing, setLivePricing] = useState<{
    jobAgentPerSubmissionUsd: number | null;
    visaAgentPerSubmissionUsd: number | null;
    investorAgentPerSubmissionUsd: number | null;
    educationAgentPerSubmissionUsd: number | null;
    businessAgentPerSubmissionUsd: number | null;
    hireAgentHourlyRateUsd: number | null;
  }>({
    jobAgentPerSubmissionUsd: null,
    visaAgentPerSubmissionUsd: null,
    investorAgentPerSubmissionUsd: null,
    educationAgentPerSubmissionUsd: null,
    businessAgentPerSubmissionUsd: null,
    hireAgentHourlyRateUsd: null,
  });

  useEffect(() => {
    loadOrSeedFirestoreAgents()
      .then((agents) => {
        if (!Array.isArray(agents) || agents.length === 0) return;
        const byType = new Map(agents.map((a) => [a.agentType, a.costPerSubmissionCents / 100]));
        const meetingRate = byType.get('MEETING_AGENT') ?? null;
        setLivePricing({
          jobAgentPerSubmissionUsd: byType.get('JOB_AGENT') ?? null,
          visaAgentPerSubmissionUsd: byType.get('VISA_AGENT') ?? null,
          investorAgentPerSubmissionUsd: byType.get('INVESTOR_AGENT') ?? null,
          educationAgentPerSubmissionUsd: byType.get('EDUCATION_AGENT') ?? null,
          businessAgentPerSubmissionUsd: byType.get('BUSINESS_AGENT') ?? null,
          hireAgentHourlyRateUsd: meetingRate,
        });
      })
      .catch(() => {
        fetch(`${API_BASE}/api/v1/pricing`)
          .then((r) => r.json())
          .then((json) => {
            if (json?.ok && json.data) {
              setLivePricing({
                jobAgentPerSubmissionUsd: json.data.jobAgentPerSubmissionUsd ?? null,
                visaAgentPerSubmissionUsd: json.data.visaAgentPerSubmissionUsd ?? null,
                investorAgentPerSubmissionUsd: json.data.investorAgentPerSubmissionUsd ?? null,
                educationAgentPerSubmissionUsd: json.data.educationAgentPerSubmissionUsd ?? null,
                businessAgentPerSubmissionUsd: json.data.businessAgentPerSubmissionUsd ?? null,
                hireAgentHourlyRateUsd: json.data.hireAgentHourlyRateUsd ?? null,
              });
            }
          })
          .catch(() => undefined);
      });
  }, []);

  const fmtUsd = (val: number | null, fallback = 'Live Rate') =>
    val !== null ? `$${val.toFixed(2)}` : fallback;
  const fmtHourly = (val: number | null) =>
    val !== null ? `$${Number.isInteger(val) ? val : val.toFixed(2)}/hr` : 'Live Rate';

  const linkClick = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    onNavigate(path);
  };

  const activeTrack = {
    individuals: {
      primary: { href: '/app', label: 'Start Free ($5.00 Credit)' },
      secondary: { href: '/vacancies', label: 'Browse Live Vacancies' },
      note: 'Auto-apply to matched jobs, scholarships & visas via Web, WhatsApp, or Phone.',
    },
    business: {
      primary: { href: '/app?agent=GROW_BUSINESS', label: 'Launch Grow My Business' },
      secondary: { href: '/projects', label: 'Projects & AI Pitch Rooms' },
      note: 'Find B2B buyers, pitch investors with NDA Pitch Rooms, or send an AI Agent to meetings.',
    },
    employers: {
      primary: { href: '/company/register', label: 'Create Free Company Portal' },
      secondary: { href: '/company/dashboard', label: 'Open Company Dashboard' },
      note: 'Post roles, screen candidates with AI Video Interviews, and hire on a 90/10 CTC split.',
    },
  }[audienceTrack];

  const specialists = [
    {
      icon: Briefcase,
      name: 'Employment & Staffing',
      price: `${fmtUsd(livePricing.jobAgentPerSubmissionUsd)} / submission`,
      desc: 'Matches your CV across partner companies plus global & African job feeds for any profession, drafts tailored pitches, and tracks replies.',
      targetPath: '/app?agent=JOB_AGENT',
      tint: '#ecfdf5',
      ink: '#059669',
    },
    {
      icon: Plane,
      name: 'Relocate Abroad & Visas',
      price: `${fmtUsd(livePricing.visaAgentPerSubmissionUsd)} / submission`,
      desc: 'Pairs your Passport, Police Clearance & Relocation Transcript with licensed visa-sponsoring employers and agencies.',
      targetPath: '/app?agent=VISA_AGENT',
      tint: '#ecfdf5',
      ink: '#059669',
    },
    {
      icon: TrendingUp,
      name: 'Investments & Funding',
      price: `${fmtUsd(livePricing.investorAgentPerSubmissionUsd)} / submission`,
      desc: 'Attaches your Pitch Deck, Interactive AI Pitch Room & Conflict Shield to target matched VCs, angel syndicates, and accelerators.',
      targetPath: '/app?agent=INVESTOR_AGENT',
      tint: '#ecfdf5',
      ink: '#059669',
    },
    {
      icon: GraduationCap,
      name: 'Scholarships & Study',
      price: `${fmtUsd(livePricing.educationAgentPerSubmissionUsd)} / submission`,
      desc: 'Combines your Academic Transcripts, Motivation Letter & Assessment with global postgraduate funding committees.',
      targetPath: '/app?agent=EDUCATION_AGENT',
      tint: '#ecfdf5',
      ink: '#059669',
    },
    {
      icon: Rocket,
      name: 'Grow My Business (AI Sales)',
      price: `${fmtUsd(livePricing.businessAgentPerSubmissionUsd, '$0.50')} / lead`,
      desc: 'Discovers B2B decision-makers daily (Review or Auto-Send up to 50/day), generates a 2-page Brochure PDF, hosts a Live AI Twin Sales Room & sends WhatsApp Boss Reports.',
      targetPath: '/app?agent=GROW_BUSINESS',
      tint: '#eff6ff',
      ink: '#0284c7',
    },
    {
      icon: Video,
      name: 'AI Meeting Agents',
      price: `${fmtHourly(livePricing.hireAgentHourlyRateUsd)} • Unused Refunded`,
      desc: 'Pick from lifelike avatars or train your own face + cloned voice to host Google Meet, Zoom, and Teams demos, pitches, and standups with full transcripts.',
      targetPath: '/app?agent=MEETING_AGENT',
      tint: '#f5f3ff',
      ink: '#7c3aed',
    },
  ];

  const faqs = [
    {
      q: 'Can I use Nexora AI directly on WhatsApp without opening a browser?',
      a: `Yes! Message our official verified WhatsApp Business number ${NEXORA_WHATSAPP_NUMBER_DISPLAY} and reply "Hi" to open the interactive Nexora dropdown menu. You can run all AI Agents (Jobs, Visas, Investor Pitch Studio, Scholarships, Grow My Business, and AI Video Meeting Agents), send voice notes or CV photos, redesign your saved documents with AI, pick exact submission quantities, read previous tasks, and top up via Paystack — all synced in real time with your Web account. Proctored assessments, live webcam interviews, and employer tools remain in the Web Workspace.`,
    },
    {
      q: 'How do Interactive AI Pitch Rooms & AI CEO Video Twins protect my startup and credits?',
      a: 'Only the project owner configures the AI CEO Twin inside Investor Readiness & Pitch Studio — previewing photorealistic Tavus faces & voices, choosing their preferred avatar, and setting a strict per-investor minute cap (1–30 min). Live video calls automatically end when the timer expires OR the moment the AI detects the conversation has finished. Meanwhile, your full Business Plan and financial sliders stay locked behind a 1-click Mutual NDA with a per-VC access kill-switch.',
    },
    {
      q: 'What does Investor Readiness & Pitch Studio do?',
      a: 'Before you email real VCs, Pitch Studio puts your venture through a 3-Partner Mock Investor Panel (Unit Economics, Deep-Tech Moat, and GTM Scale), scores your fundability (0–100), auto-hardens your deck with objection-proof slides, scans target VCs with Competitor Conflict Shield to block rival backers, and tracks per-slide investor dwell heatmaps.',
    },
    {
      q: 'How do Venture Backing & Project Donations work?',
      a: 'Every project on /projects is a real founder-created venture. Backers sign in (with automatic return back to the project), view their live Nexora wallet balance, and donate directly from their main wallet or top up via Paystack. Verified funds raised are tracked transparently and never mixed with unpaid pledges.',
    },
    {
      q: 'Are the jobs on the Vacancies Portal real, and what professions are supported?',
      a: '100% real — zero dummy vacancies. Nexora AI is built for everyone: mechanics, janitors, cleaners, drivers, caregivers, nurses, teachers, accountants, and engineers alike. The portal shows real company-posted roles plus real-time scraped openings tailored to your saved CV or any profession you search, with pre-filled JOB_AGENT Direct Apply and 1-click AI submission.',
    },
    {
      q: 'How do AI Video & Voice Interviews work for companies?',
      a: 'When scheduling an interview in the Company Portal, choose Google Live AI ($0.50/min), Tavus Photorealistic Human AI ($2.00/min), Nuance AI ($2.00/min), or your own External Link (Free). Enter your exact questions and retake limit (default 0). Once the candidate finishes, the video recording is saved exclusively to your Company Dashboard and billed per minute on your monthly Paystack invoice.',
    },
    {
      q: 'Can candidates see or download their AI interview recordings?',
      a: 'No. Recordings are encrypted and sent exclusively to the employer in Company Dashboard → Interviews so your hiring team has an authentic, tamper-free evaluation.',
    },
    {
      q: 'How do Verified Assessment Transcripts work?',
      a: 'Each candidate holds 1 active verified transcript per agent category (Employment, Relocation, Scholarship). If they choose to retake an assessment, their new completed transcript automatically replaces the previous one.',
    },
    {
      q: 'How does the 90/10 CTC hiring split work?',
      a: 'Your stated Max Monthly Budget (CTC) is the total you ever pay — zero extra markup. On an accepted hire, 90% goes to your employee and Nexora invoices 10% monthly via Paystack.',
    },
  ];

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#ffffff',
        color: '#0f172a',
        fontFamily: "'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        overflowX: 'hidden',
      }}
    >
      <style>{`
        .nx-lp-nav { display: flex; align-items: center; gap: 20px; font-size: 13.5px; font-weight: 600; }
        .nx-lp-btn-row { display: flex; justify-content: center; flex-wrap: wrap; gap: 12px; }
        .nx-lp-pill-row { display: flex; justify-content: center; flex-wrap: wrap; gap: 10px; }
        .nx-lp-track-wrap { display: inline-flex; flex-wrap: wrap; justify-content: center; gap: 4px; padding: 5px; border-radius: 12px; background: #f1f5f9; border: 1px solid #e2e8f0; }
        .nx-lp-footer-links { display: flex; gap: 18px; flex-wrap: wrap; }
        @media (max-width: 640px) {
          .nx-lp-nav { gap: 10px; }
          .nx-lp-nav-link { display: none !important; }
          .nx-lp-track-wrap { display: grid; grid-template-columns: 1fr; width: 100%; }
          .nx-lp-track-btn { width: 100%; text-align: center; }
          .nx-lp-btn-row { flex-direction: column; align-items: stretch; }
          .nx-lp-btn-row > a { width: 100%; justify-content: center; box-sizing: border-box; }
          .nx-lp-pill-row { flex-direction: column; align-items: stretch; }
          .nx-lp-pill-row > a { width: 100%; justify-content: center; box-sizing: border-box; }
          .nx-lp-footer-links { gap: 10px 16px; }
        }
      `}</style>
      {/* ==================== 1. MINIMAL STICKY NAVBAR ==================== */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 50,
          background: 'rgba(255, 255, 255, 0.9)',
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          borderBottom: '1px solid #e2e8f0',
        }}
      >
        <div
          style={{
            ...wrap,
            height: '64px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
          }}
        >
          <a
            href="/"
            onClick={(e) => linkClick(e, '/')}
            style={{ textDecoration: 'none', color: '#0f172a', display: 'inline-flex', alignItems: 'center' }}
          >
            <NexoraLogo size="sm" showSubtitle={false} />
          </a>

          <nav className="nx-lp-nav">
            <a href="#agents" className="nx-lp-nav-link" style={{ color: '#475569', textDecoration: 'none' }}>Agents</a>
            <a href="#ai-interviews" className="nx-lp-nav-link" style={{ color: '#475569', textDecoration: 'none' }}>Interviews</a>
            <a href="/vacancies" className="nx-lp-nav-link" onClick={(e) => linkClick(e, '/vacancies')} style={{ color: '#475569', textDecoration: 'none' }}>Vacancies</a>
            <a href="/projects" className="nx-lp-nav-link" onClick={(e) => linkClick(e, '/projects')} style={{ color: '#475569', textDecoration: 'none' }}>Projects</a>
            <a href="#faq" className="nx-lp-nav-link" style={{ color: '#475569', textDecoration: 'none' }}>FAQ</a>
            <a
              href="/app"
              onClick={(e) => linkClick(e, '/app')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '9px 18px',
                borderRadius: '999px',
                background: '#0f172a',
                color: '#ffffff',
                textDecoration: 'none',
                fontWeight: 700,
                fontSize: '13px',
                whiteSpace: 'nowrap',
              }}
            >
              <span>Get Started</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </a>
          </nav>
        </div>
      </header>

      <main>
        {/* ==================== 2. CENTERED EDITORIAL HERO ==================== */}
        <section
          style={{
            background: 'linear-gradient(180deg, #ffffff 0%, #f8fafc 100%)',
            borderBottom: '1px solid #e2e8f0',
            paddingTop: 'clamp(44px, 6vw, 72px)',
            paddingBottom: 'clamp(44px, 6vw, 68px)',
          }}
        >
          <div style={{ ...wrap, textAlign: 'center' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '7px',
                padding: '6px 14px',
                borderRadius: '999px',
                background: '#ecfdf5',
                border: '1px solid #a7f3d0',
                color: '#047857',
                fontSize: '12px',
                fontWeight: 700,
                marginBottom: '20px',
              }}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Pay-As-You-Go AI Workforce • Careers, Business Growth &amp; Hiring</span>
            </div>

            <h1
              style={{
                fontSize: 'clamp(34px, 5vw, 56px)',
                fontWeight: 800,
                lineHeight: 1.08,
                letterSpacing: '-1.4px',
                color: '#0f172a',
                margin: '0 auto 18px',
                maxWidth: '820px',
              }}
            >
              AI agents that{' '}
              <span style={{ color: '#059669' }}>apply, pitch, sell &amp; interview</span>{' '}
              for you.
            </h1>

            <p
              style={{
                fontSize: 'clamp(15px, 2vw, 18px)',
                lineHeight: 1.6,
                color: '#475569',
                margin: '0 auto 28px',
                maxWidth: '640px',
              }}
            >
              One workspace for job seekers, founders, businesses, and hiring teams. Start with{' '}
              <strong style={{ color: '#0f172a' }}>$5.00 free credit</strong> — no monthly subscriptions.
            </p>

            {/* Clean Track Switcher */}
            <div className="nx-lp-track-wrap" style={{ marginBottom: '20px' }}>
              {(
                [
                  { id: 'individuals', label: 'Job Seekers & Students', tab: 'autopilot' },
                  { id: 'business', label: 'Businesses & Founders', tab: 'interview' },
                  { id: 'employers', label: 'Employers & Agencies', tab: 'shortlist' },
                ] as const
              ).map((track) => {
                const active = audienceTrack === track.id;
                return (
                  <button
                    key={track.id}
                    type="button"
                    className="nx-lp-track-btn"
                    onClick={() => {
                      setAudienceTrack(track.id);
                      setHeroTab(track.tab);
                    }}
                    style={{
                      padding: '8px 15px',
                      borderRadius: '9px',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: '13px',
                      fontWeight: 700,
                      background: active ? '#ffffff' : 'transparent',
                      color: active ? '#0f172a' : '#64748b',
                      boxShadow: active ? '0 1px 3px rgba(15,23,42,0.08)' : 'none',
                    }}
                  >
                    {track.label}
                  </button>
                );
              })}
            </div>

            <p style={{ fontSize: '13.5px', color: '#64748b', margin: '0 auto 22px', maxWidth: '520px' }}>
              {activeTrack.note}
            </p>

            <div className="nx-lp-btn-row" style={{ marginBottom: '20px' }}>
              <a
                href={activeTrack.primary.href}
                onClick={(e) => linkClick(e, activeTrack.primary.href)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '13px 24px',
                  borderRadius: '999px',
                  background: '#059669',
                  color: '#ffffff',
                  textDecoration: 'none',
                  fontWeight: 700,
                  fontSize: '14px',
                  boxShadow: '0 8px 24px rgba(5, 150, 105, 0.22)',
                }}
              >
                <span>{activeTrack.primary.label}</span>
                <ArrowRight className="w-4 h-4" />
              </a>
              <a
                href={activeTrack.secondary.href}
                onClick={(e) => linkClick(e, activeTrack.secondary.href)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '13px 22px',
                  borderRadius: '999px',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  color: '#0f172a',
                  textDecoration: 'none',
                  fontWeight: 700,
                  fontSize: '14px',
                }}
              >
                <span>{activeTrack.secondary.label}</span>
              </a>
            </div>

            {/* Trust Micro-Row */}
            <div
              className="nx-lp-pill-row"
              style={{
                fontSize: '12.5px',
                color: '#64748b',
                marginBottom: '36px',
              }}
            >
              <a
                href="/app"
                onClick={(e) => linkClick(e, '/app')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  borderRadius: '999px',
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  color: '#334155',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                <Check className="w-3.5 h-3.5 text-emerald-600" /> $5.00 Free Starter Credit
              </a>
              <a
                href={NEXORA_WHATSAPP_WA_ME}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  borderRadius: '999px',
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  color: '#334155',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                <MessageCircle className="w-3.5 h-3.5 text-emerald-600" /> WhatsApp {NEXORA_WHATSAPP_NUMBER_DISPLAY}
              </a>
              <a
                href={`tel:${NEXORA_DIRECT_PHONE_DISPLAY.replace(/[^+\d]/g, '')}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  borderRadius: '999px',
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  color: '#334155',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                <PhoneCall className="w-3.5 h-3.5 text-sky-600" /> Voice {NEXORA_DIRECT_PHONE_DISPLAY}
              </a>
            </div>

            {/* Crisp Light Product Preview Frame */}
            <div
              style={{
                maxWidth: '860px',
                margin: '0 auto',
                background: '#ffffff',
                border: '1px solid #e2e8f0',
                borderRadius: '20px',
                boxShadow: '0 22px 60px rgba(15, 23, 42, 0.08)',
                overflow: 'hidden',
                textAlign: 'left',
              }}
            >
              <div
                style={{
                  padding: '12px 18px',
                  background: '#f8fafc',
                  borderBottom: '1px solid #e2e8f0',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700, color: '#0f172a' }}>
                  <NexoraIcon size={20} active />
                  <span>Nexora Live Workspace</span>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {(
                    [
                      { id: 'autopilot', label: 'Morning Autopilot' },
                      { id: 'interview', label: 'AI Video Studio' },
                      { id: 'shortlist', label: '90/10 Shortlist' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setHeroTab(tab.id)}
                      style={{
                        padding: '6px 12px',
                        borderRadius: '8px',
                        border: heroTab === tab.id ? '1px solid #a7f3d0' : '1px solid transparent',
                        background: heroTab === tab.id ? '#ecfdf5' : 'transparent',
                        color: heroTab === tab.id ? '#047857' : '#64748b',
                        fontSize: '12px',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ padding: '22px' }}>
                {heroTab === 'autopilot' && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '14px' }}>
                    {[
                      { title: '08:00 Daily Dispatch', desc: 'Tailored CV & custom pitch sent to 10 verified employers ($0.10/job).' },
                      { title: 'Zero Duplicate Companies', desc: 'Tracks every application across Web, WhatsApp, and Voice calls.' },
                      { title: '4-Day Free Follow-Up', desc: 'Automatic follow-ups + instant credit refund on bounced emails.' },
                    ].map((row) => (
                      <div key={row.title} style={{ padding: '14px', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                        <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a', marginBottom: '4px' }}>{row.title}</div>
                        <div style={{ fontSize: '12.5px', color: '#475569', lineHeight: 1.5 }}>{row.desc}</div>
                      </div>
                    ))}
                  </div>
                )}

                {heroTab === 'interview' && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '14px' }}>
                    {[
                      { title: 'Choose Your AI Engine', desc: 'Google Live AI ($0.50/min), Tavus ($2/min), Nuance ($2/min), or Free External Link.' },
                      { title: 'Encrypted Recordings', desc: 'HD video + dual audio saved exclusively to Company Dashboard → Interviews.' },
                      { title: 'Zero Monthly Retainer', desc: 'Custom questions & retake limits billed transparently per minute via Paystack.' },
                    ].map((row) => (
                      <div key={row.title} style={{ padding: '14px', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                        <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a', marginBottom: '4px' }}>{row.title}</div>
                        <div style={{ fontSize: '12.5px', color: '#475569', lineHeight: 1.5 }}>{row.desc}</div>
                      </div>
                    ))}
                  </div>
                )}

                {heroTab === 'shortlist' && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '14px' }}>
                    {[
                      { title: 'AI-Scored Shortlists', desc: 'Ranked candidates with CVs, interview recordings & verified proctored transcripts.' },
                      { title: '90% Goes to Your Hire', desc: 'Your stated Max Monthly Budget (CTC) is the total you ever pay — zero markup.' },
                      { title: '10% Platform Fee', desc: 'Invoiced monthly via Paystack only on an accepted hire.' },
                    ].map((row) => (
                      <div key={row.title} style={{ padding: '14px', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                        <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a', marginBottom: '4px' }}>{row.title}</div>
                        <div style={{ fontSize: '12.5px', color: '#475569', lineHeight: 1.5 }}>{row.desc}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* ==================== 3. SIX AUTONOMOUS SPECIALIST AGENTS ==================== */}
        <section id="agents" style={{ padding: '68px 0' }}>
          <div style={wrap}>
            <div style={{ textAlign: 'center', marginBottom: '40px' }}>
              <div style={{ fontSize: '12px', fontWeight: 800, color: '#059669', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: '8px' }}>
                Autonomous Workforce
              </div>
              <h2 style={{ fontSize: 'clamp(26px, 3.5vw, 36px)', fontWeight: 800, color: '#0f172a', margin: '0 0 12px' }}>
                Six Specialized AI Agents. One Wallet.
              </h2>
              <p style={{ color: '#475569', fontSize: '15px', maxWidth: '640px', margin: '0 auto', lineHeight: 1.6 }}>
                Every account starts with <strong>$5.00 free credit</strong> for jobs, visas, scholarships, investor
                outreach, and B2B lead generation — plus on-demand AI Meeting Agents.
              </p>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
                gap: '18px',
              }}
            >
              {specialists.map((agent) => {
                const Icon = agent.icon;
                return (
                  <div
                    key={agent.name}
                    style={{
                      ...whiteCard,
                      padding: '24px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: '16px',
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '14px' }}>
                        <div
                          style={{
                            width: '40px',
                            height: '40px',
                            borderRadius: '10px',
                            background: agent.tint,
                            color: agent.ink,
                            display: 'grid',
                            placeItems: 'center',
                          }}
                        >
                          <Icon className="w-5 h-5" />
                        </div>
                        <span
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 700,
                            color: agent.ink,
                            background: agent.tint,
                            padding: '4px 10px',
                            borderRadius: '999px',
                          }}
                        >
                          {agent.price}
                        </span>
                      </div>
                      <h3 style={{ margin: '0 0 8px', fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>
                        {agent.name}
                      </h3>
                      <p style={{ margin: 0, fontSize: '13.5px', lineHeight: 1.6, color: '#475569' }}>
                        {agent.desc}
                      </p>
                    </div>
                    <a
                      href={agent.targetPath}
                      onClick={(e) => linkClick(e, agent.targetPath)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        color: agent.ink,
                        fontSize: '13px',
                        fontWeight: 700,
                        textDecoration: 'none',
                      }}
                    >
                      <span>Launch Agent</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </a>
                  </div>
                );
              })}
            </div>

            {/* Clean 2-Up Feature Highlight */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
                gap: '18px',
                marginTop: '20px',
              }}
            >
              <div style={{ ...whiteCard, padding: '24px', background: '#faf5ff', borderColor: '#e9d5ff' }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 800, color: '#7c3aed', textTransform: 'uppercase', marginBottom: '8px' }}>
                  <Mic className="w-3.5 h-3.5" />
                  <span>Meeting Agents + Voice Cloning</span>
                </div>
                <h3 style={{ margin: '0 0 8px', fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>
                  Send a Lifelike AI Agent to Google Meet, Zoom &amp; Teams
                </h3>
                <p style={{ margin: '0 0 14px', fontSize: '13.5px', lineHeight: 1.6, color: '#475569' }}>
                  Pick from <strong>16 photorealistic human avatars</strong>, record a 30-second sample to{' '}
                  <strong>clone your voice for free</strong>, or train a custom avatar ($49). Includes transparent AI
                  disclosure, transcripts, and refunds for unused minutes.
                </p>
                <a
                  href="/app?agent=MEETING_AGENT"
                  onClick={(e) => linkClick(e, '/app?agent=MEETING_AGENT')}
                  style={{ color: '#7c3aed', fontSize: '13px', fontWeight: 700, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <span>Get an AI Agent ({fmtHourly(livePricing.hireAgentHourlyRateUsd)})</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </a>
              </div>

              <div style={{ ...whiteCard, padding: '24px', background: '#f0f9ff', borderColor: '#bae6fd' }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 800, color: '#0284c7', textTransform: 'uppercase', marginBottom: '8px' }}>
                  <Rocket className="w-3.5 h-3.5" />
                  <span>Autonomous B2B Sales &amp; Lead Gen</span>
                </div>
                <h3 style={{ margin: '0 0 8px', fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>
                  Grow My Business on Autopilot
                </h3>
                <p style={{ margin: '0 0 14px', fontSize: '13.5px', lineHeight: 1.6, color: '#475569' }}>
                  Target ideal B2B buyers with a custom <strong>2-page Brochure PDF</strong>, switch between{' '}
                  <strong>Review Before Sending</strong> and <strong>Auto-Send (1–50 leads/day)</strong>, host a{' '}
                  <strong>Live AI Twin Sales Room</strong>, and receive daily <strong>WhatsApp Boss Reports</strong>.
                </p>
                <a
                  href="/app?agent=GROW_BUSINESS"
                  onClick={(e) => linkClick(e, '/app?agent=GROW_BUSINESS')}
                  style={{ color: '#0284c7', fontSize: '13px', fontWeight: 700, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <span>Launch Grow My Business ({fmtUsd(livePricing.businessAgentPerSubmissionUsd, '$0.50')}/lead)</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* ==================== 4. AI INTERVIEW STUDIO & TWO-SIDED ECOSYSTEM ==================== */}
        <section id="ai-interviews" style={{ background: '#f8fafc', borderTop: '1px solid #e2e8f0', borderBottom: '1px solid #e2e8f0', padding: '68px 0' }}>
          <div style={wrap}>
            <div style={{ textAlign: 'center', marginBottom: '36px' }}>
              <div style={{ fontSize: '12px', fontWeight: 800, color: '#059669', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: '8px' }}>
                AI Interview Studio &amp; Ecosystem
              </div>
              <h2 style={{ fontSize: 'clamp(26px, 3.4vw, 34px)', fontWeight: 800, color: '#0f172a', margin: '0 0 12px' }}>
                Interview 100 Candidates Before Your Team Spends 1 Minute
              </h2>
              <p style={{ color: '#475569', fontSize: '15px', maxWidth: '660px', margin: '0 auto', lineHeight: 1.6 }}>
                Enter your exact questions, choose Google Live AI ($0.50/min), Tavus ($2.00/min), Nuance ($2.00/min),
                or your own External Link (Free), and set retake limits. Billed per minute via Paystack.
              </p>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
                gap: '24px',
                alignItems: 'center',
                marginBottom: '40px',
              }}
            >
              <div style={{ ...whiteCard, overflow: 'hidden', position: 'relative' }}>
                <img
                  src="/images/ai-interview-studio.jpg"
                  alt="Candidate speaking with a photorealistic AI interviewer inside the Nexora AI Video Interview Studio"
                  loading="lazy"
                  style={{ width: '100%', height: '290px', objectFit: 'cover', display: 'block' }}
                />
                <div style={{ padding: '12px 16px', background: '#ffffff', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', fontWeight: 700, color: '#0f172a' }}>
                  <span style={{ color: '#059669' }}>● White-Label HD Video + Dual Audio</span>
                  <span style={{ color: '#64748b' }}>Zero 3rd-party lobby</span>
                </div>
              </div>

              <div style={{ display: 'grid', gap: '14px' }}>
                {[
                  { icon: ShieldCheck, title: 'Encrypted Employer-Only Recordings', desc: 'Recordings are saved exclusively to Company Dashboard → Interviews so candidates cannot download or tamper with evaluations.' },
                  { icon: ClipboardCheck, title: 'Verified Assessment Transcripts', desc: 'Each candidate holds 1 active verified proctored transcript per category (Employment, Relocation, Scholarship).' },
                  { icon: Building2, title: '90/10 CTC Hiring Split', desc: 'Your stated Max Monthly Budget (CTC) is the total you ever pay — 90% goes to your hire and Nexora invoices 10% monthly via Paystack.' },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.title} style={{ ...whiteCard, padding: '18px', display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                      <Icon className="w-5 h-5 text-emerald-600" style={{ flexShrink: 0, marginTop: '2px' }} />
                      <div>
                        <div style={{ fontSize: '14px', fontWeight: 700, color: '#0f172a', marginBottom: '4px' }}>{item.title}</div>
                        <div style={{ fontSize: '13px', color: '#475569', lineHeight: 1.55 }}>{item.desc}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Clean Two-Sided Toggle */}
            <div style={{ ...whiteCard, padding: 'clamp(20px, 3vw, 28px)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '14px', marginBottom: '20px' }}>
                <div>
                  <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#0284c7', textTransform: 'uppercase', letterSpacing: '0.8px', marginBottom: '4px' }}>
                    Two-Sided Ecosystem
                  </div>
                  <h3 style={{ fontSize: '21px', fontWeight: 800, color: '#0f172a', margin: 0 }}>
                    Built for Hiring Teams &amp; Ambitious Talent
                  </h3>
                </div>

                <div style={{ display: 'inline-flex', padding: '4px', borderRadius: '10px', background: '#f1f5f9', border: '1px solid #e2e8f0' }}>
                  <button
                    type="button"
                    onClick={() => setAudienceTab('candidates')}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '8px',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: '12.5px',
                      fontWeight: 700,
                      background: audienceTab === 'candidates' ? '#ffffff' : 'transparent',
                      color: audienceTab === 'candidates' ? '#0f172a' : '#64748b',
                      boxShadow: audienceTab === 'candidates' ? '0 1px 3px rgba(15,23,42,0.08)' : 'none',
                    }}
                  >
                    For Candidates &amp; Talent
                  </button>
                  <button
                    type="button"
                    onClick={() => setAudienceTab('companies')}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '8px',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: '12.5px',
                      fontWeight: 700,
                      background: audienceTab === 'companies' ? '#ffffff' : 'transparent',
                      color: audienceTab === 'companies' ? '#0f172a' : '#64748b',
                      boxShadow: audienceTab === 'companies' ? '0 1px 3px rgba(15,23,42,0.08)' : 'none',
                    }}
                  >
                    For Companies &amp; Recruiters
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: '24px', alignItems: 'center' }}>
                <img
                  src="/images/talent-ecosystem-visual.jpg"
                  alt="Hiring teams and global talent connecting through AI-scored CVs and verified transcripts on Nexora AI"
                  loading="lazy"
                  style={{ width: '100%', height: '210px', objectFit: 'cover', borderRadius: '12px', objectPosition: 'center 30%' }}
                />
                <div style={{ display: 'grid', gap: '10px', fontSize: '13.5px', color: '#334155', lineHeight: 1.6 }}>
                  {audienceTab === 'candidates' ? (
                    <>
                      <div>• <strong>Real Vacancies for Every Profession:</strong> Mechanics, drivers, cleaners, nurses, teachers, accountants, and engineers — 100% real openings, zero dummy jobs.</div>
                      <div>• <strong>AI CV Redesign &amp; Morning Autopilot:</strong> Tailors your CV, submits up to 10 applications daily at 08:00, and follows up automatically after 4 days.</div>
                      <div>• <strong>Investor Pitch Studio &amp; Scholarships:</strong> 3-Partner Mock IC grill, Conflict Shield, Mutual NDA Pitch Rooms, and academic SOP/Motivation Letter drafting.</div>
                      <div>
                        <a href="/vacancies" onClick={(e) => linkClick(e, '/vacancies')} style={{ color: '#059669', fontWeight: 700, textDecoration: 'none' }}>
                          Explore Live Vacancies →
                        </a>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>• <strong>Automated First-Round Screening:</strong> Launch live AI video interviews with custom questions, retakes, and instant candidate scorecards.</div>
                      <div>• <strong>Pre-Vetted Talent &amp; Transcripts:</strong> Review verified proctored assessments alongside full CVs and encrypted interview recordings.</div>
                      <div>• <strong>Transparent Paystack Billing:</strong> Pay per interview minute or monthly 90/10 CTC split with zero upfront retainer.</div>
                      <div>
                        <a href="/company/register" onClick={(e) => linkClick(e, '/company/register')} style={{ color: '#0284c7', fontWeight: 700, textDecoration: 'none' }}>
                          Register Your Company Portal →
                        </a>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ==================== 5. WHATSAPP & VOICE CHANNELS ==================== */}
        <section id="whatsapp" style={{ padding: '68px 0' }}>
          <div style={wrap}>
            <div
              style={{
                ...whiteCard,
                padding: 'clamp(24px, 4vw, 40px)',
                background: 'linear-gradient(135deg, #ecfdf5 0%, #ffffff 55%, #f0f9ff 100%)',
                borderColor: '#a7f3d0',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))',
                gap: '28px',
                alignItems: 'center',
              }}
            >
              <div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '11.5px', fontWeight: 800, color: '#047857', textTransform: 'uppercase', marginBottom: '10px' }}>
                  <MessageCircle className="w-4 h-4" />
                  <span>Official WhatsApp &amp; Voice AI</span>
                </div>
                <h2 style={{ margin: '0 0 12px', fontSize: 'clamp(22px, 3vw, 30px)', fontWeight: 800, color: '#0f172a' }}>
                  Run Nexora Directly on WhatsApp or Phone Call
                </h2>
                <p style={{ margin: '0 0 20px', fontSize: '14.5px', lineHeight: 1.65, color: '#334155' }}>
                  Message <strong>{NEXORA_WHATSAPP_NUMBER_DISPLAY}</strong> or call{' '}
                  <strong>{NEXORA_DIRECT_PHONE_DISPLAY}</strong> to access your AI agents with interactive menus, voice
                  notes, CV &amp; photo uploads, instant PDFs, and real-time sync with your Web wallet.
                </p>
                <div className="nx-lp-btn-row">
                  <a
                    href={NEXORA_WHATSAPP_WA_ME}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '11px 20px',
                      borderRadius: '999px',
                      background: '#059669',
                      color: '#ffffff',
                      textDecoration: 'none',
                      fontWeight: 700,
                      fontSize: '13.5px',
                    }}
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>Message on WhatsApp</span>
                  </a>
                  <a
                    href={`tel:${NEXORA_DIRECT_PHONE_DISPLAY.replace(/[^+\d]/g, '')}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '11px 18px',
                      borderRadius: '999px',
                      background: '#ffffff',
                      border: '1px solid #cbd5e1',
                      color: '#0f172a',
                      textDecoration: 'none',
                      fontWeight: 700,
                      fontSize: '13.5px',
                    }}
                  >
                    <PhoneCall className="w-4 h-4 text-sky-600" />
                    <span>Call {NEXORA_DIRECT_PHONE_DISPLAY}</span>
                  </a>
                </div>
              </div>

              <div style={{ ...whiteCard, padding: '20px', display: 'grid', gap: '10px', fontSize: '13.5px', color: '#334155' }}>
                <div style={{ fontWeight: 800, color: '#0f172a', marginBottom: '2px' }}>Synced Everywhere You Work</div>
                <div>1. Reply <strong>&quot;Hi&quot;</strong> on WhatsApp to open the interactive agent menu.</div>
                <div>2. Send a <strong>CV PDF, photo, or voice note</strong> — parsed automatically.</div>
                <div>3. Claim <strong>$5.00 free starter credits</strong> in 1 step and top up via Paystack.</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#059669', fontSize: '12px', fontWeight: 700, marginTop: '4px' }}>
                  <Lock className="w-3.5 h-3.5" />
                  <span>Unified wallet across Web, WhatsApp, and Voice Calls</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ==================== 6. FAQ ==================== */}
        <section id="faq" style={{ background: '#f8fafc', borderTop: '1px solid #e2e8f0', padding: '68px 0' }}>
          <div style={{ maxWidth: '860px', margin: '0 auto', padding: '0 clamp(18px, 4vw, 32px)' }}>
            <h2 style={{ fontSize: '28px', fontWeight: 800, color: '#0f172a', textAlign: 'center', marginBottom: '28px' }}>
              Frequently Asked Questions
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {faqs.map((faq, idx) => {
                const isOpen = openFaq === idx;
                return (
                  <div
                    key={faq.q}
                    style={{
                      ...whiteCard,
                      borderColor: isOpen ? '#10b981' : '#e2e8f0',
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setOpenFaq(isOpen ? null : idx)}
                      style={{
                        width: '100%',
                        padding: '16px 20px',
                        background: 'transparent',
                        border: 'none',
                        color: '#0f172a',
                        fontSize: '14px',
                        fontWeight: 700,
                        textAlign: 'left',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                      }}
                    >
                      <span>{faq.q}</span>
                      <ChevronDown
                        className="w-4 h-4 text-emerald-600"
                        style={{
                          flexShrink: 0,
                          transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                          transition: 'transform 0.2s ease',
                        }}
                      />
                    </button>
                    {isOpen && (
                      <div style={{ padding: '0 20px 18px', fontSize: '13.5px', color: '#475569', lineHeight: 1.65 }}>
                        {faq.a}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* ==================== 7. FINAL CTA BANNER ==================== */}
        <section style={{ padding: '68px 0' }}>
          <div style={wrap}>
            <div
              style={{
                padding: '44px 28px',
                borderRadius: '22px',
                background: '#0f172a',
                color: '#ffffff',
                textAlign: 'center',
              }}
            >
              <h2 style={{ fontSize: 'clamp(24px, 3.2vw, 34px)', fontWeight: 800, margin: '0 0 12px' }}>
                Ready to Automate Your Hiring or Career Pipeline?
              </h2>
              <p style={{ fontSize: '15px', color: '#cbd5e1', maxWidth: '580px', margin: '0 auto 26px', lineHeight: 1.6 }}>
                Launch your Company Portal with Live AI Video Interviews in 60 seconds, or start applying as a candidate
                with $5.00 in free credits.
              </p>
              <div className="nx-lp-btn-row">
                <a
                  href="/company/register"
                  onClick={(e) => linkClick(e, '/company/register')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '12px 24px',
                    borderRadius: '999px',
                    background: '#10b981',
                    color: '#ffffff',
                    textDecoration: 'none',
                    fontWeight: 700,
                    fontSize: '14px',
                  }}
                >
                  <span>Create Free Company Portal</span>
                  <ArrowRight className="w-4 h-4" />
                </a>
                <a
                  href="/app"
                  onClick={(e) => linkClick(e, '/app')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '12px 22px',
                    borderRadius: '999px',
                    background: 'rgba(255, 255, 255, 0.1)',
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    color: '#ffffff',
                    textDecoration: 'none',
                    fontWeight: 700,
                    fontSize: '14px',
                  }}
                >
                  <span>Open Candidate App</span>
                </a>
                <a
                  href={NEXORA_WHATSAPP_WA_ME}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '12px 22px',
                    borderRadius: '999px',
                    background: 'rgba(16, 185, 129, 0.18)',
                    border: '1px solid rgba(52, 211, 153, 0.45)',
                    color: '#6ee7b7',
                    textDecoration: 'none',
                    fontWeight: 700,
                    fontSize: '14px',
                  }}
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Chat on WhatsApp</span>
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* ==================== 8. FOOTER ==================== */}
      <footer style={{ borderTop: '1px solid #e2e8f0', padding: '28px 0', background: '#ffffff' }}>
        <div
          style={{
            ...wrap,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '16px',
            fontSize: '13px',
            color: '#64748b',
          }}
        >
          <div>
            <strong style={{ color: '#0f172a' }}>Nexora AI</strong> • A product by{' '}
            <a
              href="https://www.empirelabs.digital/"
              target="_blank"
              rel="noreferrer"
              style={{ color: '#059669', textDecoration: 'underline' }}
            >
              Empire Labs
            </a>
            . © {new Date().getFullYear()} All rights reserved.
          </div>

          <div className="nx-lp-footer-links">
            <a href={NEXORA_WHATSAPP_WA_ME} target="_blank" rel="noopener noreferrer" style={{ color: '#059669', textDecoration: 'none', fontWeight: 700 }}>
              WhatsApp ({NEXORA_WHATSAPP_NUMBER_DISPLAY})
            </a>
            <a href="/projects" onClick={(e) => linkClick(e, '/projects')} style={{ color: '#334155', textDecoration: 'none', fontWeight: 600 }}>
              Projects &amp; Pitch Rooms
            </a>
            <a href="/vacancies" onClick={(e) => linkClick(e, '/vacancies')} style={{ color: '#334155', textDecoration: 'none', fontWeight: 600 }}>
              Vacancies Portal
            </a>
            <a href="/app?agent=GROW_BUSINESS" onClick={(e) => linkClick(e, '/app?agent=GROW_BUSINESS')} style={{ color: '#334155', textDecoration: 'none', fontWeight: 600 }}>
              Grow My Business
            </a>
            <a href="/app" onClick={(e) => linkClick(e, '/app')} style={{ color: '#475569', textDecoration: 'none' }}>
              Candidate App
            </a>
            <a href="/company/dashboard" onClick={(e) => linkClick(e, '/company/dashboard')} style={{ color: '#475569', textDecoration: 'none' }}>
              Company Portal
            </a>
            <a href="/company/login" onClick={(e) => linkClick(e, '/company/login')} style={{ color: '#475569', textDecoration: 'none' }}>
              Company Sign In
            </a>
            <a href="/privacy" onClick={(e) => linkClick(e, '/privacy')} style={{ color: '#475569', textDecoration: 'none' }}>
              Privacy Policy
            </a>
            <a href="/terms" onClick={(e) => linkClick(e, '/terms')} style={{ color: '#475569', textDecoration: 'none' }}>
              Terms &amp; Conditions
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
};
