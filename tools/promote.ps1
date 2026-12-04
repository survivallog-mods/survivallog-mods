param(
    [Parameter(Mandatory=$true)][string]$Mod,
    [switch]$Yes,
    [switch]$DryRun
)
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'suite-common.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Get-PreviewPaths {
    $root = Get-PreviewRoot
    $obj  = 'cos://sl/preview/' + (Get-PreviewKeyHash)
    if (-not $root -or -not $obj) { throw '预览区路径计算失败：预览秘钥文件不可读' }
    return [pscustomobject]@{ Root = $root; Obj = $obj }
}

function Get-Md5 {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    return (Get-FileHash -LiteralPath $Path -Algorithm MD5).Hash.ToLowerInvariant()
}

function Save-CosFile {
    param([string]$Url, [string]$Path)
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Path -ErrorAction Stop
}

function Format-CmdLine {
    param([string]$Exe, [string[]]$Arguments)
    $quoted = @($Arguments | ForEach-Object { if ("$_" -match '\s') { '"' + "$_" + '"' } else { "$_" } })
    return ('"' + $Exe + '" ' + ($quoted -join ' '))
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

function Confirm-Plan {
    param([string]$Question, [switch]$Yes)
    if ($Yes) { return }
    $a = Read-Host $Question
    if ($a -notmatch '^[Yy]') { Write-Host '已取消'; exit 1 }
}

function Invoke-CleanupOnly {
    param([string]$Message, $Cleanup, $Pv, [string]$Mod, [switch]$Yes, [switch]$DryRun)
    Write-Host $Message
    $Cleanup.Lines | ForEach-Object { Write-Host $_ }
    if ($DryRun) { Write-Host 'DRY-RUN：未删除'; exit 0 }
    Confirm-Plan ('把 ' + $Mod + ' 移出预览区 ? [Y/N]') -Yes:$Yes
    Remove-PreviewEntries $Cleanup $Pv $Mod
    exit 0
}

Push-Location $env:TEMP
try {
    $keyPath = Join-Path $PSScriptRoot 'secrets\preview-key.txt'
    if (-not (Test-Path $keyPath)) { Write-Host '该 mod 不在预览区（预览区尚未初始化）'; exit 0 }
    $repo = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) $Mod
    $real = [IO.Directory]::GetDirectories((Split-Path $repo -Parent)) | Where-Object { $_ -ieq $repo } | Select-Object -First 1
    if ($real) { $repo = $real; $Mod = Split-Path $real -Leaf }
    $pv = Get-PreviewPaths
    $modUrl = $pv.Root + '/mods/' + $Mod
    $upd = Read-CosJsonOptional ($modUrl + '/update.json')
    if (-not $upd) {
        $residual = Get-PreviewCleanup $pv $Mod
        if ($residual.None) { Write-Host '该 mod 不在预览区'; exit 0 }
        Invoke-CleanupOnly ('预览区有 ' + $Mod + ' 的残留记录，仅清理') $residual $pv $Mod -Yes:$Yes -DryRun:$DryRun
    }
    $pvVer = $null
    if (-not [version]::TryParse([string]$upd.version, [ref]$pvVer)) { throw ('预览区 update.json 的 version 无法解析：' + $upd.version) }
    $pub = Read-CosJsonOptional ($cosBase + '/mods/' + $Mod + '/update.json')
    $stale = $false
    $equal = $false
    if ($pub) {
        $pubVer = $null
        if (-not [version]::TryParse([string]$pub.version, [ref]$pubVer)) { throw ('公开 update.json 的 version 无法解析：' + $pub.version) }
        $stale = ($pvVer -lt $pubVer)
        $equal = ($pvVer -eq $pubVer)
    }
    if ($stale) { Invoke-CleanupOnly '预览记录已过期（正式版更新）' (Get-PreviewCleanup $pv $Mod) $pv $Mod -Yes:$Yes -DryRun:$DryRun }
    if ($equal) { Write-Host ('公开版本已是 v' + $upd.version + '：补齐公开面后清理预览区') }

    $ver = [string]$upd.version
    if (-not $upd.asset -or -not $upd.md5) { throw ('预览区 update.json 缺 asset 或 md5：' + $modUrl + '/update.json') }
    $md5 = ([string]$upd.md5).ToLowerInvariant()
    if (-not (Test-Path -LiteralPath $repo -PathType Container)) { throw ('仓不存在：' + $repo) }
    $suiteRow = New-SuiteRow $Mod $upd (Get-ModIdentity $Mod)
    $work = Join-Path $env:TEMP ('promote_' + $Mod)
    $zipUrl = $cosBase + '/mods/' + $Mod + '/' + $upd.asset
    $localZip = Join-Path $repo ('release\' + $upd.asset)
    $useLocal = ((Get-Md5 $localZip) -eq $md5)
    $zip = Join-Path $work $upd.asset
    $zipLine = ('将从 COS 下载 zip（本地 zip 缺失或 MD5 不符）：' + $zipUrl)
    if ($useLocal) { $zip = $localZip; $zipLine = 'zip：用本地 ' + $zip }
    $updPath   = Join-Path $work 'update.json'
    $notesPath = Join-Path $work ('relnotes_v' + $ver + '.md')
    $versPath  = Join-Path $work ('versions_' + $Mod + '.json')
    $commit = ''
    foreach ($r in @((Read-CosJsonOptional ($modUrl + '/versions.json')).versions)) {
        if ($r -and ([string]$r.version -eq $ver)) { $commit = [string]$r.commit; break }
    }
    $hasTarget = ($commit -cmatch '^[0-9a-f]{40}([0-9a-f]{24})?$')
    if (-not $hasTarget) { Write-Host ('警告：预览台账没有 v' + $ver + ' 的构建 commit，GitHub tag 将落在仓默认分支最新提交') }
    $ledger = Read-CosJsonOptional ($cosBase + '/mods/' + $Mod + '/versions.json')
    $rows = New-Object System.Collections.Generic.List[object]
    $ledgerHas = $false
    foreach ($r in @($ledger.versions)) {
        if ($null -eq $r) { continue }
        if ([string]$r.version -eq $ver) { $ledgerHas = $true } else { $rows.Add($r) }
    }
    $versOut = $null
    if (-not $ledgerHas) {
        $rows.Insert(0, [ordered]@{ version = $ver; date = (Get-Date -Format 'yyyy-MM-dd'); notes = $upd.notes; asset = $upd.asset; md5 = $upd.md5; gamekb = $upd.gamekb })
        if ($ledger -is [pscustomobject] -and $ledger.PSObject.Properties['versions']) { $ledger.versions = $rows; $versOut = $ledger }
        else { $versOut = [ordered]@{ generatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); mod = $Mod; versions = $rows } }
    }

    $ghExe = Join-Path $PSScriptRoot 'gh\bin\gh.exe'
    if (-not $DryRun -and -not (Test-Path -LiteralPath $ghExe)) { throw ('gh.exe 不存在：' + $ghExe) }
    $ghRepo = 'survivallog-mods/' + $Mod
    $tag = 'v' + $ver
    $ghCreateArgs = @('release', 'create', $tag, '--repo', $ghRepo, '--title', $tag, '--notes-file', $notesPath)
    if ($hasTarget) { $ghCreateArgs += @('--target', $commit) }
    $ghCreateArgs += @($zip, $updPath)
    $ghUploadArgs = @('release', 'upload', $tag, $zip, $updPath, '--repo', $ghRepo, '--clobber')
    $plan = @($zipLine,
        ('GitHub release：' + $tag + '（不存在则创建；已存在但缺资产则补传；资产齐全则跳过）'),
        ('  ' + (Format-CmdLine $ghExe $ghCreateArgs)),
        ('  ' + (Format-CmdLine $ghExe $ghUploadArgs)),
        ('将下载 ' + $modUrl + '/update.json → ' + $updPath + '，上传到 cos://sl/mods/' + $Mod + '/update.json'))
    if ($ledgerHas) { $plan += ('公开 versions.json 已含 v' + $ver + '，不上传') }
    else { $plan += ('将上传 ' + $versPath + ' → cos://sl/mods/' + $Mod + '/versions.json') }
    $plan += ('将更新公开 suite.json 的 ' + $Mod + ' 行')
    $cleanup = Get-PreviewCleanup $pv $Mod
    $plan += $cleanup.Lines
    Write-Host ('转正 ' + $Mod + ' v' + $ver)
    $plan | ForEach-Object { Write-Host $_ }
    if ($DryRun) { Write-Host 'DRY-RUN：未执行转正，未删除'; exit 0 }
    Confirm-Plan '执行以上转正 ? [Y/N]' -Yes:$Yes

    $null = [IO.Directory]::CreateDirectory($work)
    if (-not $useLocal) {
        Save-CosFile $zipUrl $zip
        if ((Get-Md5 $zip) -ne $md5) { throw ('下载的 zip MD5 与预览 update.json 不符：' + $zipUrl + '。公开区或本地已有同版本的另一份构建；确认公开版无误后用 stage.ps1 -Mod ' + $Mod + ' -Remove 清掉预览记录') }
    }
    Save-CosFile ($modUrl + '/update.json') $updPath
    $chk = [IO.File]::ReadAllText($updPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if (-not $chk -or [string]$chk.version -ne $ver -or [string]$chk.md5 -ne $upd.md5) { throw ('下载的预览 update.json 与读到的内容不符：' + $modUrl + '/update.json') }
    [IO.File]::WriteAllText($notesPath, [string]$upd.notes, (New-Object Text.UTF8Encoding($false)))
    if ($versOut) { [IO.File]::WriteAllText($versPath, ($versOut | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false))) }
    $ghJson = & $ghExe release view $tag --repo $ghRepo --json assets 2>$null
    if ($LASTEXITCODE -ne 0) {
        & $ghExe @ghCreateArgs
        if ($LASTEXITCODE -ne 0) { throw ('gh release create 失败：' + $ghRepo + ' ' + $tag) }
    }
    else {
        $names = @()
        if ($ghJson) { $names = @((($ghJson -join "`n") | ConvertFrom-Json).assets | ForEach-Object { $_.name }) }
        if (((Split-Path $zip -Leaf) -in $names) -and ((Split-Path $updPath -Leaf) -in $names)) { Write-Host ('GitHub release ' + $tag + ' 已存在且资产齐全，跳过') }
        else {
            Write-Host ('GitHub release ' + $tag + ' 已存在但缺资产，补传')
            & $ghExe @ghUploadArgs
            if ($LASTEXITCODE -ne 0) { throw ('gh release upload 失败：' + $ghRepo + ' ' + $tag) }
        }
    }
    Upload-File $updPath ('cos://sl/mods/' + $Mod + '/update.json')
    if ($versOut) { Upload-File $versPath ('cos://sl/mods/' + $Mod + '/versions.json') }
    Upsert-SuiteRow $suiteRow
    Remove-PreviewEntries $cleanup $pv $Mod
    Write-Host ('=== ' + $Mod + ' v' + $ver + ' 已转正 ===')
    Write-Host '公开 suite.json 已更新，无需再跑 publish-index.ps1'
} catch { throw } finally { Pop-Location }
