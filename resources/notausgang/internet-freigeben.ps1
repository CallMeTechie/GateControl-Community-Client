# GateControl Community - Internet freigeben
#
# Der Notausgang aus dem Kill-Switch. Er braucht nur Windows, nicht die App: Die App legt ihn beim Einschalten des Kill-Switch in
# einen Ordner unter "Programme", den nur Administratoren aendern koennen, und stellt ihn ins Startmenue (src/main/block-exit.js).
#
#   ohne Angabe  fragt, hebt die Sperre auf und sagt es. Windows fragt vorher nach Administratorrechten.
#   -Watch       die App startet ihn so neben sich. Endet sie, waehrend der Kill-Switch sperrt, startet er sie einmal neu;
#                geht das nicht oder war es gerade erst, fragt er.
#
# Mehr Angaben gibt es nicht. Welche App das ist, sagt ihm Windows (das Programm, das ihn gestartet hat), und neu gestartet wird nur
# eine, die unter "Programme" liegt. Aufgehoben wird nur die Sperre von GateControl Community. Sperrt auch GateControl Pro, bleibt
# deren Sperre, und das Fenster sagt, wie sie aufgeht; hat Community keinen eigenen Notausgang, geht es mit einem zweiten Knopf.
param([switch]$Watch)

$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"   # nur die Module von Windows
# Was schiefging, steht neben diesem Skript: Zu sehen ist es sonst nirgends
trap { try { [IO.File]::WriteAllText("$PSScriptRoot\fehler.txt", "$([DateTime]::UtcNow.ToString('s')) $_ $($_.InvocationInfo.PositionMessage)") } catch { }; exit 1 }
$system = [Environment]::SystemDirectory
$netsh = "$system\netsh.exe"
$german = [Globalization.CultureInfo]::CurrentUICulture.TwoLetterISOLanguageName -eq 'de'
function T($de, $en) { if ($german) { $de } else { $en } }

$OURS = '^GateControl_Community_KS_[A-Za-z0-9_]+$'
$THEIRS = '^GateControl_Pro_KS_[A-Za-z0-9_]+$'
$OLD_RULES = '^GateControl_KS_[A-Za-z0-9_]+$'   # aeltere Fassungen beider Apps
$FIXED = 'Allow_Loopback', 'Allow_WG_Endpoint', 'Allow_VPN_Out'   # immer da, fuer netsh
$PROFILES = 'Domain', 'Private', 'Public'

# Ist GateControl Pro da (installiert oder gestartet)? Ihre Regeln allein sagen es nicht: Sie koennen uebrig sein.
$programFiles = [Environment]::GetFolderPath('ProgramFiles')
$app2 = 'GateControl Pro Client'
function Test-OtherApp {
  (Test-Path -LiteralPath "$programFiles\$app2\$app2.exe") -or [bool](Get-Process -Name $app2 -ErrorAction SilentlyContinue) -or
    [bool][Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SOFTWARE\c2dd862a-ec97-546e-8067-c1923aed53b2', 'InstallLocation', '')
}
function Test-OtherExit { Test-Path -LiteralPath "$programFiles\GateControl Pro Notausgang\internet-freigeben.ps1" }

function Get-OurRules {
  $all = @(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object { $_.DisplayName -match $OURS -or $_.DisplayName -match $THEIRS -or $_.DisplayName -match $OLD_RULES })
  # Die alten koennen auch GateControl Pro gehoeren. Hat sie keine neuen Regeln oder ist sie nicht da, zaehlen sie zu uns: Sonst saehe sich keine zustaendig.
  $withOld = @($all | Where-Object { $_.DisplayName -match $THEIRS }).Count -eq 0 -or -not (Test-OtherApp)
  @($all | Where-Object { $_.DisplayName -match $OURS -or ($withOld -and $_.DisplayName -match $OLD_RULES) })
}
function Get-Shut { @($PROFILES | Where-Object { (Get-NetFirewallProfile -PolicyStore PersistentStore -Name $_).DefaultOutboundAction -eq 'Block' }) }

# Ohne die Firewall-Befehle von PowerShell: netsh. Seine Werte sind nicht uebersetzt.
function Get-NetshPolicy($name) {
  $out = (& $netsh advfirewall show "$($name)profile" firewallpolicy) -join ' '
  if ($out -match '\b(BlockInboundAlways|BlockInbound|AllowInbound|NotConfigured)\s*,\s*(AllowOutbound|BlockOutbound|NotConfigured)\b') { return $Matches[1], $Matches[2] }
  throw "netsh: $name"
}
function Test-NetshRule($app) { foreach ($n in $FIXED) { & $netsh advfirewall firewall show rule "name=GateControl_$($app)_KS_$n" | Out-Null; if ($LASTEXITCODE -eq 0) { return $true } }; $false }

# Sperrt auch GateControl Pro? Die Grundeinstellung gehoert dann beiden.
function Test-Other {
  if (-not (Test-OtherApp)) { return $false }
  try { return @(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object { $_.DisplayName -match $THEIRS }).Count -gt 0 } catch { }
  Test-NetshRule 'Pro'
}
function Test-Shut {
  try { return (Get-Shut).Count -gt 0 } catch { }
  foreach ($p in $PROFILES) { if ((Get-NetshPolicy $p)[1] -eq 'BlockOutbound') { return $true } }
  $false
}

# Sperrt GateControl Community gerade?
function Test-Block {
  if (-not (Test-Shut)) { return $false }
  try { return @(Get-OurRules).Count -gt 0 } catch { }
  Test-NetshRule 'Community'
}

function Open-Policy {
  try {
    foreach ($p in Get-Shut) { Set-NetFirewallProfile -PolicyStore PersistentStore -Name $p -DefaultOutboundAction Allow }
  } catch {
    foreach ($p in $PROFILES) {
      $in, $out = Get-NetshPolicy $p
      if ($out -ne 'BlockOutbound') { continue }
      & $netsh advfirewall set "$($p)profile" firewallpolicy "$in,allowoutbound" | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "netsh: $p" }
    }
  }
}

# Zuerst die Grundeinstellung, dann die Regeln: Bricht es dazwischen ab, ist das Internet schon frei.
# Sperrt auch GateControl Pro, bleibt die Grundeinstellung, und nur unsere Regeln gehen.
function Clear-Block {
  if (Test-Other) {
    try { Get-OurRules | Remove-NetFirewallRule } catch { foreach ($n in $FIXED) { & $netsh advfirewall firewall delete rule "name=GateControl_Community_KS_$n" | Out-Null } }
    Write-Freed
    # hat die andere inzwischen auch aufgehoben, oeffnet, wer zuletzt kommt
    if (-not (Test-Other)) { Open-Policy }
    return
  }
  Open-Policy
  try { Get-OurRules | Remove-NetFirewallRule } catch { }   # was bleibt, erlaubt nur etwas; die App raeumt es weg
  Write-Freed
}

# Die App sperrt danach erst wieder, wenn das VPN steht, und meldet es dem Server.
function Write-Freed { try { [IO.File]::WriteAllText("$PSScriptRoot\freigegeben.txt", [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')) } catch { } }

# Ein Fenster; -> der gewaehlte Knopf (0: geschlossen). Nichts davon kommt von aussen.
function Show-Window($head, $text, $buttons) {
  Add-Type -AssemblyName PresentationFramework
  $xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
  Title="GateControl Community" Width="520" SizeToContent="Height" ResizeMode="NoResize" WindowStartupLocation="CenterScreen" Topmost="True"
  FontFamily="Segoe UI" FontSize="14" Background="{DynamicResource {x:Static SystemColors.WindowBrushKey}}" Foreground="{DynamicResource {x:Static SystemColors.WindowTextBrushKey}}">
  <StackPanel Margin="24">
    <TextBlock Name="Head" FontSize="19" FontWeight="SemiBold" TextWrapping="Wrap"/>
    <TextBlock Name="Body" Margin="0,12,0,0" TextWrapping="Wrap" LineHeight="21"/>
    <StackPanel Name="Row" Orientation="Horizontal" HorizontalAlignment="Right" Margin="0,24,0,0"/>
  </StackPanel>
</Window>
"@
  $w = [Windows.Markup.XamlReader]::Parse($xaml)
  $w.FindName('Head').Text = $head
  $w.FindName('Body').Text = $text
  $script:chosen = 0
  $n = 0
  foreach ($b in $buttons) {
    $n++
    $x = New-Object Windows.Controls.Button
    $x.Content = $b; $x.Tag = $n; $x.Padding = '16,7'; $x.Margin = '10,0,0,0'; $x.MinWidth = 110
    if ($n -eq $buttons.Count) { $x.IsDefault = $true; $x.IsCancel = $true }
    $x.Add_Click({ $script:chosen = $this.Tag; $w.Close() })
    [void]$w.FindName('Row').Children.Add($x)
  }
  $w.Add_ContentRendered({ [void]$this.Activate() })
  [void]$w.ShowDialog()
  $script:chosen
}

# GateControl Pro sperrt noch: wie das aufgeht. Hat sie keinen Notausgang (aeltere Fassung), geht es auch von hier.
function Ask-Other($head) {
  $close = T ('Schlie' + [char]0xDF + 'en') 'Close'
  if (Test-OtherExit) {
    [void](Show-Window $head (T ('GateControl Pro sperrt das Internet noch. ' + [char]0xD6 + 'ffne GateControl Pro, oder nimm im Startmen' + [char]0xFC + ' den Eintrag GateControl Pro - Internet freigeben.') 'GateControl Pro still blocks the internet. Open GateControl Pro, or use the entry GateControl Pro - Unblock internet in the start menu.') @($close))
    return
  }
  $text = T ('GateControl Pro sperrt das Internet noch. ' + [char]0xD6 + 'ffne GateControl Pro und schalte dort den Kill-Switch aus. Startet es nicht, hebst du die Sperre hier auf.') 'GateControl Pro still blocks the internet. Open GateControl Pro and turn off the kill switch there. If it does not start, lift the block here.'
  if ((Show-Window $head $text @((T 'Auch diese Sperre aufheben' 'Lift this block as well'), $close)) -ne 1) { return }
  Open-Policy
  [void](Show-Window (T 'Das Internet ist wieder frei' 'The internet is free again') (T ([char]0xD6 + 'ffne GateControl, wenn du das VPN wieder brauchst.') 'Open GateControl when you need the VPN again.') @($close))
}

function Ask($why) {
  # Neben der App: je angemeldeter Person nur eine Frage zugleich. Wer selbst fragt (Startmenue), bekommt immer ein Fenster;
  # zweimal aufheben schadet nicht.
  $one = $null
  if ($Watch) {
    try {
      $one = New-Object Threading.Mutex($false, 'Local\GateControlCommunityNotausgang')
      if (-not $one.WaitOne(0)) { return }
    } catch { }   # verlassen oder nicht zu haben: dann wird gefragt
  }
  try {
    $go = T 'Internet freigeben' 'Unblock internet'
    $close = T ('Schlie' + [char]0xDF + 'en') 'Close'
    if (-not (Test-Block)) {
      if ((Test-Shut) -and (Test-Other)) { Ask-Other (T 'GateControl Community sperrt das Internet nicht' 'GateControl Community does not block the internet'); return }
      [void](Show-Window (T 'GateControl Community sperrt das Internet nicht' 'GateControl Community does not block the internet') (T 'Kommst du trotzdem nicht ins Internet, liegt es an etwas anderem.' 'If you still cannot get online, something else is the reason.') @($close))
      return
    }
    $after = T ('Gibst du es frei, kommen alle Programme auf diesem PC ohne VPN ins Internet. Der Kill-Switch sperrt wieder, sobald das VPN das n' + [char]0xE4 + 'chste Mal steht.') 'If you unblock it, all programs on this PC reach the internet without the VPN. The kill switch blocks again as soon as the VPN is connected the next time.'
    if ((Show-Window (T 'Der Kill-Switch sperrt das Internet' 'The kill switch blocks the internet') "$why$after" @($go, (T 'Gesperrt lassen' 'Keep blocked'))) -ne 1) { return }
    try {
      Clear-Block
      if (Test-Shut) { Ask-Other (T 'GateControl Community sperrt nicht mehr' 'GateControl Community does not block any more'); return }
      [void](Show-Window (T 'Das Internet ist wieder frei' 'The internet is free again') (T ([char]0xD6 + 'ffne GateControl Community, wenn du das VPN wieder brauchst.') 'Open GateControl Community when you need the VPN again.') @($close))
    } catch {
      [void](Show-Window (T ('Die Sperre lie' + [char]0xDF + ' sich nicht aufheben') 'The block could not be lifted') ((T ('Starte den PC neu und versuch es noch einmal. Hilft das nicht, deinstalliere GateControl Community: Auch das hebt die Sperre auf.') 'Restart the PC and try again. If that does not help, uninstall GateControl Community: that lifts the block as well.') + "`n`n$($_.Exception.Message)") @($close))
    }
  } finally { if ($one) { try { $one.ReleaseMutex() } catch { } } }
}

function Test-Admin { ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }
function Start-Self { Start-Process -FilePath "$PSHOME\powershell.exe" -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`"" @args }

if (-not $Watch) {
  if (Test-Admin) { Ask '' } else { try { Start-Self -Verb RunAs } catch { } }   # abgelehnt: dann nicht
  exit 0
}

# Neben der App. Kennung und Startzeit zusammen: Eine Nummer vergibt Windows spaeter wieder.
$me = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
$parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($me.ParentProcessId)"
if (-not $parent -or $parent.CreationDate -gt $me.CreationDate) { exit 0 }
$app = [Diagnostics.Process]::GetProcessById([int]$parent.ProcessId)
[void]$app.Handle
$exe = $app.MainModule.FileName
$began = $app.StartTime
$session = $app.SessionId   # jetzt: Nach ihrem Ende antwortet Windows darauf nicht mehr
$restarted = "$($parent.CommandLine)" -match '(^|\s)--after-crash(\s|$)'
$programs = [Environment]::GetFolderPath('ProgramFiles').TrimEnd('\') + '\'
# Laeuft sie (wieder)? Was von ihr nur noch zu Ende geht, zaehlt nicht.
function Test-Running { @(Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exe)) -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session -and $_.Id -ne $app.Id }).Count -gt 0 }

function Test-StillRunning {
  for ($i = 0; $i -lt 10; $i++) { if (-not (Test-Running)) { return $false }; Start-Sleep -Seconds 2 }
  $true
}

# Der Installer und die Deinstallation beenden die App auch, und sie schreiben vorher auf, wer sie sind: Nummer und Startzeit
# (build/installer.nsh)
function Test-Installer {
  $v = [string][Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SOFTWARE\GateControl Community Notausgang', 'Installer', '')
  if ($v -notmatch '^(\d{1,9}) (\d{1,18})$') { return $false }
  $id, $since = [int]$Matches[1], [long]$Matches[2]
  try { (Get-Process -Id $id -ErrorAction Stop).StartTime.ToFileTimeUtc() -eq $since } catch { $false }
}

$app.WaitForExit()
$code = $app.ExitCode
$soon = ([DateTime]::Now - $began).TotalMinutes -lt 10
Start-Sleep -Seconds 4   # beim Abmelden und Herunterfahren endet hier auch dieses Programm
$installed = Test-Installer
for ($i = 0; $i -lt 450 -and (Test-Installer); $i++) { Start-Sleep -Seconds 2 }
if ($installed) { Start-Sleep -Seconds 10 }   # er startet die App danach selbst
if (-not (Test-Block)) { exit 0 }
if (Test-StillRunning) { exit 0 }
# 0: Jemand hat sie beendet, sie konnte nur nicht freigeben. Dann kommt sie nicht ungefragt wieder, auch nicht nach einem Installer.
if ($code -ne 0 -and -not $installed -and -not ($restarted -and $soon) -and $exe.StartsWith($programs, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $exe)) {
  try {
    $next = Start-Process -FilePath $exe -ArgumentList '--after-crash' -PassThru
    if (-not $next.WaitForExit(60000)) { exit 0 }
    Start-Sleep -Seconds 4
    if ((Test-StillRunning) -or -not (Test-Block)) { exit 0 }
  } catch { }
}
Ask (T ("GateControl Community l" + [char]0xE4 + "uft nicht mehr.`n`n") "GateControl Community is no longer running.`n`n")
