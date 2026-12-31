# gamekb_sync.ps1 - 6-layer clean gamekb sync, 4-layer diff, sandboxed AutoProbe, KeepVersions=2
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File suite\tools\gamekb\gamekb_sync.ps1 `
#     [-AutoProbe] [-SkipWorkshopValidate] [-KeepVersions 2] [-GameDir <dir>] [-KbRoot <dir>] [-Stamp <yyyy-MM-dd>]
# Strictly ASCII-only (PS 5.1 safe), all JSON/MD outputs UTF-8 without BOM.
[CmdletBinding()]
param(
    [switch]$AutoProbe,
    [switch]$SkipWorkshopValidate,
    [int]$KeepVersions = 2,
    [string]$GameDir,
    [string]$KbRoot,
    [string]$Stamp
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'gamekb_sync_lib.ps1')

$suiteRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$workspaceRoot = Split-Path -Parent $suiteRoot
if (-not $KbRoot) { $KbRoot = Join-Path $workspaceRoot 'gamekb' }
if (-not $Stamp) { $Stamp = Get-Date -Format 'yyyy-MM-dd' }

function Find-GameDir {
    $steamPath = (Get-ItemProperty 'HKCU:\SOFTWARE\Valve\Steam' -ErrorAction SilentlyContinue).SteamPath
    if (-not $steamPath) { $steamPath = 'D:\APP\Steam' }
    $lf = Join-Path $steamPath 'steamapps\libraryfolders.vdf'
    if (-not (Test-Path -LiteralPath $lf -PathType Leaf)) { throw ('libraryfolders.vdf not found: ' + $lf) }
    $raw = [System.IO.File]::ReadAllText($lf, [System.Text.Encoding]::UTF8)
    $libs = @([regex]::Matches($raw, '"path"\s+"([^"]+)"') | ForEach-Object { $_.Groups[1].Value -replace '\\\\', '\' })
    foreach ($lib in $libs) {
        $mani = Join-Path $lib 'steamapps\appmanifest_4164790.acf'
        if (Test-Path -LiteralPath $mani -PathType Leaf) {
            $mRaw = [System.IO.File]::ReadAllText($mani, [System.Text.Encoding]::UTF8)
            if ($mRaw -match '"installdir"\s+"([^"]+)"') {
                $dir = Join-Path $lib ('steamapps\common\' + $Matches[1])
                if (Test-Path -LiteralPath (Join-Path $dir 'GameAssembly.dll') -PathType Leaf) { return $dir }
            }
        }
    }
    throw 'Survival Log install dir not found in any Steam library'
}

function Trim-TrailingSlash {
    param([string]$Path)
    if (-not $Path) { return '' }
    if ($Path -match '^[A-Za-z]:[\\/]+$') { return $Path }
    return $Path.TrimEnd('\', '/')
}

function Invoke-RobocopyMirror {
    param([string]$Src, [string]$Dst, [string]$Label)
    $s = Trim-TrailingSlash $Src
    $d = Trim-TrailingSlash $Dst
    robocopy $s $d /MIR /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw ('robocopy ' + $Label + ' failed with exit ' + $LASTEXITCODE) }
}

function Update-MetaJson {
    param([string]$VerDir, [string]$InteropHash, [bool]$Partial)
    $metaPath = Join-Path $VerDir 'meta.json'
    $m = Read-Utf8Json -Path $metaPath
    if (-not $m) { return }
    if ($PSBoundParameters.ContainsKey('InteropHash') -and $null -ne $InteropHash) {
        if ($m.PSObject.Properties.Name -contains 'interop_assembly_hash') { $m.interop_assembly_hash = $InteropHash }
        else { $m | Add-Member -NotePropertyName 'interop_assembly_hash' -NotePropertyValue $InteropHash }
    }
    if ($m.PSObject.Properties.Name -contains 'partial') { $m.partial = $Partial }
    else { $m | Add-Member -NotePropertyName 'partial' -NotePropertyValue $Partial }
    Write-Utf8NoBom -Path $metaPath -Content (($m | ConvertTo-Json -Depth 6) + "`n")
}

function Invoke-OfflineDiffs {
    param([string]$VerDir, [string]$CurName, [string]$HotfixPrev, [string]$NodeCmd)
    $diffsDir = Join-Path $VerDir 'diffs'
    if (-not (Test-Path -LiteralPath $diffsDir -PathType Container)) {
        New-Item -ItemType Directory -Force -Path $diffsDir | Out-Null
    }
    if (-not $NodeCmd) { Write-Host 'WARN: node not found; skipping offline diffs'; return }
    $missingSentinel = Join-Path $VerDir '__baseline_missing__'

    # 1. il2cpp diff
    $ilJson = Join-Path $diffsDir 'diff_il2cpp.json'
    $ilMd = Join-Path $diffsDir 'diff_il2cpp.md'
    $prevDump = Find-BaselineForLayer -KbRoot $KbRoot -CurrentDirName $CurName -LayerSubPath 'il2cpp\dump.cs' -HotfixPrevDir $HotfixPrev
    if ($prevDump) {
        & $NodeCmd (Join-Path $PSScriptRoot 'dumpdiff.js') $prevDump (Join-Path $VerDir 'il2cpp\dump.cs') '--json' $ilJson '--md' $ilMd
        if ($LASTEXITCODE -ne 0) { throw ('dumpdiff.js failed: exit ' + $LASTEXITCODE) }
    } else {
        $emptyIl = [ordered]@{ baselineMissing = $true; oldCount = 0; newCount = 0; added = @(); removed = @(); changed = [ordered]@{} }
        Write-Utf8NoBom -Path $ilJson -Content (($emptyIl | ConvertTo-Json -Depth 4) + "`n")
        Write-Utf8NoBom -Path $ilMd -Content ("# il2cpp Diff Report`n`n> baselineMissing: true`n")
    }

    # 2. webui diff (dynamic exclude-icons from lib/roster.js)
    $webJson = Join-Path $diffsDir 'diff_webui.json'
    $webMd = Join-Path $diffsDir 'diff_webui.md'
    $prevWeb = Find-BaselineForLayer -KbRoot $KbRoot -CurrentDirName $CurName -LayerSubPath 'webui' -HotfixPrevDir $HotfixPrev
    $oldWebArg = if ($prevWeb) { $prevWeb } else { $missingSentinel }
    $iconTmp = Join-Path ([System.IO.Path]::GetTempPath()) ('gamekb_icons_' + $PID + '.json')
    try {
        $rosterJs = Join-Path $PSScriptRoot 'lib\roster.js'
        & $NodeCmd -e "const r=require(process.argv[1]).discoverRoster(process.argv[2]);require('fs').writeFileSync(process.argv[3],JSON.stringify([...r.modIcons]));" $rosterJs $workspaceRoot $iconTmp
        if ($LASTEXITCODE -ne 0) { Write-Utf8NoBom -Path $iconTmp -Content '[]' }
        & $NodeCmd (Join-Path $PSScriptRoot 'webuidiff.js') $oldWebArg (Join-Path $VerDir 'webui') '--json' $webJson '--md' $webMd '--exclude-icons' $iconTmp
        if ($LASTEXITCODE -ne 0) { throw ('webuidiff.js failed: exit ' + $LASTEXITCODE) }
    } finally {
        if (Test-Path -LiteralPath $iconTmp) { Remove-Item -LiteralPath $iconTmp -Force -ErrorAction SilentlyContinue }
    }

    # 3. workshop_api diff
    $wsJson = Join-Path $diffsDir 'diff_workshop_api.json'
    $wsMd = Join-Path $diffsDir 'diff_workshop_api.md'
    $newGuide = Join-Path $VerDir 'workshop_api'
    if (Test-Path -LiteralPath $newGuide -PathType Container) {
        $prevGuide = Find-BaselineForLayer -KbRoot $KbRoot -CurrentDirName $CurName -LayerSubPath 'workshop_api' -HotfixPrevDir $HotfixPrev
        $oldGuideArg = if ($prevGuide) { $prevGuide } else { $missingSentinel }
        & $NodeCmd (Join-Path $PSScriptRoot 'workshopdiff.js') $oldGuideArg $newGuide '--json' $wsJson '--md' $wsMd
        if ($LASTEXITCODE -ne 0) { throw ('workshopdiff.js failed: exit ' + $LASTEXITCODE) }
    } else {
        $emptyWs = [ordered]@{ baselineMissing = $true; formatMax = $null; apiMax = $null }
        Write-Utf8NoBom -Path $wsJson -Content (($emptyWs | ConvertTo-Json -Depth 4) + "`n")
        Write-Utf8NoBom -Path $wsMd -Content ("# Workshop Guide Diff Report`n`n> baselineMissing: true`n")
    }
}

function Invoke-SurvivalLogValidateOnce {
    param([string]$GameDir, [string]$ArgString, [int]$TimeoutMs = 480000)
    $exe = Join-Path $GameDir 'SurvivalLog.exe'
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.WorkingDirectory = $GameDir
    $psi.Arguments = $ArgString
    $psi.UseShellExecute = $false
    $psi.EnvironmentVariables['DOORSTOP_DISABLE'] = 'TRUE'
    try { $p = [System.Diagnostics.Process]::Start($psi) }
    catch { return [pscustomobject]@{ ExitCode = 2; TimedOut = $false; StillAlive = $false } }
    try {
        if (-not $p.WaitForExit($TimeoutMs)) {
            try { $p.Kill() } catch { }
            Start-Sleep -Seconds 3
            if (Get-Process -Name 'SurvivalLog' -ErrorAction SilentlyContinue) {
                Get-Process -Name 'SurvivalLog' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
                Start-Sleep -Seconds 3
            }
            $alive = [bool](Get-Process -Name 'SurvivalLog' -ErrorAction SilentlyContinue)
            return [pscustomobject]@{ ExitCode = 3; TimedOut = $true; StillAlive = $alive }
        }
        return [pscustomobject]@{ ExitCode = [int]$p.ExitCode; TimedOut = $false; StillAlive = $false }
    } finally {
        $p.Dispose()
    }
}

function Invoke-WorkshopValidate {
    param([string]$GameDir, [string]$WorkshopModsDir, [string]$OutReportPath)
    if (-not (Test-Path -LiteralPath $WorkshopModsDir -PathType Container)) { return }
    $slugs = @(Get-ChildItem -LiteralPath $WorkshopModsDir -Directory | Where-Object {
        Test-Path -LiteralPath (Join-Path $_.FullName 'mod.json') -PathType Leaf
    } | ForEach-Object { $_.Name } | Sort-Object)
    if ($slugs.Count -eq 0) { return }
    if (Get-Process -Name 'SurvivalLog' -ErrorAction SilentlyContinue) {
        $blocked = [ordered]@{ reportFormat = 1; generated = (Get-Date).ToString('o'); status = 'CANNOT_VALIDATE'; cannotValidate = $true; exitCode = 2; reason = 'game_running'; mods = @() }
        Write-Utf8NoBom -Path $OutReportPath -Content (($blocked | ConvertTo-Json -Depth 6) + "`n")
        return
    }
    $cleanModsDir = Trim-TrailingSlash $WorkshopModsDir
    $diskReport = Join-Path $GameDir 'Mods\mod_report.json'
    $appidPath = Join-Path $GameDir 'steam_appid.txt'
    $createdAppId = -not (Test-Path -LiteralPath $appidPath -PathType Leaf)
    $merged = @{}
    $run1Meta = $null
    $overallStatus = 'OK'
    $overallExit = 0
    $cannotVal = $false
    $reason = ''
    try {
        if ($createdAppId) { Write-Utf8NoBom -Path $appidPath -Content '4164790' }
        $fullArgs = ('-validate-mods -validate-mods-strict -modpath "{0}"' -f $cleanModsDir)
        $r1 = Invoke-SurvivalLogValidateOnce -GameDir $GameDir -ArgString $fullArgs
        $m1 = Merge-WorkshopValidateResult -MergedByFolder $merged -ExitCode $r1.ExitCode -ReportPath $diskReport -TimedOut $r1.TimedOut
        $overallExit = $r1.ExitCode
        if (-not $m1.Ok -or $r1.StillAlive) {
            $overallStatus = 'CANNOT_VALIDATE'
            $cannotVal = $true
            $reason = if ($r1.StillAlive) { 'timeout_process_still_alive' } elseif ($r1.TimedOut) { 'timeout' } else { 'validator_exit_' + $r1.ExitCode }
        } else {
            $run1Meta = $m1.Meta
            $abortRest = $false
            foreach ($slug in $slugs) {
                $cur = if ($merged.ContainsKey($slug)) { $merged[$slug] } else { $null }
                if (-not $cur -or ($cur.status -in @('disabled', 'notChecked'))) {
                    if ($abortRest) {
                        $null = Merge-WorkshopValidateResult -MergedByFolder $merged -ExitCode 3 -ReportPath $diskReport -TargetSlug $slug -TimedOut $true
                        continue
                    }
                    $slugPath = Join-Path $cleanModsDir $slug
                    $singleArgs = ('-validate-mods-strict -modpath "{0}" -validate-mods="{1}"' -f $cleanModsDir, $slugPath)
                    $rs = Invoke-SurvivalLogValidateOnce -GameDir $GameDir -ArgString $singleArgs
                    $ms = Merge-WorkshopValidateResult -MergedByFolder $merged -ExitCode $rs.ExitCode -ReportPath $diskReport -TargetSlug $slug -TimedOut $rs.TimedOut
                    if (-not $ms.Ok -or $rs.StillAlive) {
                        $overallStatus = 'CANNOT_VALIDATE'
                        $cannotVal = $true
                        $overallExit = $rs.ExitCode
                        $reason = if ($rs.StillAlive) { 'timeout_process_still_alive_' + $slug } elseif ($rs.TimedOut) { 'timeout_' + $slug } else { 'validator_exit_' + $rs.ExitCode + '_' + $slug }
                        if ($rs.StillAlive) {
                            Write-Host ('WARN: SurvivalLog still alive after timeout kill on ' + $slug + '; aborting remaining workshop validations')
                            $abortRest = $true
                        }
                    } elseif ($rs.ExitCode -ne 0) {
                        if ($overallExit -eq 0 -or ($overallExit -eq 4 -and $rs.ExitCode -eq 1)) { $overallExit = $rs.ExitCode }
                    }
                }
            }
        }
    } finally {
        if ($createdAppId -and (Test-Path -LiteralPath $appidPath -PathType Leaf)) {
            Remove-Item -LiteralPath $appidPath -Force -ErrorAction SilentlyContinue
        }
    }
    $finalMods = [object[]]@($merged.Keys | Where-Object { $_ -ne '__all__' } | Sort-Object | ForEach-Object { $merged[$_] })
    $outObj = [ordered]@{
        reportFormat   = 1
        generated      = (Get-Date).ToString('o')
        gameVersion    = if ($run1Meta -and $run1Meta.gameVersion) { [string]$run1Meta.gameVersion } else { '' }
        status         = $overallStatus
        cannotValidate = $cannotVal
        exitCode       = $overallExit
        reason         = $reason
        mods           = $finalMods
        general        = ConvertTo-SafeJsonArray -Value $(if ($run1Meta -and ($run1Meta.PSObject.Properties.Name -contains 'general')) { $run1Meta.general } else { $null })
    }
    Write-Utf8NoBom -Path $OutReportPath -Content (($outObj | ConvertTo-Json -Depth 10) + "`n")
    Write-Host ('workshop validate written: ' + $OutReportPath + ' (status=' + $overallStatus + ', mods=' + $finalMods.Count + ')')
}

# ---- 1. Locate game dir & Gate 0 injection chain check ----
$game = if ($GameDir) { $GameDir } else { Find-GameDir }
Write-Host ('game dir: ' + $game)
$gate0 = Test-Gate0InjectionChain -GameDir $game
if (-not $gate0.Ok) {
    Write-Host ('GATE0_INJECTION_MISSING: ' + ($gate0.Missing -join ', '))
    if ($AutoProbe) {
        Write-Host 'ERROR: refusing -AutoProbe with incomplete Gate 0 injection chain'
        exit 1
    }
}

# ---- 2. Five-tuple idempotence & resume / hotfix decision ----
$buildId = Read-GameBuildId -GameDir $game
$gaPath = Join-Path $game 'GameAssembly.dll'
$gmPath = Join-Path $game 'SurvivalLog_Data\il2cpp_data\Metadata\global-metadata.dat'
$guideLogPath = Join-Path $game 'Mods\_Guide\ChangeLog_zh.md'
$gaSha = Get-FileSha256 -Path $gaPath
$gmSha = Get-FileSha256 -Path $gmPath
$raVer = Read-RuntimeAssetsVersion -GameDir $game
$guideSha = Get-FileSha256 -Path $guideLogPath

$tuple = @{ BuildId = $buildId; GaSha = $gaSha; GmSha = $gmSha; RaVer = $raVer; GuideSha = $guideSha }
if (-not (Test-Path -LiteralPath $KbRoot -PathType Container)) { New-Item -ItemType Directory -Force -Path $KbRoot | Out-Null }
$plan = Resolve-SyncAction -KbRoot $KbRoot -Stamp $Stamp -Tuple $tuple
if ($plan.Action -eq 'noop') {
    Write-Host ('no update: 5-tuple already captured as ' + $plan.DirName)
    exit 0
}
$verDir = $plan.VerDir
$curName = $plan.DirName
$hotfixPrev = $plan.HotfixPrevDir
Write-Host ('sync action: ' + $plan.Action + ' -> ' + $verDir)

$nodeCmdObj = Get-Command node -ErrorAction SilentlyContinue
$nodeCmd = if ($nodeCmdObj) { $nodeCmdObj.Source } else { $null }

# ---- 3. Fresh / hotfix 6-layer offline capture ----
if ($plan.Action -ne 'resume') {
    $dumperDir = Join-Path $suiteRoot 'tools\il2cppdumper'
    $dumperExe = Join-Path $dumperDir 'Il2CppDumper.exe'
    if (-not (Test-Path -LiteralPath $dumperExe -PathType Leaf)) {
        Write-Host ('ERROR: Il2CppDumper.exe missing under ' + $dumperDir)
        exit 1
    }
    $leftover = @(Get-ChildItem -LiteralPath $dumperDir -File | Where-Object { $_.Name -in 'dump.cs', 'script.json', 'stringliteral.json', 'il2cpp.h' })
    if ($leftover.Count -gt 0) {
        Write-Host ('ERROR: unclaimed dumper outputs in exe dir: ' + (($leftover | ForEach-Object { $_.Name }) -join ','))
        exit 1
    }

    New-Item -ItemType Directory -Force -Path (Join-Path $verDir 'binaries'), (Join-Path $verDir 'il2cpp'), (Join-Path $verDir 'diffs') | Out-Null
    Copy-Item -LiteralPath $gaPath -Destination (Join-Path $verDir 'binaries\GameAssembly.dll') -Force
    Copy-Item -LiteralPath $gmPath -Destination (Join-Path $verDir 'binaries\global-metadata.dat') -Force

    $dumperCfg = Join-Path $dumperDir 'config.json'
    if (Test-Path -LiteralPath $dumperCfg -PathType Leaf) {
        $cfgText = [System.IO.File]::ReadAllText($dumperCfg, [System.Text.Encoding]::UTF8)
        if ($cfgText -match '"RequireAnyKey"\s*:\s*true') {
            $cfgText = [regex]::Replace($cfgText, '"RequireAnyKey"\s*:\s*true', '"RequireAnyKey": false')
            Write-Utf8NoBom -Path $dumperCfg -Content $cfgText
            Write-Host 'patched Il2CppDumper config.json: RequireAnyKey=false'
        }
    }
    $dumperArgs = ('"{0}" "{1}" "{2}"' -f $gaPath, $gmPath, $dumperDir)
    $dProc = Start-Process -FilePath $dumperExe -ArgumentList $dumperArgs -PassThru -WindowStyle Hidden
    try {
        if (-not $dProc.WaitForExit(600000)) {
            try { $dProc.Kill() } catch { }
            throw 'Il2CppDumper timed out after 10min (check RequireAnyKey in config.json)'
        }
        Write-Host ('dumper exit code: ' + $dProc.ExitCode)
    } finally {
        $dProc.Dispose()
    }
    foreach ($f in @('dump.cs', 'script.json', 'stringliteral.json')) {
        $src = Join-Path $dumperDir $f
        if (Test-Path -LiteralPath $src -PathType Leaf) {
            Move-Item -LiteralPath $src -Destination (Join-Path $verDir ('il2cpp\' + $f)) -Force
        }
    }
    Remove-Item -LiteralPath (Join-Path $dumperDir 'il2cpp.h') -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $dumperDir 'DummyDll') -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath (Join-Path $verDir 'il2cpp\dump.cs') -PathType Leaf)) {
        Write-Host 'ERROR: dumper produced no dump.cs'
        exit 1
    }

    Invoke-RobocopyMirror -Src (Join-Path $game 'SurvivalLog_Data\StreamingAssets\WebUI') -Dst (Join-Path $verDir 'webui') -Label 'webui'
    $guideSrc = Join-Path $game 'Mods\_Guide'
    if (Test-Path -LiteralPath $guideSrc -PathType Container) {
        Invoke-RobocopyMirror -Src $guideSrc -Dst (Join-Path $verDir 'workshop_api') -Label 'workshop_api'
    }

    $unityVer = Read-UnityVersion -GameDir $game
    $wsLimits = Read-WorkshopApiLimits -GuideDir (Join-Path $verDir 'workshop_api')
    $meta = [ordered]@{
        buildid                = $buildId
        runtime_assets_version = $raVer
        unity_version          = $unityVer
        workshop_format_max    = $wsLimits.FormatMax
        workshop_api_max       = $wsLimits.ApiMax
        captured_at            = (Get-Date).ToString('o')
        sha256                 = [ordered]@{
            'GameAssembly.dll'            = $gaSha
            'global-metadata.dat'         = $gmSha
            'Mods/_Guide/ChangeLog_zh.md' = $guideSha
        }
        interop_assembly_hash  = ''
        tools                  = [ordered]@{ il2cppdumper = '6.7.46'; dumpdiff = '2.0' }
        partial                = $true
        notes                  = ''
    }
    Write-Utf8NoBom -Path (Join-Path $verDir 'meta.json') -Content (($meta | ConvertTo-Json -Depth 6) + "`n")
    Invoke-OfflineDiffs -VerDir $verDir -CurName $curName -HotfixPrev $hotfixPrev -NodeCmd $nodeCmd
} else {
    $missingDiff = @('diff_il2cpp.json', 'diff_webui.json', 'diff_workshop_api.json') | Where-Object {
        -not (Test-Path -LiteralPath (Join-Path $verDir ('diffs\' + $_)) -PathType Leaf)
    }
    if (@($missingDiff).Count -gt 0 -and (Test-Path -LiteralPath (Join-Path $verDir 'il2cpp\dump.cs') -PathType Leaf)) {
        Invoke-OfflineDiffs -VerDir $verDir -CurName $curName -HotfixPrev $hotfixPrev -NodeCmd $nodeCmd
    }
}

# ---- 4. Sandboxed -AutoProbe table + interop collection ----
$doneMarker = Join-Path $game ('BepInEx\gamekb_tables\' + $raVer + '\_DONE.txt')
$tablesDst = Join-Path $verDir 'tables'
$tablesCollected = Test-Path -LiteralPath (Join-Path $tablesDst '_DONE.txt') -PathType Leaf
$probeAbortedRunning = $false

if ($AutoProbe) {
    if (Get-Process -Name 'SurvivalLog' -ErrorAction SilentlyContinue) {
        Write-Host 'ABORT -AutoProbe: game is running (degrading to offline capture, meta.json.partial = true)'
        Update-MetaJson -VerDir $verDir -Partial $true
        $probeAbortedRunning = $true
    } else {
        $recovered = Restore-SyncHoldPlugins -GameDir $game
        if ($recovered -gt 0) { Write-Host ('recovered crash-residue plugins from _sync_hold: ' + $recovered) }
        $probeProjDir = Join-Path $suiteRoot 'SurvivalLog.ConfigDumpProbe'
        $probeDll = Join-Path $probeProjDir 'bin\Release\SurvivalLog.ConfigDumpProbe.dll'
        $probeDst = Join-Path $game 'BepInEx\plugins\SurvivalLog.ConfigDumpProbe.dll'
        $hashPath = Join-Path $game 'BepInEx\interop\assembly-hash.txt'
        $probeAppId = Join-Path $game 'steam_appid.txt'
        $createdProbeAppId = $false
        try {
            $held = Move-PluginsToSyncHold -GameDir $game
            Write-Host ('sandboxed plugins moved to _sync_hold: ' + $held)
            $needBuild = -not (Test-Path -LiteralPath $probeDll -PathType Leaf)
            if (-not $needBuild) {
                $dllUtc = (Get-Item -LiteralPath $probeDll).LastWriteTimeUtc
                foreach ($srcFile in @('ConfigDumpProbePlugin.cs', 'SurvivalLog.ConfigDumpProbe.csproj')) {
                    $sp = Join-Path $probeProjDir $srcFile
                    if ((Test-Path -LiteralPath $sp -PathType Leaf) -and (Get-Item -LiteralPath $sp).LastWriteTimeUtc -gt $dllUtc) { $needBuild = $true }
                }
            }
            if ($needBuild) {
                $dotnetExe = Join-Path $workspaceRoot 'sdk\dotnet\dotnet.exe'
                $dn = if (Test-Path -LiteralPath $dotnetExe -PathType Leaf) { $dotnetExe } else { 'dotnet' }
                & $dn build $probeProjDir -c Release --nologo
                if ($LASTEXITCODE -ne 0) { throw ('ConfigDumpProbe build failed: exit ' + $LASTEXITCODE) }
            }
            Copy-Item -LiteralPath $probeDll -Destination $probeDst -Force
            $staleTableDir = Join-Path $game ('BepInEx\gamekb_tables\' + $raVer)
            if (Test-Path -LiteralPath $staleTableDir) { Remove-Item -LiteralPath $staleTableDir -Recurse -Force }
            if (Clear-StaleInteropHash -GameDir $game -GaSha $gaSha -GmSha $gmSha) {
                Write-Host 'removed stale BepInEx\interop\assembly-hash.txt to force interop regeneration'
            }
            if (-not (Test-Path -LiteralPath $probeAppId -PathType Leaf)) {
                Write-Utf8NoBom -Path $probeAppId -Content '4164790'
                $createdProbeAppId = $true
            }
            Start-Process -FilePath (Join-Path $game 'SurvivalLog.exe') -ArgumentList '-nomods' -WorkingDirectory $game
            $deadline = (Get-Date).AddMinutes(5)
            while ((-not (Test-Path -LiteralPath $doneMarker -PathType Leaf) -or -not (Test-Path -LiteralPath $hashPath -PathType Leaf)) -and (Get-Date) -lt $deadline) {
                Start-Sleep -Seconds 5
            }
            if (-not (Test-Path -LiteralPath $doneMarker -PathType Leaf) -or -not (Test-Path -LiteralPath $hashPath -PathType Leaf)) {
                Get-Process -Name 'SurvivalLog' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
                Start-Sleep -Seconds 3
                if (Get-Process -Name 'SurvivalLog' -ErrorAction SilentlyContinue) {
                    Write-Host 'WARN: SurvivalLog still alive after AutoProbe timeout Stop-Process'
                    throw 'AutoProbe timeout: SurvivalLog still running after Stop-Process'
                }
                throw 'AutoProbe timeout: _DONE.txt and assembly-hash.txt did not both appear within 5min'
            }
            Get-Process -Name 'SurvivalLog' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 3
            if (Get-Process -Name 'SurvivalLog' -ErrorAction SilentlyContinue) {
                throw 'SurvivalLog still running after Stop-Process; aborting table collection'
            }
            if (Test-Path -LiteralPath $tablesDst) { Remove-Item -LiteralPath $tablesDst -Recurse -Force }
            try { Move-Item -LiteralPath $staleTableDir -Destination $tablesDst -Force }
            catch { Copy-Item -LiteralPath $staleTableDir -Destination $tablesDst -Recurse -Force; Remove-Item -LiteralPath $staleTableDir -Recurse -Force }
            Remove-EmptyDirSafe -Path (Join-Path $game 'BepInEx\gamekb_tables')
            $asmHash = [System.IO.File]::ReadAllText($hashPath, [System.Text.Encoding]::UTF8).Trim()
            $stampObj = [ordered]@{
                assemblyHash          = $asmHash
                gameAssemblySha256    = $gaSha
                globalMetadataSha256  = $gmSha
                capturedAt            = (Get-Date).ToString('o')
            }
            Write-Utf8NoBom -Path (Join-Path $game 'BepInEx\interop\.gamekb-stamp.json') -Content (($stampObj | ConvertTo-Json -Depth 4) + "`n")
            Update-MetaJson -VerDir $verDir -InteropHash $asmHash -Partial $false
            $tablesCollected = $true
            Write-Host ('tables collected: ' + (Get-Content -LiteralPath (Join-Path $tablesDst '_DONE.txt') -TotalCount 1))
        } finally {
            if ($createdProbeAppId -and (Test-Path -LiteralPath $probeAppId -PathType Leaf)) { Remove-Item -LiteralPath $probeAppId -Force -ErrorAction SilentlyContinue }
            if (Test-Path -LiteralPath $probeDst -PathType Leaf) { Remove-Item -LiteralPath $probeDst -Force -ErrorAction SilentlyContinue }
            $null = Restore-SyncHoldPlugins -GameDir $game
        }
    }
} elseif (-not $tablesCollected -and (Test-Path -LiteralPath $doneMarker -PathType Leaf)) {
    $tablesSrc = Join-Path $game ('BepInEx\gamekb_tables\' + $raVer)
    if (Test-Path -LiteralPath $tablesDst) { Remove-Item -LiteralPath $tablesDst -Recurse -Force }
    try { Move-Item -LiteralPath $tablesSrc -Destination $tablesDst -Force }
    catch { Copy-Item -LiteralPath $tablesSrc -Destination $tablesDst -Recurse -Force; Remove-Item -LiteralPath $tablesSrc -Recurse -Force }
    Remove-EmptyDirSafe -Path (Join-Path $game 'BepInEx\gamekb_tables')
    $existingStamp = Read-Utf8Json -Path (Join-Path $game 'BepInEx\interop\.gamekb-stamp.json')
    $stampMatches = ($null -ne $existingStamp) -and $gaSha -and $gmSha -and ([string]$existingStamp.gameAssemblySha256 -ieq $gaSha) -and ([string]$existingStamp.globalMetadataSha256 -ieq $gmSha)
    if ($stampMatches) {
        $verifiedHash = if ($existingStamp.assemblyHash) { [string]$existingStamp.assemblyHash } else { '' }
        Update-MetaJson -VerDir $verDir -InteropHash $verifiedHash -Partial $false
    } else {
        Write-Host 'WARN: interop .gamekb-stamp.json missing or mismatched for current binaries; keeping meta.json.partial = true'
        Update-MetaJson -VerDir $verDir -Partial $true
    }
    $tablesCollected = $true
}

# ---- 5. Official workshop validation (DOORSTOP_DISABLE=TRUE, after sandbox restore) ----
if ($AutoProbe -and (-not $SkipWorkshopValidate) -and (-not $probeAbortedRunning)) {
    $wsModsDir = Join-Path $workspaceRoot 'survivallog-workshop-mods\mods'
    Invoke-WorkshopValidate -GameDir $game -WorkshopModsDir $wsModsDir -OutReportPath (Join-Path $verDir 'diffs\workshop_mod_report.json')
}

# ---- 6. Tables diff + compat_scan + KeepVersions prune ----
if ($tablesCollected -and $nodeCmd) {
    $prevTables = Find-BaselineForLayer -KbRoot $KbRoot -CurrentDirName $curName -LayerSubPath 'tables' -HotfixPrevDir $hotfixPrev
    $oldTabArg = if ($prevTables) { $prevTables } else { (Join-Path $verDir '__baseline_missing__') }
    & $nodeCmd (Join-Path $PSScriptRoot 'tablesdiff.js') $oldTabArg $tablesDst '--json' (Join-Path $verDir 'diffs\diff_tables.json') '--md' (Join-Path $verDir 'diffs\diff_tables.md')
    if ($LASTEXITCODE -ne 0) { throw ('tablesdiff.js failed: exit ' + $LASTEXITCODE) }
} elseif (-not $tablesCollected) {
    Write-Host ('TABLES PENDING: launch the game idle with -AutoProbe to collect BepInEx\gamekb_tables\' + $raVer)
}

if ($nodeCmd) {
    $scanArgs = @((Join-Path $PSScriptRoot 'compat_scan.js'), $verDir, '--game-dir', $game, '--workspace', $workspaceRoot)
    if ($hotfixPrev -and (Test-Path -LiteralPath $hotfixPrev -PathType Container)) { $scanArgs += @('--prev-ver', $hotfixPrev) }
    & $nodeCmd @scanArgs
    $scanExit = $LASTEXITCODE
    if ($scanExit -eq 0) { Write-Host 'compat_scan: ALL GREEN (exit 0)' }
    elseif ($scanExit -eq 1) { Write-Host 'compat_scan: findings reported (exit 1; review compat_report.md)' }
    else { Write-Host ('WARN: compat_scan error (exit ' + $scanExit + ')') }
}

$pruneRes = Invoke-PruneGamekb -KbRoot $KbRoot -KeepVersions $KeepVersions
if ($pruneRes.Pruned -and $pruneRes.Removed.Count -gt 0) {
    Write-Host ('pruned: ' + ($pruneRes.Removed -join ', '))
}
Write-Host ('DONE buildid=' + $buildId + ' raVer=' + $raVer + ' tables=' + $tablesCollected)
exit 0
