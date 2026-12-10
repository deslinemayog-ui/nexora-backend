import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearMxCacheForTest,
  discoverRelevantSubpageUrls,
  extractEmailCandidatesWithContext,
  hasValidMailDomain,
  isPreFilterValidEmail,
  mergeEmailCandidates,
  resetMailboxProbeCacheForTests,
  verifyEmailMailboxReachable,
  verifyRecipientEmailsWithAI,
  type EmailVerificationTarget,
  type MxResolverFn,
} from '../src/tools/email-verifier.service';
import {
  detectPortalOnlyAutoReply,
  extractFailedRecipientFromBounce,
  imapMonitorService,
} from '../src/tools/imap-monitor.service';
import { looksLikeSpaShell } from '../src/tools/spa-renderer.service';
import { parseLinkedInGuestCards } from '../src/tools/job-search-api.service';
import {
  CAREER_LAUNCHER_ATTRIBUTION,
  verifiedContactsStore,
} from '../src/tools/verified-contacts.store';

describe('AI Email Verification Pipeline (Context Extractor, MX Check & AI Gatekeeper)', () => {
  beforeEach(() => {
    clearMxCacheForTest();
    verifiedContactsStore.resetForTest(false);
  });

  it('extracts candidate emails with surrounding HTML context while stripping scripts and hard-blocked prefixes', () => {
    const html = `
      <html>
        <head>
          <title>Acme Engineering Careers</title>
          <script>/* author: dev@jslibrary.io */ var x = "script@ignored.com";</script>
        </head>
        <body>
          <section>
            <h2>Join Our Engineering Team</h2>
            <p>Send your CV and portfolio to <a href="mailto:talent@acme-eng.co.za?subject=Application">Apply Here</a> for software roles.</p>
          </section>
          <section>
            <p>For POPIA or GDPR requests contact privacyofficer@randstad.com or dpo@acme-eng.co.za.</p>
            <p>General queries: info&#64;acme-eng.co.za</p>
          </section>
          <footer>
            <p>Website designed by <a href="mailto:studio@pixelcraft.co.za">PixelCraft Web Agency</a></p>
            <img src="banner@2x.png" />
          </footer>
        </body>
      </html>
    `;

    const candidates = extractEmailCandidatesWithContext(html, {
      sourceUrl: 'https://acme-eng.co.za/careers',
    });
    const emails = candidates.map((c) => c.email);

    expect(emails).toContain('talent@acme-eng.co.za');
    expect(emails).toContain('info@acme-eng.co.za');
    expect(emails).toContain('studio@pixelcraft.co.za');

    // Script emails, asset filenames, and hard-blocked privacy/DPO prefixes must never survive
    expect(emails).not.toContain('dev@jslibrary.io');
    expect(emails).not.toContain('script@ignored.com');
    expect(emails).not.toContain('privacyofficer@randstad.com');
    expect(emails).not.toContain('dpo@acme-eng.co.za');

    const talent = candidates.find((c) => c.email === 'talent@acme-eng.co.za')!;
    expect(talent.isMailto).toBe(true);
    expect(talent.pageTitle).toBe('Acme Engineering Careers');
    expect(talent.contextSnippet).toMatch(/Send your CV/i);

    const footerAgency = candidates.find((c) => c.email === 'studio@pixelcraft.co.za')!;
    expect(footerAgency.contextSnippet).toMatch(/Website designed by/i);
  });

  it('merges multi-page candidates prioritizing careers/admissions pages over homepage footer', () => {
    const home = [
      {
        email: 'careers@northstar.co.za',
        sourceUrl: 'https://northstar.co.za',
        isMailto: false,
        contextSnippet: 'Footer contact careers@northstar.co.za',
      },
      {
        email: 'design@webagency.co.za',
        sourceUrl: 'https://northstar.co.za',
        isMailto: false,
        contextSnippet: 'Built by WebAgency design@webagency.co.za',
      },
    ];
    const careers = [
      {
        email: 'careers@northstar.co.za',
        sourceUrl: 'https://northstar.co.za/careers',
        isMailto: true,
        contextSnippet: 'We are hiring developers — email your CV to careers@northstar.co.za',
      },
    ];

    const merged = mergeEmailCandidates(home, careers);
    expect(merged[0]?.email).toBe('careers@northstar.co.za');
    expect(merged[0]?.sourceUrl).toBe('https://northstar.co.za/careers');
    expect(merged[0]?.isMailto).toBe(true);
    expect(merged[0]?.contextSnippet).toMatch(/hiring developers/i);
  });

  it('discovers relevant same-origin subpages from homepage HTML per outreach purpose', () => {
    const homeHtml = `
      <nav>
        <a href="/about/vacancies">Open Vacancies</a>
        <a href="/privacy-policy">Privacy</a>
        <a href="/contact-us">Contact Us</a>
        <a href="https://external-site.com/careers">External</a>
        <a href="/brochure.pdf">Brochure</a>
        <a href="/scholarships-funding">Scholarships & Bursaries</a>
      </nav>
    `;

    const jobLinks = discoverRelevantSubpageUrls(homeHtml, 'https://acme.co.za', 'JOB', [
      'https://acme.co.za/careers',
    ]);
    expect(jobLinks).toContain('https://acme.co.za/about/vacancies');
    expect(jobLinks).toContain('https://acme.co.za/contact-us');
    expect(jobLinks.some((u) => u.includes('privacy'))).toBe(false);
    expect(jobLinks.some((u) => u.includes('external-site'))).toBe(false);
    expect(jobLinks.some((u) => u.includes('.pdf'))).toBe(false);

    const schLinks = discoverRelevantSubpageUrls(homeHtml, 'https://uni.ac.za', 'SCHOLARSHIP', []);
    expect(schLinks[0]).toBe('https://uni.ac.za/scholarships-funding');
  });

  it('validates DNS MX records accurately and blocks fake/placeholder/null-MX domains', async () => {
    const mockResolver: MxResolverFn = async (domain) => {
      if (domain === 'real-employer.co.za') {
        return [{ exchange: 'mx1.real-employer.co.za', priority: 10 }];
      }
      if (domain === 'null-mx.example.org') {
        return [{ exchange: '.', priority: 0 }];
      }
      if (domain === 'no-mail.invalid') {
        const err: any = new Error('NXDOMAIN');
        err.code = 'ENOTFOUND';
        throw err;
      }
      if (domain === 'slow-dns.co.za') {
        const err: any = new Error('Timeout');
        err.code = 'ETIMEOUT';
        throw err;
      }
      return [];
    };

    expect((await hasValidMailDomain('careers@real-employer.co.za', { resolver: mockResolver, skipCache: true })).valid).toBe(true);
    expect((await hasValidMailDomain('info@no-mail.invalid', { resolver: mockResolver, skipCache: true })).valid).toBe(false);
    expect((await hasValidMailDomain('info@null-mx.example.org', { resolver: mockResolver, skipCache: true })).valid).toBe(false);
    expect((await hasValidMailDomain('careers@slow-dns.co.za', { resolver: mockResolver, skipCache: true })).valid).toBe(true);

    // Hard-blocked fake placeholder domains must fail even before DNS
    expect(isPreFilterValidEmail('talent-acquisition@verified-tech-partner.io')).toBe(false);
    expect(isPreFilterValidEmail('hiring@fintech-scaleup.co.uk')).toBe(false);
    expect(isPreFilterValidEmail('careers@relocate-employer.com')).toBe(false);
  });

  it('uses the AI gatekeeper to pick the best hiring inbox, reject wrong departments/footer agencies, and block hallucinated or low-confidence AI replies', async () => {
    const targets: EmailVerificationTarget[] = [
      {
        id: 't-pick-best',
        organizationName: 'Horizon Engineering',
        websiteUrl: 'https://horizon-eng.co.za',
        targetRoleOrTopic: 'Senior Software Developer',
        purpose: 'JOB',
        candidates: [
          {
            email: 'studio@webdesign.co.za',
            sourceUrl: 'https://horizon-eng.co.za',
            contextSnippet: 'Website crafted by WebDesign Studio studio@webdesign.co.za',
          },
          {
            email: 'recruitment@horizon-eng.co.za',
            sourceUrl: 'https://horizon-eng.co.za/careers',
            isMailto: true,
            contextSnippet: 'Open roles: send your CV to recruitment@horizon-eng.co.za',
          },
        ],
      },
      {
        id: 't-reject-wrong-dept',
        organizationName: 'MegaBank Holdings',
        websiteUrl: 'https://megabank.co.za',
        targetRoleOrTopic: 'Senior Software Developer',
        purpose: 'JOB',
        candidates: [
          {
            email: 'branchdesk@megabank.co.za',
            sourceUrl: 'https://megabank.co.za/contact',
            contextSnippet: 'For cheque account queries and branch appointments email branchdesk@megabank.co.za',
          },
        ],
      },
      {
        id: 't-hallucination-guard',
        organizationName: 'Ghost Corp',
        websiteUrl: 'https://ghostcorp.io',
        targetRoleOrTopic: 'Backend Developer',
        purpose: 'JOB',
        candidates: [
          {
            email: 'editorial@ghostcorp.io',
            sourceUrl: 'https://ghostcorp.io/blog',
            contextSnippet: 'Contact the blog editor at editorial@ghostcorp.io',
          },
        ],
      },
      {
        id: 't-low-confidence',
        organizationName: 'Uncertain Co',
        websiteUrl: 'https://uncertain.co.za',
        targetRoleOrTopic: 'Developer',
        purpose: 'JOB',
        candidates: [
          {
            email: 'general@uncertain.co.za',
            sourceUrl: 'https://uncertain.co.za',
            contextSnippet: 'General mailbox general@uncertain.co.za',
          },
        ],
      },
    ];

    let capturedPrompt = '';
    const mockAiRunner = async (prompt: string) => {
      capturedPrompt = prompt;
      return {
        decisions: [
          {
            id: 't-pick-best',
            approved: true,
            selectedEmail: 'recruitment@horizon-eng.co.za',
            confidence: 96,
            recipientType: 'DEDICATED_TEAM',
            reason: 'Dedicated recruitment email listed on /careers for CV submissions.',
          },
          {
            id: 't-reject-wrong-dept',
            approved: false,
            selectedEmail: null,
            confidence: 15,
            recipientType: 'REJECTED',
            reason: 'Customer branch inquiry mailbox at a major bank, not HR or recruitment.',
          },
          {
            id: 't-hallucination-guard',
            approved: true,
            // Hallucinated email NOT in candidates — must be rejected by code guard!
            selectedEmail: 'careers@ghostcorp.io',
            confidence: 92,
            recipientType: 'DEDICATED_TEAM',
            reason: 'Guessed careers email',
          },
          {
            id: 't-low-confidence',
            approved: true,
            selectedEmail: 'general@uncertain.co.za',
            confidence: 52,
            recipientType: 'GENERAL_SMB_INBOX',
            reason: 'Unclear whether this inbox handles hiring.',
          },
        ],
      };
    };

    const decisions = await verifyRecipientEmailsWithAI(targets, {
      aiRunner: mockAiRunner,
      skipMxCheck: true,
    });

    expect(capturedPrompt).toContain('JOB APPLICATION');
    expect(capturedPrompt).toContain('Website crafted by WebDesign Studio');

    const best = decisions.get('t-pick-best')!;
    expect(best.approved).toBe(true);
    expect(best.selectedEmail).toBe('recruitment@horizon-eng.co.za');
    expect(best.confidence).toBe(96);
    expect(best.verifiedBy).toBe('AI');

    const wrongDept = decisions.get('t-reject-wrong-dept')!;
    expect(wrongDept.approved).toBe(false);
    expect(wrongDept.selectedEmail).toBeUndefined();

    const hallucinated = decisions.get('t-hallucination-guard')!;
    expect(hallucinated.approved).toBe(false);
    expect(hallucinated.reason).toMatch(/not found in scraped candidates/i);

    const lowConf = decisions.get('t-low-confidence')!;
    expect(lowConf.approved).toBe(false);
    expect(lowConf.reason).toMatch(/below threshold/i);
  });

  it('applies strict conservative fallback when AI is unavailable (rejects mismatched agency/random prefixes/negative context)', async () => {
    const targets: EmailVerificationTarget[] = [
      {
        id: 'fb-valid-careers',
        organizationName: 'Apex Software',
        websiteUrl: 'https://www.apexsoftware.co.za',
        purpose: 'JOB',
        candidates: [
          {
            email: 'careers@apexsoftware.co.za',
            sourceUrl: 'https://www.apexsoftware.co.za/careers',
            contextSnippet: 'Email your resume to careers@apexsoftware.co.za',
          },
        ],
      },
      {
        id: 'fb-reject-random-exec',
        organizationName: 'Apex Software',
        websiteUrl: 'https://www.apexsoftware.co.za',
        purpose: 'JOB',
        candidates: [
          {
            email: 'cfo@apexsoftware.co.za',
            sourceUrl: 'https://www.apexsoftware.co.za/leadership',
            contextSnippet: 'Chief Financial Officer cfo@apexsoftware.co.za',
          },
        ],
      },
      {
        id: 'fb-reject-footer-agency',
        organizationName: 'Apex Software',
        websiteUrl: 'https://www.apexsoftware.co.za',
        purpose: 'JOB',
        candidates: [
          {
            email: 'info@pixelstudio.co.za',
            sourceUrl: 'https://www.apexsoftware.co.za',
            contextSnippet: 'Website designed by PixelStudio info@pixelstudio.co.za',
          },
        ],
      },
      {
        id: 'fb-reject-do-not-send-cv',
        organizationName: 'Apex Software',
        websiteUrl: 'https://www.apexsoftware.co.za',
        purpose: 'JOB',
        candidates: [
          {
            email: 'info@apexsoftware.co.za',
            sourceUrl: 'https://www.apexsoftware.co.za/contact',
            contextSnippet: 'Please do not send CVs to info@apexsoftware.co.za — use our portal.',
          },
        ],
      },
      {
        id: 'fb-scholarship-reject-hr',
        organizationName: 'Cape University',
        websiteUrl: 'https://www.capeuni.ac.za',
        purpose: 'SCHOLARSHIP',
        candidates: [
          {
            email: 'hr@capeuni.ac.za',
            sourceUrl: 'https://www.capeuni.ac.za/hr',
            contextSnippet: 'University staff HR queries hr@capeuni.ac.za',
          },
        ],
      },
      {
        id: 'fb-scholarship-approve-admissions',
        organizationName: 'Cape University',
        websiteUrl: 'https://www.capeuni.ac.za',
        purpose: 'SCHOLARSHIP',
        candidates: [
          {
            email: 'scholarships@capeuni.ac.za',
            sourceUrl: 'https://www.capeuni.ac.za/scholarships',
            contextSnippet: 'Postgraduate bursaries and funding: scholarships@capeuni.ac.za',
          },
        ],
      },
    ];

    const decisions = await verifyRecipientEmailsWithAI(targets, {
      aiRunner: async () => null, // Simulate AI temporarily unavailable
      skipMxCheck: true,
    });

    expect(decisions.get('fb-valid-careers')?.approved).toBe(true);
    expect(decisions.get('fb-valid-careers')?.selectedEmail).toBe('careers@apexsoftware.co.za');
    expect(decisions.get('fb-valid-careers')?.verifiedBy).toBe('CONSERVATIVE_FALLBACK');

    expect(decisions.get('fb-reject-random-exec')?.approved).toBe(false);
    expect(decisions.get('fb-reject-footer-agency')?.approved).toBe(false);
    expect(decisions.get('fb-reject-do-not-send-cv')?.approved).toBe(false);
    expect(decisions.get('fb-scholarship-reject-hr')?.approved).toBe(false);

    expect(decisions.get('fb-scholarship-approve-admissions')?.approved).toBe(true);
    expect(decisions.get('fb-scholarship-approve-admissions')?.selectedEmail).toBe('scholarships@capeuni.ac.za');
  });

  it('blocks enterprise /careers accommodation, accessibility, and Workday system email traps', () => {
    expect(isPreFilterValidEmail('accessiblecareers@splunk.com')).toBe(false);
    expect(isPreFilterValidEmail('accommodations@enterprise.com')).toBe(false);
    expect(isPreFilterValidEmail('accessibility@baesystems.com')).toBe(false);
    expect(isPreFilterValidEmail('ngc@myworkday.com')).toBe(false);
    expect(isPreFilterValidEmail('recrutement@clever-age.com')).toBe(true);
    expect(isPreFilterValidEmail('karriere@bluesource.at')).toBe(true);
  });

  it('loads vetted careerLauncher ODC-BY seed with attribution and enforces country & tech-role isolation', () => {
    verifiedContactsStore.resetForTest(true);
    const stats = verifiedContactsStore.getStats();
    expect(stats.seedActive).toBeGreaterThan(200);
    expect(CAREER_LAUNCHER_ATTRIBUTION).toContain('ODC-BY');

    // Global tech candidate gets instant verified hiring contacts
    const globalTech = verifiedContactsStore.findMatchingVerifiedContacts({
      purpose: 'JOB',
      role: 'Software Engineer',
      skills: ['TypeScript', 'Cloud', 'AI'],
      targetCountry: 'Global',
      isTechRole: true,
      limit: 10,
    });
    expect(globalTech.length).toBe(10);
    expect(globalTech.every((c) => isPreFilterValidEmail(c.email))).toBe(true);

    // Non-tech candidate NEVER gets careerLauncher tech seed companies
    const nonTech = verifiedContactsStore.findMatchingVerifiedContacts({
      purpose: 'JOB',
      role: 'Automotive Mechanic',
      targetCountry: 'Global',
      isTechRole: false,
      limit: 10,
    });
    expect(nonTech.length).toBe(0);

    // South Africa candidate does NOT get US/Global-only seed rows unless South Africa records exist
    const saBefore = verifiedContactsStore.findMatchingVerifiedContacts({
      purpose: 'JOB',
      role: 'Software Engineer',
      targetCountry: 'South Africa',
      isTechRole: true,
      limit: 10,
    });
    expect(saBefore.every((c) => c.country.toLowerCase().includes('south africa'))).toBe(true);
  });

  it('auto-saves high-confidence AI-verified contacts and permanently enforces blacklist overrides', async () => {
    const decisions = await verifyRecipientEmailsWithAI(
      [
        {
          id: 'save-1',
          organizationName: 'Sandton Fintech Labs',
          websiteUrl: 'https://sandtonfintech.co.za',
          targetRoleOrTopic: 'Senior React Developer',
          country: 'South Africa',
          purpose: 'JOB',
          candidates: [
            {
              email: 'talent@sandtonfintech.co.za',
              sourceUrl: 'https://sandtonfintech.co.za/careers',
              isMailto: true,
              contextSnippet: 'Send your CV to talent@sandtonfintech.co.za',
            },
          ],
        },
      ],
      {
        skipMxCheck: true,
        aiRunner: async () => ({
          decisions: [
            {
              id: 'save-1',
              approved: true,
              selectedEmail: 'talent@sandtonfintech.co.za',
              confidence: 94,
              recipientType: 'DEDICATED_TEAM',
              reason: 'Dedicated talent inbox on careers page',
            },
          ],
        }),
      },
    );

    expect(decisions.get('save-1')?.approved).toBe(true);

    // Now instantly retrievable for South Africa React queries
    const instantMatches = verifiedContactsStore.findMatchingVerifiedContacts({
      purpose: 'JOB',
      role: 'React Developer',
      targetCountry: 'South Africa',
      isTechRole: true,
      limit: 5,
    });
    expect(instantMatches.some((c) => c.email === 'talent@sandtonfintech.co.za')).toBe(true);

    // Blacklist it -> immediately blocked by Layer 1 pre-filter and cannot be resurrected!
    verifiedContactsStore.blacklistEmail('talent@sandtonfintech.co.za', '550 5.1.1 User unknown');
    expect(verifiedContactsStore.isBlacklisted('talent@sandtonfintech.co.za')).toBe(true);
    expect(isPreFilterValidEmail('talent@sandtonfintech.co.za')).toBe(false);

    verifiedContactsStore.recordVerifiedContact({
      email: 'talent@sandtonfintech.co.za',
      organizationName: 'Sandton Fintech Labs',
      purpose: 'JOB',
      country: 'South Africa',
      recipientType: 'DEDICATED_TEAM',
      confidence: 95,
      reason: 'Re-attempted verification',
    });
    expect(verifiedContactsStore.isBlacklisted('talent@sandtonfintech.co.za')).toBe(true);

    // Internal / test addresses must NEVER be blacklisted
    expect(verifiedContactsStore.blacklistEmail('info@empiredigitals.org', 'test')).toBeNull();
    expect(verifiedContactsStore.isBlacklisted('info@empiredigitals.org')).toBe(false);
  });

  it('detects IMAP bounces & portal-only auto-replies and auto-blacklists bad recipients', () => {
    const dsnRaw = [
      'From: Mail Delivery Subsystem <mailer-daemon@zoho.com>',
      'Subject: Delivery Status Notification (Failure)',
      '',
      'Final-Recipient: rfc822; oldcareers@deadcompany.co.za',
      'Action: failed',
      'Status: 5.1.1',
    ].join('\r\n');

    expect(extractFailedRecipientFromBounce({ rawSource: dsnRaw })).toBe('oldcareers@deadcompany.co.za');

    const portalReply = detectPortalOnlyAutoReply({
      subject: 'Auto-Reply: Thank you for contacting Acme',
      body: 'We do not accept applications by email. Please apply online at https://acme.com/careers.',
      fromAddress: 'careers@acme.com',
    });
    expect(portalReply.isPortalOnly).toBe(true);

    const realInterview = detectPortalOnlyAutoReply({
      subject: 'Interview Invitation — Senior Engineer',
      body: 'Hi Lameck, we loved your CV and would like to schedule a Zoom call tomorrow.',
      fromAddress: 'sarah@goodcompany.co.za',
    });
    expect(realInterview.isPortalOnly).toBe(false);

    // Webhook bounce/portal-only reply automatically blacklists in verifiedContactsStore
    imapMonitorService.recordInboundWebhookReply({
      from: 'careers@portalonly-corp.co.za',
      subject: 'Automatic reply: Careers',
      body: 'This mailbox is not monitored. Please apply through our careers portal instead.',
    });
    expect(verifiedContactsStore.isBlacklisted('careers@portalonly-corp.co.za')).toBe(true);
    expect(isPreFilterValidEmail('careers@portalonly-corp.co.za')).toBe(false);
  });

  it('correctly identifies client-rendered JS SPA shells vs normal SSR HTML pages', () => {
    const reactShell = `
      <!doctype html>
      <html>
        <head><title>Careers</title><script src="/bundle.js"></script></head>
        <body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body>
      </html>
    `;
    expect(looksLikeSpaShell(reactShell)).toBe(true);

    const ssrPage = `
      <!doctype html>
      <html>
        <head><title>Careers at Acme</title></head>
        <body>
          <h1>Join Acme Engineering</h1>
          <p>${'We build resilient fintech and cloud infrastructure across Southern Africa and Europe with dedicated engineering squads. '.repeat(6)}</p>
          <p>Apply by emailing careers@acme.co.za with your CV.</p>
        </body>
      </html>
    `;
    expect(looksLikeSpaShell(ssrPage)).toBe(false);
  });

  it('parses LinkedIn public guest job cards and matches active companies against verifiedContactsStore', () => {
    const sampleHtml = `
      <ul>
        <li>
          <div class="base-search-card" data-entity-urn="urn:li:jobPosting:4495096694">
            <a class="base-card__full-link" href="https://za.linkedin.com/jobs/view/senior-react-developer-at-entelect-4495096694?position=1&amp;refId=abc"></a>
            <h3 class="base-search-card__title">Senior React Developer</h3>
            <h4 class="base-search-card__subtitle"><a>Entelect</a></h4>
            <span class="job-search-card__location">Johannesburg, Gauteng, South Africa</span>
            <time class="job-search-card__listdate" datetime="2026-11-28">1 day ago</time>
          </div>
        </li>
        <li>
          <div class="base-search-card" data-entity-urn="urn:li:jobPosting:4499999999">
            <a class="base-card__full-link" href="https://za.linkedin.com/jobs/view/masked-4499999999"></a>
            <h3 class="base-search-card__title">******</h3>
            <h4 class="base-search-card__subtitle">******</h4>
          </div>
        </li>
      </ul>
    `;

    const jobs = parseLinkedInGuestCards(sampleHtml, 'Software Developer', 'South Africa');
    expect(jobs.length).toBe(1);
    expect(jobs[0]?.source).toBe('linkedin');
    expect(jobs[0]?.title).toBe('Senior React Developer');
    expect(jobs[0]?.company).toBe('Entelect');
    expect(jobs[0]?.location).toBe('Johannesburg, Gauteng, South Africa');
    expect(jobs[0]?.postedDate).toBe('2026-11-28');
    expect(jobs[0]?.url).toBe('https://za.linkedin.com/jobs/view/senior-react-developer-at-entelect-4495096694');

    // Company name lookup against verifiedContactsStore
    verifiedContactsStore.recordVerifiedContact({
      email: 'careers@entelect.co.za',
      organizationName: 'Entelect (Pty) Ltd',
      websiteUrl: 'https://www.entelect.co.za',
      purpose: 'JOB',
      country: 'South Africa',
      recipientType: 'DEDICATED_TEAM',
      confidence: 97,
      reason: 'Dedicated hiring email on careers page',
    });
    const matched = verifiedContactsStore.findByOrganizationName('Entelect', 'JOB');
    expect(matched?.email).toBe('careers@entelect.co.za');
  });

  it('verifies mailbox reachability via MX + SMTP RCPT TO probe and rejects hard 550 user-unknown responses', async () => {
    clearMxCacheForTest();
    resetMailboxProbeCacheForTests();

    const okRes = await verifyEmailMailboxReachable('grants@realorg.co.za', {
      skipCache: true,
      resolver: async () => [{ exchange: 'mx1.realorg.co.za', priority: 10 }],
      smtpProbeFn: async () => ({ accepted: true, definitive: true, reason: 'smtp_rcpt_250' }),
    });
    expect(okRes.reachable).toBe(true);
    expect(okRes.definitive).toBe(true);
    expect(okRes.mxHost).toBe('mx1.realorg.co.za');

    const deadRes = await verifyEmailMailboxReachable('nouser@realorg.co.za', {
      skipCache: true,
      resolver: async () => [{ exchange: 'mx1.realorg.co.za', priority: 10 }],
      smtpProbeFn: async () => ({
        accepted: false,
        definitive: true,
        reason: 'smtp_rcpt_550:550 5.1.1 User unknown',
      }),
    });
    expect(deadRes.reachable).toBe(false);
    expect(deadRes.definitive).toBe(true);
    expect(deadRes.reason).toContain('550');

    // Port 25 timeout / firewall fails open when MX is valid
    const blockedPortRes = await verifyEmailMailboxReachable('team@firewalled.co.za', {
      skipCache: true,
      resolver: async () => [{ exchange: 'mx.firewalled.co.za', priority: 10 }],
      smtpProbeFn: async () => ({
        accepted: true,
        definitive: false,
        reason: 'smtp_probe_timeout',
      }),
    });
    expect(blockedPortRes.reachable).toBe(true);
    expect(blockedPortRes.definitive).toBe(false);

    // When ENABLE_SMTP_RCPT_PROBE !== 'true' and no custom smtpProbeFn is passed, skips active port-25 probing
    const prevProbeFlag = process.env.ENABLE_SMTP_RCPT_PROBE;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVitest = process.env.VITEST;
    delete process.env.ENABLE_SMTP_RCPT_PROBE;
    delete process.env.VITEST;
    process.env.NODE_ENV = 'production';
    try {
      const gatedRes = await verifyEmailMailboxReachable('hello@realorg.co.za', {
        skipCache: true,
        resolver: async () => [{ exchange: 'mx1.realorg.co.za', priority: 10 }],
      });
      expect(gatedRes.reachable).toBe(true);
      expect(gatedRes.definitive).toBe(false);
      expect(gatedRes.reason).toBe('smtp_probe_disabled_mx_ok');
    } finally {
      if (prevProbeFlag === undefined) delete process.env.ENABLE_SMTP_RCPT_PROBE;
      else process.env.ENABLE_SMTP_RCPT_PROBE = prevProbeFlag;
      if (prevVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = prevVitest;
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
