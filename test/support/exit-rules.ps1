# Which rules resources/notausgang/internet-freigeben.ps1 removes and when it opens the policy, against a firewall in memory.
# Without Windows; the real one: test/notausgang.win.test.js. Ends with the number of cases that are wrong.
param([string]$Script, [string]$Me, [string]$They)
$ErrorActionPreference = 'Stop'
$src = (Get-Content -Raw $Script) -replace "`r", ''
$from = $src.IndexOf('$OURS ='); $to = $src.IndexOf('# Ein Fenster;')
$part = $src.Substring($from, $to - $from) -replace '(?m)^\$programFiles = .*$', '$programFiles = "/x"' -replace '(?s)function Test-OtherApp \{.*?\n\}', 'function Test-OtherApp { $global:app }' -replace 'function Test-OtherExit \{[^\n]*\}', 'function Test-OtherExit { $global:exit }' -replace '(?m)^function Write-Freed.*$', 'function Write-Freed { }'
function Get-NetFirewallRule { param($PolicyStore) $global:fw.ToArray() }
function Remove-NetFirewallRule { param([Parameter(ValueFromPipeline)]$r) process { [void]$global:fw.Remove($r); if ($global:onRemove) { & $global:onRemove } } }
function Get-NetFirewallProfile { param($PolicyStore, $Name) [pscustomobject]@{ DefaultOutboundAction = $global:pol[$Name] } }
function Set-NetFirewallProfile { param($PolicyStore, $Name, $DefaultOutboundAction) $global:pol[$Name] = $DefaultOutboundAction }
. ([scriptblock]::Create($part))
$bad = 0
function Case($what, $names, $app, $wantBlock, $wantLeft, $wantShut, $onRemove = $null) {
  $global:app = $app; $global:exit = $true; $global:onRemove = $onRemove
  $global:fw = [Collections.Generic.List[object]]::new(); foreach ($n in $names) { $global:fw.Add([pscustomobject]@{ DisplayName = $n }) }
  $global:pol = @{ Domain = 'Block'; Private = 'Block'; Public = 'Block' }
  $b = Test-Block; if ($b) { Clear-Block }
  $left = @($global:fw | ForEach-Object DisplayName) -join ','; $shut = Test-Shut
  $ok = $b -eq $wantBlock -and $left -eq ($wantLeft -join ',') -and $shut -eq $wantShut
  if (-not $ok) { $script:bad++ }
  '{0} {1}: blocks={2} left=[{3}] shut={4}' -f $(if ($ok) { 'ok  ' } else { 'BAD ' }), $what, $b, $left, $shut
}
$o = "GateControl_${Me}_KS_Allow_Loopback"; $t = "GateControl_${They}_KS_Allow_Loopback"; $l = 'GateControl_KS_Allow_Loopback'; $f = 'gc-exit True Image'
Case 'own, old and a foreign one' @($o, $l, $f) $false $true @($f) $false
Case 'only old ones' @($l, $f) $false $true @($f) $false
Case 'only old ones, the other app is there' @($l, $f) $true $true @($f) $false
Case 'a block of the person' @($f) $false $false @($f) $true
Case 'both block' @($o, $t, $l, $f) $true $true @($t, $l, $f) $true
Case 'rules of the other app are left, it is gone' @($o, $t, $f) $false $true @($t, $f) $false
Case 'the other one lifts its block in between' @($o, $t, $f) $true $true @($f) $false { $x = @($global:fw | Where-Object DisplayName -eq $t); foreach ($r in $x) { [void]$global:fw.Remove($r) } }
exit $bad
