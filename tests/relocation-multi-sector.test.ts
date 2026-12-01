import { describe, expect, it } from 'vitest';
import {
  classifyOccupationSector,
  visaRelocationService,
} from '../src/tools/visa-relocation.service';
import { parseRelocationContextFromMessages } from '../src/tools/relocation-documents.service';
import { scoreJobListing } from '../src/tools/job-search-api.service';

describe('Universal Multi-Sector Relocation & Non-Tech Job Support', () => {
  it('classifies nursing, caregiving, teaching, trades, finance, and tech accurately', () => {
    expect(classifyOccupationSector('Registered Nurse (ICU)')).toBe('HEALTHCARE_NURSING');
    expect(classifyOccupationSector('Caregiver / Senior Care Worker')).toBe('CAREGIVING');
    expect(classifyOccupationSector('Healthcare Assistant (HCA)')).toBe('CAREGIVING');
    expect(classifyOccupationSector('High School Mathematics Teacher')).toBe('TEACHING_EDUCATION');
    expect(classifyOccupationSector('Diesel Mechanic')).toBe('TRADES_HOSPITALITY');
    expect(classifyOccupationSector('Head Chef')).toBe('TRADES_HOSPITALITY');
    expect(classifyOccupationSector('Chartered Accountant')).toBe('BUSINESS_FINANCE');
    expect(classifyOccupationSector('Senior Software Engineer')).toBe('TECH_ENGINEERING');
  });

  it('discovers UK nursing pathways & sponsors with zero tech portal leakage', async () => {
    const res = await visaRelocationService.discoverRelocationTargets({
      role: 'Registered Nurse',
      destinationCountry: 'United Kingdom',
      nationality: 'South African',
      limit: 6,
    });

    expect(res.sector).toBe('HEALTHCARE_NURSING');
    expect(res.pathways[0]?.pathwayName).toContain('Health and Care Worker');
    expect(res.pathways.some((p) => /Teachers|QTS/i.test(p.pathwayName))).toBe(false);
    expect(res.checklist.some((c) => /NMC/i.test(c.item))).toBe(true);
    expect(res.targets.length).toBeGreaterThanOrEqual(4);
    expect(res.targets.some((t) => /NHS|Medacs|TTM|Nurse Seekers|MSI/i.test(t.name))).toBe(true);
    expect(res.targets.some((t) => /Relocate\.me|VanHack/i.test(t.name))).toBe(false);
  });

  it('discovers UK/Ireland caregiver sponsors & Ireland/UK pathways with zero tech portal leakage', async () => {
    const res = await visaRelocationService.discoverRelocationTargets({
      role: 'Caregiver / Healthcare Assistant',
      destinationCountry: 'United Kingdom',
      nationality: 'Zimbabwean',
      limit: 6,
    });

    expect(res.sector).toBe('CAREGIVING');
    expect(res.pathways[0]?.pathwayName).toContain('Health and Care Worker');
    expect(res.targets.length).toBeGreaterThanOrEqual(5);
    expect(res.targets.some((t) => /HC-One|Barchester|Care UK|Sanctuary|Bupa/i.test(t.name))).toBe(true);
    expect(res.targets.some((t) => /Relocate\.me|VanHack/i.test(t.name))).toBe(false);
  });

  it('discovers UAE & UK international teaching sponsors & pathways with zero tech portal leakage', async () => {
    const res = await visaRelocationService.discoverRelocationTargets({
      role: 'Secondary Mathematics & Physics Teacher',
      destinationCountry: 'UAE / Dubai',
      nationality: 'South African',
      limit: 6,
    });

    expect(res.sector).toBe('TEACHING_EDUCATION');
    expect(res.pathways[0]?.country).toBe('United Arab Emirates');
    expect(res.targets.length).toBeGreaterThanOrEqual(5);
    expect(res.targets.some((t) => /GEMS|Taaleem|Teach Away|Search Associates/i.test(t.name))).toBe(true);
    expect(res.targets.some((t) => /Relocate\.me|VanHack/i.test(t.name))).toBe(false);
  });

  it('parses relocation context cleanly for non-tech applicants', () => {
    const parsed = parseRelocationContextFromMessages(
      `[DRAFT_RELOCATION_DOSSIER]
Thandiwe Mokoena wants to relocate abroad to **United Kingdom** as a **Registered Nurse (ICU)** (Nationality: South African, Purpose: Work / Health & Care Visa Sponsorship).
- **Profession / Target Occupation:** Registered Nurse (ICU)
Contact: Email thandiwe@example.com, Phone +27 82 555 1234.
Additional Relocation / Qualification Info:
SANC registered ICU Nurse with 6 years experience at Netcare Milpark Hospital.`,
    );
    expect(parsed.applicantName).toBe('Thandiwe Mokoena');
    expect(parsed.profession).toBe('Registered Nurse (ICU)');
    expect(parsed.destinationCountry).toBe('United Kingdom');
    expect(parsed.nationality).toBe('South African');
  });

  it('scores non-tech nursing/teaching jobs accurately and blocks software noise', () => {
    const nurseJobScore = scoreJobListing(
      {
        id: '1',
        source: 'adzuna',
        title: 'Registered Nurse — Acute Medical Ward (Visa Sponsorship)',
        company: 'Royal NHS Trust',
        location: 'London, United Kingdom',
        url: 'https://nhs.uk/jobs/1',
        applyUrl: 'https://nhs.uk/jobs/1',
        description: 'Registered Nurse required for acute medical ward. CoS sponsorship provided.',
        tags: ['Nursing', 'Healthcare'],
      },
      { role: 'Registered Nurse visa sponsorship', isTechRole: false, targetCountry: 'United Kingdom' },
    );
    const softwareNoiseScore = scoreJobListing(
      {
        id: '2',
        source: 'adzuna',
        title: 'Senior Full-Stack React Software Engineer (Visa Sponsorship)',
        company: 'TechCo',
        location: 'London, United Kingdom',
        url: 'https://techco.com/software-dev/2',
        applyUrl: 'https://techco.com/software-dev/2',
        description: 'Visa sponsorship available for senior full-stack TypeScript engineer.',
        tags: ['React'],
      },
      { role: 'Registered Nurse visa sponsorship', isTechRole: false, targetCountry: 'United Kingdom' },
    );
    const unrelatedVisaOfficerScore = scoreJobListing(
      {
        id: '3',
        source: 'adzuna',
        title: 'Registered Immigration Visa Compliance Officer',
        company: 'LegalCorp',
        location: 'London, United Kingdom',
        url: 'https://legalcorp.com/3',
        applyUrl: 'https://legalcorp.com/3',
        description: 'Manage visa sponsorship records and registered immigration files.',
        tags: ['Compliance'],
      },
      { role: 'Registered Nurse visa sponsorship', isTechRole: false, targetCountry: 'United Kingdom' },
    );

    expect(nurseJobScore).toBeGreaterThan(20);
    expect(softwareNoiseScore).toBe(-100);
    expect(unrelatedVisaOfficerScore).toBe(-100);
  });
});
