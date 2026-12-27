/**
 * Nexora AI WhatsApp Typography & Card Layout System.
 * Produces clean, executive-minimal WhatsApp formatting using native
 * *bold*, _italic_, `monospace`, > blockquotes, and crisp hairline borders
 * without decorative emoji clutter.
 */

const MAX_WHATSAPP_CHUNK_CHARS = 3750;

export const WA_RULE = '──────────────';
export const WA_RULE_STRONG = '━━━━━━━━━━━━━━';

const PRESERVED_UPPER_WORDS = new Set([
  'AI',
  'CV',
  'PDF',
  'SOP',
  'ATS',
  'SA',
  'UK',
  'US',
  'EU',
  'VC',
  'B2B',
  'B2C',
  'HR',
  'CEO',
  'CTO',
  'CFO',
  'IT',
  'NDA',
  'DOCX',
  'DOC',
  'ROI',
  'API',
  'MBA',
  'PHD',
  'ID',
  'IC',
]);

/**
 * Turns machine-generated file names like `nexora_ai_pitch_deck_1796363025449.pdf`
 * into clean, executive-readable titles such as `Nexora AI - Pitch Deck.pdf`.
 */
export function formatWhatsAppFileName(rawFileName: string, fallbackLabel?: string): string {
  const raw = String(rawFileName || '').trim();
  const baseName = (raw.split(/[\\/]/).pop() || '').trim();
  const extMatch = baseName.match(/\.(pdf|docx?|txt|png|jpe?g|webp)$/i);
  const ext = extMatch ? `.${extMatch[1]!.toLowerCase()}` : '.pdf';
  const rawStem = extMatch ? baseName.slice(0, -extMatch[0]!.length) : baseName;

  // Strip trailing Unix millisecond/second timestamps or random hex suffixes
  let stem = rawStem
    .replace(/(?:[_-]+\d{9,15})+$/g, '')
    .replace(/(?:[_-]+(?:[0-9a-f]{6,12}|v\d+))$/gi, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!stem || /^\d+$/.test(stem)) {
    const cleanFallback = String(fallbackLabel || 'Nexora Document')
      .replace(/\.pdf$/i, '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/[_-]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    stem = cleanFallback || 'Nexora Document';
  }

  const words = stem.split(/\s+/).filter(Boolean);
  const titledWords = words.map((word) => {
    const upper = word.toUpperCase();
    if (PRESERVED_UPPER_WORDS.has(upper)) return upper;
    if (/^[A-Z0-9]{2,4}$/.test(word) && !/^(AND|FOR|THE)$/i.test(word)) return word;
    if (/^(and|for|of|in|to|with|the)$/i.test(word)) return word.toLowerCase();
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  });

  if (titledWords.length > 0) {
    const first = titledWords[0]!;
    if (/^[a-z]/.test(first)) {
      titledWords[0] = first.charAt(0).toUpperCase() + first.slice(1);
    }
  }

  let formattedStem = titledWords.join(' ').trim();

  // Separate entity/person name cleanly from recognized document types (e.g. `Nexora AI - Pitch Deck`)
  formattedStem = formattedStem.replace(
    /^(.{2,}?)\s+(Pitch Deck|Business Plan|Academic CV|Relocation Dossier|Statement of Purpose|Cover Letter|Curriculum Vitae|Resume|CV|SOP|Transcript|Financials|Report)$/i,
    '$1 - $2',
  );

  // Strip leading `sdoc-` prefixes if an ID leaked as filename
  formattedStem = formattedStem.replace(/^Sdoc\s+/i, '').trim() || 'Nexora Document';

  return `${formattedStem}${ext}`;
}

export function formatWhatsAppDocTitle(rawFileName: string, fallbackLabel?: string): string {
  return formatWhatsAppFileName(rawFileName, fallbackLabel).replace(
    /\.(pdf|docx?|txt|png|jpe?g|webp)$/i,
    '',
  );
}

/**
 * Formats a clean key-value block without border-bottom divider clutter.
 */
export function waBorderedRows(rows: Array<[string, string]>, useCodeValue = false): string {
  const cleanRows = rows.filter(([k, v]) => Boolean(k?.trim()) && Boolean(v?.trim()));
  return cleanRows
    .map(([label, value]) => {
      const formattedVal = useCodeValue ? `\`${value.trim()}\`` : value.trim();
      return `*${label.trim()}:* ${formattedVal}`;
    })
    .join('\n');
}

/**
 * Formats a clean highlight callout without WhatsApp `>` quote gray-out bars.
 */
export function waCallout(text: string): string {
  return String(text || '')
    .trim()
    .split('\n')
    .map((line) => line.replace(/^>\s?/, '').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Joins major card sections with clean spacing (no divider lines).
 */
export function waCardSections(sections: Array<string | undefined | null | false>): string {
  return sections
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter(Boolean)
    .join('\n\n');
}

const PRESERVED_PRO_ICONS = new Set([
  '✅', '☑️', '✔️', '✓', '❌', '⚠️', '⚠',
  '📋', '💼', '✈️', '✈', '🎓', '📈', '🎥',
  '💳', '📄', '⚡', '🔗', '📌', '🔍', '🎯',
  '🛡️', '🛡', '⏱️', '⏱', '💰', '👋', '🚀',
  '🏢', '🌍', '✨', '📞', '🤖', '👤', '📁', '💬', '📊', '📝',
  '🎙️', '🎙', '🟢', '🔟',
]);

/**
 * Preserves professional checklist/status/domain icons while stripping noisy decorative clutter.
 */
function toneDownDecorativeEmojis(text: string): string {
  return text
    .replace(
      /[\u{1F300}-\u{1F9FF}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]\uFE0F?/gu,
      (match) => {
        const bare = match.replace(/\uFE0F/g, '');
        if (PRESERVED_PRO_ICONS.has(match) || PRESERVED_PRO_ICONS.has(bare)) {
          return match;
        }
        return '';
      },
    )
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^ +/gm, (m) => (m.length <= 2 ? '' : m));
}

/**
 * Converts Markdown pipe tables into crisp bordered WhatsApp key-value rows
 * so tabular data never renders as broken pipes on mobile.
 */
function convertMarkdownTables(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] || '';
    const next = lines[i + 1] || '';
    const isTableHeader =
      line.includes('|') &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(next);

    if (isTableHeader) {
      const headers = line
        .split('|')
        .map((c) => c.replace(/\*\*/g, '').trim())
        .filter(Boolean);
      i += 2; // skip header + separator
      while (i < lines.length && (lines[i] || '').includes('|')) {
        const cols = (lines[i] || '')
          .split('|')
          .map((c) => c.trim())
          .filter(Boolean);
        if (cols.length > 0) {
          if (headers.length >= 2 && cols.length >= 2) {
            const pairs = cols
              .map((val, idx) => (headers[idx] ? `*${headers[idx]}:* ${val}` : val))
              .join('  ·  ');
            out.push(`▸ ${pairs}`);
          } else {
            out.push(`▸ ${cols.join('  ·  ')}`);
          }
        }
        i += 1;
      }
      i += 1;
      continue;
    }

    out.push(line);
    i += 1;
  }

  return out.join('\n');
}

export function formatForWhatsApp(rawMarkdown: string): string {
  if (!rawMarkdown) return '';

  let text = rawMarkdown.replace(/\r\n/g, '\n');

  // Remove internal system markers / thinking blocks if any slipped through
  text = text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').trim();
  text = text.replace(
    /\[(?:REDESIGN_WITH_AI|DRAFT_PITCH_DECK|DRAFT_BUSINESS_PLAN|UPDATE_INVESTOR_DOCUMENTS|INTERVIEW_FIRST|DRAFT_SOP|DRAFT_ACADEMIC_CV|DRAFT_RELOCATION_DOSSIER|DRAFT_CV|DO_NOT_DRAFT_NEW_DOCUMENT)\]/gi,
    '',
  );

  // Convert Markdown links [Label](https://url) -> Label: https://url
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

  // Convert Markdown pipe tables before heading/bullet transforms
  text = convertMarkdownTables(text);

  // Convert Markdown headings (# Heading) -> crisp bold section title (no underline rule)
  text = text.replace(/^#{1,6}\s+(.+)$/gm, (_m, heading: string) => {
    const cleaned = heading.replace(/\*\*/g, '').trim();
    return `*${cleaned}*`;
  });

  // Strip Markdown blockquote `> ` prefixes so WhatsApp never renders grayed/quoted text
  text = text.replace(/^\s*>\s?/gm, '');

  // Replace raw machine-generated backticked PDF filenames (`nexora_ai_pitch_deck_1796363025449.pdf`) cleanly
  text = text.replace(
    /`([^`\n]*?\.(?:pdf|docx?))`/gi,
    (_m, rawFile: string) => `*${formatWhatsAppFileName(rawFile)}*`,
  );

  // Convert **bold** -> *bold* (WhatsApp native bold)
  text = text.replace(/\*\*([^*]+)\*\*/g, '*$1*');

  // Remove horizontal rules (--- or ***) and unicode hairline borders
  text = text.replace(/^\s*(?:[-*_─━]){3,}\s*$/gm, '');

  // Convert Markdown checklists (`- [x]`, `- [ ]`) into crisp check icons
  text = text.replace(/^\s*[-*]\s+\[[xX]\]\s+/gm, '✅ ');
  text = text.replace(/^\s*[-*]\s+\[\s\]\s+/gm, '☑️ ');

  // Convert Markdown bullets `- ` at line start to clean `• `
  text = text.replace(/^\s*[-*]\s+/gm, '• ');

  // Replace web-only phrasing inside agent responses cleanly
  text = text.replace(
    /\bclick\s+\*{0,2}Approve\s*(?:&|and)\s*Submit(?:\s+Applications)?\*{0,2}/gi,
    'tap *Apply / Submit* below',
  );

  // Preserve professional icons while stripping noisy clutter
  text = toneDownDecorativeEmojis(text);

  // Collapse 3+ blank lines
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
