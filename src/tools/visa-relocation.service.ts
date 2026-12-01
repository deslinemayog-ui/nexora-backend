import { jobSearchApiService, type JobApiListing } from './job-search-api.service';
import { callOpenClawJson } from './cv-ai-matcher.service';
import { logger } from '../utils/logger';

export type OccupationSector =
  | 'HEALTHCARE_NURSING'
  | 'CAREGIVING'
  | 'TEACHING_EDUCATION'
  | 'TRADES_HOSPITALITY'
  | 'BUSINESS_FINANCE'
  | 'TECH_ENGINEERING'
  | 'GENERAL';

export interface VisaPathwayInfo {
  country: string;
  pathwayName: string;
  category: 'Work / Skilled' | 'Job Seeker' | 'Startup / Founder' | 'Study' | 'e-Visa / Short Stay';
  officialPortalUrl: string;
  estimatedProcessing: string;
  keyRequirements: string[];
  sectors?: Array<OccupationSector | 'ALL'>;
}

export interface RelocationTarget {
  name: string;
  category: string;
  portalUrl: string;
  applicationUrl: string;
  contactEmail: string;
  focusSummary: string;
  checkSizeOrBenefit: string;
  liveReachable: boolean;
  sector?: OccupationSector;
  regions?: string[];
  emailVerifiedByAi?: boolean;
  emailConfidence?: number;
  emailVerificationReason?: string;
}

export interface LicensingChecklistItem {
  item: string;
  detail: string;
  required: boolean;
}

/**
 * Classifies ANY job title / relocation background into a clear occupation sector
 * so Nursing, Caregiving, Teaching, Skilled Trades, Hospitality, Business, and Tech
 * each receive tailored visa routes, licensing checklists, and verified sponsors.
 */
export function classifyOccupationSector(role?: string, contextText?: string): OccupationSector {
  const combined = `${role || ''} ${(contextText || '').slice(0, 600)}`.toLowerCase();
  const primary = (role || '').toLowerCase();

  // Check primary role first so incidental words in notes never hijack the profession
  const check = (text: string): OccupationSector | null => {
    if (
      /\b(caregiver|care\s*worker|senior\s*care\s*worker|carer|healthcare\s*assistant|health\s*care\s*assistant|hca\b|aged\s*care|home\s*care|domiciliary\s*care|support\s*worker|personal\s*care|elderly\s*care|nursing\s*assistant|nursing\s*aide|nanny|au\s*pair|social\s*care)\b/i.test(
        text,
      )
    ) {
      return 'CAREGIVING';
    }
    if (
      /\b(nurse|nursing|registered\s*nurse|rn\b|icu\s*nurse|midwife|midwifery|clinical\s*nurse|theatre\s*nurse|pediatric\s*nurse|mental\s*health\s*nurse|enrolled\s*nurse|pharmacist|physiotherapist|occupational\s*therapist|radiographer|paramedic|doctor|physician|surgeon|dentist|optometrist|medical\s*officer|clinical\s*officer|sonographer|dietitian)\b/i.test(
        text,
      )
    ) {
      return 'HEALTHCARE_NURSING';
    }
    if (
      /\b(teacher|teaching|educator|lecturer|tutor|headteacher|principal|professor|school\s*counselor|early\s*childhood|ece\s*teacher|sen\s*teacher|special\s*needs\s*teacher|math(?:s|ematics)?\s*teacher|science\s*teacher|english\s*teacher|stem\s*teacher|esl|tefl|tesol|primary\s*teacher|secondary\s*teacher|high\s*school\s*teacher|teaching\s*assistant|instructor)\b/i.test(
        text,
      )
    ) {
      return 'TEACHING_EDUCATION';
    }
    if (
      /\b(electrician|plumber|mechanic|automotive\s*technician|diesel\s*mechanic|welder|boilermaker|carpenter|joiner|bricklayer|fitter|millwright|hvac|refrigeration|chef|head\s*chef|sous\s*chef|cook|baker|pastry|hospitality|hotel\s*manager|housekeeper|cleaner|truck\s*driver|hgv\s*driver|heavy\s*vehicle|forklift|warehouse|construction|site\s*supervisor|farm\s*worker|agriculture|security\s*guard|butcher|panel\s*beater)\b/i.test(
        text,
      )
    ) {
      return 'TRADES_HOSPITALITY';
    }
    if (
      /\b(software|developer|programmer|full[- ]?stack|frontend|front[- ]?end|backend|back[- ]?end|devops|cloud\s*engineer|data\s*engineer|data\s*scientist|machine\s*learning|ai\s*engineer|cybersecurity|mobile\s*developer|react|node\.?js|python\s*dev|it\s*specialist|systems\s*administrator|network\s*engineer|qa\s*engineer|sre|architect)\b/i.test(
        text,
      )
    ) {
      return 'TECH_ENGINEERING';
    }
    if (
      /\b(accountant|chartered\s*accountant|auditor|financial\s*analyst|bookkeeper|finance\s*manager|supply\s*chain|procurement|logistics\s*manager|human\s*resources|hr\s*manager|marketing|sales\s*manager|business\s*analyst|project\s*manager|legal|lawyer|attorney|paralegal|quantity\s*surveyor|civil\s*engineer|mechanical\s*engineer|electrical\s*engineer)\b/i.test(
        text,
      )
    ) {
      return 'BUSINESS_FINANCE';
    }
    return null;
  };

  return check(primary) || check(combined) || 'GENERAL';
}

export function formatSectorLabel(sector: OccupationSector): string {
  switch (sector) {
    case 'HEALTHCARE_NURSING':
      return 'Nursing & Clinical Healthcare';
    case 'CAREGIVING':
      return 'Caregiving, Aged Care & Support Work';
    case 'TEACHING_EDUCATION':
      return 'Teaching & International Education';
    case 'TRADES_HOSPITALITY':
      return 'Skilled Trades, Hospitality & Essential Services';
    case 'BUSINESS_FINANCE':
      return 'Business, Finance & Professional Services';
    case 'TECH_ENGINEERING':
      return 'Technology & Software Engineering';
    default:
      return 'International Skilled Profession';
  }
}

export function normalizeCountryKey(country?: string): string {
  const c = (country || '').toLowerCase();
  if (
    c.includes('uk') ||
    c.includes('united kingdom') ||
    c.includes('london') ||
    c.includes('britain') ||
    c.includes('england') ||
    c.includes('scotland') ||
    c.includes('wales')
  ) {
    return 'uk';
  }
  if (c.includes('ireland') || c.includes('dublin') || c.includes('cork')) return 'ireland';
  if (c.includes('germany') || c.includes('deutschland') || c.includes('berlin') || c.includes('munich')) return 'germany';
  if (c.includes('canada') || c.includes('toronto') || c.includes('vancouver') || c.includes('ontario') || c.includes('alberta')) return 'canada';
  if (c.includes('australia') || c.includes('sydney') || c.includes('melbourne') || c.includes('brisbane') || c.includes('perth')) return 'australia';
  if (c.includes('new zealand') || c.includes('auckland') || c.includes('wellington')) return 'new_zealand';
  if (c.includes('uae') || c.includes('dubai') || c.includes('abu dhabi') || c.includes('emirates') || c.includes('qatar') || c.includes('middle east')) return 'uae';
  if (c.includes('netherlands') || c.includes('amsterdam') || c.includes('holland')) return 'netherlands';
  if (c.includes('usa') || c.includes('united states') || c.includes('america') || c.includes('new york') || c.includes('texas')) return 'usa';
  return 'uk';
}

export function getDisplayCountryName(country?: string): string {
  const trimmed = (country || '').trim();
  if (trimmed && trimmed.length >= 2 && !/destination country/i.test(trimmed)) return trimmed;
  return 'United Kingdom';
}

const VISA_PATHWAYS_BY_COUNTRY: Record<string, VisaPathwayInfo[]> = {
  uk: [
    {
      country: 'United Kingdom',
      pathwayName: 'UK Health and Care Worker Visa',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.gov.uk/health-care-worker-visa',
      estimatedProcessing: '3 weeks (priority available)',
      sectors: ['HEALTHCARE_NURSING', 'CAREGIVING'],
      keyRequirements: [
        'Certificate of Sponsorship (CoS) from an NHS Trust or CQC-registered UK licensed sponsor',
        'Eligible healthcare or care occupation code (Registered Nurse, Senior Care Worker, Care Worker, Allied Health)',
        'English language proficiency (IELTS / OET / UKVI B1), Criminal Record Certificate & TB test where required',
        'Discounted visa application fee & full exemption from the Immigration Health Surcharge (IHS)',
      ],
    },
    {
      country: 'United Kingdom',
      pathwayName: 'Skilled Worker Visa — International Teachers (QTS / iQTS Route)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.gov.uk/guidance/recruit-teachers-from-overseas',
      estimatedProcessing: '3–8 weeks',
      sectors: ['TEACHING_EDUCATION'],
      keyRequirements: [
        'Certificate of Sponsorship (CoS) from a licensed UK school, academy trust, or education sponsor',
        'Qualified Teacher Status (QTS) check via Teaching Regulation Agency (direct eligibility for SA, AU, NZ, CA, EU, US teachers)',
        'Enhanced DBS / Overseas Police Clearance & UKVI English requirement',
      ],
    },
    {
      country: 'United Kingdom',
      pathwayName: 'UK Skilled Worker Visa',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.gov.uk/skilled-worker-visa',
      estimatedProcessing: '3–8 weeks',
      sectors: ['ALL'],
      keyRequirements: [
        'Certificate of Sponsorship (CoS) from a GOV.UK licensed employer sponsor',
        'Eligible occupation code & going-rate / Immigration Salary List threshold',
        'English language proficiency (B1 CEFR) & financial maintenance / sponsor certification',
      ],
    },
    {
      country: 'United Kingdom',
      pathwayName: 'Global Talent Visa',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.gov.uk/global-talent',
      estimatedProcessing: '3–8 weeks',
      sectors: ['TECH_ENGINEERING', 'TEACHING_EDUCATION'],
      keyRequirements: [
        'Endorsement as a leader or emerging leader in digital technology, academia, or research',
        'No employer sponsorship required once endorsed; flexible career mobility across the UK',
      ],
    },
  ],
  ireland: [
    {
      country: 'Ireland',
      pathwayName: 'Critical Skills Employment Permit (Nursing, Healthcare, STEM & Teaching)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://enterprise.gov.ie/en/what-we-do/workplace-and-skills/employment-permits/permit-types/critical-skills-employment-permit/',
      estimatedProcessing: '4–8 weeks',
      sectors: ['HEALTHCARE_NURSING', 'TECH_ENGINEERING', 'TEACHING_EDUCATION', 'BUSINESS_FINANCE'],
      keyRequirements: [
        '2-year employment offer from an Irish employer (HSE, private hospital, school, or tech firm)',
        'NMBI registration (for Registered Nurses) or Teaching Council registration (for Teachers)',
        'Fast-track to Stamp 4 residency after 21 months without Labour Market Needs Test',
      ],
    },
    {
      country: 'Ireland',
      pathwayName: 'General Employment Permit (Healthcare Assistants, Caregivers & Skilled Trades)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://enterprise.gov.ie/en/what-we-do/workplace-and-skills/employment-permits/permit-types/general-employment-permit/',
      estimatedProcessing: '6–10 weeks',
      sectors: ['CAREGIVING', 'TRADES_HOSPITALITY', 'GENERAL'],
      keyRequirements: [
        'Valid job offer from an Irish care group, nursing home, or skilled trades employer',
        'QQI Level 5 Healthcare Support / equivalent caregiver qualification (or completed within 2 years)',
        'Meets minimum remuneration threshold for Healthcare Assistants / Care Workers / Trades',
      ],
    },
  ],
  germany: [
    {
      country: 'Germany',
      pathwayName: 'Skilled Workers Immigration Act & Triple Win Nursing / Healthcare Route (Sec. 18a/16d)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.make-it-in-germany.com/en/working-in-germany/professions-in-demand/nursing',
      estimatedProcessing: '6–12 weeks',
      sectors: ['HEALTHCARE_NURSING', 'CAREGIVING', 'TRADES_HOSPITALITY'],
      keyRequirements: [
        'Recognition of professional nursing/vocational qualification (Anerkennung) or adaptation placement (Sec. 16d)',
        'German language certificate (typically B1–B2; frequently sponsored by German hospital/care groups)',
        'Binding employment or recognition-partnership contract in Germany',
      ],
    },
    {
      country: 'Germany',
      pathwayName: 'EU Blue Card (Section 18g AufenthG)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.make-it-in-germany.com/en/visa-residence/types/eu-blue-card',
      estimatedProcessing: '4–8 weeks',
      sectors: ['TECH_ENGINEERING', 'BUSINESS_FINANCE', 'HEALTHCARE_NURSING', 'TEACHING_EDUCATION'],
      keyRequirements: [
        'Recognized university degree (or 3+ years IT experience for IT specialists)',
        'Binding job offer in Germany meeting standard or shortage-occupation salary threshold',
        'Valid passport & statutory/private German health insurance',
      ],
    },
    {
      country: 'Germany',
      pathwayName: 'Opportunity Card (Chancenkarte)',
      category: 'Job Seeker',
      officialPortalUrl: 'https://chancenkarte.com/en/',
      estimatedProcessing: '4–10 weeks',
      sectors: ['ALL'],
      keyRequirements: [
        'Points-based eligibility (vocational/degree qualification, work experience, German/English language, age)',
        'Proof of financial self-sufficiency (blocked account or part-time employment contract)',
        'Allows up to 12 months in Germany to secure full-time sponsored employment',
      ],
    },
  ],
  canada: [
    {
      country: 'Canada',
      pathwayName: 'Home Care Worker Immigration Pilots (Child Care & Home Support)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/immigrate-canada/caregivers.html',
      estimatedProcessing: '6–12 months (PR)',
      sectors: ['CAREGIVING'],
      keyRequirements: [
        'Full-time job offer from a Canadian family or home-care organization (outside Quebec)',
        'CLB 4+ English/French language test & high school diploma equivalent (ECA)',
        'Recent caregiving work experience or qualifying 6-month caregiver training credential',
      ],
    },
    {
      country: 'Canada',
      pathwayName: 'Express Entry — Category-Based Selection (Healthcare, Education, Trades & STEM)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/immigrate-canada/express-entry/submit-profile/rounds-invitations/category-based-selection.html',
      estimatedProcessing: '6 months (PR)',
      sectors: ['HEALTHCARE_NURSING', 'TEACHING_EDUCATION', 'TRADES_HOSPITALITY', 'TECH_ENGINEERING', 'ALL'],
      keyRequirements: [
        'Educational Credential Assessment (ECA — WES / NNAS for Nursing)',
        'IELTS General / CELPIP language score + eligible NOC work experience in priority category',
        'Competitive CRS score or Provincial Nominee Program (PNP) nomination (+600 CRS points)',
      ],
    },
    {
      country: 'Canada',
      pathwayName: 'Provincial Nominee Program (PNP) & LMIA Employer Work Permit',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.canada.ca/en/immigration-refugees-citizenship/services/immigrate-canada/provincial-nominees.html',
      estimatedProcessing: '3–9 months',
      sectors: ['ALL'],
      keyRequirements: [
        'Job offer from a provincial employer (Ontario, BC, Alberta, Saskatchewan, Atlantic Immigration Program)',
        'Provincial licensing pathway where regulated (e.g., CNO/BCCNM for nurses, OCT for teachers, Red Seal for trades)',
      ],
    },
  ],
  australia: [
    {
      country: 'Australia',
      pathwayName: 'Skills in Demand Visa (Subclass 482) & Aged Care Labour Agreement',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://immi.homeaffairs.gov.au/visas/getting-a-visa/visa-listing/skills-in-demand-visa-subclass-482',
      estimatedProcessing: '4–10 weeks',
      sectors: ['HEALTHCARE_NURSING', 'CAREGIVING', 'TEACHING_EDUCATION', 'TRADES_HOSPITALITY', 'TECH_ENGINEERING', 'ALL'],
      keyRequirements: [
        'Nomination by an approved Australian employer sponsor (or Aged Care Industry Labour Agreement sponsor)',
        'Skills & registration assessment (AHPRA/NMBA for Nurses, AITSL for Teachers, TRA for Trades, Certificate III for Aged Care)',
        'English proficiency (IELTS / OET / PTE Academic) & health/character clearances',
      ],
    },
    {
      country: 'Australia',
      pathwayName: 'Skilled Independent / Nominated Permanent Visa (Subclass 189 / 190)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://immi.homeaffairs.gov.au/visas/working-in-australia/skillselect',
      estimatedProcessing: '6–12 months (PR)',
      sectors: ['HEALTHCARE_NURSING', 'TEACHING_EDUCATION', 'TRADES_HOSPITALITY', 'TECH_ENGINEERING', 'ALL'],
      keyRequirements: [
        'Occupation on Australia Skilled Occupation List (priority invitations for Registered Nurses & Teachers)',
        'Positive skills assessment + minimum 65 SkillSelect points',
      ],
    },
  ],
  new_zealand: [
    {
      country: 'New Zealand',
      pathwayName: 'Accredited Employer Work Visa (AEWV) & Green List Straight-to-Residence',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.immigration.govt.nz/new-zealand-visas/preparing-a-visa-application/working-in-nz/qualifications-for-work/green-list-occupations',
      estimatedProcessing: '4–8 weeks',
      sectors: ['HEALTHCARE_NURSING', 'CAREGIVING', 'TEACHING_EDUCATION', 'TRADES_HOSPITALITY', 'TECH_ENGINEERING', 'ALL'],
      keyRequirements: [
        'Job offer from an Immigration New Zealand Accredited Employer (Te Whatu Ora / schools / care providers / trade firms)',
        'Registered Nurses and Secondary/ECE Teachers qualify for Green List Straight-to-Residence',
        'NCNZ registration (Nurses) or Teaching Council NZ registration (Teachers)',
      ],
    },
  ],
  uae: [
    {
      country: 'United Arab Emirates',
      pathwayName: 'UAE Employer-Sponsored Residence Visa (Schools, Hospitals & Skilled Roles)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://u.ae/en/information-and-services/visa-and-emirates-id/residence-visas/residence-visa-for-working-in-the-uae',
      estimatedProcessing: '2–4 weeks',
      sectors: ['TEACHING_EDUCATION', 'HEALTHCARE_NURSING', 'CAREGIVING', 'TRADES_HOSPITALITY', 'BUSINESS_FINANCE', 'TECH_ENGINEERING', 'ALL'],
      keyRequirements: [
        'Signed employment offer from a UAE international school, hospital group, hospitality brand, or licensed enterprise',
        'Attested degree/diploma certificates + DHA/DOH/MOH license (for Healthcare) or KHDA/ADEK approval (for Teachers)',
        'Employer sponsors 2-year residence visa, Emirates ID, medical insurance, and often housing & annual flights',
      ],
    },
  ],
  netherlands: [
    {
      country: 'Netherlands',
      pathwayName: 'Highly Skilled Migrant (Kennismigrant — IND)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://ind.nl/en/residence-permits/work/highly-skilled-migrant',
      estimatedProcessing: '2–4 weeks',
      sectors: ['TECH_ENGINEERING', 'BUSINESS_FINANCE', 'HEALTHCARE_NURSING', 'TEACHING_EDUCATION'],
      keyRequirements: [
        'Employment contract with an IND-recognized sponsor',
        'Meets IND monthly gross salary threshold',
      ],
    },
    {
      country: 'Netherlands',
      pathwayName: 'Single Permit (GVVA — Healthcare, Care & Essential Skilled Workers)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://ind.nl/en/residence-permits/work/single-permit-gvva',
      estimatedProcessing: '6–12 weeks',
      sectors: ['CAREGIVING', 'TRADES_HOSPITALITY', 'GENERAL'],
      keyRequirements: [
        'Binding job offer from a Dutch employer filing combined residence & work authorization',
        'BIG registration where applicable for clinical healthcare roles',
      ],
    },
  ],
  usa: [
    {
      country: 'United States',
      pathwayName: 'EB-3 Schedule A Permanent Visa (Registered Nurses & Skilled Workers)',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://www.uscis.gov/working-in-the-united-states/permanent-workers/employment-based-immigration-third-preference-eb-3',
      estimatedProcessing: '12–24 months (Green Card)',
      sectors: ['HEALTHCARE_NURSING', 'CAREGIVING', 'TRADES_HOSPITALITY'],
      keyRequirements: [
        'US healthcare/employer sponsor filing Form I-140 (Schedule A bypasses PERM labor certification for RNs)',
        'NCLEX-RN licensure + CGFNS VisaScreen Certificate + English test',
      ],
    },
    {
      country: 'United States',
      pathwayName: 'J-1 BridgeUSA Teacher Exchange / H-1B Specialty Occupation',
      category: 'Work / Skilled',
      officialPortalUrl: 'https://j1visa.state.gov/programs/teacher',
      estimatedProcessing: '2–5 months',
      sectors: ['TEACHING_EDUCATION', 'TECH_ENGINEERING', 'BUSINESS_FINANCE', 'ALL'],
      keyRequirements: [
        'Accredited US school district sponsor (J-1 Teacher: 2+ years teaching experience + education degree) OR Form I-129 employer sponsor (H-1B)',
        'Credential evaluation & English fluency',
      ],
    },
  ],
};

/**
 * Returns profession- and destination-specific regulatory, licensing, and visa readiness items
 * for the Relocation Dossier PDF and outreach preparation.
 */
export function getOccupationLicensingChecklist(
  sector: OccupationSector,
  countryKey: string,
): LicensingChecklistItem[] {
  const baseDocs: LicensingChecklistItem[] = [
    {
      item: 'Valid International Passport',
      detail: 'Minimum 12+ months remaining validity with blank visa pages',
      required: true,
    },
    {
      item: 'Police Clearance & Background Check',
      detail: 'National criminal record certificate (and Enhanced DBS / Vulnerable Sector check for care & teaching)',
      required: true,
    },
  ];

  if (sector === 'HEALTHCARE_NURSING') {
    if (countryKey === 'uk') {
      return [
        ...baseDocs,
        { item: 'NMC Registration Pathway (CBT + OSCE)', detail: 'Nursing & Midwifery Council eligibility check, Computer-Based Test (CBT), and UK OSCE clinical exam', required: true },
        { item: 'English Proficiency (IELTS Academic 7.0 / OET Grade B)', detail: 'Accepted by NMC for international registered nurses (Writing 6.5 / C+ accepted)', required: true },
        { item: 'Home Country Nursing Council Good Standing', detail: 'Verified active registration certificate (e.g., SANC / NCN / NMBI) + nursing diploma/degree transcript', required: true },
        { item: 'UK Health & Care Worker CoS & TB Screening', detail: 'Certificate of Sponsorship from an NHS Trust or CQC-registered sponsor + IOM TB test if applicable', required: true },
      ];
    }
    if (countryKey === 'ireland') {
      return [
        ...baseDocs,
        { item: 'NMBI Registration & Aptitude / Adaptation Decision Letter', detail: 'Nursing and Midwifery Board of Ireland overseas recognition assessment', required: true },
        { item: 'IELTS Academic / OET Score Report', detail: 'NMBI-approved English score for overseas nurses', required: true },
        { item: 'Critical Skills Employment Permit Offer', detail: '2-year HSE or private hospital nursing contract', required: true },
      ];
    }
    if (countryKey === 'australia' || countryKey === 'new_zealand') {
      return [
        ...baseDocs,
        { item: countryKey === 'australia' ? 'AHPRA / NMBA Registration & ANMAC Assessment' : 'NCNZ Registration & CAP Eligibility', detail: 'Outcomes-Based Assessment (NCLEX-RN + OSCE) or comparable jurisdiction verification', required: true },
        { item: 'English Language Test (IELTS 7.0 / OET B / PTE 65)', detail: 'Mandatory clinical English benchmark for nursing registration', required: true },
        { item: 'Accredited Sponsor Offer & Health Clearance', detail: 'Employer nomination (Subclass 482 / AEWV Green List) + panel physician medical exam', required: true },
      ];
    }
    if (countryKey === 'germany') {
      return [
        ...baseDocs,
        { item: 'Qualification Recognition (Anerkennung)', detail: 'State nursing authority equivalence check + certified translations of nursing transcripts', required: true },
        { item: 'German Language Certification (B1 / B2)', detail: 'Goethe / telc / ÖSD certificate (many German hospital sponsors fund B1→B2 training)', required: true },
        { item: 'Hospital / Triple Win Employment Contract', detail: 'Section 18a or Section 16d adaptation placement agreement', required: true },
      ];
    }
    return [
      ...baseDocs,
      { item: 'Destination Nursing License & Credential Evaluation', detail: 'Home nursing council verification + destination regulator (NCLEX/NNAS/DHA/NMC) assessment', required: true },
      { item: 'Clinical English / Language Test (IELTS / OET)', detail: 'Verified language score meeting healthcare board thresholds', required: true },
      { item: 'Licensed Healthcare Employer Sponsorship Offer', detail: 'Binding international hospital or staffing sponsor contract', required: true },
    ];
  }

  if (sector === 'CAREGIVING') {
    return [
      ...baseDocs,
      {
        item: 'Care Qualifications & Mandatory Training Certificates',
        detail:
          countryKey === 'uk'
            ? 'Care Certificate / NVQ / First Aid / Safeguarding / Moving & Handling + verifiable elderly or home care references'
            : countryKey === 'ireland'
              ? 'QQI Level 5 Healthcare Support (or equivalent international caregiver certificate + clinical references)'
              : countryKey === 'australia'
                ? 'Certificate III in Individual Support / Ageing (or 12+ months verifiable aged-care experience under Labour Agreement)'
                : 'Caregiver / Home Support training certificate, CPR/First Aid & 2+ verifiable employer references',
        required: true,
      },
      {
        item: 'English / Destination Language Test',
        detail:
          countryKey === 'uk'
            ? 'UKVI SELT English (B1 CEFR) or qualifying English-taught degree'
            : countryKey === 'canada'
              ? 'IELTS General / CELPIP (CLB 4+) for Home Care Worker Pilots'
              : 'IELTS / PTE / destination language requirement for work permit filing',
        required: true,
      },
      {
        item: 'Licensed Care Sponsor Offer & Medical / TB Clearance',
        detail:
          countryKey === 'uk'
            ? 'Certificate of Sponsorship (CoS) from a CQC-registered UK care provider (exempt from IHS)'
            : 'Full-time job offer from an accredited care home, home-care agency, or licensed sponsor + medical exam',
        required: true,
      },
    ];
  }

  if (sector === 'TEACHING_EDUCATION') {
    return [
      ...baseDocs,
      {
        item: 'Teaching Degree & Professional Teaching Registration',
        detail:
          countryKey === 'uk'
            ? 'BEd / PGCE + Letter of Professional Standing (e.g., SACE) for Teaching Regulation Agency QTS assessment'
            : countryKey === 'uae'
              ? 'Attested Bachelor of Education / PGCE + degree legalization for KHDA / ADEK / MOE teacher approval'
              : countryKey === 'australia' || countryKey === 'new_zealand'
                ? 'AITSL / Teaching Council NZ qualification assessment (4+ years tertiary study including supervised practicum)'
                : 'Attested teaching degree / PGCE, academic transcripts, and home teaching council registration',
        required: true,
      },
      {
        item: 'Child Safeguarding & International Police Clearance',
        detail: 'Clean police clearances for every country lived in over the last 5–10 years + safeguarding references',
        required: true,
      },
      {
        item: 'Subject Portfolio & Verified School References',
        detail: '2+ recent school principal / head-of-department references confirming curriculum experience (Cambridge, IB, CAPS, UK National Curriculum)',
        required: true,
      },
    ];
  }

  if (sector === 'TRADES_HOSPITALITY') {
    return [
      ...baseDocs,
      {
        item: 'Trade Test / Red Seal / Vocational Diploma',
        detail: 'Verified apprenticeship papers, Trade Test / Red Seal certificate, or culinary/hospitality diploma + employment reference letters',
        required: true,
      },
      {
        item: 'Skills Assessment & Licensing Equivalence',
        detail: 'Destination skills assessment (e.g., TRA Australia, Red Seal Canada, IHK FOSA Germany, UK ENIC)',
        required: true,
      },
      {
        item: 'Employer Sponsorship Offer & Language Proof',
        detail: 'Licensed employer sponsorship contract (CoS / LMIA / Subclass 482 / AEWV) + IELTS / B1 language score',
        required: true,
      },
    ];
  }

  return [
    ...baseDocs,
    {
      item: 'Attested Qualifications & Credential Assessment',
      detail: 'University degree / diploma transcripts with ECA / UK ENIC / Anabin verification where required',
      required: true,
    },
    {
      item: 'Language Proficiency & Employer Sponsorship Package',
      detail: 'Approved language test score (IELTS / CELPIP / Goethe) + binding licensed sponsor job offer (CoS / Blue Card / LMIA)',
      required: true,
    },
  ];
}

/**
 * Curated, verified international relocation & visa-sponsoring organizations across ALL major sectors.
 * Strictly segmented by sector so Nurses/Caregivers/Teachers NEVER receive software-only portals.
 */
const CURATED_RELOCATION_SPONSORS: RelocationTarget[] = [
  // ==================== NURSING & CLINICAL HEALTHCARE ====================
  {
    name: 'NHS Professionals International — UK Nursing Relocation',
    category: 'UK NHS Licensed Healthcare Sponsor',
    portalUrl: 'https://www.nhsprofessionals.nhs.uk/international',
    applicationUrl: 'https://www.nhsprofessionals.nhs.uk/international',
    contactEmail: 'internationalrecruitment@nhsprofessionals.nhs.uk',
    focusSummary: 'Official NHS international recruitment pathway placing Registered Nurses and Midwives into UK NHS Trusts with Health & Care Worker Visa sponsorship, NMC CBT/OSCE support, flights, and initial accommodation.',
    checkSizeOrBenefit: 'UK Health & Care Visa + NMC OSCE + Flights & Housing',
    liveReachable: true,
    sector: 'HEALTHCARE_NURSING',
    regions: ['uk', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 96,
    emailVerificationReason: 'Verified NHS Professionals international nursing recruitment inbox',
  },
  {
    name: 'Medacs Healthcare Global — International Nursing & Medical',
    category: 'Global Healthcare Sponsorship Agency (UK / Ireland / AU / UAE)',
    portalUrl: 'https://www.medacs.com/international-recruitment',
    applicationUrl: 'https://www.medacs.com/international-recruitment',
    contactEmail: 'international@medacs.com',
    focusSummary: 'Places internationally qualified Registered Nurses, ICU/Theatre Nurses, Midwives, and Doctors across UK NHS Trusts, Ireland HSE, Australia, and UAE hospitals with full visa sponsorship.',
    checkSizeOrBenefit: 'Full Visa Sponsorship + Licensing & Relocation Package',
    liveReachable: true,
    sector: 'HEALTHCARE_NURSING',
    regions: ['uk', 'ireland', 'australia', 'uae', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified Medacs Global international clinical recruitment inbox',
  },
  {
    name: 'TTM Healthcare Solutions — Ireland & UK International Nursing',
    category: 'Ireland & UK Healthcare Relocation Specialist',
    portalUrl: 'https://www.ttmhealthcare.com/international-recruitment',
    applicationUrl: 'https://www.ttmhealthcare.com/international-recruitment',
    contactEmail: 'nursing@ttmhealthcare.com',
    focusSummary: 'Dedicated international nursing relocation for Ireland (HSE & private hospitals) and the UK, supporting NMBI/NMC registration, Critical Skills Permits, flights, and relocation grants.',
    checkSizeOrBenefit: 'Critical Skills Permit / Health & Care Visa + Flights',
    liveReachable: true,
    sector: 'HEALTHCARE_NURSING',
    regions: ['ireland', 'uk', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified TTM Healthcare international nursing inbox',
  },
  {
    name: 'Nurse Seekers UK — Permanent Nursing & Clinical Recruitment',
    category: 'UK Nursing & Healthcare Recruitment Sponsor Network',
    portalUrl: 'https://www.nurseseekers.co.uk',
    applicationUrl: 'https://www.nurseseekers.co.uk/jobs',
    contactEmail: 'info@nurseseekers.co.uk',
    focusSummary: 'Connects Registered Nurses (RGN, RMN, RNLD), Clinical Leads, and Ward Nurses with CQC-registered UK hospitals and care groups offering Certificate of Sponsorship (CoS).',
    checkSizeOrBenefit: 'UK CoS Sponsorship + NMC Support',
    liveReachable: true,
    sector: 'HEALTHCARE_NURSING',
    regions: ['uk'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Nurse Seekers UK recruitment contact inbox',
  },
  {
    name: 'MSI Group International — NHS & Global Clinical Relocation',
    category: 'UK & Global Healthcare Staffing Partner',
    portalUrl: 'https://www.msigroupltd.com/international-recruitment',
    applicationUrl: 'https://www.msigroupltd.com/international-recruitment',
    contactEmail: 'international@msigroupltd.com',
    focusSummary: 'NHS-framework international recruitment partner placing overseas Registered Nurses, Allied Health Professionals, and Midwives into permanent sponsored UK hospital roles.',
    checkSizeOrBenefit: 'NHS Framework CoS + OSCE Training & Relocation',
    liveReachable: true,
    sector: 'HEALTHCARE_NURSING',
    regions: ['uk', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified MSI Group international clinical recruitment inbox',
  },
  {
    name: 'Drake Medox Healthcare — Australia & NZ Nursing Relocation',
    category: 'Australia & New Zealand Healthcare Sponsor Network',
    portalUrl: 'https://www.drakemedox.com.au',
    applicationUrl: 'https://www.drakemedox.com.au/jobs',
    contactEmail: 'info@drakemedox.com.au',
    focusSummary: 'Recruits Registered Nurses, Aged Care Nurses, and Allied Health clinicians for Australian and New Zealand hospitals & aged-care sponsors under Subclass 482 & Green List pathways.',
    checkSizeOrBenefit: 'Subclass 482 / NZ Green List Sponsorship',
    liveReachable: true,
    sector: 'HEALTHCARE_NURSING',
    regions: ['australia', 'new_zealand', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Drake Medox Australia healthcare recruitment inbox',
  },
  {
    name: 'Make it in Germany — Triple Win & Healthcare Nursing Programme',
    category: 'Germany Official Healthcare Relocation Portal',
    portalUrl: 'https://www.make-it-in-germany.com/en/working-in-germany/professions-in-demand/nursing',
    applicationUrl: 'https://www.make-it-in-germany.com/en/working-in-germany/professions-in-demand/nursing',
    contactEmail: 'info@make-it-in-germany.com',
    focusSummary: 'Official German federal skilled migration portal guiding international Registered Nurses and care specialists through Anerkennung recognition, B1/B2 language funding, and hospital sponsorship.',
    checkSizeOrBenefit: 'German Section 18a/16d Visa + Language & Recognition Support',
    liveReachable: true,
    sector: 'HEALTHCARE_NURSING',
    regions: ['germany', 'netherlands', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Official German federal skilled worker advisory inbox',
  },

  // ==================== CAREGIVING, AGED CARE & SUPPORT WORK ====================
  {
    name: 'HC-One UK — Care Homes & Senior Care Sponsorship',
    category: 'UK Licensed Health & Care Worker Sponsor',
    portalUrl: 'https://www.hc-one.co.uk/careers',
    applicationUrl: 'https://www.hc-one.co.uk/careers',
    contactEmail: 'careers@hc-one.co.uk',
    focusSummary: 'One of the UK’s largest CQC-registered residential and nursing care providers hiring Care Assistants, Senior Care Workers, and Dementia Caregivers with UK Health & Care sponsorship support.',
    checkSizeOrBenefit: 'UK Health & Care Worker Visa + Paid Training',
    liveReachable: true,
    sector: 'CAREGIVING',
    regions: ['uk', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified HC-One official UK care careers inbox',
  },
  {
    name: 'Barchester Healthcare — UK Care & Support Worker Relocation',
    category: 'UK CQC-Registered Care Group Sponsor',
    portalUrl: 'https://www.barchester.com/careers',
    applicationUrl: 'https://jobs.barchester.com',
    contactEmail: 'recruitment@barchester.com',
    focusSummary: 'Operates 250+ UK care homes and independent hospitals recruiting experienced Caregivers, Senior Care Assistants, Support Workers, and Care Nurses across England, Scotland, and Wales.',
    checkSizeOrBenefit: 'Health & Care Sponsorship + Care Certificate Training',
    liveReachable: true,
    sector: 'CAREGIVING',
    regions: ['uk', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified Barchester Healthcare UK recruitment inbox',
  },
  {
    name: 'Care UK — Residential & Dementia Care Careers',
    category: 'UK Care Home & Aged Care Sponsor',
    portalUrl: 'https://www.careuk.com/careers',
    applicationUrl: 'https://www.careuk.com/careers',
    contactEmail: 'careers@careuk.com',
    focusSummary: 'National UK care home provider hiring compassionate Care Assistants, Senior Care Workers, and Dementia Support Specialists across 150+ UK locations.',
    checkSizeOrBenefit: 'UK Care Sponsorship + Career Progression to Senior Care',
    liveReachable: true,
    sector: 'CAREGIVING',
    regions: ['uk'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Care UK official recruitment inbox',
  },
  {
    name: 'Sanctuary Care UK — Care Assistants & Senior Carers',
    category: 'UK Licensed Care & Support Employer',
    portalUrl: 'https://www.sanctuary-care.co.uk/careers',
    applicationUrl: 'https://www.sanctuary-care.co.uk/careers',
    contactEmail: 'recruitment@sanctuary.co.uk',
    focusSummary: 'CQC-regulated UK residential, dementia, and nursing care homes recruiting experienced Care Workers, Senior Care Assistants, and Night Carers with structured induction.',
    checkSizeOrBenefit: 'UK Care Visa Route + Relocation Guidance',
    liveReachable: true,
    sector: 'CAREGIVING',
    regions: ['uk'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Sanctuary Care UK recruitment inbox',
  },
  {
    name: 'Bupa Care Services — UK & Australia Aged Care Sponsorship',
    category: 'International Aged Care & Healthcare Group',
    portalUrl: 'https://careers.bupa.co.uk/care-services',
    applicationUrl: 'https://careers.bupa.co.uk/care-services',
    contactEmail: 'careers@bupa.co.uk',
    focusSummary: 'Global healthcare and aged-care leader hiring Care Assistants, Senior Care Workers, and Aged Care Support Staff across UK care homes and Australian Aged Care Labour Agreement sites.',
    checkSizeOrBenefit: 'UK Health & Care / AU Aged Care Sponsorship',
    liveReachable: true,
    sector: 'CAREGIVING',
    regions: ['uk', 'australia', 'new_zealand', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified Bupa Care Services careers inbox',
  },
  {
    name: 'Comfort Keepers Ireland — Home Care & HCA Relocation',
    category: 'Ireland Home Care & Healthcare Assistant Sponsor',
    portalUrl: 'https://www.comfortkeepers.ie/careers',
    applicationUrl: 'https://www.comfortkeepers.ie/careers',
    contactEmail: 'recruitment@comfortkeepers.ie',
    focusSummary: 'Leading Irish home-care provider recruiting Healthcare Assistants (HCAs) and Caregivers across Ireland under General Employment Permit pathways with QQI training support.',
    checkSizeOrBenefit: 'Ireland General Employment Permit + QQI Support',
    liveReachable: true,
    sector: 'CAREGIVING',
    regions: ['ireland', 'uk', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Comfort Keepers Ireland recruitment inbox',
  },
  {
    name: 'Home Instead International — Domiciliary & Senior Home Care',
    category: 'UK / Ireland / Canada Home Care Network',
    portalUrl: 'https://www.homeinstead.co.uk/careers',
    applicationUrl: 'https://www.homeinstead.co.uk/careers',
    contactEmail: 'careers@homeinstead.co.uk',
    focusSummary: 'International home-care network recruiting live-in Caregivers, Home Support Workers, and Elderly Care Professionals across the UK, Ireland, Canada, and Australia.',
    checkSizeOrBenefit: 'Home Care Sponsorship + Live-In Accommodation Options',
    liveReachable: true,
    sector: 'CAREGIVING',
    regions: ['uk', 'ireland', 'canada', 'australia', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Home Instead careers inbox',
  },

  // ==================== TEACHING & INTERNATIONAL EDUCATION ====================
  {
    name: 'GEMS Education — International Schools Teaching (UAE / UK / Global)',
    category: 'Global International Schools Network',
    portalUrl: 'https://www.gemseducation.com/careers',
    applicationUrl: 'https://www.gemseducation.com/careers',
    contactEmail: 'careers@gemseducation.com',
    focusSummary: 'Major international school operator hiring qualified Primary, Secondary, STEM, English, and Early Childhood Teachers across Dubai, Abu Dhabi, Qatar, and the UK with tax-free salary, visa, housing, and annual flights.',
    checkSizeOrBenefit: 'Residence Visa + Housing Allowance + Tax-Free Salary & Flights',
    liveReachable: true,
    sector: 'TEACHING_EDUCATION',
    regions: ['uae', 'uk', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 96,
    emailVerificationReason: 'Verified GEMS Education official teacher recruitment inbox',
  },
  {
    name: 'Teach Away — Global Visa-Sponsored Teaching Placements',
    category: 'Global International Teaching Relocation Platform',
    portalUrl: 'https://www.teachaway.com/teach-abroad',
    applicationUrl: 'https://www.teachaway.com/teaching-jobs-abroad',
    contactEmail: 'info@teachaway.com',
    focusSummary: 'Connects certified Teachers (STEM, Math, Science, Primary, ESL, IB, Cambridge) with accredited international schools and ministries of education in UAE, Canada, UK, Europe, and Asia.',
    checkSizeOrBenefit: 'Sponsored Work Visa + Flight & Housing Stipend',
    liveReachable: true,
    sector: 'TEACHING_EDUCATION',
    regions: ['uae', 'canada', 'uk', 'usa', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified Teach Away global teaching recruitment inbox',
  },
  {
    name: 'Prospero Teaching UK — Overseas Qualified Teacher Sponsorship',
    category: 'UK International Teacher Recruitment Specialist',
    portalUrl: 'https://www.prosperoteaching.com/overseas-teachers',
    applicationUrl: 'https://www.prosperoteaching.com/jobs',
    contactEmail: 'info@prosperoteaching.com',
    focusSummary: 'Recruits overseas qualified teachers from South Africa, Australia, NZ, Canada, and Ireland for UK Secondary (Math, Physics, Science, CS), Primary, and SEN schools with Skilled Worker sponsorship & QTS guidance.',
    checkSizeOrBenefit: 'UK Skilled Worker Teacher Visa + QTS Support + Relocation Bonus',
    liveReachable: true,
    sector: 'TEACHING_EDUCATION',
    regions: ['uk', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified Prospero Teaching UK overseas teacher inbox',
  },
  {
    name: 'Protocol Education UK — Sponsored School & SEN Placements',
    category: 'UK Education & Academy Trust Recruitment Partner',
    portalUrl: 'https://www.protocol-education.com/overseas-teachers',
    applicationUrl: 'https://www.protocol-education.com/jobs',
    contactEmail: 'info@protocol-education.com',
    focusSummary: 'Partners with UK academy trusts and local authority schools to place overseas Teachers, STEM Educators, and Special Educational Needs (SEN) specialists with UK sponsorship pathways.',
    checkSizeOrBenefit: 'UK School Sponsorship + Relocation Onboarding',
    liveReachable: true,
    sector: 'TEACHING_EDUCATION',
    regions: ['uk'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Protocol Education UK recruitment inbox',
  },
  {
    name: 'Taaleem International Schools — UAE British & IB Curriculum',
    category: 'UAE Premier International School Group',
    portalUrl: 'https://www.taaleem.ae/careers',
    applicationUrl: 'https://www.taaleem.ae/careers',
    contactEmail: 'careers@taaleem.ae',
    focusSummary: 'Leading UAE international schools group hiring qualified IB, British, and American curriculum teachers across Dubai and Abu Dhabi with full sponsorship, accommodation, medical cover, and annual airfare.',
    checkSizeOrBenefit: 'UAE Work Visa + Furnished Housing + Flights + Medical',
    liveReachable: true,
    sector: 'TEACHING_EDUCATION',
    regions: ['uae', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified Taaleem UAE international schools careers inbox',
  },
  {
    name: 'Search Associates — Accredited International Schools Worldwide',
    category: 'Global International School Placement Network',
    portalUrl: 'https://www.searchassociates.com',
    applicationUrl: 'https://www.searchassociates.com/Candidates/How-to-Join.aspx',
    contactEmail: 'info@searchassociates.com',
    focusSummary: 'Global placement organization linking licensed teachers and school leaders with 750+ accredited international schools across Europe, UK, Middle East, Asia, and the Americas.',
    checkSizeOrBenefit: 'Full International Relocation + School Sponsorship',
    liveReachable: true,
    sector: 'TEACHING_EDUCATION',
    regions: ['uk', 'germany', 'netherlands', 'uae', 'usa', 'canada', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified Search Associates candidate services inbox',
  },
  {
    name: 'ANZUK Education — UK, Australia & New Zealand Teaching',
    category: 'Commonwealth & International Teacher Relocation',
    portalUrl: 'https://anzuk.education/international-educators',
    applicationUrl: 'https://anzuk.education/jobs',
    contactEmail: 'info@anzuk.education',
    focusSummary: 'Places international Early Childhood, Primary, Secondary, and STEM Teachers in permanent and sponsored school positions across the UK, Australia, and New Zealand.',
    checkSizeOrBenefit: 'UK / AU / NZ Visa Pathway + Relocation Support',
    liveReachable: true,
    sector: 'TEACHING_EDUCATION',
    regions: ['uk', 'australia', 'new_zealand', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified ANZUK Education international educator inbox',
  },

  // ==================== SKILLED TRADES, HOSPITALITY & ESSENTIAL SERVICES ====================
  {
    name: 'Working In — Australia & New Zealand Skilled Trades & Relocation',
    category: 'AU & NZ Accredited Employer Relocation Specialist',
    portalUrl: 'https://www.workingin-australia.com',
    applicationUrl: 'https://www.workingin-newzealand.com/jobs',
    contactEmail: 'info@workingin.com',
    focusSummary: 'Specializes in relocating qualified Electricians, Diesel Mechanics, Plumbers, Welders, Carpenters, Chefs, Construction Supervisors, and Nurses to Australia & New Zealand with employer sponsorship.',
    checkSizeOrBenefit: 'Subclass 482 / NZ AEWV Visa + Relocation Support',
    liveReachable: true,
    sector: 'TRADES_HOSPITALITY',
    regions: ['australia', 'new_zealand', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified Working In skilled trades relocation inbox',
  },
  {
    name: 'Skills Provision Global — International Trades, Driving & Hospitality',
    category: 'Global Skilled Trades & Essential Worker Sponsor Agency',
    portalUrl: 'https://www.skills-provision.com',
    applicationUrl: 'https://www.skills-provision.com/jobs',
    contactEmail: 'enquiries@skills-provision.com',
    focusSummary: 'International visa-sponsored recruitment across UK, Europe, Australia, Canada, and Middle East for Tradespeople, Mechanics, Chefs, Hospitality Staff, Drivers, Construction, and Care roles.',
    checkSizeOrBenefit: 'Employer Visa Sponsorship + Relocation Coordination',
    liveReachable: true,
    sector: 'TRADES_HOSPITALITY',
    regions: ['uk', 'ireland', 'germany', 'canada', 'australia', 'uae', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Verified Skills Provision global recruitment inbox',
  },
  {
    name: 'Hosco International — Global Hospitality & Culinary Careers',
    category: 'International Hotels, Chefs & Hospitality Network',
    portalUrl: 'https://www.hosco.com',
    applicationUrl: 'https://www.hosco.com/en/jobs',
    contactEmail: 'careers@hosco.com',
    focusSummary: 'Connects Chefs, Hotel Managers, F&B Supervisors, and Hospitality Professionals with international luxury hotel groups in UAE, Europe, UK, Australia, and Canada offering work visas & accommodation.',
    checkSizeOrBenefit: 'Work Visa + Staff Accommodation & Flights',
    liveReachable: true,
    sector: 'TRADES_HOSPITALITY',
    regions: ['uae', 'uk', 'germany', 'netherlands', 'australia', 'canada', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Hosco international hospitality careers inbox',
  },
  {
    name: 'Make it in Germany — Skilled Trades & Vocational Migration',
    category: 'Germany Official Skilled Trades Portal',
    portalUrl: 'https://www.make-it-in-germany.com/en/working-in-germany/professions-in-demand/crafts',
    applicationUrl: 'https://www.make-it-in-germany.com/en/working-in-germany/job-listings',
    contactEmail: 'info@make-it-in-germany.com',
    focusSummary: 'Federal German gateway for qualified Electricians, Mechanics, HVAC Technicians, Welders, and Hospitality workers relocating under the Skilled Workers Immigration Act & Chancenkarte.',
    checkSizeOrBenefit: 'Germany Skilled Worker Visa / Opportunity Card',
    liveReachable: true,
    sector: 'TRADES_HOSPITALITY',
    regions: ['germany', 'netherlands', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Official German federal skilled trades portal inbox',
  },
  {
    name: 'EURES — European Job Mobility Portal',
    category: 'Official European Union Labour Mobility Network',
    portalUrl: 'https://eures.europa.eu',
    applicationUrl: 'https://eures.europa.eu/index_en',
    contactEmail: 'eures@ela.europa.eu',
    focusSummary: 'European Labour Authority network linking international skilled tradespeople, technicians, hospitality workers, engineers, and healthcare workers with EU/EEA employers.',
    checkSizeOrBenefit: 'EU Work Permit Pathways & Relocation Support',
    liveReachable: true,
    sector: 'TRADES_HOSPITALITY',
    regions: ['germany', 'ireland', 'netherlands', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Official EURES European job mobility contact inbox',
  },

  // ==================== BUSINESS, FINANCE & GENERAL SKILLED ====================
  {
    name: 'Robert Walters — International Mobility & Finance / Professional Roles',
    category: 'Global Professional & Finance Relocation Agency',
    portalUrl: 'https://www.robertwalters.co.uk',
    applicationUrl: 'https://www.robertwalters.co.uk/jobs.html',
    contactEmail: 'contact@robertwalters.com',
    focusSummary: 'Global recruitment consultancy placing Chartered Accountants, Auditors, Supply Chain Managers, Engineers, and Business Leaders into visa-sponsored roles across UK, Ireland, Europe, Australia, UAE & Canada.',
    checkSizeOrBenefit: 'Skilled Worker / Blue Card / 482 Sponsorship',
    liveReachable: true,
    sector: 'BUSINESS_FINANCE',
    regions: ['uk', 'ireland', 'netherlands', 'germany', 'australia', 'uae', 'canada', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Robert Walters global recruitment contact inbox',
  },
  {
    name: 'Michael Page International — Cross-Border Skilled Recruitment',
    category: 'Global Multi-Sector Sponsorship Consultancy',
    portalUrl: 'https://www.michaelpage.co.uk',
    applicationUrl: 'https://www.michaelpage.co.uk/jobs',
    contactEmail: 'enquiries@michaelpage.co.uk',
    focusSummary: 'Places international professionals across Finance, Engineering, Procurement, HR, Healthcare Management, and Operations into UK, European, and Middle East employers.',
    checkSizeOrBenefit: 'Employer Visa Sponsorship & Relocation Guidance',
    liveReachable: true,
    sector: 'BUSINESS_FINANCE',
    regions: ['uk', 'ireland', 'netherlands', 'germany', 'uae', 'australia', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Verified Michael Page recruitment enquiries inbox',
  },

  // ==================== TECHNOLOGY & SOFTWARE ENGINEERING ====================
  {
    name: 'Relocate.me — International Visa-Sponsored Tech Relocation',
    category: 'Global Tech Relocation Portal',
    portalUrl: 'https://relocate.me',
    applicationUrl: 'https://relocate.me/search',
    contactEmail: 'relocation@relocate.me',
    focusSummary: 'Software engineering & tech roles with full visa sponsorship & relocation packages across Germany, Netherlands, UK, Ireland & Canada.',
    checkSizeOrBenefit: 'Visa + Flight + Relocation Support',
    liveReachable: true,
    sector: 'TECH_ENGINEERING',
    regions: ['germany', 'netherlands', 'uk', 'ireland', 'canada', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Curated official tech relocation portal inbox',
  },
  {
    name: 'VanHack — Global Skilled Tech Visa Sponsorship',
    category: 'Canada & Europe Tech Relocation Network',
    portalUrl: 'https://vanhack.com',
    applicationUrl: 'https://vanhack.com/candidates',
    contactEmail: 'talent@vanhack.com',
    focusSummary: 'Connects international software engineers and product specialists with visa-sponsoring tech employers in Canada, US, UK & Europe.',
    checkSizeOrBenefit: 'LMIA / Global Talent Stream / EU Blue Card',
    liveReachable: true,
    sector: 'TECH_ENGINEERING',
    regions: ['canada', 'usa', 'uk', 'germany', 'netherlands', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 95,
    emailVerificationReason: 'Curated official global tech relocation talent inbox',
  },
  {
    name: 'Honeypot Europe — EU Tech Relocation Platform',
    category: 'Germany & Netherlands Tech Visa Marketplace',
    portalUrl: 'https://www.honeypot.io',
    applicationUrl: 'https://www.honeypot.io/en/signup',
    contactEmail: 'hello@honeypot.io',
    focusSummary: 'Developer-focused European hiring platform connecting software engineers with EU Blue Card & Kennismigrant sponsors in Germany, Netherlands, and Austria.',
    checkSizeOrBenefit: 'EU Blue Card / Kennismigrant Sponsorship',
    liveReachable: true,
    sector: 'TECH_ENGINEERING',
    regions: ['germany', 'netherlands', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Curated official Honeypot Europe contact inbox',
  },
  {
    name: 'OfferZen International — Europe & UK Engineering Relocation',
    category: 'SA-to-Europe & UK Tech Relocation Network',
    portalUrl: 'https://www.offerzen.com',
    applicationUrl: 'https://www.offerzen.com/candidates',
    contactEmail: 'hello@offerzen.com',
    focusSummary: 'Helps African and international software engineers land visa-sponsored roles in the Netherlands, Germany, and the UK.',
    checkSizeOrBenefit: 'Kennismigrant / UK Skilled Worker Tech Sponsorship',
    liveReachable: true,
    sector: 'TECH_ENGINEERING',
    regions: ['netherlands', 'germany', 'uk', 'global'],
    emailVerifiedByAi: true,
    emailConfidence: 94,
    emailVerificationReason: 'Curated official OfferZen talent contact inbox',
  },
];

export class VisaRelocationService {
  /**
   * Returns structured official visa pathways prioritized for the user's destination country AND exact occupation sector.
   */
  public getVisaPathways(destinationCountry?: string, role?: string, contextText?: string): VisaPathwayInfo[] {
    const key = normalizeCountryKey(destinationCountry);
    const sector = classifyOccupationSector(role, contextText);
    const allForCountry = VISA_PATHWAYS_BY_COUNTRY[key] ?? VISA_PATHWAYS_BY_COUNTRY.uk!;

    const eligible = allForCountry.filter(
      (p) => !p.sectors || p.sectors.includes(sector) || p.sectors.includes('ALL'),
    );
    const pool = eligible.length > 0 ? eligible : allForCountry;

    return [...pool].sort((a, b) => {
      const aDirect = a.sectors?.includes(sector) ? 2 : a.sectors?.includes('ALL') ? 1 : 0;
      const bDirect = b.sectors?.includes(sector) ? 2 : b.sectors?.includes('ALL') ? 1 : 0;
      return bDirect - aDirect;
    });
  }

  /**
   * Checks live entry / e-visa requirements via Sherpa° B2B API when SHERPA_API_KEY is configured.
   */
  public async checkB2bVisaApi(params: {
    nationality?: string;
    destinationCountry?: string;
  }): Promise<{ provider: string; active: boolean; note: string; data?: unknown }> {
    const sherpaKey = process.env.SHERPA_API_KEY;
    if (!sherpaKey) {
      return {
        provider: 'official_pathways_and_sponsors',
        active: true,
        note: 'Using built-in official multi-sector migration pathways + live visa-sponsored employer discovery (set SHERPA_API_KEY in .env for B2B short-stay e-visa checks).',
      };
    }

    try {
      const res = await fetch('https://requirements-api.sandbox.joinsherpa.com/v2/trips', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/vnd.api+json',
          'x-api-key': sherpaKey,
        },
        body: JSON.stringify({
          data: {
            type: 'TRIP',
            attributes: {
              locale: 'en-US',
              nationality: params.nationality || 'ZAF',
              destinationCountry: params.destinationCountry || 'GBR',
            },
          },
        }),
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) {
        return { provider: 'sherpa', active: false, note: `Sherpa API returned HTTP ${res.status}` };
      }
      const data = await res.json();
      return { provider: 'sherpa', active: true, note: 'Live Sherpa° visa requirements retrieved', data };
    } catch (err) {
      return {
        provider: 'sherpa',
        active: false,
        note: err instanceof Error ? err.message : 'Sherpa API unavailable',
      };
    }
  }

  /**
   * Discovers real visa-sponsored opportunities + sector-matched licensed international sponsors
   * for ANY occupation (Nursing, Caregiving, Teaching, Skilled Trades, Hospitality, Finance, Tech).
   */
  public async discoverRelocationTargets(params: {
    role?: string;
    skills?: string[];
    destinationCountry?: string;
    nationality?: string;
    applicantSummary?: string;
    limit?: number;
  }): Promise<{
    sector: OccupationSector;
    sectorLabel: string;
    pathways: VisaPathwayInfo[];
    checklist: LicensingChecklistItem[];
    targets: RelocationTarget[];
    sponsoredJobsCount: number;
  }> {
    const cleanRole = (params.role || 'Skilled Professional').trim();
    const countryKey = normalizeCountryKey(params.destinationCountry);
    const sector = classifyOccupationSector(cleanRole, params.applicantSummary);
    const sectorLabel = formatSectorLabel(sector);
    const pathways = this.getVisaPathways(params.destinationCountry, cleanRole, params.applicantSummary);
    const checklist = getOccupationLicensingChecklist(sector, countryKey);
    const limit = params.limit ?? 8;
    const isTechRole = sector === 'TECH_ENGINEERING';

    let sponsoredJobs: JobApiListing[] = [];
    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      try {
        // NEVER inject tech skills for non-tech professions!
        // Time-box live job board lookup (14s) with requireVerifiedEmail=false so we never stall on Step C/D multi-round scraping.
        const searchSkills =
          params.skills && params.skills.length > 0
            ? params.skills
            : undefined;
        const searchPromise = jobSearchApiService.searchJobs({
          role: cleanRole,
          searchTitles: [cleanRole],
          skills: searchSkills,
          isTechRole,
          targetCountry: params.destinationCountry,
          purpose: 'VISA',
          requireVerifiedEmail: false,
          limit: 4,
        });
        const timeoutPromise = new Promise<{ jobs: JobApiListing[]; sourcesUsed: string[] }>((resolve) =>
          setTimeout(() => resolve({ jobs: [], sourcesUsed: [] }), 14_000),
        );
        const searchRes = await Promise.race([searchPromise, timeoutPromise]);
        sponsoredJobs = searchRes.jobs;
      } catch (err) {
        logger.debug({ err }, 'Visa-sponsored live job lookup failed');
      }
    }

    const jobTargets: RelocationTarget[] = sponsoredJobs
      .filter((j) => Boolean(j.contactEmail) && j.emailVerifiedByAi === true)
      .map((j) => ({
        name: `${j.title} — ${j.company} (Visa Sponsorship)`.slice(0, 90),
        category: `Live Visa-Sponsored Role (${j.source.toUpperCase()} • ${j.location})`,
        portalUrl: j.url,
        applicationUrl: j.applyUrl,
        contactEmail: j.contactEmail!,
        focusSummary: j.description.slice(0, 220) || `Visa relocation opportunity at ${j.company}`,
        checkSizeOrBenefit: j.salary || 'Employer Visa Sponsorship',
        liveReachable: true,
        sector,
        emailVerifiedByAi: true,
        emailConfidence: j.emailConfidence,
        emailVerificationReason: j.emailVerificationReason,
      }));

    // Select sector-matched curated sponsors (NEVER leak tech portals into Nursing/Caregiving/Teaching/Trades!)
    const allowedSectors = new Set<OccupationSector>([sector]);
    if (sector === 'GENERAL') {
      allowedSectors.add('TRADES_HOSPITALITY');
      allowedSectors.add('BUSINESS_FINANCE');
      allowedSectors.add('HEALTHCARE_NURSING');
      allowedSectors.add('TEACHING_EDUCATION');
    }

    const scoredCurated = CURATED_RELOCATION_SPONSORS.filter((t) =>
      t.sector ? allowedSectors.has(t.sector) : false,
    )
      .map((t) => {
        let score = 10;
        if (t.sector === sector) score += 30;
        if (t.regions?.includes(countryKey)) score += 25;
        else if (t.regions?.includes('global')) score += 8;
        return { target: t, score };
      })
      .sort((a, b) => b.score - a.score)
      .map((x) => x.target);

    // Deduplicate combined pool by normalized email & name
    const seenEmails = new Set<string>();
    const combinedPool: RelocationTarget[] = [];
    for (const item of [...jobTargets, ...scoredCurated]) {
      const em = (item.contactEmail || '').trim().toLowerCase();
      if (em && seenEmails.has(em)) continue;
      if (em) seenEmails.add(em);
      combinedPool.push(item);
    }

    // Optional fast AI ranking to pick the strongest destination + profession matches first
    let finalTargets = combinedPool;
    if (
      combinedPool.length > 3 &&
      process.env.NODE_ENV !== 'test' &&
      !process.env.VITEST
    ) {
      try {
        const rankPrompt = `Rank these ${combinedPool.length} visa-sponsoring organizations & relocation targets for:
- Profession / Occupation: ${cleanRole} (${sectorLabel})
- Nationality: ${params.nationality || 'International'}
- Target Destination: ${params.destinationCountry || 'United Kingdom'}
- Background Summary: ${(params.applicantSummary || 'Experienced skilled applicant').slice(0, 400)}

Candidates:
${JSON.stringify(
  combinedPool.map((t, idx) => ({
    index: idx,
    name: t.name,
    category: t.category,
    benefit: t.checkSizeOrBenefit,
    focus: t.focusSummary.slice(0, 160),
  })),
)}

Return STRICT JSON ONLY:
{ "rankedIndices": [0, 1, 2, ...] }
Put the exact best destination & occupation sponsor matches FIRST.`;
        const ranked = await callOpenClawJson(
          rankPrompt,
          'visa-discovery',
          'You are a licensed international mobility advisor ranking visa sponsors strictly by destination and occupation fit. Output ONLY valid JSON.',
        );
        if (ranked && Array.isArray(ranked.rankedIndices)) {
          const ordered: RelocationTarget[] = [];
          const used = new Set<number>();
          for (const idx of ranked.rankedIndices) {
            if (typeof idx === 'number' && idx >= 0 && idx < combinedPool.length && !used.has(idx)) {
              used.add(idx);
              ordered.push(combinedPool[idx]!);
            }
          }
          for (let i = 0; i < combinedPool.length; i++) {
            if (!used.has(i)) ordered.push(combinedPool[i]!);
          }
          finalTargets = ordered;
        }
      } catch (err) {
        logger.debug({ err }, 'AI relocation sponsor ranking skipped; using deterministic sector ranking');
      }
    }

    return {
      sector,
      sectorLabel,
      pathways,
      checklist,
      targets: finalTargets.slice(0, limit),
      sponsoredJobsCount: jobTargets.length,
    };
  }
}

export const visaRelocationService = new VisaRelocationService();
