import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import pdfParse from 'pdf-parse';
import { chromium, type Browser } from 'playwright-core';
import { logger } from '../utils/logger';
import { NEXORA_LOGO_BASE64, NEXORA_ICON_BASE64 } from '../assets/logo';
import { AgentType } from '../database/types';
import { sendMail } from './email.service';
import { uploadToFirebaseStorage } from './firebase-storage.service';
import { buildSignedDocumentDownloadUrl } from '../utils/signed-url';
import {
  buildArchitectureFlowSvg,
  getEmbeddedMontserratFontCss,
  inferInvestorDiagramSvg,
} from './investor-diagrams';

export interface DocumentSection {
  title: string;
  subheading?: string;
  content: string;
  tableData?: { headers: string[]; rows: string[][] };
  calloutBox?: { title: string; text: string; type?: 'info' | 'highlight' | 'metric' };
  bulletPoints?: string[];
  metricsGrid?: Array<{ label: string; value: string; change?: string }>;
}

export interface BusinessPlanOptions {
  companyName: string;
  documentTitle?: string;
  subtitle?: string;
  founderName: string;
  founderEmail?: string;
  founderPhone?: string;
  websiteUrl?: string;
  location?: string;
  industry?: string;
  targetRaise?: string;
  targetPages?: number; // e.g. 5, 10, 15, up to 30
  customSections?: DocumentSection[];
  recipientEmail?: string;
  skipAutoEmail?: boolean;
}

export interface CvPdfOptions {
  candidateName: string;
  targetRole: string;
  email?: string;
  phone?: string;
  location?: string;
  address?: string;
  portfolioUrl?: string;
  personalDetails?: Array<{
    label: string;
    value: string;
  }>;
  summary: string;
  skills: string[];
  experienceItems: Array<{
    role: string;
    company: string;
    period?: string;
    highlights: string[];
  }>;
  educationItems: Array<{
    qualification: string;
    institution: string;
    year?: string;
  }>;
  projects?: Array<{
    name: string;
    role?: string;
    url?: string;
    description: string;
    tech?: string;
    highlights?: string[];
  }>;
  certifications?: string[];
  isAcademic?: boolean;
  requestedPages?: number;
}

export interface ScholarshipSopOptions {
  applicantName: string;
  nationality?: string;
  email?: string;
  phone?: string;
  studyLevel: string;
  fieldOfStudy: string;
  targetCountry: string;
  academicStanding?: string;
  currentInstitution?: string;
  headline: string;
  journeySteps?: Array<{ title: string; subtitle: string }>;
  sections: Array<{
    title: string;
    body: string;
    bullets?: string[];
  }>;
  calloutHighlight?: string;
}

export interface RelocationDossierOptions {
  applicantName: string;
  profession: string;
  sectorLabel: string;
  nationality: string;
  destinationCountry: string;
  relocationPurpose: string;
  email?: string;
  phone?: string;
  headline: string;
  executiveProfile: string;
  roadmapSteps?: Array<{ title: string; subtitle: string }>;
  pathways: Array<{
    pathwayName: string;
    category: string;
    estimatedProcessing: string;
    officialPortalUrl: string;
    keyRequirements: string[];
  }>;
  checklist: Array<{
    item: string;
    detail: string;
    status?: string;
  }>;
  sponsorshipPitchBullets: string[];
  calloutHighlight?: string;
}

export interface PitchDeckSlide {
  kicker: string;
  title: string;
  subtitle?: string;
  bullets?: string[];
  metrics?: Array<{ label: string; value: string; note?: string }>;
  tableData?: { headers: string[]; rows: string[][] };
  callout?: string;
}

export interface PitchDeckOptions {
  companyName: string;
  tagline: string;
  founderName: string;
  founderEmail?: string;
  founderPhone?: string;
  websiteUrl?: string;
  location?: string;
  industry?: string;
  fundingStage?: string;
  targetRaise?: string;
  slides: PitchDeckSlide[];
}

export interface CompanyBrochureOptions {
  companyName: string;
  headline: string;
  valueProposition: string;
  services: string[];
  proofPoints: string[];
  pricingSummary?: string;
  targetCustomer?: string;
  location?: string;
  websiteUrl?: string;
  bookingLink?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
}

export interface GeneratedDocumentResult {
  fileName: string;
  filePath: string;
  fileSizeBytes: number;
  estimatedPages: number;
  downloadUrl: string;
  docKind?: 'PITCH_DECK' | 'BUSINESS_PLAN' | 'CV' | 'OTHER';
  docLabel?: string;
  emailedTo?: string;
  smtpMessageId?: string;
  createdAt: string;
  meta?: {
    candidateName?: string;
    targetRole?: string;
  };
}

const DEFAULT_MAC_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export class DocumentGeneratorService {
  private readonly docsDir: string;

  constructor(docsDir?: string) {
    this.docsDir =
      docsDir ?? path.resolve(process.cwd(), 'node_modules', '.cache', 'nexora-documents');
  }

  /**
   * Generates a publication-grade, beautifully formatted PDF document
   * (e.g. 5 to 30 page comprehensive Business Plan / Investment Memorandum)
   * using Headless Chrome print-to-PDF with custom typography, tables, and footers.
   */
  public async generateBusinessPlanPdf(
    options: BusinessPlanOptions,
  ): Promise<GeneratedDocumentResult> {
    await fs.mkdir(this.docsDir, { recursive: true });

    const safeCompany = options.companyName.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
    const fileName = `${safeCompany}_business_plan_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.pdf`;
    const filePath = path.join(this.docsDir, fileName);

    const htmlContent = this.buildFullDocumentHtml(options);

    let browser: Browser | null = null;
    try {
      const executablePath = process.env.CHROME_EXECUTABLE_PATH || DEFAULT_MAC_CHROME_PATH;
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
      });

      const page = await browser.newPage();
      await page.setContent(htmlContent, { waitUntil: 'load', timeout: 20000 }).catch(() =>
        page.setContent(htmlContent, { waitUntil: 'domcontentloaded', timeout: 15000 }),
      );
      await page.evaluate('document.fonts.ready').catch(() => undefined);

      const embeddedFontCss = getEmbeddedMontserratFontCss();

      // Generate the PDF with custom headers and footers featuring Nexora AI logo
      const businessPlanPdfBuffer = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: {
          top: '17mm',
          bottom: '17mm',
          left: '16mm',
          right: '16mm',
        },
        displayHeaderFooter: true,
        headerTemplate: `
          <style>${embeddedFontCss}</style>
          <div style="width: 100%; font-family: 'Montserrat', -apple-system, sans-serif; font-size: 8px; color: #94a3b8; display: flex; justify-content: space-between; align-items: center; padding: 0 18mm; border-bottom: 0.5px solid #e2e8f0; padding-bottom: 4px;">
            <span>${this.escapeHtml(options.companyName)} — ${this.escapeHtml(options.documentTitle || 'Executive Business Plan')}</span>
            <span style="font-weight: 700; color: #6366f1;">CONFIDENTIAL</span>
          </div>
        `,
        footerTemplate: `
          <style>${embeddedFontCss}</style>
          <div style="width: 100%; font-family: 'Montserrat', -apple-system, sans-serif; font-size: 8px; color: #64748b; display: flex; justify-content: space-between; align-items: center; padding: 0 18mm; border-top: 0.5px solid #e2e8f0; padding-top: 4px;">
            <div style="display: flex; align-items: center; gap: 6px;">
              <span style="font-weight: 800; color: #0f172a; letter-spacing: 0.5px;">Powered by Nexora AI</span>
              <span style="color: #cbd5e1;">|</span>
              <span>Autonomous Workforce Intelligence</span>
            </div>
            <div>
              Page <span class="pageNumber"></span> of <span class="totalPages"></span>
            </div>
          </div>
        `,
      });
      await this.writePdfAtomically(filePath, businessPlanPdfBuffer);

      const stats = await fs.stat(filePath);
      logger.info({ filePath, size: stats.size }, 'Document PDF successfully compiled');

      let emailedTo: string | undefined;
      let smtpMessageId: string | undefined;

      // If a recipient email is specified and auto-email is not suppressed, send via Zoho SMTP
      const targetEmail = options.skipAutoEmail
        ? undefined
        : options.recipientEmail || process.env.TEST_RECIPIENT_EMAIL || 'info@empiredigitals.org';
      if (targetEmail) {
        try {
          const emailSubject = `[Document Generated] ${options.companyName} — ${options.documentTitle || 'Comprehensive Business Plan'}`;
          const emailHtml = `
            <div style="font-family: 'Montserrat', sans-serif; padding: 24px; background: #0f172a; color: #f8fafc; border-radius: 12px;">
              <div style="background: linear-gradient(135deg, #06b6d4, #6366f1); padding: 14px 20px; border-radius: 8px; margin-bottom: 20px;">
                <h2 style="margin: 0; color: #ffffff; font-size: 18px;">Nexora AI Document Generation Service</h2>
              </div>
              <p>Hello,</p>
              <p>Nexora AI has completed compiling the official <strong>${this.escapeHtml(options.documentTitle || 'Business Plan')}</strong> for <strong>${this.escapeHtml(options.companyName)}</strong> on behalf of <strong>${this.escapeHtml(options.founderName)}</strong>.</p>
              <div style="background: #1e293b; padding: 16px; border-radius: 8px; border-left: 4px solid #38bdf8; margin: 16px 0;">
                <p style="margin: 4px 0;"><strong>File Name:</strong> ${fileName}</p>
                <p style="margin: 4px 0;"><strong>Document Size:</strong> ${(stats.size / 1024).toFixed(1)} KB</p>
                <p style="margin: 4px 0;"><strong>Industry / Focus:</strong> ${this.escapeHtml(options.industry || 'Music-Tech & Phygital Fashion')}</p>
                <p style="margin: 4px 0;"><strong>Target Raise:</strong> ${this.escapeHtml(options.targetRaise || '$250,000')}</p>
              </div>
              <p>The full publication PDF is attached to this email.</p>
              <hr style="border: 0; border-top: 1px solid #334155; margin: 20px 0;" />
              <p style="font-size: 12px; color: #94a3b8; text-align: center;">Powered by <strong>Nexora AI</strong> — Multi-Tenant AI Workforce Platform</p>
            </div>
          `;

          const sendResult = await sendMail({
            to: targetEmail,
            subject: emailSubject,
            html: emailHtml,
            attachments: [
              {
                filename: fileName,
                path: filePath,
              },
            ],
          });

          emailedTo = sendResult.to;
          smtpMessageId = sendResult.messageId;
          logger.info({ emailedTo, smtpMessageId }, 'Business plan PDF emailed to recipient');
        } catch (emailErr) {
          logger.warn({ err: emailErr }, 'Could not email generated PDF');
        }
      }

      const pdfBuf = await fs.readFile(filePath).catch(() => null);
      let actualPages = options.targetPages || Math.max(6, (options.customSections?.length || 3) + 2);
      if (pdfBuf) {
        try {
          const parsed = await pdfParse(pdfBuf);
          if (typeof parsed.numpages === 'number' && parsed.numpages > 0) {
            actualPages = parsed.numpages;
          }
        } catch {
          // Fall back to estimated count
        }
      }
      const firebaseUrl = pdfBuf
        ? await uploadToFirebaseStorage(`documents/${fileName}`, pdfBuf, 'application/pdf')
        : null;

      return {
        fileName,
        filePath,
        fileSizeBytes: stats.size,
        estimatedPages: actualPages,
        downloadUrl: firebaseUrl || buildSignedDocumentDownloadUrl(fileName),
        docKind: 'BUSINESS_PLAN',
        docLabel: `${options.companyName} Business Plan`,
        emailedTo,
        smtpMessageId,
        createdAt: new Date().toISOString(),
      };
    } finally {
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    }
  }

  /**
   * Assembles the complete HTML structure including Cover Page, Table of Contents,
   * extensive multi-page executive sections, financial model tables, and charts.
   */
  private buildFullDocumentHtml(options: BusinessPlanOptions): string {
    const sections = options.customSections || this.getDefaultBusinessPlanSections(options);
    const embeddedFontCss = getEmbeddedMontserratFontCss();

    const sectionsHtml = sections
      .map((sec, idx) => this.renderSectionHtml(sec, idx + 1, idx === sections.length - 1, options))
      .join('\n');

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${this.escapeHtml(options.companyName)} — Business Plan</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@300;400;500;600;700;800;900&display=swap" rel="stylesheet">
  <style>
    ${embeddedFontCss}
    @page {
      size: A4;
      margin: 20mm 16mm 22mm 16mm;
    }
    * {
      box-sizing: border-box;
      font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    body {
      font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      color: #1e293b;
      background: #ffffff;
      line-height: 1.65;
      font-size: 10.5pt;
      margin: 0;
      padding: 0;
    }
    h1, h2, h3, h4, .brand-font {
      font-family: 'Montserrat', sans-serif;
      color: #0f172a;
      font-weight: 700;
    }
    .page-break {
      page-break-after: always;
      break-after: page;
    }
    
    /* Cover Page Styling */
    .cover-page {
      min-height: 235mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 20px 12px;
      position: relative;
    }
    .section-container {
      margin-bottom: 24px;
    }
    .section-header {
      break-after: avoid;
      page-break-after: avoid;
    }
    .cover-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 2px solid #f1f5f9;
      padding-bottom: 24px;
    }
    .cover-badge {
      display: inline-block;
      background: linear-gradient(135deg, #06b6d4, #6366f1);
      color: #ffffff;
      font-family: 'Montserrat', sans-serif;
      font-size: 9pt;
      font-weight: 800;
      letter-spacing: 1.5px;
      text-transform: uppercase;
      padding: 6px 16px;
      border-radius: 999px;
      margin-bottom: 24px;
    }
    .cover-title {
      font-size: 32pt;
      font-weight: 900;
      line-height: 1.15;
      color: #0f172a;
      margin: 0 0 16px 0;
      letter-spacing: -0.5px;
    }
    .cover-subtitle {
      font-size: 14pt;
      color: #475569;
      font-weight: 400;
      line-height: 1.5;
      max-width: 650px;
      margin: 0 0 32px 0;
    }
    .cover-meta-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 20px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 24px;
      margin-top: 40px;
    }
    .cover-meta-item {
      display: flex;
      flex-direction: column;
    }
    .cover-meta-label {
      font-family: 'Montserrat', sans-serif;
      font-size: 8pt;
      font-weight: 700;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 1px;
      margin-bottom: 4px;
    }
    .cover-meta-value {
      font-size: 11pt;
      font-weight: 600;
      color: #0f172a;
    }
    .cover-footer {
      border-top: 1px solid #e2e8f0;
      padding-top: 20px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 9pt;
      color: #94a3b8;
    }

    /* Table of Contents */
    .toc-container {
      padding: 20px 0;
    }
    .toc-title {
      font-size: 22pt;
      margin-bottom: 24px;
      color: #0f172a;
      border-bottom: 3px solid #6366f1;
      padding-bottom: 8px;
      display: inline-block;
    }
    .toc-item {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      padding: 10px 0;
      border-bottom: 1px dashed #e2e8f0;
      font-size: 11pt;
    }
    .toc-item-title {
      font-weight: 600;
      color: #1e293b;
    }
    .toc-item-num {
      font-weight: 700;
      color: #6366f1;
      font-family: 'Montserrat', sans-serif;
    }

    /* Content Sections */
    .section-container {
      margin-bottom: 30px;
    }
    .section-header {
      border-bottom: 2px solid #e2e8f0;
      padding-bottom: 10px;
      margin-bottom: 18px;
    }
    .section-number {
      font-family: 'Montserrat', sans-serif;
      font-size: 10pt;
      font-weight: 800;
      color: #6366f1;
      text-transform: uppercase;
      letter-spacing: 1px;
    }
    .section-title {
      font-size: 18pt;
      margin: 4px 0 0 0;
      color: #0f172a;
    }
    .section-subheading {
      font-size: 11pt;
      color: #64748b;
      margin: 4px 0 0 0;
      font-weight: 400;
    }

    /* Metrics Grid */
    .metrics-container {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 14px;
      margin: 20px 0;
    }
    .metric-card {
      background: linear-gradient(135deg, #f8fafc, #f1f5f9);
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 16px;
      text-align: center;
    }
    .metric-value {
      font-family: 'Montserrat', sans-serif;
      font-size: 18pt;
      font-weight: 800;
      color: #0f172a;
      margin-bottom: 4px;
    }
    .metric-label {
      font-size: 8.5pt;
      color: #64748b;
      text-transform: uppercase;
      font-weight: 600;
      letter-spacing: 0.5px;
    }

    /* Callout Box */
    .callout-box {
      border-left: 4px solid #6366f1;
      background: #f8fafc;
      padding: 16px 20px;
      border-radius: 0 10px 10px 0;
      margin: 20px 0;
    }
    .callout-title {
      font-family: 'Montserrat', sans-serif;
      font-size: 11pt;
      font-weight: 700;
      color: #1e1b4b;
      margin-bottom: 6px;
    }
    .callout-text {
      margin: 0;
      color: #334155;
      font-size: 10pt;
      line-height: 1.6;
    }

    /* Data Tables */
    table.data-table {
      width: 100%;
      border-collapse: collapse;
      margin: 14px 0;
      font-size: 9.2pt;
    }
    table.data-table th {
      background: #0f172a;
      color: #ffffff;
      font-family: 'Montserrat', sans-serif;
      font-weight: 700;
      text-align: left;
      padding: 8px 12px;
      border: 1px solid #0f172a;
    }
    table.data-table td {
      padding: 7px 12px;
      border: 1px solid #e2e8f0;
      color: #1e293b;
    }
    .diagram-box svg {
      max-height: 196px !important;
    }
    table.data-table tr:nth-child(even) {
      background-color: #f8fafc;
    }

    /* Bullet List */
    ul.feature-list {
      padding-left: 20px;
      margin: 14px 0;
    }
    ul.feature-list li {
      margin-bottom: 8px;
      color: #334155;
    }
  </style>
</head>
<body>

  <!-- ==================== COVER PAGE ==================== -->
  <div class="cover-page page-break">
    <div class="cover-top">
      <img src="${NEXORA_LOGO_BASE64}" alt="Nexora AI Logo" style="height: 38px;" />
      <span style="font-family: 'Montserrat', sans-serif; font-size: 8.5pt; font-weight: 700; color: #64748b; letter-spacing: 1px;">INVESTOR MEMORANDUM</span>
    </div>

    <div style="margin-top: 60px;">
      <div class="cover-badge">${this.escapeHtml(options.industry || 'TECHNOLOGY VENTURE')}</div>
      <h1 class="cover-title">${this.escapeHtml(options.documentTitle || `${options.companyName} Comprehensive Business Plan`)}</h1>
      <p class="cover-subtitle">${this.escapeHtml(options.subtitle || 'Executive Strategy, Live Market Traction, Financial Projections & Pre-Seed Investment Roadmap')}</p>
    </div>

    <div>
      <div class="cover-meta-grid">
        <div class="cover-meta-item">
          <span class="cover-meta-label">Ventures / Company</span>
          <span class="cover-meta-value">${this.escapeHtml(options.companyName)}</span>
        </div>
        <div class="cover-meta-item">
          <span class="cover-meta-label">Founder & Lead Executive</span>
          <span class="cover-meta-value">${this.escapeHtml(options.founderName)}</span>
        </div>
        <div class="cover-meta-item">
          <span class="cover-meta-label">Headquarters / Market</span>
          <span class="cover-meta-value">${this.escapeHtml(options.location || 'Sandton, Johannesburg, South Africa')}</span>
        </div>
        <div class="cover-meta-item">
          <span class="cover-meta-label">Capital Requirement</span>
          <span class="cover-meta-value" style="color: #6366f1; font-weight: 800;">${this.escapeHtml(options.targetRaise || '$250,000 Pre-Seed Round')}</span>
        </div>
      </div>

      <div class="cover-footer">
        <span>Prepared via Nexora AI Autonomous Workforce</span>
        <span>Date: ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}</span>
      </div>
    </div>
  </div>

  <!-- ==================== TABLE OF CONTENTS ==================== -->
  <div class="toc-container page-break">
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px;">
      <h2 class="toc-title" style="margin: 0;">Table of Contents</h2>
      <img src="${NEXORA_ICON_BASE64}" style="width: 28px; height: 28px;" />
    </div>

    ${sections
      .map(
        (sec, i) => `
      <div class="toc-item">
        <span class="toc-item-title">${i + 1}. ${this.escapeHtml(sec.title.replace(/^\d+\.\s*/, ''))}</span>
        <span class="toc-item-num">Page ${i + 3}</span>
      </div>
    `,
      )
      .join('')}
  </div>

  <!-- ==================== CONTENT SECTIONS ==================== -->
  ${sectionsHtml}

</body>
</html>
    `.trim();
  }

  private renderSectionHtml(
    section: DocumentSection,
    index: number,
    isLast = false,
    options?: BusinessPlanOptions,
  ): string {
    const metricsHtml = section.metricsGrid
      ? `
      <div class="metrics-container" style="grid-template-columns: repeat(${Math.min(4, Math.max(1, section.metricsGrid.length))}, 1fr);">
        ${section.metricsGrid
          .map(
            (m) => `
          <div class="metric-card">
            <div class="metric-value">${this.escapeHtml(m.value)}</div>
            <div class="metric-label">${this.escapeHtml(m.label)}</div>
            ${m.change ? `<div style="font-size: 8pt; color: #10b981; font-weight: 700; margin-top: 4px;">${this.escapeHtml(m.change)}</div>` : ''}
          </div>
        `,
          )
          .join('')}
      </div>
    `
      : '';

    const diagram = inferInvestorDiagramSvg({
      companyName: options?.companyName || 'Venture',
      targetRaise: options?.targetRaise,
      fundingStage: options?.subtitle?.match(/\b(Idea|MVP|Pre-Seed|Seed|Series\s*A|Growth)\b/i)?.[1] || 'Seed',
      kickerOrSection: section.title,
      title: `${section.title} ${section.subheading || ''}`,
      bullets: section.bulletPoints,
      metrics: section.metricsGrid,
      tableData: section.tableData,
      dark: false,
    });
    const diagramHtml = diagram ? `<div style="margin: 16px 0; page-break-inside: avoid;">${diagram.html}</div>` : '';

    const calloutHtml = section.calloutBox
      ? `
      <div class="callout-box">
        <div class="callout-title">${this.escapeHtml(section.calloutBox.title)}</div>
        <p class="callout-text">${this.escapeHtml(section.calloutBox.text)}</p>
      </div>
    `
      : '';

    const tableHtml = section.tableData
      ? `
      <table class="data-table">
        <thead>
          <tr>
            ${section.tableData.headers.map((h) => `<th>${this.escapeHtml(h)}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${section.tableData.rows
            .map(
              (row) => `
            <tr>
              ${row.map((cell) => `<td>${this.escapeHtml(cell)}</td>`).join('')}
            </tr>
          `,
            )
            .join('')}
        </tbody>
      </table>
    `
      : '';

    const bulletsHtml = section.bulletPoints
      ? `
      <ul class="feature-list">
        ${section.bulletPoints.map((b) => `<li>${this.escapeHtml(b)}</li>`).join('')}
      </ul>
    `
      : '';

    return `
      <div class="section-container${!isLast ? ' page-break' : ''}">
        <div class="section-header">
          <div class="section-number">Section ${index}</div>
          <h2 class="section-title">${this.escapeHtml(section.title.replace(/^\d+\.\s*/, ''))}</h2>
          ${section.subheading ? `<p class="section-subheading">${this.escapeHtml(section.subheading)}</p>` : ''}
        </div>

        <div>
          <p style="white-space: pre-line;">${this.escapeHtml(section.content)}</p>
          ${metricsHtml}
          ${diagramHtml}
          ${calloutHtml}
          ${tableHtml}
          ${bulletsHtml}
        </div>
      </div>
    `;
  }

  private getDefaultBusinessPlanSections(options: BusinessPlanOptions): DocumentSection[] {
    const company = options.companyName || 'Client Venture';
    const founder = options.founderName || 'Founder';
    const industry = options.industry || 'Technology & Services';
    const region = options.location || 'Regional & Global Markets';
    const raise = options.targetRaise || 'Growth Capital';

    return [
      {
        title: '1. Executive Summary & Strategic Vision',
        subheading: `Investment overview, commercial wedge & operating roadmap for ${company}`,
        content: `${company}, led by ${founder}, is addressing high-friction operational bottlenecks across ${industry} in ${region}. Existing market workflows rely on manual intermediaries, fragmented communication, and high administrative overhead that slow growth and erode customer retention.\n\nBy unifying structured digital execution, automated workflow orchestration, and transparent delivery analytics in a single platform, ${company} compresses turnaround time from weeks to minutes while maintaining institutional-grade quality and capital efficiency.`,
        metricsGrid: [
          { label: 'Target Capital', value: raise },
          { label: 'Primary Market', value: region },
          { label: 'Core Sector', value: industry },
        ],
        calloutBox: {
          title: 'Core Strategic Thesis',
          text: `${company} pairs immediate operational relief with recurring, high-margin software economics designed to compound across ${region}.`,
          type: 'highlight',
        },
      },
      {
        title: '2. Problem Statement & Solution Architecture',
        subheading: 'Eliminating manual bottlenecks and fragmented point tools',
        content: `Across ${region}, growing businesses and professionals inside ${industry} lose measurable time and revenue to disconnected spreadsheets, slow manual approvals, and inconsistent service delivery. Legacy providers are either priced exclusively for large enterprises or remain entirely unautomated.\n\n${company} replaces ad-hoc manual coordination with a repeatable end-to-end execution workflow tailored to real local operating realities.`,
        bulletPoints: [
          `Direct self-serve onboarding built for fast time-to-value across ${region}.`,
          'Automated document generation, workflow routing, and compliance verification.',
          'Audit-ready tracking and reporting from first customer touchpoint through completion.',
        ],
      },
      {
        title: '3. Market Opportunity (TAM / SAM / SOM)',
        subheading: `Bottom-up demand across ${region}`,
        content: `Adoption of digital workflow automation across ${industry} is accelerating as organizations prioritize productivity and cost discipline. ${company} targets an accessible initial beachhead within ${region} before expanding into adjacent regional hubs.`,
        tableData: {
          headers: ['Tier', 'Scope', '36-Month Focus'],
          rows: [
            ['TAM', `Global ${industry} spend`, '$120B+ annual software & services addressable demand'],
            ['SAM', `${region} digital workflow buyers`, '$3.2B+ actively modernizing operations'],
            ['SOM', 'Initial 36-month target capture', '0.5%–1.5% wedge across core priority segments'],
          ],
        },
      },
      {
        title: '4. Competitive Landscape & Defensibility',
        subheading: 'Positioning against manual agencies and rigid enterprise software',
        content: `${company} occupies a distinct middle ground between expensive enterprise suites and slow human consultancies, combining rapid delivery speed with accessible localized pricing.`,
        tableData: {
          headers: ['Dimension', company, 'Manual Consultancies', 'Legacy Enterprise Suites'],
          rows: [
            ['Turnaround Speed', 'Minutes (automated)', 'Weeks', 'Months of setup'],
            ['Affordability', 'Usage + SaaS tiers', 'High retainer fees', 'Annual seat lock-in'],
            ['Local Adaptability', `Built for ${region}`, 'Inconsistent', 'Low localization'],
          ],
        },
      },
      {
        title: '5. Go-To-Market & Customer Acquisition Engine',
        subheading: 'Repeatable organic, partner, and direct sales channels',
        content: `Customer acquisition combines low-friction direct digital onboarding, referral incentives driven by completed deliverables, and targeted B2B channel partnerships across ${region}.`,
        bulletPoints: [
          'Product-led referrals generated every time a customer shares a finished deliverable.',
          'Direct outbound and ecosystem partnerships with industry associations and incubators.',
          'Clear pay-per-outcome entry point converting active users into recurring accounts.',
        ],
      },
      {
        title: '6. Business Model & Unit Economics',
        subheading: 'Blended transactional and recurring SaaS revenue streams',
        content: `${company} monetizes through predictable recurring subscriptions alongside outcome-based usage packages, delivering healthy gross margins above 75% after cloud infrastructure and fulfillment costs.`,
        metricsGrid: [
          { label: 'Target Gross Margin', value: '75%–82%' },
          { label: 'LTV : CAC Target', value: '>= 4.0x' },
          { label: 'Payback Window', value: '< 4 Months' },
        ],
      },
      {
        title: '7. Operational Scaling, Risk Mitigation & Governance',
        subheading: 'Reliability, quality control, and regulatory safeguards',
        content: `To protect customer trust at scale, ${company} enforces strict tenant data isolation, transparent audit logging, and human-in-the-loop review gates on high-stakes outputs.`,
        tableData: {
          headers: ['Risk Category', 'Mitigation Control', 'Owner'],
          rows: [
            ['Delivery Quality', 'Automated verification + structured templates', 'Product & QA'],
            ['Customer Churn', 'Outcome tracking & proactive engagement nudges', 'Customer Success'],
            ['Data Security', 'Tenant isolation & encrypted credential storage', 'Engineering'],
          ],
        },
      },
      {
        title: '8. Execution Roadmap & Capital Allocation',
        subheading: `18-month milestones and disciplined deployment of ${raise}`,
        content: `Capital raised (${raise}) is allocated directly toward core product engineering, customer acquisition across ${region}, and operational resilience to reach sustainable scale.`,
        tableData: {
          headers: ['Allocation Pillar', 'Share', 'Key 18-Month Deliverable'],
          rows: [
            ['Product & Engineering', '45%', 'Platform automation, reliability & API integrations'],
            ['Growth & GTM', '35%', 'Direct acquisition, partnerships & regional expansion'],
            ['Operations & Compliance', '20%', 'Customer support, legal readiness & runway buffer'],
          ],
        },
      },
    ];
  }

  /**
   * Parses a compiled Markdown CV (e.g. generated by OpenClaw) into structured CvPdfOptions
   * and compiles it into a real PDF file via Headless Chrome.
   */
  public async generateCvPdfFromMarkdown(
    markdownText: string,
    fallback: { candidateName?: string; email?: string; phone?: string; location?: string } = {},
  ): Promise<GeneratedDocumentResult> {
    const clean = markdownText.replace(/\r\n/g, '\n');

    const extractSection = (headingPattern: RegExp): string => {
      const lines = clean.split('\n');
      let capturing = false;
      let capturedLevel = 2;
      const collected: string[] = [];
      for (const line of lines) {
        const headingMatch = line.match(/^(#{1,3})\s+(.+)/);
        if (headingMatch) {
          const level = headingMatch[1]!.length;
          if (capturing) {
            // Only stop when we reach a heading of the SAME or HIGHER level (e.g. ## stops at ## or #, NOT at ###)
            if (level <= capturedLevel) break;
          } else if (headingPattern.test(headingMatch[2]!)) {
            capturing = true;
            capturedLevel = level;
            continue;
          }
        }
        if (capturing) {
          if (/^---+$/.test(line.trim())) break;
          collected.push(line);
        }
      }
      return collected.join('\n').trim();
    };

    const nameMatch = clean.match(/CURRICULUM\s+VITAE\s*[—–-]\s*([^\n#*]+)/i);
    const candidateName = (nameMatch?.[1] || fallback.candidateName || 'Candidate').trim();

    const targetRoleSec = extractSection(/Target\s+Role|Target\s+Position/i);
    const roleInlineMatch = clean.match(/\*\*Target\s+(?:Role|Position):\*\*\s*([^|\n]+)/i);
    const targetRole = (
      targetRoleSec.split('\n').find((l) => l.trim())?.replace(/\*\*/g, '') ||
      roleInlineMatch?.[1] ||
      'Senior Software Developer'
    ).trim();

    const locationSec = extractSection(/Location/i);
    const locInlineMatch = clean.match(/\*\*(?:Target\s+)?Location:\*\*\s*([^\n]+)/i);
    const location = (
      locationSec.split('\n').find((l) => l.trim())?.replace(/\*\*/g, '') ||
      locInlineMatch?.[1] ||
      fallback.location ||
      'South Africa / Remote'
    ).trim();

    const email =
      clean.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/)?.[0] ||
      fallback.email ||
      '';
    const phone =
      clean.match(/(?:\+?\d[\d\s\-()]{7,16}\d)/)?.[0]?.trim() ||
      fallback.phone ||
      '';

    const summarySec = extractSection(/Professional\s+Summary/i);
    const summary =
      summarySec.replace(/\s+/g, ' ').trim() ||
      `${targetRole} with strong experience delivering scalable web and mobile applications.`;

    const skillsSec = extractSection(/Skills|Competencies/i);
    const skills = skillsSec
      .split(/\n|,/)
      .map((s) => s.replace(/^[-•*]\s*/, '').replace(/\*\*[^*]+:\*\*\s*/g, '').replace(/^[A-Za-z\s&]+:\s*/, '').trim())
      .filter((s) => s.length >= 2 && s.length <= 50)
      .slice(0, 20);

    const expSec = extractSection(/Experience/i);
    const experienceItems: CvPdfOptions['experienceItems'] = [];
    if (expSec) {
      const hasSubheadings = /^###\s+/m.test(expSec);
      const blocks = hasSubheadings
        ? expSec.split(/\n(?=###\s+)/).filter((b) => b.trim())
        : expSec.split(/\n(?=(?:\*\*)?[A-Z0-9][^\n]*(?:\n[^\n]*\|[^\n]*|\s+[—–-]\s+[^\n]*))/).filter((b) => b.trim());

      for (const block of blocks) {
        const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
        if (lines.length === 0) continue;
        const bullets = lines
          .filter((l) => /^[-•*]/.test(l))
          .map((l) => l.replace(/^[-•*]\s*/, '').replace(/\*\*/g, '').trim());
        const headerLines = lines.filter((l) => !/^[-•*]/.test(l));
        const firstLine = (headerLines[0] || '').replace(/^###\s+/, '').replace(/\*\*/g, '').trim();
        const secondLine = (headerLines[1] || '').replace(/\*\*/g, '').replace(/\*/g, '').trim();

        let company = firstLine;
        let role = targetRole;
        let period = '';

        if (/\s+[—–-]\s+/.test(firstLine)) {
          const [compPart, rolePart] = firstLine.split(/\s+[—–-]\s+/);
          company = compPart?.trim() || firstLine;
          role = rolePart?.trim() || targetRole;
        }

        if (secondLine) {
          if (secondLine.includes('|')) {
            const [rPart, pPart] = secondLine.split('|').map((p) => p.trim());
            if (rPart && !/\d{4}/.test(rPart)) role = rPart;
            period = pPart || secondLine;
          } else {
            period = secondLine;
          }
        }

        experienceItems.push({
          company: company || 'Employer',
          role: role || targetRole,
          period,
          highlights: bullets.length > 0 ? bullets : ['Delivered production software solutions.'],
        });
      }
    }
    if (experienceItems.length === 0) {
      experienceItems.push({
        role: targetRole,
        company: 'Verified Industry Experience',
        highlights: ['Engineered and delivered production web and mobile applications.'],
      });
    }

    const eduSec = extractSection(/Education/i);
    const educationItems: CvPdfOptions['educationItems'] = [];
    const eduLines = eduSec
      .split('\n')
      .map((l) => l.replace(/^[-•*]\s*/, '').replace(/\*\*/g, '').trim())
      .filter(Boolean);
    if (eduLines.length > 0) {
      educationItems.push({
        qualification: eduLines[0]!,
        institution: eduLines[1]?.replace(/^Field:\s*/i, '') || '',
      });
    } else {
      educationItems.push({
        qualification: 'Diploma / Degree in Information Technology',
        institution: '',
      });
    }

    return this.generateCvPdf({
      candidateName,
      targetRole,
      email,
      phone,
      location,
      summary,
      skills: skills.length > 0 ? skills : ['React.js', 'React Native', 'Node.js', 'TypeScript', 'AWS'],
      experienceItems,
      educationItems,
    });
  }

  /**
   * Generates an ATS-friendly, publication-grade Executive CV / Academic CV PDF using Headless Chrome
   * with embedded Montserrat typography matching the Nexora AI web app.
   */
  public async generateCvPdf(options: CvPdfOptions): Promise<GeneratedDocumentResult> {
    await fs.mkdir(this.docsDir, { recursive: true });

    const safeName = (options.candidateName || 'candidate')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .toLowerCase();
    const prefix = options.isAcademic ? 'academic_cv' : 'cv';
    const fileName = `${safeName}_${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.pdf`;

    const accent = options.isAcademic ? '#6d28d9' : '#2563eb';
    const accentLightBg = options.isAcademic ? '#f5f3ff' : '#eff6ff';
    const accentBorder = options.isAcademic ? '#ddd6fe' : '#bfdbfe';
    const accentText = options.isAcademic ? '#5b21b6' : '#1d4ed8';
    const headerGrad = options.isAcademic
      ? 'linear-gradient(135deg, #0f172a 0%, #312e81 60%, #5b21b6 100%)'
      : 'linear-gradient(135deg, #0f172a 0%, #1e3a8a 65%, #1d4ed8 100%)';

    const rawContactParts = [
      options.address,
      options.location &&
      (!options.address || !options.address.toLowerCase().includes(options.location.toLowerCase()))
        ? options.location
        : undefined,
      options.email,
      options.phone,
      options.portfolioUrl,
    ].filter((v): v is string => Boolean(v && v.trim() && v.trim() !== 'Not provided'));
    const contactParts = Array.from(new Set(rawContactParts.map((s) => s.trim())));

    const personalDetailsHtml =
      options.personalDetails && options.personalDetails.length > 0
        ? `
      <div class="section-title">Personal Information</div>
      <div class="personal-grid">
        ${options.personalDetails
          .filter((d) => d?.label && d?.value)
          .slice(0, 8)
          .map(
            (d) => `
          <div class="personal-item">
            <span class="personal-label">${this.escapeHtml(d.label)}:</span>
            <span class="personal-value">${this.escapeHtml(d.value)}</span>
          </div>`,
          )
          .join('')}
      </div>`
        : '';

    const skillsHtml = options.skills
      .map(
        (s) =>
          `<span style="display:inline-block;background:${accentLightBg};color:${accentText};border:1px solid ${accentBorder};padding:3.5px 9.5px;border-radius:999px;font-size:9.8px;font-weight:600;margin:0 5px 5px 0;">${this.escapeHtml(s)}</span>`,
      )
      .join('');

    const expHtml = options.experienceItems
      .map(
        (exp) => `
        <div class="exp-item">
          <div class="exp-top">
            <div>
              <span class="exp-role">${this.escapeHtml(exp.role)}</span>
              <span class="exp-sep"> — </span>
              <span class="exp-company">${this.escapeHtml(exp.company)}</span>
            </div>
            ${exp.period ? `<span class="exp-period">${this.escapeHtml(exp.period)}</span>` : ''}
          </div>
          <ul class="exp-bullets">
            ${exp.highlights.map((h) => `<li>${this.escapeHtml(h)}</li>`).join('')}
          </ul>
        </div>`,
      )
      .join('');

    const projectsHtml =
      options.projects && options.projects.length > 0
        ? `
      <div class="section-title${options.requestedPages && options.requestedPages >= 2 ? ' projects-section-title' : ''}">${options.isAcademic ? 'Research & Key Academic Projects' : 'Key Projects & Portfolio'}</div>
      <div class="projects-list">
        ${options.projects
          .slice(0, 6)
          .map(
            (proj) => `
          <div class="project-entry">
            <div class="exp-top">
              <div>
                <span class="exp-role">${this.escapeHtml(proj.name)}</span>
                ${proj.role ? `<span class="exp-sep"> — </span><span class="exp-company">${this.escapeHtml(proj.role)}</span>` : ''}
              </div>
              ${proj.url ? `<span class="project-url">${this.escapeHtml(proj.url)}</span>` : ''}
            </div>
            ${proj.tech ? `<div class="project-tech">Stack: ${this.escapeHtml(proj.tech)}</div>` : ''}
            <div class="project-desc">${this.escapeHtml(proj.description)}</div>
            ${
              proj.highlights && proj.highlights.length > 0
                ? `<ul class="exp-bullets">${proj.highlights.map((h) => `<li>${this.escapeHtml(h)}</li>`).join('')}</ul>`
                : ''
            }
          </div>`,
          )
          .join('')}
      </div>`
        : '';

    const eduHtml = options.educationItems
      .map(
        (edu) => `
        <div class="edu-row">
          <div>
            <strong style="color:#0f172a;">${this.escapeHtml(edu.qualification)}</strong>
            ${edu.institution ? `<span style="color:#475569;"> — ${this.escapeHtml(edu.institution)}</span>` : ''}
          </div>
          ${edu.year ? `<span class="edu-year">${this.escapeHtml(edu.year)}</span>` : ''}
        </div>`,
      )
      .join('');

    const certsHtml =
      options.certifications && options.certifications.length > 0
        ? `
      <div class="section-title">Certifications & Honours</div>
      <ul class="exp-bullets" style="margin-top:4px;">
        ${options.certifications.map((c) => `<li>${this.escapeHtml(c)}</li>`).join('')}
      </ul>`
        : '';

    const embeddedFontCss = getEmbeddedMontserratFontCss();
    const isMultiPage = (options.requestedPages || 1) >= 2;
    const isCompactOnePage = options.requestedPages === 1;

    const buildCvHtml = (forceExpandedForMultiPage = false): string => {
      const bodyFontSize = forceExpandedForMultiPage
        ? '11px'
        : isMultiPage
          ? '10.6px'
          : isCompactOnePage
            ? '9.8px'
            : '10.2px';
      const bodyLineHeight = forceExpandedForMultiPage ? '1.72' : isMultiPage ? '1.62' : '1.5';
      const itemGap = forceExpandedForMultiPage ? '15px' : isMultiPage ? '13px' : '10px';
      const sectionGap = forceExpandedForMultiPage ? '16px 0 9px 0' : isMultiPage ? '14px 0 8px 0' : '12px 0 7px 0';
      const projectPageBreak = forceExpandedForMultiPage ? 'page-break-before: always;' : '';

      return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    ${embeddedFontCss}
    html, body, * { box-sizing: border-box; font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { color: #0f172a; margin: 0; padding: 0; font-size: ${bodyFontSize}; line-height: ${bodyLineHeight}; }
    .hero { background: ${headerGrad}; color: #ffffff; padding: 18px 22px; border-radius: 10px; margin-bottom: 14px; }
    .hero-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
    .name { font-size: 22px; font-weight: 800; color: #ffffff; margin: 0; letter-spacing: -0.35px; }
    .role { font-size: 11px; font-weight: 700; color: #7dd3fc; margin: 4px 0 0 0; text-transform: uppercase; letter-spacing: 0.9px; }
    .contact-bar { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(148,163,184,0.28); font-size: 9.6px; color: #e2e8f0; }
    .summary-box { background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid ${accent}; border-radius: 0 8px 8px 0; padding: 10px 14px; font-size: ${bodyFontSize}; color: #334155; line-height: ${bodyLineHeight}; margin-bottom: 12px; }
    .section-title { font-size: 10.2px; font-weight: 800; color: #0f172a; text-transform: uppercase; letter-spacing: 1px; border-bottom: 1.5px solid #e2e8f0; padding-bottom: 4px; margin: ${sectionGap}; display: flex; align-items: center; gap: 7px; }
    .section-title::before { content: ''; display: inline-block; width: 7px; height: 7px; border-radius: 2px; background: ${accent}; }
    .projects-section-title { ${projectPageBreak} }
    .exp-item { margin-bottom: ${itemGap}; page-break-inside: avoid; }
    .exp-top { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
    .exp-role { font-size: 11.4px; font-weight: 800; color: #0f172a; }
    .exp-sep { color: #94a3b8; }
    .exp-company { font-size: 11.2px; font-weight: 700; color: ${accent}; }
    .exp-period { font-size: 9.6px; font-weight: 700; color: #475569; background: #f1f5f9; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
    .exp-bullets { margin: 5px 0 0 16px; padding: 0; font-size: ${bodyFontSize}; color: #334155; line-height: ${bodyLineHeight}; }
    .exp-bullets li { margin-bottom: 3.5px; }
    .projects-list { display: flex; flex-direction: column; gap: 10px; margin-bottom: 6px; }
    .project-entry { background: #f8fafc; border: 1px solid #e2e8f0; border-left: 3px solid ${accent}; border-radius: 0 8px 8px 0; padding: 10px 13px; page-break-inside: avoid; }
    .project-url { font-size: 9.2px; font-weight: 600; color: ${accentText}; white-space: nowrap; }
    .project-desc { font-size: ${bodyFontSize}; color: #334155; line-height: ${bodyLineHeight}; margin-top: 4px; }
    .project-tech { font-size: 9.2px; font-weight: 700; color: ${accent}; margin-top: 3px; }
    .edu-row { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; margin-bottom: 7px; font-size: ${bodyFontSize}; page-break-inside: avoid; }
    .edu-year { font-size: 9.6px; font-weight: 700; color: #64748b; white-space: nowrap; }
    .personal-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px 16px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 9px 13px; margin-bottom: 10px; font-size: 9.6px; }
    .personal-item { display: flex; gap: 5px; align-items: baseline; }
    .personal-label { font-weight: 700; color: #0f172a; white-space: nowrap; }
    .personal-value { color: #334155; }
  </style>
</head>
<body>
  <div class="hero">
    <div class="hero-top">
      <div>
        <h1 class="name">${this.escapeHtml(options.candidateName)}</h1>
        <div class="role">${this.escapeHtml(options.targetRole)}</div>
      </div>
      <div style="font-size:8.5px;font-weight:700;letter-spacing:1.1px;text-transform:uppercase;color:#cbd5e1;opacity:0.85;">
        ${options.isAcademic ? 'ACADEMIC CV' : 'CURRICULUM VITAE'}
      </div>
    </div>
    ${contactParts.length > 0 ? `<div class="contact-bar">${contactParts.map((p) => `<span>${this.escapeHtml(p)}</span>`).join('<span style="opacity:0.55;"> • </span>')}</div>` : ''}
  </div>

  ${personalDetailsHtml}

  <div class="section-title">Professional Summary</div>
  <div class="summary-box">${this.escapeHtml(options.summary)}</div>

  <div class="section-title">${options.isAcademic ? 'Research Domains & Core Skills' : 'Core Competencies & Technical Skills'}</div>
  <div style="margin-top:4px;margin-bottom:4px;">${skillsHtml}</div>

  <div class="section-title">${options.isAcademic ? 'Academic, Research & Work Experience' : 'Work Experience'}</div>
  ${expHtml}

  ${projectsHtml}

  <div class="section-title">Education & Qualifications</div>
  ${eduHtml}

  ${certsHtml}
</body>
</html>`;
    };

    let res = await this.renderHtmlToPdf(
      buildCvHtml(false),
      fileName,
      `${options.isAcademic ? 'Academic CV' : 'Curriculum Vitae'} — ${options.candidateName}`,
      { hideBrandFooter: true },
    );

    if (isMultiPage && res.estimatedPages < (options.requestedPages || 2)) {
      res = await this.renderHtmlToPdf(
        buildCvHtml(true),
        fileName,
        `${options.isAcademic ? 'Academic CV' : 'Curriculum Vitae'} — ${options.candidateName}`,
        { hideBrandFooter: true },
      );
    }

    return {
      ...res,
      docKind: 'CV',
      docLabel: options.isAcademic
        ? `${options.candidateName} — Academic CV`
        : `${options.candidateName} — Executive CV`,
      meta: {
        candidateName: options.candidateName,
        targetRole: options.targetRole,
      },
    };
  }

  /**
   * Generates a clean, institutional-grade Scholarship Statement of Purpose / Motivation Letter PDF
   * in embedded Montserrat with an Academic-to-Impact SVG Journey Diagram and structured review sections.
   */
  public async generateScholarshipSopPdf(
    options: ScholarshipSopOptions,
  ): Promise<GeneratedDocumentResult> {
    await fs.mkdir(this.docsDir, { recursive: true });

    const safeName = (options.applicantName || 'scholar')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .toLowerCase();
    const fileName = `scholarship_sop_${safeName}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.pdf`;

    const journeySvg = buildArchitectureFlowSvg({
      companyName: options.applicantName,
      caption: `${options.applicantName} — Academic & Impact Pathway`,
      steps:
        options.journeySteps && options.journeySteps.length >= 4
          ? options.journeySteps
          : [
              {
                title: 'Academic Foundation',
                subtitle: options.currentInstitution || 'Verified prior degree & analytical rigor',
              },
              {
                title: options.studyLevel || "Master's Programme",
                subtitle: `${options.fieldOfStudy} in ${options.targetCountry}`,
              },
              {
                title: 'Research & Leadership',
                subtitle: 'Applied research, innovation & community leadership',
              },
              {
                title: 'Long-Term Impact',
                subtitle: 'High-leverage contribution to home region & global field',
              },
            ],
      dark: false,
    });

    const contactChips = [
      options.nationality ? `Nationality: ${options.nationality}` : '',
      options.email || '',
      options.phone || '',
    ].filter(Boolean);

    const sectionsHtml = options.sections
      .map(
        (sec, idx) => `
      <div class="sop-section">
        <div class="sop-sec-head">
          <span class="sop-sec-num">0${idx + 1}</span>
          <h2>${this.escapeHtml(sec.title.replace(/^\d+\.\s*/, ''))}</h2>
        </div>
        <p style="white-space:pre-line;">${this.escapeHtml(sec.body)}</p>
        ${
          sec.bullets && sec.bullets.length > 0
            ? `<ul class="sop-bullets">${sec.bullets.map((b) => `<li>${this.escapeHtml(b)}</li>`).join('')}</ul>`
            : ''
        }
      </div>`,
      )
      .join('\n');

    const dateStr = new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    const htmlContent = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; margin: 0; padding: 0; line-height: 1.62; }
    .hero { background: linear-gradient(135deg, #0f172a 0%, #312e81 55%, #6d28d9 100%); color: #ffffff; padding: 22px 24px; border-radius: 12px; margin-bottom: 14px; }
    .hero-badge { display: inline-block; font-size: 8.8px; font-weight: 800; letter-spacing: 1.2px; text-transform: uppercase; color: #c4b5fd; background: rgba(255,255,255,0.1); border: 1px solid rgba(196,181,253,0.35); padding: 4px 11px; border-radius: 999px; margin-bottom: 8px; }
    .hero-title { font-size: 20px; font-weight: 800; margin: 0 0 5px 0; letter-spacing: -0.3px; color: #ffffff; }
    .hero-sub { font-size: 11px; color: #e2e8f0; margin: 0; font-weight: 500; }
    .hero-contact { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 12px; padding-top: 10px; border-top: 1px solid rgba(255,255,255,0.18); font-size: 9.5px; color: #cbd5e1; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
    .kpi { background: #f8fafc; border: 1px solid #e2e8f0; border-top: 3px solid #6d28d9; border-radius: 8px; padding: 8px 10px; }
    .kpi-lbl { font-size: 8px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.7px; color: #64748b; }
    .kpi-val { font-size: 10.5px; font-weight: 800; color: #0f172a; margin-top: 3px; }
    .diagram-box svg { max-height: 158px !important; }
    .sop-section { margin-top: 14px; }
    .sop-sec-head { display: flex; align-items: center; gap: 8px; border-bottom: 1.5px solid #e2e8f0; padding-bottom: 4px; margin-bottom: 8px; break-after: avoid; page-break-after: avoid; }
    .sop-sec-num { font-size: 9.5px; font-weight: 800; color: #6d28d9; background: #f5f3ff; border: 1px solid #ddd6fe; padding: 2px 7px; border-radius: 999px; }
    .sop-sec-head h2 { font-size: 11.5px; font-weight: 800; color: #0f172a; text-transform: uppercase; letter-spacing: 0.6px; margin: 0; }
    .sop-section p { font-size: 10px; color: #334155; margin: 0 0 7px 0; text-align: justify; }
    .sop-bullets { margin: 4px 0 6px 16px; padding: 0; font-size: 9.8px; color: #334155; }
    .sop-bullets li { margin-bottom: 3.5px; }
    .callout { margin-top: 14px; padding: 11px 14px; border-radius: 0 10px 10px 0; border-left: 4px solid #6d28d9; background: #f5f3ff; font-size: 10px; font-weight: 600; color: #1e1b4b; page-break-inside: avoid; }
    .sig-block { margin-top: 16px; padding-top: 12px; border-top: 1px solid #e2e8f0; display: flex; justify-content: space-between; align-items: flex-end; font-size: 10px; color: #475569; page-break-inside: avoid; }
    .sig-name { font-size: 12.5px; font-weight: 800; color: #0f172a; margin-top: 4px; }
  </style>
</head>
<body>
  <div class="hero">
    <div class="hero-badge">Statement of Purpose &amp; Scholarship Motivation Dossier</div>
    <h1 class="hero-title">${this.escapeHtml(options.applicantName)}</h1>
    <p class="hero-sub">${this.escapeHtml(options.headline)}</p>
    ${contactChips.length > 0 ? `<div class="hero-contact">${contactChips.map((c) => `<span>${this.escapeHtml(c)}</span>`).join('')}</div>` : ''}
  </div>

  <div class="kpi-grid">
    <div class="kpi"><div class="kpi-lbl">Target Degree</div><div class="kpi-val">${this.escapeHtml(options.studyLevel)}</div></div>
    <div class="kpi"><div class="kpi-lbl">Field of Study</div><div class="kpi-val">${this.escapeHtml(options.fieldOfStudy)}</div></div>
    <div class="kpi"><div class="kpi-lbl">Destination</div><div class="kpi-val">${this.escapeHtml(options.targetCountry)}</div></div>
    <div class="kpi"><div class="kpi-lbl">Academic Merit</div><div class="kpi-val">${this.escapeHtml(options.academicStanding || 'Honours / Strong Standing')}</div></div>
  </div>

  ${journeySvg}

  ${sectionsHtml}

  ${options.calloutHighlight ? `<div class="callout">${this.escapeHtml(options.calloutHighlight)}</div>` : ''}

  <div class="sig-block">
    <div>
      <div>Respectfully submitted,</div>
      <div class="sig-name">${this.escapeHtml(options.applicantName)}</div>
      <div>${this.escapeHtml([options.email, options.phone].filter(Boolean).join(' • '))}</div>
    </div>
    <div style="text-align:right;color:#64748b;">
      <div>Date: <strong>${this.escapeHtml(dateStr)}</strong></div>
      <div>Prepared for Scholarship Selection Committee</div>
    </div>
  </div>
</body>
</html>`;

    const res = await this.renderHtmlToPdf(
      htmlContent,
      fileName,
      `Statement of Purpose — ${options.applicantName}`,
      { hideBrandFooter: true },
    );
    return {
      ...res,
      estimatedPages: 2,
      docKind: 'OTHER',
      docLabel: `${options.applicantName} — Statement of Purpose (SOP)`,
    };
  }

  /**
   * Generates a publication-grade International Relocation & Visa Pathway Dossier PDF
   * tailored for ANY profession (Nursing, Caregiving, Teaching, Trades, Finance, Tech)
   * using embedded Montserrat typography + 4-stage Relocation Roadmap SVG diagram.
   */
  public async generateRelocationDossierPdf(
    options: RelocationDossierOptions,
  ): Promise<GeneratedDocumentResult> {
    await fs.mkdir(this.docsDir, { recursive: true });
    const safeName = (options.applicantName || 'applicant')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .toLowerCase();
    const safeDest = (options.destinationCountry || 'abroad')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .toLowerCase()
      .slice(0, 20);
    const fileName = `${safeName}_relocation_dossier_${safeDest}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.pdf`;

    const primaryPathway = options.pathways[0]?.pathwayName || 'Skilled Employer Visa';

    const roadmapSvg = buildArchitectureFlowSvg({
      companyName: options.applicantName,
      caption: 'INTERNATIONAL RELOCATION, LICENSING & SPONSORSHIP ROADMAP',
      steps:
        options.roadmapSteps && options.roadmapSteps.length >= 4
          ? options.roadmapSteps
          : [
              { title: 'Licensing & Checks', subtitle: 'Verify credentials, language score & clearances' },
              { title: 'Sponsor Matching', subtitle: `Licensed ${options.destinationCountry} employer offer` },
              { title: 'Visa Filing', subtitle: 'CoS / Permit submission & biometrics approval' },
              { title: 'Arrival & Setup', subtitle: 'Relocation onboarding, registration & start' },
            ],
      dark: false,
    });

    const contactChips = [
      `Nationality: ${options.nationality}`,
      options.email || '',
      options.phone || '',
    ].filter((v) => v && v !== 'Not provided');

    const pathwaysHtml = options.pathways
      .slice(0, 3)
      .map(
        (p, idx) => `
      <div class="pathway-card">
        <div class="pathway-head">
          <div>
            <span class="pathway-idx">ROUTE 0${idx + 1}</span>
            <span class="pathway-name">${this.escapeHtml(p.pathwayName)}</span>
          </div>
          <span class="pathway-time">Est. ${this.escapeHtml(p.estimatedProcessing)}</span>
        </div>
        <ul class="pathway-reqs">
          ${p.keyRequirements.slice(0, 4).map((r) => `<li>${this.escapeHtml(r)}</li>`).join('')}
        </ul>
        <div class="pathway-url">Official Gov Source: ${this.escapeHtml(p.officialPortalUrl)}</div>
      </div>`,
      )
      .join('\n');

    const checklistRowsHtml = options.checklist
      .slice(0, 7)
      .map(
        (c, idx) => `
      <tr>
        <td style="width:28%;font-weight:700;color:#0f172a;">${idx + 1}. ${this.escapeHtml(c.item)}</td>
        <td style="width:54%;color:#334155;">${this.escapeHtml(c.detail)}</td>
        <td style="width:18%;text-align:right;"><span class="status-pill">${this.escapeHtml(c.status || 'Required')}</span></td>
      </tr>`,
      )
      .join('\n');

    const pitchBulletsHtml = options.sponsorshipPitchBullets
      .slice(0, 5)
      .map((b) => `<li>${this.escapeHtml(b)}</li>`)
      .join('\n');

    const dateStr = new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    const htmlContent = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; margin: 0; padding: 0; line-height: 1.56; }
    .hero { background: linear-gradient(135deg, #0f172a 0%, #115e59 55%, #0d9488 100%); color: #ffffff; padding: 20px 24px; border-radius: 12px; margin-bottom: 13px; }
    .hero-badge { display: inline-block; font-size: 8.5px; font-weight: 800; letter-spacing: 1.2px; text-transform: uppercase; color: #99f6e4; background: rgba(255,255,255,0.1); border: 1px solid rgba(153,246,228,0.35); padding: 3.5px 10px; border-radius: 999px; margin-bottom: 7px; }
    .hero-title { font-size: 20px; font-weight: 800; margin: 0 0 4px 0; letter-spacing: -0.3px; color: #ffffff; }
    .hero-sub { font-size: 10.6px; color: #e2e8f0; margin: 0; font-weight: 500; }
    .hero-contact { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 10px; padding-top: 9px; border-top: 1px solid rgba(255,255,255,0.2); font-size: 9.2px; color: #ccfbf1; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 11px; }
    .kpi { background: #f8fafc; border: 1px solid #e2e8f0; border-top: 3px solid #0d9488; border-radius: 8px; padding: 7px 9px; }
    .kpi-lbl { font-size: 7.8px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.7px; color: #64748b; }
    .kpi-val { font-size: 10px; font-weight: 800; color: #0f172a; margin-top: 3px; line-height: 1.3; }
    .diagram-box svg { max-height: 152px !important; }
    .sec-head { display: flex; align-items: center; gap: 8px; border-bottom: 1.5px solid #e2e8f0; padding-bottom: 4px; margin: 14px 0 8px 0; break-after: avoid; page-break-after: avoid; }
    .chk-section { margin-bottom: 10px; }
    .sec-num { font-size: 9px; font-weight: 800; color: #0f766e; background: #f0fdfa; border: 1px solid #99f6e4; padding: 2px 7px; border-radius: 999px; }
    .sec-head h2 { font-size: 11px; font-weight: 800; color: #0f172a; text-transform: uppercase; letter-spacing: 0.6px; margin: 0; }
    .summary-p { font-size: 9.8px; color: #334155; margin: 0 0 8px 0; text-align: justify; line-height: 1.6; }
    .bullets { margin: 4px 0 6px 16px; padding: 0; font-size: 9.6px; color: #334155; }
    .bullets li { margin-bottom: 3.5px; }
    .pathway-card { background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #0d9488; border-radius: 0 9px 9px 0; padding: 9px 12px; margin-bottom: 8px; page-break-inside: avoid; }
    .pathway-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 5px; }
    .pathway-idx { font-size: 8px; font-weight: 800; color: #0f766e; background: #ccfbf1; padding: 2px 6px; border-radius: 4px; margin-right: 6px; }
    .pathway-name { font-size: 10.6px; font-weight: 800; color: #0f172a; }
    .pathway-time { font-size: 8.8px; font-weight: 700; color: #0f766e; background: #f0fdfa; border: 1px solid #99f6e4; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
    .pathway-reqs { margin: 4px 0 5px 16px; padding: 0; font-size: 9.3px; color: #334155; }
    .pathway-reqs li { margin-bottom: 2.5px; }
    .pathway-url { font-size: 8.3px; color: #0f766e; font-weight: 600; word-break: break-all; }
    table.chk { width: 100%; border-collapse: collapse; margin-top: 4px; font-size: 9.2px; }
    table.chk th { background: #0f172a; color: #ffffff; text-align: left; padding: 6.5px 9px; font-size: 8.4px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.6px; }
    table.chk td { padding: 6.5px 9px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    table.chk tr:nth-child(even) td { background: #f8fafc; }
    .status-pill { display: inline-block; font-size: 8px; font-weight: 700; color: #0f766e; background: #f0fdfa; border: 1px solid #99f6e4; padding: 2px 7px; border-radius: 999px; white-space: nowrap; }
    .callout { margin-top: 12px; padding: 10px 13px; border-radius: 0 9px 9px 0; border-left: 4px solid #0d9488; background: #f0fdfa; font-size: 9.6px; font-weight: 600; color: #134e4a; page-break-inside: avoid; }
    .sig-block { margin-top: 14px; padding-top: 10px; border-top: 1px solid #e2e8f0; display: flex; justify-content: space-between; align-items: flex-end; font-size: 9.5px; color: #475569; page-break-inside: avoid; }
    .sig-name { font-size: 12px; font-weight: 800; color: #0f172a; margin-top: 3px; }
  </style>
</head>
<body>
  <div class="hero">
    <div class="hero-badge">International Relocation &amp; Visa Sponsorship Dossier</div>
    <h1 class="hero-title">${this.escapeHtml(options.applicantName)}</h1>
    <p class="hero-sub">${this.escapeHtml(options.headline)}</p>
    ${contactChips.length > 0 ? `<div class="hero-contact">${contactChips.map((c) => `<span>${this.escapeHtml(c)}</span>`).join('')}</div>` : ''}
  </div>

  <div class="kpi-grid">
    <div class="kpi"><div class="kpi-lbl">Profession</div><div class="kpi-val">${this.escapeHtml(options.profession)}</div></div>
    <div class="kpi"><div class="kpi-lbl">Sector</div><div class="kpi-val">${this.escapeHtml(options.sectorLabel)}</div></div>
    <div class="kpi"><div class="kpi-lbl">Destination</div><div class="kpi-val">${this.escapeHtml(options.destinationCountry)}</div></div>
    <div class="kpi"><div class="kpi-lbl">Primary Visa</div><div class="kpi-val">${this.escapeHtml(primaryPathway.slice(0, 38))}</div></div>
  </div>

  ${roadmapSvg}

  <div class="sec-head"><span class="sec-num">01</span><h2>Candidate Sponsorship Profile &amp; Relocation Readiness</h2></div>
  <p class="summary-p" style="white-space:pre-line;">${this.escapeHtml(options.executiveProfile)}</p>
  ${pitchBulletsHtml ? `<ul class="bullets">${pitchBulletsHtml}</ul>` : ''}

  <div class="sec-head"><span class="sec-num">02</span><h2>Official Visa Pathways — ${this.escapeHtml(options.destinationCountry)}</h2></div>
  ${pathwaysHtml}

  <div class="chk-section">
    <div class="sec-head"><span class="sec-num">03</span><h2>Licensing, Regulatory &amp; Compliance Checklist</h2></div>
    <table class="chk">
      <thead>
        <tr>
          <th>Requirement</th>
          <th>Actionable Verification &amp; Standards</th>
          <th style="text-align:right;">Priority</th>
        </tr>
      </thead>
      <tbody>
        ${checklistRowsHtml}
      </tbody>
    </table>
  </div>

  ${options.calloutHighlight ? `<div class="callout">${this.escapeHtml(options.calloutHighlight)}</div>` : ''}

  <div class="sig-block">
    <div>
      <div>Prepared for Licensed International Sponsors &amp; Relocation Teams</div>
      <div class="sig-name">${this.escapeHtml(options.applicantName)}</div>
      <div>${this.escapeHtml([options.email, options.phone].filter(Boolean).join(' • '))}</div>
    </div>
    <div style="text-align:right;color:#64748b;">
      <div>Date: <strong>${this.escapeHtml(dateStr)}</strong></div>
      <div>Purpose: ${this.escapeHtml(options.relocationPurpose)}</div>
    </div>
  </div>
</body>
</html>`;

    const res = await this.renderHtmlToPdf(
      htmlContent,
      fileName,
      `Relocation & Visa Dossier — ${options.applicantName}`,
      { hideBrandFooter: true },
    );
    return {
      ...res,
      estimatedPages: 2,
      docKind: 'OTHER',
      docLabel: `${options.applicantName} — Relocation & Visa Pathway Dossier`,
    };
  }

  /**
   * Generates a publication-grade PDF for any specialist agent's compiled Markdown deliverable
   * (CV for JOB_AGENT, Relocation & Visa Dossier for VISA_AGENT, Pitch Memorandum for INVESTOR_AGENT,
   * or Scholarship Motivation Dossier for EDUCATION_AGENT).
   */
  public async generateDeliverablePdfFromMarkdown(
    agentType: AgentType,
    markdownText: string,
    fallback?: {
      candidateName?: string;
      email?: string;
      phone?: string;
      location?: string;
      title?: string;
    },
  ): Promise<GeneratedDocumentResult> {
    if (agentType === AgentType.JOB_AGENT) {
      return this.generateCvPdfFromMarkdown(markdownText, fallback);
    }

    await fs.mkdir(this.docsDir, { recursive: true });

    const metaByAgent: Record<string, { prefix: string; badge: string; defaultTitle: string; accent: string }> = {
      [AgentType.VISA_AGENT]: {
        prefix: 'relocation_visa_dossier',
        badge: 'RELOCATION & VISA PATHWAY DOSSIER',
        defaultTitle: 'International Relocation & Visa Strategy',
        accent: '#0d9488',
      },
      [AgentType.INVESTOR_AGENT]: {
        prefix: 'investor_pitch_memo',
        badge: 'INVESTOR PITCH & BUSINESS MEMORANDUM',
        defaultTitle: 'Venture Pitch & Investment Memorandum',
        accent: '#2563eb',
      },
      [AgentType.EDUCATION_AGENT]: {
        prefix: 'scholarship_application',
        badge: 'SCHOLARSHIP & ADMISSIONS DOSSIER',
        defaultTitle: 'Scholarship Motivation & Academic Profile',
        accent: '#7c3aed',
      },
    };

    const meta = metaByAgent[agentType] ?? {
      prefix: 'nexora_deliverable',
      badge: 'EXECUTIVE DELIVERABLE',
      defaultTitle: fallback?.title || 'Nexora AI Strategic Dossier',
      accent: '#2563eb',
    };

    const rawH1 = markdownText.match(/^#\s+(.+)$/m)?.[1]?.replace(/[*_`#📄🌍💼🎓🎯]/g, '').trim();
    const docTitle = rawH1 || fallback?.title || meta.defaultTitle;
    const ownerName = fallback?.candidateName || 'Candidate';
    const safeName = ownerName.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase() || 'nexora';
    const fileName = `${meta.prefix}_${safeName}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.pdf`;

    const bodyHtml = this.markdownToStyledHtml(markdownText, meta.accent);
    const contactLine = [fallback?.location, fallback?.email, fallback?.phone].filter(Boolean).join(' • ');

    const htmlContent = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap');
    body { font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; margin: 0; padding: 0; line-height: 1.58; }
    .hero { border-bottom: 2.5px solid ${meta.accent}; padding-bottom: 14px; margin-bottom: 18px; }
    .badge { display: inline-block; font-size: 9.5px; font-weight: 800; letter-spacing: 0.9px; color: ${meta.accent}; text-transform: uppercase; margin-bottom: 6px; }
    .title { font-size: 21px; font-weight: 800; color: #0f172a; margin: 0; letter-spacing: -0.3px; }
    .meta { font-size: 11px; color: #475569; margin-top: 6px; }
    h2 { font-size: 12.5px; font-weight: 800; color: #0f172a; text-transform: uppercase; letter-spacing: 0.7px; border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; margin: 18px 0 8px 0; }
    h3 { font-size: 12px; font-weight: 700; color: ${meta.accent}; margin: 12px 0 4px 0; }
    p { font-size: 11.2px; color: #334155; margin: 0 0 8px 0; }
    ul { margin: 4px 0 10px 18px; padding: 0; }
    li { font-size: 11.2px; color: #334155; margin-bottom: 4px; }
  </style>
</head>
<body>
  <div class="hero">
    <div class="badge">${this.escapeHtml(meta.badge)}</div>
    <h1 class="title">${this.escapeHtml(docTitle)}</h1>
    ${contactLine || ownerName !== 'Candidate' ? `<div class="meta">${this.escapeHtml([ownerName !== 'Candidate' ? ownerName : '', contactLine].filter(Boolean).join(' • '))}</div>` : ''}
  </div>
  ${bodyHtml}
</body>
</html>`;

    return this.renderHtmlToPdf(htmlContent, fileName, docTitle, {
      hideBrandFooter: agentType !== AgentType.INVESTOR_AGENT,
    });
  }

  private markdownToStyledHtml(markdownText: string, accentColor: string): string {
    const lines = markdownText.split(/\r?\n/);
    const chunks: string[] = [];
    let inList = false;
    let skippedFirstH1 = false;

    const formatInline = (text: string): string => {
      const escaped = this.escapeHtml(text);
      return escaped
        .replace(/\*\*([^*]+)\*\*/g, '<strong style="color:#0f172a;">$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
        .replace(/`([^`]+)`/g, `<code style="background:#f1f5f9;padding:1px 4px;border-radius:3px;color:${accentColor};font-size:10.5px;">$1</code>`);
    };

    const closeList = () => {
      if (inList) {
        chunks.push('</ul>');
        inList = false;
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        closeList();
        continue;
      }
      if (/^#\s+/.test(line) && !skippedFirstH1) {
        skippedFirstH1 = true;
        continue;
      }
      if (/^#{1,2}\s+/.test(line)) {
        closeList();
        const heading = line.replace(/^#{1,2}\s+/, '').trim();
        chunks.push(`<h2>${formatInline(heading)}</h2>`);
        continue;
      }
      if (/^###\s+/.test(line)) {
        closeList();
        const sub = line.replace(/^###\s+/, '').trim();
        chunks.push(`<h3>${formatInline(sub)}</h3>`);
        continue;
      }
      if (/^[-*•]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
        if (!inList) {
          chunks.push('<ul>');
          inList = true;
        }
        const item = line.replace(/^(?:[-*•]|\d+\.)\s+/, '').trim();
        chunks.push(`<li>${formatInline(item)}</li>`);
        continue;
      }
      closeList();
      chunks.push(`<p>${formatInline(line)}</p>`);
    }
    closeList();
    return chunks.join('\n');
  }

  private async writePdfAtomically(filePath: string, pdfBuffer: Buffer): Promise<void> {
    if (!pdfBuffer || pdfBuffer.length < 5 || pdfBuffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new Error('PDF generation produced an empty or invalid PDF buffer');
    }
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmpPath, pdfBuffer);
      await fs.rename(tmpPath, filePath);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => undefined);
      throw err;
    }
  }

  private async renderHtmlToPdf(
    htmlContent: string,
    fileName: string,
    footerTitle: string,
    options?: { hideBrandFooter?: boolean },
  ): Promise<GeneratedDocumentResult> {
    const filePath = path.join(this.docsDir, fileName);
    let browser: Browser | null = null;
    try {
      const executablePath = process.env.CHROME_EXECUTABLE_PATH || DEFAULT_MAC_CHROME_PATH;
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
      });

      const page = await browser.newPage();
      const embeddedFontCss = getEmbeddedMontserratFontCss();
      const alreadyHasEmbeddedFont = htmlContent.includes('data:font/');
      const htmlWithFont =
        !alreadyHasEmbeddedFont && embeddedFontCss && htmlContent.includes('</head>')
          ? htmlContent.replace('</head>', `<style>${embeddedFontCss}</style></head>`)
          : htmlContent;
      await page.setContent(htmlWithFont, { waitUntil: 'load', timeout: 20000 }).catch(() =>
        page.setContent(htmlWithFont, { waitUntil: 'domcontentloaded', timeout: 15000 }),
      );
      await page.evaluate('document.fonts.ready').catch(() => undefined);
      const pdfOptions = {
        format: 'A4' as const,
        printBackground: true,
        margin: { top: '16mm', bottom: '18mm', left: '16mm', right: '16mm' },
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate: `
          <style>${embeddedFontCss}</style>
          <div style="width:100%;font-family:'Montserrat',-apple-system,sans-serif;font-size:8px;color:#64748b;display:flex;justify-content:space-between;align-items:center;padding:0 16mm;">
            <span>${this.escapeHtml(footerTitle)}</span>
            ${
              options?.hideBrandFooter
                ? '<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>'
                : '<span>Powered by <strong>Nexora AI</strong></span>'
            }
          </div>
        `,
      };
      let renderPdfBuffer: Buffer | null = null;
      let parsedPdf: { numpages?: number } | null = null;
      let lastPdfError: unknown;
      // Validate Chromium's output before publishing it. A transient partial PDF
      // would otherwise be saved and later fail with a bad XRef entry on download.
      for (let attempt = 0; attempt < 2; attempt++) {
        const candidate = await page.pdf(pdfOptions);
        try {
          // pdf-parse/pdf.js may transfer or mutate its input buffer; parse a
          // copy so the original Chromium bytes remain intact for the atomic write.
          const parsed = await pdfParse(Buffer.from(candidate));
          if (typeof parsed?.numpages !== 'number' || parsed.numpages < 1) {
            throw new Error('Generated PDF has no readable pages');
          }
          renderPdfBuffer = candidate;
          parsedPdf = parsed;
          break;
        } catch (err) {
          lastPdfError = err;
        }
      }
      if (!renderPdfBuffer || !parsedPdf) {
        throw new Error(`Chromium generated an unreadable PDF: ${String(lastPdfError)}`);
      }
      await this.writePdfAtomically(filePath, renderPdfBuffer);

      const stats = await fs.stat(filePath);
      const pdfBuf = await fs.readFile(filePath);
      const actualPages = parsedPdf.numpages || 1;
      const firebaseUrl = pdfBuf
        ? await uploadToFirebaseStorage(`documents/${fileName}`, pdfBuf, 'application/pdf')
        : null;

      return {
        fileName,
        filePath,
        fileSizeBytes: stats.size,
        estimatedPages: actualPages,
        downloadUrl: firebaseUrl || buildSignedDocumentDownloadUrl(fileName),
        createdAt: new Date().toISOString(),
      };
    } finally {
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  }

  public async generateAssessmentTranscriptPdf(params: {
    candidateName: string;
    candidateEmail?: string;
    cvFileName?: string;
    assignmentTitle: string;
    category: string;
    totalQuestions: number;
    correctCount: number;
    percentageScore: number;
    passed: boolean;
    totalDurationSec: number;
    topicBreakdown: Record<string, { correct: number; total: number }>;
    difficultyBreakdown: Record<string, { correct: number; total: number }>;
    aiPerformanceSummary: string;
    submittedAt: string;
    disqualified?: boolean;
    disqualificationReason?: string;
    proctorSummary?: {
      tabSwitchCount: number;
      maxTabSwitches: number;
      screenshotAttempts: number;
      copyAttempts: number;
      devtoolsAlerts: number;
      fullscreenExits: number;
      splitScreenAlerts: number;
      duplicateTabAlerts: number;
      rapidAnswerCount: number;
      automationDetected: boolean;
      totalViolations: number;
      integrityScore: number;
      integrityStatus: 'CLEAN' | 'FLAGGED' | 'DISQUALIFIED';
    };
    questionDetails: Array<{
      order: number;
      topic: string;
      difficulty: string;
      statement: string;
      selectedAnswer: string;
      correctAnswer: string;
      isCorrect: boolean;
      timeSpentSec: number;
    }>;
  }): Promise<GeneratedDocumentResult> {
    const safeSlug = params.candidateName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'candidate';
    const fileName = `transcript_${safeSlug}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.pdf`;
    const statusLabel = params.disqualified ? 'DISQUALIFIED' : params.passed ? 'PASSED' : 'FAILED';
    const statusColor = params.disqualified ? '#dc2626' : params.passed ? '#059669' : '#dc2626';
    const ps = params.proctorSummary;
    const integrityBannerHtml = ps
      ? (() => {
          const isDisq = params.disqualified || ps.integrityStatus === 'DISQUALIFIED';
          const isFlagged = !isDisq && ps.integrityStatus === 'FLAGGED';
          const bg = isDisq ? '#fef2f2' : isFlagged ? '#fffbeb' : '#ecfdf5';
          const border = isDisq ? '#fecaca' : isFlagged ? '#fde68a' : '#a7f3d0';
          const color = isDisq ? '#991b1b' : isFlagged ? '#92400e' : '#065f46';
          const badge = isDisq
            ? 'DISQUALIFIED — INTEGRITY VIOLATION'
            : isFlagged
              ? `FLAGGED FOR REVIEW (Integrity Score: ${ps.integrityScore}/100)`
              : `VERIFIED CLEAN (Integrity Score: ${ps.integrityScore}/100)`;
          const details = [
            `Tab Switches: ${ps.tabSwitchCount}/${ps.maxTabSwitches}`,
            `Screenshot Attempts: ${ps.screenshotAttempts}`,
            `Copy/Context Blocks: ${ps.copyAttempts}`,
            `DevTools Alerts: ${ps.devtoolsAlerts}`,
            `Fullscreen Exits: ${ps.fullscreenExits}`,
            `Split-Screen Alerts: ${ps.splitScreenAlerts}`,
            `Duplicate Tabs: ${ps.duplicateTabAlerts}`,
            `Rapid Answers (<3s): ${ps.rapidAnswerCount}`,
          ].join(' • ');
          return `
  <div style="padding:11px 14px;background:${bg};border:1px solid ${border};border-radius:8px;margin-bottom:14px;font-size:11px;color:${color};">
    <div style="font-weight:800;margin-bottom:4px;">Proctoring &amp; Integrity Status: ${this.escapeHtml(badge)}</div>
    ${params.disqualificationReason ? `<div style="margin-bottom:4px;font-weight:600;">Reason: ${this.escapeHtml(params.disqualificationReason)}</div>` : ''}
    <div style="font-size:10px;opacity:0.9;">${this.escapeHtml(details)}</div>
  </div>`;
        })()
      : '';
    const topicRows = Object.entries(params.topicBreakdown)
      .map(
        ([topic, s]) =>
          `<tr><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;">${this.escapeHtml(topic)}</td><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${s.correct}/${s.total} (${s.total ? Math.round((s.correct / s.total) * 100) : 0}%)</td></tr>`,
      )
      .join('');
    const diffRows = Object.entries(params.difficultyBreakdown)
      .map(
        ([lvl, s]) =>
          `<tr><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;">${this.escapeHtml(lvl)}</td><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${s.correct}/${s.total}</td></tr>`,
      )
      .join('');
    const qRows = params.questionDetails
      .map(
        (q) => `
          <div style="margin-bottom:10px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;page-break-inside:avoid;">
            <div style="display:flex;justify-content:space-between;font-size:10px;color:#475569;margin-bottom:4px;">
              <span><strong>Q${q.order}</strong> • ${this.escapeHtml(q.topic)} • ${this.escapeHtml(q.difficulty)}</span>
              <span style="font-weight:700;color:${q.isCorrect ? '#059669' : '#dc2626'};">${q.isCorrect ? 'CORRECT' : 'INCORRECT'} (${q.timeSpentSec}s)</span>
            </div>
            <div style="font-size:11.5px;font-weight:600;color:#0f172a;margin-bottom:4px;">${this.escapeHtml(q.statement)}</div>
            <div style="font-size:10.5px;color:#334155;">Selected: <strong>${this.escapeHtml(q.selectedAnswer)}</strong>${q.isCorrect ? '' : ` • Correct: <strong>${this.escapeHtml(q.correctAnswer)}</strong>`}</div>
          </div>`,
      )
      .join('');

    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8" />
<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700;800&display=swap" rel="stylesheet" />
<style>body{font-family:'Montserrat',Arial,sans-serif;color:#0f172a;margin:0;padding:0;line-height:1.5;}</style>
</head><body>
  <div style="background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;padding:20px 24px;border-radius:10px;margin-bottom:16px;">
    <div style="font-size:10px;letter-spacing:1.2px;text-transform:uppercase;color:#38bdf8;font-weight:700;">Official Candidate Assessment Transcript</div>
    <h1 style="margin:4px 0 0 0;font-size:20px;">${this.escapeHtml(params.assignmentTitle)}</h1>
    <div style="font-size:11.5px;color:#cbd5e1;margin-top:4px;">Candidate: <strong>${this.escapeHtml(params.candidateName)}</strong>${params.candidateEmail ? ` (${this.escapeHtml(params.candidateEmail)})` : ''} • Category: ${this.escapeHtml(params.category)}</div>
  </div>
  <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:16px;">
    <div style="padding:10px;border:1px solid #cbd5e1;border-radius:8px;text-align:center;"><div style="font-size:10px;color:#64748b;">Score</div><div style="font-size:18px;font-weight:800;color:${statusColor};">${params.percentageScore.toFixed(1)}%</div></div>
    <div style="padding:10px;border:1px solid #cbd5e1;border-radius:8px;text-align:center;"><div style="font-size:10px;color:#64748b;">Status</div><div style="font-size:16px;font-weight:800;color:${statusColor};">${statusLabel}</div></div>
    <div style="padding:10px;border:1px solid #cbd5e1;border-radius:8px;text-align:center;"><div style="font-size:10px;color:#64748b;">Correct</div><div style="font-size:16px;font-weight:800;">${params.correctCount}/${params.totalQuestions}</div></div>
    <div style="padding:10px;border:1px solid #cbd5e1;border-radius:8px;text-align:center;"><div style="font-size:10px;color:#64748b;">Duration</div><div style="font-size:16px;font-weight:800;">${Math.floor(params.totalDurationSec / 60)}m ${params.totalDurationSec % 60}s</div></div>
  </div>
  ${integrityBannerHtml}
  <div style="padding:12px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:14px;font-size:11.5px;">
    <strong>Linked CV:</strong> ${this.escapeHtml(params.cvFileName || 'Candidate Profile CV')} • <strong>Submitted:</strong> ${this.escapeHtml(new Date(params.submittedAt).toLocaleString())}<br/>
    <strong>AI Performance Summary:</strong> ${this.escapeHtml(params.aiPerformanceSummary)}
  </div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px;">
    <table style="width:100%;border-collapse:collapse;font-size:11px;border:1px solid #e2e8f0;"><thead><tr style="background:#f1f5f9;"><th style="padding:6px 10px;text-align:left;">Topic</th><th style="padding:6px 10px;text-align:right;">Score</th></tr></thead><tbody>${topicRows}</tbody></table>
    <table style="width:100%;border-collapse:collapse;font-size:11px;border:1px solid #e2e8f0;"><thead><tr style="background:#f1f5f9;"><th style="padding:6px 10px;text-align:left;">Difficulty</th><th style="padding:6px 10px;text-align:right;">Score</th></tr></thead><tbody>${diffRows}</tbody></table>
  </div>
  <h3 style="font-size:13px;margin:0 0 8px 0;">Question-by-Question Record</h3>
  ${qRows}
</body></html>`;

    return this.renderHtmlToPdf(html, fileName, `Nexora AI Assessment Transcript • ${params.candidateName}`);
  }

  public async generateMonthlyInvoicePdf(params: {
    invoiceNumber: string;
    organisationName: string;
    billingEmail: string;
    candidateName: string;
    vacancyTitle: string;
    category: string;
    billingMonth: string;
    offerAmountUsd: number;
    feePercent: number;
    feeAmountUsd: number;
    status: 'PENDING' | 'PAID';
  }): Promise<GeneratedDocumentResult> {
    const safeSlug = params.invoiceNumber.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    const fileName = `invoice_${safeSlug}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.pdf`;
    const html = `<!doctype html><html><head><meta charset="utf-8" />
<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700;800&display=swap" rel="stylesheet" />
<style>body{font-family:'Montserrat',Arial,sans-serif;color:#0f172a;margin:0;padding:0;line-height:1.5;}</style>
</head><body>
  <div style="background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;padding:24px;border-radius:10px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center;">
    <div>
      <div style="font-size:10px;letter-spacing:1.2px;text-transform:uppercase;color:#38bdf8;font-weight:700;">Nexora AI Platform Invoice</div>
      <h1 style="margin:4px 0 0 0;font-size:22px;">${this.escapeHtml(params.invoiceNumber)}</h1>
    </div>
    <div style="text-align:right;">
      <div style="font-size:12px;color:#cbd5e1;">Billing Month: <strong>${this.escapeHtml(params.billingMonth)}</strong></div>
      <div style="font-size:13px;font-weight:800;color:${params.status === 'PAID' ? '#6ee7b7' : '#fcd34d'};margin-top:4px;">${params.status}</div>
    </div>
  </div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:20px;font-size:12px;">
    <div style="padding:12px;border:1px solid #e2e8f0;border-radius:8px;">
      <div style="font-size:10px;color:#64748b;text-transform:uppercase;">Billed To</div>
      <div style="font-weight:700;font-size:14px;margin-top:4px;">${this.escapeHtml(params.organisationName)}</div>
      <div style="color:#475569;">${this.escapeHtml(params.billingEmail)}</div>
    </div>
    <div style="padding:12px;border:1px solid #e2e8f0;border-radius:8px;">
      <div style="font-size:10px;color:#64748b;text-transform:uppercase;">Accepted Candidate</div>
      <div style="font-weight:700;font-size:14px;margin-top:4px;">${this.escapeHtml(params.candidateName)}</div>
      <div style="color:#475569;">${this.escapeHtml(params.vacancyTitle)} (${this.escapeHtml(params.category)})</div>
    </div>
  </div>
  <table style="width:100%;border-collapse:collapse;font-size:12px;border:1px solid #e2e8f0;margin-bottom:20px;">
    <thead><tr style="background:#f1f5f9;"><th style="padding:10px;text-align:left;">Description</th><th style="padding:10px;text-align:right;">Max Budget / CTC (USD)</th><th style="padding:10px;text-align:right;">Candidate Net (90%)</th><th style="padding:10px;text-align:right;">Nexora Fee (10% of CTC)</th></tr></thead>
    <tbody>
      <tr>
        <td style="padding:12px;border-top:1px solid #e2e8f0;">Nexora AI Recruiting Fee — Accepted Placement (${this.escapeHtml(params.billingMonth)})</td>
        <td style="padding:12px;border-top:1px solid #e2e8f0;text-align:right;">$${params.offerAmountUsd.toFixed(2)}</td>
        <td style="padding:12px;border-top:1px solid #e2e8f0;text-align:right;">$${(params.offerAmountUsd * 0.9).toFixed(2)}</td>
        <td style="padding:12px;border-top:1px solid #e2e8f0;text-align:right;font-weight:800;">$${params.feeAmountUsd.toFixed(2)}</td>
      </tr>
    </tbody>
  </table>
  <div style="padding:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:11.5px;color:#475569;">
    <strong>Zero extra cost above your budget:</strong> Your total Max Budget (CTC) is split 90% to the candidate ($${(params.offerAmountUsd * 0.9).toFixed(2)}) and 10% to Nexora AI ($${params.feeAmountUsd.toFixed(2)}). Pay Nexora's 10% share online in <strong>Nexora Company Dashboard → Billing &amp; 10% Fees</strong> via Paystack.
  </div>
</body></html>`;
    return this.renderHtmlToPdf(html, fileName, `Nexora AI Invoice ${params.invoiceNumber}`);
  }

  /**
   * Generates a true 16:9 widescreen executive Investor Pitch Deck PDF (10–12 slides)
   * using Headless Chrome landscape rendering. Ideal for VC cold outreach without leaking
   * full confidential Business Plan IP.
   */
  public async generatePitchDeckPdf(options: PitchDeckOptions): Promise<GeneratedDocumentResult> {
    await fs.mkdir(this.docsDir, { recursive: true });
    const safeCompany = (options.companyName || 'venture')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .replace(/_+/g, '_')
      .toLowerCase();
    const fileName = `${safeCompany}_pitch_deck_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.pdf`;
    const filePath = path.join(this.docsDir, fileName);

    const slides = options.slides && options.slides.length > 0 ? options.slides : [];
    const totalSlides = slides.length + 1; // Cover + content slides
    const dateStr = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long' });

    const contactChips = [
      options.founderName,
      options.founderEmail,
      options.founderPhone,
      options.websiteUrl,
    ].filter(Boolean);

    const contentSlidesHtml = slides
      .map((slide, idx) => {
        const slideNum = String(idx + 2).padStart(2, '0');
        const totalStr = String(totalSlides).padStart(2, '0');
        const isAskSlide = idx === slides.length - 1;

        const metricsHtml =
          Array.isArray(slide.metrics) && slide.metrics.length > 0
            ? `<div class="metrics-row" style="grid-template-columns:repeat(${Math.min(4, slide.metrics.length)},1fr);">
                ${slide.metrics
                  .slice(0, 4)
                  .map(
                    (m) => `
                  <div class="metric-card">
                    <div class="metric-label">${this.escapeHtml(m.label)}</div>
                    <div class="metric-value">${this.escapeHtml(m.value)}</div>
                    ${m.note ? `<div class="metric-note">${this.escapeHtml(m.note)}</div>` : ''}
                  </div>`,
                  )
                  .join('')}
              </div>`
            : '';

        const bulletsHtml =
          Array.isArray(slide.bullets) && slide.bullets.length > 0
            ? `<ul class="slide-bullets">
                ${slide.bullets
                  .slice(0, 6)
                  .map((b) => `<li><span class="dot"></span><span>${this.escapeHtml(b)}</span></li>`)
                  .join('')}
              </ul>`
            : '';

        const tableHtml =
          slide.tableData && slide.tableData.headers?.length > 0 && slide.tableData.rows?.length > 0
            ? `<table class="slide-table">
                <thead><tr>${slide.tableData.headers.map((h) => `<th>${this.escapeHtml(h)}</th>`).join('')}</tr></thead>
                <tbody>
                  ${slide.tableData.rows
                    .slice(0, 6)
                    .map(
                      (row) =>
                        `<tr>${row.map((cell) => `<td>${this.escapeHtml(cell)}</td>`).join('')}</tr>`,
                    )
                    .join('')}
                </tbody>
              </table>`
            : '';

        const calloutHtml = slide.callout
          ? `<div class="slide-callout">${this.escapeHtml(slide.callout)}</div>`
          : '';

        const diagram = inferInvestorDiagramSvg({
          companyName: options.companyName,
          targetRaise: options.targetRaise,
          fundingStage: options.fundingStage || 'Seed',
          kickerOrSection: slide.kicker || '',
          title: `${slide.title} ${slide.subtitle || ''}`,
          bullets: slide.bullets,
          metrics: slide.metrics,
          tableData: slide.tableData,
          dark: isAskSlide,
        });

        const hasDiagram = Boolean(diagram);
        const bodyContentHtml =
          diagram && diagram.layout === 'side'
            ? `<div class="slide-grid two-col" style="align-items:center;">
                 <div class="col-diagram">${diagram.html}</div>
                 <div class="col-side-content">
                   ${tableHtml}
                   ${bulletsHtml ? `<div style="margin-top:${tableHtml ? '10px' : '0'};">${bulletsHtml}</div>` : ''}
                 </div>
               </div>`
            : `${diagram ? `<div class="slide-diagram-full">${diagram.html}</div>` : ''}
               <div class="slide-grid ${tableHtml && bulletsHtml ? 'two-col' : ''}">
                 ${bulletsHtml ? `<div class="col-bullets">${bulletsHtml}</div>` : ''}
                 ${tableHtml ? `<div class="col-table">${tableHtml}</div>` : ''}
               </div>`;

        return `
          <section class="slide ${isAskSlide ? 'slide-ask' : ''} ${hasDiagram ? 'has-diagram' : ''}">
            <div class="slide-top-bar">
              <div class="slide-brand">
                <span class="brand-dot"></span>
                <span>${this.escapeHtml(options.companyName)}</span>
                <span class="sep">|</span>
                <span class="kicker">${this.escapeHtml(slide.kicker || `Section ${slideNum}`)}</span>
              </div>
              <div class="slide-num">${slideNum} / ${totalStr}</div>
            </div>
            <div class="slide-body">
              <h2 class="slide-title">${this.escapeHtml(slide.title)}</h2>
              ${slide.subtitle ? `<p class="slide-subtitle">${this.escapeHtml(slide.subtitle)}</p>` : ''}
              ${!hasDiagram || diagram?.layout === 'side' ? metricsHtml : ''}
              ${bodyContentHtml}
              ${calloutHtml}
            </div>
            <div class="slide-footer">
              <span>${this.escapeHtml(options.companyName)} — Confidential Investor Pitch Deck (${this.escapeHtml(options.fundingStage || 'Seed')})</span>
              <span>${this.escapeHtml(options.founderEmail || options.websiteUrl || dateStr)}</span>
            </div>
          </section>
        `;
      })
      .join('\n');

    const embeddedFontCss = getEmbeddedMontserratFontCss();

    const htmlContent = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${this.escapeHtml(options.companyName)} — Investor Pitch Deck</title>
  <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>
    ${embeddedFontCss}
    @page { size: 13.333in 7.5in; margin: 0; }
    * {
      box-sizing: border-box;
      font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    }
    html, body {
      margin: 0;
      padding: 0;
      font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #0f172a;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .slide {
      width: 13.333in;
      height: 7.5in;
      page-break-after: always;
      position: relative;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      background: #f8fafc;
      color: #0f172a;
      padding: 0.48in 0.68in 0.42in;
      overflow: hidden;
    }
    .slide:last-child { page-break-after: auto; }
    .slide-cover {
      background: linear-gradient(135deg, #060b19 0%, #0f172a 52%, #172554 100%);
      color: #ffffff;
      padding: 0.75in 0.85in;
    }
    .cover-glow {
      position: absolute;
      right: -1.4in;
      top: -1.2in;
      width: 6.2in;
      height: 6.2in;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(56,189,248,0.22) 0%, rgba(99,102,241,0.12) 45%, transparent 72%);
      pointer-events: none;
    }
    .cover-badge {
      display: inline-block;
      padding: 8px 16px;
      border-radius: 999px;
      background: rgba(56, 189, 248, 0.14);
      border: 1px solid rgba(56, 189, 248, 0.45);
      color: #7dd3fc;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 1.4px;
      text-transform: uppercase;
    }
    .cover-title {
      font-size: 52px;
      font-weight: 800;
      letter-spacing: -1.2px;
      margin: 22px 0 14px;
      line-height: 1.08;
      max-width: 9.5in;
    }
    .cover-tagline {
      font-size: 20px;
      font-weight: 500;
      color: #cbd5e1;
      line-height: 1.45;
      max-width: 8.8in;
      margin: 0 0 34px;
    }
    .cover-kpis {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 2.7in));
      gap: 18px;
      margin-top: 10px;
    }
    .cover-kpi {
      padding: 16px 20px;
      border-radius: 14px;
      background: rgba(255,255,255,0.06);
      border: 1px solid rgba(148,163,184,0.22);
    }
    .cover-kpi-label {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 1px;
      text-transform: uppercase;
      color: #94a3b8;
    }
    .cover-kpi-val {
      font-size: 18px;
      font-weight: 800;
      color: #f8fafc;
      margin-top: 6px;
    }
    .cover-bottom {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-top: 1px solid rgba(148,163,184,0.25);
      padding-top: 18px;
      font-size: 12px;
      color: #cbd5e1;
    }
    .slide-top-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1.5px solid #e2e8f0;
      padding-bottom: 12px;
    }
    .slide-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 12px;
      font-weight: 700;
      color: #0f172a;
    }
    .brand-dot {
      width: 10px;
      height: 10px;
      border-radius: 3px;
      background: linear-gradient(135deg, #2563eb, #06b6d4);
      display: inline-block;
    }
    .sep { color: #cbd5e1; }
    .kicker {
      color: #2563eb;
      text-transform: uppercase;
      letter-spacing: 1.1px;
      font-size: 11px;
      font-weight: 800;
    }
    .slide-num {
      font-size: 12px;
      font-weight: 800;
      color: #64748b;
      letter-spacing: 0.8px;
    }
    .slide-body {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      padding: 16px 0 8px;
    }
    .slide-title {
      font-size: 30px;
      font-weight: 800;
      letter-spacing: -0.6px;
      color: #0f172a;
      margin: 0 0 8px;
      line-height: 1.15;
    }
    .slide-subtitle {
      font-size: 14.5px;
      color: #475569;
      margin: 0 0 18px;
      line-height: 1.45;
      max-width: 10.6in;
    }
    .metrics-row {
      display: grid;
      gap: 14px;
      margin-bottom: 18px;
    }
    .metric-card {
      background: #ffffff;
      border: 1px solid #dbeafe;
      border-top: 3.5px solid #2563eb;
      border-radius: 12px;
      padding: 14px 16px;
      box-shadow: 0 2px 8px rgba(15,23,42,0.04);
    }
    .metric-label {
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.9px;
      text-transform: uppercase;
      color: #64748b;
    }
    .metric-value {
      font-size: 24px;
      font-weight: 800;
      color: #0f172a;
      margin-top: 5px;
    }
    .metric-note {
      font-size: 11px;
      color: #0284c7;
      font-weight: 600;
      margin-top: 4px;
    }
    .slide-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 20px;
      align-items: start;
    }
    .slide-grid.two-col {
      grid-template-columns: 1fr 1.15fr;
    }
    .slide-bullets {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .slide-bullets li {
      display: flex;
      align-items: flex-start;
      gap: 11px;
      font-size: 14px;
      line-height: 1.48;
      color: #1e293b;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 10px 14px;
    }
    .slide-bullets .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #2563eb;
      margin-top: 7px;
      flex-shrink: 0;
    }
    .slide-table {
      width: 100%;
      border-collapse: collapse;
      background: #ffffff;
      border-radius: 10px;
      overflow: hidden;
      border: 1px solid #cbd5e1;
      font-size: 12.5px;
    }
    .slide-table thead th {
      background: #0f172a;
      color: #ffffff;
      text-align: left;
      padding: 10px 12px;
      font-weight: 700;
      font-size: 11px;
      letter-spacing: 0.5px;
      text-transform: uppercase;
    }
    .slide-table tbody td {
      padding: 9px 12px;
      border-top: 1px solid #e2e8f0;
      color: #1e293b;
      vertical-align: top;
    }
    .slide-table tbody tr:nth-child(even) { background: #f8fafc; }
    .slide-callout {
      margin-top: 16px;
      padding: 12px 16px;
      border-radius: 10px;
      background: linear-gradient(90deg, rgba(37,99,235,0.09), rgba(6,182,212,0.08));
      border-left: 4px solid #2563eb;
      font-size: 13px;
      font-weight: 600;
      color: #0f172a;
    }
    .slide-ask {
      background: linear-gradient(135deg, #0b1224 0%, #172554 100%);
      color: #ffffff;
    }
    .slide-ask .slide-top-bar { border-bottom-color: rgba(148,163,184,0.25); }
    .slide-ask .slide-brand, .slide-ask .slide-title { color: #ffffff; }
    .slide-ask .kicker { color: #7dd3fc; }
    .slide-ask .slide-subtitle, .slide-ask .slide-num { color: #cbd5e1; }
    .slide-ask .metric-card {
      background: rgba(255,255,255,0.07);
      border-color: rgba(125,211,252,0.3);
      border-top-color: #38bdf8;
    }
    .slide-ask .metric-label { color: #94a3b8; }
    .slide-ask .metric-value { color: #ffffff; }
    .slide-ask .metric-note { color: #6ee7b7; }
    .slide-ask .slide-bullets li {
      background: rgba(255,255,255,0.06);
      border-color: rgba(148,163,184,0.22);
      color: #f1f5f9;
    }
    .slide-ask .slide-bullets .dot { background: #38bdf8; }
    .slide-ask .slide-table { background: rgba(15,23,42,0.75); border-color: rgba(148,163,184,0.25); }
    .slide-ask .slide-table tbody td { color: #e2e8f0; border-top-color: rgba(148,163,184,0.18); }
    .slide-ask .slide-table tbody tr:nth-child(even) { background: rgba(255,255,255,0.04); }
    .slide-ask .slide-callout {
      background: rgba(16,185,129,0.14);
      border-left-color: #34d399;
      color: #ecfdf5;
    }
    .slide-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-top: 1px solid #e2e8f0;
      padding-top: 10px;
      font-size: 10.5px;
      color: #64748b;
    }
    .slide-ask .slide-footer { border-top-color: rgba(148,163,184,0.22); color: #94a3b8; }
    .slide.has-diagram .slide-body { padding: 8px 0; }
    .slide.has-diagram .slide-title { font-size: 26px; margin-bottom: 5px; }
    .slide.has-diagram .slide-subtitle { font-size: 13px; margin-bottom: 10px; }
    .slide.has-diagram .metrics-row { margin-bottom: 10px; }
    .slide.has-diagram .metric-card { padding: 10px 14px; }
    .slide.has-diagram .metric-value { font-size: 20px; }
    .slide.has-diagram .slide-bullets { gap: 7px; }
    .slide.has-diagram .slide-bullets li { font-size: 12.5px; padding: 7px 12px; line-height: 1.4; }
    .slide.has-diagram .slide-callout { margin-top: 10px; padding: 9px 14px; font-size: 12px; }
    .slide-diagram-full { margin-bottom: 10px; }
    .slide-grid.two-col .col-diagram { width: 100%; }
  </style>
</head>
<body>
  <section class="slide slide-cover">
    <div class="cover-glow"></div>
    <div>
      <span class="cover-badge">${this.escapeHtml(options.fundingStage || 'Seed')} Investor Pitch Deck • ${this.escapeHtml(dateStr)}</span>
      <h1 class="cover-title">${this.escapeHtml(options.companyName)}</h1>
      <p class="cover-tagline">${this.escapeHtml(options.tagline)}</p>
      <div class="cover-kpis">
        <div class="cover-kpi">
          <div class="cover-kpi-label">Industry / Sector</div>
          <div class="cover-kpi-val">${this.escapeHtml(options.industry || 'Technology')}</div>
        </div>
        <div class="cover-kpi">
          <div class="cover-kpi-label">Target Raise</div>
          <div class="cover-kpi-val">${this.escapeHtml(options.targetRaise || 'Pre-Seed / Seed')}</div>
        </div>
        <div class="cover-kpi">
          <div class="cover-kpi-label">Geography / Market</div>
          <div class="cover-kpi-val">${this.escapeHtml(options.location || 'Global')}</div>
        </div>
      </div>
    </div>
    <div class="cover-bottom">
      <span>${this.escapeHtml(contactChips.join('  •  '))}</span>
      <span>01 / ${String(totalSlides).padStart(2, '0')} • Confidential Teaser Deck</span>
    </div>
  </section>
  ${contentSlidesHtml}
</body>
</html>`;

    let browser: Browser | null = null;
    try {
      const executablePath = process.env.CHROME_EXECUTABLE_PATH || DEFAULT_MAC_CHROME_PATH;
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
      });
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await page.setContent(htmlContent, { waitUntil: 'load', timeout: 20000 }).catch(() =>
        page.setContent(htmlContent, { waitUntil: 'domcontentloaded', timeout: 15000 }),
      );
      await page.evaluate('document.fonts.ready').catch(() => undefined);
      const pitchDeckPdfBuffer = await page.pdf({
        width: '13.333in',
        height: '7.5in',
        printBackground: true,
        margin: { top: '0', bottom: '0', left: '0', right: '0' },
        preferCSSPageSize: true,
      });
      await this.writePdfAtomically(filePath, pitchDeckPdfBuffer);

      const stats = await fs.stat(filePath);
      const pdfBuf = await fs.readFile(filePath).catch(() => null);
      const firebaseUrl = pdfBuf
        ? await uploadToFirebaseStorage(`documents/${fileName}`, pdfBuf, 'application/pdf')
        : null;

      logger.info({ fileName, slides: totalSlides, sizeBytes: stats.size }, 'Generated 16:9 Investor Pitch Deck PDF');
      return {
        fileName,
        filePath,
        fileSizeBytes: stats.size,
        estimatedPages: totalSlides,
        downloadUrl: firebaseUrl || buildSignedDocumentDownloadUrl(fileName),
        docKind: 'PITCH_DECK',
        docLabel: `${options.companyName} Pitch Deck (${totalSlides} Slides)`,
        createdAt: new Date().toISOString(),
      };
    } finally {
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  }

  /**
   * Generates a conversational 2-page A4 Company Brochure PDF with inline SVG graphs for B2B outbound sales kits.
   */
  public async generateCompanyBrochurePdf(
    options: CompanyBrochureOptions,
  ): Promise<GeneratedDocumentResult> {
    await fs.mkdir(this.docsDir, { recursive: true });

    const safeCompany = options.companyName.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase() || 'company';
    const fileName = `${safeCompany}_brochure_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.pdf`;
    const filePath = path.join(this.docsDir, fileName);
    const embeddedFontCss = getEmbeddedMontserratFontCss();

    const servicesHtml = (options.services || [])
      .filter(Boolean)
      .slice(0, 5)
      .map(
        (svc, idx) => `
          <div class="brochure-item">
            <span class="brochure-num">0${idx + 1}</span>
            <span>${this.escapeHtml(svc)}</span>
          </div>`,
      )
      .join('');

    const proofHtml = (options.proofPoints || [])
      .filter(Boolean)
      .slice(0, 5)
      .map((pt) => `<li>${this.escapeHtml(pt)}</li>`)
      .join('');

    const contactParts = [
      options.contactName,
      options.contactEmail,
      options.contactPhone,
      options.websiteUrl,
    ].filter((v): v is string => Boolean(v && v.trim()));

    const shortCompany = this.escapeHtml(options.companyName);

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${shortCompany} — Company Overview</title>
  <style>
    ${embeddedFontCss}
    @page { size: A4 portrait; margin: 10mm 12mm; }
    * {
      box-sizing: border-box;
      font-family: 'Montserrat', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    body {
      margin: 0;
      padding: 0;
      color: #0f172a;
      background: #ffffff;
      font-size: 9.4pt;
      line-height: 1.44;
    }
    .sheet {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      height: 273mm;
      gap: 10px;
    }
    .page-break {
      page-break-after: always;
      break-after: page;
    }
    .hero {
      background: linear-gradient(135deg, #0b132b 0%, #1e3a8a 100%);
      color: #ffffff;
      padding: 18px 22px;
      border-radius: 14px;
    }
    .hero-kicker {
      display: inline-block;
      font-size: 7.8pt;
      font-weight: 800;
      letter-spacing: 1.2px;
      text-transform: uppercase;
      color: #38bdf8;
      margin-bottom: 6px;
    }
    .hero-company {
      margin: 0 0 5px 0;
      font-size: 21pt;
      font-weight: 900;
      letter-spacing: -0.5px;
      color: #ffffff;
    }
    .hero-headline {
      margin: 0;
      font-size: 10.8pt;
      font-weight: 500;
      color: #e2e8f0;
      line-height: 1.38;
    }
    .hero-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 10px;
    }
    .hero-tag {
      font-size: 8pt;
      font-weight: 600;
      padding: 3px 10px;
      border-radius: 999px;
      background: rgba(56, 189, 248, 0.16);
      border: 1px solid rgba(125, 211, 252, 0.35);
      color: #bae6fd;
    }
    .card {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 12px 15px;
    }
    .card-white {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 12px 15px;
    }
    .card-label {
      font-size: 8pt;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.9px;
      color: #2563eb;
      margin: 0 0 6px 0;
    }
    .value-prop {
      margin: 0;
      font-size: 9.5pt;
      color: #1e293b;
      line-height: 1.5;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: 1.08fr 0.92fr;
      gap: 10px;
    }
    .grid-equal {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
    }
    .brochure-items {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 4px;
    }
    .brochure-item {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 7px 9px;
      font-size: 8.8pt;
      font-weight: 600;
      color: #0f172a;
    }
    .brochure-num {
      font-size: 7.8pt;
      font-weight: 800;
      color: #2563eb;
      background: #eff6ff;
      padding: 2px 6px;
      border-radius: 6px;
      flex-shrink: 0;
    }
    .proof-list {
      margin: 4px 0 0 0;
      padding-left: 16px;
      color: #1e293b;
      font-size: 8.8pt;
    }
    .proof-list li {
      margin-bottom: 6px;
      line-height: 1.4;
    }
    .step-card {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-top: 3px solid #2563eb;
      border-radius: 10px;
      padding: 10px 12px;
    }
    .step-badge {
      font-size: 7.6pt;
      font-weight: 800;
      color: #2563eb;
      text-transform: uppercase;
      letter-spacing: 0.7px;
      margin-bottom: 4px;
    }
    .step-title {
      font-size: 9.4pt;
      font-weight: 800;
      color: #0f172a;
      margin: 0 0 4px 0;
    }
    .step-desc {
      font-size: 8.4pt;
      color: #475569;
      margin: 0;
      line-height: 1.38;
    }
    .page2-banner {
      background: linear-gradient(135deg, #172554 0%, #0f172a 100%);
      color: #ffffff;
      padding: 13px 18px;
      border-radius: 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .pricing-strip {
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      border-left: 4px solid #2563eb;
      border-radius: 10px;
      padding: 11px 14px;
    }
    .cta-box {
      background: linear-gradient(135deg, #064e3b 0%, #0f172a 100%);
      color: #ffffff;
      border-radius: 12px;
      padding: 13px 18px;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 8px;
    }
    .cta-title {
      margin: 0 0 4px 0;
      font-size: 11pt;
      font-weight: 800;
      color: #6ee7b7;
    }
    .cta-sub {
      margin: 0;
      font-size: 8.6pt;
      color: #e2e8f0;
    }
    .cta-pill {
      display: inline-block;
      background: #10b981;
      color: #042f2e;
      font-weight: 800;
      font-size: 8.2pt;
      padding: 7px 13px;
      border-radius: 8px;
      text-decoration: none;
      white-space: nowrap;
    }
    .footer {
      border-top: 1px solid #e2e8f0;
      padding-top: 7px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 7.8pt;
      color: #64748b;
    }
    .footer-brand {
      display: flex;
      align-items: center;
      gap: 6px;
      font-weight: 700;
      color: #0f172a;
    }
  </style>
</head>
<body>
  <!-- PAGE 1: Friendly Intro, Solutions & Weekly Impact Graph -->
  <div class="sheet page-break">
    <div style="display: flex; flex-direction: column; gap: 10px;">
      <header class="hero">
        <div class="hero-kicker">Hey there — here's a quick, honest look at ${shortCompany}</div>
        <h1 class="hero-company">${shortCompany}</h1>
        <p class="hero-headline">${this.escapeHtml(options.headline)}</p>
        <div class="hero-tags">
          ${options.targetCustomer ? `<span class="hero-tag">Made for: ${this.escapeHtml(options.targetCustomer)}</span>` : ''}
          ${options.location ? `<span class="hero-tag">${this.escapeHtml(options.location)}</span>` : ''}
        </div>
      </header>

      <section class="card">
        <div class="card-label">The Short Story</div>
        <p class="value-prop">${this.escapeHtml(options.valueProposition)}</p>
      </section>

      <section class="grid-2">
        <div class="card">
          <div class="card-label">What We Actually Take Off Your Plate</div>
          <div class="brochure-items">${servicesHtml}</div>
        </div>
        <div class="card">
          <div class="card-label">Why Teams Stick With Us</div>
          <ul class="proof-list">${proofHtml}</ul>
        </div>
      </section>

      <section class="card-white">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
          <div class="card-label" style="margin: 0;">Before vs. With ${shortCompany} — Typical Weekly Workflow</div>
          <span style="font-size: 7.6pt; color: #64748b;">Illustrative team benchmark</span>
        </div>
        <svg viewBox="0 0 640 168" width="100%" height="158" xmlns="http://www.w3.org/2000/svg">
          <rect x="0" y="0" width="640" height="168" fill="#ffffff" rx="8" />
          <!-- Legend -->
          <rect x="335" y="8" width="10" height="10" rx="2" fill="#94a3b8" />
          <text x="350" y="17" font-size="9.5" fill="#475569" font-weight="600">Manual Process</text>
          <rect x="455" y="8" width="10" height="10" rx="2" fill="#2563eb" />
          <text x="470" y="17" font-size="9.5" fill="#0f172a" font-weight="700">With ${shortCompany.slice(0, 22)}</text>

          <!-- Metric 1 -->
          <text x="10" y="44" font-size="10.5" fill="#1e293b" font-weight="700">Weekly Outreach &amp; Follow-Ups</text>
          <rect x="235" y="31" width="95" height="12" rx="4" fill="#cbd5e1" />
          <text x="336" y="41" font-size="9.5" fill="#64748b">~25 / wk</text>
          <rect x="235" y="47" width="310" height="12" rx="4" fill="#2563eb" />
          <text x="552" y="57" font-size="9.5" fill="#1d4ed8" font-weight="700">120+ / wk</text>

          <!-- Metric 2 -->
          <text x="10" y="92" font-size="10.5" fill="#1e293b" font-weight="700">Admin &amp; Chasing Time</text>
          <rect x="235" y="79" width="290" height="12" rx="4" fill="#cbd5e1" />
          <text x="532" y="89" font-size="9.5" fill="#64748b">14 hrs/wk</text>
          <rect x="235" y="95" width="75" height="12" rx="4" fill="#10b981" />
          <text x="317" y="105" font-size="9.5" fill="#047857" font-weight="700">2.5 hrs/wk</text>

          <!-- Metric 3 -->
          <text x="10" y="140" font-size="10.5" fill="#1e293b" font-weight="700">Lead Response Speed</text>
          <rect x="235" y="127" width="220" height="12" rx="4" fill="#cbd5e1" />
          <text x="462" y="137" font-size="9.5" fill="#64748b">18–24 hrs</text>
          <rect x="235" y="143" width="330" height="12" rx="4" fill="#2563eb" />
          <text x="572" y="153" font-size="9.5" fill="#1d4ed8" font-weight="700">&lt; 2 mins</text>
        </svg>
      </section>
    </div>

    <footer class="footer">
      <span>${shortCompany} — Overview (Page 1 of 2)</span>
      <span class="footer-brand">
        ${NEXORA_ICON_BASE64 ? `<img src="${NEXORA_ICON_BASE64}" style="width:14px;height:14px;border-radius:3px;" />` : ''}
        Powered by Nexora AI
      </span>
    </footer>
  </div>

  <!-- PAGE 2: Visual Growth Graphs, Onboarding Flow, Pricing & Friendly CTA -->
  <div class="sheet">
    <div style="display: flex; flex-direction: column; gap: 11px;">
      <div class="page2-banner">
        <div>
          <div style="font-size: 7.8pt; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: #38bdf8;">How It Scales With You</div>
          <div style="font-size: 13pt; font-weight: 800; margin-top: 2px;">What the Numbers &amp; First 90 Days Look Like</div>
        </div>
        <span style="font-size: 8.2pt; font-weight: 700; color: #bae6fd;">${shortCompany}</span>
      </div>

      <section class="grid-equal">
        <!-- Graph 2: 90-Day Momentum Area Curve -->
        <div class="card-white">
          <div class="card-label">90-Day Pipeline Momentum (Illustrative)</div>
          <svg viewBox="0 0 300 175" width="100%" height="165" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#2563eb" stop-opacity="0.32" />
                <stop offset="100%" stop-color="#2563eb" stop-opacity="0.02" />
              </linearGradient>
            </defs>
            <!-- Grid lines -->
            <line x1="35" y1="25" x2="285" y2="25" stroke="#e2e8f0" stroke-dasharray="3,3" />
            <line x1="35" y1="62" x2="285" y2="62" stroke="#e2e8f0" stroke-dasharray="3,3" />
            <line x1="35" y1="99" x2="285" y2="99" stroke="#e2e8f0" stroke-dasharray="3,3" />
            <line x1="35" y1="136" x2="285" y2="136" stroke="#cbd5e1" stroke-width="1.2" />
            <!-- Area & Line -->
            <path d="M 45 124 C 95 112, 130 88, 175 64 C 215 44, 245 33, 275 26 L 275 136 L 45 136 Z" fill="url(#areaGrad)" />
            <path d="M 45 124 C 95 112, 130 88, 175 64 C 215 44, 245 33, 275 26" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round" />
            <!-- Points -->
            <circle cx="45" cy="124" r="4.5" fill="#ffffff" stroke="#2563eb" stroke-width="2.5" />
            <circle cx="120" cy="96" r="4.5" fill="#ffffff" stroke="#2563eb" stroke-width="2.5" />
            <circle cx="195" cy="54" r="4.5" fill="#ffffff" stroke="#2563eb" stroke-width="2.5" />
            <circle cx="275" cy="26" r="5" fill="#10b981" stroke="#ffffff" stroke-width="2" />
            <!-- Labels -->
            <text x="36" y="152" font-size="9" fill="#475569" font-weight="600">Wk 1</text>
            <text x="110" y="152" font-size="9" fill="#475569" font-weight="600">Wk 4</text>
            <text x="184" y="152" font-size="9" fill="#475569" font-weight="600">Wk 8</text>
            <text x="258" y="152" font-size="9" fill="#047857" font-weight="700">Wk 12</text>
            <text x="42" y="166" font-size="8.2" fill="#64748b">Setup</text>
            <text x="108" y="166" font-size="8.2" fill="#64748b">Traction</text>
            <text x="176" y="166" font-size="8.2" fill="#64748b">Steady Flow</text>
            <text x="242" y="166" font-size="8.2" fill="#047857" font-weight="700">3.4x Output</text>
          </svg>
        </div>

        <!-- Graph 3: Time Allocation Donut -->
        <div class="card-white">
          <div class="card-label">Where Your Team's Time Goes</div>
          <div style="display: flex; align-items: center; gap: 14px; margin-top: 8px;">
            <svg viewBox="0 0 140 140" width="132" height="132" xmlns="http://www.w3.org/2000/svg" style="flex-shrink: 0;">
              <circle cx="70" cy="70" r="50" fill="none" stroke="#e2e8f0" stroke-width="18" />
              <!-- 68% Closing & High-Value Calls (circumference ~ 314) -->
              <circle cx="70" cy="70" r="50" fill="none" stroke="#10b981" stroke-width="18" stroke-dasharray="214 314" transform="rotate(-90 70 70)" />
              <!-- 22% Quick Review & Strategy -->
              <circle cx="70" cy="70" r="50" fill="none" stroke="#2563eb" stroke-width="18" stroke-dasharray="69 314" stroke-dashoffset="-214" transform="rotate(-90 70 70)" />
              <!-- 10% Manual Admin -->
              <circle cx="70" cy="70" r="50" fill="none" stroke="#94a3b8" stroke-width="18" stroke-dasharray="31 314" stroke-dashoffset="-283" transform="rotate(-90 70 70)" />
              <text x="70" y="67" text-anchor="middle" font-size="18" font-weight="900" fill="#0f172a">90%</text>
              <text x="70" y="82" text-anchor="middle" font-size="8.5" font-weight="600" fill="#64748b">High-Value</text>
            </svg>
            <div style="display: flex; flex-direction: column; gap: 8px; font-size: 8.5pt;">
              <div><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:#10b981;margin-right:6px;"></span><strong>68%</strong> Real Conversations &amp; Closing</div>
              <div><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:#2563eb;margin-right:6px;"></span><strong>22%</strong> Strategy &amp; Quick Approvals</div>
              <div><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:#94a3b8;margin-right:6px;"></span><strong>10%</strong> Routine Admin</div>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-label">How Getting Started Actually Feels (Zero Stress)</div>
        <div class="grid-3" style="margin-top: 6px;">
          <div class="step-card">
            <div class="step-badge">Step 01</div>
            <h4 class="step-title">Quick 15-Min Chat</h4>
            <p class="step-desc">You tell us who you want to reach and what makes your offer tick. No 40-page forms.</p>
          </div>
          <div class="step-card">
            <div class="step-badge">Step 02</div>
            <h4 class="step-title">We Build &amp; Tailor</h4>
            <p class="step-desc">Within 48–72 hours, your outreach flow, messaging, and guardrails are ready to review.</p>
          </div>
          <div class="step-card">
            <div class="step-badge">Step 03</div>
            <h4 class="step-title">You Stay in Control</h4>
            <p class="step-desc">Approve drafts one-by-one or switch to autopilot anytime with clear daily updates.</p>
          </div>
        </div>
      </section>

      ${
        options.pricingSummary
          ? `<section class="pricing-strip">
               <div class="card-label" style="margin-bottom: 3px;">How Pricing Works (No Surprises)</div>
               <div style="font-size: 9.2pt; font-weight: 600; color: #0f172a;">${this.escapeHtml(options.pricingSummary)}</div>
             </section>`
          : ''
      }
    </div>

    <div>
      <section class="cta-box">
        <div>
          <h3 class="cta-title">Curious how this would look for your team? Let's chat.</h3>
          <p class="cta-sub">${this.escapeHtml(
            contactParts.length > 0
              ? contactParts.join('  •  ')
              : `Reply directly to this email anytime for a relaxed 15-minute walkthrough with ${options.companyName}.`,
          )}</p>
        </div>
        ${
          options.bookingLink
            ? `<a href="${this.escapeHtml(options.bookingLink)}" class="cta-pill">${this.escapeHtml(options.bookingLink)}</a>`
            : `<span class="cta-pill">Reply to Say Hi</span>`
        }
      </section>

      <footer class="footer" style="margin-top: 8px;">
        <span>${shortCompany} — Overview (Page 2 of 2)</span>
        <span class="footer-brand">
          ${NEXORA_ICON_BASE64 ? `<img src="${NEXORA_ICON_BASE64}" style="width:14px;height:14px;border-radius:3px;" />` : ''}
          Powered by Nexora AI
        </span>
      </footer>
    </div>
  </div>
</body>
</html>`;

    let browser: Browser | null = null;
    try {
      const executablePath = process.env.CHROME_EXECUTABLE_PATH || DEFAULT_MAC_CHROME_PATH;
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
      });
      const page = await browser.newPage();
      await page.setContent(htmlContent, { waitUntil: 'load', timeout: 20000 }).catch(() =>
        page.setContent(htmlContent, { waitUntil: 'domcontentloaded', timeout: 15000 }),
      );
      await page.evaluate('document.fonts.ready').catch(() => undefined);
      const brochurePdfBuffer = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
      });
      await this.writePdfAtomically(filePath, brochurePdfBuffer);

      const stats = await fs.stat(filePath);
      const pdfBuf = await fs.readFile(filePath).catch(() => null);
      let estimatedPages = 2;
      if (pdfBuf) {
        try {
          const parsed = await pdfParse(pdfBuf);
          if (parsed.numpages >= 1) estimatedPages = parsed.numpages;
        } catch {
          // keep 2
        }
      }
      const firebaseUrl = pdfBuf
        ? await uploadToFirebaseStorage(`documents/${fileName}`, pdfBuf, 'application/pdf')
        : null;

      logger.info({ fileName, estimatedPages, sizeBytes: stats.size }, 'Generated 2-page Company Brochure PDF');
      return {
        fileName,
        filePath,
        fileSizeBytes: stats.size,
        estimatedPages,
        downloadUrl: firebaseUrl || buildSignedDocumentDownloadUrl(fileName),
        docKind: 'OTHER',
        docLabel: `${options.companyName} — 2-Page Company Brochure`,
        createdAt: new Date().toISOString(),
      };
    } finally {
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  }

  private escapeHtml(str: string): string {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}

export const documentGeneratorService = new DocumentGeneratorService();
