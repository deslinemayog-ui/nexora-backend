import React from 'react';
import { Check, Eye, Sparkles, UploadCloud, X } from 'lucide-react';

export interface JobPrerequisiteCvDoc {
  fileName?: string;
  fileSize?: number;
  downloadUrl?: string;
  draftRequested: boolean;
}

export interface JobPrerequisiteFormValues {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  targetRole: string;
  portfolioUrl: string;
  draftingNotes: string;
}

export interface JobPrerequisiteFormProps {
  values: JobPrerequisiteFormValues;
  onChange: (patch: Partial<JobPrerequisiteFormValues>) => void;
  cvDoc: JobPrerequisiteCvDoc;
  onUploadCvFile: (file: File) => void;
  onToggleDraftCv: () => void;
  resolvePdfUrl?: (doc: JobPrerequisiteCvDoc) => string;
  attachmentsSlot?: React.ReactNode;
  showSubmissionLimit?: boolean;
  submissionLimit?: number;
  onSubmissionLimitChange?: (limit: number) => void;
  unitCostUsd?: number;
  submitLabel: string;
  submitting?: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onInterviewMe?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  draftPlaceholder?: string;
  formStyle?: React.CSSProperties;
}

const DEFAULT_DRAFT_PLACEHOLDER =
  'Share your job title, years of experience, companies, tech/skills, and education so AI can draft your CV...';

const labelStyle: React.CSSProperties = {
  fontSize: '12px',
  fontWeight: 600,
  color: '#cbd5e1',
  display: 'block',
  marginBottom: '4px',
};

export const JobPrerequisiteForm: React.FC<JobPrerequisiteFormProps> = ({
  values,
  onChange,
  cvDoc,
  onUploadCvFile,
  onToggleDraftCv,
  resolvePdfUrl,
  attachmentsSlot,
  showSubmissionLimit = false,
  submissionLimit = 5,
  onSubmissionLimitChange,
  unitCostUsd = 0.25,
  submitLabel,
  submitting = false,
  onSubmit,
  onInterviewMe,
  draftPlaceholder = DEFAULT_DRAFT_PLACEHOLDER,
  formStyle,
}) => {
  const isPdfCv = Boolean(cvDoc.fileName && cvDoc.fileName.toLowerCase().endsWith('.pdf'));
  const pdfHref = isPdfCv
    ? resolvePdfUrl
      ? resolvePdfUrl(cvDoc)
      : cvDoc.downloadUrl || `/api/v1/documents/download/${encodeURIComponent(cvDoc.fileName || '')}`
    : '';

  return (
    <form
      onSubmit={onSubmit}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        marginTop: '12px',
        ...formStyle,
      }}
    >
      {/* Personal & Contact Details */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
        <div>
          <label style={labelStyle}>Full Name *</label>
          <input
            type="text"
            required
            value={values.fullName}
            onChange={(e) => onChange({ fullName: e.target.value })}
            placeholder="e.g. James Phiri"
            className="auth-input"
          />
        </div>
        <div>
          <label style={labelStyle}>Email Address *</label>
          <input
            type="email"
            required
            value={values.email}
            onChange={(e) => onChange({ email: e.target.value })}
            placeholder="name@example.com"
            className="auth-input"
          />
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
        <div>
          <label style={labelStyle}>Phone Number *</label>
          <input
            type="tel"
            required
            value={values.phone}
            onChange={(e) => onChange({ phone: e.target.value })}
            placeholder="+27 65 801 6132"
            className="auth-input"
          />
        </div>
        <div>
          <label style={labelStyle}>Target Country / Location *</label>
          <input
            type="text"
            required
            value={values.location}
            onChange={(e) => onChange({ location: e.target.value })}
            placeholder="e.g. Canada / UK / Remote"
            className="auth-input"
          />
        </div>
      </div>

      {/* Role & LinkedIn */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
        <div>
          <label style={labelStyle}>Target Job Role *</label>
          <input
            type="text"
            required
            value={values.targetRole}
            onChange={(e) => onChange({ targetRole: e.target.value })}
            placeholder="e.g. Registered Nurse, Caregiver, Teacher, Electrician, Software Engineer"
            className="auth-input"
          />
        </div>
        <div>
          <label style={labelStyle}>LinkedIn / Portfolio (Optional)</label>
          <input
            type="url"
            value={values.portfolioUrl}
            onChange={(e) => onChange({ portfolioUrl: e.target.value })}
            placeholder="https://linkedin.com/in/..."
            className="auth-input"
          />
        </div>
      </div>

      {/* Required Document: CV (PDF or Word) */}
      <div style={{ marginTop: '4px' }}>
        <label style={{ ...labelStyle, marginBottom: '8px' }}>
          Required Documents (Upload or ask AI to draft)
        </label>
        <div className="prereq-doc-row">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: '12px', fontWeight: 600, color: '#e2e8f0' }}>
              CV (PDF or Word)
            </div>
            <div
              style={{
                fontSize: '11px',
                color: '#94a3b8',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {cvDoc.fileName
                ? `📎 ${cvDoc.fileName}`
                : cvDoc.draftRequested
                  ? '✨ AI will draft this document on your behalf'
                  : 'Not uploaded yet'}
            </div>
          </div>

          <div className="prereq-doc-actions">
            {isPdfCv && pdfHref && (
              <a
                href={pdfHref}
                target="_blank"
                rel="noopener noreferrer"
                className="prereq-doc-btn"
                style={{ textDecoration: 'none' }}
              >
                <Eye style={{ width: '14px', height: '14px', color: '#34d399' }} />
                <span>View PDF</span>
              </a>
            )}
            <label className="prereq-doc-btn">
              <UploadCloud style={{ width: '14px', height: '14px', color: '#22d3ee' }} />
              <span>{cvDoc.fileName ? 'Replace File' : 'Upload File'}</span>
              <input
                type="file"
                accept=".pdf,.doc,.docx,.txt,.png,.jpg,.jpeg"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onUploadCvFile(file);
                  e.target.value = '';
                }}
              />
            </label>
            <button
              type="button"
              aria-pressed={cvDoc.draftRequested}
              onClick={onToggleDraftCv}
              className={`prereq-doc-btn ${cvDoc.draftRequested ? 'active' : ''}`}
            >
              <Sparkles style={{ width: '14px', height: '14px', color: '#818cf8' }} />
              <span>{cvDoc.draftRequested ? 'AI Drafting ✓' : 'Draft with AI'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Optional Supporting Documents / Assessment Transcript Slot */}
      {attachmentsSlot}

      {/* Info for Document Generation / Additional Context */}
      <div>
        <label style={labelStyle}>
          {cvDoc.draftRequested
            ? 'Information for AI to Draft Your Document(s) *'
            : 'Additional Notes / Context (Optional)'}
        </label>
        <textarea
          rows={3}
          required={cvDoc.draftRequested}
          value={values.draftingNotes}
          onChange={(e) => onChange({ draftingNotes: e.target.value })}
          placeholder={draftPlaceholder}
          className="auth-input"
          style={{ resize: 'vertical', minHeight: '76px' }}
        />
      </div>

      {/* Optional Submission Count & Live Cost Estimator */}
      {showSubmissionLimit && onSubmissionLimitChange && (
        <div
          style={{
            padding: '10px 12px',
            borderRadius: '10px',
            background: '#171717',
            border: '1px solid #2e2e2e',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: '8px',
            }}
          >
            <span style={{ fontSize: '12px', fontWeight: 600, color: '#e2e8f0' }}>
              Number of Submissions for this Task
            </span>
            <span style={{ fontSize: '12px', fontWeight: 700, color: '#34d399' }}>
              Est. Cost: ${(submissionLimit * unitCostUsd).toFixed(2)}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {[1, 2, 3, 5, 10].map((num) => (
              <button
                key={num}
                type="button"
                onClick={() => onSubmissionLimitChange(num)}
                className={`chat-action-btn ${submissionLimit === num ? 'primary' : ''}`}
                style={{ padding: '4px 10px', fontSize: '11px' }}
              >
                {num}
              </button>
            ))}
            <input
              type="number"
              min={1}
              max={25}
              value={submissionLimit}
              onChange={(e) =>
                onSubmissionLimitChange(Math.max(1, Math.min(25, Number(e.target.value) || 1)))
              }
              className="auth-input"
              style={{ width: '68px', padding: '4px 8px', fontSize: '11px', marginLeft: 'auto' }}
              title="Custom submission count (1-25)"
            />
          </div>
        </div>
      )}

      {/* Submit & Interview Actions */}
      <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
        <button
          type="submit"
          disabled={submitting}
          className="auth-submit-btn"
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
          }}
        >
          <Check style={{ width: '16px', height: '16px' }} />
          <span>{submitLabel}</span>
        </button>
        {onInterviewMe && (
          <button
            type="button"
            disabled={submitting}
            onClick={onInterviewMe}
            className="chat-action-btn"
            style={{ padding: '0 14px', whiteSpace: 'nowrap' }}
            title="Let AI interview you step-by-step in chat"
          >
            <span>Interview Me</span>
          </button>
        )}
      </div>
    </form>
  );
};

export interface JobPrerequisiteModalProps extends JobPrerequisiteFormProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  topBanner?: React.ReactNode;
  children?: React.ReactNode;
  hideForm?: boolean;
}

export const JobPrerequisiteModal: React.FC<JobPrerequisiteModalProps> = ({
  open,
  onClose,
  title = 'Find Employment — Prerequisites',
  subtitle = 'Provide your personal details and CV, or ask Nexora AI to draft your CV on your behalf.',
  topBanner,
  children,
  hideForm = false,
  ...formProps
}) => {
  if (!open) return null;

  return (
    <div className="dossier-modal-overlay" onClick={onClose}>
      <div
        className="dossier-modal-card"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: '580px', maxHeight: '90vh', overflowY: 'auto' }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Sparkles style={{ width: '20px', height: '20px', color: '#22d3ee', flexShrink: 0 }} />
            <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#ffffff', margin: 0 }}>
              {title}
            </h3>
          </div>
          <button type="button" onClick={onClose} className="sidebar-icon-btn" aria-label="Close">
            <X style={{ width: '16px', height: '16px' }} />
          </button>
        </div>

        {subtitle && (
          <p style={{ fontSize: '12px', color: '#94a3b8', marginTop: '-6px', lineHeight: 1.5 }}>
            {subtitle}
          </p>
        )}

        {topBanner}

        {children}
        {!hideForm && <JobPrerequisiteForm {...formProps} />}
      </div>
    </div>
  );
};
