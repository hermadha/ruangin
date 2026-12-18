'use strict';
// Daftar aplikasi bawaan Ruangin (Reguler).
//
// WhatsApp Web dan Telegram Web berjalan langsung di dalam mesin Chromium Ruangin dengan
// optimasi kecepatan (pemblokiran telemetri, preconnect, pemangkasan CSS berat, hibernasi,
// serta pembersihan RAM otomatis).
// bg: true = dijalankan otomatis saat Ruangin dibuka; bg: false = lazy-start saat diklik.
const CATALOG = [
  {
    type: 'whatsapp',
    name: 'WhatsApp',
    url: 'https://web.whatsapp.com',
    color: '#25D366',
    bg: true,
    cat: 'Pesan'
  },
  {
    type: 'telegram',
    name: 'Telegram',
    url: 'https://web.telegram.org/k/',
    color: '#2a8fc7',
    bg: false,
    cat: 'Pesan'
  }
];

module.exports = { CATALOG };
