'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CHROMIUM_SWITCHES,
  WHATSAPP_PRECONNECT_ORIGINS,
  isWhatsAppUrl,
  shouldBlockRequest,
  speedCssFor,
  cleanUserAgent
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
  assert.equal(shouldBlockRequest('bukan-url'), false);
  assert.equal(shouldBlockRequest(null), false);
});

test('isWhatsAppUrl dan speedCssFor hanya aktif untuk web.whatsapp.com', () => {
  assert.equal(isWhatsAppUrl('https://web.whatsapp.com/'), true);
  assert.equal(isWhatsAppUrl('https://example.com/'), false);
  assert.ok(speedCssFor('https://web.whatsapp.com/').includes('backdrop-filter: none'));
  assert.equal(speedCssFor('https://web.telegram.org/'), '');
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
  assert.equal(flags.get('js-flags'), '--optimize-for-size');
  assert.equal(flags.get('v8-cache-options'), 'code');
  assert.equal(flags.get('disk-cache-size'), '104857600');
  assert.ok(flags.has('enable-quic'));
  assert.ok(WHATSAPP_PRECONNECT_ORIGINS.includes('https://web.whatsapp.com'));
});
