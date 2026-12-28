import React, { useEffect, useRef, useState } from 'react';
import {
  Briefcase,
  Building2,
  CheckCircle2,
  ExternalLink,
  FileCheck,
  Globe,
  MapPin,
  RefreshCw,
  Search,
  Send,
  Sparkles,
} from 'lucide-react';
import { NexoraLogo } from '../components/NexoraLogo';
import { TavusInterviewStudio } from '../components/TavusInterviewStudio';
import {
  JobPrerequisiteModal,
  type JobPrerequisiteCvDoc,
  type JobPrerequisiteFormValues,
} from '../components/JobPrerequisiteForm';
import {
  loadCandidateDossier,
  saveCandidateDossier,
  subscribeToAuthChanges,
  type CandidateDossier,
} from '../firebase';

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

type ModalMode = null | 'profile' | 'direct_apply' | 'ai_submit';

function formatPublicVacancySource(source?: string): string {
  const s = String(source || '').toLowerCase();
  if (s === 'linkedin') return 'Live · LinkedIn';
  if (s === 'company_direct') return 'Live · Employer Site';
  return 'Live · Web Listing';
}

function buildNexoraPracticeQuestions(role: string, skills: string[], cvContext: string): string[] {
  const skillList = skills.slice(0, 4).join(', ');
  const evidenceHint = cvContext.trim()
    ? 'Use a specific project, responsibility, or result from the candidate CV when you can.'
    : 'Ask the candidate to use a concrete example from their experience.';
  return [
    `Please introduce yourself and explain which parts of your background make you a strong match for the ${role} role.`,
    `Tell me about a relevant achievement from your CV and how you measured its impact. ${evidenceHint}`,
    `What is a difficult situation you handled that would help you succeed as a ${role}? What did you do and what happened?`,
    `How have you used ${skillList || 'the most relevant skills from your CV'} to solve a practical work problem?`,
    `Imagine you join as a ${role} and face a high-priority task with limited time. How would you decide what to do first and communicate progress?`,
    `What skill or area are you currently improving, and how would that help you perform well in this role?`,
  ];
}

interface PublicVacanciesPortalPageProps {
  onNavigate: (to: string) => void;
}

export const PublicVacanciesPortalPage: React.FC<PublicVacanciesPortalPageProps> = ({
  onNavigate,
}) => {
  const interviewRoleFromUrl = new URLSearchParams(window.location.search).get('interviewRole') || '';
  const [vacancies, setVacancies] = useState<PortalVacancy[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState(interviewRoleFromUrl);
  const [country, setCountry] = useState('');
  const [visaOnly, setVisaOnly] = useState(false);
  const [jobAgentPriceUsd, setJobAgentPriceUsd] = useState<number | null>(null);
  const [scrapedRole, setScrapedRole] = useState<string | null>(null);
  const [isDefaultLiveFeed, setIsDefaultLiveFeed] = useState(false);
  const [sourcesUsed, setSourcesUsed] = useState<string[]>([]);

  const [signedInUid, setSignedInUid] = useState<string | null>(null);
  const [savedDossier, setSavedDossier] = useState<CandidateDossier | null>(null);
  const [prereqValues, setPrereqValues] = useState<JobPrerequisiteFormValues>({
    fullName: '',
    email: '',
    phone: '',
    location: '',
    targetRole: '',
    portfolioUrl: '',
    draftingNotes: '',
  });
  const [cvDoc, setCvDoc] = useState<JobPrerequisiteCvDoc>({ draftRequested: false });
  const [cvFileDataUrl, setCvFileDataUrl] = useState<string | undefined>(undefined);
  const [submissionLimit, setSubmissionLimit] = useState<number>(5);

  const [modalMode, setModalMode] = useState<ModalMode>(null);
  const [applyTarget, setApplyTarget] = useState<PortalVacancy | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [receiptCode, setReceiptCode] = useState('');
  const [employmentTranscripts, setEmploymentTranscripts] = useState<Array<Record<string, any>>>([]);
  const [employmentAssignments, setEmploymentAssignments] = useState<Array<Record<string, any>>>([]);
  const [candidateSupportingDocs, setCandidateSupportingDocs] = useState<Array<Record<string, any>>>([]);
  const [selectedSupportingDocIds, setSelectedSupportingDocIds] = useState<string[]>([]);
  const [attachAssessmentTranscript, setAttachAssessmentTranscript] = useState(false);
  const [includeNexoraInterview, setIncludeNexoraInterview] = useState(false);
  const [nexoraRecording, setNexoraRecording] = useState<Record<string, any> | null>(null);
  const [nexoraInterviewOpen, setNexoraInterviewOpen] = useState(false);
  const [nexoraCvText, setNexoraCvText] = useState('');
  const [extractingNexoraCv, setExtractingNexoraCv] = useState(false);

  const hasUserTypedSearchRef = useRef(false);
  const searchRef = useRef('');
  const countryRef = useRef('');
  const visaOnlyRef = useRef(false);
  const skipFirstVisaEffectRef = useRef(true);

  searchRef.current = search;
  countryRef.current = country;
  visaOnlyRef.current = visaOnly;

  const fetchVacancies = async (
    overrideRole?: string,
    overrideCountry?: string,
    forceRefresh = false,
  ) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      const roleVal = (overrideRole !== undefined ? overrideRole : searchRef.current).trim();
      const countryVal = (overrideCountry !== undefined ? overrideCountry : countryRef.current).trim();
      if (roleVal) qs.set('role', roleVal);
      if (countryVal) qs.set('country', countryVal);
      if (visaOnlyRef.current) qs.set('visaOnly', 'true');
      if (forceRefresh) qs.set('refresh', 'true');

      const res = await fetch(`${API_BASE}/api/v1/public/vacancies-portal?${qs.toString()}`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        setVacancies(json.data || []);
        if (typeof json.meta?.jobAgentPerSubmissionUsd === 'number') {
          setJobAgentPriceUsd(json.meta.jobAgentPerSubmissionUsd);
        }
        setScrapedRole(json.meta?.scrapedRole || null);
        setIsDefaultLiveFeed(Boolean(json.meta?.isDefaultLiveFeed));
        setSourcesUsed(Array.isArray(json.meta?.sourcesUsed) ? json.meta.sourcesUsed : []);
      }
    } finally {
      setLoading(false);
    }
  };

  // Subscribe to Firebase Auth changes so signed-in users reliably hydrate saved JOB_AGENT prerequisites
  useEffect(() => {
    let active = true;

    const hydrateDossierForUid = async (uid: string, fallbackName?: string, fallbackEmail?: string) => {
      if (!uid || uid === 'guest-user') return;
      setSignedInUid(uid);

      const [dossier, docsJson] = await Promise.all([
        loadCandidateDossier(uid).catch(() => null),
        fetch(`${API_BASE}/api/v1/supporting-documents?userUid=${encodeURIComponent(uid)}`)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);

      const [transcriptsJson, assignmentsJson] = await Promise.all([
        fetch(`${API_BASE}/api/v1/transcripts?userUid=${encodeURIComponent(uid)}`)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch(`${API_BASE}/api/v1/assignments?userUid=${encodeURIComponent(uid)}&category=EMPLOYMENT`)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);

      if (!active) return;
      setEmploymentTranscripts(
        Array.isArray(transcriptsJson?.data)
          ? transcriptsJson.data.filter((transcript: Record<string, any>) => transcript.category === 'EMPLOYMENT')
          : [],
      );
      setEmploymentAssignments(Array.isArray(assignmentsJson?.data) ? assignmentsJson.data : []);

      const supportingList: Array<Record<string, any>> = Array.isArray(docsJson?.data)
        ? docsJson.data
        : [];
      const savedCvSupporting = supportingList.find(
        (d) => d.agentType === 'JOB_AGENT' || d.docType === 'CV',
      );
      setCandidateSupportingDocs(supportingList.filter((doc) => doc.docType !== 'CV'));

      if (dossier) {
        setSavedDossier(dossier);
        setPrereqValues((prev) => ({
          fullName: prev.fullName || dossier.fullName || fallbackName || '',
          email: prev.email || dossier.email || fallbackEmail || '',
          phone: prev.phone || dossier.phone || '',
          location: prev.location || dossier.location || '',
          targetRole: prev.targetRole || dossier.targetRole || '',
          portfolioUrl: prev.portfolioUrl || dossier.portfolioUrl || '',
          draftingNotes:
            prev.draftingNotes || dossier.notes || dossier.prereqFields?.draftingNotes || '',
        }));
        if (dossier.cvFileDataUrl) setCvFileDataUrl(dossier.cvFileDataUrl);
        if (dossier.cvFileName || savedCvSupporting?.fileName) {
          setCvDoc({
            fileName: dossier.cvFileName || savedCvSupporting?.fileName,
            fileSize: dossier.cvFileSize || savedCvSupporting?.fileSizeBytes,
            downloadUrl: savedCvSupporting?.downloadUrl,
            draftRequested: false,
          });
        }
        if (dossier.targetRole && !hasUserTypedSearchRef.current && !searchRef.current.trim()) {
          setSearch(dossier.targetRole);
          void fetchVacancies(dossier.targetRole, '');
        }
      } else {
        setPrereqValues((prev) => ({
          ...prev,
          fullName: prev.fullName || fallbackName || '',
          email: prev.email || fallbackEmail || '',
        }));
        if (savedCvSupporting?.fileName) {
          setCvDoc({
            fileName: savedCvSupporting.fileName,
            fileSize: savedCvSupporting.fileSizeBytes,
            downloadUrl: savedCvSupporting.downloadUrl,
            draftRequested: false,
          });
        }
      }
    };

    const unsubscribe = subscribeToAuthChanges((user) => {
      if (!active) return;
      if (user?.uid) {
        void hydrateDossierForUid(user.uid, user.displayName || '', user.email || '');
      } else {
        try {
          const raw = JSON.parse(localStorage.getItem('nexora_auth_user') || 'null');
          if (raw?.uid && raw.uid !== 'guest-user') {
            void hydrateDossierForUid(raw.uid, raw.displayName || '', raw.email || '');
          }
        } catch {
          // ignore
        }
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Immediately scrape default live multi-sector jobs on initial mount
  useEffect(() => {
    void fetchVacancies(interviewRoleFromUrl, '');
  }, []);

  // Re-run current live search when Visa Sponsored toggle changes
  useEffect(() => {
    if (skipFirstVisaEffectRef.current) {
      skipFirstVisaEffectRef.current = false;
      return;
    }
    void fetchVacancies();
  }, [visaOnly]);

  const handleCvUpload = (file: File) => {
    if (!file) return;
    setCvDoc({ fileName: file.name, fileSize: file.size, draftRequested: false });

    const uid = signedInUid || 'guest-user';
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      setCvFileDataUrl(dataUrl);
      const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;

      fetch(`${API_BASE}/api/v1/supporting-documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid: uid,
          agentType: 'JOB_AGENT',
          docType: 'CV',
          label: 'CV / Resume',
          fileName: file.name,
          mimeType: file.type || 'application/pdf',
          contentBase64: b64,
        }),
      })
        .then((r) => r.json())
        .then((j) => {
          if (j?.ok && j.data) {
            setCvDoc({
              fileName: j.data.fileName || file.name,
              fileSize: j.data.fileSizeBytes || file.size,
              downloadUrl: j.data.downloadUrl,
              draftRequested: false,
            });
          }
        })
        .catch(() => undefined);
    };
    reader.readAsDataURL(file);
  };

  const persistPrerequisites = async (): Promise<CandidateDossier> => {
    const uid = signedInUid || 'guest-user';
    const dossier: CandidateDossier = {
      ...(savedDossier || {}),
      fullName: prereqValues.fullName.trim(),
      email: prereqValues.email.trim(),
      phone: prereqValues.phone.trim(),
      location: prereqValues.location.trim(),
      targetRole: prereqValues.targetRole.trim(),
      portfolioUrl: prereqValues.portfolioUrl.trim(),
      notes: prereqValues.draftingNotes.trim(),
      cvFileName: cvDoc.draftRequested ? undefined : cvDoc.fileName,
      cvFileSize: cvDoc.draftRequested ? undefined : cvDoc.fileSize,
      cvFileDataUrl: cvDoc.draftRequested ? undefined : cvFileDataUrl,
      prereqFields: {
        ...(savedDossier?.prereqFields || {}),
        draftingNotes: prereqValues.draftingNotes.trim(),
      },
      updatedAt: new Date().toISOString(),
    };
    setSavedDossier(dossier);
    await saveCandidateDossier(uid, dossier).catch(() => undefined);
    return dossier;
  };

  const openModalForVacancy = (mode: Exclude<ModalMode, null>, vacancy: PortalVacancy | null) => {
    setReceiptCode('');
    setApplyTarget(vacancy);
    setAttachAssessmentTranscript(false);
    setSelectedSupportingDocIds([]);
    setIncludeNexoraInterview(false);
    setNexoraRecording(null);
    setNexoraInterviewOpen(false);
    setPrereqValues((prev) => ({
      ...prev,
      targetRole: prev.targetRole || vacancy?.title || '',
      location: prev.location || vacancy?.location || '',
    }));
    setModalMode(mode);
  };

  const openNexoraInterviewForVacancy = (vacancy: PortalVacancy) => {
    openModalForVacancy('direct_apply', vacancy);
    setIncludeNexoraInterview(true);
  };

  const closeModal = () => {
    setModalMode(null);
    setApplyTarget(null);
    setReceiptCode('');
    setNexoraInterviewOpen(false);
  };

  const startNexoraInterview = async () => {
    setExtractingNexoraCv(true);
    try {
      let dataUrl = cvFileDataUrl;
      if (!dataUrl && cvDoc.downloadUrl) {
        const cvUrl = /^https?:\/\//i.test(cvDoc.downloadUrl)
          ? cvDoc.downloadUrl
          : `${API_BASE}${cvDoc.downloadUrl}`;
        const fileRes = await fetch(cvUrl);
        if (!fileRes.ok) throw new Error('Could not read your saved CV. Re-upload it and try again.');
        const file = await fileRes.blob();
        dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Could not read your CV file.'));
          reader.readAsDataURL(file);
        });
      }
      if (dataUrl) {
        const comma = dataUrl.indexOf(',');
        const contentBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
        const extraction = await fetch(`${API_BASE}/api/v1/documents/extract`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            files: [{
              fileName: cvDoc.fileName || 'candidate-cv.pdf',
              mimeType: dataUrl.match(/^data:([^;]+)/)?.[1] || 'application/pdf',
              contentBase64,
            }],
          }),
        });
        const extracted = await extraction.json().catch(() => null);
        if (extraction.ok && extracted?.ok) {
          setNexoraCvText(String(extracted.data?.[0]?.extractedText || '').slice(0, 10000));
        }
      }
      setNexoraInterviewOpen(true);
    } catch (error: any) {
      alert(error?.message || 'Could not prepare the CV-based interview.');
    } finally {
      setExtractingNexoraCv(false);
    }
  };

  const handleModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalMode) return;

    if (modalMode === 'profile') {
      setSubmitting(true);
      try {
        await persistPrerequisites();
        const roleToScan = prereqValues.targetRole.trim();
        closeModal();
        if (roleToScan) {
          hasUserTypedSearchRef.current = true;
          setSearch(roleToScan);
          await fetchVacancies(roleToScan, countryRef.current, true);
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (modalMode === 'ai_submit') {
      setSubmitting(true);
      try {
        await persistPrerequisites();
        try {
          sessionStorage.setItem(
            'nexora_manual_job_submit',
            JSON.stringify({
              title: applyTarget?.title || prereqValues.targetRole,
              company: applyTarget?.organisationName || '',
              location: applyTarget?.location || prereqValues.location,
              applyUrl: applyTarget?.externalApplyUrl || '',
              submissionLimit,
              candidateName: prereqValues.fullName.trim(),
              candidateEmail: prereqValues.email.trim(),
              candidatePhone: prereqValues.phone.trim(),
              candidateLocation: prereqValues.location.trim(),
              candidateRole: prereqValues.targetRole.trim() || applyTarget?.title || '',
              candidatePortfolio: prereqValues.portfolioUrl.trim(),
              draftingNotes: prereqValues.draftingNotes.trim(),
              cvFileName: cvDoc.fileName,
              cvFileSize: cvDoc.fileSize,
              cvDownloadUrl: cvDoc.downloadUrl,
              cvFileDataUrl,
              draftCvRequested: cvDoc.draftRequested,
            }),
          );
        } catch {
          // ignore
        }
        closeModal();
        onNavigate('/app');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (modalMode === 'direct_apply' && applyTarget) {
      setSubmitting(true);
      setReceiptCode('');
      try {
        await persistPrerequisites();
        const res = await fetch(
          `${API_BASE}/api/v1/public/vacancies-portal/${encodeURIComponent(applyTarget.id)}/apply`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              candidateName: prereqValues.fullName.trim(),
              candidateEmail: prereqValues.email.trim(),
              candidatePhone: prereqValues.phone.trim(),
              coverNote:
                prereqValues.draftingNotes.trim() ||
                (prereqValues.targetRole
                  ? `Applying with verified JOB_AGENT profile (${prereqValues.targetRole}${prereqValues.location ? ` • ${prereqValues.location}` : ''}).`
                  : undefined),
              userUid: signedInUid || undefined,
              cvFileName: cvDoc.fileName || undefined,
              cvDownloadUrl: cvDoc.downloadUrl || cvFileDataUrl || undefined,
              transcriptId: employmentTranscripts[0]?.id,
              attachTranscript: attachAssessmentTranscript,
              nexoraInterviewVideoUrl: includeNexoraInterview ? nexoraRecording?.recordingUrl : undefined,
              nexoraInterviewTranscript: includeNexoraInterview
                ? (nexoraRecording?.transcript || [])
                    .map((line: any) => `${line.speaker === 'ai' ? 'Nexora interviewer' : prereqValues.fullName}: ${line.text}`)
                    .join('\n')
                : undefined,
              supportingDocuments: candidateSupportingDocs
                .filter((doc) => selectedSupportingDocIds.includes(doc.id))
                .map((doc) => ({
                  id: doc.id,
                })),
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
    }
  };

  const prerequisitesReady = Boolean(
    prereqValues.fullName && prereqValues.email && (cvDoc.fileName || cvDoc.draftRequested),
  );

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

          <nav
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '16px',
              fontSize: '13px',
              fontWeight: 600,
              flexWrap: 'wrap',
            }}
          >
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
              onClick={() => openModalForVacancy('profile', null)}
              style={{
                padding: '7px 13px',
                borderRadius: '10px',
                background: prerequisitesReady
                  ? 'rgba(16,185,129,0.14)'
                  : 'rgba(255,255,255,0.06)',
                border: prerequisitesReady
                  ? '1px solid rgba(16,185,129,0.4)'
                  : '1px solid rgba(255,255,255,0.14)',
                color: prerequisitesReady ? '#6ee7b7' : '#e2e8f0',
                fontWeight: 700,
                fontSize: '12px',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <FileCheck style={{ width: '14px', height: '14px' }} />
              {prerequisitesReady && cvDoc.fileName
                ? `Prerequisites Ready (${cvDoc.fileName.slice(0, 18)}${cvDoc.fileName.length > 18 ? '…' : ''})`
                : prerequisitesReady
                  ? 'Prerequisites Ready (AI CV)'
                  : 'JOB_AGENT Prerequisites'}
            </button>
            <button
              type="button"
              onClick={() => openModalForVacancy('ai_submit', null)}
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
          <Briefcase style={{ width: '14px', height: '14px' }} />
          Universal Real-Time Vacancies Portal — Every Profession Worldwide
        </div>

        <h1
          style={{
            fontSize: 'clamp(28px, 4vw, 42px)',
            fontWeight: 900,
            letterSpacing: '-0.8px',
            margin: '0 0 10px',
          }}
        >
          Live Jobs for Every Profession — Powered by Real-Time Scraping
        </h1>
        <p
          style={{
            fontSize: '15px',
            color: '#94a3b8',
            maxWidth: '760px',
            lineHeight: 1.6,
            margin: '0 0 24px',
          }}
        >
          Nexora AI is built for everyone — from janitors, cleaners, mechanics, drivers, and retail workers to nurses, teachers, accountants, and engineers. Browse freshly scraped openings right now, search your exact profession, and apply using your full JOB_AGENT prerequisites.
        </p>

        {/* Universal Live Scrape Search Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            hasUserTypedSearchRef.current = true;
            void fetchVacancies(search, country, true);
          }}
          style={{
            display: 'flex',
            gap: '10px',
            flexWrap: 'wrap',
            alignItems: 'center',
            marginBottom: '16px',
          }}
        >
          <div style={{ flex: '1 1 280px', position: 'relative' }}>
            <Search
              style={{
                width: '16px',
                height: '16px',
                color: '#94a3b8',
                position: 'absolute',
                left: '12px',
                top: '50%',
                transform: 'translateY(-50%)',
              }}
            />
            <input
              value={search}
              onChange={(e) => {
                hasUserTypedSearchRef.current = true;
                setSearch(e.target.value);
              }}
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

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchVacancies(search, country, true)}
            style={{
              padding: '10px 14px',
              borderRadius: '11px',
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.14)',
              color: '#e2e8f0',
              fontWeight: 700,
              fontSize: '12.5px',
              cursor: loading ? 'wait' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
            }}
            title="Re-scan live job boards right now"
          >
            <RefreshCw style={{ width: '14px', height: '14px' }} />
            Refresh Live Scan
          </button>

          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '9px 14px',
              borderRadius: '10px',
              background: visaOnly ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.05)',
              border: visaOnly
                ? '1px solid rgba(16,185,129,0.5)'
                : '1px solid rgba(255,255,255,0.1)',
              color: visaOnly ? '#6ee7b7' : '#cbd5e1',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={visaOnly}
              onChange={(e) => setVisaOnly(e.target.checked)}
            />
            <Globe style={{ width: '14px', height: '14px' }} />
            Visa Sponsored Only
          </label>
        </form>

        {/* Live Web Scrape Status Strip */}
        {!loading && vacancies.length > 0 && (
          <div
            style={{
              fontSize: '12.5px',
              color: '#7dd3fc',
              marginBottom: '16px',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              flexWrap: 'wrap',
            }}
          >
            <span>
              {scrapedRole
                ? `Live web scrape active · Showing ${vacancies.length} openings for “${scrapedRole}”`
                : isDefaultLiveFeed
                  ? `Live web scrape active · Showing ${vacancies.length} live multi-sector openings`
                  : `Showing ${vacancies.length} live vacancies`}
              {sourcesUsed.length > 0 ? ' across live web job boards' : ''}
            </span>
          </div>
        )}

        {loading ? (
          <div style={{ padding: '60px 0', textAlign: 'center', color: '#94a3b8' }}>
            Scanning live job boards across the web...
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
              No matching live openings found for that filter
            </div>
            <p
              style={{
                fontSize: '13px',
                color: '#94a3b8',
                maxWidth: '520px',
                margin: '0 auto 14px',
              }}
            >
              Try broadening your job title or clearing the Visa Sponsored filter, or click Refresh Live Scan to query external boards again.
            </p>
            <button
              type="button"
              onClick={() => {
                hasUserTypedSearchRef.current = false;
                setSearch('');
                setCountry('');
                setVisaOnly(false);
                void fetchVacancies('', '', true);
              }}
              style={{
                padding: '9px 16px',
                borderRadius: '10px',
                background: 'linear-gradient(135deg, #38bdf8, #2563eb)',
                color: '#fff',
                fontWeight: 700,
                fontSize: '12.5px',
                border: 'none',
                cursor: 'pointer',
              }}
            >
              Scan All Live Sectors
            </button>
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 350px), 1fr))',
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
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '6px',
                      flexWrap: 'wrap',
                      marginBottom: '9px',
                    }}
                  >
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
                        {formatPublicVacancySource(v.externalSource)}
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

                  <h2
                    style={{
                      fontSize: '17px',
                      fontWeight: 800,
                      color: '#fff',
                      margin: '0 0 6px',
                      lineHeight: 1.3,
                    }}
                  >
                    {v.title}
                  </h2>

                  <div
                    style={{
                      display: 'flex',
                      gap: '12px',
                      fontSize: '12px',
                      color: '#94a3b8',
                      flexWrap: 'wrap',
                      marginBottom: '10px',
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        color: '#e2e8f0',
                        fontWeight: 600,
                      }}
                    >
                      <Building2 style={{ width: '14px', height: '14px', color: '#22d3ee' }} />
                      {v.organisationName}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <MapPin style={{ width: '14px', height: '14px' }} /> {v.location}
                    </span>
                  </div>

                  {v.salaryRange && (
                    <div
                      style={{
                        fontSize: '12.5px',
                        fontWeight: 700,
                        color: '#34d399',
                        marginBottom: '8px',
                      }}
                    >
                      {v.salaryRange}
                    </div>
                  )}

                  <p
                    style={{
                      fontSize: '12.5px',
                      color: '#cbd5e1',
                      lineHeight: 1.55,
                      margin: '0 0 12px',
                    }}
                  >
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

                <div style={{ display: 'flex', gap: '8px', paddingTop: '6px', flexWrap: 'wrap' }}>
                  {v.isNexoraCompanyPosted ? (
                    <button
                      type="button"
                      onClick={() => openModalForVacancy('direct_apply', v)}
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
                      <Send style={{ width: '14px', height: '14px' }} />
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
                      <ExternalLink style={{ width: '14px', height: '14px' }} />
                      Apply on Employer Site
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openModalForVacancy('direct_apply', v)}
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
                      <Send style={{ width: '14px', height: '14px' }} />
                      Apply Now
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => openNexoraInterviewForVacancy(v)}
                    style={{
                      flex: '1 1 100%',
                      padding: '9px 12px',
                      borderRadius: '9px',
                      background: 'rgba(168,85,247,0.14)',
                      border: '1px solid rgba(168,85,247,0.4)',
                      color: '#e9d5ff',
                      fontWeight: 800,
                      fontSize: '12px',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                    }}
                  >
                    <Sparkles style={{ width: '14px', height: '14px' }} />
                    Take Nexora Practice Interview · $0.50/min
                  </button>

                  <button
                    type="button"
                    onClick={() => openModalForVacancy('ai_submit', v)}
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
                    <Sparkles style={{ width: '14px', height: '14px' }} />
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

      {/* Reusable JOB_AGENT Prerequisites Modal */}
      <JobPrerequisiteModal
        open={Boolean(modalMode)}
        onClose={closeModal}
        hideForm={Boolean(receiptCode)}
        title={
          modalMode === 'direct_apply'
            ? 'Direct Application — Prerequisites'
            : modalMode === 'ai_submit'
              ? 'AI Job Agent — Prerequisites'
              : 'Find Employment — Prerequisites'
        }
        subtitle={
          modalMode === 'profile'
            ? 'Update your personal details and CV once — Nexora uses them across all live vacancies and AI submissions.'
            : modalMode === 'ai_submit'
              ? 'Confirm your personal details and CV, then launch Nexora AI to tailor and submit this application.'
              : 'Confirm your personal details and CV before submitting directly to this employer.'
        }
        topBanner={
          applyTarget ? (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: '11px',
                background: 'rgba(56, 189, 248, 0.1)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
              }}
            >
              <div style={{ fontSize: '13px', fontWeight: 800, color: '#ffffff' }}>
                {applyTarget.title}
              </div>
              <div style={{ fontSize: '11.5px', color: '#94a3b8', marginTop: '2px' }}>
                {applyTarget.organisationName} • {applyTarget.location}
              </div>
            </div>
          ) : undefined
        }
        values={prereqValues}
        onChange={(patch) => setPrereqValues((prev) => ({ ...prev, ...patch }))}
        cvDoc={cvDoc}
        onUploadCvFile={handleCvUpload}
        onToggleDraftCv={() =>
          setCvDoc((prev) => ({
            fileName: undefined,
            fileSize: undefined,
            downloadUrl: undefined,
            draftRequested: !prev.draftRequested,
          }))
        }
        resolvePdfUrl={(doc) =>
          `${API_BASE}${doc.downloadUrl || `/api/v1/documents/download/${encodeURIComponent(doc.fileName || '')}`}`
        }
        showSubmissionLimit={modalMode === 'ai_submit'}
        submissionLimit={submissionLimit}
        onSubmissionLimitChange={setSubmissionLimit}
        unitCostUsd={jobAgentPriceUsd ?? 0.25}
        submitting={submitting}
        submitLabel={
          submitting
            ? 'Saving...'
            : modalMode === 'direct_apply'
              ? 'Submit Direct Application'
              : modalMode === 'ai_submit'
                ? 'Continue in JOB_AGENT →'
                : 'Save Prerequisites & Scan Live Jobs'
        }
        onSubmit={handleModalSubmit}
      >
        {modalMode === 'direct_apply' && !receiptCode && (
          <div style={{ display: 'grid', gap: '12px', margin: '12px 0 16px' }}>
            <div style={{ padding: '12px', borderRadius: '11px', background: 'rgba(148,163,184,0.08)', border: '1px solid rgba(148,163,184,0.2)' }}>
              <label style={{ display: 'flex', gap: '9px', alignItems: 'flex-start', color: '#e2e8f0', fontSize: '12px', fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={attachAssessmentTranscript}
                  onChange={(event) => setAttachAssessmentTranscript(event.target.checked)}
                  disabled={employmentTranscripts.length === 0}
                  style={{ marginTop: '2px' }}
                />
                Attach my Nexora employment assignment transcript
              </label>
              {employmentTranscripts.length > 0 ? (
                <div style={{ margin: '7px 0 0 23px', color: '#94a3b8', fontSize: '11.5px' }}>
                  Completed: {employmentTranscripts[0].assignmentTitle} · {employmentTranscripts[0].percentageScore}%
                  {employmentTranscripts[0].passed ? ' · Passed' : ''}. Sharing it is optional.
                </div>
              ) : (
                <div style={{ margin: '7px 0 0 23px', color: '#fbbf24', fontSize: '11.5px', lineHeight: 1.5 }}>
                  No completed employment assignment transcript found. Taking the Nexora assignment can give the employer a verified skills score and may help them move faster toward a final interview.
                  <button type="button" onClick={() => onNavigate('/app?view=assignments')} style={{ display: 'block', marginTop: '5px', padding: 0, border: 0, background: 'none', color: '#7dd3fc', fontWeight: 800, cursor: 'pointer' }}>Take an employment assignment →</button>
                </div>
              )}
              {employmentAssignments.some((assignment) => ['IN_PROGRESS', 'READY_TO_START', 'NOT_STARTED'].includes(assignment.status)) && employmentTranscripts.length === 0 && (
                <div style={{ margin: '6px 0 0 23px', color: '#94a3b8', fontSize: '11px' }}>You have an employment assignment available to complete.</div>
              )}
            </div>

            {candidateSupportingDocs.length > 0 && (
              <div style={{ padding: '12px', borderRadius: '11px', background: 'rgba(148,163,184,0.08)', border: '1px solid rgba(148,163,184,0.2)' }}>
                <div style={{ color: '#e2e8f0', fontSize: '12px', fontWeight: 800, marginBottom: '7px' }}>Supporting documents (optional)</div>
                <div style={{ display: 'grid', gap: '6px' }}>
                  {candidateSupportingDocs.map((doc) => (
                    <label key={doc.id} style={{ display: 'flex', gap: '8px', alignItems: 'center', color: '#cbd5e1', fontSize: '11.5px' }}>
                      <input
                        type="checkbox"
                        checked={selectedSupportingDocIds.includes(doc.id)}
                        onChange={(event) => setSelectedSupportingDocIds((current) => event.target.checked
                          ? [...current, doc.id]
                          : current.filter((id) => id !== doc.id))}
                      />
                      {doc.label || doc.fileName} {doc.fileName && doc.label ? `(${doc.fileName})` : ''}
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div style={{ padding: '12px', borderRadius: '11px', background: 'rgba(56,189,248,0.07)', border: '1px solid rgba(56,189,248,0.24)' }}>
              <label style={{ display: 'flex', gap: '9px', alignItems: 'flex-start', color: '#e2e8f0', fontSize: '12px', fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={includeNexoraInterview}
                  onChange={(event) => {
                    setIncludeNexoraInterview(event.target.checked);
                    if (!event.target.checked) setNexoraInterviewOpen(false);
                  }}
                  disabled={!signedInUid}
                  style={{ marginTop: '2px' }}
                />
                Add an optional Nexora video interview to my application
              </label>
              <div style={{ margin: '6px 0 0 23px', color: '#a5b4c5', fontSize: '11.5px', lineHeight: 1.5 }}>
                Nexora creates practice questions from your CV/profile and this job title. The extracted CV text and role details are sent to Tavus for the interview. This is a Nexora interview, not the employer&apos;s interview or questions. Your Tavus interviewer is selected randomly. You pay $0.50 per started minute from your wallet only if you take it; the video and transcript are attached only when you submit this application.
                {!signedInUid && (
                  <div style={{ color: '#fbbf24', marginTop: '5px' }}>
                    Sign in to use wallet billing and attach your interview.{' '}
                    <button type="button" onClick={() => onNavigate('/app')} style={{ padding: 0, border: 0, background: 'none', color: '#7dd3fc', fontWeight: 800, cursor: 'pointer' }}>Sign in to Nexora →</button>
                  </div>
                )}
              </div>
              {includeNexoraInterview && signedInUid && (
                <div style={{ margin: '10px 0 0 23px' }}>
                  {nexoraRecording ? (
                    <div style={{ color: '#6ee7b7', fontSize: '11.5px' }}>
                      <CheckCircle2 size={15} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                      Video and transcript ready to attach. Charged ${Number(nexoraRecording.billedAmountUsd || 0).toFixed(2)}.
                      {nexoraRecording.recordingUrl && <a href={nexoraRecording.recordingUrl} target="_blank" rel="noreferrer" style={{ marginLeft: 6, color: '#7dd3fc' }}>View video</a>}
                    </div>
                  ) : (
                    <button type="button" onClick={() => nexoraInterviewOpen ? setNexoraInterviewOpen(false) : void startNexoraInterview()} disabled={extractingNexoraCv || !cvDoc.fileName} style={{ padding: '8px 11px', border: '1px solid rgba(56,189,248,.4)', borderRadius: 8, background: 'rgba(56,189,248,.14)', color: '#bae6fd', fontSize: 11.5, fontWeight: 800, cursor: extractingNexoraCv ? 'wait' : 'pointer', opacity: extractingNexoraCv || !cvDoc.fileName ? 0.7 : 1 }}>
                      {extractingNexoraCv ? 'Preparing CV-based questions…' : nexoraInterviewOpen ? 'Close interview room' : cvDoc.fileName ? 'Start Nexora interview' : 'Upload your CV first'}
                    </button>
                  )}
                  {nexoraInterviewOpen && !nexoraRecording && applyTarget && (
                    <div style={{ marginTop: '10px' }}>
                      <TavusInterviewStudio
                        userUid={signedInUid}
                        apiFetch={(path, init) => fetch(`${API_BASE}${path}`, init)}
                        candidateName={prereqValues.fullName || 'Candidate'}
                        linkedInterview={{ id: `nexora-practice-${applyTarget.id}`, jobTitle: applyTarget.title, companyName: 'Nexora AI Practice' }}
                        nexoraPractice={{
                          questions: buildNexoraPracticeQuestions(
                            applyTarget.title,
                            applyTarget.requiredSkills || [],
                            `${prereqValues.draftingNotes}\n${prereqValues.targetRole}\n${cvDoc.fileName || ''}`,
                          ),
                          cvContext: [
                            `CV text: ${nexoraCvText || 'No machine-readable CV text; use the candidate profile and listed skills.'}`,
                            `CV file: ${cvDoc.fileName || 'not attached'}`,
                            `Candidate profile notes: ${prereqValues.draftingNotes || 'none provided'}`,
                            `Candidate target role: ${prereqValues.targetRole || applyTarget.title}`,
                            `Relevant vacancy skills: ${(applyTarget.requiredSkills || []).join(', ') || 'not listed'}`,
                          ].join('\n'),
                        }}
                        onRecordingSaved={(recording) => {
                          setNexoraRecording(recording);
                          setNexoraInterviewOpen(false);
                        }}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {receiptCode ? (
          <div
            style={{
              padding: '16px',
              borderRadius: '12px',
              background: 'rgba(16,185,129,0.14)',
              color: '#a7f3d0',
              fontSize: '13px',
              lineHeight: 1.55,
            }}
          >
            <CheckCircle2
              style={{ width: '24px', height: '24px', color: '#34d399', marginBottom: '8px' }}
            />
            <div>
              Application submitted! Reference: <strong>{receiptCode}</strong>. Want Nexora AI to
              apply to additional verified sponsors automatically?{' '}
              <button
                type="button"
                onClick={() => onNavigate('/app')}
                style={{
                  color: '#38bdf8',
                  fontWeight: 800,
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                Open Autonomous Agent →
              </button>
            </div>
          </div>
        ) : undefined}
      </JobPrerequisiteModal>
    </div>
  );
};
