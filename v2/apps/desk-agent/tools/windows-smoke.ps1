# Run elevated on Windows, against this task's disposable service only.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Executable,
      [Parameter(Mandatory)][string]$FixtureExecutable,
      [Parameter(Mandatory)][string]$EvidenceDir)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
Set-StrictMode -Version Latest
if (-not $IsWindows) { throw 'Windows SCM acceptance requires Windows.' }
. (Join-Path $PSScriptRoot 'windows-process-check.ps1')
& (Join-Path $PSScriptRoot 'windows-process-check.test.ps1')
if (Test-Path -LiteralPath $EvidenceDir) { throw 'EvidenceDir must be new to preserve earlier results.' }
$null = New-Item -ItemType Directory -Path $EvidenceDir
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run elevated.' }
function Assert([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Invoke-HostCommand([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Host operation failed: $($Arguments[0]); exit=$LASTEXITCODE" }
}
function Wait-Until([scriptblock]$Predicate, [string]$Label, [int]$Seconds = 35) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do { if (& $Predicate) { return }; Start-Sleep -Milliseconds 100 } while ($clock.Elapsed.TotalSeconds -lt $Seconds)
    throw "Bounded wait failed: $Label"
}
function Assert-PrivateAcl([string]$Path, [bool]$AllowService) {
    $acl = Get-Acl -LiteralPath $Path
    Assert $acl.AreAccessRulesProtected "Inherited ACL at $Path"
    foreach ($rule in $acl.Access) {
        $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
        Assert ($sid -in @('S-1-5-18', 'S-1-5-32-544', 'S-1-3-4', $script:ServiceSid)) 'Unexpected principal on protected path'
        if ($sid -eq 'S-1-3-4') { Assert ($rule.FileSystemRights -eq [Security.AccessControl.FileSystemRights]::ReadPermissions) 'Owner can change ACL' }
        if ($sid -eq $script:ServiceSid) {
            Assert $AllowService 'Archived data still grants service access'
            Assert (($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ChangePermissions) -eq 0) 'Service can change ACL'
            Assert (($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::TakeOwnership) -eq 0) 'Service can take ownership'
        }
    }
}
foreach ($case in @(@{ Exe=$Executable; Fixture=$false }, @{ Exe=$FixtureExecutable; Fixture=$true })) {
    $exe = (Resolve-Path -LiteralPath $case.Exe).Path
    $name = 'XiangHaiDeskAgent-Test-' + [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $install = Join-Path $env:ProgramFiles "香海 桥接测试 $name"
    $data = Join-Path $env:ProgramData "香海 桥接测试 $name"
    $installed = $false
    $stage = 'INSTALL'
    $primaryError = $null; $diagnosticFailed = $false; $cleanupFailed = $false
    $observation = [ordered]@{ raw='not-read'; older='not-classified'; current='not-classified'; hostStable='not-checked' }
    try {
        Invoke-HostCommand $exe @('install', $name, $install, $data)
        $installed = $true
        $script:ServiceSid = ([Security.Principal.NTAccount]"NT SERVICE\$name").Translate([Security.Principal.SecurityIdentifier]).Value
        $service = Get-CimInstance Win32_Service -Filter "Name='$name'"
        Assert ($service.StartMode -eq 'Auto') 'Service is not configured for automatic startup'
        Assert ($service.StartName -eq 'NT AUTHORITY\LocalService') 'Unexpected service account'
        Assert ($service.PathName.StartsWith('"')) 'SCM executable path is not quoted'
        Assert-PrivateAcl $install $true
        Assert-PrivateAcl $data $true
        foreach ($directory in @('credentials', 'journal', 'logs')) { Assert-PrivateAcl (Join-Path $data $directory) $true }
        # A second install must refuse, even when supplied an existing directory.
        & $exe install $name $install $data 2>$null
        Assert ($LASTEXITCODE -ne 0) 'Repeated install overwrote an existing installation'
        # No secrets in arguments or environment. The fixture records only safe process facts.
        $stage = 'FIRST_START'
        Invoke-HostCommand $exe @('start', $name)
        $service = Get-CimInstance Win32_Service -Filter "Name='$name'"
        Assert ($service.State -eq 'Running') 'SCM did not reach RUNNING after child READY'
        $stage = 'FIRST_PROCESS_TREE'
        $firstHost = [int]$service.ProcessId
        Assert ($firstHost -gt 0) 'SCM_RUNNING_WITHOUT_HOST_PID'
        $hostProcess = @(Get-CimInstance Win32_Process -Filter "ProcessId=$firstHost" -Property ProcessId,CreationDate)
        Assert ($hostProcess.Count -eq 1) 'SCM_HOST_SNAPSHOT_MISSING'
        $payloads = @(Get-ChildItem -LiteralPath $install -Filter 'desk-agent.exe' -Recurse)
        Assert ($payloads.Count -eq 1) 'SCM_INSTALLED_PAYLOAD_NOT_UNIQUE'
        $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$firstHost" -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath)
        $observation.raw = $children.Count
        $tree = $null; $treeError = $null; $hostError = $null
        try {
            $tree = Resolve-ScmChildSnapshot $hostProcess[0] $children $payloads[0].FullName
            $observation.older = $tree.OlderCount; $observation.current = $tree.CurrentCount
        } catch {
            $treeError = $_
            foreach ($field in @(@('OlderCount','older'), @('CurrentCount','current'))) {
                if ($_.Exception.Data.Contains($field[0])) { $observation[$field[1]] = $_.Exception.Data[$field[0]] }
            }
        }
        # Check stable identity even after a child-classification failure so the
        # failed CI evidence distinguishes a count problem from a host exit.
        try {
            $observedService = Get-CimInstance Win32_Service -Filter "Name='$name'"
            $observedHost = @(Get-CimInstance Win32_Process -Filter "ProcessId=$firstHost" -Property ProcessId,CreationDate)
            Assert ($observedHost.Count -eq 1) 'SCM_HOST_SNAPSHOT_CHANGED'
            Assert-ScmHostUnchanged $hostProcess[0] $observedHost[0] $observedService
            $observation.hostStable = 'True'
        } catch { $hostError = $_; $observation.hostStable = 'False' }
        if ($treeError) { throw $treeError }
        if ($hostError) { throw $hostError }
        $firstChild = [int]$tree.Child.ProcessId
        $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object OwningProcess -in @($firstHost, $firstChild))
        Assert ($listen.Count -eq 0) 'Bridge opened an inbound TCP listener'
        $udp = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Where-Object OwningProcess -in @($firstHost, $firstChild))
        Assert ($udp.Count -eq 0) 'Bridge opened a UDP endpoint'
        $stage = 'LIFECYCLE'
        if ($case.Fixture) {
            # A different bundle must not operate on this service even with the correct prefix.
            & $Executable uninstall $name 2>$null
            Assert ($LASTEXITCODE -ne 0) 'Different distribution uninstalled this service'
            Assert ((Get-Service -Name $name).Status -eq 'Running') 'Ownership rejection changed service state'
            $probeFile = Join-Path $data 'journal\scm-probe.json'
            Wait-Until { Test-Path -LiteralPath $probeFile } 'fixture startup evidence'
            $probe = Get-Content -LiteralPath $probeFile -Raw | ConvertFrom-Json
            Assert ($probe.node -eq '24.21.0') 'Embedded Node version differs from build pin'
            Assert $probe.sea 'Child was not an embedded SEA'
            Assert ($probe.installWritable -eq $false) 'LocalService modified installed binaries'
            Assert ($probe.credentialAclMutable -eq $false) 'LocalService used file ownership to widen credential ACL'
            $grandchild = [int]$probe.grandchild
            Assert ($grandchild -gt 0) 'Fixture did not create a descendant'
            # Terminating only the host must kill both Node and its descendant through Job Object.
            Stop-Process -Id $firstHost -Force
            Wait-Until { -not (Get-Process -Id $firstChild, $grandchild -ErrorAction SilentlyContinue) } 'host crash kills entire job'
            Wait-Until { (Get-Service -Name $name).Status -eq 'Stopped' } 'SCM sees host crash'
            Invoke-HostCommand $exe @('start', $name)
        }
        Invoke-HostCommand $exe @('restart', $name)
        $restart = Get-CimInstance Win32_Service -Filter "Name='$name'"
        Assert ($restart.State -eq 'Running' -and [int]$restart.ProcessId -ne $firstHost) 'Restart did not create a new host'
        Invoke-HostCommand $exe @('stop', $name)
        Assert ((Get-Service -Name $name).Status -eq 'Stopped') 'SCM stop failed'
        if ($case.Fixture) {
            Assert (Test-Path -LiteralPath (Join-Path $data 'journal\stopped')) 'STOP was not delivered through stdin'
            # A child that ignores STOP must be killed within the host's bounded stop window.
            Set-Content -LiteralPath (Join-Path $data 'test-mode') -Value 'ignore-stop' -NoNewline
            Invoke-HostCommand $exe @('start', $name)
            $probe = Get-Content -LiteralPath (Join-Path $data 'journal\scm-probe.json') -Raw | ConvertFrom-Json
            $timer = [Diagnostics.Stopwatch]::StartNew()
            Invoke-HostCommand $exe @('stop', $name)
            Assert ($timer.Elapsed.TotalSeconds -lt 30) 'STOP exceeded bounded host budget'
            Wait-Until { -not (Get-Process -Id $probe.pid, $probe.grandchild -ErrorAction SilentlyContinue) } 'forced stop kills descendants'
            Set-Content -LiteralPath (Join-Path $data 'test-mode') -Value 'no-ready' -NoNewline
            & $exe start $name 2>$null
            Assert ($LASTEXITCODE -ne 0) 'SCM claimed RUNNING without READY'
            Assert ((Get-Service -Name $name).Status -eq 'Stopped') 'Failed readiness did not stop service'
            $probe = Get-Content -LiteralPath (Join-Path $data 'journal\scm-probe.json') -Raw | ConvertFrom-Json
            Wait-Until { -not (Get-Process -Id $probe.pid, $probe.grandchild -ErrorAction SilentlyContinue) } 'readiness failure closes job'
            Remove-Item -LiteralPath (Join-Path $data 'test-mode')
            $payload = @(Get-ChildItem -LiteralPath $install -Filter 'desk-agent.exe' -Recurse)[0].FullName
            $originalPayload = [IO.File]::ReadAllBytes($payload)
            try {
                [IO.File]::WriteAllBytes($payload, ($originalPayload + [byte]0))
                & $exe start $name 2>$null
                Assert ($LASTEXITCODE -ne 0) 'Corrupt extracted payload was started'
                Assert ((Get-Service -Name $name).Status -eq 'Stopped') 'Corrupt payload left service running'
            } finally { [IO.File]::WriteAllBytes($payload, $originalPayload) }
        }
        Set-Content -LiteralPath (Join-Path $data 'credentials\synthetic-test-only') -Value 'synthetic-not-a-real-credential'
        Set-Content -LiteralPath (Join-Path $data 'journal\preserve-unknown') -Value 'UNKNOWN synthetic operation'
        Invoke-HostCommand $exe @('uninstall', $name)
        $installed = $false
        Assert (-not (Get-Service -Name $name -ErrorAction SilentlyContinue)) 'SCM registration survived uninstall'
        Assert (-not (Test-Path -LiteralPath $install)) 'Installed runtime survived uninstall'
        Assert (-not (Test-Path -LiteralPath (Join-Path $data 'credentials'))) 'Credentials survived uninstall'
        Assert (Test-Path -LiteralPath (Join-Path $data 'journal\preserve-unknown')) 'Uninstall erased unresolved journal'
        Assert-PrivateAcl $data $false
        Write-Output "PASS DEV-01 DEV-06 SCM lifecycle, ACL, Unicode paths, no listener; fixture=$($case.Fixture)"
    } catch {
        $primaryError = $_
    } finally {
        # Diagnostic I/O must not replace the primary failure or prevent cleanup.
        try {
            Write-Output "SCM_CASE_END fixture=$($case.Fixture) stage=$stage"
            Write-Output "SCM_CHILD_SNAPSHOT fixture=$($case.Fixture) candidates=$($observation.raw) older=$($observation.older) current=$($observation.current) hostStable=$($observation.hostStable)"
            # Fixed native vocabulary only; never credentials or raw child logs.
            $hostLog = Join-Path $data 'logs\service.log'
            if (Test-Path -LiteralPath $hostLog) {
                $label = if ($case.Fixture) { 'fixture' } else { 'production' }
                $safeEvents = @(Get-Content -LiteralPath $hostLog | Where-Object {
                    $_ -match '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z (CHILD_READY|STOP_REQUESTED|STOP_BUDGET_EXPIRED|CHILD_EXIT|JOB_CLOSED|SERVICE_FAILED) code=\d+$'
                })
                foreach ($safeEvent in $safeEvents) { Write-Output "SCM_HOST_EVENT fixture=$($case.Fixture) $safeEvent" }
                $safeEvents | Set-Content -LiteralPath (Join-Path $EvidenceDir "$label-host-events.txt") -Encoding utf8NoBOM
            }
        } catch { $diagnosticFailed = $true; Write-Output 'SCM_SAFE_DIAGNOSTIC_FAILED' }
        try { if ($installed) { Invoke-HostCommand $exe @('uninstall', $name) } }
        catch { $cleanupFailed = $true; Write-Output 'SCM_OWN_SERVICE_CLEANUP_FAILED' }
        try {
            # These roots were uniquely created by this acceptance run, never a real installation.
            if (-not (Get-Service -Name $name -ErrorAction SilentlyContinue)) {
                if (Test-Path -LiteralPath $install) { Remove-Item -LiteralPath $install -Recurse -Force }
                if (Test-Path -LiteralPath $data) { Remove-Item -LiteralPath $data -Recurse -Force }
            }
        } catch { $cleanupFailed = $true; Write-Output 'SCM_OWN_DIRECTORY_CLEANUP_FAILED' }
    }
    if ($null -ne $primaryError) { throw $primaryError }
    if ($diagnosticFailed) { throw 'SCM_SAFE_DIAGNOSTIC_FAILED' }
    if ($cleanupFailed) { throw 'SCM_OWN_CLEANUP_FAILED' }
}

# Existing foreign service must survive install and uninstall attempts with an allowed test name.
$foreignName = 'XiangHaiDeskAgent-Test-' + [Guid]::NewGuid().ToString('N').Substring(0, 12)
$foreignInstall = Join-Path $env:ProgramFiles "香海 外部 $foreignName"
$foreignData = Join-Path $env:ProgramData "香海 外部 $foreignName"
$foreignPath = '"' + (Join-Path $env:SystemRoot 'System32\cmd.exe') + '" /c exit 0'
try {
    $null = New-Service -Name $foreignName -BinaryPathName $foreignPath -StartupType Manual
    & $Executable install $foreignName $foreignInstall $foreignData 2>$null
    Assert ($LASTEXITCODE -ne 0) 'Installation overwrote a foreign service'
    & $Executable uninstall $foreignName 2>$null
    Assert ($LASTEXITCODE -ne 0) 'Uninstall accepted a foreign ImagePath'
    $foreign = Get-CimInstance Win32_Service -Filter "Name='$foreignName'"
    Assert ($foreign.PathName -eq $foreignPath) 'Foreign service configuration was changed'
    Assert (-not (Test-Path -LiteralPath $foreignInstall)) 'Foreign service test created install directory'
    Assert (-not (Test-Path -LiteralPath $foreignData)) 'Foreign service test created data directory'
    Write-Output 'PASS DEV-01 foreign-service ownership rejection'
} finally {
    # Exactly the inert service created above; no generic stop/delete of an existing service.
    $foreign = Get-CimInstance Win32_Service -Filter "Name='$foreignName'"
    if ($foreign -and $foreign.PathName -eq $foreignPath) {
        $deleted = Invoke-CimMethod -InputObject $foreign -MethodName Delete
        Assert ($deleted.ReturnValue -eq 0) 'Foreign test service cleanup failed'
        Assert (-not (Get-Service -Name $foreignName -ErrorAction SilentlyContinue)) 'Foreign test service survived cleanup'
    }
}

# All assertions and cleanup succeeded. Expected native rejections must not become the script exit code.
exit 0
