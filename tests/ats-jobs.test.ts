import { describe, expect, it } from 'vitest';
import {
  detectAtsFromHtmlOrUrl,
  pickBestMatchingAtsJob,
  type AtsJobPosting,
} from '../src/tools/ats-jobs.service';

describe('Universal 10-ATS Auto-Detector & Best Role Matcher', () => {
  it('auto-detects all 10 major ATS platforms from careers page HTML or URLs', () => {
    expect(
      detectAtsFromHtmlOrUrl('<iframe src="https://boards.greenhouse.io/embed/job_board?for=airbnb"></iframe>'),
    ).toMatchObject({ provider: 'greenhouse', slug: 'airbnb' });

    expect(
      detectAtsFromHtmlOrUrl('<a href="https://jobs.eu.lever.co/mollie/1234">Apply</a>'),
    ).toMatchObject({ provider: 'lever', slug: 'mollie', region: 'eu' });

    expect(
      detectAtsFromHtmlOrUrl('<a href="https://jobs.ashbyhq.com/linear/abc-123">Open roles</a>'),
    ).toMatchObject({ provider: 'ashby', slug: 'linear' });

    expect(
      detectAtsFromHtmlOrUrl('<a href="https://apply.workable.com/huggingface/">Careers</a>'),
    ).toMatchObject({ provider: 'workable', slug: 'huggingface' });

    expect(
      detectAtsFromHtmlOrUrl('<a href="https://jobs.smartrecruiters.com/BoschGroup/743999">Jobs</a>'),
    ).toMatchObject({ provider: 'smartrecruiters', slug: 'BoschGroup' });

    expect(
      detectAtsFromHtmlOrUrl('<a href="https://hotjar.recruitee.com/o/senior-engineer">Apply</a>'),
    ).toMatchObject({ provider: 'recruitee', slug: 'hotjar' });

    expect(
      detectAtsFromHtmlOrUrl('<a href="https://acme-labs.breezy.hr/">Openings</a>'),
    ).toMatchObject({ provider: 'breezy', slug: 'acme-labs' });

    expect(
      detectAtsFromHtmlOrUrl('<a href="https://n26.jobs.personio.de/job/12345">Jobs</a>'),
    ).toMatchObject({ provider: 'personio', slug: 'n26', region: 'de' });

    expect(
      detectAtsFromHtmlOrUrl('<a href="https://klarna.teamtailor.com/jobs">Careers</a>'),
    ).toMatchObject({ provider: 'teamtailor', slug: 'klarna' });

    expect(
      detectAtsFromHtmlOrUrl('<a href="https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/123">Careers</a>'),
    ).toMatchObject({
      provider: 'workday',
      slug: 'nvidia',
      workdayShard: 'wd5',
      workdaySite: 'NVIDIAExternalCareerSite',
    });

    // Normal site with no ATS returns null
    expect(detectAtsFromHtmlOrUrl('<html><body><h1>About Acme</h1></body></html>')).toBeNull();
  });

  it('picks the highest-fit live ATS requisition matching role, skills, and target country', () => {
    const postings: AtsJobPosting[] = [
      {
        id: '1',
        provider: 'ashby',
        title: 'Account Executive — EMEA',
        company: 'Deel',
        location: 'London, UK',
        url: 'https://jobs.ashbyhq.com/deel/1',
        applyUrl: 'https://jobs.ashbyhq.com/deel/1/application',
        description: 'Drive enterprise SaaS sales quota across EMEA.',
        tags: ['Deel', 'Sales'],
      },
      {
        id: '2',
        provider: 'ashby',
        title: 'Senior Full-Stack React & Node.js Engineer',
        company: 'Deel',
        location: 'Remote — South Africa / EMEA',
        salary: '$95k - $125k',
        url: 'https://jobs.ashbyhq.com/deel/2',
        applyUrl: 'https://jobs.ashbyhq.com/deel/2/application',
        description: 'Build production TypeScript, React, React Native, and Node.js systems on AWS.',
        tags: ['Deel', 'Engineering'],
      },
      {
        id: '3',
        provider: 'ashby',
        title: 'Staff Go Distributed Systems Engineer',
        company: 'Deel',
        location: 'San Francisco, USA',
        url: 'https://jobs.ashbyhq.com/deel/3',
        applyUrl: 'https://jobs.ashbyhq.com/deel/3/application',
        description: 'Build low-latency Golang microservices.',
        tags: ['Deel', 'Engineering'],
      },
    ];

    const best = pickBestMatchingAtsJob(postings, {
      role: 'Senior Full-Stack Developer',
      searchTitles: ['React Developer', 'React Native Developer'],
      skills: ['React', 'TypeScript', 'Node.js', 'AWS'],
      targetCountry: 'South Africa',
    });

    expect(best?.id).toBe('2');
    expect(best?.salary).toBe('$95k - $125k');

    // Unrelated candidate (e.g. Automotive Mechanic) should NOT match tech jobs
    const none = pickBestMatchingAtsJob(postings, {
      role: 'Automotive Mechanic',
      skills: ['Engine Diagnostics', 'Brake Repair'],
      targetCountry: 'South Africa',
    });
    expect(none).toBeUndefined();
  });
});
