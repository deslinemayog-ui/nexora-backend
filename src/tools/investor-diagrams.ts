import fs from 'fs';
import path from 'path';

let cachedMontserratFontFaceCss: string | null = null;

/**
 * Returns an inline base64 `@font-face` CSS block for Montserrat (variable weights 100–900)
 * bundled locally in `assets/fonts/montserrat-latin.woff2` so Headless Chrome always renders
 * genuine Montserrat identically to the Nexora AI web app & CV PDF — even offline or under strict timeouts.
 */
export function getEmbeddedMontserratFontCss(): string {
  if (cachedMontserratFontFaceCss !== null) {
    return cachedMontserratFontFaceCss;
  }

  const staticWeights: Array<{ file: string; weight: number }> = [
    { file: 'montserrat-latin-400.woff2', weight: 400 },
    { file: 'montserrat-latin-500.woff2', weight: 500 },
    { file: 'montserrat-latin-600.woff2', weight: 600 },
    { file: 'montserrat-latin-700.woff2', weight: 700 },
    { file: 'montserrat-latin-800.woff2', weight: 800 },
  ];

  const fontDirs = [
    path.resolve(process.cwd(), 'assets', 'fonts'),
    path.resolve(__dirname, '..', '..', 'assets', 'fonts'),
  ];

  for (const dir of fontDirs) {
    try {
      const rules: string[] = [];
      for (const { file, weight } of staticWeights) {
        const p = path.join(dir, file);
        if (fs.existsSync(p)) {
          const b64 = fs.readFileSync(p).toString('base64');
          rules.push(`
            @font-face {
              font-family: 'Montserrat';
              font-style: normal;
              font-weight: ${weight};
              font-display: block;
              src: url('data:font/woff2;base64,${b64}') format('woff2');
            }
          `.trim());
        }
      }
      if (rules.length > 0) {
        cachedMontserratFontFaceCss = rules.join('\n');
        return cachedMontserratFontFaceCss;
      }
    } catch {
      // try next dir
    }
  }

  const candidatePaths = [
    path.resolve(process.cwd(), 'assets', 'fonts', 'montserrat-latin.woff2'),
    path.resolve(__dirname, '..', '..', 'assets', 'fonts', 'montserrat-latin.woff2'),
  ];

  for (const fontPath of candidatePaths) {
    try {
      if (fs.existsSync(fontPath)) {
        const b64 = fs.readFileSync(fontPath).toString('base64');
        cachedMontserratFontFaceCss = `
          @font-face {
            font-family: 'Montserrat';
            font-style: normal;
            font-weight: 100 900;
            font-display: block;
            src: url('data:font/woff2;base64,${b64}') format('woff2');
          }
        `.trim();
        return cachedMontserratFontFaceCss;
      }
    } catch {
      // try next path
    }
  }

  cachedMontserratFontFaceCss = '';
  return cachedMontserratFontFaceCss;
}

function esc(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncate(str: string, maxLen: number): string {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function wrapLines(str: string, maxCharsPerLine: number, maxLines = 3): string[] {
  const words = String(str || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (`${current} ${w}`.length <= maxCharsPerLine) {
      current = `${current} ${w}`;
    } else {
      lines.push(current);
      current = w;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(truncate(current, maxCharsPerLine + 4));
  }
  return lines;
}

function splitBulletToCard(
  bullet: string,
  fallbackTitle: string,
): { title: string; subtitle: string } {
  const clean = String(bullet || '').replace(/\s+/g, ' ').trim();
  const colonIdx = clean.indexOf(':');
  if (colonIdx > 1 && colonIdx <= 36) {
    return {
      title: clean.slice(0, colonIdx).trim(),
      subtitle: clean.slice(colonIdx + 1).trim() || clean,
    };
  }
  const dashMatch = clean.match(/^([^—–]{3,34})\s+[—–]\s+(.+)$/);
  if (dashMatch) {
    return { title: dashMatch[1]!.trim(), subtitle: dashMatch[2]!.trim() };
  }
  // No explicit separator: pick a clean 2-3 word noun headline without dangling prepositions
  const words = clean.split(' ');
  const stopTail = new Set(['for', 'with', 'to', 'of', 'in', 'on', 'at', 'by', 'and', 'or', 'the', 'a', 'an', 'via', 'from', 'that', 'is', 'are']);
  let count = Math.min(3, words.length);
  while (count > 1 && stopTail.has((words[count - 1] || '').toLowerCase().replace(/[^a-z]/g, ''))) {
    count -= 1;
  }
  const title = words.slice(0, count).join(' ').replace(/[,.;:]+$/, '') || fallbackTitle;
  const remainder = words.slice(count).join(' ').trim();
  return {
    title,
    subtitle: remainder.length >= 12 ? remainder.charAt(0).toUpperCase() + remainder.slice(1) : clean,
  };
}

function parseMonetaryOrNumeric(raw: string): number {
  const s = String(raw || '').replace(/,/g, '').trim();
  const match = s.match(/([0-9]+(?:\.[0-9]+)?)\s*(t|trillion|b|bn|billion|m|mn|million|k|thousand)?/i);
  if (!match) return 0;
  const base = parseFloat(match[1]!);
  if (Number.isNaN(base)) return 0;
  const unit = (match[2] || '').toLowerCase();
  if (unit.startsWith('t')) return base * 1e12;
  if (unit.startsWith('b')) return base * 1e9;
  if (unit.startsWith('m')) return base * 1e6;
  if (unit.startsWith('k') || unit.startsWith('th')) return base * 1e3;
  return base;
}

function formatCompactMoney(val: number, prefix = '$'): string {
  if (val >= 1e9) return `${prefix}${(val / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
  if (val >= 1e6) return `${prefix}${(val / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1e3) return `${prefix}${Math.round(val / 1e3)}k`;
  return `${prefix}${Math.round(val)}`;
}

// ============================================================================
// 1. Platform / Product Architecture Flow Diagram
// ============================================================================
export function buildArchitectureFlowSvg(params: {
  companyName: string;
  steps: Array<{ title: string; subtitle: string }>;
  dark?: boolean;
  caption?: string;
}): string {
  const dark = Boolean(params.dark);
  const steps = params.steps.slice(0, 4);
  while (steps.length < 4) {
    steps.push({
      title: ['Intake & Discovery', 'AI Core Engine', 'Verification Layer', 'Automated Outcome'][steps.length]!,
      subtitle: 'Scalable end-to-end execution',
    });
  }

  const cardBg = dark ? '#111c36' : '#ffffff';
  const cardBorder = dark ? 'rgba(96,165,250,0.32)' : '#dbeafe';
  const titleColor = dark ? '#f8fafc' : '#0f172a';
  const subColor = dark ? '#94a3b8' : '#475569';
  const accentColors = ['#2563eb', '#0891b2', '#6366f1', '#059669'];

  const nodesHtml = steps
    .map((step, i) => {
      const x = 18 + i * 218;
      const accent = accentColors[i % accentColors.length]!;
      const titleLines = wrapLines(step.title, 18, 2);
      const subLines = wrapLines(step.subtitle, 24, 3);
      const arrowHtml =
        i < 3
          ? `<g>
              <line x1="${x + 194}" y1="90" x2="${x + 212}" y2="90" stroke="${accent}" stroke-width="2.2" stroke-dasharray="4 3" />
              <polygon points="${x + 216},90 ${x + 207},84 ${x + 207},96" fill="${accent}" />
            </g>`
          : '';

      return `
        <g>
          <rect x="${x}" y="18" width="192" height="142" rx="14" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1.4" />
          <rect x="${x}" y="18" width="192" height="6" rx="3" fill="${accent}" />
          <rect x="${x + 14}" y="34" width="32" height="22" rx="11" fill="${accent}" opacity="${dark ? '0.26' : '0.12'}" />
          <text x="${x + 30}" y="49" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="10.5" font-weight="800" fill="${accent}">0${i + 1}</text>
          ${titleLines
            .map(
              (ln, li) =>
                `<text x="${x + 14}" y="${74 + li * 16}" font-family="Montserrat, sans-serif" font-size="12.5" font-weight="700" fill="${titleColor}">${esc(ln)}</text>`,
            )
            .join('')}
          ${subLines
            .map(
              (ln, li) =>
                `<text x="${x + 14}" y="${110 + li * 14}" font-family="Montserrat, sans-serif" font-size="10" font-weight="500" fill="${subColor}">${esc(ln)}</text>`,
            )
            .join('')}
        </g>
        ${arrowHtml}
      `;
    })
    .join('');

  return `
    <div class="diagram-box" style="margin:12px 0;width:100%;">
      <svg viewBox="0 0 886 184" width="100%" style="display:block;max-height:190px;" xmlns="http://www.w3.org/2000/svg">
        <rect x="0" y="0" width="886" height="184" rx="14" fill="${dark ? 'rgba(15,23,42,0.55)' : '#f8fafc'}" stroke="${dark ? 'rgba(148,163,184,0.18)' : '#e2e8f0'}" />
        ${nodesHtml}
        <text x="443" y="175" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="9.5" font-weight="700" letter-spacing="1.2" fill="${dark ? '#64748b' : '#64748b'}">${esc((params.caption || `${params.companyName} — END-TO-END SYSTEM ARCHITECTURE`).toUpperCase())}</text>
      </svg>
    </div>
  `.trim();
}

// ============================================================================
// 2. Concentric Market Sizing Diagram (TAM / SAM / SOM)
// ============================================================================
export function buildTamSamSomSvg(params: {
  tam: { value: string; label: string; note: string };
  sam: { value: string; label: string; note: string };
  som: { value: string; label: string; note: string };
  dark?: boolean;
}): string {
  const dark = Boolean(params.dark);
  const bg = dark ? 'rgba(15,23,42,0.55)' : '#f8fafc';
  const border = dark ? 'rgba(148,163,184,0.2)' : '#e2e8f0';
  const textPrimary = dark ? '#f8fafc' : '#0f172a';
  const textSub = dark ? '#cbd5e1' : '#475569';

  const tiers = [
    {
      code: 'TAM',
      value: truncate(params.tam.value, 18),
      label: truncate(params.tam.label, 38),
      note: truncate(params.tam.note, 52),
      color: '#4f46e5',
      y: 48,
      dotX: 162,
      dotY: 56,
    },
    {
      code: 'SAM',
      value: truncate(params.sam.value, 18),
      label: truncate(params.sam.label, 38),
      note: truncate(params.sam.note, 52),
      color: '#2563eb',
      y: 122,
      dotX: 175,
      dotY: 132,
    },
    {
      code: 'SOM',
      value: truncate(params.som.value, 18),
      label: truncate(params.som.label, 38),
      note: truncate(params.som.note, 52),
      color: '#059669',
      y: 196,
      dotX: 162,
      dotY: 204,
    },
  ];

  return `
    <div class="diagram-box" style="margin:12px 0;width:100%;">
      <svg viewBox="0 0 740 258" width="100%" style="display:block;max-height:245px;" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <radialGradient id="tamGrad" cx="50%" cy="45%" r="55%">
            <stop offset="0%" stop-color="#6366f1" stop-opacity="0.22" />
            <stop offset="100%" stop-color="#4f46e5" stop-opacity="0.08" />
          </radialGradient>
          <radialGradient id="samGrad" cx="50%" cy="45%" r="55%">
            <stop offset="0%" stop-color="#3b82f6" stop-opacity="0.32" />
            <stop offset="100%" stop-color="#2563eb" stop-opacity="0.14" />
          </radialGradient>
          <radialGradient id="somGrad" cx="50%" cy="45%" r="55%">
            <stop offset="0%" stop-color="#10b981" stop-opacity="0.88" />
            <stop offset="100%" stop-color="#059669" stop-opacity="0.72" />
          </radialGradient>
        </defs>
        <rect x="0" y="0" width="740" height="258" rx="14" fill="${bg}" stroke="${border}" />

        <!-- Concentric bottom-aligned circles -->
        <circle cx="142" cy="132" r="106" fill="url(#tamGrad)" stroke="#6366f1" stroke-width="1.8" />
        <circle cx="142" cy="158" r="78" fill="url(#samGrad)" stroke="#2563eb" stroke-width="1.8" />
        <circle cx="142" cy="184" r="46" fill="url(#somGrad)" stroke="#047857" stroke-width="1.8" />

        <text x="142" y="52" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="11" font-weight="800" fill="#4f46e5">TAM</text>
        <text x="142" y="106" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="11" font-weight="800" fill="#1d4ed8">SAM</text>
        <text x="142" y="180" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="10.5" font-weight="800" fill="#ffffff">SOM</text>
        <text x="142" y="196" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="11" font-weight="800" fill="#ecfdf5">${esc(truncate(params.som.value, 10))}</text>

        <!-- Leader lines + structured cards -->
        ${tiers
          .map(
            (t) => `
          <line x1="${t.dotX}" y1="${t.dotY}" x2="296" y2="${t.y + 8}" stroke="${t.color}" stroke-width="1.5" stroke-dasharray="4 3" opacity="0.7" />
          <circle cx="${t.dotX}" cy="${t.dotY}" r="3.5" fill="${t.color}" />
          <rect x="298" y="${t.y - 26}" width="424" height="66" rx="10" fill="${dark ? '#111c36' : '#ffffff'}" stroke="${border}" />
          <rect x="298" y="${t.y - 26}" width="6" height="66" rx="3" fill="${t.color}" />
          <text x="316" y="${t.y - 9}" font-family="Montserrat, sans-serif" font-size="9.5" font-weight="800" letter-spacing="0.8" fill="${t.color}">${t.code} • ${esc(truncate(t.label, 36))}</text>
          <text x="316" y="${t.y + 11}" font-family="Montserrat, sans-serif" font-size="15.5" font-weight="800" fill="${textPrimary}">${esc(truncate(t.value, 24))}</text>
          <text x="316" y="${t.y + 28}" font-family="Montserrat, sans-serif" font-size="9.5" font-weight="500" fill="${textSub}">${esc(truncate(t.note, 58))}</text>
        `,
          )
          .join('')}
      </svg>
    </div>
  `.trim();
}

// ============================================================================
// 3. 3-Phase Go-To-Market Horizontal Roadmap Timeline
// ============================================================================
export function buildGtmRoadmapSvg(params: {
  phases: Array<{ tag: string; title: string; detail: string }>;
  dark?: boolean;
}): string {
  const dark = Boolean(params.dark);
  const bg = dark ? 'rgba(15,23,42,0.55)' : '#f8fafc';
  const cardBg = dark ? '#111c36' : '#ffffff';
  const border = dark ? 'rgba(148,163,184,0.2)' : '#e2e8f0';
  const textPrimary = dark ? '#f8fafc' : '#0f172a';
  const textSub = dark ? '#94a3b8' : '#475569';
  const colors = ['#2563eb', '#0891b2', '#059669'];

  const phases = params.phases.slice(0, 3);
  while (phases.length < 3) {
    phases.push({
      tag: `Phase ${phases.length + 1}`,
      title: ['Beachhead Launch', 'Channel Expansion', 'Regional & Global Scale'][phases.length]!,
      detail: 'Repeatable customer acquisition and strategic enterprise partnerships.',
    });
  }

  return `
    <div class="diagram-box" style="margin:12px 0;width:100%;">
      <svg viewBox="0 0 880 198" width="100%" style="display:block;max-height:200px;" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="gtmLine" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#2563eb" />
            <stop offset="50%" stop-color="#0891b2" />
            <stop offset="100%" stop-color="#059669" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" width="880" height="198" rx="14" fill="${bg}" stroke="${border}" />
        <!-- Timeline rail -->
        <line x1="150" y1="36" x2="730" y2="36" stroke="url(#gtmLine)" stroke-width="4" stroke-linecap="round" />

        ${phases
          .map((p, idx) => {
            const cx = 150 + idx * 290;
            const cardX = 24 + idx * 284;
            const col = colors[idx]!;
            const titleLines = wrapLines(p.title, 26, 2);
            const detailLines = wrapLines(p.detail, 34, 3);
            return `
              <g>
                <circle cx="${cx}" cy="36" r="16" fill="${col}" />
                <circle cx="${cx}" cy="36" r="21" fill="none" stroke="${col}" stroke-width="1.5" opacity="0.35" />
                <text x="${cx}" y="40" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="11" font-weight="800" fill="#ffffff">P${idx + 1}</text>
                <line x1="${cx}" y1="52" x2="${cx}" y2="66" stroke="${col}" stroke-width="1.8" />
                <rect x="${cardX}" y="68" width="264" height="114" rx="12" fill="${cardBg}" stroke="${border}" stroke-width="1.3" />
                <rect x="${cardX}" y="68" width="264" height="5" rx="2.5" fill="${col}" />
                <text x="${cardX + 14}" y="90" font-family="Montserrat, sans-serif" font-size="9.5" font-weight="800" letter-spacing="0.9" fill="${col}">${esc(p.tag.toUpperCase())}</text>
                ${titleLines
                  .map(
                    (ln, li) =>
                      `<text x="${cardX + 14}" y="${108 + li * 15}" font-family="Montserrat, sans-serif" font-size="12" font-weight="700" fill="${textPrimary}">${esc(ln)}</text>`,
                  )
                  .join('')}
                ${detailLines
                  .map(
                    (ln, li) =>
                      `<text x="${cardX + 14}" y="${138 + li * 13}" font-family="Montserrat, sans-serif" font-size="9.8" font-weight="500" fill="${textSub}">${esc(ln)}</text>`,
                  )
                  .join('')}
              </g>
            `;
          })
          .join('')}
      </svg>
    </div>
  `.trim();
}

// ============================================================================
// 4. 3-Year Financial Growth Bar + Trendline SVG Chart
// ============================================================================
export function buildFinancialGrowthChartSvg(params: {
  title: string;
  series: Array<{ label: string; displayValue: string; numericValue: number }>;
  dark?: boolean;
}): string {
  const dark = Boolean(params.dark);
  const bg = dark ? 'rgba(15,23,42,0.55)' : '#f8fafc';
  const border = dark ? 'rgba(148,163,184,0.2)' : '#e2e8f0';
  const textPrimary = dark ? '#f8fafc' : '#0f172a';
  const textSub = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.16)' : '#e2e8f0';

  const series = params.series.length >= 2 ? params.series.slice(0, 5) : [
    { label: 'Year 1', displayValue: '$450k', numericValue: 450000 },
    { label: 'Year 2', displayValue: '$2.8M', numericValue: 2800000 },
    { label: 'Year 3', displayValue: '$12.5M', numericValue: 12500000 },
  ];

  const maxVal = Math.max(...series.map((s) => s.numericValue), 1);
  const firstVal = Math.max(series[0]!.numericValue, 1);
  const lastVal = series[series.length - 1]!.numericValue;
  const multiple = lastVal > firstVal ? `${(lastVal / firstVal).toFixed(1).replace(/\.0$/, '')}x Growth` : 'Projected Trajectory';

  const chartLeft = 44;
  const chartRight = 524;
  const chartTop = 58;
  const chartBottom = 202;
  const chartHeight = chartBottom - chartTop;
  const slotW = (chartRight - chartLeft) / series.length;
  const barW = Math.min(82, slotW * 0.48);

  const points = series.map((s, idx) => {
    const h = Math.max(18, Math.round((s.numericValue / maxVal) * (chartHeight - 16)));
    const cx = chartLeft + slotW * idx + slotW / 2;
    const x = cx - barW / 2;
    const y = chartBottom - h;
    return { ...s, x, y, w: barW, h, cx };
  });

  const polylinePts = points.map((p) => `${p.cx},${p.y - 6}`).join(' ');
  const areaPts = `${points[0]!.cx},${chartBottom} ${polylinePts} ${points[points.length - 1]!.cx},${chartBottom}`;

  return `
    <div class="diagram-box" style="margin:10px 0;width:100%;">
      <svg viewBox="0 0 560 238" width="100%" style="display:block;max-height:235px;" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="barGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#2563eb" />
            <stop offset="100%" stop-color="#06b6d4" />
          </linearGradient>
          <linearGradient id="areaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#06b6d4" stop-opacity="0.22" />
            <stop offset="100%" stop-color="#06b6d4" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" width="560" height="238" rx="14" fill="${bg}" stroke="${border}" />
        <text x="24" y="28" font-family="Montserrat, sans-serif" font-size="12" font-weight="800" fill="${textPrimary}">${esc(params.title)}</text>
        <rect x="424" y="12" width="114" height="22" rx="11" fill="#10b981" opacity="0.16" />
        <text x="481" y="27" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="10" font-weight="800" fill="#059669">${esc(multiple)}</text>

        <!-- Gridlines -->
        ${[0, 0.33, 0.66, 1]
          .map((ratio) => {
            const gy = Math.round(chartBottom - ratio * (chartHeight - 16));
            return `<line x1="${chartLeft}" y1="${gy}" x2="${chartRight}" y2="${gy}" stroke="${gridColor}" stroke-width="1" stroke-dasharray="${ratio === 0 ? '' : '4 4'}" />`;
          })
          .join('')}

        <!-- Trendline soft area -->
        <polygon points="${areaPts}" fill="url(#areaGrad)" />

        <!-- Bars -->
        ${points
          .map(
            (p) => `
          <rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8" fill="url(#barGrad)" />
          <text x="${p.cx}" y="${p.y - 21}" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="12" font-weight="800" fill="${textPrimary}">${esc(p.displayValue)}</text>
          <text x="${p.cx}" y="${chartBottom + 20}" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="11" font-weight="700" fill="${textSub}">${esc(p.label)}</text>
        `,
          )
          .join('')}

        <!-- Growth curve -->
        <polyline points="${polylinePts}" fill="none" stroke="#10b981" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
        ${points
          .map((p) => `<circle cx="${p.cx}" cy="${p.y - 6}" r="4.5" fill="#ffffff" stroke="#10b981" stroke-width="2.5" />`)
          .join('')}
      </svg>
    </div>
  `.trim();
}

// ============================================================================
// 5. Use of Funds Donut / Ring Chart
// ============================================================================
export function buildUseOfFundsDonutSvg(params: {
  slices: Array<{ label: string; percent: number; detail?: string }>;
  centerValue: string;
  centerSub: string;
  dark?: boolean;
}): string {
  const dark = Boolean(params.dark);
  const bg = dark ? 'rgba(255,255,255,0.05)' : '#f8fafc';
  const border = dark ? 'rgba(148,163,184,0.22)' : '#e2e8f0';
  const textPrimary = dark ? '#ffffff' : '#0f172a';
  const textSub = dark ? '#cbd5e1' : '#475569';
  const colors = ['#38bdf8', '#6366f1', '#10b981', '#f59e0b', '#ec4899'];

  const rawSlices =
    params.slices.length >= 2
      ? params.slices.slice(0, 5)
      : [
          { label: 'AI & Product Engineering', percent: 45, detail: 'Core platform & agents' },
          { label: 'Growth & GTM', percent: 35, detail: 'Acquisition & partnerships' },
          { label: 'Ops, Legal & Runway', percent: 20, detail: 'Compliance & infrastructure' },
        ];

  const totalPct = rawSlices.reduce((sum, s) => sum + Math.max(1, s.percent), 0);
  const radius = 70;
  const cx = 114;
  const cy = 112;
  const circumference = 2 * Math.PI * radius;

  let cumulative = 0;
  const arcsHtml = rawSlices
    .map((s, idx) => {
      const frac = Math.max(1, s.percent) / totalPct;
      const segLen = Math.max(4, frac * circumference - 3);
      const offset = -cumulative * circumference;
      cumulative += frac;
      const color = colors[idx % colors.length]!;
      return `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${color}" stroke-width="24" stroke-dasharray="${segLen.toFixed(2)} ${circumference.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`;
    })
    .join('');

  const legendStartY = Math.max(32, Math.round(112 - (rawSlices.length * 44) / 2));
  const legendHtml = rawSlices
    .map((s, idx) => {
      const ly = legendStartY + idx * 46;
      const color = colors[idx % colors.length]!;
      return `
        <g>
          <rect x="234" y="${ly}" width="14" height="14" rx="4" fill="${color}" />
          <text x="258" y="${ly + 11}" font-family="Montserrat, sans-serif" font-size="12" font-weight="700" fill="${textPrimary}">${esc(truncate(s.label, 28))}</text>
          <text x="536" y="${ly + 11}" text-anchor="end" font-family="Montserrat, sans-serif" font-size="13" font-weight="800" fill="${color}">${Math.round(s.percent)}%</text>
          ${s.detail ? `<text x="258" y="${ly + 27}" font-family="Montserrat, sans-serif" font-size="10" font-weight="500" fill="${textSub}">${esc(truncate(s.detail, 42))}</text>` : ''}
        </g>
      `;
    })
    .join('');

  return `
    <div class="diagram-box" style="margin:10px 0;width:100%;">
      <svg viewBox="0 0 560 224" width="100%" style="display:block;max-height:224px;" xmlns="http://www.w3.org/2000/svg">
        <rect x="0" y="0" width="560" height="224" rx="14" fill="${bg}" stroke="${border}" />
        <circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${dark ? 'rgba(255,255,255,0.08)' : '#e2e8f0'}" stroke-width="24" />
        ${arcsHtml}
        <text x="${cx}" y="${cy - 2}" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="18" font-weight="800" fill="${textPrimary}">${esc(truncate(params.centerValue, 12))}</text>
        <text x="${cx}" y="${cy + 16}" text-anchor="middle" font-family="Montserrat, sans-serif" font-size="9.5" font-weight="700" letter-spacing="0.6" fill="${textSub}">${esc(truncate(params.centerSub.toUpperCase(), 16))}</text>
        ${legendHtml}
      </svg>
    </div>
  `.trim();
}

// ============================================================================
// 6. Dual-Sided Revenue Engine / Business Model Flow Diagram
// ============================================================================
export function buildRevenueEngineSvg(params: {
  companyName: string;
  streams: Array<{ title: string; value: string; note: string }>;
  dark?: boolean;
}): string {
  const dark = Boolean(params.dark);
  const bg = dark ? 'rgba(15,23,42,0.55)' : '#f8fafc';
  const cardBg = dark ? '#111c36' : '#ffffff';
  const border = dark ? 'rgba(148,163,184,0.22)' : '#e2e8f0';
  const textPrimary = dark ? '#f8fafc' : '#0f172a';
  const textSub = dark ? '#94a3b8' : '#475569';
  const colors = ['#2563eb', '#059669', '#6366f1'];

  const streams = params.streams.slice(0, 3);
  while (streams.length < 3) {
    streams.push({
      title: ['Direct Transactional', 'Recurring B2B / SaaS', 'Enterprise Expansion'][streams.length]!,
      value: ['Pay-As-You-Go', 'High Margin', 'Recurring'][streams.length]!,
      note: 'Scalable monetization pillar',
    });
  }

  return `
    <div class="diagram-box" style="margin:10px 0;width:100%;">
      <svg viewBox="0 0 880 170" width="100%" style="display:block;max-height:172px;" xmlns="http://www.w3.org/2000/svg">
        <rect x="0" y="0" width="880" height="170" rx="14" fill="${bg}" stroke="${border}" />
        ${streams
          .map((st, i) => {
            const x = 22 + i * 284;
            const c = colors[i % colors.length]!;
            return `
              <g>
                <rect x="${x}" y="20" width="266" height="128" rx="12" fill="${cardBg}" stroke="${border}" />
                <rect x="${x}" y="20" width="266" height="6" rx="3" fill="${c}" />
                <text x="${x + 16}" y="48" font-family="Montserrat, sans-serif" font-size="10" font-weight="800" letter-spacing="0.8" fill="${c}">STREAM 0${i + 1}</text>
                <text x="${x + 16}" y="72" font-family="Montserrat, sans-serif" font-size="15" font-weight="800" fill="${textPrimary}">${esc(truncate(st.title, 24))}</text>
                <rect x="${x + 16}" y="84" width="132" height="24" rx="6" fill="${c}" opacity="0.14" />
                <text x="${x + 24}" y="100" font-family="Montserrat, sans-serif" font-size="11" font-weight="800" fill="${c}">${esc(truncate(st.value, 18))}</text>
                <text x="${x + 16}" y="130" font-family="Montserrat, sans-serif" font-size="10" font-weight="500" fill="${textSub}">${esc(truncate(st.note, 38))}</text>
              </g>
            `;
          })
          .join('')}
      </svg>
    </div>
  `.trim();
}

// ============================================================================
// Smart Auto-Inference: Matches Each Slide / Section to the Best Diagram
// ============================================================================
export function inferInvestorDiagramSvg(input: {
  companyName: string;
  targetRaise?: string;
  fundingStage?: string;
  kickerOrSection: string;
  title: string;
  bullets?: string[];
  metrics?: Array<{ label: string; value: string; note?: string; change?: string }>;
  tableData?: { headers: string[]; rows: string[][] };
  dark?: boolean;
}): { html: string; layout: 'full' | 'side' } | null {
  const hay = `${input.kickerOrSection} ${input.title}`.toLowerCase();
  const bullets = input.bullets || [];
  const metrics = input.metrics || [];
  const rows = input.tableData?.rows || [];
  const headers = input.tableData?.headers || [];

  // 1. Use of Funds / The Ask -> Donut Chart
  if (/(?:ask|use of funds|capital allocation|operations roadmap)/i.test(hay)) {
    const parsedSlices: Array<{ label: string; percent: number; detail?: string }> = [];
    for (const row of rows) {
      const pctCell = row.find((c) => /\d{1,2}\s*%/.test(c));
      if (!pctCell) continue;
      const pct = parseFloat(pctCell.match(/(\d{1,2})\s*%/)?.[1] || '0');
      if (pct <= 0) continue;
      const label = row[0] || 'Allocation';
      const detail = row.filter((c) => c !== label && c !== pctCell).join(' • ') || pctCell;
      parsedSlices.push({ label, percent: pct, detail });
    }
    if (parsedSlices.length < 2) {
      for (const b of bullets) {
        const m = b.match(/(\d{1,2})\s*%/);
        if (m) {
          parsedSlices.push({
            label: b.split(/[:—–-]/)[0]?.replace(/\d+%/g, '').trim() || 'Allocation',
            percent: parseFloat(m[1]!),
            detail: b,
          });
        }
      }
    }
    return {
      layout: 'side',
      html: buildUseOfFundsDonutSvg({
        slices: parsedSlices,
        centerValue: input.targetRaise || '$500k',
        centerSub: input.fundingStage || 'Seed Round',
        dark: input.dark,
      }),
    };
  }

  // 2. Financials / Revenue Projections -> 3-Year Bar + Trendline Chart
  if (/(?:financial|projection|revenue outlook|unit economics)/i.test(hay)) {
    const yearCols: number[] = [];
    headers.forEach((h, i) => {
      if (/(?:year\s*\d|yr\s*\d|202\d|q[1-4])/i.test(h)) yearCols.push(i);
    });

    let chosenRow = rows.find((r) => /(?:revenue|arr|gmv|sales|income)/i.test(r[0] || ''));
    if (!chosenRow) chosenRow = rows.find((r) => r.slice(1).some((c) => /[$£€R]\s*\d/.test(c)));
    if (!chosenRow) chosenRow = rows.find((r) => r.slice(1).some((c) => /\d/.test(c)));

    const series: Array<{ label: string; displayValue: string; numericValue: number }> = [];
    if (chosenRow && yearCols.length >= 2) {
      for (const ci of yearCols) {
        const raw = chosenRow[ci] || '';
        const num = parseMonetaryOrNumeric(raw);
        if (num > 0) {
          series.push({
            label: headers[ci] || `Year ${ci}`,
            displayValue: raw.length <= 12 ? raw : formatCompactMoney(num),
            numericValue: num,
          });
        }
      }
    }

    if (series.length >= 2) {
      return {
        layout: 'side',
        html: buildFinancialGrowthChartSvg({
          title: `${chosenRow?.[0] || 'Projected Revenue'} Trajectory`,
          series,
          dark: input.dark,
        }),
      };
    }

    // Even if table didn't have numeric revenue rows, show clean Revenue Engine flow for Business Model
    if (/business model/i.test(hay)) {
      const streams = bullets.slice(0, 3).map((b, i) => {
        const parts = b.split(/[:—–]/);
        return {
          title: parts[0]?.trim() || `Stream ${i + 1}`,
          value: metrics[i]?.value || 'Scalable',
          note: parts.slice(1).join(':').trim() || b,
        };
      });
      return {
        layout: 'full',
        html: buildRevenueEngineSvg({
          companyName: input.companyName,
          streams,
          dark: input.dark,
        }),
      };
    }
    return null;
  }

  // 3. Market Opportunity / Market Analysis -> TAM / SAM / SOM Concentric Circles
  if (/(?:market opportunity|market analysis|addressable market|tam)/i.test(hay)) {
    const findTier = (code: string, fallbackVal: string, fallbackLabel: string, fallbackNote: string) => {
      const m = metrics.find((x) => new RegExp(`\\b${code}\\b`, 'i').test(`${x.label} ${x.value} ${x.note || ''}`));
      if (m) {
        return {
          value: m.value,
          label: m.label.replace(new RegExp(`^${code}\\s*[:\\-–]?\\s*`, 'i'), '') || fallbackLabel,
          note: m.note || m.change || fallbackNote,
        };
      }
      const b = bullets.find((x) => new RegExp(`\\b${code}\\b`, 'i').test(x));
      if (b) {
        const money = b.match(/([$£€R]\s?[0-9.,]+\s*(?:T|B|Bn|M|K|Billion|Million)?)/i)?.[1];
        return {
          value: money || fallbackVal,
          label: fallbackLabel,
          note: b.replace(new RegExp(`^${code}\\s*[:\\-–]?\\s*`, 'i'), ''),
        };
      }
      const r = rows.find((row) => new RegExp(`\\b${code}\\b`, 'i').test(row.join(' ')));
      if (r) {
        const moneyCell = r.find((c) => /[$£€R]\s?[0-9.,]+/.test(c));
        const money =
          moneyCell?.match(/([$£€R]\s?[0-9.,]+\s*(?:T|B|Bn|M|K|Billion|Million)?)/i)?.[1] ||
          r.join(' ').match(/([$£€R]\s?[0-9.,]+\s*(?:T|B|Bn|M|K|Billion|Million)?)/i)?.[1];
        const compactVal = money
          ? money.replace(/\s*Billion/i, 'B').replace(/\s*Million/i, 'M')
          : fallbackVal;
        const scopeCell = r.find(
          (c) =>
            c !== moneyCell &&
            c.trim().toUpperCase() !== code &&
            c.trim().length > 3,
        );
        return {
          value: compactVal,
          label: fallbackLabel,
          note: scopeCell || fallbackNote,
        };
      }
      return { value: fallbackVal, label: fallbackLabel, note: fallbackNote };
    };

    // If table has market segments (e.g. AI HR Tech $38.5B, AI Agents $4.3B) use top values gracefully
    const topMoneyRow = rows[0]?.[1];
    const midMoneyRow = rows[1]?.[1];
    const tam = findTier('TAM', topMoneyRow || '$540B+', 'Total Addressable Market', 'Global sector technology spend');
    const sam = findTier('SAM', midMoneyRow || '$12B+', 'Serviceable Available Market', 'Primary regional & remote demand');
    const som = findTier('SOM', '$1.5M–$12M', 'Serviceable Obtainable Market', '36-month target revenue capture');

    // Clean any redundant label like "TAM • TAM" or "Global TAM"
    const cleanLabel = (code: string, lbl: string, def: string) =>
      lbl.trim().toUpperCase() === code ? def : lbl;

    return {
      layout: 'full',
      html: buildTamSamSomSvg({
        tam: { ...tam, label: cleanLabel('TAM', tam.label, 'Total Addressable Market') },
        sam: { ...sam, label: cleanLabel('SAM', sam.label, 'Serviceable Available Market') },
        som: { ...som, label: cleanLabel('SOM', som.label, 'Serviceable Obtainable Market') },
        dark: input.dark,
      }),
    };
  }

  // 4. Product / Architecture / Solution -> 4-Stage Architecture Flow (never trigger on Team/Leadership slides!)
  if (
    /(?:product architecture|product|solution|ecosystem)/i.test(hay) &&
    !/(?:problem|team|founder|leadership|advisory)/i.test(hay)
  ) {
    const steps: Array<{ title: string; subtitle: string }> = [];
    if (rows.length >= 3) {
      for (const r of rows.slice(0, 4)) {
        steps.push({
          title: r[0] || 'Core Module',
          subtitle: r[1] || r[2] || 'Automated capability',
        });
      }
    } else if (bullets.length >= 2) {
      for (let i = 0; i < Math.min(4, bullets.length); i++) {
        steps.push(splitBulletToCard(bullets[i]!, `Module 0${i + 1}`));
      }
    }
    if (steps.length >= 2) {
      return {
        layout: 'full',
        html: buildArchitectureFlowSvg({
          companyName: input.companyName,
          steps,
          dark: input.dark,
        }),
      };
    }
  }

  // 5. Go-To-Market / Growth Strategy -> 3-Phase Horizontal Roadmap
  if (/(?:go-to-market|gtm|growth strategy|customer acquisition)/i.test(hay)) {
    const phases = bullets.slice(0, 3).map((b, idx) => {
      const stripped = b.replace(/^Phase\s*\d+\s*[:(\-–]?\s*/i, '').trim();
      const card = splitBulletToCard(stripped, `Stage ${idx + 1}`);
      return {
        tag: `Phase ${idx + 1}`,
        title: card.title,
        detail: card.subtitle,
      };
    });
    if (phases.length >= 2) {
      return {
        layout: 'full',
        html: buildGtmRoadmapSvg({ phases, dark: input.dark }),
      };
    }
  }

  // 6. Business Model slide (when separate from Financials) -> Revenue Engine Flow
  if (/(?:business model|monetization|revenue engine)/i.test(hay) && bullets.length >= 2) {
    const streams = bullets.slice(0, 3).map((b, idx) => {
      const card = splitBulletToCard(b, `Revenue Pillar ${idx + 1}`);
      const valMatch = b.match(/([$£€R]\s?[0-9.,]+(?:\s*[-–]\s*[$£€R]?[0-9.,]+)?|\d{1,2}%)/);
      return {
        title: card.title,
        value: valMatch?.[1] || metrics[idx]?.value || 'Recurring',
        note: card.subtitle,
      };
    });
    return {
      layout: 'full',
      html: buildRevenueEngineSvg({
        companyName: input.companyName,
        streams,
        dark: input.dark,
      }),
    };
  }

  return null;
}
