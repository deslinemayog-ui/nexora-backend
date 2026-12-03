/**
 * Converts Web Markdown into crisp native WhatsApp formatting
 * (*bold*, _italic_, `code`, clean plain URLs) and safely chunks long replies
 * so messages stay under WhatsApp's display/delivery limits without breaking words.
 */

const MAX_WHATSAPP_CHUNK_CHARS = 3750;

export function formatForWhatsApp(rawMarkdown: string): string {
  if (!rawMarkdown) return '';

  let text = rawMarkdown.replace(/\r\n/g, '\n');

  // Remove internal system markers / thinking blocks if any slipped through
  text = text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').trim();
  text = text.replace(/\[(?:DRAFT_PITCH_DECK|DRAFT_BUSINESS_PLAN|UPDATE_INVESTOR_DOCUMENTS|INTERVIEW_FIRST|DRAFT_SOP|DRAFT_ACADEMIC_CV|DRAFT_RELOCATION_DOSSIER|DRAFT_CV|DO_NOT_DRAFT_NEW_DOCUMENT)\]/gi, '');

  // Convert Markdown links [Label](https://url) -> Label: https://url (or just URL if label == URL)
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => {
    const cleanLabel = label.trim();
    if (!cleanLabel || cleanLabel === url) return url;
    return `${cleanLabel}: ${url}`;
  });

  // Convert relative Pitch Room / Portal links like `/pitch-room/foo` into clickable full URLs
  const webBase = (
    process.env.PUBLIC_WEB_URL ||
    process.env.FRONTEND_URL ||
    'https://nexora.empirelabs.digital'
  ).replace(/\/+$/, '');
  text = text.replace(
    /`(\/(?:pitch-room|projects|vacancies|app|company)[^\s`]*)`/g,
    (_m, relPath: string) => `${webBase}${relPath}`,
  );

  // Convert Markdown headings (# Heading) -> *HEADING*
  text = text.replace(/^#{1,6}\s+(.+)$/gm, (_m, heading: string) => {
    const cleaned = heading.replace(/\*\*/g, '').trim();
    return `*${cleaned}*`;
  });

  // Convert **bold** -> *bold* (WhatsApp native bold)
  text = text.replace(/\*\*([^*]+)\*\*/g, '*$1*');

  // Clean horizontal rules (--- or ***) into subtle divider
  text = text.replace(/^\s*(?:[-*_]){3,}\s*$/gm, '──────────────');

  // Convert Markdown bullet `- ` at line start to clean `• `
  text = text.replace(/^\s*[-*]\s+/gm, '• ');

  // Collapse 3+ consecutive blank lines
  text = text.replace(/\n{3,}/g, '\n\n').trim();

  return text;
}

export function splitWhatsAppChunks(formattedText: string, maxLen = MAX_WHATSAPP_CHUNK_CHARS): string[] {
  const clean = formattedText.trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const chunks: string[] = [];
  let remaining = clean;

  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n\n', maxLen);
    if (splitIdx < Math.floor(maxLen * 0.45)) {
      splitIdx = remaining.lastIndexOf('\n', maxLen);
    }
    if (splitIdx < Math.floor(maxLen * 0.45)) {
      splitIdx = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitIdx <= 0) {
      splitIdx = maxLen;
    }

    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }

  return chunks;
}
