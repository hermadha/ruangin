<p align="center">
  <img src="packaging/icons/ruangin.svg" alt="Logo Ruangin" width="88" height="88">
</p>

<h1 align="center">Ruangin</h1>

<p align="center"><strong>WhatsApp di desktop, ringan dan cepat.</strong><br>Aplikasi WhatsApp native untuk Windows.</p>

<p align="center">
  <a href="https://github.com/hermadha/ruangin-releases/releases/latest"><strong>Unduh</strong></a>
</p>

Ruangin adalah aplikasi WhatsApp native yang ditulis dengan Rust. Ia terhubung
ke ponsel Anda sebagai perangkat tertaut, tanpa mesin browser, sehingga terbuka
cepat dan hemat memori. Ruangin memperbarui dirinya sendiri dari rilis GitHub
yang ditandatangani.

## Berbasis ZapFast

Ruangin adalah fork dari [ZapFast](https://github.com/crmne/zapfast) karya
[Carmine Paolino](https://paolino.me), dengan nama, ikon, dan tampilan Ruangin.
Protokol WhatsApp berasal dari
[whatsapp-rust](https://github.com/oxidezap/whatsapp-rust), antarmuka dari
[egui](https://www.egui.rs) dan [fastframe](https://fastframe.dev). Terima kasih
kepada para pembuatnya. Lisensi MIT asli ada di [LICENSE](LICENSE), dan
lisensi pihak ketiga di [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Pindah dari Ruangin lama

Ruangin 0.3.x (versi Electron) memperbarui dirinya ke versi jembatan, yang
memasang Ruangin baru dan menghapus versi lama. Akun WhatsApp tetap tertaut:
Ruangin baru memakai folder data ZapFast yang sudah ada, jadi tidak perlu
memindai kode QR lagi. Data Telegram dari Ruangin lama tidak dibawa.

## Membangun

Butuh Rust (versi di `rust-toolchain.toml`), CMake, dan di Windows MSVC Build
Tools.

```sh
cargo build --release
```

Installer Windows dibuat dengan Inno Setup dari `packaging/windows/ruangin.iss`.
Rilis bertag `v*` dibangun dan ditandatangani oleh
`.github/workflows/release.yml` (lihat `packaging/UPDATE_SIGNING.md`).
