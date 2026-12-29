import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { HOSTED } from './env.js';
import { COOKIE, HttpError, makeToken } from './auth.js';

const PLACES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

// Opens the same page the user sees when printing, so the PDF and the paper always match.
export async function makePdf(user, page) {
  if (HOSTED) throw new HttpError(400, 'Use Print and choose "Save as PDF".');
  const executablePath = PLACES.find((p) => p && fs.existsSync(p));
  if (!executablePath) throw new HttpError(500, 'Chrome or Edge was not found. Set CHROME_PATH in the .env file.');
  const browser = await puppeteer.launch({ executablePath, headless: true });
  try {
    const tab = await browser.newPage();
    const base = process.env.WEB_URL;
    await browser.setCookie({ name: COOKIE, value: makeToken(user, '2m'), domain: new URL(base).hostname, path: '/', httpOnly: true });
    await tab.goto(`${base}${page}`, { waitUntil: 'networkidle0', timeout: 30000 });
    await tab.waitForSelector('[data-print-ready]', { timeout: 15000 });
    return Buffer.from(await tab.pdf({ preferCSSPageSize: true, printBackground: true }));
  } finally {
    await browser.close();
  }
}
