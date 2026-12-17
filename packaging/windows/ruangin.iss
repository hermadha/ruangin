; Installer Windows Ruangin Lite, dibangun dari exe rilis dengan Inno Setup 6.3 atau lebih baru:
;
;   iscc /DVersion=1.0.0 /DArch=x86_64 /DBinary=...\ruangin-lite.exe ^
;        /DOutputDir=dist packaging\windows\ruangin.iss
;
; Dipasang per pengguna di %LOCALAPPDATA%\Programs\Ruangin Lite tanpa hak administrator,
; sehingga dapat terpasang berdampingan dengan Ruangin (Reguler).
; Pembaruan otomatis (fastframe-update) menjalankan installer ini dengan /VERYSILENT
; dan mengenali pemasangannya lewat ruangin-lite-installer.txt.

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

#define AppName "Ruangin Lite"
#define AppExeName "ruangin-lite.exe"

[Setup]
; Jangan pernah diubah: dari sinilah Windows membedakan pembaruan dari program baru.
AppId={{B7F4E291-6C3D-4A85-9E12-8D5F104C2B6E}
AppName={#AppName}
AppVersion={#Version}
AppVerName={#AppName} {#Version}
AppPublisher=Ruangin
AppCopyright=© 2026 Ruangin
AppPublisherURL=https://github.com/hermadha/ruangin-releases
AppSupportURL=https://github.com/hermadha/ruangin-releases
AppUpdatesURL=https://github.com/hermadha/ruangin-releases/releases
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
OutputBaseFilename=ruangin-lite-v{#Version}-{#Arch}-pc-windows-msvc-setup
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
Source: "ruangin-lite-installer.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\{#AppExeName}"; AppUserModelID: "id.ruangin.lite"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; Tasks: desktopicon; AppUserModelID: "id.ruangin.lite"

[Run]
Filename: "{app}\{#AppExeName}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent
