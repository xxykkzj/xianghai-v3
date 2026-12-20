# Classify only the current SCM host's actual direct children.
# Win32_Process.ParentProcessId can refer to a reused PID. A child created before
# the current host is therefore not its child; missing times are never ignored.
# https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-process
Set-StrictMode -Version Latest
function Get-ScmProcessProperty([object]$Process, [string]$Name) {
    if ($null -eq $Process) { return $null }
    $property = $Process.PSObject.Properties[$Name]
    if ($null -eq $property) { return $null }
    return $property.Value
}
function Get-ScmCreationTicks([object]$Process) {
    $created = Get-ScmProcessProperty $Process 'CreationDate'
    if ($created -isnot [datetime] -or $created -eq [datetime]::MinValue) {
        throw 'SCM_PROCESS_TIME_INVALID'
    }
    return $created.ToUniversalTime().Ticks
}
function Get-ScmProcessId([object]$Process, [string]$Field = 'ProcessId') {
    $value = Get-ScmProcessProperty $Process $Field
    if ($null -eq $value -or $value -is [bool]) { throw 'SCM_PROCESS_ID_INVALID' }
    $number = 0L
    if (-not [long]::TryParse([string]$value, [ref]$number) -or $number -le 0 -or $number -gt [uint32]::MaxValue) {
        throw 'SCM_PROCESS_ID_INVALID'
    }
    return $number
}
function Resolve-ScmChildSnapshot([object]$HostProcess, [object[]]$Candidates, [string]$ExpectedPayload) {
    $rawCount = @($Candidates).Count; $olderCount = 0; $current = @()
    $stage = 'HOST_IDENTITY'
    try {
        $hostId = Get-ScmProcessId $HostProcess
        $hostCreated = Get-ScmCreationTicks $HostProcess
        $seen = [Collections.Generic.HashSet[long]]::new()
        foreach ($candidate in $Candidates) {
            $stage = 'CHILD_IDENTITY'
            $childId = Get-ScmProcessId $candidate
            if (-not $seen.Add($childId) -or (Get-ScmProcessId $candidate 'ParentProcessId') -ne $hostId) {
                throw 'SCM_PROCESS_RELATION_INVALID'
            }
            $stage = 'CHILD_TIME'
            $childCreated = Get-ScmCreationTicks $candidate
            if ($childCreated -lt $hostCreated) { $olderCount++; continue }
            $current += $candidate
        }
        $stage = 'CHILD_COUNT'
        if ($current.Count -ne 1) { throw 'SCM_CHILD_COUNT_INVALID' }
        $stage = 'PAYLOAD_PATH'
        $actualPayload = Get-ScmProcessProperty $current[0] 'ExecutablePath'
        if ([string]::IsNullOrEmpty($ExpectedPayload) -or $actualPayload -isnot [string] -or
            -not [string]::Equals($actualPayload, $ExpectedPayload, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'SCM_CHILD_PAYLOAD_INVALID'
        }
        return [pscustomobject]@{ Child=$current[0]; RawCount=$rawCount; OlderCount=$olderCount; CurrentCount=$current.Count }
    } catch {
        $failure = [InvalidOperationException]::new("SCM_CHILD_CHECK_FAILED stage=$stage candidates=$rawCount older=$olderCount current=$($current.Count)")
        $failure.Data['RawCount'] = $rawCount
        $failure.Data['OlderCount'] = $olderCount
        $failure.Data['CurrentCount'] = $current.Count
        throw $failure
    }
}
function Assert-ScmHostUnchanged([object]$Before, [object]$After, [object]$Service) {
    $stage = 'SERVICE_STATE'
    try {
        if ((Get-ScmProcessProperty $Service 'State') -cne 'Running') { throw 'SCM_SERVICE_NOT_RUNNING' }
        $stage = 'HOST_ID'
        $hostId = Get-ScmProcessId $Before
        if ((Get-ScmProcessId $After) -ne $hostId -or (Get-ScmProcessId $Service) -ne $hostId) {
            throw 'SCM_HOST_CHANGED'
        }
        $stage = 'HOST_TIME'
        if ((Get-ScmCreationTicks $Before) -ne (Get-ScmCreationTicks $After)) { throw 'SCM_HOST_CHANGED' }
    } catch {
        throw "SCM_HOST_CHECK_FAILED stage=$stage"
    }
}
