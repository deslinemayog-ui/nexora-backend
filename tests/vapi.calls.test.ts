import { beforeEach, describe, expect, it } from 'vitest';
import { whatsappAccountSyncService } from '../src/channels/whatsapp/whatsapp-account-sync.service';
import { whatsappAuthService } from '../src/channels/whatsapp/whatsapp-auth.service';
import { env } from '../src/config/env';
import { AgentType } from '../src/database/types';
import { createNexoraApplication } from '../src/main';
import { platformStore } from '../src/modules/platform/platform.store';
import { normalizeAgencyType, normalizeVapiPhone } from '../src/modules/vapi/vapi.service';
import { vapiStore } from '../src/modules/vapi/vapi.store';

describe('Vapi Voice Call Agent — Webhooks, Tool Calls & Autonomous Applications', () => {
  beforeEach(() => {
    vapiStore.clearForTests();
    whatsappAccountSyncService.clearTestAccountData();
    delete process.env.VAPI_WEBHOOK_SECRET;
  });

  it('normalizes South African and international phone numbers and spoken agency aliases', () => {
    expect(normalizeVapiPhone('065 801 6132')).toEqual({
      digits: '27658016132',
      e164: '+27658016132',
      last4: '6132',
    });
    expect(normalizeVapiPhone('+27 65 801 6132').digits).toBe('27658016132');
    expect(normalizeVapiPhone('0027658016132').digits).toBe('27658016132');
    expect(normalizeVapiPhone('+44 7700 900123')).toEqual({
      digits: '447700900123',
      e164: '+447700900123',
      last4: '0123',
    });

    expect(normalizeAgencyType('scholarships')).toBe(AgentType.EDUCATION_AGENT);
    expect(normalizeAgencyType('visa relocation')).toBe(AgentType.VISA_AGENT);
    expect(normalizeAgencyType('grow business')).toBe(AgentType.BUSINESS_AGENT);
    expect(normalizeAgencyType('jobs')).toBe(AgentType.JOB_AGENT);
  });

  it('serves health & blueprint, resolves callers via caller ID, updates profile, checks wallet/pricing, enforces confirmation & credit guards, and dispatches voice applications', async () => {
    const uniqueDigits = `2765000${Math.floor(1000 + Math.random() * 8999)}`;
    const uniqueE164 = `+${uniqueDigits}`;
    const app = await createNexoraApplication({
      useInMemoryStores: true,
      openclawExecutor: async (input) => ({
        runId: 'run-vapi-test',
        sessionKey: input.sessionKey,
        responseText: `[${input.agentType}] Completed voice request: ${input.userMessage.slice(0, 80)}`,
        tokensUsed: 120,
        toolCallsCount: 1,
        durationMs: 15,
        status: 'COMPLETED',
      }),
    });

    // 1. Health & Blueprint endpoints
    const healthRes = await app.apiServer.inject({ method: 'GET', url: '/api/v1/vapi/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().ok).toBe(true);

    const compatHealthRes = await app.apiServer.inject({ method: 'GET', url: '/api/vapi/health' });
    expect(compatHealthRes.statusCode).toBe(200);

    const blueprintRes = await app.apiServer.inject({
      method: 'GET',
      url: '/api/v1/vapi/blueprint?baseUrl=https://nexora.empirelabs.digital',
    });
    expect(blueprintRes.statusCode).toBe(200);
    const bp = blueprintRes.json().data;
    expect(bp.endpoints.tools).toBe('https://nexora.empirelabs.digital/api/v1/vapi/tools');
    expect(bp.tools.length).toBeGreaterThanOrEqual(9);

    // 2. Multi-tool call with both JSON-string args & object args + caller ID fallback
    const multiToolRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: {
            id: 'call_vapi_001',
            customer: { number: uniqueE164 },
          },
          toolCallList: [
            {
              id: 'tc_update',
              type: 'function',
              function: {
                name: 'update_caller_profile',
                arguments: JSON.stringify({
                  fullName: 'Lameck Ndhlovu',
                  email: 'lameck@empirelabs.digital',
                  targetRole: 'Senior Full Stack Developer',
                  targetCountry: 'United Kingdom',
                  skills: ['TypeScript', 'React Native', 'Node.js'],
                  studyLevel: "Master's Degree",
                  fieldOfStudy: 'Artificial Intelligence',
                }),
              },
            },
            {
              id: 'tc_pricing',
              type: 'function',
              function: {
                name: 'get_pricing_and_wallet',
                arguments: {},
              },
            },
          ],
        },
      },
    });
    expect(multiToolRes.statusCode).toBe(200);
    const multiBody = multiToolRes.json();
    expect(multiBody.results).toHaveLength(2);
    const updateParsed = JSON.parse(multiBody.results[0].result);
    expect(updateParsed.updated).toBe(true);
    expect(updateParsed.fullName).toBe('Lameck Ndhlovu');
    const pricingParsed = JSON.parse(multiBody.results[1].result);
    expect(pricingParsed.pricing.JOB_AGENT.unitPriceUsd).toBeTruthy();
    expect(pricingParsed.pricing.EDUCATION_AGENT.unitPriceUsd).toBeTruthy();

    // 3. Compatibility alias `/api/vapi/users/phone` with `get_user_by_phone`
    const profileAliasRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/vapi/users/phone',
      payload: {
        message: {
          type: 'tool-calls',
          toolCallList: [
            {
              id: 'tc_alias',
              type: 'function',
              function: {
                name: 'get_user_by_phone',
                arguments: { phoneNumber: uniqueE164 },
              },
            },
          ],
        },
      },
    });
    expect(profileAliasRes.statusCode).toBe(200);
    const callerData = JSON.parse(profileAliasRes.json().results[0].result);
    expect(callerData.found).toBe(true);
    expect(callerData.fullName).toBe('Lameck Ndhlovu');
    expect(callerData.email).toBe('lameck@empirelabs.digital');

    // 4. Unconfirmed submit_applications must return requiresConfirmation: true
    const unconfirmedRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_vapi_001', customer: { number: uniqueE164 } },
          toolCallList: [
            {
              id: 'tc_unconf',
              type: 'function',
              function: {
                name: 'submit_applications',
                arguments: {
                  agency: 'EDUCATION_AGENT',
                  targetRoleOrField: 'Masters in Artificial Intelligence',
                  targetCountry: 'United Kingdom',
                  maxSubmissions: 3,
                  confirmedByCaller: false,
                },
              },
            },
          ],
        },
      },
    });
    const unconfData = JSON.parse(unconfirmedRes.json().results[0].result);
    expect(unconfData.ok).toBe(false);
    expect(unconfData.requiresConfirmation).toBe(true);

    // 5. Confirmed submission when wallet has insufficient credits -> INSUFFICIENT_CREDITS + send_topup_link
    const lowWalletRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_vapi_001', customer: { number: uniqueE164 } },
          toolCallList: [
            {
              id: 'tc_low',
              type: 'function',
              function: {
                name: 'submit_applications',
                arguments: {
                  agency: 'EDUCATION_AGENT',
                  targetRoleOrField: 'Masters in Artificial Intelligence',
                  targetCountry: 'United Kingdom',
                  maxSubmissions: 500,
                  confirmedByCaller: true,
                },
              },
            },
            {
              id: 'tc_topup',
              type: 'function',
              function: {
                name: 'send_topup_link',
                arguments: { packageId: 'pack_10' },
              },
            },
          ],
        },
      },
    });
    const lowData = JSON.parse(lowWalletRes.json().results[0].result);
    expect(lowData.ok).toBe(false);
    expect(lowData.reason).toBe('INSUFFICIENT_CREDITS');
    const topupData = JSON.parse(lowWalletRes.json().results[1].result);
    expect(topupData.ok).toBe(true);
    expect(topupData.checkoutUrl).toContain('http');

    // 6. Fund wallet and launch confirmed scholarship application run
    await app.repository.addWalletCredits(
      callerData.customerId,
      2000,
      `vapi-test-topup-${Date.now()}`,
      callerData.userUid,
    );

    const launchRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_vapi_001', customer: { number: uniqueE164 } },
          toolCallList: [
            {
              id: 'tc_go',
              type: 'function',
              function: {
                name: 'submit_applications',
                arguments: {
                  agency: 'EDUCATION_AGENT',
                  targetRoleOrField: 'Masters in Artificial Intelligence',
                  targetCountry: 'United Kingdom',
                  maxSubmissions: 2,
                  confirmedByCaller: true,
                },
              },
            },
          ],
        },
      },
    });
    const launchData = JSON.parse(launchRes.json().results[0].result);
    expect(launchData.ok).toBe(true);
    expect(launchData.jobId).toMatch(/^VAPI-JOB-/);

    // Wait briefly for async job to finish in test mode
    await new Promise((r) => setTimeout(r, 150));

    const statusRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_vapi_001', customer: { number: uniqueE164 } },
          toolCallList: [
            {
              id: 'tc_status',
              type: 'function',
              function: {
                name: 'check_application_status',
                arguments: { jobId: launchData.jobId },
              },
            },
          ],
        },
      },
    });
    const statusData = JSON.parse(statusRes.json().results[0].result);
    expect(statusData.found).toBe(true);
    expect(['QUEUED', 'IN_PROGRESS', 'COMPLETED']).toContain(statusData.status);

    // 7. Dynamic inbound `assistant-request` + `end-of-call-report` + Admin logs
    const inboundRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/webhook',
      payload: {
        message: {
          type: 'assistant-request',
          call: { id: 'call_vapi_002', customer: { number: uniqueE164 } },
        },
      },
    });
    expect(inboundRes.statusCode).toBe(200);
    expect(inboundRes.json().assistant.firstMessage).toContain('Lameck');

    const reportRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/webhook',
      payload: {
        message: {
          type: 'end-of-call-report',
          call: { id: 'call_vapi_001', customer: { number: uniqueE164 } },
          endedReason: 'customer-ended-call',
          durationSeconds: 142,
          summary: 'Caller requested 2 UK AI scholarship applications.',
          transcript: 'User: Please apply for UK AI scholarships for me.',
        },
      },
    });
    expect(reportRes.statusCode).toBe(200);
    expect(reportRes.json().recorded).toBe(true);

    const callsAdminRes = await app.apiServer.inject({
      method: 'GET',
      url: '/api/v1/vapi/calls',
      headers: { 'x-admin-api-key': env.ADMIN_API_KEY },
    });
    expect(callsAdminRes.statusCode).toBe(200);
    expect(callsAdminRes.json().data.some((c: any) => c.callId === 'call_vapi_001' && c.status === 'ended')).toBe(true);

    // 8. Enforce x-vapi-secret header when VAPI_WEBHOOK_SECRET is configured
    process.env.VAPI_WEBHOOK_SECRET = 'super-secret-vapi-token';
    const badSecretRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: { message: { type: 'tool-calls', toolCallList: [] } },
    });
    expect(badSecretRes.statusCode).toBe(401);

    const goodSecretRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      headers: { 'x-vapi-secret': 'super-secret-vapi-token' },
      payload: { message: { type: 'tool-calls', toolCallList: [] } },
    });
    expect(goodSecretRes.statusCode).toBe(200);
    delete process.env.VAPI_WEBHOOK_SECRET;
  });

  it('hides unlinked WhatsApp-only users from Vapi and creates a unified users account when registered', async () => {
    const app = await createNexoraApplication({
      useInMemoryStores: true,
    });

    // Unlinked WhatsApp chatter (wa_27650007777, isWebLinked: false)
    whatsappAuthService.updateProfileForPhone('27650007777', {
      displayName: 'WhatsAppOnlyUser',
      email: 'waonly@example.com',
    });

    const hiddenRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_wa_only', customer: { number: '+27650007777' } },
          toolCallList: [
            { id: 'tc_prof', type: 'function', function: { name: 'get_caller_profile', arguments: {} } },
            { id: 'tc_wallet', type: 'function', function: { name: 'get_pricing_and_wallet', arguments: {} } },
          ],
        },
      },
    });
    expect(hiddenRes.statusCode).toBe(200);
    const hiddenProf = JSON.parse(hiddenRes.json().results[0].result);
    const hiddenWallet = JSON.parse(hiddenRes.json().results[1].result);
    expect(hiddenProf.found).toBe(false);
    expect(hiddenProf.hasAccount).toBe(false);
    expect(hiddenWallet.requiresAccount).toBe(true);

    // Inbound assistant-request must NOT greet unlinked WhatsApp user by name
    const inboundUnlinked = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/webhook',
      payload: {
        message: {
          type: 'assistant-request',
          call: { id: 'call_wa_only_2', customer: { number: '+27650007777' } },
        },
      },
    });
    expect(inboundUnlinked.statusCode).toBe(200);
    expect(inboundUnlinked.json().assistant.firstMessage).not.toContain('WhatsAppOnlyUser');
  });

  it('requests CV & supporting docs on WhatsApp, listens to Firestore/vault in real time, and confirms CV then supporting documents without duplicates', async () => {
    const app = await createNexoraApplication({
      useInMemoryStores: true,
    });

    // Register caller in unified users collection first
    const regRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_wa_docs_1', customer: { number: '+27650009999' } },
          toolCallList: [
            {
              id: 'tc_reg_wa',
              type: 'function',
              function: {
                name: 'update_caller_profile',
                arguments: {
                  fullName: 'Lameck Ndhlovu',
                  email: 'lameck.docs@empirelabs.digital',
                },
              },
            },
          ],
        },
      },
    });
    expect(JSON.parse(regRes.json().results[0].result).accountCreatedInUsers).toBe(true);

    // 1. Caller requests WhatsApp upload prompt
    const reqRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_wa_docs_1', customer: { number: '+27650009999' } },
          toolCallList: [
            {
              id: 'tc_req_wa',
              type: 'function',
              function: {
                name: 'request_whatsapp_documents',
                arguments: {
                  documentTypes: ['CV', 'CERTIFICATES', 'WORK_PERMIT', 'ID_OR_PASSPORT'],
                },
              },
            },
            {
              id: 'tc_prof_wa',
              type: 'function',
              function: {
                name: 'get_caller_profile',
                arguments: {},
              },
            },
          ],
        },
      },
    });
    expect(reqRes.statusCode).toBe(200);
    const reqBody = reqRes.json();
    const waPrompt = JSON.parse(reqBody.results[0].result);
    const callerInfo = JSON.parse(reqBody.results[1].result);
    expect(waPrompt.ok).toBe(true);
    expect(waPrompt.baselineTimestampIso).toBeTruthy();

    // 2. Before user uploads anything -> wait_for_whatsapp_document returns stillWaiting: true
    const emptyWaitRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_wa_docs_1', customer: { number: '+27650009999' } },
          toolCallList: [
            {
              id: 'tc_wait_empty',
              type: 'function',
              function: {
                name: 'wait_for_whatsapp_document',
                arguments: {
                  sinceIso: waPrompt.baselineTimestampIso,
                  waitSeconds: 0.2,
                },
              },
            },
          ],
        },
      },
    });
    const emptyWait = JSON.parse(emptyWaitRes.json().results[0].result);
    expect(emptyWait.received).toBe(false);
    expect(emptyWait.stillWaiting).toBe(true);

    // 3. Simulate user sending their CV via WhatsApp (synced into Supporting Documents Vault)
    const cvTs = new Date(Date.parse(waPrompt.baselineTimestampIso) + 500).toISOString();
    platformStore.getState().supportingDocuments.push({
      id: `doc_cv_${Date.now()}`,
      userUid: callerInfo.userUid,
      agentType: 'JOB_AGENT',
      docType: 'CV',
      label: 'Lameck Ndhlovu CV',
      fileName: 'Lameck_Ndhlovu_CV.pdf',
      storedFileName: 'lameck_cv.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 84210,
      downloadUrl: 'https://storage.googleapis.com/mock/lameck_cv.pdf',
      createdAt: cvTs,
    });

    const cvWaitRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_wa_docs_1', customer: { number: '+27650009999' } },
          toolCallList: [
            {
              id: 'tc_wait_cv',
              type: 'function',
              function: {
                name: 'wait_for_whatsapp_document',
                arguments: {
                  sinceIso: waPrompt.baselineTimestampIso,
                  expectedKind: 'CV',
                  waitSeconds: 0.5,
                },
              },
            },
          ],
        },
      },
    });
    const cvWait = JSON.parse(cvWaitRes.json().results[0].result);
    expect(cvWait.received).toBe(true);
    expect(cvWait.hasCv).toBe(true);
    expect(cvWait.newlyReceived).toHaveLength(1);
    expect(cvWait.newlyReceived[0].fileName).toContain('Lameck Ndhlovu');
    expect(cvWait.newlyReceived[0].fileName).toContain('.pdf');
    expect(cvWait.confirmationHint).toContain('supporting documents');

    // 4. Simulate user sending supporting documents (Degree Certificate + Passport)
    const certTs = new Date(Date.parse(cvWait.nextSuggestedTimestampIso) + 500).toISOString();
    platformStore.getState().supportingDocuments.push(
      {
        id: `doc_cert_${Date.now()}`,
        userUid: callerInfo.userUid,
        agentType: 'JOB_AGENT',
        docType: 'CERTIFICATE',
        label: 'BSc Computer Science Certificate',
        fileName: 'BSc_Certificate.pdf',
        storedFileName: 'bsc_cert.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 42100,
        downloadUrl: 'https://storage.googleapis.com/mock/bsc_cert.pdf',
        createdAt: certTs,
      },
      {
        id: `doc_pass_${Date.now()}`,
        userUid: callerInfo.userUid,
        agentType: 'VISA_AGENT',
        docType: 'PASSPORT',
        label: 'Passport Copy',
        fileName: 'Passport_Copy.pdf',
        storedFileName: 'passport.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 51200,
        downloadUrl: 'https://storage.googleapis.com/mock/passport.pdf',
        createdAt: certTs,
      },
    );

    const suppWaitRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_wa_docs_1', customer: { number: '+27650009999' } },
          toolCallList: [
            {
              id: 'tc_wait_supp',
              type: 'function',
              function: {
                name: 'wait_for_whatsapp_document',
                arguments: {
                  sinceIso: cvWait.nextSuggestedTimestampIso,
                  expectedKind: 'SUPPORTING',
                  waitSeconds: 0.5,
                },
              },
            },
          ],
        },
      },
    });
    const suppWait = JSON.parse(suppWaitRes.json().results[0].result);
    expect(suppWait.received).toBe(true);
    expect(suppWait.hasSupportingDocs).toBe(true);
    expect(suppWait.newlyReceived).toHaveLength(2);
    expect(suppWait.newlyReceived[0].fileName.toLowerCase()).toContain('bsc');
    expect(suppWait.newlyReceived[1].fileName).toContain('Passport');
    expect(suppWait.allDocumentsCount).toBeGreaterThanOrEqual(3);
  });

  it('charges $0.50 once when a caller confirms a generated CV and prevents double-charging', async () => {
    const uniqueDigits = `2765000${Math.floor(1000 + Math.random() * 8999)}`;
    const uniqueE164 = `+${uniqueDigits}`;
    const app = await createNexoraApplication({
      useInMemoryStores: true,
    });

    // Register caller & fund wallet with $2.00 (200 cents)
    const regRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_cv_fee', customer: { number: uniqueE164 } },
          toolCallList: [
            {
              id: 'tc_reg',
              type: 'function',
              function: {
                name: 'update_caller_profile',
                arguments: { fullName: 'Test Candidate', email: 'cvfee@example.com' },
              },
            },
            {
              id: 'tc_prof',
              type: 'function',
              function: { name: 'get_caller_profile', arguments: {} },
            },
          ],
        },
      },
    });
    const prof = JSON.parse(regRes.json().results[1].result);
    await app.repository.addWalletCredits(prof.customerId, 200, `cv-fee-${Date.now()}`, prof.userUid);

    const docJob = vapiStore.saveJob({
      jobId: 'VAPI-DOC-TEST50',
      customerId: prof.customerId,
      userUid: prof.userUid,
      phoneDigits: uniqueDigits,
      phoneE164: uniqueE164,
      callerName: 'Test Candidate',
      callerEmail: 'cvfee@example.com',
      kind: 'DOCUMENT_BUILD',
      agency: AgentType.JOB_AGENT,
      targetRoleOrField: 'Software Engineer',
      requestedSubmissions: 0,
      status: 'COMPLETED',
      documentFileName: 'Test_Candidate_CV.pdf',
      summary: 'Generated CV',
      submittedCount: 0,
      skippedCount: 0,
      submissions: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Unconfirmed -> requiresConfirmation
    const unconfRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_cv_fee', customer: { number: uniqueE164 } },
          toolCallList: [
            {
              id: 'tc_unconf_cv',
              type: 'function',
              function: {
                name: 'confirm_generated_cv',
                arguments: { jobId: docJob.jobId, confirmedByCaller: false },
              },
            },
          ],
        },
      },
    });
    expect(JSON.parse(unconfRes.json().results[0].result).requiresConfirmation).toBe(true);

    // Confirmed -> deducts $0.50 (50 cents)
    const confRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_cv_fee', customer: { number: uniqueE164 } },
          toolCallList: [
            {
              id: 'tc_conf_cv',
              type: 'function',
              function: {
                name: 'confirm_generated_cv',
                arguments: { jobId: docJob.jobId, confirmedByCaller: true },
              },
            },
          ],
        },
      },
    });
    const confData = JSON.parse(confRes.json().results[0].result);
    expect(confData.ok).toBe(true);
    expect(confData.chargedCents).toBe(50);
    expect(confData.chargedUsd).toBe('0.50');

    // Second confirmation on same CV -> idempotent (no double charge)
    const secondRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/vapi/tools',
      payload: {
        message: {
          type: 'tool-calls',
          call: { id: 'call_cv_fee', customer: { number: uniqueE164 } },
          toolCallList: [
            {
              id: 'tc_conf_cv_2',
              type: 'function',
              function: {
                name: 'confirm_generated_cv',
                arguments: { jobId: docJob.jobId, confirmedByCaller: true },
              },
            },
          ],
        },
      },
    });
    const secondData = JSON.parse(secondRes.json().results[0].result);
    expect(secondData.ok).toBe(true);
    expect(secondData.alreadyCharged).toBe(true);
    expect(secondData.chargedUsd).toBe('0.00');
  });
});
