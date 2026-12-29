; SMBM LAB MANAGER — Production Admin Server Installer (Inno Setup 6)
; Produces installers\output\SMBM-Lab-Admin-Setup.exe
;
; Wizard pages:
;   1. Welcome
;   2. Installation Location
;   3. Network & Security (auto-detected LAN IP, configurable port, firewall & cert trust options)
;   4. Existing Data Migration (optional read-only copy of existing SQLite DB & TLS certs)
;   5. Ready -> Install -> Finish (desktop shortcut + open HTTPS dashboard)

#define AppName "SMBM Lab Manager Admin Server"
#define AppVersion "1.4.1"
#define AppPublisher "DNU SMBM National Public School"
#define ServiceName "SMBMLabAdminService"
#define DefaultPort "8443"

[Setup]
AppId={{4C91D7E3-82A5-4F19-B3C6-7E2D9A5F1042}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\SMBM Lab Admin
DefaultGroupName=SMBM Lab Manager Admin
DisableWelcomePage=no
DisableDirPage=no
DisableProgramGroupPage=yes
DisableReadyPage=no
DisableFinishedPage=no
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=output
OutputBaseFilename=SMBM-Lab-Admin-Setup
Compression=lzma2/fast
SolidCompression=no
WizardStyle=modern
SetupLogging=yes
UninstallDisplayName=SMBM Lab Manager Admin Server
UninstallDisplayIcon={app}\runtime\node.exe
CloseApplications=yes
RestartApplications=no
UsedUserAreasWarning=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
WelcomeLabel2=This wizard installs the standalone SMBM Lab Manager Admin Server with its bundled Node.js runtime, production web dashboard, and automatic Windows Service.%n%n• Starts automatically before Windows user login with crash recovery.%n• No manual npm, Vite, or Antigravity required for daily use.%n• Existing SQLite databases, TLS certificates, accounts, permissions, and enrolled devices are PRESERVED during upgrades, repair, and uninstall.

[Files]
; Bundled Node.js runtime (v24+ with native node:sqlite and Argon2id)
Source: "stage-admin\runtime\node.exe"; DestDir: "{app}\runtime"; Flags: ignoreversion

; Admin Windows Service supervisor & dedicated Admin Server Auto-Updater
Source: "output\SMBM-Lab-Admin-Service.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "output\SMBM-Lab-Admin-Updater.exe"; DestDir: "{app}"; Flags: ignoreversion

; Pure Node.js HTTPS backend
Source: "stage-admin\app\backend\*"; DestDir: "{app}\app\backend"; Flags: ignoreversion recursesubdirs createallsubdirs

; Production-built React frontend (served over HTTPS on the configured port)
Source: "stage-admin\app\admin-dashboard\dist\*"; DestDir: "{app}\app\admin-dashboard\dist"; Flags: ignoreversion recursesubdirs createallsubdirs

; Bundled student client installers (for offline downloads & bulk enrollment)
Source: "stage-admin\app\client-installers\*"; DestDir: "{app}\app\client-installers"; Flags: ignoreversion recursesubdirs createallsubdirs

; PowerShell management & trust scripts
Source: "scripts\setup-admin-service.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "scripts\uninstall-admin-service.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "scripts\trust-certificate.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion

; Documentation
Source: "..\documentation\PRODUCTION_ADMIN_DEPLOYMENT_GUIDE.md"; DestDir: "{app}\docs"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\SMBM Lab Manager Admin\Open Admin Dashboard"; Filename: "{code:GetDashboardUrl}"
Name: "{autoprograms}\SMBM Lab Manager Admin\Service Logs Folder"; Filename: "{commonappdata}\SMBM Lab Admin\logs"
Name: "{autoprograms}\SMBM Lab Manager Admin\Trust Server Certificate (PowerShell)"; Filename: "powershell.exe"; Parameters: "-ExecutionPolicy Bypass -File ""{app}\scripts\trust-certificate.ps1"""
Name: "{autoprograms}\SMBM Lab Manager Admin\Deployment Guide"; Filename: "{app}\docs\PRODUCTION_ADMIN_DEPLOYMENT_GUIDE.md"

[Run]
Filename: "{code:GetDashboardUrl}"; Description: "Open SMBM Lab Manager Admin Dashboard in browser"; Flags: shellexec postinstall nowait skipifsilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\uninstall-admin-service.ps1"" -Port {code:GetConfiguredPort}"; RunOnceId: "StopRemoveAdminSvc"; Flags: runhidden waituntilterminated

[Code]
var
  NetPage: TInputQueryWizardPage;
  OptPage: TInputOptionWizardPage;
  MigratePage: TInputDirWizardPage;
  DetectedIp: String;
  UpgradeMode: Boolean;

function DetectPrimaryLanIp(): String;
var
  TmpFile: String;
  ResultCode: Integer;
  RawAnsi: AnsiString;
begin
  Result := '127.0.0.1';
  TmpFile := ExpandConstant('{tmp}\smbm-lan-ip.txt');
  if Exec('powershell.exe',
    '-NoProfile -Command "$ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike ''127.*'' -and $_.IPAddress -notlike ''169.254.*'' -and $_.PrefixOrigin -ne ''WellKnown'' } | Select-Object -First 1 -ExpandProperty IPAddress); if (-not $ip) { $ip = ''127.0.0.1'' }; Set-Content -Path ''' + TmpFile + ''' -Value $ip -NoNewline -Encoding ASCII"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    if (ResultCode = 0) and LoadStringFromFile(TmpFile, RawAnsi) then
    begin
      Result := Trim(String(RawAnsi));
      if Result = '' then Result := '127.0.0.1';
    end;
  end;
  DeleteFile(TmpFile);
end;

function InitializeSetup(): Boolean;
var
  ExistingCfg: String;
begin
  Result := True;
  ExistingCfg := ExpandConstant('{commonappdata}\SMBM Lab Admin\config\service-config.json');
  UpgradeMode := FileExists(ExistingCfg);
  DetectedIp := DetectPrimaryLanIp();
  Log('Auto-detected LAN IP: ' + DetectedIp);
  if UpgradeMode then
    Log('Existing SMBM Lab Admin installation detected — Repair/Upgrade mode will preserve all data in ProgramData.');
end;

procedure InitializeWizard();
var
  SubDesc: String;
begin
  if UpgradeMode then
    SubDesc := 'An existing installation was detected. All SQLite data, certificates, accounts, and enrolled devices in C:\ProgramData\SMBM Lab Admin will be preserved.'
  else
    SubDesc := 'Detected this Admin PC''s primary LAN IPv4 address automatically. Adjust the IP or port only if required for your school network.';

  NetPage := CreateInputQueryPage(wpSelectDir, 'Network & Port Configuration', 'Configure the HTTPS Admin Server address and port', SubDesc);
  NetPage.Add('Server LAN IPv4 Address (auto-detected):', False);
  NetPage.Add('HTTPS Server Port (default 8443):', False);
  NetPage.Values[0] := DetectedIp;
  NetPage.Values[1] := '{#DefaultPort}';

  OptPage := CreateInputOptionPage(NetPage.ID, 'Security & Access Options', 'Windows Firewall and TLS certificate trust', 'Select optional configuration steps for this Admin PC (recommended for fresh installations).', False, False);
  OptPage.Add('Create Windows Firewall inbound rule for this port (Private/Domain profile)');
  OptPage.Add('Trust the server public certificate in Windows LocalMachine\Root store on this PC');
  OptPage.Values[0] := True;
  OptPage.Values[1] := True;

  MigratePage := CreateInputDirPage(OptPage.ID, 'Existing Data Migration (Optional)', 'Import an existing database and TLS certificates', 'To migrate from an existing SMBM Lab Manager folder (read-only copy; source folder is NEVER modified), select that folder below. Leave blank for a fresh install or upgrade/repair.', False, '');
  MigratePage.Add('Existing SMBM Lab Manager folder (optional — leave blank if fresh):');
  MigratePage.Values[0] := '';
end;

function TrimTrailingBackslash(const S: String): String;
begin
  Result := Trim(S);
  while (Length(Result) > 0) and (Result[Length(Result)] = '\') do
    Delete(Result, Length(Result), 1);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  PortNum: Integer;
begin
  Result := True;
  if CurPageID = NetPage.ID then
  begin
    if Trim(NetPage.Values[0]) = '' then
    begin
      MsgBox('Please enter a valid IPv4 address for the Admin Server.', mbError, MB_OK);
      Result := False;
      Exit;
    end;
    PortNum := StrToIntDef(Trim(NetPage.Values[1]), 0);
    if (PortNum < 1024) or (PortNum > 65535) then
    begin
      MsgBox('Server port must be a number between 1024 and 65535 (recommended: 8443).', mbError, MB_OK);
      Result := False;
      Exit;
    end;
  end;
  if CurPageID = MigratePage.ID then
  begin
    if Trim(MigratePage.Values[0]) <> '' then
    begin
      if (Length(Trim(MigratePage.Values[0])) <= 3) and (Copy(Trim(MigratePage.Values[0]), 2, 1) = ':') then
      begin
        MsgBox('Please select the SMBM Lab Manager project folder (for example, H:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager), not a bare drive letter like G:\.', mbError, MB_OK);
        Result := False;
        Exit;
      end;
      if not DirExists(TrimTrailingBackslash(MigratePage.Values[0])) then
      begin
        MsgBox('Selected migration folder does not exist. Clear the field for a fresh install or pick the existing folder.', mbError, MB_OK);
        Result := False;
        Exit;
      end;
    end;
  end;
end;

function GetConfiguredLanIp(Param: String): String;
begin
  if (NetPage <> nil) and (Trim(NetPage.Values[0]) <> '') then
    Result := Trim(NetPage.Values[0])
  else
    Result := DetectedIp;
end;

function GetConfiguredPort(Param: String): String;
begin
  if (NetPage <> nil) and (Trim(NetPage.Values[1]) <> '') then
    Result := Trim(NetPage.Values[1])
  else
    Result := '{#DefaultPort}';
end;

function GetExtraSetupFlags(Param: String): String;
var
  Flags: String;
  MigDir: String;
begin
  Flags := '';
  if (OptPage <> nil) and OptPage.Values[0] then
    Flags := Flags + ' -CreateFirewallRule';
  if (OptPage <> nil) and OptPage.Values[1] then
    Flags := Flags + ' -TrustCertLocally';
  if MigratePage <> nil then
  begin
    MigDir := TrimTrailingBackslash(MigratePage.Values[0]);
    if MigDir <> '' then
      Flags := Flags + ' -MigrateFromDir "' + MigDir + '"';
  end;
  Result := Flags;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  // Stop existing service and its bundled node.exe before overwriting files during upgrade
  Exec('powershell.exe',
    '-NoProfile -ExecutionPolicy Bypass -Command "Stop-Service -Name ''{#ServiceName}'' -Force -ErrorAction SilentlyContinue; Get-Process -Name ''node'' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ''*' + ExpandConstant('{app}') + '*'' } | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 800"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  PsArgs, MigDir: String;
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    PsArgs := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\scripts\setup-admin-service.ps1') + '"'
      + ' -InstallDir "' + TrimTrailingBackslash(ExpandConstant('{app}')) + '"'
      + ' -LanIp "' + GetConfiguredLanIp('') + '"'
      + ' -Port ' + GetConfiguredPort('');
    if (OptPage <> nil) and OptPage.Values[0] then
      PsArgs := PsArgs + ' -CreateFirewallRule';
    if (OptPage <> nil) and OptPage.Values[1] then
      PsArgs := PsArgs + ' -TrustCertLocally';
    if MigratePage <> nil then
    begin
      MigDir := TrimTrailingBackslash(MigratePage.Values[0]);
      if MigDir <> '' then
        PsArgs := PsArgs + ' -MigrateFromDir "' + MigDir + '"';
    end;

    Log('Running setup-admin-service.ps1 with: ' + PsArgs);
    if not Exec('powershell.exe', PsArgs, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
    begin
      Log('ERROR: setup-admin-service.ps1 failed with exit code ' + IntToStr(ResultCode));
      MsgBox(
        'Admin Windows Service configuration failed (exit code ' + IntToStr(ResultCode) + ').' + #13#10 +
        'Check C:\ProgramData\SMBM Lab Admin\logs\setup-service.log for details.',
        mbCriticalError,
        MB_OK
      );
      Abort;
    end;
  end;
end;

function GetDashboardUrl(Param: String): String;
begin
  Result := 'https://' + GetConfiguredLanIp('') + ':' + GetConfiguredPort('') + '/';
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
var
  S: String;
begin
  S := '';
  if UpgradeMode then
    S := S + 'Mode: Repair / Upgrade (existing ProgramData preserved)' + NewLine + NewLine
  else
    S := S + 'Mode: Fresh Production Installation' + NewLine + NewLine;
  S := S + MemoDirInfo + NewLine + NewLine;
  S := S + 'Admin Server URL: ' + GetDashboardUrl('') + NewLine;
  S := S + 'Windows Service: {#ServiceName} (Auto-Start + Crash Recovery)' + NewLine;
  S := S + 'Persistent Data: C:\ProgramData\SMBM Lab Admin\' + NewLine;
  if (MigratePage <> nil) and (Trim(MigratePage.Values[0]) <> '') then
    S := S + 'Migrate Data From: ' + Trim(MigratePage.Values[0]) + ' (read-only copy)' + NewLine;
  Result := S;
end;
