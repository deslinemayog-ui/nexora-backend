import fs from 'fs';
import { chromium, type Browser } from 'playwright-core';
import { logger } from '../utils/logger';

const CANDIDATE_CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/snap/bin/chromium',
];

const SPA_MARKER_REGEX =
  /(?:id=["'](?:root|__next|app|__nuxt|svelte|gatsby-focus-wrapper)["']|data-reactroot|ng-app|ng-version|window\.__NEXT_DATA__|window\.__INITIAL_STATE__|you\s+need\s+to\s+enable\s+javascript|enable\s+javascript\s+to\s+run|javascript\s+is\s+required)/i;

/**
 * Detects whether raw fetched HTML is a client-rendered JS SPA shell
 * (e.g. React/Next/Vue/Angular) where contact/careers emails only appear after JS hydration.
 */
export function looksLikeSpaShell(html: string): boolean {
  if (!html || typeof html !== 'string') return false;
  const visible = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (visible.length < 450 && SPA_MARKER_REGEX.test(html)) {
    return true;
  }
  if (html.length > 1200 && visible.length < 220) {
    return true;
  }
  return false;
}

let resolvedChromePath: string | null | undefined;
function getChromeExecutablePath(): string | undefined {
  if (resolvedChromePath !== undefined) return resolvedChromePath || undefined;
  const envPath = process.env.CHROME_EXECUTABLE_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    resolvedChromePath = envPath;
    return envPath;
  }
  for (const candidate of CANDIDATE_CHROME_PATHS) {
    if (fs.existsSync(candidate)) {
      resolvedChromePath = candidate;
      return candidate;
    }
  }
  resolvedChromePath = null;
  return undefined;
}

let sharedBrowser: Browser | null = null;
let browserLaunchPromise: Promise<Browser | null> | null = null;
let idleCloseTimer: ReturnType<typeof setTimeout> | null = null;
const IDLE_CLOSE_MS = 60_000;

const MAX_CONCURRENT_RENDERS = 2;
let activeRenders = 0;
const waitQueue: Array<() => void> = [];

async function acquireRenderSlot(): Promise<void> {
  if (activeRenders < MAX_CONCURRENT_RENDERS) {
    activeRenders += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    waitQueue.push(() => {
      activeRenders += 1;
      resolve();
    });
  });
}

function releaseRenderSlot(): void {
  activeRenders = Math.max(0, activeRenders - 1);
  const next = waitQueue.shift();
  if (next) next();
}

function scheduleIdleClose(): void {
  if (idleCloseTimer) clearTimeout(idleCloseTimer);
  idleCloseTimer = setTimeout(() => {
    if (activeRenders > 0) {
      scheduleIdleClose();
      return;
    }
    const b = sharedBrowser;
    sharedBrowser = null;
    if (b) {
      void b.close().catch(() => undefined);
    }
  }, IDLE_CLOSE_MS);
  if (typeof idleCloseTimer.unref === 'function') {
    idleCloseTimer.unref();
  }
}

async function getSharedBrowser(): Promise<Browser | null> {
  if (sharedBrowser && sharedBrowser.isConnected()) {
    scheduleIdleClose();
    return sharedBrowser;
  }
  if (browserLaunchPromise) return browserLaunchPromise;

  const executablePath = getChromeExecutablePath();
  if (!executablePath) {
    return null;
  }

  browserLaunchPromise = chromium
    .launch({
      executablePath,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-extensions',
      ],
    })
    .then((b) => {
      sharedBrowser = b;
      scheduleIdleClose();
      return b;
    })
    .catch((err) => {
      logger.debug({ err }, 'Headless Chromium launch skipped for SPA fallback');
      return null;
    })
    .finally(() => {
      browserLaunchPromise = null;
    });

  return browserLaunchPromise;
}

/**
 * Renders a JS-only SPA page (e.g. React/Next/Angular /careers or /contact page) using
 * a concurrency-capped, asset-blocking headless Chromium instance to recover dynamically
 * hydrated contact/hiring emails that raw fetch() misses.
 */
export async function renderSpaPageHtml(
  url: string,
  timeoutMs = 7000,
): Promise<{ finalUrl: string; html: string } | null> {
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return null;
  if (process.env.DISABLE_SPA_EMAIL_FALLBACK === 'true') return null;
  if (!url || !/^https?:\/\//i.test(url)) return null;

  await acquireRenderSlot();
  let context: Awaited<ReturnType<Browser['newContext']>> | null = null;
  try {
    const browser = await getSharedBrowser();
    if (!browser) return null;

    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    });
    const page = await context.newPage();

    // Block heavy media/fonts/stylesheets so JS hydration finishes in ~1-2s with low RAM
    await page.route('**/*', (route) => {
      const resourceType = route.request().resourceType();
      if (
        resourceType === 'image' ||
        resourceType === 'media' ||
        resourceType === 'font' ||
        resourceType === 'stylesheet'
      ) {
        return route.abort();
      }
      return route.continue();
    });

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.waitForLoadState('networkidle', { timeout: 1800 }).catch(() => undefined);

    const html = await page.content();
    const finalUrl = page.url() || url;
    scheduleIdleClose();
    return { finalUrl, html };
  } catch (err) {
    logger.debug({ err, url }, 'SPA Playwright fallback render skipped/timed out');
    return null;
  } finally {
    if (context) {
      await context.close().catch(() => undefined);
    }
    releaseRenderSlot();
  }
}
