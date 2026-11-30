import { beforeEach, describe, expect, it } from 'vitest';
import {
  computeMeetingCostCents,
  computeMinutesFromCents,
  HIRE_AGENT_HOURLY_RATE_CENTS,
  hireAgentStore,
} from '../src/modules/hire-agent/hire-agent.store';
import {
  detectMeetingPlatform,
  hireAgentService,
} from '../src/modules/hire-agent/hire-agent.service';

describe('Hire AI Agent Portal — Billing, Scheduling & Webhooks', () => {
  beforeEach(() => {
    hireAgentStore.resetForTest();
  });

  it('calculates exact meeting costs at $29/hr', () => {
    expect(HIRE_AGENT_HOURLY_RATE_CENTS).toBe(2900);
    expect(computeMeetingCostCents(60)).toBe(2900);
    expect(computeMeetingCostCents(30)).toBe(1450);
    expect(computeMeetingCostCents(15)).toBe(725);
    expect(computeMeetingCostCents(120)).toBe(5800);
    expect(computeMinutesFromCents(2900)).toBe(60);
    expect(computeMinutesFromCents(1500)).toBe(31);
  });

  it('detects Google Meet, Zoom, Teams, and Tavus rooms accurately', () => {
    expect(detectMeetingPlatform('https://meet.google.com/abc-defg-hij')).toBe('GOOGLE_MEET');
    expect(detectMeetingPlatform('https://us02web.zoom.us/j/123456789')).toBe('ZOOM');
    expect(detectMeetingPlatform('https://teams.microsoft.com/l/meetup-join/xyz')).toBe('TEAMS');
    expect(detectMeetingPlatform('')).toBe('TAVUS_ROOM');
  });

  it('rejects scheduling when wallet has insufficient credits', async () => {
    await expect(
      hireAgentService.createMeeting({
        userUid: 'user_1',
        userEmail: 'founder@nexora.ai',
        agentName: 'Brooke',
        faceId: 'rc8992fe8e8e',
        faceName: 'Brooke',
        title: 'Client Demo',
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        dispatchMode: 'SCHEDULED',
        scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
        maxDurationMinutes: 30,
        instructions: 'Present Nexora AI and capture follow-ups.',
      }),
    ).rejects.toThrow(/Insufficient credits/i);
  });

  it('reserves credits for scheduled meetings and refunds 100% when cancelled', async () => {
    const wallet = hireAgentService.getOrCreateWallet({
      userUid: 'user_2',
      email: 'founder@nexora.ai',
    });
    wallet.balanceCentsUsd = 2900; // $29.00

    const meeting = await hireAgentService.createMeeting({
      userUid: 'user_2',
      userEmail: 'founder@nexora.ai',
      agentName: 'Brooke',
      faceId: 'rc8992fe8e8e',
      faceName: 'Brooke',
      title: 'Weekly Standup',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      dispatchMode: 'SCHEDULED',
      scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
      maxDurationMinutes: 30,
      instructions: 'Run the daily standup and capture blockers.',
    });

    expect(meeting.status).toBe('SCHEDULED');
    expect(meeting.reservedCentsUsd).toBe(1450);
    expect(wallet.balanceCentsUsd).toBe(1450);

    const cancelled = await hireAgentService.endOrCancelMeeting('user_2', meeting.id);
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.refundedCentsUsd).toBe(1450);
    expect(wallet.balanceCentsUsd).toBe(2900);
  });

  it('settles partial duration via webhook, saves transcript, and prevents double-refunds', async () => {
    const wallet = hireAgentService.getOrCreateWallet({
      userUid: 'user_3',
      email: 'team@nexora.ai',
    });
    wallet.balanceCentsUsd = 2900;

    const meeting = await hireAgentService.createMeeting({
      userUid: 'user_3',
      userEmail: 'team@nexora.ai',
      agentName: 'Evan',
      faceId: 'refaf3628ea7',
      faceName: 'Evan',
      title: 'Discovery Call',
      meetingUrl: 'https://meet.google.com/xyz-uvwx-rst',
      dispatchMode: 'SCHEDULED',
      scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
      maxDurationMinutes: 60,
      instructions: 'Demo the product.',
    });

    // Simulate live Tavus conversation that ran for 10 minutes
    meeting.status = 'LIVE';
    meeting.tavusConversationId = 'conv_test_123';
    meeting.startedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    await hireAgentService.handleTavusWebhook({
      event_type: 'system.shutdown',
      conversation_id: 'conv_test_123',
    });

    const expected10MinCost = computeMeetingCostCents(10); // 484 cents ($4.84)
    expect(meeting.status).toBe('COMPLETED');
    expect(meeting.billedCentsUsd).toBe(expected10MinCost);
    expect(meeting.refundedCentsUsd).toBe(2900 - expected10MinCost);
    expect(wallet.balanceCentsUsd).toBe(2900 - expected10MinCost);

    // Second duplicate shutdown webhook must NOT double-refund
    await hireAgentService.handleTavusWebhook({
      event_type: 'system.shutdown',
      conversation_id: 'conv_test_123',
    });
    expect(wallet.balanceCentsUsd).toBe(2900 - expected10MinCost);

    // Transcription webhook saves user/assistant turns and strips system prompt
    await hireAgentService.handleTavusWebhook({
      event_type: 'application.transcription_ready',
      conversation_id: 'conv_test_123',
      properties: {
        transcript: [
          { role: 'system', content: 'hidden prompt' },
          { role: 'assistant', content: 'Hi everyone, welcome to the demo!' },
          { role: 'user', content: 'Thanks Evan, can you show us pricing?' },
        ],
      },
    });
    expect(meeting.transcript).toHaveLength(2);
    expect(meeting.transcript?.[0].role).toBe('assistant');
    expect(meeting.transcript?.[1].content).toContain('pricing');
  });

  it('updates cloned voice status via application.voice_status_changed webhook', async () => {
    hireAgentStore.getState().voices.push({
      id: 'hvc_test',
      userUid: 'user_voice',
      voiceId: 'v_cloned_123',
      voiceName: 'Lameck Voice',
      sourceAudioUrl: 'https://example.com/voice.webm',
      status: 'started',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await hireAgentService.handleTavusWebhook({
      event_type: 'application.voice_status_changed',
      voice_id: 'v_cloned_123',
      status: 'completed',
    });

    const updated = hireAgentStore.getState().voices.find((v) => v.voiceId === 'v_cloned_123');
    expect(updated?.status).toBe('completed');
  });
});
