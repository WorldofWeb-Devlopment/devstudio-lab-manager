; SMBM LAB MANAGER — Inno Setup 6 Installer Script
; Produces installers\output\SMBM-Lab-Setup.exe
;
; Wizard pages (5 steps):
;   1. Welcome
;   2. Installation Location
;   3. Server Address and Enrollment
;   4. Install (Ready + Installing with rollback)
;   5. Finish

#define AppName "SMBM Lab Client"
#define AppVersion "1.4.1"
#define AppPublisher "DNU SMBM National Public School"
#define ServiceName "SMBMLabClientService"
#define DefaultServerUrl "https://192.168.0.226:8443"

[Setup]
AppId={{8F64A9E2-5C31-4B87-9A1D-2B4C6D8E0F10}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\SMBM Lab Client
DefaultGroupName=SMBM Lab Manager
DisableWelcomePage=no
DisableDirPage=no
DisableProgramGroupPage=yes
DisableReadyPage=no
DisableFinishedPage=no
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=output
OutputBaseFilename=SMBM-Lab-Setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes
UninstallDisplayName=SMBM Lab Manager Client
UninstallDisplayIcon={app}\SMBM-Lab-Tray.exe
CloseApplications=yes
RestartApplications=no
UsedUserAreasWarning=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
WelcomeLabel2=This wizard installs SMBM Lab Client, the authorized background Windows Service, and the visible system tray status monitor on this workstation.%n%n• Live Windows local account provisioning remains DISABLED (Dry-Run Safe Mode) by default.%n• Existing approved enrollments are automatically preserved during upgrades.%n• Existing student accounts and files are never deleted.

[Files]
Source: "output\SMBM-Lab-Client.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "output\SMBM-Lab-Service.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "output\SMBM-Lab-Tray.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "output\SMBM-Lab-Updater.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "assets\school-wallpaper.jpg"; DestDir: "{app}"; Flags: ignoreversion
Source: "scripts\setup-service.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "scripts\uninstall-service.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\windows-client\set-live-provisioning.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion
Source: "..\documentation\WINDOWS_SERVICE_AND_UPGRADE_GUIDE.md"; DestDir: "{app}\docs"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\SMBM Lab Manager\SMBM Lab Status (Tray)"; Filename: "{app}\SMBM-Lab-Tray.exe"
Name: "{autoprograms}\SMBM Lab Manager\SMBM Lab Enrollment Client"; Filename: "{app}\SMBM-Lab-Client.exe"

[Run]
Filename: "{app}\SMBM-Lab-Tray.exe"; Description: "Launch SMBM Lab Manager system tray monitor"; Flags: nowait postinstall runasoriginaluser skipifsilent

[Code]
var
  ServerPage: TInputQueryWizardPage;
  UpgradeDetected: Boolean;
  BulkConfigDetected: Boolean;
  BulkServerUrl: String;
  BulkCertPin: String;
  BulkBatchId: String;
  BulkBatchToken: String;
  BulkBatchName: String;
  PilotConfigPath: String;
  ConfigRollbackFailed: Boolean;

function ExtractJsonString(const Json, Key: String): String;
var
  Marker, Rest: String;
  P, Q: Integer;
begin
  Result := '';
  Marker := '"' + Key + '"';
  P := Pos(Marker, Json);
  if P = 0 then Exit;
  Rest := Copy(Json, P + Length(Marker), Length(Json));
  P := Pos(':', Rest);
  if P = 0 then Exit;
  Rest := Copy(Rest, P + 1, Length(Rest));
  P := Pos('"', Rest);
  if P = 0 then Exit;
  Rest := Copy(Rest, P + 1, Length(Rest));
  Q := Pos('"', Rest);
  if Q = 0 then Exit;
  Result := Copy(Rest, 1, Q - 1);
end;

function HasDotNet462OrLater(): Boolean;
var
  Release: Cardinal;
begin
  Result := RegQueryDWordValue(HKLM, 'SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full', 'Release', Release) and (Release >= 394802);
end;

function InitializeSetup(): Boolean;
var
  MachineCfg, BulkCfgPath: String;
  BulkRawAnsi: AnsiString;
  BulkRaw: String;
begin
  Result := True;
  BulkConfigDetected := False;
  if not HasDotNet462OrLater() then
  begin
    MsgBox('Microsoft .NET Framework 4.6.2 or later is required (included with Windows 10/11). Setup cannot continue.', mbCriticalError, MB_OK);
    Result := False;
    Exit;
  end;

  MachineCfg := ExpandConstant('{commonappdata}\SMBM Lab Manager\device-config.json');
  PilotConfigPath := ExpandConstant('{localappdata}\SMBM Lab Manager\device-config.json');
  UpgradeDetected := FileExists(MachineCfg) or FileExists(PilotConfigPath);
  if UpgradeDetected then
    Log('Existing SMBM Lab enrollment detected; setup will preserve it if Enrollment Code is left blank.');

  BulkCfgPath := ExpandConstant('{src}\deployment-config.json');
  if FileExists(BulkCfgPath) and LoadStringFromFile(BulkCfgPath, BulkRawAnsi) then
  begin
    BulkRaw := String(BulkRawAnsi);
    BulkServerUrl := ExtractJsonString(BulkRaw, 'serverUrl');
    BulkCertPin := ExtractJsonString(BulkRaw, 'certFingerprintSha256');
    BulkBatchId := ExtractJsonString(BulkRaw, 'batchId');
    BulkBatchToken := ExtractJsonString(BulkRaw, 'batchToken');
    BulkBatchName := ExtractJsonString(BulkRaw, 'batchName');
    if (BulkServerUrl <> '') and (BulkBatchId <> '') and (BulkBatchToken <> '') then
    begin
      BulkConfigDetected := True;
      Log('Preconfigured bulk deployment package detected (batch=' + BulkBatchId + '). Using simplified 3-step wizard.');
    end;
  end;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if BulkConfigDetected then
  begin
    // Simplified 3-step bulk wizard: Welcome -> Install -> Finish
    if (PageID = wpSelectDir) or (PageID = ServerPage.ID) or (PageID = wpReady) then
      Result := True;
  end;
end;

procedure InitializeWizard();
var
  Subtitle: String;
begin
  if UpgradeDetected then
    Subtitle := 'Existing approved enrollment detected. Leave Enrollment Code blank to preserve it safely during upgrade.'
  else
    Subtitle := 'Enter the HTTPS Admin Server address, certificate SHA-256 pin, and optional single-use enrollment code. TLS verification is always enforced.';

  ServerPage := CreateInputQueryPage(
    wpSelectDir,
    'Server Address and Enrollment',
    'Configure encrypted LAN connectivity for SMBM Lab Client.',
    Subtitle
  );

  ServerPage.Add('Server Address (HTTPS):', False);
  ServerPage.Add('Computer Name:', False);
  ServerPage.Add('Server Certificate SHA-256 Pin (for LAN HTTPS cert):', False);
  ServerPage.Add('One-time Enrollment Code (leave blank on upgrade or to enroll later):', False);

  ServerPage.Values[0] := '{#DefaultServerUrl}';
  ServerPage.Values[1] := ExpandConstant('{computername}');
  ServerPage.Values[2] := '';
  ServerPage.Values[3] := '';
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  SrvUrl: String;
begin
  Result := True;
  if CurPageID = ServerPage.ID then
  begin
    SrvUrl := Trim(ServerPage.Values[0]);
    if (SrvUrl <> '') and (Pos('https://', Lowercase(SrvUrl)) <> 1) then
    begin
      MsgBox('Server Address must use HTTPS (e.g., https://192.168.0.226:8443). Unencrypted HTTP is disabled for security.', mbError, MB_OK);
      Result := False;
    end
    else if (Trim(ServerPage.Values[3]) <> '') and (Trim(SrvUrl) = '') then
    begin
      MsgBox('Enter the HTTPS Server Address when providing a one-time enrollment code.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  // Cleanly stop running tray & service before replacing executables (preserves enrollment)
  Exec('taskkill.exe', '/F /IM SMBM-Lab-Tray.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('taskkill.exe', '/F /IM SMBM-Lab-Client.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('sc.exe', 'stop {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(1000);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  PsArgs: String;
  ResultCode: Integer;
  SrvUrl, CompName, CertPin, EnrCode, CodeTmpFile: String;
begin
  if CurStep = ssPostInstall then
  begin
    ConfigRollbackFailed := False;
    if BulkConfigDetected and (not UpgradeDetected) then
    begin
      SrvUrl := BulkServerUrl;
      CompName := ExpandConstant('{computername}');
      CertPin := BulkCertPin;
      EnrCode := '';
    end
    else
    begin
      SrvUrl := Trim(ServerPage.Values[0]);
      CompName := Trim(ServerPage.Values[1]);
      CertPin := Trim(ServerPage.Values[2]);
      EnrCode := Trim(ServerPage.Values[3]);
    end;
    CodeTmpFile := '';

    PsArgs := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\scripts\setup-service.ps1') + '"'
      + ' -InstallDir "' + ExpandConstant('{app}') + '"'
      + ' -ServerUrl "' + SrvUrl + '"'
      + ' -ComputerName "' + CompName + '"'
      + ' -CertPin "' + CertPin + '"';

    if EnrCode <> '' then
    begin
      CodeTmpFile := ExpandConstant('{tmp}\smbm-enr-code.tmp');
      SaveStringToFile(CodeTmpFile, EnrCode, False);
      EnrCode := '';
      PsArgs := PsArgs + ' -EnrollmentCodeFile "' + CodeTmpFile + '"';
    end
    else if BulkConfigDetected and (not UpgradeDetected) then
    begin
      CodeTmpFile := ExpandConstant('{tmp}\smbm-batch-token.tmp');
      SaveStringToFile(CodeTmpFile, BulkBatchToken, False);
      BulkBatchToken := '';
      PsArgs := PsArgs + ' -BatchId "' + BulkBatchId + '" -BatchTokenFile "' + CodeTmpFile + '"';
    end;

    if (PilotConfigPath <> '') and FileExists(PilotConfigPath) then
      PsArgs := PsArgs + ' -PilotUserConfigPath "' + PilotConfigPath + '"';

    if FileExists(ExpandConstant('{src}\trusted-publishers.json')) then
      PsArgs := PsArgs + ' -TrustedPublishersFile "' + ExpandConstant('{src}\trusted-publishers.json') + '"';

    Log('Running setup-service.ps1 (enrollment code omitted from command line and setup log).');
    if not Exec('powershell.exe', PsArgs, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
    begin
      if (CodeTmpFile <> '') and FileExists(CodeTmpFile) then
        DeleteFile(CodeTmpFile);
      ConfigRollbackFailed := True;
      Log('ERROR: setup-service.ps1 failed with exit code ' + IntToStr(ResultCode) + '. Rollback executed.');
      MsgBox(
        'Service configuration or enrollment failed (code ' + IntToStr(ResultCode) + ').' + #13#10 +
        'Any previous enrollment configuration was rolled back safely.' + #13#10 +
        'Check C:\ProgramData\SMBM Lab Manager\install.log for details.',
        mbCriticalError,
        MB_OK
      );
      Abort;
    end;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  PsArgs: String;
  ResultCode: Integer;
begin
  if CurUninstallStep = usUninstall then
  begin
    PsArgs := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\scripts\uninstall-service.ps1') + '"';
    Exec('powershell.exe', PsArgs, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Log('Executed uninstall-service.ps1 (student accounts and files preserved). Exit=' + IntToStr(ResultCode));
  end;
end;
