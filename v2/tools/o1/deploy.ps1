#Requires -Version 7.0
[CmdletBinding(DefaultParameterSetName = 'Deploy')]
param(
    [string]$Ip,
    [string]$Key = '~/.ssh/xianghai_hk_ed25519',
    [Parameter(ParameterSetName = 'Status')][switch]$Status,
    [Parameter(ParameterSetName = 'Down')][switch]$Down,
    [Parameter(ParameterSetName = 'Deploy')][switch]$TestTls,
    [Parameter(ParameterSetName = 'Help')][switch]$Help
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($Help) {
    @'
仅用于 O1 合成测试。准备 Ubuntu 24.04 专用服务器，绑定 root SSH 公钥，
放行 TCP 22、80、443。Windows 需 PowerShell 7、OpenSSH 和 tar。
在仓库根目录运行，首次连接请核对 SSH 主机指纹。
  pwsh v2/tools/o1/deploy.ps1 -Ip <公网IPv4> -Key ~/.ssh/xianghai_hk_ed25519
默认使用上述私钥。服务器安装 Docker 并构建，低内存时临时借用 3 GiB 磁盘做交换空间。
打开 https://<公网IPv4>.sslip.io/login ，保存首次显示的 o1-admin 密码。
更新代码后重跑原命令升级。追加 -Status 查看状态和地址，-Down 停服保留数据。
-TestTls 仅供本机 CI，使用内部证书。服务器密钥保存在 /opt/xianghai-o1/runtime.env。
'@
    return
}

if ($Ip -notmatch '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' -or ([ipaddress]$Ip).ToString() -cne $Ip) {
    throw '请用 -Ip 指定服务器 IPv4 地址，详见 -Help。'
}
if ($TestTls -and $Ip -ne '127.0.0.1') { throw '-TestTls 仅限本机 CI。' }

$identity = (Resolve-Path -LiteralPath $Key).ProviderPath
$options = @('-i', $identity, '-o', 'IdentitiesOnly=yes', '-o', 'ServerAliveInterval=30')
$target = "root@$Ip"
function Invoke-O1Remote([string]$Command) {
    & ssh @options $target $Command
    if ($LASTEXITCODE -ne 0) { throw "O1 SSH 操作失败（退出码 $LASTEXITCODE）。" }
}

if ($Status -or $Down) {
    $action = if ($Status) { 'status' } else { 'down' }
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
    'tools/ops/deploy/compose.yml', 'tools/o1/bootstrap.ts', 'tools/o1/compose.yaml', 'tools/o1/server.sh'
)
foreach ($package in 'apps/api','apps/web','packages/contracts','packages/db','packages/domain',
                     'packages/providers','packages/simulators','tools/uat-data') {
    $inputs += "$package/package.json", "$package/src"
}
$runtime = [IO.Directory]::CreateDirectory((Join-Path $root '.runtime'))
$archive = Join-Path $runtime.FullName "o1-$([guid]::NewGuid()).tar.gz"
try {
    & tar -czf $archive -C $root --exclude='.env*' --exclude='*.env' --exclude='*.pem' --exclude='*.key' `
        --exclude='node_modules' --exclude='*.test.ts' --exclude='integration' @inputs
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
    Invoke-O1Remote "set -eu; trap 'rm -rf -- $stage' EXIT; cd $stage; tar -xzf source.tar.gz; rm source.tar.gz; sed -i 's/\r$//' tools/o1/server.sh packages/db/migrations/*.sql; bash tools/o1/server.sh deploy $Ip.sslip.io $issuer"
} finally {
    [IO.File]::Delete($archive)
}
