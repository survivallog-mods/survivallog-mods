# ============ 预览秘钥：查看 / 更换 / 发布（v2.5.0） ============
# Usage:
#   .\set-preview-key.ps1                         查看本地秘钥，以及线上名单里的哈希是否与它一致
#   .\set-preview-key.ps1 -Publish                把本地秘钥的哈希写进桶根 suite.json（立刻生效）
#   .\set-preview-key.ps1 -Key <新秘钥> -Publish   换秘钥并立刻生效
#   .\set-preview-key.ps1 -Gen -Publish           自动生成 10 位口令并立刻生效
# 整个套件只有这一把秘钥：粉丝在面板里输入一次即可切到 preview；切回 release 不需要。
# 秘钥只是个门槛（挡住随手乱点、遇到问题又来找作者的人），不是安全机制——名单里只放它的 SHA-256。
# 本地秘钥文件：secrets\preview-key.txt（不入 git）。各发版脚本每次写名单都会顺手刷新哈希，
# 所以换秘钥后即使不跑 -Publish，下一次发版/发预览也会生效；-Publish 用于立刻生效。
param([string]$Key, [switch]$Gen, [switch]$Publish, [switch]$Yes, [switch]$DryRun)
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'suite-common.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Push-Location $env:TEMP
try {
    $keyPath = Join-Path $PSScriptRoot 'secrets\preview-key.txt'
    if ($Key -and $Gen) { throw '-Key 和 -Gen 只能给一个' }
    if ($Gen) {
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
        $bytes = New-Object byte[] 10
        [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
        $Key = -join ($bytes | ForEach-Object { $alphabet[$_ % $alphabet.Length] })
    }
    if ($Key) {
        $Key = $Key.Trim()
        if (-not $Key) { throw '秘钥不能为空' }
        if ($Key -match '\s') { throw '秘钥中间不能有空白' }
        if (-not $DryRun) {
            New-Item -ItemType Directory -Force -Path (Split-Path $keyPath) | Out-Null
            [IO.File]::WriteAllText($keyPath, $Key, (New-Object Text.UTF8Encoding($false)))
            Write-Host ('本地秘钥已保存：' + $Key + '  （发到粉丝群；文件 ' + $keyPath + ' 不入 git）')
        } else { Write-Host ('DRY-RUN：将把本地秘钥改为 ' + $Key) }
    }

    $local = ''
    if (Test-Path $keyPath) { $local = [IO.File]::ReadAllText($keyPath, [Text.Encoding]::UTF8).Trim() }
    $hash = Get-PreviewKeyHash
    $online = $null
    $suite = Read-SuiteOrEmpty
    if ($suite -and $suite.PSObject.Properties['previewKeyHash']) { $online = [string]$suite.previewKeyHash }
    Write-Host ''
    if ($local) { Write-Host ('本地秘钥：' + $local + '   哈希：' + $hash) }
    else { Write-Host '本地秘钥：没有（secrets\preview-key.txt 不存在）——面板不接受任何秘钥，预览未开放' }
    if ($online) { Write-Host ('线上名单：' + $(if ($online -eq $hash) { '哈希与本地一致' } else { '哈希与本地不一致（' + $online + '）' })) }
    else { Write-Host '线上名单：没有 previewKeyHash（预览未开放）' }

    if (-not $Publish) { exit 0 }
    if (-not $local) { throw '没有本地秘钥，没什么可发布的' }
    Write-Host ''
    Write-Host ('将把秘钥哈希写入 cos://sl/suite.json（' + $hash + '）')
    if (-not $DryRun -and -not $Yes) {
        $a = Read-Host '发布 ? [Y/N]'
        if ($a -notmatch '^[Yy]') { throw '已取消' }
    }
    if ($DryRun) { Write-Host 'DRY-RUN：未改动线上名单'; exit 0 }
    if (-not $suite) { $suite = [ordered]@{ mods = @() } }
    Set-SuitePreviewKeyHash $suite
    Save-Suite $suite
    Write-Host '=== 已发布：粉丝现在可以用这把秘钥切到 preview ==='
    if ($online -and $online -ne $hash) { Write-Host '提醒：旧秘钥已失效。已经处于 preview 的粉丝不受影响，下次切换要用新秘钥。' }
} catch { throw } finally { Pop-Location }
