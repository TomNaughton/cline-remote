#ifndef BuildId
#define BuildId "local"
#endif
#define Folder "versions\" + BuildId
[Setup]
AppId=ClineRemote.Desktop
AppName=Cline Remote
AppVersion=0.1.2
DefaultDirName={localappdata}\Programs\ClineRemote
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=dist
OutputBaseFilename=ClineRemote-Setup-x64
Compression=lzma2/fast
SolidCompression=yes
SetupIconFile=cline.ico
WizardSmallImageFile=dist\wizard-bot.bmp
UninstallDisplayIcon={app}\{#Folder}\cline.ico
CloseApplications=no
DisableProgramGroupPage=yes
WizardStyle=modern
[Files]
Source: "dist\cline-remote.exe"; DestDir: "{app}\{#Folder}"; Flags: ignoreversion
Source: "dist\cline.ico"; DestDir: "{app}\{#Folder}"; Flags: ignoreversion
Source: "dist\runtime\node.exe"; DestDir: "{app}\{#Folder}\runtime"; Flags: ignoreversion; Check: NeedsNode
Source: "dist\runtime\*"; Excludes: "\node.exe"; DestDir: "{app}\{#Folder}\runtime"; Flags: ignoreversion recursesubdirs
[Icons]
Name: "{userprograms}\Cline Remote"; Filename: "{app}\{#Folder}\cline-remote.exe"; IconFilename: "{app}\{#Folder}\cline.ico"; AppUserModelID: "ClineRemote.Desktop"
[Registry]
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\ClineRemote.Desktop"; ValueName: "DisplayName"; ValueType: string; ValueData: "Cline Remote"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\ClineRemote.Desktop"; ValueName: "IconUri"; ValueType: string; ValueData: "{app}\{#Folder}\cline.ico"
Root: HKCU; Subkey: "Software\Classes\clineremote-settings"; ValueType: string; ValueData: "URL:Cline Remote settings"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\clineremote-settings"; ValueName: "URL Protocol"; ValueType: string; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\clineremote-settings\shell\open\command"; ValueType: string; ValueData: """{app}\{#Folder}\cline-remote.exe"" --settings"
[Run]
Filename: "{app}\{#Folder}\cline-remote.exe"; Parameters: "--upgrade"; Flags: waituntilterminated
Filename: "{app}\{#Folder}\cline-remote.exe"; Parameters: "--launch"; Description: "Open Cline Remote"; Flags: postinstall nowait skipifsilent
[UninstallRun]
Filename: "{app}\{#Folder}\cline-remote.exe"; Parameters: "--shutdown"; Flags: waituntilterminated skipifdoesntexist; RunOnceId: "StopController"
[UninstallDelete]
Type: files; Name: "{userstartup}\Cline Remote.lnk"
[Code]
// A shared Hub can keep node.exe mapped after the controller shuts down.
// Reuse identical binaries on reinstall, but still repair missing or changed files.
function NeedsNode: Boolean;
var NodePath: String;
begin
  NodePath := ExpandConstant('{app}\{#Folder}\runtime\node.exe');
  Result := True;
  if FileExists(NodePath) then
    Result := CompareText(GetSHA256OfFile(NodePath), '{#GetSHA256OfFile("dist\runtime\node.exe")}') <> 0;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var Code: Integer; Previous: String;
begin
  Result := '';
  Previous := GetPreviousData('Controller', '');
  if (Previous <> '') and FileExists(Previous) then
    if not Exec(Previous, '--shutdown', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      Result := 'Close Cline Remote before upgrading.';
end;
procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'Controller', ExpandConstant('{app}\{#Folder}\cline-remote.exe'));
end;
