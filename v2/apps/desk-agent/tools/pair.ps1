[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Executable,
  [string]$ServiceName = 'XiangHaiDeskAgent',
  [string]$Origin,
  [switch]$Retry,
  [switch]$Simulator,
  [ValidateSet('DISABLED', 'SIMULATOR', 'BELINE')][string]$Adapter = 'DISABLED',
  [ValidateSet('Asia/Shanghai')][string]$BelineTimeZone
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows) { throw 'Pairing host requires Windows.' }
if ($ServiceName -notmatch '^XiangHaiDeskAgent(?:-Test-[A-Za-z0-9]{1,32})?$') { throw 'Invalid service name.' }
if ($Simulator) {
  if ($PSBoundParameters.ContainsKey('Adapter')) { throw 'Do not combine Simulator and Adapter.' }
  $Adapter = 'SIMULATOR'
}
if ($Adapter -eq 'BELINE' -and $ServiceName -match '^XiangHaiDeskAgent-Test-') { throw 'BELINE is not permitted in test services.' }
if ($Adapter -eq 'BELINE' -and -not $BelineTimeZone) { throw 'BELINE requires explicit BelineTimeZone Asia/Shanghai.' }
if ($Adapter -ne 'BELINE' -and $BelineTimeZone) { throw 'BelineTimeZone requires BELINE.' }
if ($Adapter -eq 'SIMULATOR' -and $ServiceName -notmatch '^XiangHaiDeskAgent-Test-') { throw 'Simulator requires an explicit isolated test service.' }
$pairText = $null
$secureCode = $null
$codePointer = [IntPtr]::Zero
$process = $null
try {
  if ($Retry) {
    if ($Origin -or $Simulator -or $PSBoundParameters.ContainsKey('Adapter') -or $BelineTimeZone) { throw 'Retry uses only the already protected local pairing intent.' }
    $pairText = @{ retry = $true } | ConvertTo-Json -Compress
  } else {
    if (-not $Origin) { throw 'Specify the HTTPS server origin.' }
    $secureCode = Read-Host 'Pairing code (not recorded in command history)' -AsSecureString
    $codePointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureCode)
    $pairInput = @{ origin = $Origin; pairingCode = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($codePointer); adapter = $Adapter }
    if ($BelineTimeZone) { $pairInput.belineTimeZone = $BelineTimeZone }
    $pairText = $pairInput | ConvertTo-Json -Compress
    $pairInput = $null
  }
  $start = [Diagnostics.ProcessStartInfo]::new()
  $start.FileName = (Resolve-Path -LiteralPath $Executable).Path
  $start.UseShellExecute = $false
  $start.RedirectStandardInput = $true
  $start.ArgumentList.Add('pair'); $start.ArgumentList.Add($ServiceName)
  $process = [Diagnostics.Process]::Start($start)
  $process.StandardInput.WriteLine($pairText); $process.StandardInput.Close()
  if (-not $process.WaitForExit(140000)) { $process.Kill($true); throw 'Pairing timed out; retry the saved intent.' }
  if ($process.ExitCode -ne 0) { throw 'Pairing did not complete. The local intent is retained for Retry.' }
} finally {
  if ($codePointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($codePointer) }
  if ($secureCode) { $secureCode.Dispose() }
  $pairText = $null
  $pairInput = $null
  if ($process) { $process.Dispose() }
}
