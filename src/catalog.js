'use strict';
// Daftar aplikasi yang bisa ditambahkan.
//
// Ruangin kini cangkang untuk dua aplikasi pesan native: WhatsApp lewat ZapFast dan Telegram
// Desktop. Keduanya program desktop sungguhan (sidecar) yang jendelanya ditempelkan ke dalam
// jendela Ruangin, bukan halaman web di dalam WebContentsView.
// bg: true = dijalankan otomatis saat Ruangin dibuka.
const CATALOG = [
  {
    type: 'zapfast',
    native: 'zapfast',
    name: 'WhatsApp',
    url: '',
    color: '#25a05a',
    bg: true,
    cat: 'Pesan'
  },
  {
    type: 'telegram',
    native: 'telegram',
    name: 'Telegram',
    url: '',
    color: '#2a8fc7',
    bg: true,
    cat: 'Pesan'
  }
];

module.exports = { CATALOG };
