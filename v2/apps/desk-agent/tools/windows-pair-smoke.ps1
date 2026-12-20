# Synthetic loopback is enabled only by an explicit Test service name.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Executable, [Parameter(Mandatory)][string]$NodeExe,
      [Parameter(Mandatory)][string]$EvidenceDir)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
Set-StrictMode -Version Latest
if (-not $IsWindows) { throw 'Windows acceptance only.' }
if (Test-Path -LiteralPath $EvidenceDir) { throw 'EvidenceDir must be new.' }
$null = New-Item -ItemType Directory -Path $EvidenceDir
$exe = (Resolve-Path -LiteralPath $Executable).Path
$name = 'XiangHaiDeskAgent-Test-' + [Guid]::NewGuid().ToString('N').Substring(0, 12)
$root = Join-Path $env:ProgramFiles "香海 配对测试 $name"
$data = Join-Path $env:ProgramData "香海 配对测试 $name"
$fixture = Join-Path ([IO.Path]::GetTempPath()) $name
$null = New-Item -ItemType Directory -Path $fixture
$server = $null; $installed = $false
function Host-Action([string]$Action) { & $exe $Action $name; if ($LASTEXITCODE -ne 0) { throw "Host operation failed: $Action" } }
function Pair-Input([object]$Value) {
  $start = [Diagnostics.ProcessStartInfo]::new(); $start.FileName = $exe; $start.UseShellExecute = $false
  $start.RedirectStandardInput = $true; $start.RedirectStandardOutput = $true; $start.RedirectStandardError = $true
  $start.ArgumentList.Add('pair'); $start.ArgumentList.Add($name)
  $child = [Diagnostics.Process]::Start($start)
  try { $child.StandardInput.WriteLine(($Value | ConvertTo-Json -Compress)); $child.StandardInput.Close()
    if (-not $child.WaitForExit(20000)) { $child.Kill($true); throw 'Bounded synthetic pair timed out.' }
    return $child.ExitCode
  } finally { $child.Dispose() }
}
try {
  # These fail before prompting for a secret or starting a host/network process.
  $configCases = @(
    @{ service=$name; adapter='BELINE'; zone='Asia/Shanghai'; error='BELINE is not permitted in test services.' },
    @{ service='XiangHaiDeskAgent'; adapter='BELINE'; zone=$null; error='BELINE requires explicit BelineTimeZone Asia/Shanghai.' },
    @{ service='XiangHaiDeskAgent'; adapter='DISABLED'; zone='Asia/Shanghai'; error='BelineTimeZone requires BELINE.' }
  )
  foreach ($case in $configCases) {
    $parameters = @{ Executable=$exe; ServiceName=$case.service; Origin='https://bridge.invalid'; Adapter=$case.adapter }
    if ($case.zone) { $parameters.BelineTimeZone = $case.zone }
    $rejected = $false
    try { & (Join-Path $PSScriptRoot 'pair.ps1') @parameters }
    catch { if ($_.Exception.Message -ne $case.error) { throw }; $rejected = $true }
    if (-not $rejected) { throw 'Unsafe adapter configuration was accepted.' }
  }
  Write-Output 'PASS BELINE test-service and explicit-timezone configuration boundaries.'
  $start = [Diagnostics.ProcessStartInfo]::new(); $start.FileName = (Resolve-Path -LiteralPath $NodeExe).Path
  $start.UseShellExecute = $false; $start.RedirectStandardInput = $true
  $start.ArgumentList.Add((Join-Path $PSScriptRoot 'bridge-test-server.cjs')); $start.ArgumentList.Add($fixture)
  $server = [Diagnostics.Process]::Start($start)
  $watch = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path -LiteralPath (Join-Path $fixture 'origin.json'))) { if ($watch.Elapsed.TotalSeconds -gt 10) { throw 'Synthetic server not ready.' }; Start-Sleep -Milliseconds 100 }
  $origin = (Get-Content -Raw -LiteralPath (Join-Path $fixture 'origin.json') | ConvertFrom-Json).origin
  & $exe install $name $root $data; if ($LASTEXITCODE -ne 0) { throw 'Install failed.' }; $installed = $true
  $first = Pair-Input @{ origin=$origin; pairingCode=('p' * 43); adapter='SIMULATOR' }
  if ($first -eq 0) { throw 'Lost pair response unexpectedly succeeded.' }
  if ((Pair-Input @{ retry=$true }) -ne 0) { throw 'Saved pair intent did not recover.' }
  Host-Action 'start'
  if ((Pair-Input @{ retry=$true }) -eq 0) { throw 'Pairing overlapped running service.' }
  $watch.Restart()
  do { $stats = Get-Content -Raw -LiteralPath (Join-Path $fixture 'stats.json') | ConvertFrom-Json
    if ($stats.results -gt 0) { break }; if ($watch.Elapsed.TotalSeconds -gt 20) { throw 'SEA simulator result not received.' }; Start-Sleep -Milliseconds 100
  } while ($true)
  Host-Action 'stop'; Host-Action 'start'; $watch.Restart()
  do { $stats = Get-Content -Raw -LiteralPath (Join-Path $fixture 'stats.json') | ConvertFrom-Json
    if ($stats.heartbeats -ge 2) { break }; if ($watch.Elapsed.TotalSeconds -gt 10) { throw 'Restart heartbeat not received.' }; Start-Sleep -Milliseconds 100
  } while ($true)
  Host-Action 'stop'
  $stats = Get-Content -Raw -LiteralPath (Join-Path $fixture 'stats.json') | ConvertFrom-Json
  if (-not $stats.stablePair -or -not $stats.authenticated -or -not $stats.stableResult -or $stats.pairs -ne 2 -or $stats.results -ne 1 -or $stats.heartbeats -lt 2) { throw 'Pair/authentication/restart invariants failed.' }
  $stats | ConvertTo-Json | Set-Content -Encoding utf8NoBOM -LiteralPath (Join-Path $EvidenceDir 'pair-smoke-safe.json')
  Host-Action 'uninstall'; $installed = $false
  if (Test-Path -LiteralPath (Join-Path $data 'credentials')) { throw 'Credentials survived uninstall.' }
  if (-not (Test-Path -LiteralPath (Join-Path $data 'journal\commands.sqlite'))) { throw 'Command journal was not preserved.' }
  Write-Output 'PASS synthetic SEA pairing recovery, heartbeat, command journal, restart and uninstall.'
} finally {
  if ($installed) { try { & $exe uninstall $name | Out-Null } catch { } }
  if ($server) { $server.StandardInput.Close(); if (-not $server.WaitForExit(5000)) { $server.Kill($true) }; $server.Dispose() }
  if (-not (Get-Service -Name $name -ErrorAction SilentlyContinue)) {
    foreach ($owned in @($root, $data, $fixture)) { if (Test-Path -LiteralPath $owned) { Remove-Item -LiteralPath $owned -Recurse -Force } }
  }
}
