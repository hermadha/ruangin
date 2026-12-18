'use strict';
// Daftar aplikasi bawaan Ruangin (Reguler).
//
// WhatsApp menggunakan WhatsApp Web yang dioptimasi (pemblokiran telemetri, preconnect,
// hibernasi & pemangkasan RAM), sedangkan Telegram menggunakan Telegram Desktop resmi
// (sidecar) yang jendelanya ditempelkan ke dalam jendela Ruangin lewat Win32 SetParent.
// bg: true = dijalankan otomatis saat Ruangin dibuka.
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
    native: 'telegram',
    name: 'Telegram',
    url: '',
    color: '#2a8fc7',
    bg: false,
    cat: 'Pesan'
  }
];

module.exports = { CATALOG };
