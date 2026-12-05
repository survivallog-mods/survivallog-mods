# ============ 发预览版 / 撤出预览（v2.5.0 统一对象） ============
# Usage:
#   .\stage.ps1 -Mod <Mod> [-Yes] [-DryRun]            发预览
#   .\stage.ps1 -Mod <Mod> -Remove [-Yes] [-DryRun]    撤出预览
# 发预览：用该仓自己的 release.ps1 -PackageOnly 打包 → zip 传桶内 mods/<Mod>/ → 版本行（stage=preview）
# 并入桶根 suite.json 该 mod 条目的 versions[]。不建 GitHub release，不动 mods/<Mod>/update.json 与
# versions.json。粉丝在面板右上角「预览」里打开开关后才看得到预览版本。
# 转正 = 该仓照常 .\release.ps1：同版本行原地变成 stage=release，不用清理。
# 本脚本不替别的 mod 把关版本号、更新说明、git 状态——那是各仓 release.ps1 自己的事；同版本重发直接覆盖。
param(
    [Parameter(Mandatory=$true)][string]$Mod,
    [switch]$Remove,
    [switch]$Yes,
    [switch]$DryRun
)
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'suite-common.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Push-Location $env:TEMP
try {
    $repo = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) $Mod
    $real = [IO.Directory]::GetDirectories((Split-Path $repo -Parent)) | Where-Object { $_ -ieq $repo } | Select-Object -First 1
    if ($real) { $repo = $real; $Mod = Split-Path $real -Leaf }

    if ($Remove) {
        # 撤出预览：从桶根 suite.json 该 mod 条目的 versions[] 删掉全部 stage=preview 的版本行（zip 留在桶内）
        $suite = Read-SuiteOrEmpty
        $entry = $null
        if ($suite) { foreach ($m in @($suite.mods)) { if ($m -and [string]$m.mod -eq $Mod) { $entry = $m; break } } }
        $pv = @()
        if ($entry -and $entry.PSObject.Properties['versions']) { $pv = @($entry.versions | Where-Object { $_ -and [string]$_.stage -eq 'preview' }) }
        if ($pv.Count -eq 0) { Write-Host ('该 mod 没有预览版本：' + $Mod); exit 0 }
        foreach ($r in $pv) { Write-Host ('将从名单移除预览版本：' + $Mod + ' v' + $r.version) }
        if (-not $DryRun -and -not $Yes) {
            $a = Read-Host ('把 ' + $Mod + ' 的预览版本撤出名单 ? [Y/N]')
            if ($a -notmatch '^[Yy]') { throw '已取消' }
        }
        if ($DryRun) { Write-Host 'DRY-RUN：未改动'; exit 0 }
        $entry.versions = @($entry.versions | Where-Object { -not ($_ -and [string]$_.stage -eq 'preview') })
        Save-Suite $suite
        Write-Host ('=== ' + $Mod + ' 已撤出预览（已装的粉丝保持可用） ===')
        exit 0
    }

    if (-not (Test-Path -LiteralPath $repo -PathType Container)) { throw ('仓不存在：' + $repo) }
    $proj = Join-Path $repo ('SurvivalLog.' + $Mod)
    $csproj = Join-Path $proj ('SurvivalLog.' + $Mod + '.csproj')
    $ver = [regex]::Match([IO.File]::ReadAllText($csproj), '<Version>([\d.]+)</Version>').Groups[1].Value
    if (-not $ver) { throw ('无法从 csproj 读取 <Version>：' + $csproj) }

    powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'release.ps1') -PackageOnly
    if ($LASTEXITCODE -ne 0) { throw ('打包失败：release.ps1 -PackageOnly 退出码 ' + $LASTEXITCODE) }
    $asset = 'SurvivalLog.' + $Mod + '_v' + $ver + '.zip'
    $updatePath = Join-Path $env:TEMP 'update.json'
    $upd = [IO.File]::ReadAllText($updatePath) | ConvertFrom-Json
    if (-not $upd -or $upd.version -ne $ver -or $upd.asset -ne $asset) {
        throw ('打包产物 update.json 与 csproj 不符：期望 version=' + $ver + ' asset=' + $asset + '，实际 version=' + $upd.version + ' asset=' + $upd.asset)
    }
    $zip = Join-Path $repo ('release\' + $asset)

    Write-Host ('发预览：' + $Mod + ' v' + $ver)
    Write-Host ('  cos://sl/mods/' + $Mod + '/' + $asset)
    Write-Host ('  cos://sl/suite.json   ' + $Mod + ' 条目并入版本行 v' + $ver + '（stage=preview）')
    if (-not $DryRun -and -not $Yes) {
        $a = Read-Host ('把 ' + $Mod + ' v' + $ver + ' 发到预览 ? [Y/N]')
        if ($a -notmatch '^[Yy]') { throw '已取消' }
    }
    if ($DryRun) { Write-Host 'DRY-RUN：未上传'; exit 0 }

    & (Join-Path $PSScriptRoot 'sync-cos.ps1') -Mod $Mod -Zip $zip -UpdateJson $updatePath -Stage preview
    Write-Host ('=== ' + $Mod + ' v' + $ver + ' 已发到预览 ===')
    Write-Host ('提醒：套件发版时确认 suite\version.json 的 pins 把 ' + $Mod + ' 钉在正式版本，否则安装器会按仓内版本打进预览版。')
} catch { throw } finally { Pop-Location }
