import React, { useEffect, useState } from 'react';
import {
  Briefcase,
  Building2,
  CheckCircle2,
  ExternalLink,
  Globe,
  MapPin,
  Search,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { NexoraLogo } from '../components/NexoraLogo';
import { auth, loadCandidateDossier, type CandidateDossier } from '../firebase';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';

interface PortalVacancy {
  id: string;
  title: string;
  organisationName: string;
  category: string;
  vacancyType: string;
  workArrangement: string;
  location: string;
  salaryRange?: string;
  description: string;
  requirements?: string;
  requiredSkills: string[];
  visaType?: string;
  visaSponsored?: boolean;
  sectorTag: string;
  isNexoraCompanyPosted?: boolean;
  externalApplyUrl?: string;
  externalSource?: string;
}

interface PublicVacanciesPortalPageProps {
  onNavigate: (to: string) => void;
}

export const PublicVacanciesPortalPage: React.FC<PublicVacanciesPortalPageProps> = ({
  onNavigate,
}) => {
  const [vacancies, setVacancies] = useState<PortalVacancy[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [country, setCountry] = useState('');
  const [visaOnly, setVisaOnly] = useState(false);
  const [jobAgentPriceUsd, setJobAgentPriceUsd] = useState<number | null>(null);
  const [scrapedRole, setScrapedRole] = useState<string | null>(null);

  const [applyTarget, setApplyTarget] = useState<PortalVacancy | null>(null);
  const [savedDossier, setSavedDossier] = useState<CandidateDossier | null>(null);
  const [signedInUid, setSignedInUid] = useState<string | null>(null);
  const [applyForm, setApplyForm] = useState({
    candidateName: '',
    candidateEmail: '',
    candidatePhone: '',
    coverNote: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [receiptCode, setReceiptCode] = useState('');

  // Load saved JOB_AGENT prerequisites from Firestore so candidates can apply in 1 click using saved CV & details
  useEffect(() => {
    let uid = auth.currentUser?.uid || '';
    if (!uid) {
      try {
        const raw = JSON.parse(localStorage.getItem('nexora_auth_user') || 'null');
        uid = raw?.uid || '';
      } catch {
        // ignore
      }
    }
    if (!uid || uid === 'guest-user') return;
    setSignedInUid(uid);
    loadCandidateDossier(uid)
      .then((dossier) => {
        if (!dossier) return;
        setSavedDossier(dossier);
        setApplyForm((prev) => ({
          candidateName: prev.candidateName || dossier.fullName || '',
          candidateEmail: prev.candidateEmail || dossier.email || '',
          candidatePhone: prev.candidatePhone || dossier.phone || '',
          coverNote:
            prev.coverNote ||
            (dossier.targetRole
              ? `Applying with my verified Nexora JOB_AGENT profile (${dossier.targetRole}${dossier.location ? ` • ${dossier.location}` : ''}).`
              : ''),
        }));
        if (dossier.targetRole && !search) {
          setSearch(dossier.targetRole);
          void fetchVacancies(dossier.targetRole, '');
        }
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchVacancies = async (overrideRole?: string, overrideCountry?: string) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      const roleVal = (overrideRole !== undefined ? overrideRole : search).trim();
      const countryVal = (overrideCountry !== undefined ? overrideCountry : country).trim();
      if (roleVal) qs.set('role', roleVal);
      if (countryVal) qs.set('country', countryVal);
      if (visaOnly) qs.set('visaOnly', 'true');
      const res = await fetch(`${API_BASE}/api/v1/public/vacancies-portal?${qs.toString()}`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        setVacancies(json.data || []);
        if (typeof json.meta?.jobAgentPerSubmissionUsd === 'number') {
          setJobAgentPriceUsd(json.meta.jobAgentPerSubmissionUsd);
        }
        setScrapedRole(json.meta?.scrapedRole || null);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let savedRole = '';
    try {
      const prof = JSON.parse(localStorage.getItem('nexora_candidate_profile') || 'null');
      savedRole = prof?.targetRole || prof?.profession || '';
    } catch {
      // ignore
    }
    if (savedRole) {
      setSearch(savedRole);
      void fetchVacancies(savedRole, '');
    } else {
      void fetchVacancies('', '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visaOnly]);

  const handleQuickApply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applyTarget) return;
    setSubmitting(true);
    setReceiptCode('');
    try {
      const res = await fetch(
        `${API_BASE}/api/v1/public/vacancies-portal/${encodeURIComponent(applyTarget.id)}/apply`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
          ...applyForm,
          userUid: signedInUid || undefined,
          cvFileName: savedDossier?.cvFileName || undefined,
          cvDownloadUrl: savedDossier?.cvFileDataUrl || undefined,
        }),
        },
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        setReceiptCode(json.data.referenceCode);
      } else {
        alert(json?.error || 'Could not submit application.');
      }
    } finally {
      setSubmitting(false);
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
      {/* Top Navbar */}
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
              style={{ color: '#cbd5e1', textDecoration: 'none' }}
            >
              Projects Portal
            </a>
            <a
              href="/vacancies"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/vacancies');
              }}
              style={{ color: '#38bdf8', textDecoration: 'none', fontWeight: 800 }}
            >
              Vacancies Portal
            </a>
            <a
              href="/company"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/company');
              }}
              style={{ color: '#cbd5e1', textDecoration: 'none' }}
            >
              Post a Vacancy
            </a>
            <button
              type="button"
              onClick={() => onNavigate('/app')}
              style={{
                padding: '8px 15px',
                borderRadius: '10px',
                background: 'linear-gradient(135deg, #38bdf8, #2563eb)',
                color: '#fff',
                fontWeight: 800,
                fontSize: '12.5px',
                border: 'none',
                cursor: 'pointer',
              }}
            >
              Let AI Apply for Me →
            </button>
          </nav>
        </div>
      </header>

      <section style={{ maxWidth: '1240px', margin: '0 auto', padding: '42px 20px 60px' }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '7px',
            padding: '5px 12px',
            borderRadius: '999px',
            background: 'rgba(56,189,248,0.14)',
            border: '1px solid rgba(56,189,248,0.35)',
            color: '#7dd3fc',
            fontSize: '11px',
            fontWeight: 800,
            letterSpacing: '0.9px',
            textTransform: 'uppercase',
            marginBottom: '12px',
          }}
        >
          <Briefcase className="w-3.5 h-3.5" />
          Universal Real-Time Vacancies Portal — Every Profession Worldwide
        </div>

        <h1 style={{ fontSize: 'clamp(28px, 4vw, 42px)', fontWeight: 900, letterSpacing: '-0.8px', margin: '0 0 10px' }}>
          Live Jobs for Every Profession — Powered by Real-Time Scraping
        </h1>
        <p style={{ fontSize: '15px', color: '#94a3b8', maxWidth: '760px', lineHeight: 1.6, margin: '0 0 24px' }}>
          Nexora AI is built for everyone — from janitors, cleaners, mechanics, drivers, and retail workers to nurses, teachers, accountants, and engineers. Search your exact profession to scrape real-time live openings, manually review each role, and apply directly or submit with Nexora AI.
        </p>

        {/* Universal Live Scrape Search Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchVacancies();
          }}
          style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '20px' }}
        >
          <div style={{ flex: '1 1 280px', position: 'relative' }}>
            <Search
              className="w-4 h-4 text-slate-400"
              style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Enter ANY profession (e.g. mechanic, janitor, driver, nurse, cashier, chef, engineer)..."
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
          </div>
          <input
            value={country}
            onChange={(e) => setCountry(e.target.value)}
            placeholder="Country / City (optional)"
            style={{
              width: '210px',
              padding: '10px 14px',
              borderRadius: '11px',
              background: 'rgba(255,255,255,0.05)',
              border: '1px solid rgba(255,255,255,0.12)',
              color: '#fff',
              fontSize: '13px',
              outline: 'none',
            }}
          />
          <button
            type="submit"
            disabled={loading}
            style={{
              padding: '10px 18px',
              borderRadius: '11px',
              background: 'linear-gradient(135deg, #38bdf8, #2563eb)',
              color: '#fff',
              fontWeight: 800,
              fontSize: '13px',
              border: 'none',
              cursor: loading ? 'wait' : 'pointer',
            }}
          >
            {loading ? 'Scraping Live Jobs...' : 'Search Live Jobs'}
          </button>

          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '9px 14px',
              borderRadius: '10px',
              background: visaOnly ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.05)',
              border: visaOnly ? '1px solid rgba(16,185,129,0.5)' : '1px solid rgba(255,255,255,0.1)',
              color: visaOnly ? '#6ee7b7' : '#cbd5e1',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <input type="checkbox" checked={visaOnly} onChange={(e) => setVisaOnly(e.target.checked)} />
            <Globe className="w-3.5 h-3.5" />
            Visa Sponsored Only
          </label>
        </form>

        {scrapedRole && !loading && (
          <div style={{ fontSize: '12.5px', color: '#7dd3fc', marginBottom: '14px', fontWeight: 600 }}>
            Showing real-time scraped &amp; company-posted vacancies for &ldquo;{scrapedRole}&rdquo; ({vacancies.length} found)
          </div>
        )}

        {loading ? (
          <div style={{ padding: '60px 0', textAlign: 'center', color: '#94a3b8' }}>
            Scraping real-time live vacancies...
          </div>
        ) : vacancies.length === 0 ? (
          <div
            style={{
              padding: '48px 24px',
              textAlign: 'center',
              borderRadius: '16px',
              background: 'rgba(255,255,255,0.03)',
              border: '1px dashed rgba(255,255,255,0.14)',
              color: '#cbd5e1',
            }}
          >
            <div style={{ fontSize: '16px', fontWeight: 800, color: '#fff', marginBottom: '6px' }}>
              Enter your profession above to scrape real-time live jobs
            </div>
            <p style={{ fontSize: '13px', color: '#94a3b8', maxWidth: '520px', margin: '0 auto' }}>
              We never display fake or dummy vacancies. Type any job title (e.g., <strong>Mechanic</strong>, <strong>Janitor</strong>, <strong>Driver</strong>, <strong>Nurse</strong>, <strong>Accountant</strong>) and click <strong>Search Live Jobs</strong> to pull live employer openings in real time.
            </p>
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(350px, 1fr))',
              gap: '18px',
            }}
          >
            {vacancies.map((v) => (
              <div
                key={v.id}
                style={{
                  borderRadius: '16px',
                  background: 'linear-gradient(155deg, rgba(15,23,42,0.94), rgba(11,18,32,0.94))',
                  border: '1px solid rgba(255,255,255,0.1)',
                  padding: '20px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '14px',
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '9px' }}>
                    <span
                      style={{
                        fontSize: '10.5px',
                        fontWeight: 800,
                        padding: '3.5px 9px',
                        borderRadius: '999px',
                        background: 'rgba(99,102,241,0.18)',
                        color: '#c7d2fe',
                      }}
                    >
                      {v.sectorTag}
                    </span>
                    {v.isNexoraCompanyPosted ? (
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 800,
                          padding: '3.5px 9px',
                          borderRadius: '999px',
                          background: 'rgba(56,189,248,0.16)',
                          color: '#7dd3fc',
                        }}
                      >
                        ✓ Direct Nexora Employer
                      </span>
                    ) : v.externalSource ? (
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 700,
                          padding: '3.5px 9px',
                          borderRadius: '999px',
                          background: 'rgba(255,255,255,0.07)',
                          color: '#cbd5e1',
                          textTransform: 'uppercase',
                        }}
                      >
                        Live · {v.externalSource}
                      </span>
                    ) : null}
                    {v.visaSponsored && (
                      <span
                        style={{
                          fontSize: '10.5px',
                          fontWeight: 800,
                          padding: '3.5px 9px',
                          borderRadius: '999px',
                          background: 'rgba(16,185,129,0.16)',
                          color: '#6ee7b7',
                        }}
                      >
                        ✈️ {v.visaType || 'Visa Sponsored'}
                      </span>
                    )}
                  </div>

                  <h2 style={{ fontSize: '17px', fontWeight: 800, color: '#fff', margin: '0 0 6px', lineHeight: 1.3 }}>
                    {v.title}
                  </h2>

                  <div style={{ display: 'flex', gap: '12px', fontSize: '12px', color: '#94a3b8', flexWrap: 'wrap', marginBottom: '10px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#e2e8f0', fontWeight: 600 }}>
                      <Building2 className="w-3.5 h-3.5 text-cyan-400" /> {v.organisationName}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <MapPin className="w-3.5 h-3.5" /> {v.location}
                    </span>
                  </div>

                  {v.salaryRange && (
                    <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#34d399', marginBottom: '8px' }}>
                      {v.salaryRange}
                    </div>
                  )}

                  <p style={{ fontSize: '12.5px', color: '#cbd5e1', lineHeight: 1.55, margin: '0 0 12px' }}>
                    {v.description.slice(0, 185)}
                    {v.description.length > 185 ? '...' : ''}
                  </p>

                  {v.requiredSkills && v.requiredSkills.length > 0 && (
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      {v.requiredSkills.slice(0, 5).map((sk) => (
                        <span
                          key={sk}
                          style={{
                            fontSize: '10.5px',
                            padding: '3px 8px',
                            borderRadius: '999px',
                            background: 'rgba(255,255,255,0.06)',
                            color: '#cbd5e1',
                          }}
                        >
                          {sk}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: '8px', paddingTop: '6px' }}>
                  {v.isNexoraCompanyPosted ? (
                    <button
                      type="button"
                      onClick={() => {
                        setReceiptCode('');
                        setApplyTarget(v);
                      }}
                      style={{
                        flex: 1,
                        padding: '9px 12px',
                        borderRadius: '9px',
                        background: 'linear-gradient(135deg, #2563eb, #4f46e5)',
                        color: '#fff',
                        fontWeight: 800,
                        fontSize: '12px',
                        border: 'none',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '5px',
                      }}
                    >
                      <Send className="w-3.5 h-3.5" />
                      Apply Directly
                    </button>
                  ) : v.externalApplyUrl ? (
                    <a
                      href={v.externalApplyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        flex: 1,
                        padding: '9px 12px',
                        borderRadius: '9px',
                        background: 'linear-gradient(135deg, #2563eb, #4f46e5)',
                        color: '#fff',
                        fontWeight: 800,
                        fontSize: '12px',
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '5px',
                      }}
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Apply on Employer Site
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setReceiptCode('');
                        setApplyTarget(v);
                      }}
                      style={{
                        flex: 1,
                        padding: '9px 12px',
                        borderRadius: '9px',
                        background: 'linear-gradient(135deg, #2563eb, #4f46e5)',
                        color: '#fff',
                        fontWeight: 800,
                        fontSize: '12px',
                        border: 'none',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '5px',
                      }}
                    >
                      <Send className="w-3.5 h-3.5" />
                      Apply Now
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        sessionStorage.setItem(
                          'nexora_manual_job_submit',
                          JSON.stringify({
                            title: v.title,
                            company: v.organisationName,
                            location: v.location,
                            applyUrl: v.externalApplyUrl || '',
                          }),
                        );
                      } catch {
                        // ignore
                      }
                      onNavigate('/app');
                    }}
                    style={{
                      padding: '9px 12px',
                      borderRadius: '9px',
                      background: 'rgba(16,185,129,0.14)',
                      border: '1px solid rgba(16,185,129,0.35)',
                      color: '#6ee7b7',
                      fontWeight: 700,
                      fontSize: '11.5px',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                    }}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {jobAgentPriceUsd !== null
                      ? `AI Submit ($${jobAgentPriceUsd.toFixed(2)})`
                      : 'AI Submit'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Quick Apply Modal */}
      {applyTarget && (
        <div
          onClick={() => setApplyTarget(null)}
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
            onSubmit={handleQuickApply}
            style={{
              width: '100%',
              maxWidth: '470px',
              background: '#0f172a',
              border: '1px solid rgba(56,189,248,0.4)',
              borderRadius: '18px',
              padding: '24px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: '15.5px', fontWeight: 800, margin: 0 }}>{applyTarget.title}</h3>
                <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                  {applyTarget.organisationName} • {applyTarget.location}
                </div>
              </div>
              <button type="button" onClick={() => setApplyTarget(null)} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>
                <X className="w-4 h-4" />
              </button>
            </div>

            {receiptCode ? (
              <div style={{ padding: '16px', borderRadius: '12px', background: 'rgba(16,185,129,0.14)', color: '#a7f3d0', fontSize: '13px', lineHeight: 1.55 }}>
                <CheckCircle2 className="w-6 h-6 text-emerald-400 mb-2" />
                Application submitted! Reference: <strong>{receiptCode}</strong>. Want Nexora AI to apply to 10+ similar verified sponsors automatically?{' '}
                <button
                  type="button"
                  onClick={() => onNavigate('/app')}
                  style={{ color: '#38bdf8', fontWeight: 800, background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}
                >
                  Open Autonomous Agent →
                </button>
              </div>
            ) : (
              <>
                {/* JOB_AGENT Prerequisites Status Card */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: '11px',
                    background: savedDossier?.cvFileName
                      ? 'rgba(16, 185, 129, 0.12)'
                      : 'rgba(245, 158, 11, 0.12)',
                    border: savedDossier?.cvFileName
                      ? '1px solid rgba(16, 185, 129, 0.35)'
                      : '1px solid rgba(251, 191, 36, 0.35)',
                    fontSize: '11.5px',
                    color: savedDossier?.cvFileName ? '#a7f3d0' : '#fde68a',
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ fontWeight: 800, marginBottom: '4px' }}>
                    {savedDossier?.cvFileName
                      ? '✓ JOB_AGENT Prerequisites Loaded (1-Click Ready)'
                      : 'JOB_AGENT Prerequisites'}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '11px' }}>
                    <span>
                      • Saved CV:{' '}
                      <strong>{savedDossier?.cvFileName || 'Not uploaded yet'}</strong>
                    </span>
                    <span>
                      • Profile &amp; Contact:{' '}
                      <strong>
                        {savedDossier?.fullName && savedDossier?.email
                          ? `${savedDossier.fullName} (${savedDossier.email})`
                          : 'Fill below or sign in to auto-fill'}
                      </strong>
                    </span>
                    {savedDossier?.targetRole && (
                      <span>
                        • Target Role:{' '}
                        <strong>{savedDossier.targetRole}</strong>
                      </span>
                    )}
                    {savedDossier?.location && (
                      <span>
                        • Location:{' '}
                        <strong>{savedDossier.location}</strong>
                      </span>
                    )}
                  </div>
                  {!savedDossier?.cvFileName && (
                    <button
                      type="button"
                      onClick={() => onNavigate('/app')}
                      style={{
                        marginTop: '6px',
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        color: '#7dd3fc',
                        fontWeight: 700,
                        fontSize: '11px',
                        textDecoration: 'underline',
                        cursor: 'pointer',
                      }}
                    >
                      Upload your CV in JOB_AGENT Prerequisites →
                    </button>
                  )}
                </div>

                <input
                  required
                  placeholder="Full Name *"
                  value={applyForm.candidateName}
                  onChange={(e) => setApplyForm({ ...applyForm, candidateName: e.target.value })}
                  className="auth-input"
                />
                <input
                  required
                  type="email"
                  placeholder="Email Address *"
                  value={applyForm.candidateEmail}
                  onChange={(e) => setApplyForm({ ...applyForm, candidateEmail: e.target.value })}
                  className="auth-input"
                />
                <input
                  placeholder="Phone Number (with country code)"
                  value={applyForm.candidatePhone}
                  onChange={(e) => setApplyForm({ ...applyForm, candidatePhone: e.target.value })}
                  className="auth-input"
                />
                <textarea
                  rows={3}
                  placeholder="Brief summary of your qualifications, licensing (e.g. SANC/NMC/SACE/Red Seal), and experience..."
                  value={applyForm.coverNote}
                  onChange={(e) => setApplyForm({ ...applyForm, coverNote: e.target.value })}
                  className="auth-input"
                />
                <button
                  type="submit"
                  disabled={submitting}
                  style={{
                    padding: '11px',
                    borderRadius: '10px',
                    background: 'linear-gradient(135deg, #2563eb, #4f46e5)',
                    color: '#fff',
                    fontWeight: 800,
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {submitting ? 'Submitting Application...' : 'Submit Application'}
                </button>
              </>
            )}
          </form>
        </div>
      )}
    </div>
  );
};
