'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CHROMIUM_SWITCHES,
  WHATSAPP_PRECONNECT_ORIGINS,
  TELEGRAM_PRECONNECT_ORIGINS,
  isWhatsAppUrl,
  isTelegramUrl,
  preconnectOriginsFor,
  shouldBlockRequest,
  speedCssFor,
  cleanUserAgent,
  cleanupTempFiles
} = require('../src/speed');

test('shouldBlockRequest memblokir telemetri/analitik dan mengizinkan endpoint inti WhatsApp/Telegram', () => {
  assert.equal(shouldBlockRequest('https://crashlogs.whatsapp.net/wa_cl2/log'), true);
  assert.equal(shouldBlockRequest('https://dit.whatsapp.net/deidentified_telemetry'), true);
  assert.equal(shouldBlockRequest('https://pixel.facebook.com/tr'), true);
  assert.equal(shouldBlockRequest('https://connect.facebook.net/en_US/fbevents.js'), true);
  assert.equal(shouldBlockRequest('https://www.google-analytics.com/analytics.js'), true);
  assert.equal(shouldBlockRequest('https://www.googletagmanager.com/gtm.js'), true);
  assert.equal(shouldBlockRequest('https://graph.facebook.com/logging/events'), true);
  assert.equal(shouldBlockRequest('https://o123.ingest.sentry.io/api/1/store/'), true);

  assert.equal(shouldBlockRequest('https://web.whatsapp.com/'), false);
  assert.equal(shouldBlockRequest('https://w1.web.whatsapp.com/ws/chat'), false);
  assert.equal(shouldBlockRequest('https://static.whatsapp.net/rsrc.php/v3/app.js'), false);
  assert.equal(shouldBlockRequest('https://mmg.whatsapp.net/v/t62.7118-24/media.enc'), false);
  assert.equal(shouldBlockRequest('https://media-cgk1-2.cdn.whatsapp.net/v/blob'), false);
  assert.equal(shouldBlockRequest('https://graph.facebook.com/v19.0/me'), false);
  assert.equal(shouldBlockRequest('https://telegram.org/'), false);
  assert.equal(shouldBlockRequest('https://venus.web.telegram.org/apiws'), false);
  assert.equal(shouldBlockRequest('bukan-url'), false);
  assert.equal(shouldBlockRequest(null), false);
});

test('isWhatsAppUrl, isTelegramUrl, preconnectOriginsFor, dan speedCssFor aktif untuk WhatsApp/Telegram Web', () => {
  assert.equal(isWhatsAppUrl('https://web.whatsapp.com/'), true);
  assert.equal(isWhatsAppUrl('https://example.com/'), false);
  assert.equal(isTelegramUrl('https://web.telegram.org/k/'), true);
  assert.equal(isTelegramUrl('https://example.com/'), false);
  assert.deepEqual(preconnectOriginsFor('https://web.whatsapp.com/'), WHATSAPP_PRECONNECT_ORIGINS);
  assert.deepEqual(preconnectOriginsFor('https://web.telegram.org/k/'), TELEGRAM_PRECONNECT_ORIGINS);
  assert.deepEqual(preconnectOriginsFor('https://example.com/'), []);
  assert.ok(speedCssFor('https://web.whatsapp.com/').includes('backdrop-filter: none'));
  assert.ok(speedCssFor('https://web.telegram.org/k/').includes('backdrop-filter: none'));
  assert.equal(speedCssFor('https://example.com/'), '');
  assert.equal(speedCssFor(''), '');
});

test('cleanUserAgent menghapus token Electron dan Ruangin', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0.0.0 Ruangin/1.0.0 Electron/45.4.1 Safari/537.36';
  const cleaned = cleanUserAgent(ua, 'Ruangin');
  assert.equal(cleaned.includes('Electron/'), false);
  assert.equal(cleaned.includes('Ruangin/'), false);
  assert.ok(cleaned.includes('Chrome/140.0.0.0'));
});

test('CHROMIUM_SWITCHES dan WHATSAPP_PRECONNECT_ORIGINS berisi konfigurasi optimasi inti', () => {
  const flags = new Map(CHROMIUM_SWITCHES);
  assert.ok(flags.get('js-flags').includes('--optimize-for-size'));
  assert.ok(flags.get('js-flags').includes('--max-old-space-size=384'));
  assert.equal(flags.get('v8-cache-options'), 'code');
  assert.equal(flags.get('disk-cache-size'), '104857600');
  assert.equal(flags.get('renderer-process-limit'), '3');
  assert.ok(flags.has('aggressive-cache-discard'));
  assert.ok(flags.has('enable-quic'));
  assert.ok(WHATSAPP_PRECONNECT_ORIGINS.includes('https://web.whatsapp.com'));
  assert.ok(WHATSAPP_PRECONNECT_ORIGINS.includes('https://pps.whatsapp.net'));
});

test('cleanupTempFiles menghapus berkas .tmp di Network dan Session Storage', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-tmpclean-'));
  const netDir = path.join(root, 'Network');
  const ssDir = path.join(root, 'Session Storage');
  fs.mkdirSync(netDir, { recursive: true });
  fs.mkdirSync(ssDir, { recursive: true });
  fs.writeFileSync(path.join(netDir, 'a.tmp'), 'x');
  fs.writeFileSync(path.join(netDir, 'Cookies'), 'keep');
  fs.writeFileSync(path.join(ssDir, 'b.tmp'), 'y');
  assert.equal(cleanupTempFiles(root), 2);
  assert.equal(fs.existsSync(path.join(netDir, 'a.tmp')), false);
  assert.equal(fs.existsSync(path.join(netDir, 'Cookies')), true);
  assert.equal(fs.existsSync(path.join(ssDir, 'b.tmp')), false);
  fs.rmSync(root, { recursive: true, force: true });
});
