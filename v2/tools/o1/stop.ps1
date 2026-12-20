[CmdletBinding()]
param([switch]$ClearData)

. (Join-Path $PSScriptRoot 'common.ps1')

$lock = Enter-O1Lock
if ($null -eq $lock) { return }
try {
    if (!(Test-Path -LiteralPath $o1EnvFile)) { return }
    if ($ClearData) {
        Invoke-O1Compose down --volumes
    } else {
        Invoke-O1Compose down
    }
} finally {
    $lock.Dispose()
}
