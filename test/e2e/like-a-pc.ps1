<#
  Makes the desktop of a CI machine like the one of an ordinary PC: the person is an administrator whose programs run with
  the rights of a normal user until Windows raises them (UAC), here without a question. The user of the runner has the full
  rights from the start; an app with requireAdministrator does not run that way (its GPU process does not start).

  Only for a machine that is thrown away: sets a password for the current user, changes UAC and restarts the desktop.
  Afterwards $env:RUNNER_TEMP\as-person.ps1 <command line> starts something as a double click would.
#>
param([string]$Try = '')
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'only on a CI machine' }
$me = $env:USERNAME
Write-Host (whoami /user | Out-String)
$policy = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
Set-ItemProperty $policy FilterAdministratorToken 1 -Type DWord
Set-ItemProperty $policy ConsentPromptBehaviorAdmin 0 -Type DWord
Set-ItemProperty $policy PromptOnSecureDesktop 0 -Type DWord
$bytes = [byte[]]::new(18); [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$plain = [Convert]::ToBase64String($bytes) + 'aA1!'
Write-Host "::add-mask::$plain"
Set-LocalUser -Name $me -Password (ConvertTo-SecureString $plain -AsPlainText -Force)
$cred = [pscredential]::new("$env:COMPUTERNAME\$me", (ConvertTo-SecureString $plain -AsPlainText -Force))

function Person([string]$file, [string]$arguments) {
  $o = @{ FilePath = $file; Credential = $cred; LoadUserProfile = $true; WorkingDirectory = "$env:SystemRoot\System32"; PassThru = $true }
  if ($arguments) { $o.ArgumentList = $arguments }
  Start-Process @o
}
$info = Join-Path $env:RUNNER_TEMP 'person.txt'
Person 'cmd.exe' "/c whoami /groups > `"$info`"" | Wait-Process -Timeout 30
Write-Host "the person: $((Get-Content $info | Select-String 'Mandatory Label|S-1-5-32-544') -join ' | ')"
Write-Host "the runner: $((whoami /groups | Select-String 'Mandatory Label|S-1-5-32-544') -join ' | ')"

# the desktop belongs to the person: what the installer starts at its end is started by it
Get-Process explorer -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 3
Get-Process explorer -ErrorAction SilentlyContinue | Stop-Process -Force
Person 'explorer.exe' '' | Out-Null
Start-Sleep 8
Write-Host "desktop: $((Get-Process explorer -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) in session $($_.SessionId)" }) -join ', ')"

if ($Try) {
  $name = [IO.Path]::GetFileNameWithoutExtension($Try)
  foreach ($way in 'elevated by Windows', 'through the desktop') {
    $log = Join-Path $env:RUNNER_TEMP "chromium-$($way.Length).txt"
    if ($way -eq 'elevated by Windows') { Person 'cmd.exe' "/c start `"`" `"$Try`" --enable-logging=file --log-file=`"$log`"" | Out-Null }
    else { Start-Process explorer.exe -ArgumentList "`"$Try`"" }
    foreach ($i in 1..8) { Start-Sleep 2; $n = @(Get-Process $name -ErrorAction SilentlyContinue).Count; Write-Host "$way, $($i * 2) s: $n processes" }
    if (Test-Path $log) { Get-Content $log | Select-String 'FATAL|ERROR|gpu' | Select-Object -Last 8 | ForEach-Object { Write-Host "  $_" } } else { Write-Host '  no log of Chromium' }
    Get-Process $name -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2
  }
  $main = Join-Path $env:APPDATA 'gatecontrol-client\logs\main.log'
  if (Test-Path $main) { Get-Content $main -Tail 20 } else { Write-Host 'the app wrote no log' }
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = (Get-Date).AddMinutes(-4) } -ErrorAction SilentlyContinue | Where-Object Id -in 1000, 1001 | Select-Object -First 2 | ForEach-Object { Write-Host "event: $($_.Message)" }
}
