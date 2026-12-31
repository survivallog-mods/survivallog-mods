# gamekb_sync_lib.ps1 - reusable helpers for gamekb_sync.ps1 (ASCII-only, UTF-8 no-BOM IO, <=300 lines)

function Write-Utf8NoBom {
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][string]$Content)
    $parent = Split-Path -Parent $Path
    if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    [System.IO.File]::WriteAllText($Path, $Content, (New-Object System.Text.UTF8Encoding($false)))
}

function Read-Utf8Json {
    param([string]$Path)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    try { return ([System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8) | ConvertFrom-Json) }
    catch { return $null }
}

function Get-FileSha256 {
    param([string]$Path)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { return '' }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToUpperInvariant()
}

function Test-Gate0InjectionChain {
    param([Parameter(Mandatory = $true)][string]$GameDir)
    $missing = @()
    if (-not (Test-Path -LiteralPath (Join-Path $GameDir 'winhttp.dll') -PathType Leaf)) { $missing += 'winhttp.dll' }
    if (-not (Test-Path -LiteralPath (Join-Path $GameDir 'doorstop_config.ini') -PathType Leaf)) { $missing += 'doorstop_config.ini' }
    if (-not (Test-Path -LiteralPath (Join-Path $GameDir 'dotnet') -PathType Container)) { $missing += 'dotnet' }
    if (-not (Test-Path -LiteralPath (Join-Path $GameDir 'BepInEx\core\BepInEx.Unity.IL2CPP.dll') -PathType Leaf)) {
        $missing += 'BepInEx\core\BepInEx.Unity.IL2CPP.dll'
    }
    return [pscustomobject]@{ Ok = ($missing.Count -eq 0); Missing = $missing }
}

function Read-GameBuildId {
    param([Parameter(Mandatory = $true)][string]$GameDir)
    $cands = @(
        (Join-Path (Split-Path -Parent (Split-Path -Parent $GameDir)) 'appmanifest_4164790.acf'),
        (Join-Path (Split-Path -Parent $GameDir) 'appmanifest_4164790.acf'),
        (Join-Path $GameDir 'appmanifest_4164790.acf')
    )
    foreach ($c in $cands) {
        if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) {
            $raw = [System.IO.File]::ReadAllText($c, [System.Text.Encoding]::UTF8)
            if ($raw -match '"buildid"\s+"(\d+)"') { return [int]$Matches[1] }
        }
    }
    throw ('appmanifest_4164790.acf not found or missing buildid for game dir: ' + $GameDir)
}

function Read-RuntimeAssetsVersion {
    param([Parameter(Mandatory = $true)][string]$GameDir)
    $p = Join-Path $GameDir 'SurvivalLog_Data\StreamingAssets\PackageManifest\MainPackage\RuntimeAssets_MainPackage.version'
    if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { return 'unknown' }
    $v = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8).Trim()
    if ($v -match '^\d+\.\d+\.\d+$') { return $v }
    return 'unknown'
}

function Read-UnityVersion {
    param([Parameter(Mandatory = $true)][string]$GameDir, [string]$PlayerLogPath)
    $unityDll = Join-Path $GameDir 'UnityPlayer.dll'
    if (Test-Path -LiteralPath $unityDll -PathType Leaf) {
        try {
            $pv = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($unityDll).ProductVersion
            if ($pv -and $pv.Trim().Length -gt 0) { return $pv.Trim() }
        } catch { }
    }
    if (-not $PlayerLogPath) { $PlayerLogPath = Join-Path $env:USERPROFILE 'AppData\LocalLow\LLS\SLGame\Player.log' }
    if ($PlayerLogPath -and (Test-Path -LiteralPath $PlayerLogPath -PathType Leaf)) {
        foreach ($line in @(Get-Content -LiteralPath $PlayerLogPath -TotalCount 20 -ErrorAction SilentlyContinue)) {
            if ($line -match '^Initialize engine version:\s*(.+)$') { return $Matches[1].Trim() }
        }
    }
    return ''
}

function Read-WorkshopApiLimits {
    param([string]$GuideDir)
    $formatMax = $null
    $apiMax = $null
    if ($GuideDir) {
        $s = Read-Utf8Json -Path (Join-Path $GuideDir 'schema\mod.schema.json')
        if ($s -and $s.properties) {
            if ($s.properties.format -and $null -ne $s.properties.format.maximum) { $formatMax = [int]$s.properties.format.maximum }
            if ($s.properties.api -and $null -ne $s.properties.api.maximum) { $apiMax = [int]$s.properties.api.maximum }
        }
    }
    return [pscustomobject]@{ FormatMax = $formatMax; ApiMax = $apiMax }
}

function Move-DirMergeSafe {
    param([Parameter(Mandatory = $true)][string]$SrcDir, [Parameter(Mandatory = $true)][string]$DstDir)
    $moved = 0
    if (-not (Test-Path -LiteralPath $DstDir -PathType Container)) { New-Item -ItemType Directory -Force -Path $DstDir | Out-Null }
    foreach ($item in @(Get-ChildItem -LiteralPath $SrcDir -Force)) {
        $dst = Join-Path $DstDir $item.Name
        if ($item.PSIsContainer) {
            if (-not (Test-Path -LiteralPath $dst)) {
                Move-Item -LiteralPath $item.FullName -Destination $dst -Force
                $moved++
            } else {
                $moved += (Move-DirMergeSafe -SrcDir $item.FullName -DstDir $dst)
                if (@(Get-ChildItem -LiteralPath $item.FullName -Force).Count -eq 0) { Remove-Item -LiteralPath $item.FullName -Force }
            }
        } else {
            if (-not (Test-Path -LiteralPath $dst)) {
                Move-Item -LiteralPath $item.FullName -Destination $dst -Force
                $moved++
            } elseif ((Get-FileSha256 -Path $item.FullName) -ieq (Get-FileSha256 -Path $dst)) {
                Remove-Item -LiteralPath $item.FullName -Force
                $moved++
            } else {
                $alt = $dst + '.sync_hold_recovered'
                $idx = 1
                while (Test-Path -LiteralPath $alt) { $alt = $dst + '.sync_hold_recovered.' + $idx; $idx++ }
                Move-Item -LiteralPath $item.FullName -Destination $alt -Force
                $moved++
            }
        }
    }
    return $moved
}

function Restore-SyncHoldPlugins {
    param([Parameter(Mandatory = $true)][string]$GameDir)
    $holdDir = Join-Path $GameDir 'BepInEx\plugins._sync_hold'
    if (-not (Test-Path -LiteralPath $holdDir -PathType Container)) { return 0 }
    $count = Move-DirMergeSafe -SrcDir $holdDir -DstDir (Join-Path $GameDir 'BepInEx\plugins')
    if (@(Get-ChildItem -LiteralPath $holdDir -Force).Count -eq 0) { Remove-Item -LiteralPath $holdDir -Force }
    return $count
}

function Move-PluginsToSyncHold {
    param([Parameter(Mandatory = $true)][string]$GameDir, [string]$ProbeFileName = 'SurvivalLog.ConfigDumpProbe.dll')
    $pluginsDir = Join-Path $GameDir 'BepInEx\plugins'
    $holdDir = Join-Path $GameDir 'BepInEx\plugins._sync_hold'
    if (-not (Test-Path -LiteralPath $pluginsDir -PathType Container)) { New-Item -ItemType Directory -Force -Path $pluginsDir | Out-Null }
    if (-not (Test-Path -LiteralPath $holdDir -PathType Container)) { New-Item -ItemType Directory -Force -Path $holdDir | Out-Null }
    $count = 0
    foreach ($item in @(Get-ChildItem -LiteralPath $pluginsDir -Force)) {
        if ($item.Name -ieq $ProbeFileName) { continue }
        Move-Item -LiteralPath $item.FullName -Destination (Join-Path $holdDir $item.Name) -Force
        $count++
    }
    return $count
}

function Clear-StaleInteropHash {
    param([Parameter(Mandatory = $true)][string]$GameDir, [Parameter(Mandatory = $true)][string]$GaSha, [Parameter(Mandatory = $true)][string]$GmSha)
    $interopDir = Join-Path $GameDir 'BepInEx\interop'
    $stamp = Read-Utf8Json -Path (Join-Path $interopDir '.gamekb-stamp.json')
    $hashPath = Join-Path $interopDir 'assembly-hash.txt'
    $fresh = $false
    if ($stamp) {
        $sGa = [string]$stamp.gameAssemblySha256
        $sGm = [string]$stamp.globalMetadataSha256
        if ($sGa -and $sGm -and ($sGa -ieq $GaSha) -and ($sGm -ieq $GmSha)) { $fresh = $true }
    }
    if (-not $fresh -and (Test-Path -LiteralPath $hashPath -PathType Leaf)) { Remove-Item -LiteralPath $hashPath -Force; return $true }
    return $false
}

function Get-FormalVersionDirs {
    param([Parameter(Mandatory = $true)][string]$KbRoot)
    if (-not (Test-Path -LiteralPath $KbRoot -PathType Container)) { return @() }
    return @(Get-ChildItem -LiteralPath $KbRoot -Directory | Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}_\d+$' } | Sort-Object Name -Descending)
}

function Test-FiveTupleEqual {
    param($Meta, [hashtable]$Tuple)
    if (-not $Meta -or -not $Tuple -or -not $Meta.sha256) { return $false }
    if (([int]$Meta.buildid) -ne ([int]$Tuple.BuildId)) { return $false }
    if (([string]$Meta.runtime_assets_version) -ne ([string]$Tuple.RaVer)) { return $false }
    $sha = $Meta.sha256
    $mGa = [string]$sha.'GameAssembly.dll'
    $mGm = [string]$sha.'global-metadata.dat'
    $mGd = if ($sha.PSObject.Properties.Name -contains 'Mods/_Guide/ChangeLog_zh.md') { [string]$sha.'Mods/_Guide/ChangeLog_zh.md' } else { '' }
    return (($mGa -ieq [string]$Tuple.GaSha) -and ($mGm -ieq [string]$Tuple.GmSha) -and ($mGd -ieq [string]$Tuple.GuideSha))
}

function Resolve-SyncAction {
    param([Parameter(Mandatory = $true)][string]$KbRoot, [Parameter(Mandatory = $true)][string]$Stamp, [Parameter(Mandatory = $true)][hashtable]$Tuple)
    $formal = @(Get-FormalVersionDirs -KbRoot $KbRoot)
    $latest = if ($formal.Count -gt 0) { $formal[0] } else { $null }
    if ($latest) {
        $lMeta = Read-Utf8Json -Path (Join-Path $latest.FullName 'meta.json')
        $lDone = Test-Path -LiteralPath (Join-Path $latest.FullName 'tables\_DONE.txt') -PathType Leaf
        if ((Test-FiveTupleEqual -Meta $lMeta -Tuple $Tuple) -and $lDone -and ($lMeta.partial -ne $true)) {
            return [pscustomobject]@{ Action = 'noop'; VerDir = $latest.FullName; DirName = $latest.Name; HotfixPrevDir = $null }
        }
    }
    $targetName = '{0}_{1}' -f $Stamp, $Tuple.BuildId
    $targetDir = Join-Path $KbRoot $targetName
    if (Test-Path -LiteralPath $targetDir -PathType Container) {
        $tMeta = Read-Utf8Json -Path (Join-Path $targetDir 'meta.json')
        if (Test-FiveTupleEqual -Meta $tMeta -Tuple $Tuple) {
            $hf = Join-Path $KbRoot ($targetName + '.hotfix-prev')
            $hfDir = if (Test-Path -LiteralPath $hf -PathType Container) { $hf } else { $null }
            return [pscustomobject]@{ Action = 'resume'; VerDir = $targetDir; DirName = $targetName; HotfixPrevDir = $hfDir }
        }
        $hotfixName = $targetName + '.hotfix-prev'
        $hotfixPrev = Join-Path $KbRoot $hotfixName
        if (Test-Path -LiteralPath $hotfixPrev) { Remove-Item -LiteralPath $hotfixPrev -Recurse -Force }
        Rename-Item -LiteralPath $targetDir -NewName $hotfixName
        return [pscustomobject]@{ Action = 'hotfix'; VerDir = $targetDir; DirName = $targetName; HotfixPrevDir = $hotfixPrev }
    }
    if ($latest -and (Test-FiveTupleEqual -Meta (Read-Utf8Json -Path (Join-Path $latest.FullName 'meta.json')) -Tuple $Tuple)) {
        $hf = Join-Path $KbRoot ($latest.Name + '.hotfix-prev')
        $hfDir = if (Test-Path -LiteralPath $hf -PathType Container) { $hf } else { $null }
        return [pscustomobject]@{ Action = 'resume'; VerDir = $latest.FullName; DirName = $latest.Name; HotfixPrevDir = $hfDir }
    }
    return [pscustomobject]@{ Action = 'fresh'; VerDir = $targetDir; DirName = $targetName; HotfixPrevDir = $null }
}

function Find-BaselineForLayer {
    param([Parameter(Mandatory = $true)][string]$KbRoot, [Parameter(Mandatory = $true)][string]$CurrentDirName, [Parameter(Mandatory = $true)][string]$LayerSubPath, [string]$HotfixPrevDir)
    $cands = @()
    $hf = if ($HotfixPrevDir) { $HotfixPrevDir } else { Join-Path $KbRoot ($CurrentDirName + '.hotfix-prev') }
    if ($hf -and (Test-Path -LiteralPath $hf -PathType Container)) { $cands += $hf }
    foreach ($d in @(Get-FormalVersionDirs -KbRoot $KbRoot)) {
        if ($d.Name -ne $CurrentDirName) { $cands += $d.FullName }
    }
    foreach ($c in $cands) {
        $p = Join-Path $c $LayerSubPath
        if (-not (Test-Path -LiteralPath $p)) { continue }
        if ($LayerSubPath -ieq 'tables') {
            $hasIdx = Test-Path -LiteralPath (Join-Path $p '_index.json') -PathType Leaf
            $hasCfg = (@(Get-ChildItem -LiteralPath $p -Filter 'Config_*.json' -File -ErrorAction SilentlyContinue).Count -gt 0)
            if (-not $hasIdx -and -not $hasCfg) { continue }
        }
        return $p
    }
    return ''
}

function Invoke-PruneGamekb {
    param([Parameter(Mandatory = $true)][string]$KbRoot, [int]$KeepVersions = 2)
    $formal = @(Get-FormalVersionDirs -KbRoot $KbRoot)
    if ($formal.Count -eq 0) { return [pscustomobject]@{ Pruned = $false; Removed = @() } }
    $newest = $formal[0]
    $meta = Read-Utf8Json -Path (Join-Path $newest.FullName 'meta.json')
    if (-not $meta -or ($meta.partial -eq $true)) { return [pscustomobject]@{ Pruned = $false; Removed = @() } }
    if (-not (Test-Path -LiteralPath (Join-Path $newest.FullName 'tables\_DONE.txt') -PathType Leaf)) { return [pscustomobject]@{ Pruned = $false; Removed = @() } }
    foreach ($dn in @('diff_il2cpp.json', 'diff_webui.json', 'diff_tables.json', 'diff_workshop_api.json')) {
        if (-not (Test-Path -LiteralPath (Join-Path $newest.FullName ('diffs\' + $dn)) -PathType Leaf)) { return [pscustomobject]@{ Pruned = $false; Removed = @() } }
    }
    $removed = @()
    foreach ($hf in @(Get-ChildItem -LiteralPath $KbRoot -Directory -Filter '*.hotfix-prev' -ErrorAction SilentlyContinue)) {
        Remove-Item -LiteralPath $hf.FullName -Recurse -Force; $removed += $hf.Name
    }
    if ($KeepVersions -gt 0) {
        foreach ($old in @($formal | Select-Object -Skip $KeepVersions)) { Remove-Item -LiteralPath $old.FullName -Recurse -Force; $removed += $old.Name }
    }
    return [pscustomobject]@{ Pruned = $true; Removed = $removed }
}

function Merge-WorkshopValidateResult {
    param([Parameter(Mandatory = $true)][hashtable]$MergedByFolder, [Parameter(Mandatory = $true)][int]$ExitCode, [string]$ReportPath, [string]$TargetSlug = '', [bool]$TimedOut = $false)
    if ($TimedOut -or ($ExitCode -notin @(0, 1, 4))) {
        $key = if ($TargetSlug) { $TargetSlug } else { '__all__' }
        $reason = if ($TimedOut) { 'timeout' } else { 'validator_exit_' + $ExitCode }
        $MergedByFolder[$key] = [ordered]@{ slug = $key; folder = $key; status = 'CANNOT_VALIDATE'; cannotValidate = $true; exitCode = $ExitCode; reason = $reason }
        return [pscustomobject]@{ Ok = $false; Status = 'CANNOT_VALIDATE'; ExitCode = $ExitCode; ReadDiskReport = $false; Meta = $null }
    }
    $parsed = Read-Utf8Json -Path $ReportPath
    if (-not $parsed) {
        $key = if ($TargetSlug) { $TargetSlug } else { '__all__' }
        $MergedByFolder[$key] = [ordered]@{ slug = $key; folder = $key; status = 'CANNOT_VALIDATE'; cannotValidate = $true; exitCode = $ExitCode; reason = 'report_missing_or_invalid' }
        return [pscustomobject]@{ Ok = $false; Status = 'CANNOT_VALIDATE'; ExitCode = $ExitCode; ReadDiskReport = $true; Meta = $null }
    }
    $mods = @($parsed.mods)
    if ($TargetSlug) {
        $hit = @($mods | Where-Object { $_ -and ($_.folder -ieq $TargetSlug) -and ($_.source -eq 'external') }) | Select-Object -First 1
        if (-not $hit) { $hit = @($mods | Where-Object { $_ -and ($_.folder -ieq $TargetSlug) }) | Select-Object -First 1 }
        if ($hit) { $MergedByFolder[[string]$hit.folder] = $hit }
        else { $MergedByFolder[$TargetSlug] = [ordered]@{ slug = $TargetSlug; folder = $TargetSlug; status = 'CANNOT_VALIDATE'; cannotValidate = $true; exitCode = $ExitCode; reason = 'slug_missing_in_report' } }
    } else {
        foreach ($m in $mods) {
            if (-not $m) { continue }
            $f = [string]$m.folder
            if (-not $f) { continue }
            if ($MergedByFolder.ContainsKey($f) -and ($m.source -ne 'external') -and ($MergedByFolder[$f].source -eq 'external')) { continue }
            $MergedByFolder[$f] = $m
        }
    }
    return [pscustomobject]@{ Ok = $true; Status = 'OK'; ExitCode = $ExitCode; ReadDiskReport = $true; Meta = $parsed }
}

function Remove-EmptyDirSafe {
    param([string]$Path)
    if ($Path -and (Test-Path -LiteralPath $Path -PathType Container) -and @(Get-ChildItem -LiteralPath $Path -Force).Count -eq 0) { Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue }
}
function ConvertTo-SafeJsonArray {
    param($Value)
    if ($null -eq $Value -or ($Value -is [pscustomobject] -and @($Value.PSObject.Properties).Count -eq 0)) { return ,(@()) }
    return ,(@($Value))
}
