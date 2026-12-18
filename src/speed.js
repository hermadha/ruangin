'use strict';
/**
 * Optimasi kecepatan dan efisiensi RAM untuk sesi Chromium dan WhatsApp Web.
 * Modul ini murni (tanpa dependensi Electron) sehingga mudah diuji unit.
 */

const fs = require('node:fs');
const path = require('node:path');

/** Switch Chromium yang diterapkan sebelum app.whenReady(). */
const CHROMIUM_SWITCHES = [
  ['disable-features', 'SpareRendererForSitePerProcess,BackForwardCache,AudioServiceOutOfProcess,Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,CalculateNativeWinOcclusion'],
  ['enable-features', 'NetworkServiceInProcess2'],
  ['js-flags', '--optimize-for-size --max-old-space-size=384'],
  ['v8-cache-options', 'code'],
  ['disk-cache-size', '104857600'],
  ['aggressive-cache-discard'],
  ['renderer-process-limit', '3'],
  ['enable-quic'],
  ['disable-background-networking'],
  ['disable-component-update'],
  ['disable-default-apps'],
  ['disable-domain-reliability'],
  ['disable-sync'],
  ['metrics-recording-only'],
  ['no-first-run']
];

/** Origin utama WhatsApp Web untuk preconnect soket saat sesi dimulai. */
const WHATSAPP_PRECONNECT_ORIGINS = [
  'https://web.whatsapp.com',
  'https://static.whatsapp.net',
  'https://mmg.whatsapp.net',
  'https://pps.whatsapp.net'
];

/** Origin utama Telegram Web untuk preconnect soket saat sesi dimulai. */
const TELEGRAM_PRECONNECT_ORIGINS = [
  'https://web.telegram.org'
];

const BLOCKED_HOSTS_RE = /(^|\.)(crashlogs\.whatsapp\.net|dit\.whatsapp\.net|pixel\.facebook\.com|connect\.facebook\.net|google-analytics\.com|googletagmanager\.com|doubleclick\.net|sentry\.io)$/i;

/** CSS ringan untuk WhatsApp Web: matikan efek blur mahal saat GPU nonaktif dan pangkas delay transisi. */
const WHATSAPP_SPEED_CSS = `
*, *::before, *::after {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
`;

function parseSafeUrl(raw) {
  try {
    return new URL(String(raw || ''));
  } catch {
    return null;
  }
}

/** True jika URL mengarah ke WhatsApp Web. */
function isWhatsAppUrl(rawUrl) {
  const u = parseSafeUrl(rawUrl);
  return !!u && u.hostname.toLowerCase() === 'web.whatsapp.com';
}

/** True jika URL mengarah ke Telegram Web. */
function isTelegramUrl(rawUrl) {
  const u = parseSafeUrl(rawUrl);
  return !!u && u.hostname.toLowerCase() === 'web.telegram.org';
}

/** Daftar origin preconnect untuk aplikasi pesan yang didukung. */
function preconnectOriginsFor(rawUrl) {
  if (isWhatsAppUrl(rawUrl)) return WHATSAPP_PRECONNECT_ORIGINS;
  if (isTelegramUrl(rawUrl)) return TELEGRAM_PRECONNECT_ORIGINS;
  return [];
}

/**
 * True hanya untuk permintaan telemetri/analitik/crash-log non-esensial.
 * Semua endpoint inti WhatsApp Web, Telegram Web, CDN, media, dan WebSocket tetap diizinkan.
 */
function shouldBlockRequest(rawUrl) {
  const u = parseSafeUrl(rawUrl);
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  if (BLOCKED_HOSTS_RE.test(host)) return true;
  if (host === 'graph.facebook.com' && u.pathname.startsWith('/logging')) return true;
  return false;
}

/** Kembalikan CSS optimasi untuk URL yang cocok, atau string kosong. */
function speedCssFor(rawUrl) {
  return isWhatsAppUrl(rawUrl) || isTelegramUrl(rawUrl) ? WHATSAPP_SPEED_CSS : '';
}

/** Hapus token Electron/<ver> dan <appName>/<ver> dari User-Agent. */
function cleanUserAgent(ua, appName) {
  let out = String(ua || '').replace(/\s*Electron\/[\d.]+/i, '');
  if (appName) {
    const escaped = String(appName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\s*${escaped}\\/[\\d.]+`, 'i'), '');
  }
  return out.trim();
}

/** Bersihkan berkas `.tmp` yatim di folder cache Chromium agar tidak menumpuk. */
function cleanupTempFiles(userDataDir) {
  if (!userDataDir) return 0;
  let removed = 0;
  for (const sub of ['Network', 'Session Storage']) {
    const dir = path.join(userDataDir, sub);
    let entries;
    try { entries = fs.readdirSync(dir); } catch { continue; }
    for (const file of entries) {
      if (!file.endsWith('.tmp')) continue;
      try { fs.unlinkSync(path.join(dir, file)); removed += 1; } catch { /* sedang dipakai */ }
    }
  }
  return removed;
}

module.exports = {
  CHROMIUM_SWITCHES,
  WHATSAPP_PRECONNECT_ORIGINS,
  TELEGRAM_PRECONNECT_ORIGINS,
  WHATSAPP_SPEED_CSS,
  isWhatsAppUrl,
  isTelegramUrl,
  preconnectOriginsFor,
  shouldBlockRequest,
  speedCssFor,
  cleanUserAgent,
  cleanupTempFiles
};
