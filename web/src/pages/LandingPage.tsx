import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Award,
  Bot,
  Briefcase,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  CreditCard,
  FileCheck,
  FolderLock,
  GraduationCap,
  Lock,
  Mail,
  MessageCircle,
  Mic,
  Plane,
  Radio,
  Rocket,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Users,
  Video,
  Zap,
} from 'lucide-react';
import { NexoraIcon, NexoraLogo } from '../components/NexoraLogo';
import { LandingEcosystemDeepDive } from '../components/LandingEcosystemDeepDive';
import { loadOrSeedFirestoreAgents } from '../firebase';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';
const NEXORA_WHATSAPP_NUMBER_DISPLAY = '+27 10 510 2699';
const NEXORA_WHATSAPP_WA_ME = 'https://wa.me/27105102699?text=Hi';

interface LandingPageProps {
  onNavigate: (path: string) => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({ onNavigate }) => {
  const [heroTab, setHeroTab] = useState<'interview' | 'autopilot' | 'shortlist'>('interview');
  const [audienceTrack, setAudienceTrack] = useState<'individuals' | 'business' | 'employers'>('individuals');
  const [audienceTab, setAudienceTab] = useState<'candidates' | 'companies'>('candidates');
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [livePricing, setLivePricing] = useState<{
    jobAgentPerSubmissionUsd: number | null;
    visaAgentPerSubmissionUsd: number | null;
    investorAgentPerSubmissionUsd: number | null;
    educationAgentPerSubmissionUsd: number | null;
    businessAgentPerSubmissionUsd: number | null;
    tavusHourlyRateUsd: number | null;
    hireAgentHourlyRateUsd: number | null;
  }>({
    jobAgentPerSubmissionUsd: null,
    visaAgentPerSubmissionUsd: null,
    investorAgentPerSubmissionUsd: null,
    educationAgentPerSubmissionUsd: null,
    businessAgentPerSubmissionUsd: null,
    tavusHourlyRateUsd: null,
    hireAgentHourlyRateUsd: null,
  });

  useEffect(() => {
    // Primary: read live agent prices directly from Firebase Firestore `agents` collection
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
          tavusHourlyRateUsd: meetingRate,
        });
      })
      .catch(() => {
        // Fallback to backend pricing endpoint if Firestore SDK is offline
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
                tavusHourlyRateUsd: json.data.tavusHourlyRateUsd ?? null,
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

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#05090e',
        color: '#f1f5f9',
        fontFamily: "'Montserrat', -apple-system, BlinkMacSystemFont, sans-serif",
        overflowX: 'hidden',
        position: 'relative',
      }}
    >
      {/* Ambient Digital Grid & Radial Glowskkk */}
      <div
        className="nx-grid-bg"
        style={{
          position: 'fixed',
          inset: 0,
          pointerEvents: 'none',
          zIndex: 0,
          maskImage: 'radial-gradient(ellipse 85% 65% at 50% 0%, #000 40%, transparent 100%)',
          WebkitMaskImage: 'radial-gradient(ellipse 85% 65% at 50% 0%, #000 40%, transparent 100%)',
        }}
      />
      <div
        style={{
          position: 'fixed',
          top: '-180px',
          left: '50%',
          transform: 'translateX(-50%)',
          width: '920px',
          height: '520px',
          borderRadius: '50%',
          background:
            'radial-gradient(circle, rgba(16, 185, 129, 0.16) 0%, rgba(14, 165, 233, 0.08) 45%, transparent 72%)',
          filter: 'blur(40px)',
          pointerEvents: 'none',
          zIndex: 0,
        }}
      />

      {/* ==================== 1. GLASS NAVBAR ==================== */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 50,
          backdropFilter: 'blur(18px)',
          WebkitBackdropFilter: 'blur(18px)',
          background: 'rgba(5, 9, 14, 0.78)',
          borderBottom: '1px solid rgba(255, 255, 255, 0.07)',
        }}
      >
        <div
          style={{
            maxWidth: '1440px',
            margin: '0 auto',
            padding: '13px clamp(16px, 3vw, 28px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px 16px',
            flexWrap: 'wrap',
          }}
        >
          <a href="/" onClick={(e) => linkClick(e, '/')} style={{ textDecoration: 'none', color: 'inherit' }}>
            <NexoraLogo size="sm" showSubtitle={false} />
          </a>

          <nav
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '22px',
              fontSize: '13.5px',
              fontWeight: 600,
              flexWrap: 'wrap',
            }}
          >
            <a href="#agents" style={{ color: '#cbd5e1', textDecoration: 'none' }}>
              Solutions
            </a>
            <a
              href="/vacancies"
              onClick={(e) => linkClick(e, '/vacancies')}
              style={{ color: '#cbd5e1', textDecoration: 'none' }}
            >
              Vacancies
            </a>
            <a
              href="/projects"
              onClick={(e) => linkClick(e, '/projects')}
              style={{ color: '#cbd5e1', textDecoration: 'none' }}
            >
              Projects
            </a>
            <a href="#faq" style={{ color: '#cbd5e1', textDecoration: 'none' }}>
              FAQ
            </a>
            <a
              href="/company/dashboard"
              onClick={(e) => linkClick(e, '/company/dashboard')}
              style={{
                color: '#6ee7b7',
                textDecoration: 'none',
                padding: '7px 14px',
                borderRadius: '999px',
                background: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.28)',
              }}
            >
              Company Portal
            </a>
            <a
              href="/app"
              onClick={(e) => linkClick(e, '/app')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '7px',
                padding: '8px 18px',
                borderRadius: '999px',
                background: 'linear-gradient(135deg, #005c4b 0%, #10b981 100%)',
                color: '#ffffff',
                textDecoration: 'none',
                fontWeight: 700,
                fontSize: '13px',
                boxShadow: '0 6px 22px rgba(16, 185, 129, 0.32)',
              }}
            >
              <span>Launch App</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </a>
          </nav>
        </div>
      </header>

      <div style={{ position: 'relative', zIndex: 2 }}>
        {/* ==================== 2. DIGITAL SPLIT HERO ==================== */}
        <section
          style={{
            maxWidth: '1440px',
            margin: '0 auto',
            padding: 'clamp(24px, 4vw, 44px) clamp(16px, 3vw, 28px) 48px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
            gap: 'clamp(24px, 4vw, 40px)',
            alignItems: 'center',
          }}
        >
          {/* Left Copy */}
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '6px 14px',
                borderRadius: '999px',
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                color: '#6ee7b7',
                fontSize: '11.5px',
                fontWeight: 700,
                letterSpacing: '0.3px',
                marginBottom: '18px',
              }}
            >
              <Radio className="w-3.5 h-3.5" />
              <span>Autonomous AI Workforce • Careers, Business Growth &amp; Hiring</span>
            </div>

            <h1
              style={{
                fontSize: 'clamp(34px, 4.2vw, 52px)',
                fontWeight: 800,
                lineHeight: 1.08,
                letterSpacing: '-1.1px',
                margin: '0 0 16px 0',
                color: '#ffffff',
              }}
            >
              One AI Workforce for{' '}
              <span
                style={{
                  background: 'linear-gradient(90deg, #34d399 0%, #38bdf8 55%, #818cf8 100%)',
                  WebkitBackgroundClip: 'text',
                  WebkitTextFillColor: 'transparent',
                }}
              >
                Careers, Growth &amp; Hiring.
              </span>
            </h1>

            <p
              style={{
                fontSize: '15.5px',
                lineHeight: 1.65,
                color: '#94a3b8',
                margin: '0 0 22px 0',
                maxWidth: '620px',
              }}
            >
              Pick who you are below to get started in seconds—automate job, visa &amp; scholarship applications,
              discover B2B leads &amp; pitch investors, or run live AI video interviews for your team.
            </p>

            {/* Clear 3-Track Audience Switcher */}
            <div
              style={{
                display: 'inline-flex',
                flexWrap: 'wrap',
                gap: '6px',
                padding: '5px',
                borderRadius: '12px',
                background: 'rgba(15, 23, 42, 0.85)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                marginBottom: '16px',
              }}
            >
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
                    onClick={() => {
                      setAudienceTrack(track.id);
                      setHeroTab(track.tab);
                    }}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '8px',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: '12.5px',
                      fontWeight: 700,
                      background: active ? 'linear-gradient(135deg, #005c4b 0%, #10b981 100%)' : 'transparent',
                      color: active ? '#ffffff' : '#94a3b8',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {track.label}
                  </button>
                );
              })}
            </div>

            {/* Focused Quick Action Cards for Selected Track */}
            <div style={{ marginBottom: '22px' }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))',
                  gap: '10px',
                }}
              >
                {(audienceTrack === 'individuals'
                  ? [
                    {
                      href: '/app',
                      title: 'Start Candidate App',
                      desc: 'Auto-apply to matched jobs, scholarships & visas',
                      badge: '$5.00 Free',
                      icon: Sparkles,
                      accent: '#10b981',
                      bg: 'rgba(16, 185, 129, 0.12)',
                      border: 'rgba(16, 185, 129, 0.38)',
                    },
                    {
                      href: '/vacancies',
                      title: 'Browse Live Vacancies',
                      desc: 'Explore open roles & 1-click AI auto-apply',
                      badge: 'Live Jobs',
                      icon: Briefcase,
                      accent: '#7dd3fc',
                      bg: 'rgba(255, 255, 255, 0.04)',
                      border: 'rgba(255, 255, 255, 0.14)',
                    },
                    {
                      href: NEXORA_WHATSAPP_WA_ME,
                      title: 'Apply via WhatsApp',
                      desc: 'Send your CV & track applications in chat',
                      badge: '24/7 Chat',
                      icon: MessageCircle,
                      accent: '#34d399',
                      bg: 'rgba(255, 255, 255, 0.04)',
                      border: 'rgba(255, 255, 255, 0.14)',
                      external: true,
                    },
                  ]
                  : audienceTrack === 'business'
                    ? [
                      {
                        href: '/app?agent=GROW_BUSINESS',
                        title: 'Grow My Business',
                        desc: 'Find B2B leads, send personalized emails & forms',
                        badge: 'AI Sales',
                        icon: Rocket,
                        accent: '#38bdf8',
                        bg: 'rgba(14, 165, 233, 0.12)',
                        border: 'rgba(56, 189, 248, 0.38)',
                      },
                      {
                        href: '/app?agent=MEETING_AGENT',
                        title: 'Get an AI Meeting Agent',
                        desc: 'Live AI Twin attends Meet, Zoom & Teams for you',
                        badge: fmtHourly(livePricing.hireAgentHourlyRateUsd),
                        icon: Video,
                        accent: '#a78bfa',
                        bg: 'rgba(139, 92, 246, 0.12)',
                        border: 'rgba(167, 139, 250, 0.38)',
                      },
                      {
                        href: '/projects',
                        title: 'Projects & AI Pitch',
                        desc: 'Launch an AI Pitch Room or back real ventures',
                        badge: 'Founders',
                        icon: TrendingUp,
                        accent: '#fbbf24',
                        bg: 'rgba(255, 255, 255, 0.04)',
                        border: 'rgba(255, 255, 255, 0.14)',
                      },
                    ]
                    : [
                      {
                        href: '/company/register',
                        title: 'Register Company / Agency',
                        desc: 'Post jobs & let AI run first-round video interviews',
                        badge: 'Employers',
                        icon: Building2,
                        accent: '#10b981',
                        bg: 'rgba(16, 185, 129, 0.12)',
                        border: 'rgba(16, 185, 129, 0.38)',
                      },
                      {
                        href: '/company/dashboard',
                        title: 'Open Company Portal',
                        desc: 'Review ranked candidate scorecards & transcripts',
                        badge: 'Dashboard',
                        icon: ClipboardCheck,
                        accent: '#7dd3fc',
                        bg: 'rgba(255, 255, 255, 0.04)',
                        border: 'rgba(255, 255, 255, 0.14)',
                      },
                      {
                        href: '/vacancies',
                        title: 'View Public Job Board',
                        desc: 'See how your open roles appear to candidates',
                        badge: 'Live Board',
                        icon: Briefcase,
                        accent: '#a78bfa',
                        bg: 'rgba(255, 255, 255, 0.04)',
                        border: 'rgba(255, 255, 255, 0.14)',
                      },
                    ]
                ).map((card: {
                  href: string;
                  title: string;
                  desc: string;
                  badge: string;
                  icon: typeof Sparkles;
                  accent: string;
                  bg: string;
                  border: string;
                  external?: boolean;
                }) => {
                  const Icon = card.icon;
                  return (
                    <a
                      key={card.href}
                      href={card.href}
                      target={card.external ? '_blank' : undefined}
                      rel={card.external ? 'noopener noreferrer' : undefined}
                      onClick={(e) => {
                        if (!card.external) linkClick(e, card.href);
                      }}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        gap: '10px',
                        padding: '14px',
                        borderRadius: '14px',
                        background: card.bg,
                        border: `1px solid ${card.border}`,
                        textDecoration: 'none',
                        transition: 'transform 0.15s ease, border-color 0.15s ease',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                        <Icon className="w-4 h-4" style={{ color: card.accent, flexShrink: 0 }} />
                        <span
                          style={{
                            fontSize: '10px',
                            fontWeight: 700,
                            color: card.accent,
                            background: 'rgba(15, 23, 42, 0.65)',
                            padding: '2px 8px',
                            borderRadius: '999px',
                            border: `1px solid ${card.border}`,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {card.badge}
                        </span>
                      </div>
                      <div>
                        <div style={{ fontSize: '13.5px', fontWeight: 700, color: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
                          <span>{card.title}</span>
                          <ArrowRight className="w-3.5 h-3.5" style={{ color: card.accent, opacity: 0.9 }} />
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#94a3b8', marginTop: '4px', lineHeight: 1.45 }}>
                          {card.desc}
                        </div>
                      </div>
                    </a>
                  );
                })}
              </div>
            </div>

            {/* Key Metrics Strip */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 110px), 1fr))',
                gap: '12px',
                paddingTop: '18px',
                borderTop: '1px solid rgba(255, 255, 255, 0.08)',
              }}
            >
              {[
                { val: '$5.00 Free', lbl: 'Starter Candidate Credit' },
                { val: '$0.10/job', lbl: 'Morning Autopilot Batch' },
                { val: '$0.50–$2/min', lbl: 'Live AI Video Interviews' },
              ].map((m, i) => (
                <div key={i}>
                  <div style={{ fontSize: '17px', fontWeight: 800, color: '#ffffff' }}>{m.val}</div>
                  <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>{m.lbl}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Right: Interactive Digital Product Console Preview */}
          <div
            style={{
              minWidth: 0,
              borderRadius: '20px',
              background: 'linear-gradient(155deg, rgba(17, 27, 33, 0.94) 0%, rgba(11, 20, 26, 0.98) 100%)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              boxShadow: '0 24px 70px rgba(0, 0, 0, 0.6), 0 0 40px rgba(16, 185, 129, 0.08)',
              overflow: 'hidden',
            }}
          >
            {/* Window Top Bar + Live Mode Switcher */}
            <div
              style={{
                padding: '12px 16px',
                background: 'rgba(11, 20, 26, 0.9)',
                borderBottom: '1px solid rgba(255, 255, 255, 0.07)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: '#ef4444' }} />
                <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: '#f59e0b' }} />
                <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: '#10b981' }} />
                <span style={{ fontSize: '11px', color: '#64748b', fontWeight: 700, marginLeft: '6px' }}>
                  nexora.empirelabs.digital
                </span>
              </div>
              <div style={{ display: 'flex', gap: '4px', background: '#182229', padding: '3px', borderRadius: '8px' }}>
                {(
                  [
                    { id: 'interview', label: 'AI Interview' },
                    { id: 'shortlist', label: 'Company AI' },
                    { id: 'autopilot', label: 'Autopilot' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setHeroTab(t.id)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: '6px',
                      border: 'none',
                      cursor: 'pointer',
                      fontSize: '11px',
                      fontWeight: 700,
                      background: heroTab === t.id ? '#005c4b' : 'transparent',
                      color: heroTab === t.id ? '#ffffff' : '#94a3b8',
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Interactive Preview Body */}
            <div style={{ padding: '20px', minHeight: '340px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '14px' }}>
              {heroTab === 'interview' && (
                <>
                  <div
                    style={{
                      borderRadius: '14px',
                      background: 'radial-gradient(circle at 50% 35%, rgba(16, 185, 129, 0.16), #070d12 75%)',
                      border: '1px solid rgba(16, 185, 129, 0.25)',
                      padding: '18px',
                      position: 'relative',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 800,
                          padding: '3px 9px',
                          borderRadius: '999px',
                          background: 'rgba(16, 185, 129, 0.2)',
                          color: '#34d399',
                        }}
                      >
                        ● LIVE • 04:18 • REC TO EMPLOYER
                      </span>
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 700,
                          padding: '3px 9px',
                          borderRadius: '999px',
                          background: 'rgba(56, 189, 248, 0.16)',
                          color: '#7dd3fc',
                        }}
                      >
                        0 RETAKES • WHITE-LABEL STUDIO
                      </span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '14px' }}>
                      <img
                        src="/images/ai-interviewer-audrey.jpg"
                        alt="Audrey — Photorealistic Human AI Interviewer on Nexora AI"
                        style={{
                          width: '58px',
                          height: '58px',
                          borderRadius: '50%',
                          objectFit: 'cover',
                          border: '2px solid #34d399',
                          boxShadow: '0 0 18px rgba(52, 211, 153, 0.35)',
                          flexShrink: 0,
                          background: '#0b141a',
                        }}
                      />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: '13.5px', fontWeight: 700, color: '#fff' }}>
                          Audrey • Photorealistic Human AI Interviewer
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                          Asking custom employer questions for Senior React Native Developer
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '3px', height: '24px' }}>
                        {[0, 0.15, 0.3, 0.45, 0.2].map((delay, i) => (
                          <div
                            key={i}
                            className="nx-wave-bar"
                            style={{ height: '22px', animationDelay: `${delay}s` }}
                          />
                        ))}
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: '10px',
                        background: 'rgba(32, 44, 51, 0.85)',
                        fontSize: '12px',
                        color: '#e9edef',
                        lineHeight: 1.5,
                      }}
                    >
                      <span style={{ color: '#34d399', fontWeight: 700 }}>Audrey: </span>
                      &ldquo;Walk me through how you diagnosed and resolved a high-severity state management or API bottleneck in production.&rdquo;
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                      Supports <strong style={{ color: '#e2e8f0' }}>Google Live</strong>,{' '}
                      <strong style={{ color: '#e2e8f0' }}>Tavus Human</strong> &amp;{' '}
                      <strong style={{ color: '#e2e8f0' }}>Nuance</strong>
                    </div>
                    <a
                      href="/company/register"
                      onClick={(e) => linkClick(e, '/company/register')}
                      style={{
                        fontSize: '12px',
                        fontWeight: 700,
                        color: '#34d399',
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      Try in Company Portal <ArrowRight className="w-3.5 h-3.5" />
                    </a>
                  </div>
                </>
              )}

              {heroTab === 'shortlist' && (
                <>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {[
                      { name: 'Thabo Mokoena', score: '94%', role: 'Senior Full-Stack Engineer', badge: 'Verified Transcript • 93%' },
                      { name: 'Amara Okafor', score: '89%', role: 'Cloud DevOps Architect', badge: 'AI Video Interview Completed' },
                      { name: 'Lameck Ndhlovu', score: '86%', role: 'React Native Lead', badge: 'CV + Verified PDF Ready' },
                    ].map((c, i) => (
                      <div
                        key={i}
                        style={{
                          padding: '12px 14px',
                          borderRadius: '12px',
                          background: '#111b21',
                          border: '1px solid rgba(255, 255, 255, 0.08)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: '13px', fontWeight: 700, color: '#fff' }}>{c.name}</div>
                          <div style={{ fontSize: '11px', color: '#94a3b8' }}>{c.role} • {c.badge}</div>
                        </div>
                        <span
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 800,
                            padding: '4px 10px',
                            borderRadius: '999px',
                            background: 'rgba(16, 185, 129, 0.18)',
                            color: '#6ee7b7',
                          }}
                        >
                          {c.score} Match
                        </span>
                      </div>
                    ))}
                  </div>
                  <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                    1-click <strong style={{ color: '#e2e8f0' }}>Schedule AI Interview</strong> → Recording delivered exclusively to your recruiter dashboard.
                  </div>
                </>
              )}

              {heroTab === 'autopilot' && (
                <>
                  <div
                    style={{
                      padding: '16px',
                      borderRadius: '14px',
                      background: 'rgba(16, 185, 129, 0.09)',
                      border: '1px solid rgba(16, 185, 129, 0.3)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 800, color: '#fff' }}>
                        <NexoraIcon size={20} active />
                        <span>Morning Autopilot Active</span>
                      </span>
                      <span style={{ fontSize: '11px', fontWeight: 700, color: '#34d399' }}>08:00 Daily • $0.10/job</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12px', color: '#cbd5e1' }}>
                      <div>✓ Tailored CV &amp; custom pitch sent to 10 verified employers</div>
                      <div>✓ Zero duplicate companies across all sessions</div>
                      <div>✓ Automatic free 4-day follow-up on unopened threads</div>
                      <div>✓ Automatic credit refund on bounced emails</div>
                    </div>
                  </div>
                  <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                    Stops automatically the moment you click <strong style={{ color: '#34d399' }}>I Got Hired</strong> or pause.
                  </div>
                </>
              )}
            </div>
          </div>
        </section>

        {/* ==================== 2B. COMPREHENSIVE VISUAL DEEP-DIVE WITH DIAGRAMS ==================== */}
        <LandingEcosystemDeepDive
          onNavigate={onNavigate}
          tavusHourlyRateUsd={livePricing.tavusHourlyRateUsd}
          jobAgentPerSubmissionUsd={livePricing.jobAgentPerSubmissionUsd}
        />

        {/* ==================== 3. FLAGSHIP: LIVE AI VIDEO INTERVIEWS ==================== */}
        <section id="ai-interviews" style={{ maxWidth: '1440px', margin: '0 auto', padding: '48px clamp(16px, 3vw, 28px)' }}>
          <div style={{ textAlign: 'center', marginBottom: '42px' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '11.5px',
                fontWeight: 800,
                color: '#34d399',
                textTransform: 'uppercase',
                letterSpacing: '1.2px',
                marginBottom: '10px',
              }}
            >
              <Video className="w-3.5 h-3.5" />
              <span>AI Interview Studio for Companies &amp; Recruiters</span>
            </div>
            <h2 style={{ fontSize: 'clamp(26px, 3.6vw, 38px)', fontWeight: 800, color: '#ffffff', margin: '0 0 12px 0' }}>
              Interview 100 Candidates Before Your Team Spends 1 Minute
            </h2>
            <p style={{ color: '#94a3b8', fontSize: '15px', maxWidth: '720px', margin: '0 auto', lineHeight: 1.65 }}>
              When scheduling any interview in the Company Portal, enter your exact questions, choose your AI interview
              engine, and set retake limits. Usage is billed transparently per minute on your monthly Paystack invoice —
              zero monthly subscription required.
            </p>
          </div>

          {/* Editorial Live AI Video Interview Studio Visual */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 310px), 1fr))',
              gap: '22px',
              alignItems: 'stretch',
              marginBottom: '26px',
            }}
          >
            <div className="nx-landing-img-frame" style={{ minHeight: '280px' }}>
              <img
                src="/images/ai-interview-studio.jpg"
                alt="Candidate speaking with a photorealistic AI interviewer inside the Nexora AI Video Interview Studio"
                loading="lazy"
                style={{ width: '100%', height: '100%', minHeight: '280px', maxHeight: '360px', objectFit: 'cover' }}
              />
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  background:
                    'linear-gradient(180deg, rgba(5, 9, 14, 0.05) 35%, rgba(5, 9, 14, 0.88) 100%)',
                  pointerEvents: 'none',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: '16px',
                  right: '16px',
                  bottom: '16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  flexWrap: 'wrap',
                }}
              >
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 800,
                    padding: '5px 11px',
                    borderRadius: '999px',
                    background: 'rgba(5, 9, 14, 0.78)',
                    border: '1px solid rgba(52, 211, 153, 0.4)',
                    color: '#6ee7b7',
                    backdropFilter: 'blur(8px)',
                  }}
                >
                  ● WHITE-LABEL AI STUDIO • HD VIDEO + DUAL AUDIO
                </span>
                <span style={{ fontSize: '11.5px', color: '#cbd5e1', fontWeight: 600 }}>
                  Zero 3rd-party lobby or downloads
                </span>
              </div>
            </div>

            <div
              className="nx-glass-card"
              style={{
                padding: '24px',
                borderRadius: '20px',
                borderColor: 'rgba(16, 185, 129, 0.28)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: '16px',
              }}
            >
              <div>
                <div style={{ fontSize: '11px', fontWeight: 800, color: '#38bdf8', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: '8px' }}>
                  How Employer AI Screening Works
                </div>
                <h3 style={{ fontSize: '20px', fontWeight: 800, color: '#ffffff', margin: '0 0 14px 0', lineHeight: 1.25 }}>
                  From Shortlisted CV to Recorded Interview in 3 Clicks
                </h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {[
                    {
                      step: '01',
                      title: 'Enter Your Exact Questions',
                      text: 'Paste technical, behavioral, or role-specific prompts and lock retake limits (default 0).',
                    },
                    {
                      step: '02',
                      title: 'Candidate Joins White-Label Studio',
                      text: 'Audrey, Shane, Emily, or Gemini Live conducts a natural real-time camera & voice session.',
                    },
                    {
                      step: '03',
                      title: 'Employer-Only Video & Billing',
                      text: 'Encrypted WebM recordings land directly in your dashboard — pay only for actual minutes used.',
                    },
                  ].map((s) => (
                    <div key={s.step} style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: 800,
                          padding: '4px 8px',
                          borderRadius: '8px',
                          background: 'rgba(16, 185, 129, 0.16)',
                          border: '1px solid rgba(16, 185, 129, 0.35)',
                          color: '#6ee7b7',
                          flexShrink: 0,
                        }}
                      >
                        {s.step}
                      </span>
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 700, color: '#ffffff' }}>{s.title}</div>
                        <div style={{ fontSize: '12px', color: '#94a3b8', lineHeight: 1.5, marginTop: '2px' }}>{s.text}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <a
                href="/company/register"
                onClick={(e) => linkClick(e, '/company/register')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  padding: '11px 18px',
                  borderRadius: '11px',
                  background: 'linear-gradient(135deg, #005c4b 0%, #10b981 100%)',
                  color: '#ffffff',
                  textDecoration: 'none',
                  fontWeight: 700,
                  fontSize: '13px',
                }}
              >
                <span>Schedule Your First AI Interview</span>
                <ArrowRight className="w-4 h-4" />
              </a>
            </div>
          </div>

          {/* 4 Meeting Engine Cards */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 255px), 1fr))',
              gap: '18px',
              marginBottom: '26px',
            }}
          >
            {[
              {
                icon: Mic,
                badge: 'FASTEST VALUE',
                name: 'Google Live AI',
                price: '$0.50',
                unit: '/ min',
                desc: 'Real-time native audio + webcam screening powered by Gemini Live. Natural barge-in interruptions, live captions, and instant employer questions.',
                bullets: ['Custom employer questions prompt', 'Real-time voice & 1 FPS vision', 'Auto cloud recording to employer'],
              },
              {
                icon: Video,
                badge: 'PHOTOREALISTIC HUMAN',
                featured: true,
                name: 'Tavus Human AI',
                price: '$2.00',
                unit: '/ min',
                desc: 'Lifelike Phoenix-4.5 real human video interviewers (Audrey, Shane, Emily, Lucy, Joyce) running inside our white-label Nexora Studio.',
                bullets: ['100% real human face & eye contact', 'Zero 3rd-party branding or lobby', 'Dual-voice HD recording + transcript'],
              },
              {
                icon: Sparkles,
                badge: 'FULL-DUPLEX PERSONA',
                name: 'Nuance AI Video',
                price: '$2.00',
                unit: '/ min',
                desc: 'Sub-500ms expressive interactive video personas (Sonia, Mira, Sam) that nod, react in real time, and hold natural conversational flow.',
                bullets: ['Sub-500ms full-duplex reactions', 'Expressive non-verbal listening', 'Auto cloud recording + transcript'],
              },
              {
                icon: CalendarDays,
                badge: 'BRING YOUR OWN LINK',
                name: 'External Meeting',
                price: 'Free',
                unit: '',
                desc: 'Prefer to interview live yourself? Paste your Google Meet, Zoom, Microsoft Teams, or auto-generated Jitsi link with instant calendar invites.',
                bullets: ['Google Calendar + .ics attachment', 'In-person & telephone supported', 'Zero per-minute cost'],
              },
            ].map((eng, idx) => {
              const Icon = eng.icon;
              return (
                <div
                  key={idx}
                  className="nx-glass-card"
                  style={{
                    padding: '24px',
                    borderRadius: '18px',
                    borderColor: eng.featured ? 'rgba(16, 185, 129, 0.5)' : 'rgba(255, 255, 255, 0.08)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    position: 'relative',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
                      <div
                        style={{
                          width: '38px',
                          height: '38px',
                          borderRadius: '11px',
                          background: 'linear-gradient(135deg, #005c4b, #10b981)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Icon className="w-4 h-4 text-white" />
                      </div>
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 800,
                          padding: '3px 9px',
                          borderRadius: '999px',
                          background: eng.featured ? 'rgba(16, 185, 129, 0.2)' : 'rgba(56, 189, 248, 0.14)',
                          color: eng.featured ? '#34d399' : '#7dd3fc',
                        }}
                      >
                        {eng.badge}
                      </span>
                    </div>

                    <h3 style={{ fontSize: '17px', fontWeight: 800, color: '#ffffff', margin: '0 0 6px 0' }}>
                      {eng.name}
                    </h3>
                    <div style={{ marginBottom: '12px' }}>
                      <span style={{ fontSize: '26px', fontWeight: 800, color: '#34d399' }}>{eng.price}</span>
                      {eng.unit && <span style={{ fontSize: '12.5px', color: '#94a3b8', marginLeft: '4px' }}>{eng.unit}</span>}
                    </div>
                    <p style={{ fontSize: '13px', lineHeight: 1.6, color: '#94a3b8', margin: '0 0 16px 0' }}>
                      {eng.desc}
                    </p>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '7px', paddingTop: '14px', borderTop: '1px solid rgba(255,255,255,0.07)' }}>
                    {eng.bullets.map((b, bi) => (
                      <div key={bi} style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12px', color: '#cbd5e1' }}>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" style={{ flexShrink: 0 }} />
                        <span>{b}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Recruiter Controls Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
              gap: '12px',
              padding: '18px 20px',
              borderRadius: '16px',
              background: 'rgba(17, 27, 33, 0.72)',
              border: '1px solid rgba(16, 185, 129, 0.25)',
            }}
          >
            {[
              { icon: Lock, title: 'Employer-Only Recordings', desc: 'Videos auto-upload to cloud storage exclusively for your hiring team — candidates cannot download or tamper.' },
              { icon: ShieldCheck, title: 'Strict Retake Limits', desc: 'Default 0 retakes (or allow 1–3). Server-enforced so every candidate gets a fair, controlled evaluation.' },
              { icon: ClipboardCheck, title: 'Your Exact Questions', desc: 'Type your custom technical or behavioral questions once — fed directly into Google Live, Tavus, or Nuance.' },
              { icon: CreditCard, title: 'Monthly Invoice Billing', desc: 'Only pay for actual interview minutes completed, consolidated onto your monthly Paystack invoice.' },
            ].map((item, idx) => {
              const Icon = item.icon;
              return (
                <div key={idx} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                  <Icon className="w-4 h-4 text-emerald-400" style={{ marginTop: '2px', flexShrink: 0 }} />
                  <div>
                    <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#ffffff' }}>{item.title}</div>
                    <div style={{ fontSize: '11.5px', color: '#94a3b8', lineHeight: 1.5, marginTop: '2px' }}>{item.desc}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* ==================== 4. TWO-SIDED PLATFORM (TABBED BENTO) ==================== */}
        <section id="platform" style={{ maxWidth: '1440px', margin: '0 auto', padding: '44px clamp(16px, 3vw, 28px)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px', marginBottom: '28px' }}>
            <div>
              <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#38bdf8', textTransform: 'uppercase', letterSpacing: '1px', marginBottom: '6px' }}>
                Two-Sided Digital Ecosystem
              </div>
              <h2 style={{ fontSize: '28px', fontWeight: 800, color: '#ffffff', margin: 0 }}>
                Built for Both Hiring Teams &amp; Ambitious Talent
              </h2>
            </div>

            <div
              style={{
                display: 'inline-flex',
                padding: '4px',
                borderRadius: '12px',
                background: '#111b21',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <button
                type="button"
                onClick={() => setAudienceTab('candidates')}
                style={{
                  padding: '9px 18px',
                  borderRadius: '9px',
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: '13px',
                  fontWeight: 700,
                  background: audienceTab === 'candidates' ? '#005c4b' : 'transparent',
                  color: audienceTab === 'candidates' ? '#fff' : '#94a3b8',
                }}
              >
                For Candidates &amp; Talent
              </button>
              <button
                type="button"
                onClick={() => setAudienceTab('companies')}
                style={{
                  padding: '9px 18px',
                  borderRadius: '9px',
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: '13px',
                  fontWeight: 700,
                  background: audienceTab === 'companies' ? '#005c4b' : 'transparent',
                  color: audienceTab === 'companies' ? '#fff' : '#94a3b8',
                }}
              >
                For Companies &amp; Recruiters
              </button>
            </div>
          </div>

          {/* Editorial Two-Sided Talent & Hiring Team Visual Banner */}
          <div className="nx-landing-img-frame" style={{ marginBottom: '22px', height: '270px' }}>
            <img
              src="/images/talent-ecosystem-visual.jpg"
              alt="Hiring teams and global talent connecting through AI-scored CVs and verified transcripts on Nexora AI"
              loading="lazy"
              style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center 32%' }}
            />
            <div
              style={{
                position: 'absolute',
                inset: 0,
                background:
                  'linear-gradient(90deg, rgba(5, 9, 14, 0.86) 0%, rgba(5, 9, 14, 0.35) 55%, rgba(5, 9, 14, 0.72) 100%)',
                pointerEvents: 'none',
              }}
            />
            <div
              style={{
                position: 'absolute',
                inset: 0,
                padding: '24px 28px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ maxWidth: '480px' }}>
                <span
                  style={{
                    display: 'inline-block',
                    fontSize: '10.5px',
                    fontWeight: 800,
                    letterSpacing: '0.9px',
                    textTransform: 'uppercase',
                    color: '#6ee7b7',
                    marginBottom: '6px',
                  }}
                >
                  AI-Verified Outreach &amp; Talent Matching
                </span>
                <div style={{ fontSize: 'clamp(18px, 2.3vw, 24px)', fontWeight: 800, color: '#ffffff', lineHeight: 1.22 }}>
                  Verified Hiring Emails, Active LinkedIn &amp; Global Feeds, and 0–100% Ranked Shortlists
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {[
                  'AI Email Gatekeeper + MX Check',
                  'LinkedIn & Global Job Feeds',
                  'Verified Skills Transcripts',
                  '90/10 Success-Only Paystack Split',
                ].map((tag) => (
                  <span
                    key={tag}
                    style={{
                      fontSize: '11px',
                      fontWeight: 700,
                      padding: '5px 11px',
                      borderRadius: '999px',
                      background: 'rgba(5, 9, 14, 0.74)',
                      border: '1px solid rgba(255, 255, 255, 0.14)',
                      color: '#e2e8f0',
                      backdropFilter: 'blur(8px)',
                    }}
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))',
              gap: '18px',
            }}
          >
            {(audienceTab === 'companies'
              ? [
                {
                  icon: Award,
                  title: '0–100% AI CV Scoring',
                  desc: 'Every incoming CV PDF is automatically parsed and ranked against your role requirements with AI strengths and gap summaries.',
                },
                {
                  icon: Video,
                  title: 'White-Label AI Video Screening',
                  desc: 'Schedule Google Live, Tavus Human, or Nuance AI interviews in 1 click and review saved recordings directly in your dashboard.',
                },
                {
                  icon: ShieldCheck,
                  title: 'Transcript-Gated Shortlisting',
                  desc: 'Require a Verified Skills Assessment Transcript so only proven, pre-tested candidates enter your shortlist.',
                },
                {
                  icon: CreditCard,
                  title: 'Zero Markup 90/10 CTC Split',
                  desc: 'Set your Max Monthly Budget (CTC). Your hire gets 90% and Nexora invoices 10% via Paystack — only after you hire.',
                },
                {
                  icon: Users,
                  title: 'Instant Talent Matching',
                  desc: 'Publishing a vacancy automatically matches verified candidates in the Nexora pool so you can invite them to interview immediately.',
                },
                {
                  icon: Bot,
                  title: 'Staffing, EOR & Payroll Ready',
                  desc: 'Manage placements, contracts, timesheets, and multi-user recruiter roles inside one unified Company Portal.',
                },
              ]
              : [
                {
                  icon: Zap,
                  title: 'Morning Autopilot ($0.10/job)',
                  desc: 'Applies to 10 fresh, zero-duplicate matching jobs every morning at 08:00 with tailored pitches and free 4-day follow-ups.',
                },
                {
                  icon: ClipboardCheck,
                  title: '1 Verified Transcript per Agent',
                  desc: 'Take a timed 15-question AI assessment tailored to your CV & role. Retaking replaces your old transcript with your latest score.',
                },
                {
                  icon: FolderLock,
                  title: 'Grouped Supporting Docs Vault',
                  desc: 'Store your original CV, ID/Passport, Certificates, Academic Transcripts, or Pitch Deck once and attach to any application.',
                },
                {
                  icon: Mail,
                  title: 'WhatsApp-Style Reply Inbox',
                  desc: 'Strict REF-tracked threads filter out spam so you chat directly with employers and see interview invites instantly.',
                },
                {
                  icon: CalendarDays,
                  title: '4-Tab Interviews Hub',
                  desc: 'Join AI Video Interviews, track Scheduled, Completed, Detected from Emails, and Cancelled interviews in one place.',
                },
                {
                  icon: FileCheck,
                  title: 'Bounce Protection & Refunds',
                  desc: 'Original CV preserved without overwriting, plus automatic credit refunds if an outreach email ever bounces.',
                },
              ]
            ).map((card, i) => {
              const Icon = card.icon;
              return (
                <div key={i} className="nx-glass-card" style={{ padding: '24px', borderRadius: '16px' }}>
                  <Icon className="w-5 h-5 text-emerald-400" style={{ marginBottom: '12px' }} />
                  <h3 style={{ fontSize: '15.5px', fontWeight: 700, color: '#ffffff', margin: '0 0 8px 0' }}>
                    {card.title}
                  </h3>
                  <p style={{ fontSize: '13px', lineHeight: 1.6, color: '#94a3b8', margin: 0 }}>{card.desc}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* ==================== 5. SIX AUTONOMOUS SPECIALIST AGENTS ==================== */}
        <section id="agents" style={{ maxWidth: '1440px', margin: '0 auto', padding: '44px clamp(16px, 3vw, 28px)' }}>
          <div style={{ textAlign: 'center', marginBottom: '36px' }}>
            <h2 style={{ fontSize: '28px', fontWeight: 800, color: '#ffffff', margin: '0 0 10px 0' }}>
              Six Autonomous Specialist Agents
            </h2>
            <p style={{ color: '#94a3b8', fontSize: '14.5px', maxWidth: '720px', margin: '0 auto' }}>
              One unified Nexora account and credit wallet. Every user starts with{' '}
              <strong style={{ color: '#34d399' }}>$5.00 free credit</strong> for job, visa, scholarship, investor,
              and <strong style={{ color: '#7dd3fc' }}>B2B lead generation &amp; sales outreach</strong> — plus
              on-demand <strong style={{ color: '#c4b5fd' }}>photorealistic AI Meeting Agents</strong> with voice cloning
              for live Google Meet, Zoom, and Teams calls.
            </p>
          </div>

          <div
            className="nx-landing-img-frame"
            style={{
              marginBottom: '22px',
              borderColor: 'rgba(56, 189, 248, 0.24)',
              maxHeight: '250px',
            }}
          >
            <img
              src="/images/autonomous-agents-visual.svg"
              alt="Four interconnected Nexora AI autonomous specialist agents: Employment, Relocation & Visas, Investments, and Scholarships"
              loading="lazy"
              style={{ width: '100%', height: '220px', objectFit: 'cover' }}
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 255px), 1fr))',
              gap: '18px',
            }}
          >
            {[
              {
                icon: Briefcase,
                name: 'Employment & Staffing',
                price: `${fmtUsd(livePricing.jobAgentPerSubmissionUsd)} / submission`,
                desc: 'Matches your CV across partner companies + global & African job feeds for any profession, drafts tailored pitches, and tracks replies.',
                targetPath: '/app?agent=JOB_AGENT',
                accent: 'emerald' as const,
              },
              {
                icon: Plane,
                name: 'Relocate Abroad & Visas',
                price: `${fmtUsd(livePricing.visaAgentPerSubmissionUsd)} / submission`,
                desc: 'Pairs your Passport, Police Clearance & Relocation Transcript with licensed visa-sponsoring employers and agencies.',
                targetPath: '/app?agent=VISA_AGENT',
                accent: 'emerald' as const,
              },
              {
                icon: TrendingUp,
                name: 'Investments & Funding',
                price: `${fmtUsd(livePricing.investorAgentPerSubmissionUsd)} / submission`,
                desc: 'Attaches your Pitch Deck, Interactive AI Pitch Room & Conflict Shield to target matched VCs, angel syndicates, and accelerators.',
                targetPath: '/app?agent=INVESTOR_AGENT',
                accent: 'emerald' as const,
              },
              {
                icon: GraduationCap,
                name: 'Scholarships & Study',
                price: `${fmtUsd(livePricing.educationAgentPerSubmissionUsd)} / submission`,
                desc: 'Combines your Academic Transcripts, Motivation Letter & Assessment with global postgraduate funding committees.',
                targetPath: '/app?agent=EDUCATION_AGENT',
                accent: 'emerald' as const,
              },
              {
                icon: Rocket,
                name: 'Grow My Business (AI Sales & Lead Gen)',
                price: `${fmtUsd(livePricing.businessAgentPerSubmissionUsd, '$0.50')} / lead`,
                desc: 'Discovers B2B decision-makers daily (Review or Auto-Send up to 50/day), generates a 2-page Brochure PDF, hosts a Live AI Twin Sales Room, handles FAQ auto-replies & sends WhatsApp Boss Reports.',
                targetPath: '/app?agent=GROW_BUSINESS',
                accent: 'cyan' as const,
              },
              {
                icon: Video,
                name: 'AI Meeting Agents (Google Meet / Zoom)',
                price: `${fmtHourly(livePricing.hireAgentHourlyRateUsd)} • Unused Mins Refunded`,
                desc: 'Pick from lifelike avatars or train your own face + cloned voice to host client demos, investor pitches, sales calls, and team standups with full transcripts.',
                targetPath: '/app?agent=MEETING_AGENT',
                accent: 'violet' as const,
              },
            ].map((agent, idx) => {
              const Icon = agent.icon;
              const isMeeting = agent.accent === 'violet';
              const isBusiness = agent.accent === 'cyan';
              return (
                <div
                  key={idx}
                  className="nx-glass-card"
                  style={{
                    padding: '24px',
                    borderRadius: '16px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    borderColor: isMeeting
                      ? 'rgba(139, 92, 246, 0.38)'
                      : isBusiness
                        ? 'rgba(56, 189, 248, 0.42)'
                        : undefined,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '14px' }}>
                      <Icon
                        className={`w-5 h-5 ${isMeeting ? 'text-violet-300' : isBusiness ? 'text-sky-300' : 'text-emerald-400'
                          }`}
                      />
                      <span
                        style={{
                          fontSize: '10.5px',
                          fontWeight: 700,
                          padding: '3px 9px',
                          borderRadius: '999px',
                          background: isMeeting
                            ? 'rgba(139, 92, 246, 0.16)'
                            : isBusiness
                              ? 'rgba(14, 165, 233, 0.16)'
                              : 'rgba(16, 185, 129, 0.14)',
                          border: isMeeting
                            ? '1px solid rgba(167, 139, 250, 0.36)'
                            : isBusiness
                              ? '1px solid rgba(56, 189, 248, 0.4)'
                              : '1px solid rgba(16, 185, 129, 0.32)',
                          color: isMeeting ? '#ddd6fe' : isBusiness ? '#bae6fd' : '#6ee7b7',
                        }}
                      >
                        {agent.price}
                      </span>
                    </div>
                    <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#ffffff', margin: '0 0 8px 0' }}>
                      {agent.name}
                    </h3>
                    <p style={{ fontSize: '13px', lineHeight: 1.6, color: '#94a3b8', margin: '0 0 18px 0' }}>
                      {agent.desc}
                    </p>
                  </div>
                  <a
                    href={agent.targetPath}
                    onClick={(e) => linkClick(e, agent.targetPath)}
                    style={{
                      color: isMeeting ? '#c4b5fd' : isBusiness ? '#7dd3fc' : '#34d399',
                      textDecoration: 'none',
                      fontSize: '13px',
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <span>
                      {isMeeting
                        ? 'Choose Your AI Avatar'
                        : isBusiness
                          ? 'Launch Lead Gen Agent'
                          : 'Launch Agent'}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </a>
                </div>
              );
            })}
          </div>

          {/* Dedicated AI Meeting Agents & Voice Cloning Feature Strip */}
          <div
            style={{
              marginTop: '24px',
              padding: '24px 26px',
              borderRadius: '18px',
              background: 'linear-gradient(135deg, rgba(139, 92, 246, 0.14) 0%, rgba(16, 185, 129, 0.1) 100%)',
              border: '1px solid rgba(167, 139, 250, 0.3)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '20px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ maxWidth: '720px' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '11px',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.07em',
                  color: '#c4b5fd',
                  marginBottom: '6px',
                }}
              >
                <Mic className="w-3.5 h-3.5" />
                <span>NEW • Photorealistic Meeting Agents + Browser Voice Cloning</span>
              </div>
              <h3 style={{ margin: '0 0 6px', fontSize: '19px', fontWeight: 800, color: '#ffffff' }}>
                Send a Lifelike AI Agent to Google Meet, Zoom &amp; Teams — Using Your Own Credits
              </h3>
              <p style={{ margin: 0, fontSize: '13.5px', lineHeight: 1.6, color: '#cbd5e1' }}>
                Select from <strong>16 photorealistic human avatars</strong> right inside the chat, record a 30-second
                sample to <strong>clone your own voice for free</strong>, or train a custom portrait/video avatar ($49).
                Built for <strong>sales demos, client onboarding, and team standups</strong> with transparent AI
                disclosure, post-call transcripts, and automatic refunds for unused minutes.
              </p>
            </div>
            <a
              href="/app?agent=MEETING_AGENT"
              onClick={(e) => linkClick(e, '/app?agent=MEETING_AGENT')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '13px 22px',
                borderRadius: '12px',
                background: 'linear-gradient(135deg, #8b5cf6 0%, #10b981 100%)',
                color: '#ffffff',
                textDecoration: 'none',
                fontWeight: 800,
                fontSize: '13.5px',
                whiteSpace: 'nowrap',
              }}
            >
              <Video className="w-4 h-4" />
              <span>
                Get an AI Agent
                {livePricing.hireAgentHourlyRateUsd !== null
                  ? ` ($${livePricing.hireAgentHourlyRateUsd.toFixed(2)}/hr)`
                  : ''}
              </span>
              <ArrowRight className="w-4 h-4" />
            </a>
          </div>

          {/* Dedicated Grow My Business — Autonomous B2B Lead Gen & AI Sales Room Feature Strip */}
          <div
            style={{
              marginTop: '18px',
              padding: '24px 26px',
              borderRadius: '18px',
              background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.14) 0%, rgba(14, 165, 233, 0.12) 100%)',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '20px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ maxWidth: '720px' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '11px',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.07em',
                  color: '#7dd3fc',
                  marginBottom: '6px',
                }}
              >
                <Rocket className="w-3.5 h-3.5" />
                <span>NEW • Autonomous B2B Lead Generation &amp; Live AI Sales Room</span>
              </div>
              <h3 style={{ margin: '0 0 6px', fontSize: '19px', fontWeight: 800, color: '#ffffff' }}>
                Grow My Business — Automated Client Acquisition on Autopilot
              </h3>
              <p style={{ margin: 0, fontSize: '13.5px', lineHeight: 1.6, color: '#cbd5e1' }}>
                Target ideal customers by industry and region with a custom{' '}
                <strong>2-page Brochure PDF</strong>, switch anytime between{' '}
                <strong>Review Before Sending</strong> and full <strong>Auto-Send (1–50 leads/day)</strong>, invite
                prospects into your interactive <strong>Representative AI Twin Sales Room</strong>, automate FAQ replies
                &amp; follow-ups, and receive daily summaries via <strong>WhatsApp Boss Reports</strong>.
              </p>
            </div>
            <a
              href="/app?agent=GROW_BUSINESS"
              onClick={(e) => linkClick(e, '/app?agent=GROW_BUSINESS')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '13px 22px',
                borderRadius: '12px',
                background: 'linear-gradient(135deg, #10b981 0%, #0284c7 100%)',
                color: '#ffffff',
                textDecoration: 'none',
                fontWeight: 800,
                fontSize: '13.5px',
                whiteSpace: 'nowrap',
              }}
            >
              <Rocket className="w-4 h-4" />
              <span>
                Launch Grow My Business ({fmtUsd(livePricing.businessAgentPerSubmissionUsd, '$0.50')}/lead)
              </span>
              <ArrowRight className="w-4 h-4" />
            </a>
          </div>
        </section>

        {/* ==================== 5B. NEXORA AI ON WHATSAPP ==================== */}
        <section id="whatsapp" style={{ maxWidth: '1440px', margin: '0 auto', padding: '24px clamp(16px, 3vw, 28px) 64px' }}>
          <div
            style={{
              borderRadius: '24px',
              padding: 'clamp(24px, 4vw, 44px)',
              background:
                'linear-gradient(145deg, rgba(6, 78, 59, 0.28) 0%, rgba(15, 23, 34, 0.94) 48%, rgba(14, 165, 233, 0.12) 100%)',
              border: '1px solid rgba(16, 185, 129, 0.34)',
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.48)',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 310px), 1fr))',
              gap: '36px',
              alignItems: 'center',
            }}
          >
            {/* Left: Feature Overview & CTAs */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  alignSelf: 'flex-start',
                  padding: '6px 14px',
                  borderRadius: '999px',
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(52, 211, 153, 0.38)',
                  color: '#6ee7b7',
                  fontSize: '11.5px',
                  fontWeight: 700,
                  letterSpacing: '0.04em',
                  textTransform: 'uppercase',
                }}
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>LIVE ON OFFICIAL WHATSAPP • {NEXORA_WHATSAPP_NUMBER_DISPLAY}</span>
              </div>

              <h2
                style={{
                  margin: 0,
                  fontSize: 'clamp(24px, 3.2vw, 34px)',
                  fontWeight: 800,
                  lineHeight: 1.15,
                  color: '#ffffff',
                  letterSpacing: '-0.5px',
                }}
              >
                Interact with Nexora AI Directly on{' '}
                <span style={{ color: '#34d399' }}>WhatsApp</span>
              </h2>

              <p
                style={{
                  margin: 0,
                  fontSize: '14.5px',
                  lineHeight: 1.68,
                  color: '#cbd5e1',
                }}
              >
                Prefer chatting on your phone? Message our verified company number{' '}
                <strong style={{ color: '#ffffff' }}>{NEXORA_WHATSAPP_NUMBER_DISPLAY}</strong> to access all 5
                autonomous AI agents with interactive dropdown menus, voice notes, CV &amp; photo uploads,
                direct PDF delivery, and full real-time sync with your Web account.
              </p>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))',
                  gap: '12px',
                  marginTop: '4px',
                }}
              >
                {[
                  {
                    title: 'All 5 AI Agents via Dropdown',
                    desc: 'Jobs, Visas, Investor Pitch Studio, Scholarships & AI Video Meetings from one clean WhatsApp menu.',
                  },
                  {
                    title: 'Reuse or Redesign CVs with AI',
                    desc: 'Access saved Web CVs & documents, redesign them with AI, receive PDFs in chat, and pick exact submission counts.',
                  },
                  {
                    title: 'Full Account & Task History',
                    desc: 'Log in once to bring over your saved documents, read previous task messages, continue sessions & share one wallet.',
                  },
                  {
                    title: 'Voice Notes, Investor Grill & Top-Up',
                    desc: 'Send voice notes, stress-test pitches with 3 AI VC Partners, toggle Morning Autopilot & top up via Paystack.',
                  },
                ].map((item, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: '14px 16px',
                      borderRadius: '14px',
                      background: 'rgba(11, 20, 26, 0.72)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '7px',
                        fontSize: '13px',
                        fontWeight: 700,
                        color: '#ffffff',
                      }}
                    >
                      <CheckCircle2 className="w-4 h-4" style={{ color: '#34d399', flexShrink: 0 }} />
                      <span>{item.title}</span>
                    </div>
                    <p style={{ margin: 0, fontSize: '12px', lineHeight: 1.55, color: '#94a3b8' }}>
                      {item.desc}
                    </p>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginTop: '6px' }}>
                <a
                  href={NEXORA_WHATSAPP_WA_ME}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '9px',
                    padding: '13px 24px',
                    borderRadius: '12px',
                    background: 'linear-gradient(135deg, #005c4b 0%, #10b981 100%)',
                    color: '#ffffff',
                    textDecoration: 'none',
                    fontWeight: 700,
                    fontSize: '14px',
                    boxShadow: '0 10px 28px rgba(16, 185, 129, 0.34)',
                  }}
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Start on WhatsApp ({NEXORA_WHATSAPP_NUMBER_DISPLAY})</span>
                  <ArrowRight className="w-4 h-4" />
                </a>
                <a
                  href="/app"
                  onClick={(e) => linkClick(e, '/app')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '13px 20px',
                    borderRadius: '12px',
                    background: 'rgba(255, 255, 255, 0.06)',
                    border: '1px solid rgba(255, 255, 255, 0.16)',
                    color: '#e2e8f0',
                    textDecoration: 'none',
                    fontWeight: 700,
                    fontSize: '13.5px',
                  }}
                >
                  <span>Link Existing Web Account</span>
                </a>
              </div>
            </div>

            {/* Right: Sleek Official WhatsApp Chat Preview */}
            <div
              style={{
                borderRadius: '22px',
                background: '#0b141a',
                border: '1px solid rgba(52, 211, 153, 0.3)',
                boxShadow: '0 22px 54px rgba(0, 0, 0, 0.55)',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              {/* WhatsApp Header */}
              <div
                style={{
                  padding: '14px 18px',
                  background: '#16222a',
                  borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '11px' }}>
                  <div
                    style={{
                      width: '38px',
                      height: '38px',
                      borderRadius: '50%',
                      background: 'rgba(16, 185, 129, 0.15)',
                      border: '1px solid rgba(52, 211, 153, 0.45)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <NexoraIcon size={22} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontSize: '13.5px',
                        fontWeight: 700,
                        color: '#ffffff',
                      }}
                    >
                      <span>Nexora AI</span>
                      <ShieldCheck className="w-3.5 h-3.5" style={{ color: '#34d399' }} />
                    </div>
                    <span style={{ fontSize: '11px', color: '#94a3b8' }}>
                      {NEXORA_WHATSAPP_NUMBER_DISPLAY} • Official Business Account
                    </span>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: '10.5px',
                    fontWeight: 700,
                    padding: '3px 9px',
                    borderRadius: '6px',
                    background: 'rgba(16, 185, 129, 0.16)',
                    border: '1px solid rgba(52, 211, 153, 0.35)',
                    color: '#6ee7b7',
                    flexShrink: 0,
                  }}
                >
                  LIVE
                </span>
              </div>

              {/* Chat Bubbles */}
              <div
                style={{
                  padding: '18px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                  background:
                    'radial-gradient(circle at 85% 15%, rgba(16, 185, 129, 0.08), transparent 55%), #0b141a',
                }}
              >
                {/* User Bubble */}
                <div
                  style={{
                    alignSelf: 'flex-end',
                    background: '#005c4b',
                    color: '#e9edef',
                    padding: '9px 14px',
                    borderRadius: '14px 14px 4px 14px',
                    fontSize: '13px',
                    fontWeight: 500,
                    maxWidth: '75%',
                  }}
                >
                  Hi
                </div>

                {/* Nexora Interactive Card Bubble */}
                <div
                  style={{
                    alignSelf: 'flex-start',
                    width: '100%',
                    maxWidth: '94%',
                    background: '#16222a',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: '4px 14px 14px 14px',
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: '#ffffff' }}>
                      Nexora AI Workforce
                    </div>
                    <div
                      style={{
                        borderLeft: '3px solid #34d399',
                        paddingLeft: '10px',
                        fontSize: '12px',
                        lineHeight: 1.5,
                        color: '#cbd5e1',
                      }}
                    >
                      We build your documents and apply autonomously across jobs, visas, investors,
                      scholarships, and live AI video meetings.
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px' }}>
                      {[
                        ['Account', 'Synced with Web'],
                        ['Wallet', '$5.00 Free Starter Credit'],
                        ['Workspace', 'CVs, Docs & Past Tasks'],
                      ].map(([k, v], i) => (
                        <div
                          key={i}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            gap: '10px',
                            paddingTop: '6px',
                            borderTop: '1px solid rgba(255, 255, 255, 0.07)',
                          }}
                        >
                          <span style={{ color: '#94a3b8', fontWeight: 600 }}>{k}</span>
                          <span style={{ color: '#e2e8f0', fontWeight: 700 }}>{v}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Interactive List Button Bar */}
                  <a
                    href={NEXORA_WHATSAPP_WA_ME}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      padding: '11px 14px',
                      borderTop: '1px solid rgba(255, 255, 255, 0.09)',
                      background: 'rgba(16, 185, 129, 0.09)',
                      color: '#34d399',
                      fontSize: '12.5px',
                      fontWeight: 700,
                      textDecoration: 'none',
                    }}
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>Open Nexora Menu</span>
                  </a>
                </div>

                {/* Dropdown Preview Strip */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: '12px',
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.07)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '6px',
                  }}
                >
                  {[
                    'AI Job Agent',
                    'Visa & Relocation',
                    'Investor Studio',
                    'Scholarships',
                    'AI Video Agent',
                    'My CVs & Docs',
                    'My Tasks',
                  ].map((pill) => (
                    <span
                      key={pill}
                      style={{
                        fontSize: '11px',
                        fontWeight: 600,
                        padding: '4px 9px',
                        borderRadius: '6px',
                        background: 'rgba(148, 163, 184, 0.1)',
                        color: '#cbd5e1',
                      }}
                    >
                      {pill}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ==================== 6. INTERACTIVE FAQ ==================== */}
        <section id="faq" style={{ maxWidth: '1160px', margin: '0 auto', padding: '40px clamp(16px, 3vw, 28px) 64px' }}>
          <h2 style={{ fontSize: '26px', fontWeight: 800, color: '#ffffff', textAlign: 'center', marginBottom: '26px' }}>
            Frequently Asked Questions
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {[
              {
                q: 'Can I use Nexora AI directly on WhatsApp without opening a browser?',
                a: `Yes! Message our official verified WhatsApp Business number ${NEXORA_WHATSAPP_NUMBER_DISPLAY} and reply "Hi" to open the interactive Nexora dropdown menu. You can run all 5 AI Agents (Jobs, Visas, Investor Pitch Studio, Scholarships, and AI Video Meeting Agents), send voice notes or CV photos, redesign your saved documents with AI, pick exact submission quantities, read previous tasks, and top up via Paystack — all synced in real time with your Web account. Proctored assessments, live webcam interviews, and employer tools remain in the Web Workspace.`,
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
            ].map((faq, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div
                  key={idx}
                  style={{
                    borderRadius: '14px',
                    background: 'rgba(17, 27, 33, 0.72)',
                    border: isOpen ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(255, 255, 255, 0.08)',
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
                      color: '#ffffff',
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
                      className="w-4 h-4 text-emerald-400"
                      style={{
                        flexShrink: 0,
                        transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 0.2s ease',
                      }}
                    />
                  </button>
                  {isOpen && (
                    <div style={{ padding: '0 20px 16px', fontSize: '13px', color: '#94a3b8', lineHeight: 1.65 }}>
                      {faq.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* ==================== 7. FINAL CTA BANNER ==================== */}
        <section style={{ maxWidth: '1440px', margin: '0 auto', padding: '0 clamp(16px, 3vw, 28px) 64px' }}>
          <div
            style={{
              padding: '44px 28px',
              borderRadius: '22px',
              background: 'linear-gradient(135deg, rgba(0, 92, 75, 0.32) 0%, rgba(17, 27, 33, 0.92) 55%, rgba(14, 165, 233, 0.16) 100%)',
              border: '1px solid rgba(16, 185, 129, 0.38)',
              textAlign: 'center',
            }}
          >
            <h2 style={{ fontSize: 'clamp(24px, 3.2vw, 34px)', fontWeight: 800, color: '#ffffff', margin: '0 0 12px 0' }}>
              Ready to Automate Your Hiring or Career Pipeline?
            </h2>
            <p style={{ fontSize: '14.5px', color: '#cbd5e1', maxWidth: '620px', margin: '0 auto 26px' }}>
              Launch your Company Portal with Live AI Video Interviews in 60 seconds, or start applying as a candidate
              with $5.00 in free credits.
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <a
                href="/company/register"
                onClick={(e) => linkClick(e, '/company/register')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '13px 26px',
                  borderRadius: '12px',
                  background: 'linear-gradient(135deg, #005c4b 0%, #10b981 100%)',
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
                  padding: '13px 24px',
                  borderRadius: '12px',
                  background: 'rgba(255, 255, 255, 0.08)',
                  border: '1px solid rgba(255, 255, 255, 0.18)',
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
                  padding: '13px 22px',
                  borderRadius: '12px',
                  background: 'rgba(16, 185, 129, 0.16)',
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
        </section>

        {/* ==================== 8. FOOTER ==================== */}
        <footer
          style={{
            borderTop: '1px solid rgba(255, 255, 255, 0.07)',
            padding: '32px 20px',
            background: 'rgba(5, 9, 14, 0.92)',
          }}
        >
          <div
            style={{
              maxWidth: '1440px',
              margin: '0 auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '16px',
              fontSize: '13px',
              color: '#94a3b8',
            }}
          >
            <div>
              <strong style={{ color: '#ffffff' }}>Nexora AI</strong> • A product by{' '}
              <a
                href="https://www.empirelabs.digital/"
                target="_blank"
                rel="noreferrer"
                style={{ color: '#34d399', textDecoration: 'underline' }}
              >
                Empire Labs
              </a>
              . © {new Date().getFullYear()} All rights reserved.
            </div>

            <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap' }}>
              <a
                href={NEXORA_WHATSAPP_WA_ME}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: '#34d399', textDecoration: 'none', fontWeight: 700 }}
              >
                WhatsApp ({NEXORA_WHATSAPP_NUMBER_DISPLAY})
              </a>
              <a href="/projects" onClick={(e) => linkClick(e, '/projects')} style={{ color: '#6ee7b7', textDecoration: 'none', fontWeight: 600 }}>
                Projects &amp; Pitch Rooms
              </a>
              <a href="/vacancies" onClick={(e) => linkClick(e, '/vacancies')} style={{ color: '#7dd3fc', textDecoration: 'none', fontWeight: 600 }}>
                Vacancies Portal
              </a>
              <a href="/app?agent=GROW_BUSINESS" onClick={(e) => linkClick(e, '/app?agent=GROW_BUSINESS')} style={{ color: '#7dd3fc', textDecoration: 'none', fontWeight: 600 }}>
                Grow My Business
              </a>
              <a href="/app" onClick={(e) => linkClick(e, '/app')} style={{ color: '#cbd5e1', textDecoration: 'none' }}>
                Candidate App
              </a>
              <a
                href="/company/dashboard"
                onClick={(e) => linkClick(e, '/company/dashboard')}
                style={{ color: '#cbd5e1', textDecoration: 'none' }}
              >
                Company Portal
              </a>
              <a
                href="/company/login"
                onClick={(e) => linkClick(e, '/company/login')}
                style={{ color: '#cbd5e1', textDecoration: 'none' }}
              >
                Company Sign In
              </a>
              <a
                href="/privacy"
                onClick={(e) => linkClick(e, '/privacy')}
                style={{ color: '#cbd5e1', textDecoration: 'none' }}
              >
                Privacy Policy
              </a>
              <a
                href="/terms"
                onClick={(e) => linkClick(e, '/terms')}
                style={{ color: '#cbd5e1', textDecoration: 'none' }}
              >
                Terms &amp; Conditions
              </a>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
};
