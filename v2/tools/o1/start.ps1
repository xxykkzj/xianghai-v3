[CmdletBinding()]
param([Parameter(Mandatory)][ValidatePattern('^https://[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$')][string]$Origin)

. (Join-Path $PSScriptRoot 'common.ps1')

$lock = Enter-O1Lock -Create
$previousOrigin = $env:O1_ORIGIN
try {
    $env:O1_ORIGIN = $Origin.ToLowerInvariant()
    if (!(Test-Path -LiteralPath $o1EnvFile)) {
        # The PostgreSQL volume and encrypted application data need stable credentials.
        $keys = @('V2_DEV_DATABASE_PASSWORD', 'V2_UAT_MARKER', 'V2_DEV_SESSION_KEY',
            'V2_IDENTITY_ENCRYPTION_KEY', 'V2_IDENTITY_HMAC_KEY', 'V2_DRAFT_ENCRYPTION_KEY')
        $settings = foreach ($key in $keys) { "$key=$(New-O1Secret)" }
        $tempFile = Join-Path $o1Runtime ("compose-{0}.tmp" -f [Guid]::NewGuid())
        [IO.File]::WriteAllLines($tempFile, [string[]]$settings)
        [IO.File]::Move($tempFile, $o1EnvFile)
    }

    Invoke-O1Compose build app edge
    Invoke-O1Compose up --detach --wait --wait-timeout 120 postgres
    $password = New-O1Secret
    $result = Invoke-O1Compose -StandardInput $password run --rm --no-deps -T app node --import tsx tools/o1/bootstrap.ts
    switch ($result) {
        'O1_ADMIN_CREATED' { Write-Host "O1 administrator: o1-admin / $password" }
        'O1_ADMIN_EXISTS' { Write-Host 'O1 administrator already exists. Use its current password.' }
        default { throw 'Unexpected O1 bootstrap result.' }
    }
    $password = $null
    Invoke-O1Compose up --detach --no-build --wait --wait-timeout 180
    Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5180/api/health/ready' -TimeoutSec 10 | Out-Null
    Write-Host "O1 server ready at $env:O1_ORIGIN via Tailscale Serve."
} finally {
    $password = $null
    $env:O1_ORIGIN = $previousOrigin
    $lock.Dispose()
}
