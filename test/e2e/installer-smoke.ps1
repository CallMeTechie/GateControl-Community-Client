<#
  Packaged-installer smoke test (Windows, admin — GitHub windows runners are).

  Installs the NSIS installer from dist/ silently, checks files, shortcuts,
  registry and firewall rules, starts the packaged app briefly (with the e2e
  variables set, which a packaged build must ignore), then uninstalls silently
  and checks that everything is gone.

  Usage: pwsh test/e2e/installer-smoke.ps1 -Edition pro|community [-Dist dist]
#>
param(
  [Parameter(Mandatory = $true)][ValidateSet('pro', 'community')][string]$Edition,
  [string]$Dist = 'dist'
)

$ErrorActionPreference = 'Stop'

$cfg = @{
  pro = @{
    Product       = 'GateControl Pro Client'
    Shortcut      = 'GateControl Pro'
    RulePrefix    = 'GateControl_Pro'
    # Created by build/installer.nsh customInstall, removed by customUnInstall.
    InstallRules  = @('GateControl Pro WireGuard', 'GateControl Pro RDP', 'GateControl Pro GateDrop')
    DataDir       = 'gatecontrol-client-pro'
    UpdateDir     = 'GateControl Pro Update'
    # URL protocol of the toast buttons (app: setAsDefaultProtocolClient, HKCU)
    Protocol      = 'gatecontrol-pro'
    # Task Scheduler task "start with Windows" (src/main/autostart.js)
    AutostartTask = 'GateControlProAutostart'
  }
  community = @{
    Product       = 'GateControl Community Client'
    Shortcut      = 'GateControl'
    RulePrefix    = 'GateControl_Community'
    InstallRules  = @('GateControl Community GateDrop')
    DataDir       = 'gatecontrol-client'
    UpdateDir     = 'GateControl Community Update'
    # URL protocol of the toast buttons (app: setAsDefaultProtocolClient, HKCU)
    Protocol      = 'gatecontrol-community'
    # Task Scheduler task "start with Windows" (src/main/autostart.js)
    AutostartTask = 'GateControlCommunityAutostart'
    # Old Run-key autostart (Electron login item, value name = AppUserModelId)
    RunValue      = 'GateControl Client'
  }
}[$Edition]

$failures = New-Object System.Collections.Generic.List[string]
function Check([bool]$ok, [string]$what) {
  if ($ok) { Write-Host "  ok   $what" } else { Write-Host "  FAIL $what"; $failures.Add($what) }
}
function GcRules { @(Get-NetFirewallRule -PolicyStore PersistentStore -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'GateControl*' }) }
function OutboundPolicy { (Get-NetFirewallProfile -PolicyStore PersistentStore | ForEach-Object { "$($_.Name)=$($_.DefaultOutboundAction)" }) -join ',' }

$product = $cfg.Product
$instDir = Join-Path $env:ProgramFiles $product
$exe = Join-Path $instDir "$product.exe"
$uninstaller = Join-Path $instDir "Uninstall $product.exe"
$desktopLnk = Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) "$($cfg.Shortcut).lnk"
$startMenuLnk = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) "$($cfg.Shortcut).lnk"

$setup = @(Get-ChildItem -Path $Dist -Filter '*Setup*.exe' -File)
if ($setup.Count -ne 1) { throw "expected exactly one *Setup*.exe in $Dist, found $($setup.Count)" }
$setup = $setup[0].FullName
Write-Host "Installer: $setup"

if (Test-Path $exe) { throw "$exe already exists before the install" }
$rulesBefore = GcRules
$policyBefore = OutboundPolicy
Write-Host "GateControl firewall rules before install: $($rulesBefore.Count); outbound policy: $policyBefore"

# ── Install ──────────────────────────────────────────────
Write-Host "`n== Silent install"
$p = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
Check ($p.ExitCode -eq 0) "installer exit code 0 (got $($p.ExitCode))"
Check (Test-Path $exe) "app exe installed at $exe"
Check (Test-Path $uninstaller) "uninstaller present"
Check (Test-Path (Join-Path $instDir 'resources\app.asar')) "resources\app.asar present"
Check (Test-Path (Join-Path $instDir 'resources\update-signing.pub')) "resources\update-signing.pub present"
# The fuses of package.json (build.electronFuses) are in the installed exe too.
node (Join-Path $PSScriptRoot '..\..\scripts\check-fuses.js') $instDir
Check ($LASTEXITCODE -eq 0) "Electron fuses of the installed exe"
Check (Test-Path (Join-Path $instDir 'resources\resources\bin\wireguard.dll')) "WireGuard DLL shipped (resources\resources\bin\wireguard.dll)"
Check (Test-Path $desktopLnk) "desktop shortcut $desktopLnk"
Check (Test-Path $startMenuLnk) "start menu shortcut $startMenuLnk"

$uninstKeys = @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
  Where-Object { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).DisplayName -like "$product*" })
Check ($uninstKeys.Count -ge 1) "uninstall registry entry present"

# The e2e test hooks must not be packaged.
$asarList = node -e "console.log(require('@electron/asar').listPackage(process.argv[1]).join('\n'))" (Join-Path $instDir 'resources\app.asar')
Check ($LASTEXITCODE -eq 0) "app.asar readable"
Check (-not ($asarList | Where-Object { $_ -match '^[\\/]test([\\/]|$)' })) "app.asar contains no test/ (e2e hooks not shipped)"
Check ([bool]($asarList | Where-Object { $_ -match 'e2e-guard\.js$' })) "app.asar contains src/main/e2e-guard.js"
Check ([bool]($asarList | Where-Object { $_ -match 'client-core[\\/]src[\\/]' })) "app.asar contains the core"
Check (-not ($asarList | Where-Object { $_ -match 'client-core[\\/](files-helper|vpn-service)([\\/]|$)|\.rs$' })) "app.asar contains no sources of the core's own programs"

# Firewall: only the rules the installer is designed to create.
$rulesAfter = GcRules
$newRules = @($rulesAfter | Where-Object { $n = $_.Name; -not ($rulesBefore | Where-Object { $_.Name -eq $n }) })
Write-Host "New GateControl rules after install: $(($newRules | ForEach-Object DisplayName) -join ', ')"
foreach ($r in $cfg.InstallRules) {
  Check ([bool]($newRules | Where-Object DisplayName -eq $r)) "install-time rule '$r' created"
}
$unexpected = @($newRules | Where-Object { $cfg.InstallRules -notcontains $_.DisplayName })
Check ($unexpected.Count -eq 0) "no other GateControl rules at install time (kill switch / RDP allow): $(($unexpected | ForEach-Object DisplayName) -join ', ')"
Check ((OutboundPolicy) -eq $policyBefore) "outbound firewall policy unchanged by install"
# GateDrop: inbound only from the local subnet, but in every profile (home
# Wi-Fi is often classified as "Public").
$gdRule = $newRules | Where-Object { $_.DisplayName -like '* GateDrop' }
if ($gdRule) {
  $addr = ($gdRule | Get-NetFirewallAddressFilter).RemoteAddress
  Check ($addr -contains 'LocalSubnet') "GateDrop rule limited to the local subnet ($addr)"
  Check ("$($gdRule.Profile)" -eq 'Any') "GateDrop rule applies to all profiles ($($gdRule.Profile))"
  $port = ($gdRule | Get-NetFirewallPortFilter).LocalPort
  Check ($port -eq '47731') "GateDrop rule opens TCP 47731 ($port)"
}
$wgRule = $newRules | Where-Object DisplayName -eq 'GateControl Pro WireGuard'
if ($wgRule) {
  $prog = ($wgRule | Get-NetFirewallApplicationFilter).Program
  Check ($prog -eq $exe) "WireGuard rule points at the installed exe ($prog)"
}

# ── Launch the packaged app briefly ──────────────────────
function AppProcesses { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($instDir, [StringComparison]::OrdinalIgnoreCase) }) }
$userData = Join-Path $env:APPDATA $cfg.DataDir

# Starts the packaged app for $Seconds, prints diagnostics, returns $true if it kept running.
function LaunchProbe([string]$label, [int]$Seconds = 15) {
  $logDir = Join-Path $env:RUNNER_TEMP "gc-launch-$label"
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $since = Get-Date
  $env:ELECTRON_ENABLE_LOGGING = '1'
  # The GPU process sandbox cannot start in the runner's elevated service
  # session (GPU process launch failed: error_code=18 -> FATAL "GPU process
  # isn't usable"), so only the GPU sandbox is switched off for this probe.
  $proc = Start-Process -FilePath $exe -ArgumentList '--disable-gpu-sandbox' -PassThru -RedirectStandardOutput (Join-Path $logDir 'stdout.txt') -RedirectStandardError (Join-Path $logDir 'stderr.txt')
  Remove-Item Env:ELECTRON_ENABLE_LOGGING
  Start-Sleep -Seconds $Seconds
  $running = AppProcesses
  $alive = -not $proc.HasExited
  Write-Host "[$label] main process alive: $alive $(if (-not $alive) { "(exit code $($proc.ExitCode) / 0x{0:X8})" -f $proc.ExitCode }); app processes: $($running.Count)"
  if (-not $alive) {
    foreach ($f in 'stdout.txt', 'stderr.txt') {
      $path = Join-Path $logDir $f
      if ((Test-Path $path) -and (Get-Item $path).Length -gt 0) { Write-Host "--- $f (tail)"; Get-Content $path -Tail 40 | ForEach-Object { Write-Host "  $_" } }
    }
    $mainLog = Join-Path $userData 'logs\main.log'
    if (Test-Path $mainLog) { Write-Host "--- main.log (tail)"; Get-Content $mainLog -Tail 30 | ForEach-Object { Write-Host "  $_" } }
    Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = $since } -ErrorAction SilentlyContinue |
      Where-Object { $_.Id -in 1000, 1001, 1026 } | Select-Object -First 3 | ForEach-Object { Write-Host "--- event $($_.Id): $($_.Message)" }
  }
  $running | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
  return $alive
}

# Community before the Task Scheduler autostart: a Run-key entry (which
# Windows ignores for an app with requireAdministrator). The app must remove
# it on start (migration).
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if ($cfg.RunValue) {
  # A fresh runner profile may not have the Run key yet.
  if (-not (Test-Path $runKey)) { New-Item -Path $runKey -Force | Out-Null }
  New-ItemProperty -Path $runKey -Name $cfg.RunValue -Value "`"$exe`" --minimized" -PropertyType String -Force | Out-Null
}

Write-Host "`n== Launch packaged app"
$ok = LaunchProbe 'plain'
Check $ok "packaged app keeps running for 15 s"
Check (Test-Path $userData) "packaged app uses its normal userData ($userData)"

# Toast buttons use protocol activation: the app registers its URL protocol
# for the current user on start; the uninstaller removes it.
$protoKey = "HKCU:\Software\Classes\$($cfg.Protocol)"
$protoCmd = (Get-ItemProperty -Path "$protoKey\shell\open\command" -ErrorAction SilentlyContinue).'(default)'
Check ([bool]$protoCmd -and $protoCmd -like "*$product.exe*") "URL protocol $($cfg.Protocol):// registered for the installed exe ($protoCmd)"

Write-Host "`n== Launch packaged app with GC_E2E set (must be ignored)"
$e2eDir = Join-Path $env:RUNNER_TEMP "gc-packaged-e2e-probe"
New-Item -ItemType Directory -Force -Path $e2eDir | Out-Null
$env:GC_E2E = '1'
$env:GC_E2E_DIR = $e2eDir
$env:GC_E2E_UPDATE_PUBKEY = Join-Path $e2eDir 'attacker.pub'
'-----BEGIN PUBLIC KEY-----' | Set-Content $env:GC_E2E_UPDATE_PUBKEY
$ok = LaunchProbe 'with-gc-e2e'
Remove-Item Env:GC_E2E, Env:GC_E2E_DIR, Env:GC_E2E_UPDATE_PUBKEY
Check $ok "packaged app keeps running for 15 s with GC_E2E set"
Check (-not (Test-Path (Join-Path $e2eDir 'events.jsonl'))) "packaged app ignored GC_E2E (no e2e hooks)"
Check (-not (Test-Path (Join-Path $e2eDir 'userData'))) "packaged app ignored GC_E2E_DIR"

$ksRules = @(GcRules | Where-Object { $_.DisplayName -like "$($cfg.RulePrefix)_*" })
Check ($ksRules.Count -eq 0) "no kill-switch/RDP-allow rules after app start"

# The app registers its autostart task on every start while "start with
# Windows" is on (default), from a task XML (src/main/autostart.js): no 3-day
# execution time limit, starts and keeps running on battery, normal priority.
# The two launches above have registered it.
$task = $cfg.AutostartTask
$taskXml = (schtasks /Query /TN $task /XML 2>$null) -join "`n"
Check ($LASTEXITCODE -eq 0 -and $taskXml) "autostart task $task registered by the app"
if ($taskXml) {
  Check ($taskXml -match '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>') "autostart task: no execution time limit (PT0S)"
  Check ($taskXml -match '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>') "autostart task: starts on battery"
  Check ($taskXml -match '<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>') "autostart task: keeps running on battery"
  Check ($taskXml -match '<Priority>4</Priority>') "autostart task: normal priority (4)"
  Check ($taskXml -match '<RunLevel>HighestAvailable</RunLevel>') "autostart task: elevated (HighestAvailable)"
  Check ($taskXml -match ('<Command>"?' + [regex]::Escape($exe) + '"?</Command>')) "autostart task starts the installed exe"
}
if ($cfg.RunValue) {
  $runLeft = (Get-ItemProperty -Path $runKey -ErrorAction SilentlyContinue).($cfg.RunValue)
  Check (-not $runLeft) "old Run-key autostart '$($cfg.RunValue)' removed by the app"
}
$mainLog = Join-Path $userData 'logs\main.log'
if (Test-Path $mainLog) { Select-String -Path $mainLog -Pattern 'Autostart' | Select-Object -Last 4 | ForEach-Object { Write-Host "  log: $($_.Line)" } }

# ── Folders for updates ──────────────────────────────────
# The app takes "… Update", or "… Update 2" to "5" when there is one already that is not its own (core admin-dir.js).
# The uninstaller removes those of the app, nothing else and nothing behind a link.
Write-Host "`n== Folders for updates"
$updBase = Join-Path $env:ProgramFiles $cfg.UpdateDir
$elsewhere = Join-Path $env:RUNNER_TEMP 'gc-upd-elsewhere'
if (Test-Path $updBase) { throw "$updBase is there before the test" }
New-Item -ItemType Directory -Force -Path $updBase, $elsewhere | Out-Null
'x' | Set-Content (Join-Path $updBase 'Setup.exe')
'x' | Set-Content (Join-Path $elsewhere 'Setup.exe')
Push-Location (Join-Path $PSScriptRoot '..\..')
$updOwn = node -e "console.log(require('@gatecontrol/client-core/src/utils/admin-dir').adminDir(process.argv[1]))" $cfg.UpdateDir
Pop-Location
Check ($updOwn -eq "$updBase 2") "the app takes another folder beside one that is not its own ($updOwn)"
foreach ($f in 'Setup.exe', 'Setup.exe.1-ab.part') { 'x' | Set-Content (Join-Path "$updBase 2" $f) }
New-Item -ItemType Junction -Path "$updBase 3" -Target $elsewhere | Out-Null
# one of the app with a file it did not put there
New-Item -ItemType Directory -Path "$updBase 4" | Out-Null
Set-Acl -Path "$updBase 4" -AclObject (Get-Acl "$updBase 2")
foreach ($f in 'Setup.exe', 'notes.txt') { 'x' | Set-Content (Join-Path "$updBase 4" $f) }

# ── Uninstall ────────────────────────────────────────────
Write-Host "`n== Silent uninstall"
$p = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
Check ($p.ExitCode -eq 0) "uninstaller exit code 0 (got $($p.ExitCode))"
# The NSIS uninstaller re-launches itself from %TEMP%; wait for the files to go.
$deadline = (Get-Date).AddSeconds(120)
while ((Test-Path $exe) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
Start-Sleep -Seconds 3
Check (-not (Test-Path $exe)) "app exe removed"
Check (-not (Test-Path $uninstaller)) "uninstaller removed"
Check (-not (Test-Path (Join-Path $instDir 'resources'))) "resources removed"
Check (-not (Test-Path $desktopLnk)) "desktop shortcut removed"
Check (-not (Test-Path $startMenuLnk)) "start menu shortcut removed"
$uninstKeys = @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
  Where-Object { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).DisplayName -like "$product*" })
Check ($uninstKeys.Count -eq 0) "uninstall registry entry removed"
$left = @(GcRules | Where-Object { $n = $_.Name; -not ($rulesBefore | Where-Object { $_.Name -eq $n }) })
Check ($left.Count -eq 0) "all GateControl firewall rules removed: $(($left | ForEach-Object DisplayName) -join ', ')"
Check ((OutboundPolicy) -eq $policyBefore) "outbound firewall policy unchanged after uninstall"
Check (-not (Test-Path $protoKey)) "URL protocol $($cfg.Protocol):// removed by uninstall"
Check (-not (Test-Path "$updBase 2")) "folder for updates of the app removed"
Check (Test-Path (Join-Path $updBase 'Setup.exe')) "a folder of the same name that is not of the app stays"
Check ((Test-Path "$updBase 3") -and (Test-Path (Join-Path $elsewhere 'Setup.exe'))) "nothing removed behind a link"
Check ((Test-Path (Join-Path "$updBase 4" 'notes.txt')) -and -not (Test-Path (Join-Path "$updBase 4" 'Setup.exe'))) "a file the app did not make stays"
if (Test-Path "$updBase 3") { [IO.Directory]::Delete("$updBase 3") }
foreach ($d in $updBase, "$updBase 2", "$updBase 4", $elsewhere) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }

schtasks /Query /TN $task *> $null
Check ($LASTEXITCODE -ne 0) "autostart task $task removed by uninstall"

# Informational: leftovers outside the install dir (not failures).
if (Test-Path $instDir) { Write-Host "Note: $instDir still exists: $((Get-ChildItem -Recurse $instDir | ForEach-Object FullName) -join ', ')" }

if ($failures.Count -gt 0) {
  Write-Host "`n$($failures.Count) check(s) failed:"
  $failures | ForEach-Object { Write-Host "::error::$_" }
  exit 1
}
Write-Host "`nInstaller smoke test passed."
# Explicit: the last native command (schtasks /Query on a removed task) exits 1.
exit 0
