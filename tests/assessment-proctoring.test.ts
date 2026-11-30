import { describe, it, expect, beforeEach } from 'vitest';
import { AssessmentService, MAX_ASSIGNMENT_TAB_SWITCHES } from '../src/modules/platform/assessment.service';
import { platformStore } from '../src/modules/platform/platform.store';

function createReadyAssignment(service: AssessmentService, userUid: string) {
  const asg = service.createAssignment({
    userUid,
    customerId: userUid,
    title: 'Software Engineer Readiness Assessment',
    category: 'EMPLOYMENT',
    relatedOpportunity: 'Senior TypeScript Engineer',
    durationMinutes: 25,
    passingScorePercent: 70,
    prerequisiteData: {
      fullName: 'Test Candidate',
      email: 'candidate@example.com',
      cvFileName: 'candidate_cv.pdf',
      employmentHistory: '5 years backend engineering',
      education: 'BSc Computer Science',
      skills: 'TypeScript, Node.js, PostgreSQL',
      yearsOfExperience: 5,
      preferredPosition: 'Backend Engineer',
      preferredCountries: 'South Africa',
      availability: 'Immediate',
    },
  });
  return asg;
}

describe('Assessment Proctoring & Anti-Cheating Engine', () => {
  const service = new AssessmentService();

  beforeEach(() => {
    const state = platformStore.getState();
    state.assignments = [];
    state.sessions = [];
    state.transcripts = [];
    state.notifications = [];
  });

  it('allows 1 tab switch as final warning, deduplicates simultaneous blur, and disqualifies on 2nd switch', async () => {
    const userUid = 'user-proctor-1';
    const asg = createReadyAssignment(service, userUid);
    const started = await service.startSession({
      assignmentId: asg.id,
      userUid,
      rulesAccepted: true,
    });

    expect(started.session.tabSwitchCount).toBe(0);
    expect(started.session.maxTabSwitches).toBe(MAX_ASSIGNMENT_TAB_SWITCHES);
    expect(started.session.disqualified).toBe(false);
    expect(started.session.proctorSummary?.integrityStatus).toBe('CLEAN');
    expect((started.session.questions[0] as any).correctIndex).toBeUndefined();

    const t0 = Date.now();

    // 1st tab switch -> warning only, NOT disqualified
    const strike1 = await service.recordProctorEvent({
      sessionId: started.session.id,
      userUid,
      type: 'TAB_SWITCH',
      detail: 'Switched browser tab',
      nowMs: t0,
    });
    expect(strike1.disqualified).toBe(false);
    expect(strike1.deduplicated).toBe(false);
    expect(strike1.tabSwitchCount).toBe(1);
    expect(strike1.remainingTabSwitches).toBe(1);
    expect(strike1.proctorSummary.integrityStatus).toBe('FLAGGED');

    // Simultaneous window.blur 200ms later from the SAME switch -> deduplicated, still 1 strike!
    const dupBlur = await service.recordProctorEvent({
      sessionId: started.session.id,
      userUid,
      type: 'WINDOW_BLUR',
      detail: 'Window lost focus right after visibilitychange',
      nowMs: t0 + 200,
    });
    expect(dupBlur.disqualified).toBe(false);
    expect(dupBlur.deduplicated).toBe(true);
    expect(dupBlur.tabSwitchCount).toBe(1);

    // Candidate can still answer after strike 1
    const ans = service.saveAnswer({
      sessionId: started.session.id,
      userUid,
      questionId: started.session.questions[0].id,
      selectedIndex: 1,
      timeSpentSec: 12,
    });
    expect(ans.saved).toBe(true);

    // 2nd tab switch after returning -> IMMEDIATE DISQUALIFICATION
    const strike2 = await service.recordProctorEvent({
      sessionId: started.session.id,
      userUid,
      type: 'TAB_SWITCH',
      detail: 'Switched browser tab a second time',
      nowMs: t0 + 5000,
    });
    expect(strike2.disqualified).toBe(true);
    expect(strike2.tabSwitchCount).toBe(2);
    expect(strike2.remainingTabSwitches).toBe(0);
    expect(strike2.session?.isCompleted).toBe(true);
    expect(strike2.session?.passed).toBe(false);
    expect(strike2.session?.percentageScore).toBe(0);
    expect(strike2.session?.correctCount).toBe(0);
    expect(strike2.assignment?.status).toBe('DISQUALIFIED');
    expect(strike2.assignment?.disqualificationCount).toBe(1);
    expect(strike2.transcript?.disqualified).toBe(true);
    expect(strike2.transcript?.proctorSummary?.integrityStatus).toBe('DISQUALIFIED');

    // Subsequent saveAnswer must be rejected
    expect(() =>
      service.saveAnswer({
        sessionId: started.session.id,
        userUid,
        questionId: started.session.questions[1].id,
        selectedIndex: 2,
        timeSpentSec: 10,
      }),
    ).toThrow(/disqualified/i);

    // Subsequent submitSession returns disqualified 0% record and never flips to PASSED
    const resubmit = await service.submitSession({
      sessionId: started.session.id,
      userUid,
    });
    expect(resubmit.session.disqualified).toBe(true);
    expect(resubmit.session.percentageScore).toBe(0);
    expect(resubmit.session.passed).toBe(false);

    // Next startSession generates a fresh session (does NOT resume the disqualified one)
    const retake = await service.startSession({
      assignmentId: asg.id,
      userUid,
      rulesAccepted: true,
    });
    expect(retake.session.id).not.toBe(started.session.id);
    expect(retake.session.tabSwitchCount).toBe(0);
    expect(retake.session.disqualified).toBe(false);
  });

  it('tracks screenshot, copy, devtools, fullscreen, split-screen, duplicate-tab, and server-side rapid answering anomalies', async () => {
    const userUid = 'user-proctor-2';
    const asg = createReadyAssignment(service, userUid);
    const started = await service.startSession({
      assignmentId: asg.id,
      userUid,
      rulesAccepted: true,
    });

    await service.recordProctorEvent({ sessionId: started.session.id, userUid, type: 'SCREENSHOT_ATTEMPT', detail: 'PrintScreen' });
    await service.recordProctorEvent({ sessionId: started.session.id, userUid, type: 'COPY_ATTEMPT', detail: 'Ctrl+C' });
    await service.recordProctorEvent({ sessionId: started.session.id, userUid, type: 'DEVTOOLS_ATTEMPT', detail: 'F12' });
    await service.recordProctorEvent({ sessionId: started.session.id, userUid, type: 'FULLSCREEN_EXIT' });
    await service.recordProctorEvent({ sessionId: started.session.id, userUid, type: 'SPLIT_SCREEN' });
    await service.recordProctorEvent({ sessionId: started.session.id, userUid, type: 'DUPLICATE_TAB' });
    await service.recordProctorEvent({ sessionId: started.session.id, userUid, type: 'AUTOMATION_DETECTED' });

    // Simulate bot/cheater answering 6 questions instantaneously while spoofing client timeSpentSec = 45
    for (let i = 0; i < 6; i++) {
      service.saveAnswer({
        sessionId: started.session.id,
        userUid,
        questionId: started.session.questions[i].id,
        selectedIndex: 0,
        timeSpentSec: 45,
      });
    }

    const result = await service.submitSession({
      sessionId: started.session.id,
      userUid,
    });

    const summary = result.transcript.proctorSummary!;
    expect(summary.disqualified).toBe(false);
    expect(summary.integrityStatus).toBe('FLAGGED');
    expect(summary.screenshotAttempts).toBe(1);
    expect(summary.copyAttempts).toBe(1);
    expect(summary.devtoolsAlerts).toBe(1);
    expect(summary.fullscreenExits).toBe(1);
    expect(summary.splitScreenAlerts).toBe(1);
    expect(summary.duplicateTabAlerts).toBe(1);
    expect(summary.automationDetected).toBe(true);
    expect(summary.rapidAnswerCount).toBeGreaterThanOrEqual(5);
    expect(summary.integrityScore).toBeLessThan(80);
  });
});
