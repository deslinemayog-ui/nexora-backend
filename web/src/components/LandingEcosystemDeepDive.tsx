import React from 'react';
import {
  ArrowRight,
  Award,
  Briefcase,
  CheckCircle2,
  Flame,
  HeartHandshake,
  Lock,
  Rocket,
  ShieldCheck,
  Sparkles,
  Video,
  Wallet,
} from 'lucide-react';

interface LandingEcosystemDeepDiveProps {
  onNavigate: (to: string) => void;
  tavusHourlyRateUsd: number | null;
  jobAgentPerSubmissionUsd: number | null;
}

export const LandingEcosystemDeepDive: React.FC<LandingEcosystemDeepDiveProps> = ({
  onNavigate,
  tavusHourlyRateUsd,
  jobAgentPerSubmissionUsd,
}) => {
  const linkClick = (e: React.MouseEvent, to: string) => {
    e.preventDefault();
    onNavigate(to);
  };

  const hourlyLabel = tavusHourlyRateUsd !== null ? `$${tavusHourlyRateUsd.toFixed(2)}/hr` : 'live hourly rate';
  const jobPriceLabel =
    jobAgentPerSubmissionUsd !== null ? `$${jobAgentPerSubmissionUsd.toFixed(2)}` : 'live per-submission rate';

  return (
    <div style={{ maxWidth: '1440px', margin: '0 auto', padding: '24px clamp(16px, 3vw, 28px) 64px', display: 'flex', flexDirection: 'column', gap: 'clamp(32px, 5vw, 64px)' }}>
      {/* ==================== A. HOW NEXORA AI WORKS — END-TO-END ARCHITECTURE DIAGRAM ==================== */}
      <section id="how-it-works">
        <div style={{ textAlign: 'center', marginBottom: '32px' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '5px 14px',
              borderRadius: '999px',
              background: 'rgba(16, 185, 129, 0.14)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              color: '#6ee7b7',
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.9px',
              textTransform: 'uppercase',
              marginBottom: '12px',
            }}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Built For Everyone — Every Profession, Student, Founder &amp; Company
          </div>
          <h2 style={{ fontSize: 'clamp(28px, 3.8vw, 42px)', fontWeight: 900, letterSpacing: '-0.8px', margin: '0 0 12px', color: '#fff' }}>
            How Nexora AI Works End-to-End
          </h2>
          <p style={{ fontSize: '15px', color: '#94a3b8', maxWidth: '780px', margin: '0 auto', lineHeight: 1.65 }}>
            Whether you are a <strong style={{ color: '#e2e8f0' }}>mechanic, janitor, driver, cleaner, nurse, teacher, engineer, student, startup founder, or hiring employer</strong> — Nexora AI unites your documents, real-time opportunity discovery, live photorealistic AI twins, and autonomous execution in one transparent wallet-powered workspace.
          </p>
        </div>

        {/* Full-Width System Flow Architecture SVG */}
        <div
          style={{
            borderRadius: '22px',
            background: 'linear-gradient(155deg, rgba(15, 23, 42, 0.94), rgba(7, 12, 22, 0.96))',
            border: '1px solid rgba(56, 189, 248, 0.22)',
            padding: '22px',
            marginBottom: '26px',
            overflowX: 'auto',
          }}
        >
          <svg
            viewBox="0 0 1080 260"
            style={{ width: '100%', minWidth: '720px', height: 'auto', display: 'block' }}
            role="img"
            aria-label="Nexora AI End-to-End Platform Architecture Diagram"
          >
            <defs>
              <linearGradient id="nxGrad1" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#6366f1" stopOpacity="0.16" />
              </linearGradient>
              <linearGradient id="nxGrad2" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#10b981" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#06b6d4" stopOpacity="0.14" />
              </linearGradient>
              <linearGradient id="nxGrad3" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.26" />
                <stop offset="100%" stopColor="#ec4899" stopOpacity="0.14" />
              </linearGradient>
              <marker id="nxArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
              </marker>
            </defs>

            {/* Stage 1: Profile & Wallet */}
            <rect x="16" y="34" width="215" height="192" rx="16" fill="url(#nxGrad1)" stroke="#38bdf8" strokeWidth="1.5" />
            <text x="34" y="64" fill="#7dd3fc" fontSize="11" fontWeight="800" letterSpacing="1">STEP 1 · SAVE ONCE</text>
            <text x="34" y="88" fill="#ffffff" fontSize="15" fontWeight="800">Profile &amp; Prerequisites</text>
            <text x="34" y="114" fill="#cbd5e1" fontSize="11.5">• CV / Experience / Skills</text>
            <text x="34" y="135" fill="#cbd5e1" fontSize="11.5">• Startup Pitch Deck &amp; Plan</text>
            <text x="34" y="156" fill="#cbd5e1" fontSize="11.5">• Relocation / Study Docs</text>
            <text x="34" y="177" fill="#cbd5e1" fontSize="11.5">• Unified Nexora Wallet</text>
            <text x="34" y="206" fill="#6ee7b7" fontSize="11" fontWeight="700">Synced Securely to Cloud</text>

            {/* Arrow 1 -> 2 */}
            <line x1="231" y1="130" x2="275" y2="130" stroke="#38bdf8" strokeWidth="2.2" markerEnd="url(#nxArrow)" />

            {/* Stage 2: 4 Core AI Engines */}
            <rect x="282" y="14" width="490" height="232" rx="18" fill="rgba(15,23,42,0.85)" stroke="rgba(148,163,184,0.3)" strokeWidth="1.2" />
            <text x="302" y="39" fill="#94a3b8" fontSize="11" fontWeight="800" letterSpacing="1">STEP 2 · REAL-TIME AI ENGINES &amp; PORTALS</text>

            {/* Sub-box 2A */}
            <rect x="300" y="52" width="218" height="84" rx="12" fill="url(#nxGrad3)" stroke="#a78bfa" strokeWidth="1.2" />
            <text x="314" y="74" fill="#ddd6fe" fontSize="12" fontWeight="800">AI Pitch Rooms &amp; CEO Twin</text>
            <text x="314" y="94" fill="#cbd5e1" fontSize="10.5">Live Tavus Video Twin + PiP Cam</text>
            <text x="314" y="111" fill="#cbd5e1" fontSize="10.5">1-Click NDA + Minute Caps</text>
            <text x="314" y="126" fill="#6ee7b7" fontSize="10" fontWeight="700">/projects • /pitch-room</text>

            {/* Sub-box 2B */}
            <rect x="534" y="52" width="222" height="84" rx="12" fill="rgba(245,158,11,0.14)" stroke="#fbbf24" strokeWidth="1.2" />
            <text x="548" y="74" fill="#fde68a" fontSize="12" fontWeight="800">Pitch Studio &amp; Conflict Shield</text>
            <text x="548" y="94" fill="#cbd5e1" fontSize="10.5">3-Partner Mock VC Grill Panel</text>
            <text x="548" y="111" fill="#cbd5e1" fontSize="10.5">Portfolio Conflict Check + Heatmap</text>
            <text x="548" y="126" fill="#fde68a" fontSize="10" fontWeight="700">Auto-Hardens Your Deck</text>

            {/* Sub-box 2C */}
            <rect x="300" y="148" width="218" height="84" rx="12" fill="url(#nxGrad2)" stroke="#10b981" strokeWidth="1.2" />
            <text x="314" y="170" fill="#6ee7b7" fontSize="12" fontWeight="800">Universal Vacancies Portal</text>
            <text x="314" y="190" fill="#cbd5e1" fontSize="10.5">Live CV-Matched Scraping (Any Job)</text>
            <text x="314" y="207" fill="#cbd5e1" fontSize="10.5">Manual Review + 1-Click Apply</text>
            <text x="314" y="222" fill="#7dd3fc" fontSize="10" fontWeight="700">/vacancies • Zero Fake Jobs</text>

            {/* Sub-box 2D */}
            <rect x="534" y="148" width="222" height="84" rx="12" fill="url(#nxGrad1)" stroke="#38bdf8" strokeWidth="1.2" />
            <text x="548" y="170" fill="#7dd3fc" fontSize="12" fontWeight="800">Venture Backing &amp; Hiring</text>
            <text x="548" y="190" fill="#cbd5e1" fontSize="10.5">Wallet-Backed Project Donations</text>
            <text x="548" y="207" fill="#cbd5e1" fontSize="10.5">Proctored Exams &amp; AI Interviews</text>
            <text x="548" y="222" fill="#6ee7b7" fontSize="10" fontWeight="700">/projects • /company</text>

            {/* Arrow 2 -> 3 */}
            <line x1="772" y1="130" x2="816" y2="130" stroke="#38bdf8" strokeWidth="2.2" markerEnd="url(#nxArrow)" />

            {/* Stage 3: Verified Real-World Outcomes */}
            <rect x="824" y="34" width="240" height="192" rx="16" fill="url(#nxGrad2)" stroke="#10b981" strokeWidth="1.5" />
            <text x="842" y="64" fill="#6ee7b7" fontSize="11" fontWeight="800" letterSpacing="1">STEP 3 · REAL OUTCOMES</text>
            <text x="842" y="88" fill="#ffffff" fontSize="15" fontWeight="800">Verified Receipts &amp; Growth</text>
            <text x="842" y="114" fill="#cbd5e1" fontSize="11.5">✓ Real Employer Submissions</text>
            <text x="842" y="135" fill="#cbd5e1" fontSize="11.5">✓ Direct Investor Funding</text>
            <text x="842" y="156" fill="#cbd5e1" fontSize="11.5">✓ Watermarked NDA Access</text>
            <text x="842" y="177" fill="#cbd5e1" fontSize="11.5">✓ Live Reply &amp; Email Tracking</text>
            <text x="842" y="206" fill="#fde68a" fontSize="11" fontWeight="700">Pay Only For Verified Actions</text>
          </svg>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: '16px' }}>
          {[
            {
              title: '1. Upload Once, Reuse Everywhere',
              body: 'Save your CV, certificates, pitch deck, or business plan once. Every portal and specialist agent automatically pre-fills your details so you never fill repetitive forms again.',
            },
            {
              title: '2. Zero Dummy Listings, 100% Live Data',
              body: 'Every project on the Projects Portal is created by a real founder, and every job on the Vacancies Portal is either posted by a verified company or scraped live in real time for your exact profession.',
            },
            {
              title: '3. One Unified Wallet & Transparent Billing',
              body: 'Start with free credits, top up anytime via Paystack, and use one balance across job submissions, relocation dossiers, scholarships, project donations, and live AI video twins.',
            },
          ].map((c) => (
            <div
              key={c.title}
              style={{
                padding: '20px',
                borderRadius: '16px',
                background: 'rgba(15, 23, 42, 0.78)',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <h3 style={{ fontSize: '15.5px', fontWeight: 800, color: '#fff', margin: '0 0 8px' }}>{c.title}</h3>
              <p style={{ fontSize: '13px', color: '#94a3b8', lineHeight: 1.6, margin: 0 }}>{c.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ==================== B. DEEP DIVE 1: INTERACTIVE AI PITCH ROOMS & AI CEO VIDEO TWIN ==================== */}
      <section
        id="ai-pitch-rooms"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
          gap: 'clamp(20px, 3vw, 32px)',
          alignItems: 'center',
          padding: 'clamp(16px, 3vw, 32px)',
          borderRadius: '24px',
          background: 'linear-gradient(145deg, rgba(15,23,42,0.92), rgba(17,24,39,0.88))',
          border: '1px solid rgba(129, 140, 248, 0.28)',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '7px',
              padding: '5px 12px',
              borderRadius: '999px',
              background: 'rgba(99, 102, 241, 0.18)',
              border: '1px solid rgba(129, 140, 248, 0.4)',
              color: '#c7d2fe',
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.8px',
              textTransform: 'uppercase',
              marginBottom: '12px',
              maxWidth: '100%',
            }}
          >
            <Video className="w-3.5 h-3.5" />
            Interactive AI Pitch Rooms &amp; AI CEO Twin
          </div>
          <h2 style={{ fontSize: 'clamp(24px, 3vw, 34px)', fontWeight: 900, color: '#fff', margin: '0 0 12px', lineHeight: 1.15 }}>
            Your Photorealistic AI CEO Pitches Investors 24/7 — With IP &amp; Credit Controls
          </h2>
          <p style={{ fontSize: '14px', color: '#cbd5e1', lineHeight: 1.65, margin: '0 0 18px' }}>
            Stop sending dead PDF attachments into black holes. Every <strong style={{ color: '#fff' }}>Find Investors</strong> project automatically gets a live <strong style={{ color: '#a5b4fc' }}>Interactive AI Pitch Room</strong> where investors inspect your deck, speak face-to-face with your AI Founder Twin, and unlock your Business Plan only after signing an electronic NDA.
          </p>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 22px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '13px', color: '#cbd5e1' }}>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Owner-Configured AI Twin (Face + Voice):</strong> Preview photorealistic Tavus video faces &amp; voices (or train your own face &amp; clone your voice). Investors never pick or switch your model.</span>
            </li>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Credit-Safe Minute Caps &amp; Smart Auto-End:</strong> Set custom per-investor minute limits (1–30 min at {hourlyLabel}, pro-rated). Calls cut off automatically at the limit OR the instant the AI detects the conversation has wrapped up.</span>
            </li>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>1-Click Mutual NDA &amp; Live Financial Sandbox:</strong> Your full Business Plan &amp; 3-year interactive revenue/burn sliders stay locked behind a watermarked electronic NDA — plus a 1-click access Kill-Switch per VC.</span>
            </li>
          </ul>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <a
              href="/projects"
              onClick={(e) => linkClick(e, '/projects')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '7px',
                padding: '11px 18px',
                borderRadius: '11px',
                background: 'linear-gradient(135deg, #6366f1, #10b981)',
                color: '#fff',
                fontWeight: 800,
                fontSize: '13px',
                textDecoration: 'none',
              }}
            >
              <Rocket className="w-4 h-4" />
              Explore Live Pitch Rooms
              <ArrowRight className="w-4 h-4" />
            </a>
            <a
              href="/app?agent=MEETING_AGENT"
              onClick={(e) => linkClick(e, '/app?agent=MEETING_AGENT')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '7px',
                padding: '11px 16px',
                borderRadius: '11px',
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.14)',
                color: '#e2e8f0',
                fontWeight: 700,
                fontSize: '13px',
                textDecoration: 'none',
              }}
            >
              Train Your Own Face / Voice
            </a>
          </div>
        </div>

        {/* SVG Diagram: Interactive Pitch Room & Live AI Twin Split Layout */}
        <div
          style={{
            minWidth: 0,
            borderRadius: '18px',
            background: '#05090e',
            border: '1px solid rgba(255,255,255,0.1)',
            padding: 'clamp(10px, 2vw, 16px)',
          }}
        >
          <svg viewBox="0 0 520 355" style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Interactive AI Pitch Room and AI CEO Video Twin Diagram">
            {/* Browser Top Bar */}
            <rect x="6" y="6" width="508" height="343" rx="14" fill="#0b1220" stroke="#334155" strokeWidth="1.2" />
            <rect x="6" y="6" width="508" height="34" rx="14" fill="#111827" />
            <circle cx="26" cy="23" r="4.5" fill="#ef4444" />
            <circle cx="42" cy="23" r="4.5" fill="#f59e0b" />
            <circle cx="58" cy="23" r="4.5" fill="#10b981" />
            <text x="80" y="27" fill="#94a3b8" fontSize="10.5" fontWeight="700">nexora.empirelabs.digital/pitch-room/your-venture</text>

            {/* Left Column: Watermarked Slides + NDA Vault */}
            <rect x="20" y="54" width="280" height="150" rx="11" fill="#131e33" stroke="#38bdf8" strokeOpacity="0.45" />
            <rect x="32" y="64" width="166" height="16" rx="8" fill="rgba(56,189,248,0.18)" />
            <text x="40" y="75" fill="#7dd3fc" fontSize="8.5" fontWeight="800">WATERMARKED FOR SEQUOIA · SLIDE 3/12</text>
            <text x="32" y="102" fill="#fff" fontSize="13.5" fontWeight="800">Interactive Pitch Deck</text>
            <text x="32" y="121" fill="#94a3b8" fontSize="10">• Tailored Polymorphic VC Thesis Slide</text>
            <text x="32" y="137" fill="#94a3b8" fontSize="10">• Per-Slide Dwell Time Heatmap Tracked</text>
            <text x="32" y="153" fill="#94a3b8" fontSize="10">• Founder Twin Auto-Jumps to Cited Slide</text>
            <rect x="32" y="168" width="256" height="24" rx="6" fill="rgba(16,185,129,0.14)" stroke="#10b981" strokeOpacity="0.4" />
            <text x="42" y="184" fill="#6ee7b7" fontSize="9.5" fontWeight="700">📊 Live Telemetry: Investor spent 74s on Financials</text>

            {/* NDA Vault Box */}
            <rect x="20" y="216" width="280" height="118" rx="11" fill="rgba(99,102,241,0.12)" stroke="#818cf8" strokeDasharray="4 3" />
            <text x="34" y="238" fill="#c7d2fe" fontSize="11" fontWeight="800">🔒 IP-SAFE 1-CLICK MUTUAL NDA VAULT</text>
            <text x="34" y="258" fill="#cbd5e1" fontSize="10">1. Investor signs digital Mutual NDA</text>
            <text x="34" y="275" fill="#cbd5e1" fontSize="10">2. Unlocks Full Business Plan PDF</text>
            <text x="34" y="292" fill="#cbd5e1" fontSize="10">3. Unlocks 3-Yr Revenue / Burn Sliders</text>
            <rect x="34" y="303" width="142" height="20" rx="6" fill="#6366f1" />
            <text x="46" y="316" fill="#fff" fontSize="9.5" fontWeight="800">Sign NDA &amp; Unlock Vault</text>

            {/* Right Column: Fixed Full-Height Live Video AI CEO Twin */}
            <rect x="312" y="54" width="188" height="280" rx="12" fill="#0f172a" stroke="#10b981" strokeWidth="1.4" />
            <rect x="312" y="54" width="188" height="32" rx="12" fill="rgba(16,185,129,0.18)" />
            <text x="324" y="74" fill="#6ee7b7" fontSize="10" fontWeight="800">🎥 LIVE AI CEO TWIN</text>

            {/* Avatar Screen */}
            <rect x="322" y="96" width="168" height="162" rx="10" fill="#172554" stroke="#6366f1" strokeOpacity="0.4" />
            <rect x="330" y="104" width="94" height="17" rx="8" fill="rgba(2,6,23,0.8)" stroke="#10b981" />
            <circle cx="340" cy="112.5" r="3" fill="#10b981" />
            <text x="348" y="116" fill="#6ee7b7" fontSize="8.5" fontWeight="800">LIVE · 04:18 left</text>

            {/* Stylized AI CEO Silhouette */}
            <circle cx="406" cy="156" r="24" fill="#6366f1" fillOpacity="0.35" stroke="#a5b4fc" strokeWidth="1.5" />
            <path d="M372 214 C372 190, 440 190, 440 214" fill="#6366f1" fillOpacity="0.3" stroke="#a5b4fc" strokeWidth="1.5" />
            <text x="348" y="232" fill="#e2e8f0" fontSize="9" fontWeight="700">Owner&apos;s Tavus AI CEO</text>

            {/* Investor Self-View PiP Webcam */}
            <rect x="434" y="210" width="50" height="40" rx="6" fill="#020617" stroke="#818cf8" strokeWidth="1.5" />
            <circle cx="459" cy="224" r="6.5" fill="#38bdf8" fillOpacity="0.5" />
            <text x="441" y="245" fill="#fff" fontSize="7.5" fontWeight="800">You (PiP)</text>

            {/* Controls + Smart Auto-End Note */}
            <rect x="322" y="266" width="50" height="22" rx="6" fill="rgba(255,255,255,0.08)" />
            <text x="332" y="280" fill="#cbd5e1" fontSize="9" fontWeight="700">Mic</text>
            <rect x="378" y="266" width="50" height="22" rx="6" fill="rgba(255,255,255,0.08)" />
            <text x="389" y="280" fill="#cbd5e1" fontSize="9" fontWeight="700">Cam</text>
            <rect x="434" y="266" width="56" height="22" rx="6" fill="#ef4444" />
            <text x="447" y="280" fill="#fff" fontSize="9" fontWeight="800">End</text>
            <text x="324" y="308" fill="#fde68a" fontSize="8.8" fontWeight="700">⏱️ Auto-ends at cap or</text>
            <text x="324" y="321" fill="#fde68a" fontSize="8.8" fontWeight="700">when conversation ends</text>
          </svg>
        </div>
      </section>

      {/* ==================== C. DEEP DIVE 2: INVESTOR READINESS & PITCH STUDIO ==================== */}
      <section
        id="pitch-studio"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
          gap: 'clamp(20px, 3vw, 32px)',
          alignItems: 'center',
          padding: 'clamp(16px, 3vw, 32px)',
          borderRadius: '24px',
          background: 'linear-gradient(145deg, rgba(15,23,42,0.92), rgba(24,20,38,0.88))',
          border: '1px solid rgba(251, 191, 36, 0.28)',
        }}
      >
        {/* SVG Diagram: 3-Partner Mock Panel + Conflict Shield */}
        <div
          style={{
            minWidth: 0,
            borderRadius: '18px',
            background: '#05090e',
            border: '1px solid rgba(255,255,255,0.1)',
            padding: '16px',
          }}
        >
          <svg viewBox="0 0 520 330" style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Mock Investor Panel and Competitor Conflict Shield Diagram">
            <rect x="6" y="6" width="508" height="318" rx="14" fill="#0b1220" stroke="#334155" strokeWidth="1.2" />
            <text x="24" y="34" fill="#fde68a" fontSize="11" fontWeight="800" letterSpacing="1">INVESTOR READINESS &amp; PITCH STUDIO</text>

            {/* 3 AI Partners */}
            <rect x="24" y="48" width="148" height="92" rx="11" fill="rgba(249,115,22,0.14)" stroke="#fb923c" />
            <text x="36" y="70" fill="#fed7aa" fontSize="11" fontWeight="800">Marcus Vance</text>
            <text x="36" y="86" fill="#94a3b8" fontSize="9.5">Unit-Economics Hawk</text>
            <text x="36" y="106" fill="#cbd5e1" fontSize="9">Grills CAC, margins,</text>
            <text x="36" y="120" fill="#cbd5e1" fontSize="9">burn &amp; 3-yr runway</text>

            <rect x="186" y="48" width="148" height="92" rx="11" fill="rgba(168,85,247,0.14)" stroke="#c084fc" />
            <text x="198" y="70" fill="#e9d5ff" fontSize="11" fontWeight="800">Dr. Priya Nair</text>
            <text x="198" y="86" fill="#94a3b8" fontSize="9.5">Deep-Tech Skeptic</text>
            <text x="198" y="106" fill="#cbd5e1" fontSize="9">Challenges IP moat,</text>
            <text x="198" y="120" fill="#cbd5e1" fontSize="9">defensibility &amp; AI edge</text>

            <rect x="348" y="48" width="148" height="92" rx="11" fill="rgba(56,189,248,0.14)" stroke="#38bdf8" />
            <text x="360" y="70" fill="#bae6fd" fontSize="11" fontWeight="800">David Okafor</text>
            <text x="360" y="86" fill="#94a3b8" fontSize="9.5">GTM Scale Operator</text>
            <text x="360" y="106" fill="#cbd5e1" fontSize="9">Tests distribution,</text>
            <text x="360" y="120" fill="#cbd5e1" fontSize="9">pricing &amp; procurement</text>

            {/* Arrow Down to Hardening */}
            <line x1="260" y1="140" x2="260" y2="168" stroke="#fbbf24" strokeWidth="2" markerEnd="url(#nxArrow)" />

            {/* Auto-Hardening Bar */}
            <rect x="24" y="172" width="472" height="50" rx="10" fill="rgba(16,185,129,0.14)" stroke="#10b981" />
            <text x="40" y="193" fill="#6ee7b7" fontSize="11" fontWeight="800">⚡ FUNDABILITY SCORE (0–100) + 1-CLICK AUTO-HARDEN</text>
            <text x="40" y="211" fill="#cbd5e1" fontSize="10">Top deal-killers automatically turned into an Objection-Proof Slide + AI Twin memory</text>

            {/* Arrow Down to Conflict Shield */}
            <line x1="260" y1="222" x2="260" y2="246" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#nxArrow)" />

            {/* Competitor Conflict Shield */}
            <rect x="24" y="250" width="226" height="58" rx="10" fill="rgba(239,68,68,0.14)" stroke="#f87171" />
            <text x="38" y="272" fill="#fca5a5" fontSize="10.5" fontWeight="800">🚫 HIGH CONFLICT BLOCKED</text>
            <text x="38" y="290" fill="#cbd5e1" fontSize="9.5">VC funds direct rival → Deck withheld</text>

            <rect x="270" y="250" width="226" height="58" rx="10" fill="rgba(56,189,248,0.14)" stroke="#38bdf8" />
            <text x="284" y="272" fill="#7dd3fc" fontSize="10.5" fontWeight="800">🛡️ CLEAR VC · CUSTOM SLIDE</text>
            <text x="284" y="290" fill="#cbd5e1" fontSize="9.5">Bespoke thesis slide injected per VC</text>
          </svg>
        </div>

        <div>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '5px 12px',
              borderRadius: '999px',
              background: 'rgba(245, 158, 11, 0.16)',
              border: '1px solid rgba(251, 191, 36, 0.4)',
              color: '#fde68a',
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.8px',
              textTransform: 'uppercase',
              marginBottom: '12px',
            }}
          >
            <Flame className="w-3.5 h-3.5" />
            Pitch Room Practice &amp; Conflict Shield
          </div>
          <h2 style={{ fontSize: 'clamp(24px, 3vw, 34px)', fontWeight: 900, color: '#fff', margin: '0 0 12px', lineHeight: 1.15 }}>
            Practice Against a Brutal 3-Partner AI VC Panel Before You Pitch For Real
          </h2>
          <p style={{ fontSize: '14px', color: '#cbd5e1', lineHeight: 1.65, margin: '0 0 18px' }}>
            Hooked directly into every <strong style={{ color: '#fff' }}>Find Investors</strong> project header, our <strong style={{ color: '#fde68a' }}>Investor Readiness &amp; Pitch Studio</strong> lets you rehearse tough partner Q&amp;A, patch weak points automatically, and check VC portfolios for rival investments before a single email leaves your account.
          </p>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 22px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '13px', color: '#cbd5e1' }}>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <Award className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Mock Investor Panel (Voice or Text):</strong> Defend your numbers against 3 distinct VC archetypes and earn a 5-pillar Fundability Score.</span>
            </li>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <ShieldCheck className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Competitor Conflict Shield:</strong> Scans target VCs&apos; portfolios so you never accidentally pitch your trade secrets to a competitor&apos;s backer.</span>
            </li>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <Lock className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Slide Heatmaps &amp; Revoke Kill-Switch:</strong> See exactly which slides each VC read, every question they asked your AI Twin, and revoke any link instantly.</span>
            </li>
          </ul>
          <a
            href="/app"
            onClick={(e) => linkClick(e, '/app')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '11px 18px',
              borderRadius: '11px',
              background: 'linear-gradient(135deg, #f59e0b, #ea580c)',
              color: '#0f172a',
              fontWeight: 800,
              fontSize: '13px',
              textDecoration: 'none',
            }}
          >
            Launch Investor Pitch Studio
            <ArrowRight className="w-4 h-4" />
          </a>
        </div>
      </section>

      {/* ==================== D. DEEP DIVE 3: BACKING VENTURES & WALLET DONATIONS ==================== */}
      <section
        id="venture-backing"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
          gap: 'clamp(20px, 3vw, 32px)',
          alignItems: 'center',
          padding: 'clamp(16px, 3vw, 32px)',
          borderRadius: '24px',
          background: 'linear-gradient(145deg, rgba(15,23,42,0.92), rgba(8,28,28,0.9))',
          border: '1px solid rgba(16, 185, 129, 0.3)',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '5px 12px',
              borderRadius: '999px',
              background: 'rgba(16, 185, 129, 0.16)',
              border: '1px solid rgba(16, 185, 129, 0.4)',
              color: '#6ee7b7',
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.8px',
              textTransform: 'uppercase',
              marginBottom: '12px',
            }}
          >
            <HeartHandshake className="w-3.5 h-3.5" />
            Projects Showcase, Backing &amp; Donations
          </div>
          <h2 style={{ fontSize: 'clamp(24px, 3vw, 34px)', fontWeight: 900, color: '#fff', margin: '0 0 12px', lineHeight: 1.15 }}>
            Discover Real Founder Ventures &amp; Back Them Directly From Your Wallet
          </h2>
          <p style={{ fontSize: '14px', color: '#cbd5e1', lineHeight: 1.65, margin: '0 0 18px' }}>
            Our public <strong style={{ color: '#6ee7b7' }}>Projects &amp; Backing Portal</strong> showcases genuine founder-submitted startups — zero seeded placeholders. Anyone can open a project&apos;s Interactive AI Pitch Room, interview the founder&apos;s AI Twin, and support the mission through verified wallet-backed donations or grants.
          </p>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 22px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '13px', color: '#cbd5e1' }}>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <Wallet className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Verified Main-Wallet Backing:</strong> Backers sign in, view their live Nexora wallet balance, and donate directly — with Paystack checkout available for instant top-ups.</span>
            </li>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Seamless Auto-Return Login:</strong> New backers who register from a project page are brought straight back to that exact project once signed in.</span>
            </li>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <ShieldCheck className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>100% Honest Funding Totals:</strong> Verified paid contributions are tracked strictly separately from pledges — zero inflated metrics.</span>
            </li>
          </ul>
          <a
            href="/projects"
            onClick={(e) => linkClick(e, '/projects')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '11px 18px',
              borderRadius: '11px',
              background: 'linear-gradient(135deg, #10b981, #059669)',
              color: '#022c22',
              fontWeight: 800,
              fontSize: '13px',
              textDecoration: 'none',
            }}
          >
            <HeartHandshake className="w-4 h-4" />
            Visit Projects &amp; Backing Portal
            <ArrowRight className="w-4 h-4" />
          </a>
        </div>

        {/* SVG Diagram: Wallet-Backed Venture Donation Pipeline */}
        <div
          style={{
            borderRadius: '18px',
            background: '#05090e',
            border: '1px solid rgba(255,255,255,0.1)',
            padding: '16px',
          }}
        >
          <svg viewBox="0 0 520 310" style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Wallet-Backed Venture Donations Flow Diagram">
            <rect x="6" y="6" width="508" height="298" rx="14" fill="#0b1220" stroke="#334155" strokeWidth="1.2" />
            <text x="24" y="34" fill="#6ee7b7" fontSize="11" fontWeight="800" letterSpacing="1">TRANSPARENT WALLET-BACKED FUNDING FLOW</text>

            {/* Node 1 */}
            <rect x="24" y="52" width="215" height="92" rx="12" fill="rgba(56,189,248,0.13)" stroke="#38bdf8" />
            <text x="38" y="76" fill="#7dd3fc" fontSize="11" fontWeight="800">1. Discover &amp; Diligence</text>
            <text x="38" y="96" fill="#cbd5e1" fontSize="10">Browse real ventures on /projects</text>
            <text x="38" y="113" fill="#cbd5e1" fontSize="10">Chat or Video Call AI CEO Twin</text>
            <text x="38" y="130" fill="#cbd5e1" fontSize="10">Review Readiness Score &amp; Slides</text>

            {/* Arrow 1 -> 2 */}
            <line x1="239" y1="98" x2="275" y2="98" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#nxArrow)" />

            {/* Node 2 */}
            <rect x="282" y="52" width="214" height="92" rx="12" fill="rgba(99,102,241,0.15)" stroke="#818cf8" />
            <text x="296" y="76" fill="#c7d2fe" fontSize="11" fontWeight="800">2. Auth &amp; Wallet Check</text>
            <text x="296" y="96" fill="#cbd5e1" fontSize="10">Sign in / Register (Auto-Returns)</text>
            <text x="296" y="113" fill="#cbd5e1" fontSize="10">Live Nexora Wallet Balance Shown</text>
            <text x="296" y="130" fill="#fde68a" fontSize="10">Top Up via Paystack if needed</text>

            {/* Arrow 2 -> 3 */}
            <line x1="389" y1="144" x2="389" y2="178" stroke="#10b981" strokeWidth="2" markerEnd="url(#nxArrow)" />

            {/* Node 3 */}
            <rect x="24" y="184" width="472" height="102" rx="12" fill="rgba(16,185,129,0.14)" stroke="#10b981" />
            <text x="40" y="208" fill="#6ee7b7" fontSize="11.5" fontWeight="800">3. Instant Verified Transfer &amp; Live Backer Wall</text>
            <text x="40" y="229" fill="#cbd5e1" fontSize="10.5">✓ Donation deducted cleanly from backer&apos;s main Nexora wallet &amp; synced to Firestore</text>
            <text x="40" y="248" fill="#cbd5e1" fontSize="10.5">✓ Venture&apos;s verified Raised Progress Bar &amp; Supporter Count update immediately</text>
            <text x="40" y="267" fill="#cbd5e1" fontSize="10.5">✓ Founder notified with backer&apos;s name, support type (Donation / Grant / Angel) &amp; note</text>
          </svg>
        </div>
      </section>

      {/* ==================== E. DEEP DIVE 4: UNIVERSAL REAL-TIME VACANCIES PORTAL ==================== */}
      <section
        id="vacancies-deep-dive"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
          gap: 'clamp(20px, 3vw, 32px)',
          alignItems: 'center',
          padding: 'clamp(16px, 3vw, 32px)',
          borderRadius: '24px',
          background: 'linear-gradient(145deg, rgba(15,23,42,0.92), rgba(10,22,38,0.92))',
          border: '1px solid rgba(56, 189, 248, 0.3)',
        }}
      >
        {/* SVG Diagram: Universal Real-Time CV-Matched Scraping */}
        <div
          style={{
            minWidth: 0,
            borderRadius: '18px',
            background: '#05090e',
            border: '1px solid rgba(255,255,255,0.1)',
            padding: 'clamp(10px, 2vw, 16px)',
          }}
        >
          <svg viewBox="0 0 520 330" style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Universal Real-Time CV-Matched Vacancies Scraping Diagram">
            <rect x="6" y="6" width="508" height="318" rx="14" fill="#0b1220" stroke="#334155" strokeWidth="1.2" />
            <text x="24" y="34" fill="#7dd3fc" fontSize="11" fontWeight="800" letterSpacing="1">UNIVERSAL VACANCIES — EVERY PROFESSION WORLDWIDE</text>

            {/* Profession Pills */}
            <rect x="24" y="48" width="90" height="24" rx="12" fill="rgba(56,189,248,0.16)" stroke="#38bdf8" />
            <text x="40" y="64" fill="#bae6fd" fontSize="9.5" fontWeight="700">Mechanics</text>
            <rect x="122" y="48" width="84" height="24" rx="12" fill="rgba(16,185,129,0.16)" stroke="#10b981" />
            <text x="142" y="64" fill="#a7f3d0" fontSize="9.5" fontWeight="700">Janitors</text>
            <rect x="214" y="48" width="84" height="24" rx="12" fill="rgba(168,85,247,0.16)" stroke="#c084fc" />
            <text x="234" y="64" fill="#e9d5ff" fontSize="9.5" fontWeight="700">Nurses</text>
            <rect x="306" y="48" width="88" height="24" rx="12" fill="rgba(245,158,11,0.16)" stroke="#fbbf24" />
            <text x="322" y="64" fill="#fde68a" fontSize="9.5" fontWeight="700">Teachers</text>
            <rect x="402" y="48" width="94" height="24" rx="12" fill="rgba(236,72,153,0.16)" stroke="#f472b6" />
            <text x="415" y="64" fill="#fbcfe8" fontSize="9.5" fontWeight="700">+ Any Role</text>

            {/* Arrow Down to Real-Time Scraper */}
            <line x1="260" y1="74" x2="260" y2="100" stroke="#38bdf8" strokeWidth="2" markerEnd="url(#nxArrow)" />

            <rect x="24" y="106" width="472" height="72" rx="12" fill="rgba(30,41,59,0.9)" stroke="#38bdf8" />
            <text x="40" y="129" fill="#fff" fontSize="12" fontWeight="800">⚡ Real-Time Multi-Board Live Scraper + Company Vacancies</text>
            <text x="40" y="149" fill="#cbd5e1" fontSize="10">Reads your saved CV profession (or any keyword + country you search)</text>
            <text x="40" y="166" fill="#6ee7b7" fontSize="10" fontWeight="700">Zero dummy jobs — pulls live employer links &amp; verified company roles</text>

            {/* Split Arrows to Dual Apply Modes */}
            <line x1="145" y1="178" x2="145" y2="208" stroke="#10b981" strokeWidth="2" markerEnd="url(#nxArrow)" />
            <line x1="375" y1="178" x2="375" y2="208" stroke="#818cf8" strokeWidth="2" markerEnd="url(#nxArrow)" />

            {/* Left Apply Mode */}
            <rect x="24" y="214" width="228" height="92" rx="12" fill="rgba(16,185,129,0.14)" stroke="#10b981" />
            <text x="38" y="236" fill="#6ee7b7" fontSize="11" fontWeight="800">Manual Review &amp; Direct Apply</text>
            <text x="38" y="255" fill="#cbd5e1" fontSize="9.8">• Pre-filled with JOB_AGENT</text>
            <text x="38" y="271" fill="#cbd5e1" fontSize="9.8">  saved CV, email &amp; phone</text>
            <text x="38" y="287" fill="#cbd5e1" fontSize="9.8">• 1-click submit to employer</text>

            {/* Right Apply Mode */}
            <rect x="268" y="214" width="228" height="92" rx="12" fill="rgba(99,102,241,0.15)" stroke="#818cf8" />
            <text x="282" y="236" fill="#c7d2fe" fontSize="11" fontWeight="800">1-Click AI Submit ({jobPriceLabel})</text>
            <text x="282" y="255" fill="#cbd5e1" fontSize="9.8">• Pick exact scraped job you like</text>
            <text x="282" y="271" fill="#cbd5e1" fontSize="9.8">• Nexora tailors &amp; dispatches</text>
            <text x="282" y="287" fill="#cbd5e1" fontSize="9.8">• Verified delivery receipt</text>
          </svg>
        </div>

        <div>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '5px 12px',
              borderRadius: '999px',
              background: 'rgba(56, 189, 248, 0.16)',
              border: '1px solid rgba(56, 189, 248, 0.4)',
              color: '#7dd3fc',
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.8px',
              textTransform: 'uppercase',
              marginBottom: '12px',
            }}
          >
            <Briefcase className="w-3.5 h-3.5" />
            Universal Vacancies Portal — For Every Profession
          </div>
          <h2 style={{ fontSize: 'clamp(24px, 3vw, 34px)', fontWeight: 900, color: '#fff', margin: '0 0 12px', lineHeight: 1.15 }}>
            Real-Time Job Scraping Matched to Your CV — From Mechanics &amp; Janitors to Nurses &amp; Engineers
          </h2>
          <p style={{ fontSize: '14px', color: '#cbd5e1', lineHeight: 1.65, margin: '0 0 18px' }}>
            Nexora AI never limits who can find work. Open the <strong style={{ color: '#7dd3fc' }}>Vacancies Portal</strong> and our scraper automatically pulls live real-time openings based on your saved CV or any job title &amp; country you type — with zero fake listings.
          </p>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 22px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '13px', color: '#cbd5e1' }}>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Pre-Filled JOB_AGENT Prerequisites:</strong> Clicking &ldquo;Apply Directly&rdquo; automatically displays your saved CV, name, phone, and role so you submit in seconds without re-typing.</span>
            </li>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Manual Review + 1-Click AI Submit:</strong> Inspect every scraped job yourself, then apply on the employer&apos;s official portal or click <strong style={{ color: '#6ee7b7' }}>AI Submit ({jobPriceLabel})</strong> to let Nexora apply for you.</span>
            </li>
            <li style={{ display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
              <CheckCircle2 className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
              <span><strong style={{ color: '#fff' }}>Local &amp; Visa-Sponsored Filter:</strong> Toggle &ldquo;Visa Sponsored Only&rdquo; anytime to surface international relocation pathways across any profession.</span>
            </li>
          </ul>
          <a
            href="/vacancies"
            onClick={(e) => linkClick(e, '/vacancies')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              padding: '11px 18px',
              borderRadius: '11px',
              background: 'linear-gradient(135deg, #0284c7, #2563eb)',
              color: '#fff',
              fontWeight: 800,
              fontSize: '13px',
              textDecoration: 'none',
            }}
          >
            <Briefcase className="w-4 h-4" />
            Search Real-Time Live Vacancies
            <ArrowRight className="w-4 h-4" />
          </a>
        </div>
      </section>
    </div>
  );
};
