import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  FileText,
  AlertCircle,
  Play,
  ArrowLeft,
  Download,
  Award,
  ShieldAlert,
  ShieldCheck,
  Maximize2,
  Lock,
  EyeOff,
} from 'lucide-react';

interface AssignmentsViewProps {
  userUid: string;
  candidateName: string;
  candidateEmail: string;
  candidatePhone?: string;
  cvFileName?: string;
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>;
  resolveApiUrl: (url?: string) => string;
  onClose: () => void;
  onOpenPrerequisites?: (assignment: any) => void;
  refreshKey?: number;
}

type CategoryTab = 'EMPLOYMENT';

const STATUS_BADGE: Record<string, { label: string; bg: string; color: string }> = {
  NOT_STARTED: { label: 'Not Started', bg: 'rgba(100,116,139,0.2)', color: '#cbd5e1' },
  PREREQUISITES_REQUIRED: { label: 'Prerequisites Required', bg: 'rgba(245,158,11,0.18)', color: '#fcd34d' },
  READY_TO_START: { label: 'Ready to Start', bg: 'rgba(6,182,212,0.18)', color: '#67e8f9' },
  IN_PROGRESS: { label: 'In Progress', bg: 'rgba(59,130,246,0.2)', color: '#93c5fd' },
  SUBMITTED: { label: 'Submitted', bg: 'rgba(99,102,241,0.2)', color: '#c7d2fe' },
  UNDER_REVIEW: { label: 'Under Review', bg: 'rgba(168,85,247,0.2)', color: '#e9d5ff' },
  PASSED: { label: 'Passed', bg: 'rgba(16,185,129,0.2)', color: '#6ee7b7' },
  FAILED: { label: 'Failed', bg: 'rgba(239,68,68,0.2)', color: '#fca5a5' },
  DISQUALIFIED: { label: 'Disqualified', bg: 'rgba(220,38,38,0.28)', color: '#fecaca' },
  EXPIRED: { label: 'Expired', bg: 'rgba(100,116,139,0.25)', color: '#94a3b8' },
};

const MAX_TAB_SWITCHES = 2;

export const AssignmentsView: React.FC<AssignmentsViewProps> = ({
  userUid,
  candidateName,
  candidateEmail,
  candidatePhone,
  cvFileName,
  apiFetch,
  resolveApiUrl,
  onClose,
  onOpenPrerequisites,
  refreshKey,
}) => {
  const [assignments, setAssignments] = useState<any[]>([]);
  const [transcripts, setTranscripts] = useState<any[]>([]);
  const [publicVacancies, setPublicVacancies] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Sub-views: list | prereq | instructions | runner | result
  const [mode, setMode] = useState<'list' | 'prereq' | 'instructions' | 'runner' | 'result'>('list');
  const [selectedAsg, setSelectedAsg] = useState<any | null>(null);
  const [prereqForm, setPrereqForm] = useState<Record<string, any>>({});
  const [rulesAccepted, setRulesAccepted] = useState(false);

  // Active timed assessment session
  const [session, setSession] = useState<any | null>(null);
  const [currentQIdx, setCurrentQIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [remainingSec, setRemainingSec] = useState(0);
  const [questionStartMs, setQuestionStartMs] = useState(Date.now());
  const [resultData, setResultData] = useState<any | null>(null);
  const [startingSession, setStartingSession] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);

  // Assignment-only anti-cheating & proctoring state (strictly active ONLY during mode === 'runner')
  const [tabSwitchCount, setTabSwitchCount] = useState(0);
  const [proctorSummary, setProctorSummary] = useState<any | null>(null);
  const [proctorToast, setProctorToast] = useState<string | null>(null);
  const [showTabWarningModal, setShowTabWarningModal] = useState(false);
  const [screenshotShield, setScreenshotShield] = useState(false);
  const [cursorLeftViewport, setCursorLeftViewport] = useState(false);
  const [windowBlurred, setWindowBlurred] = useState(false);
  const [splitScreenBlocked, setSplitScreenBlocked] = useState(false);
  const [devtoolsBlocked, setDevtoolsBlocked] = useState(false);
  const [duplicateTabBlocked, setDuplicateTabBlocked] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const sessionRef = useRef<any | null>(null);
  const currentQuestionIdRef = useRef<string | undefined>(undefined);
  const isAwayRef = useRef(false);
  const lastTabSwitchAtRef = useRef(0);
  const ignoringBlurUntilRef = useRef(0);
  const hadFullscreenRef = useRef(false);
  const lastEventByTypeRef = useRef<Record<string, number>>({});
  const toastTimerRef = useRef<number | null>(null);
  const shieldTimerRef = useRef<number | null>(null);
  const devtoolsStreakRef = useRef(0);
  const devtoolsLoggedRef = useRef(false);
  const splitScreenLoggedRef = useRef(false);
  const duplicateTabLoggedRef = useRef(false);
  const tabIdRef = useRef(`tab-${Math.random().toString(36).slice(2, 10)}`);

  sessionRef.current = session;
  currentQuestionIdRef.current = session?.questions?.[currentQIdx]?.id;

  const isProctoringActive =
    mode === 'runner' && Boolean(session) && !session.isCompleted && !session.disqualified;

  const exitFullscreenSafe = useCallback(() => {
    try {
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        void document.exitFullscreen?.().catch(() => undefined);
      }
    } catch {
      // ignore
    }
  }, []);

  const requestFullscreenSafe = useCallback(() => {
    try {
      if (typeof document !== 'undefined' && !document.fullscreenElement) {
        ignoringBlurUntilRef.current = Date.now() + 1800;
        const p = document.documentElement.requestFullscreen?.();
        if (p && typeof (p as Promise<void>).then === 'function') {
          (p as Promise<void>)
            .then(() => {
              hadFullscreenRef.current = true;
              setIsFullscreen(true);
            })
            .catch(() => {
              setIsFullscreen(false);
            });
        }
      }
    } catch {
      // ignore if browser disallows
    }
  }, []);

  const flashProctorToast = useCallback((msg: string) => {
    setProctorToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setProctorToast(null), 4500);
  }, []);

  const loadData = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      if (!userUid || userUid === 'guest-user') {
        setAssignments([]);
        setTranscripts([]);
        const vacanciesRes = await apiFetch('/api/v1/public/vacancies');
        const vacanciesJson = await vacanciesRes.json().catch(() => null);
        if (vacanciesJson?.ok) setPublicVacancies(vacanciesJson.data || []);
        return;
      }
      const [asgRes, trnRes, vacRes] = await Promise.all([
        apiFetch(`/api/v1/assignments?userUid=${encodeURIComponent(userUid)}`),
        apiFetch(`/api/v1/transcripts?userUid=${encodeURIComponent(userUid)}`),
        apiFetch(`/api/v1/public/vacancies`),
      ]);
      const [asgJson, trnJson, vacJson] = await Promise.all([
        asgRes.json().catch(() => null),
        trnRes.json().catch(() => null),
        vacRes.json().catch(() => null),
      ]);
      if (asgJson?.ok) setAssignments(asgJson.data || []);
      if (trnJson?.ok) setTranscripts(trnJson.data || []);
      if (vacJson?.ok) setPublicVacancies(vacJson.data || []);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not load assignments');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [userUid, refreshKey]);

  const reportProctorEvent = useCallback(
    async (
      type:
        | 'TAB_SWITCH'
        | 'WINDOW_BLUR'
        | 'SCREENSHOT_ATTEMPT'
        | 'COPY_ATTEMPT'
        | 'PASTE_ATTEMPT'
        | 'CONTEXT_MENU'
        | 'PRINT_ATTEMPT'
        | 'DEVTOOLS_ATTEMPT'
        | 'FULLSCREEN_EXIT'
        | 'SPLIT_SCREEN'
        | 'DUPLICATE_TAB'
        | 'AUTOMATION_DETECTED',
      detail?: string,
    ) => {
      const activeSession = sessionRef.current;
      if (!activeSession || activeSession.isCompleted || activeSession.disqualified) return;

      const isTabEvent = type === 'TAB_SWITCH' || type === 'WINDOW_BLUR';
      const now = Date.now();
      if (!isTabEvent) {
        const lastAt = lastEventByTypeRef.current[type] || 0;
        if (now - lastAt < 2500) return;
        lastEventByTypeRef.current[type] = now;
      }

      try {
        const res = await apiFetch(`/api/v1/assessments/sessions/${activeSession.id}/proctor-event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userUid,
            type,
            detail,
            questionId: currentQuestionIdRef.current,
          }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.ok || !json.data) return;

        const data = json.data;
        if (typeof data.tabSwitchCount === 'number') {
          setTabSwitchCount(data.tabSwitchCount);
        }
        if (data.proctorSummary) {
          setProctorSummary(data.proctorSummary);
        }

        if (data.disqualified) {
          document.body.classList.remove('nx-exam-blackout');
          setShowSubmitConfirm(false);
          setShowTabWarningModal(false);
          setScreenshotShield(false);
          setCursorLeftViewport(false);
          setWindowBlurred(false);
          setSplitScreenBlocked(false);
          setDevtoolsBlocked(false);
          setDuplicateTabBlocked(false);
          exitFullscreenSafe();
          if (data.session) {
            setSession(data.session);
            setResultData({
              session: data.session,
              assignment: data.assignment,
              transcript: data.transcript,
            });
          }
          setMode('result');
          void loadData();
        } else if (isTabEvent && !data.deduplicated && data.tabSwitchCount === 1) {
          setShowTabWarningModal(true);
        }
      } catch {
        // Fallback client-side strike increment if network temporarily drops
        if (isTabEvent) {
          setTabSwitchCount((prev) => {
            const next = prev + 1;
            if (next === 1) setShowTabWarningModal(true);
            return next;
          });
        }
      }
    },
    [apiFetch, exitFullscreenSafe, userUid],
  );

  // STRICTLY SCOPED ASSIGNMENT-ONLY ANTI-CHEAT & PROCTORING LOCKDOWN (ONLY while mode === 'runner')
  useEffect(() => {
    if (!isProctoringActive || !session?.id) {
      document.body.classList.remove('nx-exam-active');
      document.body.classList.remove('nx-exam-blackout');
      return;
    }

    document.body.classList.add('nx-exam-active');
    document.body.classList.remove('nx-exam-blackout');
    let blackoutHoldUntil = 0;
    const engageInstantBlackout = (holdMs = 0) => {
      document.body.classList.add('nx-exam-blackout');
      void document.body.offsetHeight;
      if (holdMs > 0) {
        blackoutHoldUntil = Math.max(blackoutHoldUntil, Date.now() + holdMs);
        setScreenshotShield(true);
        if (shieldTimerRef.current) window.clearTimeout(shieldTimerRef.current);
        shieldTimerRef.current = window.setTimeout(() => {
          if (Date.now() >= blackoutHoldUntil && !document.hidden) {
            document.body.classList.remove('nx-exam-blackout');
            setScreenshotShield(false);
          }
        }, holdMs);
      }
    };
    const releaseInstantBlackoutIfSafe = () => {
      if (Date.now() < blackoutHoldUntil || document.hidden) return;
      document.body.classList.remove('nx-exam-blackout');
    };

    ignoringBlurUntilRef.current = Date.now() + 2000;
    isAwayRef.current = false;
    devtoolsStreakRef.current = 0;
    devtoolsLoggedRef.current = false;
    splitScreenLoggedRef.current = false;
    duplicateTabLoggedRef.current = false;
    setIsFullscreen(Boolean(document.fullscreenElement));
    hadFullscreenRef.current = Boolean(document.fullscreenElement);

    // Check automated browser / WebDriver tampering once on start
    if (typeof navigator !== 'undefined' && (navigator as any).webdriver) {
      void reportProctorEvent('AUTOMATION_DETECTED', 'Browser automation / WebDriver flag detected');
    }

    const clearClipboardSafe = () => {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          void navigator.clipboard.writeText('').catch(() => undefined);
        }
      } catch {
        // ignore clipboard permission errors
      }
    };

    const registerLeaveViolation = (type: 'TAB_SWITCH' | 'WINDOW_BLUR', detail: string) => {
      engageInstantBlackout();
      const now = Date.now();
      if (now < ignoringBlurUntilRef.current) return;
      if (isAwayRef.current) return;
      if (now - lastTabSwitchAtRef.current < 1500) return;

      isAwayRef.current = true;
      lastTabSwitchAtRef.current = now;
      setWindowBlurred(true);
      void reportProctorEvent(type, detail);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        registerLeaveViolation('TAB_SWITCH', 'Switched browser tab or minimized assessment window');
      } else {
        isAwayRef.current = false;
        setWindowBlurred(false);
        releaseInstantBlackoutIfSafe();
      }
    };

    const onWindowBlur = () => {
      registerLeaveViolation('WINDOW_BLUR', 'Assessment window lost focus');
    };

    const onWindowFocus = () => {
      isAwayRef.current = false;
      setWindowBlurred(false);
      releaseInstantBlackoutIfSafe();
    };

    const isDesktopHover =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(hover: hover)').matches;

    const onMouseLeaveViewport = () => {
      if (!isDesktopHover) return;
      engageInstantBlackout();
      setCursorLeftViewport(true);
    };

    const onMouseEnterViewport = () => {
      if (!isDesktopHover) return;
      setCursorLeftViewport(false);
      releaseInstantBlackoutIfSafe();
    };

    const onCopyOrCut = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      clearClipboardSafe();
      flashProctorToast('Copying assessment text is disabled and has been logged.');
      void reportProctorEvent('COPY_ATTEMPT', `Blocked ${e.type} event`);
    };

    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      flashProctorToast('Pasting is disabled during the assessment.');
      void reportProctorEvent('PASTE_ATTEMPT', 'Blocked paste event');
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      flashProctorToast('Right-click menu is disabled during the assessment.');
      void reportProctorEvent('CONTEXT_MENU', 'Blocked right-click context menu');
    };

    const onSelectOrDragStart = (e: Event) => {
      e.preventDefault();
    };

    const onBeforePrint = () => {
      engageInstantBlackout(3000);
      flashProctorToast('Printing or saving as PDF is prohibited during the assessment.');
      void reportProctorEvent('PRINT_ATTEMPT', 'Triggered print dialog');
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = (e.key || '').toLowerCase();
      const code = e.code || '';

      // 0ms synchronous blackout on ANY modifier/capture key (multiple-choice exam requires zero modifier keys!)
      // Ensures macOS Cmd+Shift+3/4/5 and Windows Win+Shift+S / PrintScreen only ever capture a pitch-black shield.
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey ||
        key === 'meta' ||
        key === 'shift' ||
        key === 'control' ||
        key === 'alt' ||
        key === 'printscreen' ||
        key === 'f12' ||
        e.keyCode === 44
      ) {
        engageInstantBlackout(1400);
      }

      // PrintScreen / macOS Cmd+Shift (even before OS intercepts 3/4/5!) / Windows Win+Shift+S
      const isPrintScreen = key === 'printscreen' || e.keyCode === 44 || code === 'PrintScreen';
      const isMacScreenshotChord = e.metaKey && e.shiftKey;
      const isWinSnip = (e.metaKey || e.ctrlKey) && e.shiftKey && key === 's';

      if (isPrintScreen || isMacScreenshotChord || isWinSnip) {
        e.preventDefault();
        e.stopPropagation();
        clearClipboardSafe();
        engageInstantBlackout(2800);
        flashProctorToast('Screenshots are strictly prohibited during the assessment. Attempt logged.');
        void reportProctorEvent(
          'SCREENSHOT_ATTEMPT',
          isPrintScreen
            ? 'PrintScreen key'
            : isWinSnip
              ? 'Windows Snipping shortcut'
              : `Cmd+Shift screenshot chord (${key || code})`,
        );
        return;
      }

      // Copy / Cut / Paste / Select All
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && ['c', 'x', 'v', 'a'].includes(key)) {
        e.preventDefault();
        e.stopPropagation();
        clearClipboardSafe();
        flashProctorToast('Copy, paste, and text selection shortcuts are disabled during the assessment.');
        void reportProctorEvent(key === 'v' ? 'PASTE_ATTEMPT' : 'COPY_ATTEMPT', `Blocked shortcut Ctrl/Cmd+${key.toUpperCase()}`);
        return;
      }

      // Print / Save Page / View Source
      if ((e.ctrlKey || e.metaKey) && ['p', 's', 'u'].includes(key)) {
        e.preventDefault();
        e.stopPropagation();
        engageInstantBlackout(2400);
        flashProctorToast('Printing, saving, and viewing page source are blocked during the assessment.');
        void reportProctorEvent('PRINT_ATTEMPT', `Blocked shortcut Ctrl/Cmd+${key.toUpperCase()}`);
        return;
      }

      // DevTools shortcuts (F12, Ctrl/Cmd+Shift+I/J/C/K, Cmd+Opt+I/J/C)
      const isDevToolsKey =
        key === 'f12' ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && ['i', 'j', 'c', 'k'].includes(key)) ||
        (e.metaKey && e.altKey && ['i', 'j', 'c'].includes(key));
      if (isDevToolsKey) {
        e.preventDefault();
        e.stopPropagation();
        engageInstantBlackout(2200);
        flashProctorToast('Developer tools are prohibited during the assessment. Attempt logged.');
        void reportProctorEvent('DEVTOOLS_ATTEMPT', `Blocked DevTools shortcut (${e.key})`);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const key = (e.key || '').toLowerCase();
      if (key === 'printscreen' || e.keyCode === 44) {
        clearClipboardSafe();
        engageInstantBlackout(2800);
        flashProctorToast('Screenshots are strictly prohibited during the assessment. Attempt logged.');
        void reportProctorEvent('SCREENSHOT_ATTEMPT', 'PrintScreen keyup');
        return;
      }
      if (key === 'meta' || key === 'shift' || key === 'control' || key === 'alt') {
        const remaining = Math.max(1100, blackoutHoldUntil - Date.now());
        engageInstantBlackout(remaining);
      }
    };

    const onFullscreenChange = () => {
      const activeFs = Boolean(document.fullscreenElement);
      setIsFullscreen(activeFs);
      if (activeFs) {
        hadFullscreenRef.current = true;
      } else if (hadFullscreenRef.current && Date.now() > ignoringBlurUntilRef.current) {
        flashProctorToast('Fullscreen exited. Please re-enter fullscreen mode — this event was logged.');
        void reportProctorEvent('FULLSCREEN_EXIT', 'Candidate exited fullscreen mode');
      }
    };

    const checkWindowIntegrity = () => {
      // 1) Desktop split-screen / narrow-window check (ignore mobile/tablet viewports < 1024px physical width)
      const availW = window.screen?.availWidth || 0;
      if (availW >= 1024) {
        const isNarrow = window.innerWidth < availW * 0.58;
        setSplitScreenBlocked(isNarrow);
        if (isNarrow && !splitScreenLoggedRef.current) {
          splitScreenLoggedRef.current = true;
          void reportProctorEvent(
            'SPLIT_SCREEN',
            `Window shrunk to ${window.innerWidth}px on ${availW}px desktop screen`,
          );
        } else if (!isNarrow) {
          splitScreenLoggedRef.current = false;
        }
      }

      // 2) Docked DevTools viewport discrepancy heuristic (2 consecutive ticks to prevent resize jitter)
      const widthGap = Math.abs(window.outerWidth - window.innerWidth);
      const heightGap = Math.abs(window.outerHeight - window.innerHeight);
      if (widthGap > 220 || heightGap > 240) {
        devtoolsStreakRef.current += 1;
        if (devtoolsStreakRef.current >= 2) {
          setDevtoolsBlocked(true);
          if (!devtoolsLoggedRef.current) {
            devtoolsLoggedRef.current = true;
            void reportProctorEvent('DEVTOOLS_ATTEMPT', `Docked DevTools dimension anomaly (${widthGap}x${heightGap})`);
          }
        }
      } else {
        devtoolsStreakRef.current = 0;
        devtoolsLoggedRef.current = false;
        setDevtoolsBlocked(false);
      }
    };

    // 3) Duplicate-tab detection via BroadcastChannel + localStorage
    const lockKey = `nexora_exam_lock_${session.id}`;
    const myTabId = tabIdRef.current;
    let channel: BroadcastChannel | null = null;
    try {
      localStorage.setItem(lockKey, JSON.stringify({ tabId: myTabId, ts: Date.now() }));
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel('nexora_exam_guard');
        channel.postMessage({ type: 'EXAM_ACTIVE', sessionId: session.id, tabId: myTabId });
        channel.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || msg.sessionId !== session.id || msg.tabId === myTabId) return;
          if (msg.type === 'EXAM_ACTIVE' || msg.type === 'EXAM_PING') {
            channel?.postMessage({ type: 'EXAM_CONFLICT', sessionId: session.id, tabId: myTabId });
            setDuplicateTabBlocked(true);
            if (!duplicateTabLoggedRef.current) {
              duplicateTabLoggedRef.current = true;
              void reportProctorEvent('DUPLICATE_TAB', 'Detected multiple browser tabs open for the same assessment');
            }
          } else if (msg.type === 'EXAM_CONFLICT') {
            setDuplicateTabBlocked(true);
            if (!duplicateTabLoggedRef.current) {
              duplicateTabLoggedRef.current = true;
              void reportProctorEvent('DUPLICATE_TAB', 'Duplicate assessment tab conflict detected');
            }
          }
        };
      }
    } catch {
      // ignore storage/channel errors
    }

    const onStorage = (e: StorageEvent) => {
      if (e.key === lockKey && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (parsed?.tabId && parsed.tabId !== myTabId) {
            setDuplicateTabBlocked(true);
            if (!duplicateTabLoggedRef.current) {
              duplicateTabLoggedRef.current = true;
              void reportProctorEvent('DUPLICATE_TAB', 'Another tab opened this assessment session');
            }
          }
        } catch {
          // ignore
        }
      }
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = 'Leaving this page during an active assessment may disqualify your attempt.';
      return e.returnValue;
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    document.documentElement.addEventListener('mouseleave', onMouseLeaveViewport);
    document.documentElement.addEventListener('mouseenter', onMouseEnterViewport);
    document.addEventListener('copy', onCopyOrCut, true);
    document.addEventListener('cut', onCopyOrCut, true);
    document.addEventListener('paste', onPaste, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('selectstart', onSelectOrDragStart, true);
    document.addEventListener('dragstart', onSelectOrDragStart, true);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('resize', checkWindowIntegrity);
    window.addEventListener('storage', onStorage);
    window.addEventListener('beforeunload', onBeforeUnload);

    const integrityInterval = window.setInterval(checkWindowIntegrity, 2200);
    checkWindowIntegrity();

    return () => {
      document.body.classList.remove('nx-exam-active');
      document.body.classList.remove('nx-exam-blackout');
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
      document.documentElement.removeEventListener('mouseleave', onMouseLeaveViewport);
      document.documentElement.removeEventListener('mouseenter', onMouseEnterViewport);
      document.removeEventListener('copy', onCopyOrCut, true);
      document.removeEventListener('cut', onCopyOrCut, true);
      document.removeEventListener('paste', onPaste, true);
      document.removeEventListener('contextmenu', onContextMenu, true);
      document.removeEventListener('selectstart', onSelectOrDragStart, true);
      document.removeEventListener('dragstart', onSelectOrDragStart, true);
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('resize', checkWindowIntegrity);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.clearInterval(integrityInterval);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (shieldTimerRef.current) window.clearTimeout(shieldTimerRef.current);
      try {
        channel?.close();
        localStorage.removeItem(lockKey);
      } catch {
        // ignore
      }
      setScreenshotShield(false);
      setCursorLeftViewport(false);
      setWindowBlurred(false);
      setSplitScreenBlocked(false);
      setDevtoolsBlocked(false);
      setDuplicateTabBlocked(false);
    };
  }, [isProctoringActive, session?.id, flashProctorToast, reportProctorEvent]);

  // Server-synced countdown timer
  useEffect(() => {
    if (mode !== 'runner' || !session?.expiresAt) return;
    const tick = () => {
      const secs = Math.max(0, Math.floor((new Date(session.expiresAt).getTime() - Date.now()) / 1000));
      setRemainingSec(secs);
      if (secs <= 0 && !submitting) {
        void handleSubmitAssessment();
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [mode, session?.id, session?.expiresAt]);

  const filteredAssignments = assignments.filter((a) => a.category === 'EMPLOYMENT');

  const openPrereqs = (asg: any) => {
    if (onOpenPrerequisites) {
      onOpenPrerequisites(asg);
      return;
    }
    setSelectedAsg(asg);
    setPrereqForm({
      fullName: candidateName || '',
      email: candidateEmail || '',
      cvFileName: cvFileName || '',
      ...(asg.prerequisiteData || {}),
    });
    setMode('prereq');
  };

  const handleSavePrerequisites = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAsg) return;
    setErrorMsg(null);
    const res = await apiFetch(`/api/v1/assignments/${selectedAsg.id}/prerequisites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userUid, data: prereqForm }),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.ok) {
      setSelectedAsg(json.data);
      await loadData();
      if (json.data.prerequisitesMet) {
        setRulesAccepted(false);
        setMode('instructions');
      } else {
        setErrorMsg(`Missing required details: ${(json.data.missingPrerequisites || []).join(', ')}`);
      }
    } else {
      setErrorMsg(json?.error || 'Could not save prerequisites');
    }
  };

  const handleStartAssignmentClick = (asg: any) => {
    setSelectedAsg(asg);
    setErrorMsg(null);
    if (!asg.prerequisitesMet) {
      openPrereqs(asg);
      return;
    }
    setRulesAccepted(false);
    setMode('instructions');
  };

  const handleLaunchTimedSession = async () => {
    if (!selectedAsg || !rulesAccepted || startingSession) return;
    setErrorMsg(null);
    setStartingSession(true);
    try {
      const res = await apiFetch(`/api/v1/assignments/${selectedAsg.id}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userUid, rulesAccepted: true }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.error || 'Unable to start assessment');
        return;
      }
      const ses = json.data.session;
      const restoredAnswers: Record<string, number> = {};
      if (ses.answers) {
        for (const [qId, ans] of Object.entries<any>(ses.answers)) {
          restoredAnswers[qId] = ans.selectedIndex;
        }
      }
      setSession(ses);
      setAnswers(restoredAnswers);
      setTabSwitchCount(ses.tabSwitchCount ?? 0);
      setProctorSummary(ses.proctorSummary ?? null);
      setShowTabWarningModal(false);
      setProctorToast(null);
      setCurrentQIdx(0);
      setQuestionStartMs(Date.now());
      ignoringBlurUntilRef.current = Date.now() + 2500;
      setMode('runner');
      requestFullscreenSafe();
    } finally {
      setStartingSession(false);
    }
  };

  const handleSelectOption = async (questionId: string, optionIdx: number) => {
    setAnswers((prev) => ({ ...prev, [questionId]: optionIdx }));
    if (!session) return;
    const spentSec = Math.round((Date.now() - questionStartMs) / 1000);
    await apiFetch(`/api/v1/assessments/sessions/${session.id}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userUid,
        questionId,
        selectedIndex: optionIdx,
        timeSpentSec: spentSec,
      }),
    }).catch(() => undefined);
  };

  const handleSubmitAssessment = async () => {
    if (!session || submitting) return;
    setSubmitting(true);
    try {
      const res = await apiFetch(`/api/v1/assessments/sessions/${session.id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userUid }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        exitFullscreenSafe();
        setShowTabWarningModal(false);
        setResultData(json.data);
        setMode('result');
        await loadData();
      } else {
        setErrorMsg(json?.error || 'Could not submit assessment');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '20px', maxWidth: '1040px', margin: '0 auto', width: '100%' }}>
      <div className="flex items-center justify-between gap-3 mb-5 flex-wrap">
        <div>
          <h2 className="text-xl font-extrabold text-white m-0">Assignments & Assessments</h2>
          <p className="text-xs text-slate-400 m-0 mt-1">
            Complete prerequisites, pass tailored AI assessments, and link verified PDF transcripts to your CV.
          </p>
        </div>
        <button onClick={onClose} className="chat-action-btn">
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Chat</span>
        </button>
      </div>

      {/* Disclaimer: Why assignments & interviews matter */}
      <div
        style={{
          padding: '12px 16px',
          borderRadius: '12px',
          background: 'rgba(245, 158, 11, 0.12)',
          border: '1px solid rgba(245, 158, 11, 0.35)',
          marginBottom: '16px',
          display: 'flex',
          alignItems: 'flex-start',
          gap: '10px',
        }}
      >
        <ShieldAlert className="w-5 h-5 text-amber-400 mt-0.5" />
        <div style={{ fontSize: '12.5px', color: '#fde68a', lineHeight: 1.5 }}>
          <strong style={{ color: '#fbbf24' }}>Why complete Assignments & Nexora Interviews:</strong>{' '}
          Employers hire faster when they see verified proof of your skills. A completed employment assignment and a
          Nexora practice interview mean employers will not make you repeat tests or extra interviews — speeding up
          your application process.
        </div>
      </div>

      {errorMsg && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: '10px',
            background: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.4)',
            color: '#fca5a5',
            fontSize: '12.5px',
            marginBottom: '14px',
          }}
        >
          {errorMsg}
        </div>
      )}

      {mode === 'list' && (
        <>
          {loading ? (
            <div className="text-sm text-slate-400 py-8">Loading your assignments...</div>
          ) : (
            <div className="grid gap-3 mb-8">
              {filteredAssignments.map((asg) => {
                const badge = STATUS_BADGE[asg.status] || STATUS_BADGE.NOT_STARTED;
                return (
                  <div
                    key={asg.id}
                    style={{
                      padding: '16px',
                      borderRadius: '14px',
                      background: '#18181b',
                      border: '1px solid #2e2e2e',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '14px',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: '1 1 280px' }}>
                      <div className="flex items-center gap-2 flex-wrap mb-1">
                        <span className="text-sm font-bold text-white">{asg.title}</span>
                        <span
                          style={{
                            fontSize: '10.5px',
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: '999px',
                            background: badge.bg,
                            color: badge.color,
                          }}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <div className="text-xs text-slate-300">{asg.relatedOpportunity}</div>
                      <div className="text-[11px] text-slate-400 mt-1">
                        Provider: {asg.providerName || 'Nexora AI'} • Duration: {asg.durationMinutes} min • Assigned:{' '}
                        {new Date(asg.createdAt).toLocaleDateString()}
                      </div>
                      {!asg.prerequisitesMet && asg.missingPrerequisites?.length > 0 && (
                        <div className="text-[11px] text-amber-300 mt-1.5 flex items-center gap-1">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>Missing prerequisites: {asg.missingPrerequisites.slice(0, 3).join(', ')}</span>
                        </div>
                      )}
                      {asg.status === 'DISQUALIFIED' && (
                        <div className="text-[11px] text-red-300 mt-1.5 flex items-center gap-1">
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            Previous attempt disqualified for integrity violation
                            {asg.disqualificationCount > 1 ? ` (${asg.disqualificationCount}x)` : ''}.
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button onClick={() => openPrereqs(asg)} className="chat-action-btn">
                        <FileText className="w-3.5 h-3.5" />
                        <span>{asg.prerequisitesMet ? 'Edit Prerequisites' : 'Complete Prerequisites'}</span>
                      </button>
                      <button
                        onClick={() => handleStartAssignmentClick(asg)}
                        className="chat-action-btn primary"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>
                          {asg.status === 'IN_PROGRESS'
                            ? 'Resume Assignment'
                            : asg.status === 'PASSED' || asg.status === 'FAILED' || asg.status === 'DISQUALIFIED'
                              ? 'Retake Assignment'
                              : 'Start Assignment'}
                        </span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Assessment Transcripts Linked to CV */}
          <div className="mb-8">
            <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
              <Award className="w-4 h-4 text-emerald-400" />
              <span>Saved Assessment Transcripts ({transcripts.length})</span>
            </h3>
            {transcripts.length === 0 ? (
              <div className="text-xs text-slate-400 p-4 rounded-xl bg-[#18181b] border border-[#2e2e2e]">
                Complete an assessment above to generate a permanent PDF transcript linked to your CV.
              </div>
            ) : (
              <div className="grid gap-2.5">
                {transcripts.map((trn) => (
                  <div
                    key={trn.id}
                    style={{
                      padding: '12px 14px',
                      borderRadius: '12px',
                      background: '#18181b',
                      border: '1px solid #2e2e2e',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                    }}
                  >
                    <div>
                      <div className="text-xs font-bold text-white flex items-center gap-2 flex-wrap">
                        <span>
                          {trn.assignmentTitle} — {trn.percentageScore}% (
                          {trn.disqualified ? 'DISQUALIFIED' : trn.passed ? 'PASSED' : 'FAILED'})
                        </span>
                        {trn.proctorSummary && (
                          <span
                            style={{
                              fontSize: '10px',
                              fontWeight: 700,
                              padding: '2px 7px',
                              borderRadius: '999px',
                              background:
                                trn.disqualified || trn.proctorSummary.integrityStatus === 'DISQUALIFIED'
                                  ? 'rgba(220,38,38,0.22)'
                                  : trn.proctorSummary.integrityStatus === 'FLAGGED'
                                    ? 'rgba(245,158,11,0.2)'
                                    : 'rgba(16,185,129,0.18)',
                              color:
                                trn.disqualified || trn.proctorSummary.integrityStatus === 'DISQUALIFIED'
                                  ? '#fca5a5'
                                  : trn.proctorSummary.integrityStatus === 'FLAGGED'
                                    ? '#fcd34d'
                                    : '#6ee7b7',
                            }}
                          >
                            {trn.disqualified || trn.proctorSummary.integrityStatus === 'DISQUALIFIED'
                              ? 'Disqualified'
                              : trn.proctorSummary.integrityStatus === 'FLAGGED'
                                ? `Integrity Flagged (${trn.proctorSummary.integrityScore}/100)`
                                : 'Proctored Clean'}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Linked CV: {trn.cvFileName || 'Candidate Profile'} • {trn.correctCount}/{trn.totalQuestions} correct •{' '}
                        {new Date(trn.submittedAt).toLocaleString()}
                      </div>
                    </div>
                    {trn.pdfDownloadUrl && (
                      <a
                        href={resolveApiUrl(trn.pdfDownloadUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="chat-action-btn"
                        style={{ textDecoration: 'none' }}
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Transcript PDF</span>
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* Prerequisite Form */}
      {mode === 'prereq' && selectedAsg && (
        <form
          onSubmit={handleSavePrerequisites}
          style={{
            padding: '20px',
            borderRadius: '16px',
            background: '#18181b',
            border: '1px solid #2e2e2e',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-white m-0">
              {selectedAsg.category} Prerequisites — {selectedAsg.title}
            </h3>
            <button type="button" onClick={() => setMode('list')} className="chat-action-btn">
              Cancel
            </button>
          </div>

          {selectedAsg.category === 'EMPLOYMENT' && (
            <>
              <input
                className="auth-input"
                placeholder="CV File Name or Summary *"
                value={prereqForm.cvSummary || prereqForm.cvFileName || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, cvSummary: e.target.value })}
                required
              />
              <textarea
                className="auth-input"
                rows={2}
                placeholder="Employment History (Companies, Roles, Dates) *"
                value={prereqForm.employmentHistory || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, employmentHistory: e.target.value })}
                required
              />
              <input
                className="auth-input"
                placeholder="Educational Qualifications *"
                value={prereqForm.education || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, education: e.target.value })}
                required
              />
              <input
                className="auth-input"
                placeholder="Technical / Core Skills (comma separated) *"
                value={prereqForm.skills || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, skills: e.target.value })}
                required
              />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <input
                  type="number"
                  min={0}
                  className="auth-input"
                  placeholder="Years of Experience *"
                  value={prereqForm.yearsOfExperience ?? ''}
                  onChange={(e) => setPrereqForm({ ...prereqForm, yearsOfExperience: e.target.value })}
                  required
                />
                <input
                  className="auth-input"
                  placeholder="Preferred Job Position *"
                  value={prereqForm.preferredPosition || ''}
                  onChange={(e) => setPrereqForm({ ...prereqForm, preferredPosition: e.target.value })}
                  required
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <input
                  className="auth-input"
                  placeholder="Preferred Countries *"
                  value={prereqForm.preferredCountries || ''}
                  onChange={(e) => setPrereqForm({ ...prereqForm, preferredCountries: e.target.value })}
                  required
                />
                <input
                  className="auth-input"
                  placeholder="Work Availability (e.g. Immediate, 2 weeks) *"
                  value={prereqForm.availability || ''}
                  onChange={(e) => setPrereqForm({ ...prereqForm, availability: e.target.value })}
                  required
                />
              </div>
              <input
                className="auth-input"
                placeholder="Relevant Certifications (Optional)"
                value={prereqForm.certifications || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, certifications: e.target.value })}
              />
            </>
          )}

          {selectedAsg.category === 'RELOCATION' && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <input
                  className="auth-input"
                  placeholder="Current Country of Residence *"
                  value={prereqForm.currentCountry || ''}
                  onChange={(e) => setPrereqForm({ ...prereqForm, currentCountry: e.target.value })}
                  required
                />
                <input
                  className="auth-input"
                  placeholder="Intended Destination Country *"
                  value={prereqForm.destinationCountry || ''}
                  onChange={(e) => setPrereqForm({ ...prereqForm, destinationCountry: e.target.value })}
                  required
                />
              </div>
              <input
                className="auth-input"
                placeholder="Education & Qualifications *"
                value={prereqForm.education || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, education: e.target.value })}
                required
              />
              <textarea
                className="auth-input"
                rows={2}
                placeholder="Employment Background *"
                value={prereqForm.employmentBackground || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, employmentBackground: e.target.value })}
                required
              />
              <input
                className="auth-input"
                placeholder="Language Abilities (e.g. English C1, German B1) *"
                value={prereqForm.languages || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, languages: e.target.value })}
                required
              />
              <textarea
                className="auth-input"
                rows={2}
                placeholder="Relocation Objectives *"
                value={prereqForm.relocationObjectives || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, relocationObjectives: e.target.value })}
                required
              />
            </>
          )}

          {selectedAsg.category === 'SCHOLARSHIP' && (
            <>
              <textarea
                className="auth-input"
                rows={2}
                placeholder="Education History *"
                value={prereqForm.educationHistory || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, educationHistory: e.target.value })}
                required
              />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <input
                  className="auth-input"
                  placeholder="Academic Qualifications *"
                  value={prereqForm.qualifications || ''}
                  onChange={(e) => setPrereqForm({ ...prereqForm, qualifications: e.target.value })}
                  required
                />
                <input
                  className="auth-input"
                  placeholder="Field of Study *"
                  value={prereqForm.fieldOfStudy || ''}
                  onChange={(e) => setPrereqForm({ ...prereqForm, fieldOfStudy: e.target.value })}
                  required
                />
              </div>
              <input
                className="auth-input"
                placeholder="Academic Achievements *"
                value={prereqForm.achievements || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, achievements: e.target.value })}
                required
              />
              <input
                className="auth-input"
                placeholder="Intended Institution or Programme *"
                value={prereqForm.intendedProgramme || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, intendedProgramme: e.target.value })}
                required
              />
              <textarea
                className="auth-input"
                rows={3}
                placeholder="Motivation Statement *"
                value={prereqForm.motivationStatement || ''}
                onChange={(e) => setPrereqForm({ ...prereqForm, motivationStatement: e.target.value })}
                required
              />
            </>
          )}

          <button type="submit" className="auth-submit-btn">
            Save Prerequisites & Continue
          </button>
        </form>
      )}

      {/* Instruction & Rules Screen */}
      {mode === 'instructions' && selectedAsg && (
        <div
          style={{
            padding: '22px',
            borderRadius: '16px',
            background: '#18181b',
            border: '1px solid #2e2e2e',
          }}
        >
          <h3 className="text-lg font-bold text-white mb-2">{selectedAsg.title} — Instructions & Rules</h3>
          <ul className="text-xs text-slate-300 space-y-2 mb-4 pl-4">
            <li><strong>Purpose:</strong> Assess your readiness for {selectedAsg.relatedOpportunity}.</li>
            <li><strong>Questions:</strong> 15 tailored multiple-choice questions (Intermediate, Advanced, Hard).</li>
            <li><strong>Time Allowed:</strong> {selectedAsg.durationMinutes} minutes (server-validated countdown).</li>
            <li><strong>Passing Score:</strong> {selectedAsg.passingScorePercent}%.</li>
            <li><strong>Auto-Save:</strong> Answers auto-save as you go. When the timer reaches 00:00, your saved answers are submitted automatically.</li>
            <li><strong>Transcript:</strong> A permanent PDF transcript linked to your CV is generated upon submission.</li>
          </ul>

          {/* Strict Anti-Cheating & Proctoring Policy */}
          <div
            style={{
              padding: '14px 16px',
              borderRadius: '12px',
              background: 'rgba(220, 38, 38, 0.1)',
              border: '1px solid rgba(239, 68, 68, 0.42)',
              marginBottom: '16px',
            }}
          >
            <div className="flex items-center gap-2 text-xs font-extrabold text-red-300 mb-2">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>STRICT PROCTORING &amp; ANTI-CHEATING RULES</span>
            </div>
            <ul className="text-xs text-slate-200 space-y-1.5 pl-4 m-0">
              <li>
                <strong className="text-red-300">Do NOT change tabs or leave this window:</strong> Switching tabs,
                minimizing, or leaving the assessment window <strong>{MAX_TAB_SWITCHES} times automatically disqualifies</strong>{' '}
                your attempt with a <strong>0%</strong> score (1st switch = final warning, 2nd switch = immediate disqualification).
              </li>
              <li>
                <strong className="text-amber-300">No Screenshots, Copying, or Printing:</strong> Taking screenshots,
                copying or selecting question text, right-clicking, printing, or opening Developer Tools are blocked
                and logged to your assessment record.
              </li>
              <li>
                <strong className="text-cyan-300">Active Anti-Cheat Monitoring:</strong> Fullscreen lockdown,
                split-screen detection, duplicate-tab detection, candidate watermarking, and server-side answer-speed
                checks remain active for the entire duration of the test and appear on your official transcript.
              </li>
            </ul>
          </div>

          <label className="flex items-center gap-2 text-xs text-white mb-4 cursor-pointer">
            <input
              type="checkbox"
              checked={rulesAccepted}
              onChange={(e) => setRulesAccepted(e.target.checked)}
            />
            <span>
              I understand that I must stay on this tab (2 tab switches = automatic disqualification) and I agree to all proctoring rules.
            </span>
          </label>
          <div className="flex gap-2">
            <button onClick={() => setMode('list')} disabled={startingSession} className="chat-action-btn">
              Back
            </button>
            <button
              onClick={() => void handleLaunchTimedSession()}
              disabled={!rulesAccepted || startingSession}
              className="chat-action-btn primary"
            >
              {startingSession ? 'Generating Tailored AI Questions...' : 'Begin Proctored Assessment'}
            </button>
          </div>
        </div>
      )}

      {/* Timed Assessment Runner — Strictly Locked Proctored Mode */}
      {mode === 'runner' && session && (() => {
        const activeCurtain: 'screenshot' | 'duplicate_tab' | 'devtools' | 'split_screen' | 'window_blur' | 'cursor_left' | null =
          screenshotShield
            ? 'screenshot'
            : duplicateTabBlocked
              ? 'duplicate_tab'
              : devtoolsBlocked
                ? 'devtools'
                : splitScreenBlocked
                  ? 'split_screen'
                  : windowBlurred
                    ? 'window_blur'
                    : cursorLeftViewport
                      ? 'cursor_left'
                      : null;
        const watermarkLabel = `${candidateEmail || candidateName || userUid} • ${session.id}`;

        return (
          <div
            className="nx-exam-overlay nx-exam-lockdown"
            onCopy={(e) => e.preventDefault()}
            onCut={(e) => e.preventDefault()}
            onPaste={(e) => e.preventDefault()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {/* 0ms Synchronous Instant Blackout Shield (toggled directly via body.nx-exam-blackout) */}
            <div className="nx-exam-instant-shield" aria-hidden="true">
              <EyeOff className="w-10 h-10 text-red-400 mb-3" />
              <h3 className="text-lg font-extrabold text-white m-0 mb-2">
                Assessment Content Protected — Screenshots Prohibited
              </h3>
              <p className="text-xs text-slate-300 max-w-xl m-0 leading-relaxed">
                Keep your cursor inside this window and do not press screenshot, copy, or shortcut keys during the assessment.
              </p>
            </div>
            {/* Non-blocking forensic candidate watermark */}
            <div className="nx-exam-watermark" aria-hidden="true">
              {Array.from({ length: 12 }).map((_, i) => (
                <span key={i}>{watermarkLabel}</span>
              ))}
            </div>

            <div
              style={{
                width: '100%',
                maxWidth: '940px',
                margin: '0 auto',
                padding: '20px',
                position: 'relative',
                zIndex: 1130,
              }}
            >
              {/* Persistent Anti-Tab-Switch & Proctoring Bar */}
              <div
                style={{
                  padding: '12px 16px',
                  borderRadius: '14px',
                  background:
                    tabSwitchCount >= 1
                      ? 'rgba(245, 158, 11, 0.16)'
                      : 'rgba(15, 23, 42, 0.92)',
                  border:
                    tabSwitchCount >= 1
                      ? '1px solid rgba(251, 191, 36, 0.55)'
                      : '1px solid rgba(56, 189, 248, 0.35)',
                  marginBottom: '14px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                }}
              >
                <div className="flex items-center gap-2.5" style={{ minWidth: 0, flex: '1 1 320px' }}>
                  <ShieldAlert
                    className="w-4 h-4 shrink-0"
                    style={{ color: tabSwitchCount >= 1 ? '#fbbf24' : '#38bdf8' }}
                  />
                  <div className="text-xs text-slate-200 leading-relaxed">
                    <strong className="text-white">Proctored Exam Active — Do NOT change tabs or leave this window.</strong>{' '}
                    Changing tabs <strong>{MAX_TAB_SWITCHES} times</strong> automatically disqualifies you. Screenshots &amp; copying are disabled.
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '4px 10px',
                      borderRadius: '999px',
                      fontSize: '11px',
                      fontWeight: 800,
                      background:
                        tabSwitchCount === 0
                          ? 'rgba(16, 185, 129, 0.18)'
                          : 'rgba(239, 68, 68, 0.24)',
                      border:
                        tabSwitchCount === 0
                          ? '1px solid rgba(52, 211, 153, 0.4)'
                          : '1px solid rgba(248, 113, 113, 0.6)',
                      color: tabSwitchCount === 0 ? '#6ee7b7' : '#fecaca',
                    }}
                  >
                    <Lock className="w-3 h-3" />
                    <span>
                      Tab Switches: {tabSwitchCount} / {MAX_TAB_SWITCHES}
                      {tabSwitchCount === 1 ? ' (Final Warning)' : ''}
                    </span>
                  </span>

                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '4px 10px',
                      borderRadius: '999px',
                      fontSize: '11px',
                      fontWeight: 700,
                      background: 'rgba(99, 102, 241, 0.18)',
                      border: '1px solid rgba(129, 140, 248, 0.35)',
                      color: '#c7d2fe',
                    }}
                  >
                    <ShieldCheck className="w-3 h-3" />
                    <span>Anti-Cheat ON</span>
                  </span>

                  {!isFullscreen && (
                    <button
                      type="button"
                      onClick={requestFullscreenSafe}
                      className="chat-action-btn"
                      style={{
                        padding: '4px 10px',
                        fontSize: '11px',
                        borderColor: 'rgba(251, 191, 36, 0.45)',
                        color: '#fde68a',
                      }}
                    >
                      <Maximize2 className="w-3 h-3" />
                      <span>Enter Fullscreen</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Transient Anti-Cheat Warning Toast */}
              {proctorToast && (
                <div
                  style={{
                    padding: '10px 14px',
                    borderRadius: '10px',
                    background: 'rgba(220, 38, 38, 0.2)',
                    border: '1px solid rgba(248, 113, 113, 0.55)',
                    color: '#fecaca',
                    fontSize: '12px',
                    fontWeight: 600,
                    marginBottom: '12px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>{proctorToast}</span>
                </div>
              )}

              {/* Question Surface (instantly hidden via 0ms DOM blackout or blurred when any curtain is active) */}
              <div
                className={`nx-exam-question-surface ${activeCurtain ? 'nx-exam-content-blurred' : ''}`}
                style={{
                  padding: '22px',
                  borderRadius: '16px',
                  background: '#18181b',
                  border: '1px solid #2e2e2e',
                }}
              >
                <div className="flex items-center justify-between mb-4 pb-3 border-b border-[#2e2e2e] flex-wrap gap-2">
                  <div className="text-xs font-bold text-slate-300">
                    Question {currentQIdx + 1} of {session.questions.length} •{' '}
                    <span className="text-cyan-400">{session.questions[currentQIdx]?.difficulty}</span> •{' '}
                    <span>{session.questions[currentQIdx]?.topic}</span>
                  </div>
                  <div
                    className="flex items-center gap-1.5 text-sm font-extrabold"
                    style={{ color: remainingSec < 120 ? '#fca5a5' : '#6ee7b7' }}
                  >
                    <Clock className="w-4 h-4" />
                    <span>{formatTimer(remainingSec)}</span>
                  </div>
                </div>

                {(() => {
                  const q = session.questions[currentQIdx];
                  if (!q) return null;
                  const selected = answers[q.id];
                  return (
                    <div>
                      <div className="text-sm font-semibold text-white mb-4 leading-relaxed">{q.statement}</div>
                      <div className="grid gap-2.5 mb-5">
                        {q.options.map((opt: string, idx: number) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => void handleSelectOption(q.id, idx)}
                            style={{
                              textAlign: 'left',
                              padding: '12px 14px',
                              borderRadius: '10px',
                              border: selected === idx ? '1px solid #22d3ee' : '1px solid #334155',
                              background: selected === idx ? 'rgba(6,182,212,0.16)' : '#111827',
                              color: '#f8fafc',
                              fontSize: '13px',
                              cursor: 'pointer',
                            }}
                          >
                            <strong className="mr-2">{String.fromCharCode(65 + idx)}.</strong>
                            {opt}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex gap-1.5 flex-wrap">
                    {session.questions.map((q: any, idx: number) => (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => {
                          setCurrentQIdx(idx);
                          setQuestionStartMs(Date.now());
                        }}
                        style={{
                          width: '28px',
                          height: '28px',
                          borderRadius: '6px',
                          fontSize: '11px',
                          fontWeight: 700,
                          border: idx === currentQIdx ? '1px solid #38bdf8' : '1px solid #334155',
                          background: answers[q.id] !== undefined ? '#1d4ed8' : '#0f172a',
                          color: '#fff',
                          cursor: 'pointer',
                        }}
                      >
                        {idx + 1}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    {currentQIdx < session.questions.length - 1 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setCurrentQIdx((i) => i + 1);
                          setQuestionStartMs(Date.now());
                        }}
                        className="chat-action-btn"
                      >
                        Next Question
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setShowSubmitConfirm(true)}
                      disabled={submitting}
                      className="chat-action-btn primary"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{submitting ? 'Submitting...' : 'Submit Assessment'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Opaque Anti-Screenshot / Split-Screen / DevTools / Focus Privacy Curtain */}
            {activeCurtain && (
              <div className="nx-exam-privacy-curtain">
                <EyeOff className="w-10 h-10 text-red-400 mb-3" />
                <h3 className="text-lg font-extrabold text-white m-0 mb-2">
                  {activeCurtain === 'screenshot'
                    ? 'Assessment Content Protected — Screenshots Prohibited'
                    : activeCurtain === 'duplicate_tab'
                      ? 'Duplicate Assessment Tab Detected'
                      : activeCurtain === 'devtools'
                        ? 'Developer Tools Detected'
                        : activeCurtain === 'split_screen'
                          ? 'Split-Screen / Narrow Window Detected'
                          : activeCurtain === 'cursor_left'
                            ? 'Cursor Left Assessment Window'
                            : 'Assessment Paused — Window Focus Lost'}
                </h3>
                <p className="text-xs text-slate-300 max-w-xl m-0 mb-4 leading-relaxed">
                  {activeCurtain === 'screenshot'
                    ? 'Screen captures, snipping shortcuts, and printing are blocked during this proctored assignment. This event has been recorded.'
                    : activeCurtain === 'duplicate_tab'
                      ? 'This assessment is open in another browser tab. Close the other tab immediately and click below to continue.'
                      : activeCurtain === 'devtools'
                        ? 'Please close browser Developer Tools / Inspector immediately to continue viewing your assessment questions. This alert has been logged.'
                        : activeCurtain === 'split_screen'
                          ? 'Please maximize your browser window (or enter Fullscreen) to continue taking the assessment. Side-by-side windows are not permitted.'
                          : activeCurtain === 'cursor_left'
                            ? 'Move your cursor back inside the assessment window to resume viewing questions. Using browser toolbars or external screenshot tools is prohibited.'
                            : 'Please return to the assessment window immediately. Switching tabs or leaving the window 2 times automatically disqualifies your attempt.'}
                </p>
                {activeCurtain === 'split_screen' && (
                  <button type="button" onClick={requestFullscreenSafe} className="chat-action-btn primary">
                    <Maximize2 className="w-4 h-4" />
                    <span>Maximize / Enter Fullscreen</span>
                  </button>
                )}
                {activeCurtain === 'duplicate_tab' && (
                  <button
                    type="button"
                    onClick={() => setDuplicateTabBlocked(false)}
                    className="chat-action-btn primary"
                  >
                    <span>I Closed the Other Tab — Resume</span>
                  </button>
                )}
              </div>
            )}

            {/* 1st Tab-Switch Final Warning Modal (Strike 1 of 2) */}
            {showTabWarningModal && (
              <div
                className="auth-modal-overlay"
                style={{ zIndex: 1400 }}
              >
                <div
                  className="auth-modal-card"
                  style={{
                    maxWidth: '440px',
                    padding: '24px',
                    border: '1px solid rgba(239, 68, 68, 0.55)',
                  }}
                >
                  <div className="flex items-center gap-2 text-red-300 font-extrabold text-base mb-2">
                    <ShieldAlert className="w-5 h-5 shrink-0" />
                    <span>Final Warning — Tab Switch Detected (1 / {MAX_TAB_SWITCHES})</span>
                  </div>
                  <p className="text-sm text-slate-200 leading-relaxed mb-4">
                    You left the assessment tab or window. <strong>Do not change tabs again.</strong> Leaving this
                    assessment window <strong>1 more time ({MAX_TAB_SWITCHES} / {MAX_TAB_SWITCHES})</strong> will{' '}
                    <strong className="text-red-300">immediately disqualify your assessment</strong> and record a{' '}
                    <strong>0% Disqualified</strong> result on your transcript.
                  </p>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setShowTabWarningModal(false);
                        requestFullscreenSafe();
                      }}
                      className="chat-action-btn primary"
                      style={{
                        padding: '9px 16px',
                        background: '#dc2626',
                        borderColor: '#ef4444',
                        color: '#ffffff',
                      }}
                    >
                      I Understand — Return to Assessment
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {showSubmitConfirm && session && (
        <div
          className="auth-modal-overlay"
          onClick={() => !submitting && setShowSubmitConfirm(false)}
          style={{ zIndex: 1200 }}
        >
          <div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '420px', padding: '24px' }}
          >
            <h3 className="font-bold text-base text-white" style={{ margin: '0 0 10px 0' }}>
              Confirm Assessment Submission
            </h3>
            {(() => {
              const totalQ = session.questions?.length || 0;
              const answeredQ = Object.keys(answers).length;
              const unansweredQ = Math.max(0, totalQ - answeredQ);
              return (
                <>
                  <p className="text-sm text-slate-300" style={{ lineHeight: 1.5, marginBottom: '12px' }}>
                    You have answered <strong className="text-white">{answeredQ} of {totalQ}</strong> question(s)
                    {remainingSec > 0 ? ` with ${formatTimer(remainingSec)} remaining` : ''}. Once submitted, your answers are final and your Verified Assessment Transcript will be generated.
                  </p>
                  {unansweredQ > 0 && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderRadius: '8px',
                        background: 'rgba(245, 158, 11, 0.14)',
                        border: '1px solid rgba(245, 158, 11, 0.35)',
                        color: '#fde68a',
                        fontSize: '12px',
                        marginBottom: '16px',
                      }}
                    >
                      ⚠️ You still have <strong>{unansweredQ} unanswered question(s)</strong>. Are you sure you want to submit now?
                    </div>
                  )}
                </>
              );
            })()}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setShowSubmitConfirm(false)}
                className="chat-action-btn"
                style={{ padding: '8px 14px' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setShowSubmitConfirm(false);
                  void handleSubmitAssessment();
                }}
                className="chat-action-btn primary"
                style={{
                  padding: '8px 16px',
                  background: '#059669',
                  borderColor: '#10b981',
                  color: '#ffffff',
                }}
              >
                {submitting ? 'Submitting...' : 'Confirm & Submit'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Results & Transcript Screen */}
      {mode === 'result' && resultData && (() => {
        const isDisqualified = Boolean(resultData.session?.disqualified || resultData.transcript?.disqualified);
        const summary = resultData.session?.proctorSummary || resultData.transcript?.proctorSummary || proctorSummary;
        return (
          <div
            style={{
              padding: '22px',
              borderRadius: '16px',
              background: '#18181b',
              border: isDisqualified ? '1px solid rgba(239, 68, 68, 0.5)' : '1px solid #2e2e2e',
            }}
          >
            {isDisqualified && (
              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: '12px',
                  background: 'rgba(220, 38, 38, 0.16)',
                  border: '1px solid rgba(248, 113, 113, 0.5)',
                  marginBottom: '16px',
                }}
              >
                <div className="flex items-center gap-2 text-red-300 font-extrabold text-sm mb-1">
                  <ShieldAlert className="w-5 h-5 shrink-0" />
                  <span>ASSESSMENT DISQUALIFIED — INTEGRITY VIOLATION</span>
                </div>
                <p className="text-xs text-slate-200 m-0 leading-relaxed">
                  {resultData.session?.disqualificationReason ||
                    resultData.transcript?.disqualificationReason ||
                    `Your assessment was automatically disqualified after switching tabs or leaving the exam window ${MAX_TAB_SWITCHES} times.`}
                </p>
              </div>
            )}

            <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
              <div>
                <h3 className="text-lg font-extrabold text-white m-0">
                  Assessment {isDisqualified ? 'Disqualified' : resultData.session.passed ? 'Passed' : 'Completed'} —{' '}
                  {resultData.session.percentageScore}%
                </h3>
                <p className="text-xs text-slate-400 m-0 mt-1">
                  {resultData.session.correctCount} correct • {resultData.session.incorrectCount} incorrect •{' '}
                  {resultData.session.totalQuestions} total
                </p>
              </div>
              {resultData.transcript?.pdfDownloadUrl && (
                <a
                  href={resolveApiUrl(resultData.transcript.pdfDownloadUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="chat-action-btn primary"
                  style={{ textDecoration: 'none' }}
                >
                  <Download className="w-4 h-4" />
                  <span>Download Transcript PDF</span>
                </a>
              )}
            </div>

            {summary && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '10px',
                  background:
                    summary.integrityStatus === 'DISQUALIFIED'
                      ? 'rgba(220, 38, 38, 0.12)'
                      : summary.integrityStatus === 'FLAGGED'
                        ? 'rgba(245, 158, 11, 0.12)'
                        : 'rgba(16, 185, 129, 0.12)',
                  border:
                    summary.integrityStatus === 'DISQUALIFIED'
                      ? '1px solid rgba(239, 68, 68, 0.35)'
                      : summary.integrityStatus === 'FLAGGED'
                        ? '1px solid rgba(245, 158, 11, 0.35)'
                        : '1px solid rgba(16, 185, 129, 0.35)',
                  marginBottom: '12px',
                  fontSize: '11.5px',
                  color: '#e2e8f0',
                }}
              >
                <div className="font-bold mb-1 flex items-center gap-1.5">
                  {summary.integrityStatus === 'CLEAN' ? (
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-amber-400" />
                  )}
                  <span>
                    Proctoring Integrity: {summary.integrityStatus} ({summary.integrityScore}/100)
                  </span>
                </div>
                <div className="text-[11px] text-slate-300">
                  Tab Switches: {summary.tabSwitchCount}/{summary.maxTabSwitches} • Screenshot/Print Blocks:{' '}
                  {summary.screenshotAttempts} • Copy/Context Blocks: {summary.copyAttempts} • DevTools Alerts:{' '}
                  {summary.devtoolsAlerts} • Fullscreen Exits: {summary.fullscreenExits} • Split-Screen Alerts:{' '}
                  {summary.splitScreenAlerts}
                </div>
              </div>
            )}

            <p className="text-xs text-slate-200 p-3 rounded-lg bg-[#111827] border border-[#2e2e2e] mb-4">
              {resultData.transcript?.aiPerformanceSummary}
            </p>
            <button onClick={() => setMode('list')} className="chat-action-btn">
              Return to Assignments
            </button>
          </div>
        );
      })()}
    </div>
  );
};
