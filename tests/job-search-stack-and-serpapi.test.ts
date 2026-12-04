import { afterEach, describe, expect, it } from 'vitest';
import {
  clearJobSearchApiConfigCache,
  getJobSearchApiConfig,
} from '../src/tools/job-search-config.service';
import {
  parseSerpApiGoogleJobsResults,
  scoreJobListing,
  type JobApiListing,
} from '../src/tools/job-search-api.service';

function makeJob(overrides: Partial<Omit<JobApiListing, 'matchScore'>>): Omit<JobApiListing, 'matchScore'> {
  return {
    id: overrides.id || 'job-1',
    source: overrides.source || 'serpapi_indeed',
    title: overrides.title || 'Full-Stack Web Developer',
    company: overrides.company || 'Acme Web Studios',
    location: overrides.location || 'Johannesburg, South Africa',
    url: overrides.url || 'https://acmeweb.co.za/careers',
    applyUrl: overrides.applyUrl || 'https://acmeweb.co.za/careers',
    description: overrides.description || 'Build modern web applications using React, TypeScript, HTML, CSS, and Node.js.',
    tags: overrides.tags || [],
    ...overrides,
  };
}

describe('Strict CV-to-Vacancy Stack Matching', () => {
  const webDevQuery = {
    role: 'Web Developer',
    skills: ['HTML', 'CSS', 'JavaScript', 'TypeScript', 'React', 'Node.js', 'Next.js'],
    cvText:
      'Full-Stack Web Developer with 4 years of experience building responsive web applications using HTML, CSS, JavaScript, TypeScript, React, Next.js, and Node.js.',
    isTechRole: true,
    targetCountry: 'South Africa',
  };

  it('rejects React Native, Flutter, Mobile, WordPress, DevOps, and QA vacancies for a Web Developer CV', () => {
    const rejectedTitles = [
      'React Native Developer',
      'Senior React Native Mobile Engineer',
      'Flutter Developer',
      'Mobile App Developer',
      'Intermediate WordPress Web Developer',
      'DevOps Engineer',
      'QA Automation Engineer',
    ];

    for (const title of rejectedTitles) {
      const score = scoreJobListing(
        makeJob({
          title,
          description: `${title} role working on production systems with TypeScript and REST APIs.`,
        }),
        webDevQuery,
      );
      expect(score, `Expected "${title}" to be rejected`).toBe(-100);
    }

    const rnInDescScore = scoreJobListing(
      makeJob({
        title: 'Senior Frontend Developer',
        description:
          'We are looking for a Frontend Developer with experience with React Native to ship cross-platform iOS and Android apps.',
      }),
      webDevQuery,
    );
    expect(rnInDescScore).toBe(-100);
  });

  it('approves genuine Web Developer, React Frontend, and Node.js Web roles', () => {
    const validTitles = [
      'Full-Stack Web Developer',
      'React Frontend Developer',
      'Node.js Web Developer',
    ];

    for (const title of validTitles) {
      const score = scoreJobListing(makeJob({ title }), webDevQuery);
      expect(score, `Expected "${title}" to score positively`).toBeGreaterThan(0);
    }
  });

  it('allows React Native Developer for a React Native CV while rejecting iOS Swift Developer', () => {
    const rnQuery = {
      role: 'React Native Developer',
      skills: ['React Native', 'Expo', 'TypeScript', 'JavaScript'],
      cvText: 'Mobile Engineer specializing in React Native and Expo mobile applications.',
      isTechRole: true,
      targetCountry: 'South Africa',
    };

    expect(
      scoreJobListing(
        makeJob({
          title: 'React Native Developer',
          description: 'Build cross-platform mobile apps with React Native and TypeScript.',
        }),
        rnQuery,
      ),
    ).toBeGreaterThan(0);

    expect(
      scoreJobListing(
        makeJob({
          title: 'iOS Swift Developer',
          description: 'Native SwiftUI and UIKit iOS development.',
        }),
        rnQuery,
      ),
    ).toBe(-100);
  });
});

describe('SerpAPI Google Jobs Parser & Firebase Config Fallback', () => {
  const prevSerp = process.env.SERPAPI_KEY;

  afterEach(() => {
    clearJobSearchApiConfigCache();
    if (prevSerp === undefined) delete process.env.SERPAPI_KEY;
    else process.env.SERPAPI_KEY = prevSerp;
  });

  it('parses SerpAPI results, prefers non-aggregator direct links, tags Indeed jobs, and extracts email', () => {
    const parsed = parseSerpApiGoogleJobsResults(
      [
        {
          title: 'Full-Stack Web Developer',
          company_name: 'Horizon Digital ZA',
          location: 'Cape Town, South Africa',
          via: 'Indeed',
          description: 'Build React & Node.js web apps. Apply or send CV to careers@horizondigital.co.za.',
          detected_extensions: { posted_at: '2 days ago', salary: 'R45,000 a month' },
          apply_options: [
            { title: 'Indeed', link: 'https://za.indeed.com/viewjob?jk=abc123' },
            { title: 'Horizon Digital Careers', link: 'https://horizondigital.co.za/careers/web-dev' },
          ],
        },
        {
          title: 'Frontend React Developer',
          company_name: 'Velocity Labs',
          location: 'Johannesburg',
          via: 'Talent.com',
          extensions: ['1 day ago', 'Full-time'],
          apply_options: [{ title: 'Talent.com', link: 'https://za.talent.com/view?id=999' }],
          description: 'Frontend React and TypeScript developer role.',
        },
      ],
      { role: 'Web Developer', targetCountry: 'South Africa' },
    );

    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.source).toBe('serpapi_indeed');
    expect(parsed[0]!.applyUrl).toBe('https://horizondigital.co.za/careers/web-dev');
    expect(parsed[0]!.contactEmail).toBe('careers@horizondigital.co.za');
    expect(parsed[0]!.postedDate).toBe('2 days ago');
    expect(parsed[0]!.salary).toBe('R45,000 a month');

    expect(parsed[1]!.source).toBe('serpapi_google_jobs');
    expect(parsed[1]!.originalBoardUrl).toBe('https://za.talent.com/view?id=999');
  });

  it('reads env fallback cleanly in test mode via getJobSearchApiConfig()', async () => {
    clearJobSearchApiConfigCache();
    process.env.SERPAPI_KEY = 'test-serpapi-key-123';
    const cfg = await getJobSearchApiConfig();
    expect(cfg.serpApiKey).toBe('test-serpapi-key-123');
    expect(cfg.enableSerpApi).toBe(true);
    expect(cfg.enableSerpApiIndeedQuery).toBe(true);
  });
});
