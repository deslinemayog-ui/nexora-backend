import fs from 'fs/promises';
import pdfParse from 'pdf-parse';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNexoraApplication } from '../src/main';
import {
  buildLeadSearchQueries,
  businessGrowthService,
  classifyLeadReplyIntent,
  decodeCloudflareEmail,
  deriveCompanyNameFromEmailDomain,
  deriveContactNameFromEmailLocal,
  extractBusinessEmailFromHtml,
  extractDirectoryLeadsFromHtml,
  isListicleOrDirectoryPage,
  isValidBusinessLeadEmail,
  stripWebPageCompanyPrefixes,
} from '../src/modules/business-growth/business-growth.service';
import { businessGrowthStore } from '../src/modules/business-growth/business-growth.store';
import {
  buildApplicationEmailHtml,
  resetEmailDeliveryConfigForTests,
  setEmailDeliveryConfig,
} from '../src/tools/email.service';
import * as emailVerifier from '../src/tools/email-verifier.service';
import { verifiedContactsStore } from '../src/tools/verified-contacts.store';
import {
  extractDecodedSearchText,
  matchReplyToSubmission,
} from '../src/tools/imap-monitor.service';

describe('Grow My Business — AI Sales & Marketing Agent (E2E)', () => {
  const filesToClean: string[] = [];

  afterEach(async () => {
    resetEmailDeliveryConfigForTests();
    businessGrowthService.clearTestHooks();
    businessGrowthStore.clearForTests();
    for (const f of filesToClean.splice(0)) {
      await fs.unlink(f).catch(() => undefined);
    }
  });

  it('builds Outreach Kit + 1-page PDF brochure, runs Review/Auto-Send, Follow-ups, FAQ Auto-Reply & WhatsApp Boss Report', async () => {
    await setEmailDeliveryConfig('LIVE', 'info@empiredigitals.org', true);
    const sentEmails: Array<{
      to: string;
      subject: string;
      html: string;
      attachmentName?: string;
    }> = [];
    const sentWhatsAppMsgs: Array<{ to: string; text: string }> = [];

    verifiedContactsStore.blacklistEmail('blocked@badfirm.co.za', 'Previously bounced');

    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'Cape Tax & Co',
          websiteUrl: 'https://capetax.co.za',
          contactEmail: 'hello@capetax.co.za',
          contactName: 'Thabo',
          location: 'Cape Town',
          source: 'serpapi_google',
          fitScore: 91,
        },
        {
          companyName: 'TableBay Books',
          websiteUrl: 'https://tablebaybooks.co.za',
          contactEmail: 'info@tablebaybooks.co.za',
          contactName: 'Naledi',
          location: 'Cape Town',
          source: 'serpapi_google_maps',
          fitScore: 87,
        },
        {
          companyName: 'Blocked Bounced Firm',
          websiteUrl: 'https://badfirm.co.za',
          contactEmail: 'blocked@badfirm.co.za',
          location: 'Cape Town',
          source: 'serpapi_google',
        },
        {
          // Duplicate domain of Cape Tax & Co — should dedupe cleanly
          companyName: 'Cape Tax Duplicate',
          websiteUrl: 'https://www.capetax.co.za/about',
          contactEmail: 'founder@capetax.co.za',
          location: 'Cape Town',
          source: 'serpapi_google',
        },
      ],
      sendEmail: async (params) => {
        sentEmails.push({
          to: params.to,
          subject: params.subject,
          html: params.html,
          attachmentName: params.attachmentName,
        });
        return { messageId: `<msg-${sentEmails.length}@nexora.test>` };
      },
      sendWhatsApp: async (to, text) => {
        sentWhatsAppMsgs.push({ to, text });
      },
    });

    // 1. Create campaign + upload TXT company profile -> builds Outreach Kit + 1-Page Brochure PDF
    const campaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: 'biz-owner-1',
      ownerName: 'Lameck Ndhlovu',
      ownerEmail: 'lameck@apexaccounting.co.za',
      ownerWhatsApp: '+27820001122',
      companyName: 'Apex Cloud Advisory',
      websiteUrl: 'https://apexadvisory.co.za',
      uploadedFile: {
        fileName: 'apex-profile.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from(
          'Apex Cloud Advisory automates SARS compliance, monthly bookkeeping, and payroll for Cape Town SMEs starting at R2,500/month.',
          'utf8',
        ).toString('base64'),
      },
      targetCustomer: 'SMEs in Cape Town needing accounting',
      targetRegion: 'Cape Town',
      bookingLink: 'https://cal.com/apex-advisory/15min',
      outreachMode: 'REVIEW_BEFORE_SEND',
      autoReplyMode: 'DRAFT_FOR_APPROVAL',
      dailyLimit: 5,
    });

    expect(campaign.outreachKit).toBeDefined();
    expect(campaign.outreachKit!.emailSequence).toHaveLength(3);
    expect(campaign.outreachKit!.faqRules.length).toBeGreaterThanOrEqual(3);
    const brochure = campaign.outreachKit!.brochurePdf;
    expect(brochure).toBeDefined();
    if (brochure?.filePath) filesToClean.push(brochure.filePath);

    const pdfBuf = await fs.readFile(brochure!.filePath);
    const parsedPdf = await pdfParse(pdfBuf);
    expect(parsedPdf.numpages).toBe(2);
    expect(parsedPdf.text).toContain('Apex Cloud Advisory');
    expect(parsedPdf.text.toUpperCase()).toContain('90-DAY PIPELINE MOMENTUM');
    expect(parsedPdf.text).toContain('https://cal.com/apex-advisory/15min');

    // 2. Discover leads -> blacklists & duplicate domain filtered out -> 2 leads queued for review
    const discRes = await businessGrowthService.discoverLeadsForCampaign(campaign.id);
    expect(discRes.discovered).toHaveLength(2);
    expect(discRes.skippedDuplicates).toBe(1);
    expect(discRes.message).toContain('Discovered 2 new B2B lead(s)');
    expect(discRes.autoSentCount).toBe(0);
    expect(discRes.discovered.every((l) => l.status === 'PENDING_REVIEW')).toBe(true);

    const capeLead = discRes.discovered.find((l) => l.companyName === 'Cape Tax & Co')!;
    const tableBayLead = discRes.discovered.find((l) => l.companyName === 'TableBay Books')!;

    // 3. Approve only Cape Tax & Co (skipping TableBay Books for later) -> sends email + attaches brochure
    const sendRes = await businessGrowthService.approveAndSendLeads(campaign.id, {
      leadIds: [capeLead.id],
    });
    expect(sendRes.sentCount).toBe(1);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.to).toBe('hello@capetax.co.za');
    expect(sentEmails[0]!.attachmentName).toBe(brochure!.fileName);
    expect(sentEmails[0]!.html).toContain(capeLead.receiptId);
    const emailHtml = sentEmails[0]!.html;
    const optOutIdx = emailHtml.indexOf(`Reply STOP to opt out · Ref: ${capeLead.receiptId}`);
    expect(optOutIdx).toBeGreaterThan(-1);
    expect(emailHtml.indexOf('Attached Company Documents')).toBeGreaterThan(-1);
    expect(emailHtml.indexOf('Attached Company Documents')).toBeLessThan(optOutIdx);
    expect(emailHtml.indexOf('Company Overview')).toBeGreaterThan(-1);
    expect(emailHtml.indexOf('Company Overview')).toBeLessThan(optOutIdx);

    const salesRoomEmailHtml = buildApplicationEmailHtml({
      applicantName: 'Lameck · Nexora AI',
      intendedRecipientEmail: 'ceo@example.co.za',
      platformName: 'Nexora AI',
      platformCategory: 'BUSINESS_AGENT',
      agentType: 'BUSINESS_AGENT',
      applicationUrl: 'https://nexora.empirelabs.digital',
      referenceId: 'BIZ-FOOTER1',
      subject: 'Partnering with Nexora AI',
      plainTextBody: 'Hi there,\n\nWe help automate B2B sales.',
      salesRoomUrl: 'https://nexora.empirelabs.digital/sales-room/nexora-ai-test',
      salesRoomRepName: 'Shane',
      optOutNotice: 'Reply STOP to opt out · Ref: BIZ-FOOTER1',
      documentLinks: [{ docType: 'BROCHURE', label: '1-Page Brochure', fileName: 'brochure.pdf' }],
      submittedFields: { Company: 'Nexora AI' },
    });
    const footerOptOutIdx = salesRoomEmailHtml.indexOf('Reply STOP to opt out · Ref: BIZ-FOOTER1');
    expect(salesRoomEmailHtml.indexOf('Join Live AI Sales Meeting')).toBeLessThan(footerOptOutIdx);
    expect(salesRoomEmailHtml.indexOf('Attached Company Documents')).toBeLessThan(footerOptOutIdx);
    expect(salesRoomEmailHtml.indexOf('Company Overview')).toBeLessThan(footerOptOutIdx);

    // 4. Approve TableBay too so we can test OPT_OUT vs INTERESTED in IMAP poll
    await businessGrowthService.approveAndSendLeads(campaign.id, {
      leadIds: [tableBayLead.id],
    });
    expect(sentEmails).toHaveLength(2);

    // 5. Simulate IMAP replies: Cape Tax asks about pricing & wants a call; TableBay says STOP
    businessGrowthService.setTestHooks({
      searchLeads: async () => [],
      sendEmail: async (params) => {
        sentEmails.push({
          to: params.to,
          subject: params.subject,
          html: params.html,
          attachmentName: params.attachmentName,
        });
        return { messageId: `<msg-${sentEmails.length}@nexora.test>` };
      },
      sendWhatsApp: async (to, text) => {
        sentWhatsAppMsgs.push({ to, text });
      },
      pollImap: async () => [
        {
          id: 'imap-1',
          receiptId: capeLead.receiptId,
          direction: 'INBOUND',
          from: 'Thabo <hello@capetax.co.za>',
          to: 'lameck@apexaccounting.co.za',
          subject: `Re: Quick question for Cape Tax & Co`,
          body: 'Hi Lameck, sounds interesting! How does pricing work and can we book a quick call next week?',
          receivedAt: new Date().toISOString(),
          isInterview: false,
          messageId: '<reply-cape-1@capetax.co.za>',
        },
        {
          id: 'imap-2',
          receiptId: tableBayLead.receiptId,
          direction: 'INBOUND',
          from: 'Naledi <info@tablebaybooks.co.za>',
          to: 'lameck@apexaccounting.co.za',
          subject: `Re: Quick question for TableBay Books`,
          body: 'STOP - please unsubscribe and remove me from this list.',
          receivedAt: new Date().toISOString(),
          isInterview: false,
          messageId: '<reply-tb-1@tablebaybooks.co.za>',
        },
      ],
    });

    const pollRes = await businessGrowthService.pollInboxAndAutoReply(campaign.id);
    expect(pollRes.repliesProcessed).toBe(2);
    expect(pollRes.draftedReplyCount).toBe(1);
    expect(pollRes.optedOutCount).toBe(1);

    const updatedCape = businessGrowthStore.getLead(capeLead.id)!;
    const updatedTableBay = businessGrowthStore.getLead(tableBayLead.id)!;
    expect(updatedCape.status).toBe('MEETING_BOOKED');
    expect(updatedCape.pendingReplyDraft?.body).toContain('https://cal.com/apex-advisory/15min');
    expect(updatedTableBay.status).toBe('OPTED_OUT');
    expect(updatedTableBay.nextFollowUpAt).toBeUndefined();

    // 6. Follow-up sweep MUST NOT email OPTED_OUT or already-replied leads even far in the future
    const fuRes = await businessGrowthService.runFollowUpSweep(
      campaign.id,
      Date.now() + 10 * 24 * 60 * 60 * 1000,
    );
    expect(fuRes.followUpsSent).toBe(0);

    // 7. Owner approves & sends the FAQ-grounded reply for Cape Tax & Co
    const afterApproveReply = await businessGrowthService.approveAndSendLeadReply(
      campaign.id,
      capeLead.id,
    );
    expect(afterApproveReply.pendingReplyDraft).toBeUndefined();
    expect(sentEmails).toHaveLength(3);
    expect(sentEmails[2]!.subject).toContain('Re:');

    // 8. Daily WhatsApp Boss Report includes real stats & sends to owner WhatsApp
    const reportRes = await businessGrowthService.sendDailyWhatsAppReport(campaign.id);
    expect(reportRes.sent).toBe(true);
    expect(sentWhatsAppMsgs).toHaveLength(1);
    expect(sentWhatsAppMsgs[0]!.to).toBe('+27820001122');
    expect(reportRes.reportText).toContain('Apex Cloud Advisory');
    expect(reportRes.reportText).toContain('Meetings Booked');

    expect(classifyLeadReplyIntent('Re: Question', 'Please schedule a slot on Zoom')).toBe(
      'MEETING_REQUEST',
    );
  }, 30000);

  it('supports AUTO_SEND + AUTO_REPLY mode and exposes REST endpoints under /api/v1/grow-business/*', async () => {
    await setEmailDeliveryConfig('LIVE', 'info@empiredigitals.org', true);
    const sentEmails: Array<{ to: string; subject: string }> = [];
    const app = await createNexoraApplication({ useInMemoryStores: true });

    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'Stellenbosch Logistics',
          websiteUrl: 'https://stellogistics.co.za',
          contactEmail: 'ops@stellogistics.co.za',
          location: 'Cape Town',
          source: 'serpapi_google',
        },
      ],
      sendEmail: async (params) => {
        sentEmails.push({ to: params.to, subject: params.subject });
        return { messageId: `<auto-${sentEmails.length}@nexora.test>` };
      },
      pollImap: async (targets) => [
        {
          id: 'imap-auto-1',
          receiptId: targets[0]?.receiptId,
          direction: 'INBOUND',
          from: 'ops@stellogistics.co.za',
          to: 'sales@nexorab2b.co.za',
          subject: 'Pricing inquiry',
          body: 'Interested! Please send pricing info.',
          receivedAt: new Date().toISOString(),
          isInterview: false,
          messageId: '<inq-auto-1@stellogistics.co.za>',
        },
      ],
    });

    const createRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/grow-business/campaigns',
      payload: {
        userUid: 'api-owner-1',
        ownerName: 'Tariro Moyo',
        ownerEmail: 'tariro@nexorab2b.co.za',
        companyName: 'BoltLedger SA',
        targetCustomer: 'Logistics SMEs in Western Cape',
        targetRegion: 'Cape Town',
        bookingLink: 'https://cal.com/boltledger/demo',
        outreachMode: 'AUTO_SEND',
        autoReplyMode: 'AUTO_REPLY',
      },
    });
    expect(createRes.statusCode).toBe(200);
    const created = createRes.json().data;
    if (created.outreachKit?.brochurePdf?.filePath) {
      filesToClean.push(created.outreachKit.brochurePdf.filePath);
    }

    const discoverRes = await app.apiServer.inject({
      method: 'POST',
      url: `/api/v1/grow-business/campaigns/${created.id}/discover`,
      payload: { limit: 3 },
    });
    expect(discoverRes.statusCode).toBe(200);
    expect(discoverRes.json().data.autoSentCount).toBe(1);
    expect(sentEmails).toHaveLength(1);

    const pollRes = await app.apiServer.inject({
      method: 'POST',
      url: `/api/v1/grow-business/campaigns/${created.id}/poll-inbox`,
      payload: {},
    });
    expect(pollRes.statusCode).toBe(200);
    expect(pollRes.json().data.autoRepliedCount).toBe(1);
    expect(sentEmails).toHaveLength(2);

    const listRes = await app.apiServer.inject({
      method: 'GET',
      url: '/api/v1/grow-business/campaigns?userUid=api-owner-1',
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data).toHaveLength(1);

    const delRes = await app.apiServer.inject({
      method: 'DELETE',
      url: `/api/v1/grow-business/campaigns/${created.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deleted).toBe(true);

    await app.stop();
  }, 30000);

  it('supports no-brochure onboarding and Representative AI Twin Sales Room end-to-end', async () => {
    const app = await createNexoraApplication({ useInMemoryStores: true });

    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'Savanna Freight Ltd',
          websiteUrl: 'https://savannafreight.co.za',
          contactEmail: 'fleet@savannafreight.co.za',
          contactName: 'Kabelo',
          location: 'Johannesburg',
          source: 'serpapi_google',
        },
      ],
    });

    // 1. Create campaign with NO brochure file and NO websiteUrl — only quick summary + Representative AI Twin selected
    const createRes = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/grow-business/campaigns',
      payload: {
        userUid: 'twin-owner-1',
        ownerName: 'Chido Moyo',
        ownerEmail: 'chido@zimfleet.co.za',
        companyName: 'ZimFleet Telematics',
        companyProfileText:
          'We provide live GPS fleet tracking, fuel theft alerts, and driver safety scoring from R199 per vehicle/month with 24-hour installation.',
        targetCustomer: 'Logistics and delivery fleets in Johannesburg',
        targetRegion: 'Johannesburg',
        representativeTwinEnabled: true,
        representativeFaceId: 'r7473bbefa5d',
        representativeFaceName: 'Thandiwe Twin',
        representativeMaxMinutesPerCall: 5,
      },
    });
    expect(createRes.statusCode).toBe(200);
    const created = createRes.json().data;
    if (created.outreachKit?.brochurePdf?.filePath) {
      filesToClean.push(created.outreachKit.brochurePdf.filePath);
    }

    // 2. Auto-generates Sales Room URL & 1-Page Brochure PDF even without uploaded brochure
    expect(created.salesRoomSlug).toBeTruthy();
    expect(created.salesRoomUrl).toContain(`/sales-room/${created.salesRoomSlug}`);
    expect(created.representativeTwinEnabled).toBe(true);
    expect(created.representativeFaceId).toBe('r7473bbefa5d');
    expect(created.outreachKit.brochurePdf).toBeDefined();

    // Verify brochure PDF actually exists and embeds the Sales Room URL CTA
    const pdfBuf = await fs.readFile(created.outreachKit.brochurePdf.filePath);
    const parsedPdf = await pdfParse(pdfBuf);
    expect(parsedPdf.numpages).toBe(2);
    expect(parsedPdf.text).toContain('ZimFleet Telematics');
    expect(parsedPdf.text).toContain(`/sales-room/${created.salesRoomSlug}`);

    // Verify Outreach Kit emails & FAQs invite prospects to hear more at the Sales Room URL
    const step1Body = created.outreachKit.emailSequence[0].body as string;
    expect(step1Body.toLowerCase()).toContain('if you are ready to hear more');
    expect(step1Body).toContain(`/sales-room/${created.salesRoomSlug}`);

    // Discover a lead and inspect personalized draft body
    const discRes = await app.apiServer.inject({
      method: 'POST',
      url: `/api/v1/grow-business/campaigns/${created.id}/discover`,
      payload: { limit: 2 },
    });
    expect(discRes.statusCode).toBe(200);
    const discoveredLead = discRes.json().data.discovered[0];
    expect(discoveredLead.draftBody.toLowerCase()).toContain('if you are ready to hear more');
    expect(discoveredLead.draftBody).toContain(created.salesRoomUrl);

    // 3. Public Sales Room GET returns company showcase + Representative AI Twin details
    const roomRes = await app.apiServer.inject({
      method: 'GET',
      url: `/api/v1/sales-room/${created.salesRoomSlug}`,
    });
    expect(roomRes.statusCode).toBe(200);
    const roomData = roomRes.json().data;
    expect(roomData.companyName).toBe('ZimFleet Telematics');
    expect(roomData.representativeTwinEnabled).toBe(true);
    expect(roomData.representativeFaceName).toBe('Thandiwe Twin');

    // 4. Public Sales Room Q&A returns grounded sales pitch answer
    const chatRes = await app.apiServer.inject({
      method: 'POST',
      url: `/api/v1/sales-room/${created.salesRoomSlug}/chat`,
      payload: {
        visitorName: 'Kabelo',
        question: 'How does your pricing work and how quickly can we start?',
      },
    });
    expect(chatRes.statusCode).toBe(200);
    expect(chatRes.json().data.answer).toBeTruthy();

    // 5. Public Sales Room Booking creates a MEETING_BOOKED lead & increments meetingsBooked
    const bookRes = await app.apiServer.inject({
      method: 'POST',
      url: `/api/v1/sales-room/${created.salesRoomSlug}/book`,
      payload: {
        name: 'Kabelo Ndlovu',
        email: 'kabelo@savannafreight.co.za',
        company: 'Savanna Freight Ltd',
        phone: '+27831112233',
        notes: 'Need tracking for 25 trucks starting next month.',
      },
    });
    expect(bookRes.statusCode).toBe(200);
    expect(bookRes.json().data.status).toBe('MEETING_BOOKED');

    const updatedCampaign = await businessGrowthService.getCampaign(created.id);
    expect(updatedCampaign?.stats.meetingsBooked).toBe(1);

    await app.stop();
  }, 30000);

  it('enforces isGrowMyBusinessLive boolean and redirects emails to testRecipientEmail when false', async () => {
    const dispatched: Array<{ to: string; subject: string; html: string; attachmentName?: string }> = [];
    const app = await createNexoraApplication({ useInMemoryStores: true });

    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'Pretoria Steel Works',
          websiteUrl: 'https://pretoriasteel.co.za',
          contactEmail: 'buyer@pretoriasteel.co.za',
          contactName: 'Sipho',
          location: 'Pretoria',
          source: 'serpapi_google',
        },
        {
          companyName: 'Durban Port Logistics',
          websiteUrl: 'https://durbanport.co.za',
          contactEmail: 'ops@durbanport.co.za',
          contactName: 'Zanele',
          location: 'Durban',
          source: 'serpapi_google',
        },
        {
          companyName: 'Gqeberha Motors',
          websiteUrl: 'https://gqeberhamotors.co.za',
          contactEmail: 'fleet@gqeberhamotors.co.za',
          contactName: 'Buhle',
          location: 'Gqeberha',
          source: 'serpapi_google',
        },
      ],
      sendEmail: async (params) => {
        dispatched.push({
          to: params.to,
          subject: params.subject,
          html: params.html,
          attachmentName: params.attachmentName,
        });
        return { messageId: `<gmb-${dispatched.length}@nexora.test>` };
      },
    });

    // Verify BUSINESS_AGENT is registered in /api/v1/agents at $0.50 per lead
    const agentsRes = await app.apiServer.inject({ method: 'GET', url: '/api/v1/agents' });
    expect(agentsRes.statusCode).toBe(200);
    const bizAgent = agentsRes
      .json()
      .data.find((a: any) => a.agentType === 'BUSINESS_AGENT');
    expect(bizAgent).toBeDefined();
    expect(bizAgent.costPerSubmissionCents).toBe(50);
    expect(bizAgent.costPerSubmissionDollars).toBe('0.50');

    const campaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: 'safety-owner-1',
      ownerName: 'Lameck Ndhlovu',
      ownerEmail: 'info@empiredigitals.org',
      companyName: 'Nexora AI',
      companyProfileText: 'Autonomous AI Sales Employees & Live AI Video Twins.',
      targetCustomer: 'SMEs in South Africa',
      targetRegion: 'South Africa',
      representativeTwinEnabled: true,
      representativeFaceId: 'r7473bbefa5d',
      representativeFaceName: 'Thandiwe Twin',
    });
    if (campaign.outreachKit?.brochurePdf?.filePath) {
      filesToClean.push(campaign.outreachKit.brochurePdf.filePath);
    }

    const disc = await businessGrowthService.discoverLeadsForCampaign(campaign.id, { limit: 3 });
    expect(disc.discovered).toHaveLength(3);
    const [lead1, lead2, lead3] = disc.discovered;

    // 1. Default config (mode=TEST, isGrowMyBusinessLive=false) -> redirects cleanly to info@empiredigitals.org using unified Nexora template
    await businessGrowthService.approveAndSendLeads(campaign.id, { leadIds: [lead1!.id] });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]!.to).toBe('info@empiredigitals.org');
    expect(dispatched[0]!.subject).not.toContain('[TEST →');
    expect(dispatched[0]!.html).toContain('BUSINESS PARTNERSHIP & OUTREACH');
    expect(dispatched[0]!.html).toContain('Company Overview &amp; Outreach Summary');
    expect(dispatched[0]!.html).toContain('Prepared and submitted via <strong>Nexora AI</strong>');
    expect(dispatched[0]!.html).toContain('Join Live AI Sales Meeting');
    expect(dispatched[0]!.html).toContain(lead1!.contactEmail);
    expect(dispatched[0]!.attachmentName).toBe(campaign.outreachKit?.brochurePdf?.fileName);

    // 2. Even if global mode=LIVE, if isGrowMyBusinessLive=false -> STILL redirects to info@empiredigitals.org
    const toggleRes1 = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/system/email-mode',
      payload: { mode: 'LIVE', isGrowMyBusinessLive: false },
    });
    expect(toggleRes1.statusCode).toBe(200);
    expect(toggleRes1.json().data.isGrowMyBusinessLive).toBe(false);

    await businessGrowthService.approveAndSendLeads(campaign.id, { leadIds: [lead2!.id] });
    expect(dispatched).toHaveLength(2);
    expect(dispatched[1]!.to).toBe('info@empiredigitals.org');
    expect(dispatched[1]!.subject).not.toContain('[TEST →');

    // 3. Only when BOTH mode=LIVE AND isGrowMyBusinessLive=true -> dispatches to real prospect email
    const toggleRes2 = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/system/email-mode',
      payload: { isGrowMyBusinessLive: true },
    });
    expect(toggleRes2.statusCode).toBe(200);
    expect(toggleRes2.json().data.mode).toBe('LIVE');
    expect(toggleRes2.json().data.isGrowMyBusinessLive).toBe(true);

    await businessGrowthService.approveAndSendLeads(campaign.id, { leadIds: [lead3!.id] });
    expect(dispatched).toHaveLength(3);
    expect(dispatched[2]!.to).toBe(lead3!.contactEmail);
    expect(dispatched[2]!.subject).not.toContain('[TEST →');

    await app.stop();
  }, 30000);

  it('routes replyTo to Zoho IMAP inbox and matches base64, In-Reply-To, and test-mode quoted replies', async () => {
    const capturedReplyTos: Array<string | undefined> = [];
    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'RPO Recruitment',
          websiteUrl: 'https://rporecruitment.co.za',
          contactEmail: 'careers@rporecruitment.co.za',
          location: 'Johannesburg',
          source: 'serpapi_google',
        },
      ],
      sendEmail: async (params) => {
        capturedReplyTos.push(params.replyTo);
        return { messageId: '<out-rpo-999@zoho.com>' };
      },
    });

    const campaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: 'reply-owner-1',
      ownerName: 'Lameck Ndhlovu',
      ownerEmail: 'founder-personal@gmail.com',
      companyName: 'Nexora AI',
      companyProfileText: 'Autonomous B2B AI agents.',
      targetCustomer: 'Recruitment agencies',
      targetRegion: 'South Africa',
    });
    if (campaign.outreachKit?.brochurePdf?.filePath) {
      filesToClean.push(campaign.outreachKit.brochurePdf.filePath);
    }

    const disc = await businessGrowthService.discoverLeadsForCampaign(campaign.id, { limit: 1 });
    const lead = disc.discovered[0]!;
    await businessGrowthService.approveAndSendLeads(campaign.id, { leadIds: [lead.id] });

    // Outbound replyTo MUST match REPLY_TO_EMAIL / monitored IMAP inbox (empiredigitalspty@gmail.com) rather than campaign ownerEmail
    const expectedImapInbox =
      process.env.REPLY_TO_EMAIL ||
      process.env.IMAP_USER ||
      process.env.SMTP_USER ||
      'mrdocs@empiredigitals.org';
    expect(capturedReplyTos[0]).toBe(expectedImapInbox);
    expect(capturedReplyTos[0]).not.toBe('founder-personal@gmail.com');

    const targets = [
      {
        receiptId: lead.receiptId,
        targetName: lead.companyName,
        contactEmail: lead.contactEmail,
        deliveredToEmail: 'info@empiredigitals.org',
        messageIds: ['<out-rpo-999@zoho.com>'],
      },
    ];

    // 1. Base64-encoded quoted MIME body containing BIZ- receipt ID
    const quotedHtmlB64 = Buffer.from(
      `<p>Sounds good, let us chat tomorrow.</p><div>Ref ${lead.receiptId}</div>`,
      'utf8',
    ).toString('base64');
    const rawMime = [
      'From: info@empiredigitals.org',
      'Subject: Re: Quick question',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="b123"',
      '',
      '--b123',
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      quotedHtmlB64,
      '--b123--',
    ].join('\r\n');
    const decoded = extractDecodedSearchText(rawMime);
    expect(decoded).toContain(lead.receiptId);

    const matchByB64Receipt = matchReplyToSubmission(
      {
        subject: 'Re: Quick question',
        body: decoded,
        fromAddress: 'info@empiredigitals.org',
        fromName: 'Lameck',
      },
      targets,
    );
    expect(matchByB64Receipt?.receiptId).toBe(lead.receiptId);

    // 2. Match strictly by In-Reply-To Message-ID header even if body/subject lack receipt & company name
    const matchByThreadId = matchReplyToSubmission(
      {
        subject: 'Re: Hello',
        body: 'Yes please send more details.',
        fromAddress: 'info@empiredigitals.org',
        fromName: 'Lameck',
        inReplyTo: '<out-rpo-999@zoho.com>',
      },
      targets,
    );
    expect(matchByThreadId?.receiptId).toBe(lead.receiptId);

    // 3. Match shared test inbox reply by quoted Intended Recipient email
    const matchByQuotedEmail = matchReplyToSubmission(
      {
        subject: 'Re: Streamlining outreach',
        body: 'Yes let us meet. Intended Recipient: careers@rporecruitment.co.za',
        fromAddress: 'info@empiredigitals.org',
        fromName: 'Lameck',
      },
      targets,
    );
    expect(matchByQuotedEmail?.receiptId).toBe(lead.receiptId);
  }, 30000);

  it('accepts B2B emails, decodes Cloudflare protection, splits segments, retains UNVERIFIED leads & hides internal APIs', async () => {
    // 1. B2B email validator allows sales/marketing/bookings/contactus while rejecting noreply/privacy
    expect(isValidBusinessLeadEmail('sales@caperecruiters.co.za')).toBe(true);
    expect(isValidBusinessLeadEmail('contactus@growthhub.co.za')).toBe(true);
    expect(isValidBusinessLeadEmail('marketing@brandcraft.co.za')).toBe(true);
    expect(isValidBusinessLeadEmail('bookings@cleantech.co.za')).toBe(true);
    expect(isValidBusinessLeadEmail('info@summitfirm.co.za')).toBe(true);
    expect(isValidBusinessLeadEmail('noreply@summitfirm.co.za')).toBe(false);
    expect(isValidBusinessLeadEmail('privacy@summitfirm.co.za')).toBe(false);
    expect(isValidBusinessLeadEmail('errors@sentry.io')).toBe(false);

    // 2. Cloudflare XOR decoding & same-domain preference
    const key = 0x42;
    const rawAddr = 'hello@rpo.co.za';
    const encodedHex =
      key.toString(16).padStart(2, '0') +
      Array.from(rawAddr)
        .map((ch) => (ch.charCodeAt(0) ^ key).toString(16).padStart(2, '0'))
        .join('');
    expect(decodeCloudflareEmail(encodedHex)).toBe('hello@rpo.co.za');

    const extracted = extractBusinessEmailFromHtml(
      `<div>Site by <a href="mailto:agency@otherstudio.com">studio</a> | Contact <a href="/cdn-cgi/l/email-protection" data-cfemail="${encodedHex}">Email</a></div>`,
      'https://rpo.co.za',
    );
    expect(extracted).toBe('hello@rpo.co.za');

    // 3. Multi-segment query builder splits comma-separated targets
    expect(buildLeadSearchQueries('job recruiters, small businesses', 'South Africa')).toEqual([
      'job recruiters South Africa',
      'small businesses South Africa',
    ]);

    // 4. Discovery keeps UNVERIFIED leads in PENDING_REVIEW even in AUTO_SEND mode & supports email override
    const sentEmails: Array<{ to: string; subject: string }> = [];
    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'RPO Sales Partners',
          websiteUrl: 'https://rposales.co.za',
          contactEmail: 'sales@rposales.co.za',
          emailVerificationStatus: 'VERIFIED',
          location: 'Johannesburg',
          source: 'local_directory',
        },
        {
          companyName: 'Unverified Builders Pty',
          websiteUrl: 'https://unverifiedbuilders.co.za',
          contactEmail: 'info@unverifiedbuilders.co.za',
          emailVerificationStatus: 'UNVERIFIED',
          phone: '+27 11 555 0199',
          location: 'Pretoria',
          source: 'business_maps',
        },
      ],
      sendEmail: async (params) => {
        sentEmails.push({ to: params.to, subject: params.subject });
        return { messageId: `<msg-unv-${sentEmails.length}@nexora.test>` };
      },
    });

    const campaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: 'biz-unverified-test',
      ownerName: 'Lameck',
      ownerEmail: 'lameck@nexora.test',
      companyName: 'Nexora AI',
      targetCustomer: 'job recruiters, small businesses',
      targetRegion: 'South Africa',
      outreachMode: 'AUTO_SEND',
      companyProfileText: 'AI automation platform for recruiting and SME operations.',
    });

    const disc = await businessGrowthService.discoverLeadsForCampaign(campaign.id);
    expect(disc.discovered).toHaveLength(2);
    expect(disc.autoSentCount).toBe(1);
    expect(sentEmails).toHaveLength(1);
    expect(disc.message).not.toMatch(/serpapi/i);
    expect(disc.message).toMatch(/1 verified, 1 unverified/i);

    const leads = businessGrowthStore.listLeads(campaign.id);
    const verifiedLead = leads.find((l) => l.companyName === 'RPO Sales Partners');
    const unverifiedLead = leads.find((l) => l.companyName === 'Unverified Builders Pty');
    expect(verifiedLead?.status).toBe('SENT');
    expect(unverifiedLead?.status).toBe('PENDING_REVIEW');
    expect(unverifiedLead?.emailVerificationStatus).toBe('UNVERIFIED');

    // Confirm/override contactEmail when approving unverified lead
    const approveRes = await businessGrowthService.approveAndSendLeads(campaign.id, {
      leadIds: [unverifiedLead!.id],
      overrides: {
        [unverifiedLead!.id]: {
          contactEmail: 'director@unverifiedbuilders.co.za',
        },
      },
    });
    expect(approveRes.sentCount).toBe(1);
    const updatedUnverified = businessGrowthStore.getLead(unverifiedLead!.id);
    expect(updatedUnverified?.contactEmail).toBe('director@unverifiedbuilders.co.za');
    expect(updatedUnverified?.emailVerificationStatus).toBe('VERIFIED');
    expect(updatedUnverified?.status).toBe('SENT');

    // 5. Empty/no-key discovery message does not leak internal API names
    businessGrowthService.setTestHooks({ searchLeads: async () => [] });
    const emptyDisc = await businessGrowthService.discoverLeadsForCampaign(campaign.id);
    expect(emptyDisc.message).not.toMatch(/serpapi/i);
  }, 30000);

  it('splits multi-country target regions, eliminates Dear there, omits multi-country dumps & updates ownerName', async () => {
    expect(
      buildLeadSearchQueries(
        'recruitment agencies',
        'South African, Zimbabwean, Nigerian, Zambian, Indian',
      ),
    ).toEqual([
      'recruitment agencies South Africa',
      'recruitment agencies Zimbabwe',
      'recruitment agencies Nigeria',
      'recruitment agencies Zambia',
      'recruitment agencies India',
    ]);

    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'Apex Talent Recruiters',
          websiteUrl: 'https://apextalent.co.za',
          contactEmail: 'hello@apextalent.co.za',
          emailVerificationStatus: 'VERIFIED',
          location: 'Johannesburg, South Africa',
          source: 'local_directory',
        },
      ],
    });

    const campaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: 'biz-multi-country',
      ownerName: 'Empire Digitals',
      ownerEmail: 'founder@nexora.test',
      companyName: 'Nexora AI',
      targetCustomer: 'recruitment agencies',
      targetRegion: 'South African, Zimbabwean, Nigerian, Zambian, Indian',
      representativeTwinEnabled: true,
      representativeFaceName: 'Emily',
      companyProfileText:
        'Nexora AI automates candidate sourcing, CV screening, outreach, and AI interviews for recruitment teams.',
    });

    const disc = await businessGrowthService.discoverLeadsForCampaign(campaign.id);
    expect(disc.discovered).toHaveLength(1);
    const leadDraft = disc.discovered[0]!.draftBody;
    expect(leadDraft).not.toMatch(/\bDear there\b/i);
    expect(leadDraft).not.toMatch(/\bHi there\b/i);
    expect(leadDraft).toContain('Hi Apex Talent Recruiters Team,');
    expect(leadDraft).not.toContain('South African, Zimbabwean');

    const updated = await businessGrowthService.updateCampaign(campaign.id, {
      ownerName: 'Lameck Ndhlovu',
    });
    expect(updated.ownerName).toBe('Lameck Ndhlovu');

    // updateCampaign automatically refreshes pending lead drafts with the new ownerName
    const refreshedLead = businessGrowthStore.getLead(disc.discovered[0]!.id);
    expect(refreshedLead?.draftBody).toContain('Lameck Ndhlovu');
    expect(refreshedLead?.draftBody).not.toContain('Empire Digitals');

    // Stale pre-fix template with Dear/multi-country/Micky/Empire Digitals auto-rebuilds during lead discovery
    const storedCampaign = businessGrowthStore.getCampaign(campaign.id)!;
    storedCampaign.outreachKit!.emailSequence[0]!.body =
      "Dear {{leadName}},\n\nAs a leading recruiter in the South African, Zimbabwean, Nigerian, Zambian, or Indian market, Empire Digitals offers Nexora AI.\n\nOur overview highlights how to achieve 'One click.'\n\nBest,\nMicky\nEmpire Digitals";
    businessGrowthStore.saveCampaign(storedCampaign);

    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'Jobhustles',
          websiteUrl: 'https://jobhustles.co.za',
          contactEmail: 'hello@jobhustles.co.za',
          emailVerificationStatus: 'VERIFIED',
          location: 'South Africa',
          source: 'local_directory',
        },
      ],
    });

    const staleDisc = await businessGrowthService.discoverLeadsForCampaign(campaign.id);
    expect(staleDisc.discovered).toHaveLength(1);
    const jobhustlesDraft = staleDisc.discovered[0]!.draftBody;
    expect(jobhustlesDraft).toContain('Hi Jobhustles Team,');
    expect(jobhustlesDraft).toContain('South Africa');
    expect(jobhustlesDraft).toContain('Lameck Ndhlovu');
    expect(jobhustlesDraft).not.toMatch(/\bDear Jobhustles Team\b/i);
    expect(jobhustlesDraft).not.toContain('Micky');
    expect(jobhustlesDraft).not.toContain('Empire Digitals');
    expect(jobhustlesDraft).not.toContain('South African, Zimbabwean');
  }, 30000);

  it('extracts individual company leads from directory articles without generalizing emails and keeps Sales Room link single & before signature', async () => {
    expect(
      isListicleOrDirectoryPage(
        'Zimbabwe Company Recruitment Emails',
        'https://exampleblog.co.zw/zimbabwe-company-recruitment-emails',
      ),
    ).toBe(true);
    expect(isListicleOrDirectoryPage('Apex Talent Recruiters', 'https://apextalent.co.za')).toBe(
      false,
    );

    const key = 0x55;
    const rawAddr = 'hello@cvpeopleafrica.com';
    const encodedHex =
      key.toString(16).padStart(2, '0') +
      Array.from(rawAddr)
        .map((ch) => (ch.charCodeAt(0) ^ key).toString(16).padStart(2, '0'))
        .join('');

    const articleHtml = `
      <html><body>
        <h1>Zimbabwe Company Recruitment Emails</h1>
        <table>
          <tr><th>Company</th><th>Recruitment Email</th></tr>
          <tr><td>Kipps Employment Agency</td><td>info@kipps.co.zw</td></tr>
          <tr><td>Lorimak Holdings</td><td><a href="mailto:recruitment@lorimak.co.zw">recruitment@lorimak.co.zw</a></td></tr>
        </table>
        <ul>
          <li><strong>CVPeople Africa</strong> - <a href="/cdn-cgi/l/email-protection" data-cfemail="${encodedHex}">[email protected]</a></li>
          <li>Sunrise Recruiters: sunriserecruiters@gmail.com</li>
          <li>Random unlabelled email randomperson@gmail.com</li>
        </ul>
      </body></html>
    `;

    const extracted = extractDirectoryLeadsFromHtml(
      articleHtml,
      'https://exampleblog.co.zw/zimbabwe-company-recruitment-emails',
      'Zimbabwe',
    );
    expect(extracted.map((e) => ({ companyName: e.companyName, contactEmail: e.contactEmail }))).toEqual([
      { companyName: 'Kipps Employment Agency', contactEmail: 'info@kipps.co.zw' },
      { companyName: 'Lorimak Holdings', contactEmail: 'recruitment@lorimak.co.zw' },
      { companyName: 'CVPeople Africa', contactEmail: 'hello@cvpeopleafrica.com' },
      { companyName: 'Sunrise Recruiters', contactEmail: 'sunriserecruiters@gmail.com' },
    ]);
    expect(extracted.some((e) => /zimbabwe company recruitment emails/i.test(e.companyName))).toBe(false);
    expect(extracted.some((e) => e.contactEmail === 'randomperson@gmail.com')).toBe(false);

    // Ensure Representative AI Twin Step 1 email never appends a duplicate link after Best regards,
    const twinCampaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: 'biz-single-cta-test',
      ownerName: 'Lameck Ndhlovu',
      ownerEmail: 'lameck@nexora.test',
      companyName: 'Nexora AI',
      targetCustomer: 'recruitment agencies',
      targetRegion: 'Zimbabwe',
      representativeTwinEnabled: true,
      representativeFaceName: 'Brooke',
      companyProfileText:
        'Nexora AI automates candidate sourcing, CV screening, outreach, and AI video interviews.',
    });

    const body = twinCampaign.outreachKit!.emailSequence[0]!.body;
    const roomUrl = twinCampaign.salesRoomUrl!;
    const urlOccurrences = body.split(roomUrl).length - 1;
    expect(urlOccurrences).toBe(1);
    const sigIdx = body.indexOf('Best regards,');
    expect(sigIdx).toBeGreaterThan(-1);
    expect(body.indexOf(roomUrl)).toBeLessThan(sigIdx);
  }, 30000);

  it('strips webpage nav prefixes like "Contact Michael Page Africa", fixes brand casing, and gates drafts through the AI email QA evaluator', async () => {
    await setEmailDeliveryConfig('LIVE', 'info@empiredigitals.org', true);

    expect(stripWebPageCompanyPrefixes('Contact Michael Page Africa')).toBe('Michael Page Africa');
    expect(stripWebPageCompanyPrefixes('About Us - Talent Bridge | Home')).toBe('Talent Bridge');
    expect(stripWebPageCompanyPrefixes('Careers at Randstad South Africa')).toBe(
      'Randstad South Africa',
    );
    expect(stripWebPageCompanyPrefixes('Contact Centre Solutions')).toBe(
      'Contact Centre Solutions',
    );

    const campaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: 'biz-qa-test-1',
      ownerName: 'Lameck Ndhlovu',
      ownerEmail: 'lameck@nexora.test',
      companyName: 'Nexora Ai',
      targetCustomer: 'recruitment agencies',
      targetRegion: 'South Africa',
      representativeTwinEnabled: true,
      representativeFaceName: 'Maya',
      outreachMode: 'REVIEW_BEFORE_SEND',
      dailyLimit: 10,
      companyProfileText:
        'Nexora AI provides autonomous recruitment agents to interview candidates and deliver scored transcripts.',
    });

    // 1. Deterministic prefix cleaning & brand casing normalization ("Contact Michael Page Africa" -> "Michael Page Africa", "Nexora Ai" -> "Nexora AI")
    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'Contact Michael Page Africa',
          websiteUrl: 'https://www.michaelpageafrica.com/contact-us',
          contactEmail: 'info@michaelpageafrica.com',
          emailVerificationStatus: 'VERIFIED',
          location: 'South Africa',
          source: 'web_search',
        },
      ],
    });

    const cleanDisc = await businessGrowthService.discoverLeadsForCampaign(campaign.id);
    expect(cleanDisc.discovered).toHaveLength(1);
    const mpLead = cleanDisc.discovered[0]!;
    expect(mpLead.companyName).toBe('Michael Page Africa');
    expect(mpLead.draftBody).toContain('Hi Michael Page Africa Team,');
    expect(mpLead.draftBody).toContain('Nexora AI');
    expect(mpLead.draftBody).not.toContain('Contact Michael Page Africa');
    expect(mpLead.draftBody).not.toContain('Nexora Ai');
    expect(mpLead.qaReviewedAt).toBeTruthy();

    // 2. AI QA evaluator gate: polishes valid leads and rejects non-business junk even in AUTO_SEND mode
    await businessGrowthService.updateCampaign(campaign.id, { outreachMode: 'AUTO_SEND' });
    const sentEmails: Array<{ to: string; subject: string; html: string }> = [];

    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'About Robert Walters Africa',
          websiteUrl: 'https://www.robertwalters.co.za/about',
          contactEmail: 'jobs@robertwalters.co.za',
          emailVerificationStatus: 'VERIFIED',
          location: 'South Africa',
          source: 'web_search',
        },
        {
          companyName: 'Random Spam Aggregator Portal',
          websiteUrl: 'https://randomspamlist.co.za',
          contactEmail: 'editor@randomspamlist.co.za',
          emailVerificationStatus: 'VERIFIED',
          location: 'South Africa',
          source: 'web_search',
        },
      ],
      evaluateEmail: async ({ lead, body }) => {
        if (/Random Spam Aggregator/i.test(lead.companyName)) {
          return {
            approved: false,
            qualityScore: 14,
            rejectReason: 'Not a real B2B recruitment agency',
          };
        }
        return {
          approved: true,
          qualityScore: 95,
          correctedCompanyName: 'Robert Walters Africa',
          polishedSubject: 'Cutting first-round screening time at Robert Walters Africa',
          polishedBody: body.replace(
            'Hi Robert Walters Africa Team,',
            'Hi Robert Walters Africa Team,\n\nI noticed your hiring volume across South Africa.',
          ),
          issuesFixed: ['Polished opening hook for executive tone'],
          };
      },
      sendEmail: async (params) => {
        sentEmails.push({ to: params.to, subject: params.subject, html: params.html });
        return { messageId: `<qa-${sentEmails.length}@nexora.test>` };
      },
    });

    const qaDisc = await businessGrowthService.discoverLeadsForCampaign(campaign.id);
    expect(qaDisc.discovered).toHaveLength(1);
    expect(qaDisc.autoSentCount).toBe(1);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.to).toBe('jobs@robertwalters.co.za');
    expect(sentEmails[0]!.subject).toBe(
      'Cutting first-round screening time at Robert Walters Africa',
    );
    expect(qaDisc.discovered[0]!.qaScore).toBe(95);
    expect(qaDisc.discovered[0]!.qaNotes).toContain('Polished opening hook for executive tone');

    // 3. Pre-send safety net in approveAndSendLeads cleans legacy unreviewed PENDING_REVIEW leads AND fills website contact form
    const filledForms: string[] = [];
    businessGrowthService.setTestHooks({
      sendEmail: async (params) => {
        sentEmails.push({ to: params.to, subject: params.subject, html: params.html });
        return { messageId: `<qa-${sentEmails.length}@nexora.test>` };
      },
      fillWebForm: async ({ lead }) => {
        filledForms.push(lead.websiteUrl || '');
        return {
          targetUrl: lead.websiteUrl || '',
          finalUrlAfterNavigation: 'https://hayesrecruit.co.za/contact-us',
          pageTitle: 'Contact Hayes Recruitment',
          formDetectedOnLiveSite: true,
          registrationCompleted: true,
          fieldsFilled: [
            { fieldLabel: 'Name', selector: 'input[name="name"]', valueFilled: 'Lameck Ndhlovu' },
            { fieldLabel: 'Email', selector: 'input[name="email"]', valueFilled: 'lameck@nexora.test' },
            { fieldLabel: 'Message', selector: 'textarea[name="message"]', valueFilled: 'Pitch' },
          ],
          submitTriggered: true,
          confirmationText: 'Filled 3 real DOM form field(s) and triggered submit',
          screenshotPath: '/tmp/hayes-form.png',
          screenshotFileName: 'hayes-form.png',
          completedAt: new Date().toISOString(),
        };
      },
    });
    await businessGrowthService.updateCampaign(campaign.id, { outreachMode: 'REVIEW_BEFORE_SEND' });
    const legacyLead = businessGrowthStore.saveLead({
      id: 'lead-legacy-contact-prefix',
      campaignId: campaign.id,
      userUid: campaign.userUid,
      receiptId: businessGrowthStore.newReceiptId(),
      companyName: 'Contact Hayes Recruitment',
      websiteUrl: 'https://hayesrecruit.co.za/contact-us',
      contactEmail: 'hello@hayesrecruit.co.za',
      emailVerificationStatus: 'VERIFIED',
      location: 'South Africa',
      source: 'web_search',
      fitScore: 84,
      fitReason: 'Matched recruitment agencies',
      status: 'PENDING_REVIEW',
      sequenceStepSent: 0,
      draftSubject: 'Streamlining screening at Contact Hayes Recruitment',
      draftBody: `Hi Contact Hayes Recruitment Team,\n\nNexora Ai helps agencies automate first-round interviews.\n\nSpeak live with Maya's AI Twin here:\n${campaign.salesRoomUrl}\n\nBest regards,\nLameck Ndhlovu\nNexora Ai`,
      thread: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const approveRes = await businessGrowthService.approveAndSendLeads(campaign.id, {
      leadIds: [legacyLead.id],
    });
    expect(approveRes.sentCount).toBe(1);
    expect(filledForms).toEqual(['https://hayesrecruit.co.za/contact-us']);
    const updatedLegacy = businessGrowthStore.getLead(legacyLead.id)!;
    expect(updatedLegacy.companyName).toBe('Hayes Recruitment');
    expect(updatedLegacy.draftSubject).toBe('Streamlining screening at Hayes Recruitment');
    expect(updatedLegacy.draftBody).toContain('Hi Hayes Recruitment Team,');
    expect(updatedLegacy.draftBody).toContain('Nexora AI');
    expect(updatedLegacy.draftBody).not.toContain('Contact Hayes Recruitment');
    expect(updatedLegacy.draftBody).not.toContain('Nexora Ai');
    expect(updatedLegacy.qaReviewedAt).toBeTruthy();
    expect(updatedLegacy.formProof?.registrationCompleted).toBe(true);
    expect(updatedLegacy.formProof?.fieldsFilledCount).toBe(3);
    expect(businessGrowthStore.getCampaign(campaign.id)?.stats.formsSubmitted).toBe(1);

    // 4. Async discover endpoint prevents HTTP 502 timeouts and resolves generic page titles like "Our team" -> domain name
    const app = await createNexoraApplication({ useInMemoryStores: true });
    businessGrowthService.setTestHooks({
      searchLeads: async () => [
        {
          companyName: 'Our team',
          websiteUrl: 'https://www.roots-of-impact.org/team',
          contactEmail: 'info@roots-of-impact.org',
          emailVerificationStatus: 'VERIFIED',
          location: 'South Africa',
          source: 'web_search',
        },
      ],
    });
    const asyncStart = await app.apiServer.inject({
      method: 'POST',
      url: `/api/v1/grow-business/campaigns/${campaign.id}/discover`,
      payload: { limit: 5, async: true },
    });
    expect(asyncStart.statusCode).toBe(200);
    const startJson = asyncStart.json();
    expect(startJson.async).toBe(true);
    expect(startJson.jobId).toBeTruthy();

    let pollJson: any = null;
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 80));
      const pollRes = await app.apiServer.inject({
        method: 'GET',
        url: `/api/v1/grow-business/campaigns/${campaign.id}/discover/${startJson.jobId}`,
      });
      pollJson = pollRes.json();
      if (pollJson.status === 'DONE') break;
    }
    expect(pollJson?.status).toBe('DONE');
    expect(pollJson?.data?.discovered?.[0]?.companyName).toBe('Roots Of Impact');
  }, 30000);

  it('auto-detects bounces & AUTO_REPLY without flagging them as INTERESTED/SENT, pauses on 550 5.4.6, and filters DFI/fund listicles', async () => {
    await setEmailDeliveryConfig('LIVE', 'info@empiredigitals.org', true);

    expect(isListicleOrDirectoryPage('DFIs in South Africa', 'https://example.co.za/dfis')).toBe(true);
    expect(isListicleOrDirectoryPage('Youth Employment Funds in South Africa', 'https://example.co.za')).toBe(true);

    expect(
      classifyLeadReplyIntent('Undelivered Mail Returned to Sender', '550 5.4.1 Recipient address rejected: user unknown'),
    ).toBe('BOUNCED');
    expect(
      classifyLeadReplyIntent(
        'Automatic reply: Thank you for contacting Sabinet',
        'Thank you for contacting us. We have received your enquiry (Ticket #4821).',
      ),
    ).toBe('AUTO_REPLY');

    const campaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: 'biz-bounce-test-1',
      ownerName: 'Lameck Ndhlovu',
      ownerEmail: 'lameck@nexora.test',
      companyName: 'Nexora AI',
      targetCustomer: 'youth employment funds',
      targetRegion: 'South Africa',
      companyProfileText: 'Nexora AI helps youth apply for jobs at scale.',
    });

    const leadBounced = businessGrowthStore.saveLead({
      id: 'lead-bounced-1',
      campaignId: campaign.id,
      userUid: campaign.userUid,
      receiptId: 'BIZ-BOUNCE1',
      companyName: 'Broken Mail Org',
      websiteUrl: 'https://brokenmail.co.za',
      source: 'MANUAL',
      contactEmail: 'deadbox@brokenmail.co.za',
      status: 'SENT',
      sequenceStepSent: 1,
      fitScore: 80,
      fitReason: 'Matched',
      draftSubject: 'Hello',
      draftBody: 'Hello',
      thread: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const leadAuto = businessGrowthStore.saveLead({
      id: 'lead-autoreply-1',
      campaignId: campaign.id,
      userUid: campaign.userUid,
      receiptId: 'BIZ-AUTOREPLY1',
      companyName: 'Sabinet',
      websiteUrl: 'https://sabinet.co.za',
      source: 'MANUAL',
      contactEmail: 'info@sabinet.co.za',
      status: 'SENT',
      sequenceStepSent: 1,
      fitScore: 85,
      fitReason: 'Matched',
      draftSubject: 'Hello Sabinet',
      draftBody: 'Hello Sabinet',
      thread: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    businessGrowthStore.recomputeCampaignStats(campaign.id);
    expect(businessGrowthStore.getCampaign(campaign.id)!.stats.emailsSent).toBe(2);

    businessGrowthService.setTestHooks({
      pollImap: async () => [
        {
          id: 'imap-bounce-1',
          direction: 'INBOUND',
          from: 'MAILER-DAEMON@zoho.com',
          to: 'mrdocs@empiredigitals.org',
          subject: 'Undelivered Mail Returned to Sender',
          body: 'Diagnostic-Code: smtp; 550 5.1.1 <deadbox@brokenmail.co.za> User unknown',
          receivedAt: new Date().toISOString(),
          isInterview: false,
          messageId: '<dsn-1@zoho.com>',
        },
        {
          id: 'imap-auto-1',
          receiptId: 'BIZ-AUTOREPLY1',
          direction: 'INBOUND',
          from: 'Sabinet Support <info@sabinet.co.za>',
          to: 'mrdocs@empiredigitals.org',
          subject: 'Automatic reply: Thank you for contacting Sabinet',
          body: 'Thank you for contacting Sabinet. We have received your enquiry and will respond shortly. Ticket #9921.',
          receivedAt: new Date().toISOString(),
          isInterview: false,
          messageId: '<auto-sabinet-1@sabinet.co.za>',
        },
      ],
    });

    await businessGrowthService.pollInboxAndAutoReply(campaign.id);

    const updatedBounced = businessGrowthStore.getLead(leadBounced.id)!;
    const updatedAuto = businessGrowthStore.getLead(leadAuto.id)!;
    expect(updatedBounced.status).toBe('BOUNCED');
    expect(verifiedContactsStore.isBlacklisted('deadbox@brokenmail.co.za')).toBe(true);
    expect(updatedAuto.status).toBe('SENT');
    expect(updatedAuto.pendingReplyDraft).toBeUndefined();
    expect(updatedAuto.thread[0]?.intent).toBe('AUTO_REPLY');

    const stats = businessGrowthStore.getCampaign(campaign.id)!.stats;
    expect(stats.emailsSent).toBe(1);
    expect(stats.interestedLeads).toBe(0);

    // Circuit-breaker test on 550 5.4.6
    const p1 = businessGrowthStore.saveLead({
      id: 'lead-cb-1',
      campaignId: campaign.id,
      userUid: campaign.userUid,
      receiptId: 'BIZ-CB1',
      companyName: 'Tshikululu',
      websiteUrl: 'https://tshikululu.org.za',
      source: 'MANUAL',
      contactEmail: 'info@tshikululu.org.za',
      status: 'PENDING_REVIEW',
      sequenceStepSent: 0,
      fitScore: 88,
      fitReason: 'Matched',
      draftSubject: 'Partnering with Tshikululu',
      draftBody: `Hi Tshikululu Team,\n\nNexora AI helps South African youth apply for jobs at scale.\n\nBest regards,\nLameck Ndhlovu\nNexora AI`,
      qaReviewedAt: new Date().toISOString(),
      thread: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const p2 = businessGrowthStore.saveLead({
      id: 'lead-cb-2',
      campaignId: campaign.id,
      userUid: campaign.userUid,
      receiptId: 'BIZ-CB2',
      companyName: 'JobsBoost',
      websiteUrl: 'https://jobsboost.org.za',
      source: 'MANUAL',
      contactEmail: 'hello@jobsboost.org.za',
      status: 'PENDING_REVIEW',
      sequenceStepSent: 0,
      fitScore: 88,
      fitReason: 'Matched',
      draftSubject: 'Partnering with JobsBoost',
      draftBody: `Hi JobsBoost Team,\n\nNexora AI helps South African youth apply for jobs at scale.\n\nBest regards,\nLameck Ndhlovu\nNexora AI`,
      qaReviewedAt: new Date().toISOString(),
      thread: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    let sendCalls = 0;
    businessGrowthService.setTestHooks({
      sendEmail: async () => {
        sendCalls += 1;
        throw new Error('Message failed: 550 5.4.6 Unusual sending activity detected. Please try after sometime.');
      },
    });
    const cbRes = await businessGrowthService.approveAndSendLeads(campaign.id, {
      leadIds: [p1.id, p2.id],
    });
    expect(sendCalls).toBe(1);
    expect(cbRes.sentCount).toBe(0);
    expect(cbRes.errors).toHaveLength(1);
    expect(cbRes.errors[0]).toContain('550 5.4.6');
    expect(businessGrowthStore.getLead(p1.id)!.status).toBe('PENDING_REVIEW');
    expect(businessGrowthStore.getLead(p2.id)!.status).toBe('PENDING_REVIEW');
  }, 30000);

  it('automatically refunds user wallet credits for bounced Grow Business emails (idempotently)', async () => {
    await setEmailDeliveryConfig('LIVE', 'info@empiredigitals.org', true);
    const app = await createNexoraApplication({ useInMemoryStores: true });
    businessGrowthService.bindServices({ repository: app.repository });
    const uid = `biz-refund-user-${Date.now()}`;
    const receiptId = `BIZ-REF-${Date.now()}`;

    await app.repository.addWalletCredits(uid, 500, `seed-${uid}`, uid);
    const beforeWallet = await app.repository.getCustomerWallet(uid, uid);

    const campaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: uid,
      ownerName: 'Lameck Ndhlovu',
      ownerEmail: 'lameck@nexora.test',
      companyName: 'Nexora AI',
      targetCustomer: 'youth employment funds',
      targetRegion: 'South Africa',
      companyProfileText: 'Nexora AI helps youth apply for jobs at scale.',
    });

    const lead = businessGrowthStore.saveLead({
      id: 'lead-refund-bounce-1',
      campaignId: campaign.id,
      userUid: uid,
      receiptId,
      companyName: 'Bounced Fund',
      websiteUrl: 'https://bouncedfund.org.za',
      source: 'MANUAL',
      contactEmail: 'dead@bouncedfund.org.za',
      status: 'SENT',
      sequenceStepSent: 1,
      fitScore: 80,
      fitReason: 'Matched',
      draftSubject: 'Hello',
      draftBody: 'Hello',
      thread: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    businessGrowthService.setTestHooks({
      pollImap: async () => [
        {
          id: 'imap-bounce-refund-1',
          direction: 'INBOUND',
          from: 'MAILER-DAEMON@zoho.com',
          to: 'mrdocs@empiredigitals.org',
          subject: 'Undelivered Mail Returned to Sender',
          body: '550 5.1.1 <dead@bouncedfund.org.za> User unknown',
          receivedAt: new Date().toISOString(),
          isInterview: false,
          messageId: '<dsn-refund-1@zoho.com>',
        },
      ],
    });

    const poll1 = await businessGrowthService.pollInboxAndAutoReply(campaign.id);
    expect(poll1.bouncedCount).toBe(1);
    expect(poll1.refundedCount).toBe(1);
    expect(poll1.refundedCents).toBeGreaterThan(0);

    const afterWallet = await app.repository.getCustomerWallet(uid, uid);
    expect(afterWallet.balanceCents).toBe(beforeWallet.balanceCents + poll1.refundedCents);

    const refundedLead = businessGrowthStore.getLead(lead.id)!;
    expect(refundedLead.status).toBe('BOUNCED');
    expect(refundedLead.bounceRefundedAt).toBeTruthy();
    expect(refundedLead.bounceRefundedCents).toBe(poll1.refundedCents);

    // Second poll MUST NOT double-refund
    const poll2 = await businessGrowthService.pollInboxAndAutoReply(campaign.id);
    expect(poll2.refundedCount).toBe(0);
    const walletAfterSecondPoll = await app.repository.getCustomerWallet(uid, uid);
    expect(walletAfterSecondPoll.balanceCents).toBe(afterWallet.balanceCents);

    // Referral bonus & self-advertising social post generator
    const uniqueSuffix = Date.now();
    const referrerUid = `ref-user-1-${uniqueSuffix}`;
    const referredUid = `ref-user-2-${uniqueSuffix}`;
    await app.repository.addWalletCredits(referrerUid, 200, `seed-referrer-${uniqueSuffix}`, referrerUid);
    await app.repository.addWalletCredits(referredUid, 200, `seed-referred-${uniqueSuffix}`, referredUid);

    const selfClaim = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/referrals/claim',
      payload: { userUid: referrerUid, referrerUid },
    });
    expect(selfClaim.json().data.claimed).toBe(false);

    const validClaim = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/referrals/claim',
      payload: { userUid: referredUid, referrerUid },
    });
    expect(validClaim.json().data.claimed).toBe(true);
    expect(validClaim.json().data.wallet.balanceCents).toBe(800);

    // Idempotent duplicate claim fails cleanly
    const dupClaim = await app.apiServer.inject({
      method: 'POST',
      url: '/api/v1/referrals/claim',
      payload: { userUid: referredUid, referrerUid },
    });
    expect(dupClaim.json().data.claimed).toBe(false);
    expect(dupClaim.json().data.alreadyClaimed).toBe(true);

    const refSummary = await app.apiServer.inject({
      method: 'GET',
      url: `/api/v1/referrals/summary?userUid=${referrerUid}`,
    });
    expect(refSummary.json().data.referralCount).toBe(1);
    expect(refSummary.json().data.totalEarnedCents).toBe(100);
    expect(refSummary.json().data.referralLink).toContain(`ref=${referrerUid}`);

    const socialRes = await app.apiServer.inject({
      method: 'POST',
      url: `/api/v1/grow-business/campaigns/${campaign.id}/social-posts`,
      payload: {},
    });
    expect(socialRes.statusCode).toBe(200);
    const socialData = socialRes.json().data;
    expect(socialData.linkedin).toContain('Nexora AI');
    expect(socialData.whatsapp).toContain('Nexora AI');
  }, 30000);

  it('edits campaign context, regenerates content, and adds manual emails with company/greeting inference', async () => {
    expect(deriveCompanyNameFromEmailDomain('info@empirelabs.digital')).toBe('Empire Labs');
    expect(deriveContactNameFromEmailLocal('info@empirelabs.digital')).toBeUndefined();
    expect(deriveCompanyNameFromEmailDomain('sarah.moyo@acme.co.za')).toBe('Acme');
    expect(deriveContactNameFromEmailLocal('sarah.moyo@acme.co.za')).toBe('Sarah Moyo');

    const reachSpy = vi
      .spyOn(emailVerifier, 'verifyEmailMailboxReachable')
      .mockImplementation(async (email: string) => {
        if (email.endsWith('.invalid')) {
          return { reachable: false, definitive: true, reason: 'no_mx_record' };
        }
        return {
          reachable: true,
          definitive: false,
          reason: 'smtp_probe_disabled_mx_ok',
          mxHost: 'mx.example.com',
        };
      });

    try {
      const app = await createNexoraApplication({ useInMemoryStores: true });
      businessGrowthService.bindServices({ repository: app.repository });

      const campaign = await businessGrowthService.createCampaignAndBuildKit({
        userUid: `user-manual-${Date.now()}`,
        ownerName: 'Lameck Ndhlovu',
        ownerEmail: 'lameck@nexora.ai',
        companyName: 'Nexora AI',
        companyProfileText: 'Autonomous AI workforce for recruitment teams.',
        targetCustomer: 'Recruitment agencies',
        targetRegion: 'South Africa',
        outreachMode: 'REVIEW_BEFORE_SEND',
      });

      const patchRes = await app.apiServer.inject({
        method: 'PATCH',
        url: `/api/v1/grow-business/campaigns/${campaign.id}`,
        payload: {
          appendContext: 'Now offering a 14-day Youth Employment Pilot with zero setup fees.',
          regenerateKit: true,
        },
      });
      expect(patchRes.statusCode).toBe(200);
      const updatedCampaign = patchRes.json().data;
      expect(updatedCampaign.companyKnowledgeText).toContain('14-day Youth Employment Pilot');
      expect(updatedCampaign.outreachKit?.emailSequence?.length).toBe(3);

      const manualRes = await app.apiServer.inject({
        method: 'POST',
        url: `/api/v1/grow-business/campaigns/${campaign.id}/leads/manual`,
        payload: {
          rawEmails:
            'info@empirelabs.digital\nSarah Moyo <sarah.moyo@acme.co.za>\nbad@no-mx.invalid',
        },
      });
      expect(manualRes.statusCode).toBe(200);
      const manualData = manualRes.json().data;
      expect(manualData.added).toHaveLength(2);
      expect(manualData.invalidEmails).toEqual([
        { email: 'bad@no-mx.invalid', reason: 'no_mx_record' },
      ]);

      const empireLead = manualData.added.find(
        (l: any) => l.contactEmail === 'info@empirelabs.digital',
      );
      expect(empireLead).toBeDefined();
      expect(empireLead.companyName).toBe('Empire Labs');
      expect(empireLead.draftBody).toContain('Hi Empire Labs Team,');

      const sarahLead = manualData.added.find(
        (l: any) => l.contactEmail === 'sarah.moyo@acme.co.za',
      );
      expect(sarahLead).toBeDefined();
      expect(sarahLead.companyName).toBe('Acme');
      expect(sarahLead.draftBody).toContain('Hi Sarah Moyo,');

      // Duplicate manual email is skipped cleanly
      const dupRes = await app.apiServer.inject({
        method: 'POST',
        url: `/api/v1/grow-business/campaigns/${campaign.id}/leads/manual`,
        payload: { rawEmails: 'info@empirelabs.digital' },
      });
      expect(dupRes.statusCode).toBe(200);
      expect(dupRes.json().data.added).toHaveLength(0);
      expect(dupRes.json().data.skippedDuplicates).toContain('info@empirelabs.digital');
    } finally {
      reachSpy.mockRestore();
    }
  }, 30000);
});
