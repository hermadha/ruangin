'use strict';
// Menempelkan jendela aplikasi native ke dalam jendela Ruangin memakai Win32 (SetParent).
//
// Aplikasi native seperti ZapFast tetap proses terpisah; hanya jendelanya yang dijadikan
// anak dari jendela Ruangin, gaya bingkainya dibuang, lalu ukurannya diikuti setiap kali
// jendela Ruangin berubah ukuran. Di luar Windows (atau bila koffi tidak tersedia) modul ini
// mengembalikan null dan aplikasi native tetap berjalan sebagai jendela sendiri.
const isWindows = process.platform === 'win32';
const debug = (...args) => { if (process.env.RUANGIN_DEBUG_NATIVE) console.error('[embed]', ...args); };

let user32 = null;
let api = null;

const WS_CHILD = 0x40000000;
const WS_POPUP = 0x80000000;
const WS_CAPTION = 0x00c00000;
const WS_THICKFRAME = 0x00040000;
const WS_MINIMIZEBOX = 0x00020000;
const WS_MAXIMIZEBOX = 0x00010000;
const WS_SYSMENU = 0x00080000;
const WS_CLIPCHILDREN = 0x02000000;
const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const WS_EX_APPWINDOW = 0x00040000;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_FRAMECHANGED = 0x0020;
const SWP_SHOWWINDOW = 0x0040;
const SWP_HIDEWINDOW = 0x0080;
const SW_HIDE = 0;
const SW_SHOWNA = 8;

/** Buang bingkai jendela dan jadikan jendela anak; sisanya dipertahankan. */
function childStyle(style) {
  const strip = WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU;
  return ((style & ~strip) | WS_CHILD) >>> 0;
}

/** Hapus WS_EX_APPWINDOW agar jendela anak tidak muncul sebagai jendela taskbar sendiri. */
function childExStyle(exStyle) {
  return (exStyle & ~WS_EX_APPWINDOW) >>> 0;
}

function load() {
  if (api) return api;
  if (!isWindows) return null;
  let koffi;
  try { koffi = require('koffi'); } catch { return null; }
  if (!user32) user32 = koffi.load('user32.dll');
  const proto = koffi.proto('bool __stdcall EnumWindowsProc(void* hwnd, intptr_t lParam)');
  // RAM proses native dibaca dari psapi.dll (dipakai dialog Performa).
  const kernel32 = koffi.load('kernel32.dll');
  const psapi = koffi.load('psapi.dll');
  koffi.struct('RUANGIN_MEMORY_COUNTERS', {
    cb: 'uint32',
    PageFaultCount: 'uint32',
    PeakWorkingSetSize: 'size_t',
    WorkingSetSize: 'size_t',
    QuotaPeakPagedPoolUsage: 'size_t',
    QuotaPagedPoolUsage: 'size_t',
    QuotaPeakNonPagedPoolUsage: 'size_t',
    QuotaNonPagedPoolUsage: 'size_t',
    PagefileUsage: 'size_t',
    PeakPagefileUsage: 'size_t'
  });
  api = {
    koffi,
    memorySize: koffi.sizeof('RUANGIN_MEMORY_COUNTERS'),
    OpenProcess: kernel32.func('void* __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)'),
    CloseHandle: kernel32.func('bool __stdcall CloseHandle(void* h)'),
    GetProcessMemoryInfo: psapi.func('bool __stdcall GetProcessMemoryInfo(void* h, _Out_ RUANGIN_MEMORY_COUNTERS* c, uint32 cb)'),
    EmptyWorkingSet: psapi.func('bool __stdcall EmptyWorkingSet(void* h)'),
    IsWindow: user32.func('bool __stdcall IsWindow(void* hWnd)'),
    IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(void* hWnd)'),
    GetParent: user32.func('void* __stdcall GetParent(void* hWnd)'),
    SetParent: user32.func('void* __stdcall SetParent(void* hWndChild, void* hWndNewParent)'),
    GetWindowLongPtrW: user32.func('intptr_t __stdcall GetWindowLongPtrW(void* hWnd, int nIndex)'),
    SetWindowLongPtrW: user32.func('intptr_t __stdcall SetWindowLongPtrW(void* hWnd, int nIndex, intptr_t dwNewLong)'),
    SetWindowPos: user32.func('bool __stdcall SetWindowPos(void* hWnd, void* hWndInsertAfter, int X, int Y, int cx, int cy, unsigned int uFlags)'),
    ShowWindow: user32.func('bool __stdcall ShowWindow(void* hWnd, int nCmdShow)'),
    GetWindowThreadProcessId: user32.func('unsigned long __stdcall GetWindowThreadProcessId(void* hWnd, _Out_ unsigned long* pid)'),
    GetWindowRect: user32.func('bool __stdcall GetWindowRect(void* hWnd, _Out_ int* rect)'),
    GetClientRect: user32.func('bool __stdcall GetClientRect(void* hWnd, _Out_ int* rect)'),
    GetWindowTextW: user32.func('int __stdcall GetWindowTextW(void* hWnd, _Out_ uint16_t* buf, int max)'),
    GetForegroundWindow: user32.func('void* __stdcall GetForegroundWindow()'),
    IsChild: user32.func('bool __stdcall IsChild(void* hWndParent, void* hWnd)'),
    EnumWindows: user32.func('bool __stdcall EnumWindows(EnumWindowsProc* cb, intptr_t lParam)'),
    EnumWindowsProc: proto,
    EnumWindowsPtr: koffi.pointer(proto)
  };
  return api;
}

/**
 * HWND jendela utama milik sebuah proses, atau null.
 *
 * Satu proses bisa punya beberapa jendela puncak: winit membuat jendela bantu kecil
 * ("Winit Thread Event Target") selain jendela aplikasi yang sebenarnya. Maka kandidat
 * dipilih yang berjudul dan paling luas, bukan yang pertama ditemukan.
 */
function findByPid(pid) {
  const f = load();
  if (!f || !pid) return null;
  const found = [];
  const cb = f.koffi.register((hwnd) => {
    const pidOut = [0];
    f.GetWindowThreadProcessId(hwnd, pidOut);
    if (pidOut[0] !== pid) return true;                 // lanjut ke jendela berikutnya
    // GetParent() mengembalikan owner window pada jendela Qt top-level, jadi cek WS_CHILD langsung.
    const style = Number(f.GetWindowLongPtrW(hwnd, GWL_STYLE)) >>> 0;
    if ((style & WS_CHILD) !== 0) return true;           // bukan jendela puncak
    if (!f.IsWindowVisible(hwnd)) return true;
    const rect = [0, 0, 0, 0];
    f.GetWindowRect(hwnd, rect);
    const w = rect[2] - rect[0];
    const h = rect[3] - rect[1];
    if (w < 120 || h < 120) return true;                // jendela bantu, bukan aplikasinya
    const buf = new Uint16Array(256);
    const n = f.GetWindowTextW(hwnd, buf, 256);
    found.push({ hwnd, area: w * h, titled: n > 0 });
    return true;
  }, f.EnumWindowsPtr);
  try {
    f.EnumWindows(cb, 0);
  } finally {
    f.koffi.unregister(cb);
  }
  found.sort((a, b) => (b.titled - a.titled) || (b.area - a.area));
  debug('kandidat jendela', found.map((c) => ({ hwnd: String(c.hwnd), area: c.area, titled: c.titled })));
  return found[0]?.hwnd || null;
}

function isWindow(hwnd) {
  const f = load();
  if (!f || !hwnd) return false;
  try { return f.IsWindow(hwnd); } catch { return false; }
}

/** Ukuran area klien jendela dalam piksel fisik { w, h }, atau null. */
function clientRect(hwnd) {
  const f = load();
  if (!f || !hwnd) return null;
  try {
    const rect = [0, 0, 0, 0];
    if (!f.GetClientRect(hwnd, rect)) return null;
    return { w: rect[2] - rect[0], h: rect[3] - rect[1] };
  } catch {
    return null;
  }
}

/** Jadikan jendela anak dari `parent` dan tempatkan di kotak `rect` (piksel). */
function attach(hwnd, parent, rect, { show = true } = {}) {
  const f = load();
  if (!f || !hwnd || !parent) return false;
  try {
    const parentStyle = Number(f.GetWindowLongPtrW(parent, GWL_STYLE)) >>> 0;
    if ((parentStyle & WS_CLIPCHILDREN) === 0) {
      f.SetWindowLongPtrW(parent, GWL_STYLE, BigInt((parentStyle | WS_CLIPCHILDREN) >>> 0));
    }
    const style = Number(f.GetWindowLongPtrW(hwnd, GWL_STYLE)) >>> 0;
    const exStyle = Number(f.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) >>> 0;
    debug('attach', { hwnd: String(hwnd), parent: String(parent), style: style.toString(16), exStyle: exStyle.toString(16), rect, show });
    f.SetWindowLongPtrW(hwnd, GWL_STYLE, BigInt(childStyle(style)));
    f.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, BigInt(childExStyle(exStyle)));
    const prev = f.SetParent(hwnd, parent);
    f.SetWindowPos(hwnd, null, rect.x, rect.y, rect.w, rect.h,
      SWP_NOACTIVATE | SWP_FRAMECHANGED | (show ? SWP_SHOWWINDOW : SWP_HIDEWINDOW));
    if (!show) f.ShowWindow(hwnd, SW_HIDE);
    debug('attached, previous parent', String(prev));
    return true;
  } catch (err) {
    debug('attach gagal:', err.message);
    return false;
  }
}

/** Ikuti ukuran area konten Ruangin. */
function place(hwnd, rect, { show = true } = {}) {
  const f = load();
  if (!f || !hwnd) return false;
  try {
    const flags = show
      ? (SWP_NOACTIVATE | SWP_SHOWWINDOW)
      : (SWP_NOZORDER | SWP_NOACTIVATE);
    f.SetWindowPos(hwnd, null, rect.x, rect.y, rect.w, rect.h, flags);
    if (show) f.ShowWindow(hwnd, SW_SHOWNA);
    return true;
  } catch {
    return false;
  }
}

function hide(hwnd) {
  const f = load();
  if (!f || !hwnd) return false;
  try { f.ShowWindow(hwnd, SW_HIDE); return true; } catch { return false; }
}

/** Lepas dari jendela Ruangin dan sembunyikan (agar tidak menutupi jendela lain). */
function detach(hwnd) {
  const f = load();
  if (!f || !hwnd) return false;
  try {
    f.SetParent(hwnd, null);
    f.ShowWindow(hwnd, SW_HIDE);
    return true;
  } catch {
    return false;
  }
}

/** Apakah jendela itu (atau salah satu anaknya) yang sedang menerima fokus keyboard. */
function ownsForeground(hwnd) {
  const f = load();
  if (!f || !hwnd) return false;
  try {
    const fore = f.GetForegroundWindow();
    if (!fore) return false;
    return fore === hwnd || f.IsChild(hwnd, fore);
  } catch {
    return false;
  }
}

/** HWND yang sedang menerima fokus keyboard (0 bila tidak ada). */
function foregroundHwnd() {
  const f = load();
  if (!f) return null;
  try { return f.GetForegroundWindow(); } catch { return null; }
}

/** Pemakaian RAM proses (MB, private bytes), atau null bila tidak bisa dibaca. */
function processMemoryMb(pid) {
  const f = load();
  if (!f || !pid) return null;
  const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  let handle = null;
  try {
    handle = f.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (!handle) return null;
    const c = { cb: f.memorySize };
    if (!f.GetProcessMemoryInfo(handle, c, f.memorySize)) return null;
    return Number(c.WorkingSetSize) / 1048576;
  } catch {
    return null;
  } finally {
    if (handle) {
      try { f.CloseHandle(handle); } catch { /* proses sudah hilang */ }
    }
  }
}

/** Pangkas working set RAM proses native (mis. Telegram saat tidak aktif/tersembunyi). */
function trimWorkingSet(pid) {
  const f = load();
  if (!f || !pid) return false;
  const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const PROCESS_SET_QUOTA = 0x0100;
  let handle = null;
  try {
    handle = f.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA, 0, pid);
    if (!handle) return false;
    return !!f.EmptyWorkingSet(handle);
  } catch {
    return false;
  } finally {
    if (handle) {
      try { f.CloseHandle(handle); } catch { /* proses sudah hilang */ }
    }
  }
}

module.exports = {
  available: () => !!load(),
  childStyle,
  childExStyle,
  clientRect,
  findByPid,
  isWindow,
  ownsForeground,
  foregroundHwnd,
  processMemoryMb,
  trimWorkingSet,
  attach,
  place,
  hide,
  detach
};
