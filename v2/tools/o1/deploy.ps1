#Requires -Version 7.0
[CmdletBinding(DefaultParameterSetName = 'Deploy')]
param(
    [string]$Ip,
    [string]$Key = '~/.ssh/xianghai_hk_ed25519',
    [Parameter(ParameterSetName = 'Status')][switch]$Status,
    [Parameter(ParameterSetName = 'Down')][switch]$Down,
    [Parameter(ParameterSetName = 'Demo', Mandatory)][switch]$Demo,
    [Parameter(ParameterSetName = 'Providers', Mandatory)][ValidateNotNullOrEmpty()][string]$Providers,
    [Parameter(ParameterSetName = 'Deploy')][switch]$TestTls,
    [Parameter(ParameterSetName = 'Help')][switch]$Help,
    [Parameter(ParameterSetName = 'Deploy')][ValidateNotNullOrEmpty()][string]$Domain
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($Help) {
    @'
仅用于 O1 合成测试。准备 Ubuntu 24.04 专用服务器，绑定 root SSH 公钥，
放行 TCP 22、80、443。Windows 需 PowerShell 7、OpenSSH 和 tar。
在仓库根目录运行，首次连接请核对 SSH 主机指纹。
  pwsh v2/tools/o1/deploy.ps1 -Ip <公网IPv4> -Key ~/.ssh/xianghai_hk_ed25519
  pwsh v2/tools/o1/deploy.ps1 -Ip <公网IPv4> -Domain <host>  # A 记录须指向该 IP
默认使用上述私钥。服务器安装 Docker 并构建，低内存时临时借用 3 GiB 磁盘做交换空间。
打开输出中的登录地址，首次 o1-admin 密码在服务器 /opt/xianghai-o1/admin-account.txt。默认地址为 https://<公网IPv4>.sslip.io/login 。
更新代码或切换域名时重跑部署命令。用 -Ip <公网IPv4> -Status 查看状态和地址，-Down 停服保留数据。
升级后用 -Ip <公网IPv4> -Demo 迁移旧演示审批并追加演示数据。演示账号初始密码只存 /opt/xianghai-o1/demo-accounts.txt。
-Ip <公网IPv4> -Providers v2/.runtime/providers.env 更新测试应用。配置文件只放 .runtime/。每行 KEY=value，不加引号。MODE 用 official 或 disabled。
仅接受 V2_DINGTALK_ 的 MODE、CLIENT_ID、CLIENT_SECRET、CORP_ID、AGENT_ID 和 V2_WECHAT_ 的 MODE、APP_ID、APP_SECRET。
钉钉登录走 API，Stream 审批订阅、补拉和工作通知走 worker。微信小程序登录只走 API。
-TestTls 仅供本机 CI，使用内部证书。服务器密钥保存在 /opt/xianghai-o1/runtime.env。
'@
    return
}

if ($Ip -notmatch '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' -or ([ipaddress]$Ip).ToString() -cne $Ip) {
    throw '请用 -Ip 指定服务器 IPv4 地址，详见 -Help。'
}
if ($TestTls -and $Ip -ne '127.0.0.1') { throw '-TestTls 仅限本机 CI。' }

$address = "$Ip.sslip.io"
if ($Domain) {
    $address = $Domain.ToLowerInvariant()
    $label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    if ($address.Length -gt 253 -or $address -cnotmatch "\A(?:$label\.)+$label\z" -or
        [Uri]::CheckHostName($address) -ne [UriHostNameType]::Dns) {
        throw '请用 -Domain 指定域名，例如 o1.test。'
    }

    try {
        $ipv4 = [Net.Dns]::GetHostAddresses($address) | Where-Object AddressFamily -eq InterNetwork
    } catch [Net.Sockets.SocketException] {
        $ipv4 = @()
    }
    if (-not $ipv4 -or ($ipv4 | Where-Object IPAddressToString -ne $Ip)) {
        throw "先把 $address 的 A 记录改成 $Ip"
    }
}

$identity = (Resolve-Path -LiteralPath $Key).ProviderPath
$options = @('-i', $identity, '-o', 'IdentitiesOnly=yes', '-o', 'ServerAliveInterval=30')
$target = "root@$Ip"
function Invoke-O1Remote([string]$Command) {
    & ssh @options $target $Command
    if ($LASTEXITCODE -ne 0) { throw "O1 SSH 操作失败（退出码 $LASTEXITCODE）。" }
}

if ($Providers) {
    $entries = [Collections.Generic.Dictionary[string,string]]::new()
    foreach ($line in [IO.File]::ReadAllLines((Resolve-Path -LiteralPath $Providers).ProviderPath)) {
        if ($line -match '^\s*(#|$)') { continue }
        if ($line -cnotmatch '\A(V2_(?:DINGTALK_(?:MODE|CLIENT_ID|CLIENT_SECRET|CORP_ID|AGENT_ID)|WECHAT_(?:MODE|APP_ID|APP_SECRET)))=([a-zA-Z0-9_./+=-]{1,256})\z' -or
            -not $entries.TryAdd($Matches[1], $Matches[2])) {
            throw '测试应用配置包含非白名单键、重复键或格式错误。'
        }
    }
    if (!$entries.Count) { throw '测试应用配置为空。' }
    # Keep credentials out of process arguments, logs and the deployment archive.
    $entries.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" } |
        & ssh @options -T $target 'bash /opt/xianghai-o1/server.sh providers'
    if ($LASTEXITCODE -ne 0) { throw 'O1 测试应用配置失败。' }
    return
}

if ($Status -or $Down -or $Demo) {
    $action = if ($Status) { 'status' } elseif ($Demo) { 'demo' } else { 'down' }
    Invoke-O1Remote "bash /opt/xianghai-o1/server.sh $action"
    return
}

# Only ship build inputs, never the checkout, local credentials or generated data.
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$inputs = @(
    '.dockerignore', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json', 'tsconfig.base.json',
    'apps/desk-agent/package.json', 'apps/miniprogram/package.json',
    'apps/api/tsup.config.ts', 'apps/web/index.html', 'apps/web/vite.config.ts', 'apps/web/tsconfig.json',
    'packages/db/migrations', 'tools/ops/src', 'tools/ops/deploy/Dockerfile', 'tools/ops/deploy/Caddyfile',
    'tools/ops/deploy/compose.yml', 'tools/o1/bootstrap.ts', 'tools/o1/demo.ts', 'tools/o1/demo-approvals.ts',
    'tools/o1/compose.yaml', 'tools/o1/server.sh'
)
foreach ($package in 'apps/api','apps/web','packages/contracts','packages/db','packages/domain',
                     'packages/providers','packages/simulators','tools/uat-data') {
    $inputs += "$package/package.json", "$package/src"
}
$runtime = [IO.Directory]::CreateDirectory((Join-Path $root '.runtime'))
$archive = Join-Path $runtime.FullName "o1-$([guid]::NewGuid()).tar.gz"
$manifest = "$archive.files"
try {
    # 用清单避免 Windows 命令行长度限制，也避免把源码旁的私有配置打进构建上下文。
    $files = foreach ($inputPath in $inputs) {
        $item = Get-Item -LiteralPath (Join-Path $root $inputPath) -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '构建输入不能是链接。' }
        if (-not $item.PSIsContainer) {
            $inputPath
            continue
        }
        $extensions = if ($inputPath -eq 'packages/db/migrations') { '.sql' }
            elseif ($inputPath -eq 'apps/web/src') { '.ts', '.vue', '.css' }
            else { '.ts' }
        foreach ($file in Get-ChildItem -LiteralPath $item.FullName -File -Recurse) {
            if ($file.Extension -cnotin $extensions -or $file.Name -like '*.test.ts' -or
                ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
            $relative = [IO.Path]::GetRelativePath($root, $file.FullName).Replace('\', '/')
            if ($relative -notmatch '/(integration|node_modules|[.][^/]+)/' -and $relative -cmatch '\A[a-zA-Z0-9_./-]+\z') {
                $relative
            }
        }
    }
    [IO.File]::WriteAllText($manifest, ($files -join "`n") + "`n", [Text.UTF8Encoding]::new($false))
    & tar -czf $archive -C $root -T $manifest
    if ($LASTEXITCODE -ne 0) { throw 'O1 打包失败。' }
    $stage = Invoke-O1Remote 'mktemp -d /tmp/xianghai-o1.XXXXXXXXXX'
    if ($stage -isnot [string] -or $stage -cnotmatch '^/tmp/xianghai-o1\.[a-zA-Z0-9]{10}$') {
        throw '服务器未返回有效临时目录。'
    }
    & scp @options $archive "${target}:$stage/source.tar.gz"
    if ($LASTEXITCODE -ne 0) {
        Invoke-O1Remote "rm -f -- $stage/source.tar.gz; rmdir $stage"
        throw 'O1 上传失败。'
    }
    $issuer = if ($TestTls) { 'internal' } else { 'acme' }
    # Normalize SQL before hashing so Windows and Linux releases agree on migration checksums.
    Invoke-O1Remote "set -eu; trap 'rm -rf -- $stage' EXIT; cd $stage; tar -xzf source.tar.gz; rm source.tar.gz; sed -i 's/\r$//' tools/o1/server.sh packages/db/migrations/*.sql; bash tools/o1/server.sh deploy $address $issuer"
} finally {
    [IO.File]::Delete($manifest)
    [IO.File]::Delete($archive)
}
