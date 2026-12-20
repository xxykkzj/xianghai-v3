# Windows x64 build only. No network/download/runtime installer is invoked here.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$BundlePath,
      [Parameter(Mandatory)][string]$NodeExe,
      [Parameter(Mandatory)][string]$OutDir,
      [switch]$SkipSign)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
Set-StrictMode -Version Latest
if (-not $IsWindows) { throw 'Build on Windows x64 with the MSVC/Windows SDK developer environment.' }
$node = (Resolve-Path -LiteralPath $NodeExe).Path
$bundle = (Resolve-Path -LiteralPath $BundlePath).Path
$source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\native'))
if ([IO.Path]::GetExtension($bundle) -ne '.cjs') { throw 'Supply a bundled CommonJS .cjs entry; no external packages/native addons.' }
foreach ($tool in @('cl.exe', 'rc.exe', 'signtool.exe', 'dumpbin.exe')) { $null = Get-Command $tool -ErrorAction Stop }
$version = & $node -p 'process.versions.node + "/" + process.platform + "/" + process.arch'
if ($LASTEXITCODE -ne 0 -or $version -ne '24.21.0/win32/x64') { throw 'Build requires the pinned official Node 24.21.0 Windows x64 binary.' }
$out = [IO.Path]::GetFullPath($OutDir)
if (Test-Path -LiteralPath $out) { throw 'OutDir must be new; never overwrite a previous distribution.' }
$null = New-Item -ItemType Directory -Path $out
$work = Join-Path $out 'build'
$null = New-Item -ItemType Directory -Path $work
function Invoke-Build([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Build step failed: $([IO.Path]::GetFileName($Program)); exit=$LASTEXITCODE" }
}
Push-Location $work
try {
    $config = @{
        main=$bundle; output=(Join-Path $work 'desk-agent.blob');
        disableExperimentalSEAWarning=$true; useSnapshot=$false; useCodeCache=$false;
        execArgvExtension='none'; execArgv=@()
    }
    $config | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath 'sea-config.json' -Encoding utf8NoBOM
    Invoke-Build $node @('--experimental-sea-config', (Join-Path $work 'sea-config.json'))
    Copy-Item -LiteralPath $node -Destination 'desk-agent.exe'
    # SEA injection requires the PE certificate table to be empty, even for unsigned builds.
    Invoke-Build 'signtool.exe' @('remove', '/s', 'desk-agent.exe')
    Invoke-Build 'cl.exe' @('/nologo', '/std:c++20', '/EHsc', '/W4', '/MT', '/O2', '/utf-8',
        '/D_WIN32_WINNT=0x0A00', "/I$source", (Join-Path $source 'sea-inject.cpp'),
        '/Fe:sea-inject.exe', '/link', 'bcrypt.lib', 'advapi32.lib', 'shell32.lib', 'ole32.lib', 'uuid.lib')
    Invoke-Build (Join-Path $work 'sea-inject.exe') @((Join-Path $work 'desk-agent.exe'), (Join-Path $work 'desk-agent.blob'))
    $payloadHash = (Get-FileHash -LiteralPath 'desk-agent.exe' -Algorithm SHA256).Hash.ToLowerInvariant()
    "#pragma once`ninline constexpr wchar_t payloadHash[] = L`"$payloadHash`";" | Set-Content -LiteralPath 'payload-hash.h' -Encoding utf8NoBOM
    $resourcePath = (Join-Path $work 'desk-agent.exe').Replace('\', '\\')
    "#include <windows.h>`n101 RCDATA `"$resourcePath`"" | Set-Content -LiteralPath 'payload.rc' -Encoding unicode
    Invoke-Build 'rc.exe' @('/nologo', '/fo', 'payload.res', 'payload.rc')
    $distribution = Join-Path $out 'XiangHaiDeskAgent.exe'
    Invoke-Build 'cl.exe' @('/nologo', '/std:c++20', '/EHsc', '/W4', '/MT', '/O2', '/utf-8',
        '/D_WIN32_WINNT=0x0A00', "/I$source", "/I$work", (Join-Path $source 'service-host.cpp'),
        'payload.res', "/Fe:$distribution", '/link', 'bcrypt.lib', 'advapi32.lib', 'shell32.lib', 'ole32.lib', 'uuid.lib',
        '/MANIFEST:EMBED', ('/MANIFESTINPUT:' + (Join-Path $source 'service-host.manifest')))
    if (-not $SkipSign) {
        Invoke-Build 'signtool.exe' @('sign', '/a', '/fd', 'SHA256', $distribution)
    }
    $imports = & dumpbin.exe /DEPENDENTS $distribution (Join-Path $work 'desk-agent.exe')
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect PE dependencies.' }
    $imports | Set-Content -LiteralPath (Join-Path $out 'dependencies.txt') -Encoding utf8NoBOM
    if (($imports -join "`n") -match '(?i)(VCRUNTIME|MSVCP|node\.dll|libcrypto|libssl)') { throw 'Unexpected separately installed runtime dependency.' }
    @{
        node='24.21.0'; architecture='win32-x64';
        bundleSha256=(Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLowerInvariant();
        inputNodeSha256=(Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant();
        payloadSha256=$payloadHash;
        distributionSha256=(Get-FileHash -LiteralPath $distribution -Algorithm SHA256).Hash.ToLowerInvariant();
        distribution='XiangHaiDeskAgent.exe'; nativeRuntime='MSVC /MT';
        seaExecArgvExtension='none'; installDownloads=$false
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $out 'build-manifest.json') -Encoding utf8NoBOM
    Write-Output 'PASS Windows x64 distribution built; SCM execution still requires windows-smoke.ps1.'
} finally { Pop-Location }
