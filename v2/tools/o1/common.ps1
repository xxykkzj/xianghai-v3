$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$o1Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$o1Runtime = Join-Path $o1Root '.runtime\o1'
$o1EnvFile = Join-Path $o1Runtime 'compose.env'

function Enter-O1Lock {
    param([switch]$Create)
    foreach ($directory in @((Join-Path $o1Root '.runtime'), $o1Runtime)) {
        if (!(Test-Path -LiteralPath $directory)) {
            if (!$Create) { return }
            New-Item -Path $directory -ItemType Directory -Force | Out-Null
        }
        $item = Get-Item -LiteralPath $directory -Force
        if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Unsafe O1 runtime directory: $directory"
        }
    }
    $lockPath = Join-Path $o1Runtime 'compose.lock'
    foreach ($path in @($lockPath, $o1EnvFile)) {
        if (Test-Path -LiteralPath $path) {
            $item = Get-Item -LiteralPath $path -Force
            if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "Unsafe O1 runtime file: $path"
            }
        }
    }
    [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
}

function New-O1Secret {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
        [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    } finally {
        $rng.Dispose()
    }
}

function Invoke-O1Compose {
    param([string]$StandardInput)

    $composeArgs = @('--context', 'desktop-linux', 'compose', '--project-name', 'xianghai-o1',
        '--project-directory', $o1Root, '--env-file', $o1EnvFile,
        '--file', (Join-Path $o1Root 'compose.yaml'), '--file', (Join-Path $PSScriptRoot 'compose.yaml'))
    if ($PSBoundParameters.ContainsKey('StandardInput')) {
        $StandardInput | & docker @composeArgs @args
    } else {
        & docker @composeArgs @args
    }
    if ($LASTEXITCODE -ne 0) { throw "O1 Docker Compose failed (exit $LASTEXITCODE)." }
}
