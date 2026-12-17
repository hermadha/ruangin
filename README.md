<p align="center">
  <img src="packaging/icons/ruangin.svg" alt="Logo Ruangin Lite" width="88" height="88">
</p>

<h1 align="center">Ruangin [Lite] (Aplikasi: Ruangin Lite)</h1>

<p align="center"><strong>Chat ringan dan super cepat, murni untuk komunikasi.</strong><br>Aplikasi native Rust untuk Windows, dapat dipasang berdampingan dengan Ruangin [Reg] (Ruangin).</p>

<p align="center">
  <a href="https://github.com/hermadha/ruangin-releases/releases/latest"><strong>Unduh</strong></a>
</p>

**Ruangin Lite** (`Ruangin [Lite]` di rilis GitHub) adalah edisi ultra-ringan yang ditulis dengan Rust dan [egui](https://www.egui.rs). Aplikasi ini terhubung langsung sebagai perangkat tertaut tanpa mesin browser maupun Chromium, sehingga terbuka instan dan sangat hemat RAM. Fokusnya murni komunikasi chat (mengirim/membaca pesan, media, panggilan suara/dokumen ringkas).

> Butuh seluruh fitur lengkap seperti status, saluran, komunitas, dan pengalaman setara aplikasi resmi WhatsApp & Telegram Desktop dalam satu jendela ringan? Gunakan **Ruangin [Reg]** (aplikasi: **Ruangin**). Keduanya dirilis bersama di repo publik [`hermadha/ruangin-releases`](https://github.com/hermadha/ruangin-releases/releases/latest) — sementara repo kode sumber tetap privat — dan dapat terpasang berdampingan di Windows.

## Berbasis ZapFast

Ruangin Lite adalah fork dari [ZapFast](https://github.com/crmne/zapfast) karya
[Carmine Paolino](https://paolino.me), dengan nama, ikon, dan tampilan Ruangin.
Protokol WhatsApp berasal dari
[whatsapp-rust](https://github.com/oxidezap/whatsapp-rust), antarmuka dari
[egui](https://www.egui.rs) dan [fastframe](https://fastframe.dev). Terima kasih
kepada para pembuatnya. Lisensi MIT asli ada di [LICENSE](LICENSE), dan
lisensi pihak ketiga di [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Membangun

Butuh Rust (versi di `rust-toolchain.toml`), CMake, dan di Windows MSVC Build
Tools.

```sh
cargo build --release
```

Installer Windows (`ruangin-lite-v<versi>-x86_64-pc-windows-msvc-setup.exe`) dibuat dengan Inno Setup dari `packaging/windows/ruangin.iss`.
Rilis bertag `v*` dibangun dan ditandatangani oleh
`.github/workflows/release.yml` (lihat `packaging/UPDATE_SIGNING.md`).
