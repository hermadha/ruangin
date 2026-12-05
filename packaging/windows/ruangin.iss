; Installer Windows Ruangin, dibangun dari exe rilis dengan Inno Setup 6.3 atau lebih baru:
;
;   iscc /DVersion=1.0.0 /DArch=x86_64 /DBinary=...\ruangin.exe ^
;        /DOutputDir=dist packaging\windows\ruangin.iss
;
; Dipasang per pengguna di %LOCALAPPDATA%\Programs\Ruangin tanpa hak administrator.
; Pembaruan otomatis (fastframe-update) menjalankan installer ini dengan /VERYSILENT
; dan mengenali pemasangannya lewat ruangin-installer.txt.
;
; Pindah dari Ruangin Electron (0.x): bila uninstaller Ruangin lama ditemukan, installer
; ini menutupnya, menjalankan uninstaller-nya sampai selesai, menghapus data Electron di
; %APPDATA%\Ruangin, lalu membuka Ruangin baru. Data WhatsApp (folder ZapFast) tidak
; disentuh di sini; Ruangin mengadopsinya saat pertama kali dibuka.

#ifndef Version
  #error Version must be defined on the ISCC command line
#endif
#ifndef Arch
  #error Arch must be defined on the ISCC command line (x86_64 or aarch64)
#endif
#ifndef NumericVersion
  #define NumericVersion Version
#endif
#ifndef Binary
  #error Binary must be defined on the ISCC command line
#endif
#ifndef OutputDir
  #error OutputDir must be defined on the ISCC command line
#endif
#if Arch == "aarch64"
  #define InnoArch "arm64"
#else
  #define InnoArch "x64compatible"
#endif

#define AppName "Ruangin"
#define AppExeName "ruangin.exe"

[Setup]
; Jangan pernah diubah: dari sinilah Windows membedakan pembaruan dari program baru.
AppId={{A28CBC2A-7FEA-4D95-A8EA-10F3260DF57C}
AppName={#AppName}
AppVersion={#Version}
AppVerName={#AppName} {#Version}
AppPublisher=Ruangin
AppCopyright=Ruangin, berbasis ZapFast © 2026 Carmine Paolino (MIT)
AppPublisherURL=https://github.com/hermadha/ruangin
AppSupportURL=https://github.com/hermadha/ruangin/issues
AppUpdatesURL=https://github.com/hermadha/ruangin/releases
DefaultDirName={localappdata}\Programs\{#AppName}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed={#InnoArch}
ArchitecturesInstallIn64BitMode={#InnoArch}
MinVersion=10.0
LicenseFile=..\..\LICENSE
OutputDir={#OutputDir}
OutputBaseFilename=ruangin-v{#Version}-{#Arch}-pc-windows-msvc-setup
SetupIconFile=ruangin.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
UninstallDisplayIcon={app}\{#AppExeName}
UninstallDisplayName={#AppName}
VersionInfoVersion={#NumericVersion}.0
ShowLanguageDialog=no

[Languages]
; Inno Setup tidak membawa terjemahan Indonesia resmi; installer biasanya berjalan senyap.
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#Binary}"; DestDir: "{app}"; DestName: "{#AppExeName}"; Flags: ignoreversion
Source: "..\..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\THIRD-PARTY-NOTICES.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "ruangin-installer.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExeName}"; AppUserModelID: "id.ruangin.app"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; Tasks: desktopicon; AppUserModelID: "id.ruangin.app"

[Run]
Filename: "{app}\{#AppExeName}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent
; Pindahan dari Ruangin Electron berjalan senyap, jadi Ruangin baru dibuka di sini.
Filename: "{app}\{#AppExeName}"; Flags: nowait; Check: MovedFromElectron

[Code]
const
  UninstallRoot = 'Software\Microsoft\Windows\CurrentVersion\Uninstall';

var
  Moved: Boolean;

function MovedFromElectron: Boolean;
begin
  Result := Moved;
end;

{ Path exe di awal UninstallString: "C:\...\Uninstall Ruangin.exe" /currentuser }
function ExeOf(Command: String): String;
var
  Rest: String;
begin
  Result := '';
  if Copy(Command, 1, 1) = '"' then
  begin
    Rest := Copy(Command, 2, Length(Command));
    if Pos('"', Rest) > 0 then
      Result := Copy(Rest, 1, Pos('"', Rest) - 1);
  end;
end;

{ Uninstaller Ruangin Electron (electron-builder, per pengguna). Bukan entri Inno
  milik installer ini, yang namanya berakhiran _is1. }
function FindElectronRuangin(var Key, Uninstaller, Location: String): Boolean;
var
  Names: TArrayOfString;
  I: Integer;
  Display, Command: String;
begin
  Result := False;
  if not RegGetSubkeyNames(HKCU, UninstallRoot, Names) then
    Exit;
  for I := 0 to GetArrayLength(Names) - 1 do
  begin
    if Pos('_is1', Names[I]) > 0 then
      Continue;
    if not RegQueryStringValue(HKCU, UninstallRoot + '\' + Names[I], 'DisplayName', Display) then
      Continue;
    if (CompareText(Display, 'Ruangin') <> 0) and (CompareText(Copy(Display, 1, 8), 'Ruangin ') <> 0) then
      Continue;
    if not RegQueryStringValue(HKCU, UninstallRoot + '\' + Names[I], 'UninstallString', Command) then
      Continue;
    Uninstaller := ExeOf(Command);
    if (Uninstaller = '') or (CompareText(ExtractFileName(Uninstaller), 'Uninstall Ruangin.exe') <> 0) then
      Continue;
    if not RegQueryStringValue(HKCU, UninstallRoot + '\' + Names[I], 'InstallLocation', Location) then
      Location := ExtractFileDir(Uninstaller);
    Key := Names[I];
    Result := True;
    Exit;
  end;
end;

{ Sebelum berkas disalin: tutup dan hapus Ruangin Electron. Uninstaller NSIS biasanya
  menyalin dirinya ke folder sementara lalu langsung selesai; _?= membuatnya berjalan di
  tempat sehingga installer ini menunggu sampai benar-benar selesai. Ruangin lama dan
  Ruangin baru memakai folder yang sama (%LOCALAPPDATA%\Programs\Ruangin). }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Key, Uninstaller, Location: String;
  Code: Integer;
begin
  Result := '';
  if not FindElectronRuangin(Key, Uninstaller, Location) then
    Exit;
  Log('Ruangin Electron ditemukan: ' + Uninstaller);
  { Pohon proses Ruangin.exe Electron, termasuk zapfast.exe yang dijalankannya, supaya
    data WhatsApp tidak terkunci saat Ruangin baru mengadopsinya. }
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /IM Ruangin.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Sleep(1000);
  if FileExists(Uninstaller) then
    Exec(Uninstaller, '/currentuser /S _?=' + RemoveBackslashUnlessRoot(Location), '', SW_HIDE, ewWaitUntilTerminated, Code);
  DeleteFile(Uninstaller);
  RegDeleteKeyIncludingSubkeys(HKCU, UninstallRoot + '\' + Key);
  { Data Electron lama: cache web, salinan zapfast.exe, dan data Telegram. }
  DelTree(ExpandConstant('{userappdata}\Ruangin'), True, True, True);
  Moved := True;
end;
