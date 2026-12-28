import { describe, it, expect } from 'vitest';
import fs from 'fs/promises';
import pdfParse from 'pdf-parse';
import { documentGeneratorService } from '../src/tools/document-generator.service';
import { CV_EDIT_OR_REGEN_INTENT_RE } from '../src/agents/base.agent';
import {
  extractPublicUrlsForCv,
  generateStructuredCvOptionsWithAI,
  parseCandidateContextFromMessages,
} from '../src/tools/scholarship-and-cv-documents.service';

const JAMES_PHIRI_CV_MARKDOWN = `# 📄 CURRICULUM VITAE — James Phiri

## 🎯 Target Role
Senior Software Developer

## 📍 Location & Availability
South Africa | Open to USA, Canada, China & Remote

## 📞 Contact
- Phone: +27 65 801 6132
- Email: jamesphiriog@gmail.com

## 👤 Professional Summary
Senior Software Developer with over 8 years of experience building scalable web and mobile applications using React, JavaScript, AWS, and React Native.

## 🛠️ Core Technical Skills
- React
- JavaScript
- AWS
- React Native

## 💼 Work Experience

### MTN — Senior Software Developer
**2024–2026**
- Architected and maintained telecommunications web and mobile platforms using React, React Native, and AWS.

### Dark Pool — Software Developer
**2023–2024**
- Developed front-end and mobile application features using React and React Native.

### African Bank — Software Developer
**2021–2022**
- Built production banking interfaces with React and JavaScript.

### Motor Accident Group — Software Developer
**2018–2021**
- Delivered full-lifecycle web and mobile software applications.

## 🎓 Education
- Diploma in Applied Information Technology`;

describe('End-to-End CV PDF Generation', () => {
  it('compiles James Phiri CV Markdown (with ### Company subheadings) into a complete PDF with all 4 employers', async () => {
    const result = await documentGeneratorService.generateCvPdfFromMarkdown(
      JAMES_PHIRI_CV_MARKDOWN,
    );

    expect(result.fileName).toMatch(/^james_phiri_cv_\d+(?:_[a-f0-9]+)?\.pdf$/);
    expect(result.downloadUrl).toBe(`/api/v1/documents/download/${result.fileName}`);
    expect(result.fileSizeBytes).toBeGreaterThan(5000);

    const fileBuffer = await fs.readFile(result.filePath);
    expect(fileBuffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const parsed = await pdfParse(fileBuffer);
    expect(parsed.text).toContain('MTN');
    expect(parsed.text).toContain('Dark Pool');
    expect(parsed.text).toContain('African Bank');
    expect(parsed.text).toContain('Motor Accident Group');
    expect(parsed.text).toContain('Diploma in Applied Information Technology');
    expect(parsed.text).not.toContain('University of Zimbabwe');
    expect(parsed.text).not.toContain('Verified Industry Experience');

    // Clean up test artifact
    await fs.unlink(result.filePath).catch(() => {});
  }, 30000);

  it('extracts candidate name correction, target role, requestedPages, and portfolio URL from conversational CV edit replies', () => {
    const ctx = parseCandidateContextFromMessages(
      `Please include Nexora AI and MrDocs. I want at least a 2 page CV. My portfolio is www.empirelabs.digital.\nmy name is Lameck Ndhlovu and I am a software dev.\nI'm looking for a senior role as a full stack developer or mobile developer using react native, nodeJS.`,
      { candidateName: 'Micky' },
    );
    expect(ctx.candidateName).toBe('Lameck Ndhlovu');
    expect(ctx.targetRole.toLowerCase()).toContain('full stack developer');
    expect(ctx.portfolioUrl).toBe('www.empirelabs.digital');
    expect(ctx.requestedPages).toBe(2);

    expect(CV_EDIT_OR_REGEN_INTENT_RE.test('add a qualification')).toBe(true);
    expect(CV_EDIT_OR_REGEN_INTENT_RE.test('add my BSc Computer Science degree')).toBe(true);
    expect(CV_EDIT_OR_REGEN_INTENT_RE.test('please include Nexora AI project')).toBe(true);
    expect(CV_EDIT_OR_REGEN_INTENT_RE.test('update my role to Senior Developer')).toBe(true);

    const renameCtx = parseCandidateContextFromMessages(
      'change my name to Lameck Ndhlovu not Micky',
      { candidateName: 'Micky' },
    );
    expect(renameCtx.candidateName).toBe('Lameck Ndhlovu');

    const longHistoryWithDump = [
      `[Existing Saved Document Content — OldCV.pdf]:\n${'Experience line '.repeat(450)}`,
      'Add Nexora as my project and describe its functionality',
    ].join('\n\n');
    const longCtx = parseCandidateContextFromMessages(longHistoryWithDump, { candidateName: 'Lameck Ndhlovu' });
    expect(longCtx.notes).toContain('Add Nexora as my project and describe its functionality');
    expect(CV_EDIT_OR_REGEN_INTENT_RE.test('Add Nexora as my project and describe its functionality')).toBe(true);

    const gluedDump = [
      '[Existing Saved Document Content — OldCV.pdf]:\nSouth Africa / RemoteRemotemickylyricalkartel@gmail.comempirelabs.digitalcomempirelabs.digital digitalcomempirelabs.digital',
      'Add Nexora AI as my project and describe its features',
    ].join('\n\n');
    const cleanContactCtx = parseCandidateContextFromMessages(gluedDump, {
      candidateName: 'Lameck Ndhlovu',
      email: 'mickylyricalkartel@gmail.com',
    });
    expect(cleanContactCtx.email).toBe('mickylyricalkartel@gmail.com');
    expect(cleanContactCtx.portfolioUrl).toBeUndefined();

    const extractedUrls = extractPublicUrlsForCv(
      'My portfolio is www.empirelabs.digital and check https://nexora.empirelabs.digital and mrdocs.empirelabs.digital, email micky@gmail.com',
    );
    expect(extractedUrls).toEqual([
      'https://www.empirelabs.digital/',
      'https://nexora.empirelabs.digital/',
      'https://mrdocs.empirelabs.digital/',
    ]);

    expect(
      CV_EDIT_OR_REGEN_INTENT_RE.test(
        'Remove beMyPlus and valid from my project also PlayMyJam is my personal project not my professional work',
      ),
    ).toBe(true);
    expect(CV_EDIT_OR_REGEN_INTENT_RE.test('Where is the CV, show me here')).toBe(true);
    expect(CV_EDIT_OR_REGEN_INTENT_RE.test('I said change my name from Micky to Lameck Ndhlovu')).toBe(true);
    expect(CV_EDIT_OR_REGEN_INTENT_RE.test('add my address and personal info')).toBe(true);

    const fromToRenameCtx = parseCandidateContextFromMessages(
      'I said change my name from Micky to Lameck Ndhlovu\nAddress: 45 Rivonia Road, Sandton, Johannesburg',
      { candidateName: 'Micky' },
    );
    expect(fromToRenameCtx.candidateName).toBe('Lameck Ndhlovu');
    expect(fromToRenameCtx.explicitNameFound).toBe(true);
    expect(fromToRenameCtx.address).toBe('45 Rivonia Road, Sandton, Johannesburg');
  });

  it('preserves previous structured CV JSON state and applies name/address updates cleanly', async () => {
    const prev = {
      candidateName: 'Micky',
      targetRole: 'Senior Full-Stack & Mobile Software Architect',
      email: 'mickylyricalkartel@gmail.com',
      location: 'South Africa / Remote',
      summary: 'Senior engineer with 7+ years building web, mobile, and AI platforms.',
      skills: ['React Native', 'Node.js', 'TypeScript'],
      experienceItems: [
        {
          role: 'Senior Frontend Developer',
          company: 'Comviva / MTN Group',
          period: 'July 2023 – March 2026',
          highlights: ['Delivered MoMo financial mobile app in React Native and Redux Toolkit.'],
        },
      ],
      projects: [
        {
          name: 'Nexora AI',
          role: 'Lead Architect',
          url: 'https://nexora.empirelabs.digital',
          description: 'Autonomous multi-agent AI workforce platform.',
        },
      ],
      educationItems: [{ qualification: 'IT Studies', institution: 'University of Zimbabwe', year: '2014-2016' }],
      requestedPages: 2,
    };

    const parsedEdit = parseCandidateContextFromMessages(
      'I said change my name from Micky to Lameck Ndhlovu. Address: 45 Rivonia Rd, Sandton, Johannesburg. Phone: +27 65 801 6132',
      { candidateName: 'Micky' },
    );
    const updated = await generateStructuredCvOptionsWithAI(
      { ...parsedEdit, previousCvState: prev },
      'cust-test',
      false,
    );
    expect(updated.candidateName).toBe('Lameck Ndhlovu');
    expect(updated.address).toBe('45 Rivonia Rd, Sandton, Johannesburg');
    expect(updated.phone).toBe('+27 65 801 6132');
    expect(updated.requestedPages).toBe(2);
    expect(updated.experienceItems[0]?.company).toBe('Comviva / MTN Group');
    expect(updated.projects?.[0]?.name).toBe('Nexora AI');
  });

  it('generates a 2-page Executive CV in Montserrat with separate Work Experience and Key Projects sections', async () => {
    const res = await documentGeneratorService.generateCvPdf({
      candidateName: 'Lameck Ndhlovu',
      targetRole: 'Senior Full Stack & Mobile Developer',
      email: 'lameck@empirelabs.digital',
      phone: '+27 65 801 6132',
      address: '45 Rivonia Rd, Sandton, Johannesburg',
      location: 'South Africa (Remote / Hybrid)',
      portfolioUrl: 'https://www.empirelabs.digital',
      personalDetails: [
        { label: 'Nationality', value: 'Zimbabwean / South Africa Work Permit' },
        { label: 'Availability', value: 'Immediate (Remote / Hybrid)' },
      ],
      summary: 'Senior Full Stack and Mobile Software Developer specializing in React Native, Node.js, TypeScript, Google Cloud, AWS, and AI agent orchestration.',
      skills: ['TypeScript', 'React Native', 'Redux', 'Node.js', 'PostgreSQL', 'Google Cloud', 'AWS', 'OpenClaw'],
      experienceItems: [
        {
          role: 'Senior Full Stack Developer',
          company: 'Empire Labs',
          period: '2022 – Present',
          highlights: [
            'Architected production SaaS and mobile systems in Node.js, TypeScript, and React Native.',
            'Deployed multi-region cloud infrastructure on Google Cloud Console and AWS.',
          ],
        },
      ],
      projects: [
        {
          name: 'Nexora AI',
          role: 'Lead Architect',
          url: 'https://nexora.empirelabs.digital',
          tech: 'Node.js, TypeScript, Gemini, Nvidia, OpenClaw',
          description: 'Autonomous AI workforce platform automating job applications, AI video interviews, and B2B outreach.',
          highlights: [
            'Integrated Gemini, Nvidia, and OpenClaw into a multi-agent execution pipeline.',
            'Built real-time WhatsApp and Web orchestration with ATS PDF generation.',
          ],
        },
        {
          name: 'MrDocs',
          role: 'Creator',
          url: 'https://mrdocs.empirelabs.digital',
          tech: 'React, Node.js, Playwright',
          description: 'Automated document intelligence and executive PDF generation suite.',
          highlights: ['Engineered structured document extraction and ATS-compliant PDF rendering.'],
        },
      ],
      educationItems: [{ qualification: 'BSc Computer Science', institution: 'University' }],
      requestedPages: 2,
    });

    const buf = await fs.readFile(res.filePath);
    const parsed = await pdfParse(buf);
    expect(parsed.numpages).toBeGreaterThanOrEqual(2);
    expect(res.estimatedPages).toBeGreaterThanOrEqual(2);
    expect(res.meta?.candidateName).toBe('Lameck Ndhlovu');
    expect(res.meta?.targetRole).toBe('Senior Full Stack & Mobile Developer');
    expect(parsed.text).toContain('45 Rivonia Rd, Sandton, Johannesburg');
    expect(parsed.text).toContain('PERSONAL INFORMATION');
    expect(parsed.text).toContain('WORK EXPERIENCE');
    expect(parsed.text).toContain('KEY PROJECTS & PORTFOLIO');
    expect(parsed.text).toContain('Nexora AI');
    expect(parsed.text).toContain('MrDocs');

    await fs.unlink(res.filePath).catch(() => {});
  }, 30000);
});
