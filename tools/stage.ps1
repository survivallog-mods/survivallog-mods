param(
    [Parameter(Mandatory=$true)][string]$Mod,
    [ValidateSet('preview')][string]$Stage,
    [switch]$Remove,
    [switch]$Yes,
    [switch]$DryRun,
    [switch]$Force
)
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'suite-common.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Read-TextFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { throw ('文件不存在：' + $Path) }
    return [IO.File]::ReadAllText($Path)
}

function Get-PreviewPaths {
    $root = Get-PreviewRoot
    $obj  = 'cos://sl/preview/' + (Get-PreviewKeyHash)
    if (-not $root -or -not $obj) { throw '预览区路径计算失败：预览秘钥文件不可读' }
    return [pscustomobject]@{ Root = $root; Obj = $obj }
}

function Get-PreviewCleanup {
    param($Pv, [string]$Mod)
    $hasUpd  = [bool](Read-CosJsonOptional ($Pv.Root + '/mods/' + $Mod + '/update.json'))
    $hasVers = [bool](Read-CosJsonOptional ($Pv.Root + '/mods/' + $Mod + '/versions.json'))
    $suite = Read-CosJsonOptional ($Pv.Root + '/suite.json')
    $hasRow = $false
    if ($suite) { $hasRow = (@($suite.mods | Where-Object { $_ -and $_.mod -eq $Mod }).Count -gt 0) }
    $lines = @()
    if ($hasVers) { $lines += ('将删除：' + $Pv.Obj + '/mods/' + $Mod + '/versions.json') }
    else { $lines += '预览区 versions.json 不存在，跳过' }
    if ($hasRow) { $lines += ('将从预览 suite.json 移除 ' + $Mod + ' 行（文件保留）') }
    else { $lines += ('预览 suite.json 无 ' + $Mod + ' 行，跳过') }
    if ($hasUpd) { $lines += ('将删除：' + $Pv.Obj + '/mods/' + $Mod + '/update.json') }
    else { $lines += '预览区 update.json 不存在，跳过' }
    return [pscustomobject]@{ HasVers = $hasVers; HasRow = $hasRow; HasUpd = $hasUpd; None = (-not $hasVers -and -not $hasRow -and -not $hasUpd); Lines = $lines }
}

function Remove-PreviewEntries {
    param($Cleanup, $Pv, [string]$Mod)
    if ($Cleanup.HasVers) { Remove-CosObject ($Pv.Obj + '/mods/' + $Mod + '/versions.json') }
    if ($Cleanup.HasRow) { Remove-SuiteRow -Mod $Mod -SuiteUrl ($Pv.Root + '/suite.json') -CosObject ($Pv.Obj + '/suite.json') }
    if ($Cleanup.HasUpd) { Remove-CosObject ($Pv.Obj + '/mods/' + $Mod + '/update.json') }
}

Push-Location $env:TEMP
try {
    $keyPath = Join-Path $PSScriptRoot 'secrets\preview-key.txt'
    $pv = $null
    if (Test-Path $keyPath) { $pv = Get-PreviewPaths }
    $repo = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) $Mod
    $real = [IO.Directory]::GetDirectories((Split-Path $repo -Parent)) | Where-Object { $_ -ieq $repo } | Select-Object -First 1
    if ($real) { $repo = $real; $Mod = Split-Path $real -Leaf }

    if ($Remove) {
        if (-not $pv) { Write-Host '该 mod 不在预览区（预览区尚未初始化）'; exit 0 }
        $cleanup = Get-PreviewCleanup $pv $Mod
        if ($cleanup.None) { Write-Host '该 mod 不在预览区'; exit 0 }
        if (-not $cleanup.HasUpd) { Write-Host ('预览区有 ' + $Mod + ' 的残留记录，仅清理') }
        $cleanup.Lines | ForEach-Object { Write-Host $_ }
        if (-not $DryRun -and -not $Yes) {
            $a = Read-Host ('把 ' + $Mod + ' 撤出预览区 ? [Y/N]')
            if ($a -notmatch '^[Yy]') { throw '已取消' }
        }
        if ($DryRun) { Write-Host 'DRY-RUN：未删除'; exit 0 }
        Remove-PreviewEntries $cleanup $pv $Mod
        Write-Host ('=== ' + $Mod + ' 已撤出预览区 ===')
        exit 0
    }

    if (-not (Test-Path -LiteralPath $repo -PathType Container)) { throw ('仓不存在：' + $repo) }
    $proj = Join-Path $repo ('SurvivalLog.' + $Mod)
    $csproj = Join-Path $proj ('SurvivalLog.' + $Mod + '.csproj')
    $ver = [regex]::Match((Read-TextFile $csproj), '<Version>([\d.]+)</Version>').Groups[1].Value
    if (-not $ver) { throw ('无法从 csproj 读取 <Version>：' + $csproj) }
    $logTxt = Read-TextFile (Join-Path $proj 'CHANGELOG.md')
    if ($logTxt -match '##\s*v<') { throw 'CHANGELOG.md 仍有 ## v< 占位节：占位节未改成作者定号' }
    if ($logTxt -notmatch (('##\s*v' + [regex]::Escape($ver)) + '\b')) { throw ('CHANGELOG.md 缺 v' + $ver + ' 节：缺本版更新说明') }
    $dirty = @(git -C $repo status --porcelain)
    if ($LASTEXITCODE -ne 0) { throw ('git status 失败：' + $repo) }
    $blocking = @($dirty | Where-Object { $_ -notmatch 'CHANGELOG\.md\s*$' })
    if ($blocking.Count -gt 0) {
        $blocking | ForEach-Object { Write-Host ('  ' + $_) }
        throw '工作区不干净：先提交或暂存上面列出的文件（CHANGELOG.md 除外）'
    }
    git -C $repo rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '有未推送的提交（当前分支没有上游分支）：先 git push -u origin' }
    git -C $repo fetch origin --quiet
    if ($LASTEXITCODE -ne 0) { throw ('git fetch origin 失败：' + $repo) }
    $ahead = git -C $repo rev-list --count '@{u}..HEAD'
    if ($LASTEXITCODE -ne 0) { throw ('git rev-list 失败：' + $repo) }
    if ("$ahead".Trim() -ne '0') { throw ('有未推送的提交（' + "$ahead".Trim() + ' 个）：先 git push') }
    $pub = Read-CosJsonOptional ($cosBase + '/mods/' + $Mod + '/update.json')
    if ($pub) {
        $cur = [version]$ver
        $pubVer = [version]$pub.version
        if (-not $cur -or -not $pubVer) { throw ('版本号无法解析：仓内 v' + $ver + ' / 公开 v' + $pub.version) }
        if ($cur -le $pubVer) { throw ('版本不高于公开版本：v' + $ver + ' <= 公开 v' + $pub.version) }
    }
    $ledger = $null
    if ($pv) { $ledger = Read-CosJsonOptional ($pv.Root + '/mods/' + $Mod + '/versions.json') }
    if (-not $Force -and $ledger) {
        foreach ($r in @($ledger.versions)) {
            if ($r -and ([string]$r.version -eq $ver)) {
                $psuite = Read-CosJsonOptional ($pv.Root + '/suite.json')
                $inSuite = $false
                if ($psuite) { $inSuite = (@($psuite.mods | Where-Object { $_ -and $_.mod -eq $Mod -and ([string]$_.version -eq $ver) }).Count -gt 0) }
                if ($inSuite) { throw ('该版本已发到预览区，重新发布请升版本号（-Force 会覆盖粉丝已装的预览包）') }
                throw '上次上传中断：加 -Force 续传'
            }
        }
    }

    powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'release.ps1') -PackageOnly
    if ($LASTEXITCODE -ne 0) { throw ('打包失败：release.ps1 -PackageOnly 退出码 ' + $LASTEXITCODE) }
    $asset = 'SurvivalLog.' + $Mod + '_v' + $ver + '.zip'
    $updatePath = Join-Path $env:TEMP 'update.json'
    $upd = Read-TextFile $updatePath | ConvertFrom-Json
    if (-not $upd -or $upd.version -ne $ver -or $upd.asset -ne $asset) { throw ('打包产物 update.json 与 csproj 不符：期望 version=' + $ver + ' asset=' + $asset + '，实际 version=' + $upd.version + ' asset=' + $upd.asset) }
    $zip = Join-Path $repo ('release\' + $asset)

    if (-not $pv) {
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
        $bytes = New-Object byte[] 10
        [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
        $pass = -join ($bytes | ForEach-Object { $alphabet[$_ % $alphabet.Length] })
        [IO.File]::WriteAllText($keyPath, $pass, (New-Object Text.UTF8Encoding($false)))
        Write-Host ('预览秘钥：' + $pass + '（只显示这一次，请发到粉丝群）')
        $pv = Get-PreviewPaths
    }
    $rows = New-Object System.Collections.Generic.List[object]
    foreach ($r in @($ledger.versions)) { if ($null -eq $r) { continue }; if ([string]$r.version -ne $ver) { $rows.Add($r) } }
    $commit = git -C $repo rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or "$commit" -notmatch '^[0-9a-f]{40,64}$') { throw ('读取构建 commit 失败：' + $repo) }
    $rows.Insert(0, [ordered]@{ version = $ver; date = (Get-Date -Format 'yyyy-MM-dd'); notes = $upd.notes; asset = $upd.asset; md5 = $upd.md5; gamekb = $upd.gamekb; commit = "$commit" })
    if ($ledger -is [pscustomobject] -and $ledger.PSObject.Properties['versions']) { $ledger.versions = $rows; $out = $ledger }
    else { $out = [ordered]@{ generatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); mod = $Mod; versions = $rows } }
    $versPath = Join-Path $env:TEMP ('versions_' + $Mod + '_preview.json')
    [IO.File]::WriteAllText($versPath, ($out | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))

    Write-Host ('发预览：' + $Mod + ' v' + $ver)
    Write-Host ('  ' + ('cos://sl/mods/' + $Mod + '/' + $asset))
    Write-Host ('  ' + ($pv.Obj + '/mods/' + $Mod + '/update.json'))
    Write-Host ('  ' + ($pv.Obj + '/mods/' + $Mod + '/versions.json'))
    Write-Host ('  ' + ($pv.Obj + '/suite.json'))
    if (-not $DryRun -and -not $Yes) {
        $a = Read-Host ('把 ' + $Mod + ' v' + $ver + ' 发到预览区 ? [Y/N]')
        if ($a -notmatch '^[Yy]') { throw '已取消' }
    }
    if ($DryRun) { Write-Host 'DRY-RUN：未上传'; exit 0 }

    Upload-File $zip ('cos://sl/mods/' + $Mod + '/' + $asset)
    Upload-File $updatePath ($pv.Obj + '/mods/' + $Mod + '/update.json')
    Upload-File $versPath ($pv.Obj + '/mods/' + $Mod + '/versions.json')
    Upsert-SuiteRow (New-SuiteRow $Mod $upd (Get-ModIdentity $Mod)) -SuiteUrl ($pv.Root + '/suite.json') -CosObject ($pv.Obj + '/suite.json') -EnsureV2
    Write-Host ('=== ' + $Mod + ' v' + $ver + ' 已发到预览区 ===')
    Write-Host ('提醒：套件发版时 version.json 的 pins 必须把 ' + $Mod + ' 钉在正式版本，否则安装器会打进预览版。')
} catch { throw } finally { Pop-Location }
