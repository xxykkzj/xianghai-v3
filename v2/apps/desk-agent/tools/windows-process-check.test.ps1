# Pure synthetic contract cases; invoked by Windows acceptance before SCM mutation.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'windows-process-check.ps1')
$born = [datetime]::SpecifyKind([datetime]'2026-01-01T00:00:10', [DateTimeKind]::Utc)
$payload = 'C:\Program Files\合成 空格\runtime-synthetic\desk-agent.exe'
$parent = [pscustomobject]@{ ProcessId=4100; CreationDate=$born }
$service = [pscustomobject]@{ ProcessId=4100; State='Running' }
function Child([long]$Id, [object]$Created, [string]$Path = $payload, [long]$ParentId = 4100) {
    return [pscustomobject]@{ ProcessId=$Id; ParentProcessId=$ParentId; CreationDate=$Created; ExecutablePath=$Path }
}
function Check([bool]$Condition, [string]$Label) { if (-not $Condition) { throw "SCM_CONTRACT_FAILED $Label" } }
function Reject([scriptblock]$Action, [string]$Expected) {
    $rejected = $false
    try { & $Action | Out-Null } catch {
        if (-not $_.Exception.Message.StartsWith($Expected, [StringComparison]::Ordinal)) { throw 'SCM_CONTRACT_UNEXPECTED_FAILURE' }
        $rejected = $true
    }
    Check $rejected 'missing expected rejection'
}
$live = Child 4101 ($born.AddMilliseconds(1))
$old = Child 4001 ($born.AddSeconds(-1)) 'C:\synthetic-prior-owner.exe'
# A raw ParentProcessId assertion would reject this legitimate one-child tree (raw count 2).
$raw = @($old, $live)
Check ($raw.Count -eq 2) 'previous raw-count counterexample'
$tree = Resolve-ScmChildSnapshot $parent $raw $payload
Check ($tree.RawCount -eq 2 -and $tree.OlderCount -eq 1 -and $tree.CurrentCount -eq 1 -and $tree.Child.ProcessId -eq 4101) 'PID reuse classification'
$tree = Resolve-ScmChildSnapshot $parent @($live) $payload
Check ($tree.RawCount -eq 1 -and $tree.OlderCount -eq 0 -and $tree.CurrentCount -eq 1) 'normal child'
# Equal creation timestamps are possible at clock resolution boundaries and must
# remain real candidates. A second current child is never filtered by its path.
$equal = Child 4102 $born
Check ((Resolve-ScmChildSnapshot $parent @($equal) $payload).CurrentCount -eq 1) 'equal timestamps'
Reject { Resolve-ScmChildSnapshot $parent @() $payload } 'SCM_CHILD_CHECK_FAILED stage=CHILD_COUNT'
Reject { Resolve-ScmChildSnapshot $parent @($old) $payload } 'SCM_CHILD_CHECK_FAILED stage=CHILD_COUNT'
Reject { Resolve-ScmChildSnapshot $parent @($live, (Child 4102 ($born.AddSeconds(1)) 'C:\unexpected.exe')) $payload } 'SCM_CHILD_CHECK_FAILED stage=CHILD_COUNT'
Reject { Resolve-ScmChildSnapshot $parent @((Child 4101 ($born.AddSeconds(1)) 'C:\unexpected.exe')) $payload } 'SCM_CHILD_CHECK_FAILED stage=PAYLOAD_PATH'
Reject { Resolve-ScmChildSnapshot $parent @((Child 4101 $null)) $payload } 'SCM_CHILD_CHECK_FAILED stage=CHILD_TIME'
Reject { Resolve-ScmChildSnapshot $parent @((Child 4101 'not-a-date')) $payload } 'SCM_CHILD_CHECK_FAILED stage=CHILD_TIME'
Reject { Resolve-ScmChildSnapshot $parent @((Child 4101 $born $payload 4999)) $payload } 'SCM_CHILD_CHECK_FAILED stage=CHILD_IDENTITY'
Reject { Resolve-ScmChildSnapshot $parent @($live, $live) $payload } 'SCM_CHILD_CHECK_FAILED stage=CHILD_IDENTITY'
Reject { Resolve-ScmChildSnapshot ([pscustomobject]@{ ProcessId=4100 }) @($live) $payload } 'SCM_CHILD_CHECK_FAILED stage=HOST_IDENTITY'
Assert-ScmHostUnchanged $parent $parent $service
Reject { Assert-ScmHostUnchanged $parent ([pscustomobject]@{ ProcessId=4200; CreationDate=$born }) $service } 'SCM_HOST_CHECK_FAILED stage=HOST_ID'
Reject { Assert-ScmHostUnchanged $parent ([pscustomobject]@{ ProcessId=4100; CreationDate=$born.AddSeconds(1) }) $service } 'SCM_HOST_CHECK_FAILED stage=HOST_TIME'
Reject { Assert-ScmHostUnchanged $parent $null $service } 'SCM_HOST_CHECK_FAILED stage=HOST_ID'
Reject { Assert-ScmHostUnchanged $parent $parent ([pscustomobject]@{ ProcessId=4100; State='Stopped' }) } 'SCM_HOST_CHECK_FAILED stage=SERVICE_STATE'
Reject { Assert-ScmHostUnchanged $parent $parent ([pscustomobject]@{ ProcessId=0; State='Running' }) } 'SCM_HOST_CHECK_FAILED stage=HOST_ID'
Write-Output 'PASS DEV-01 DEV-06 synthetic SCM process identity contract: 18 cases; original CI cause remains unproven.'
