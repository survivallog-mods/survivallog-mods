# ============ Push ModShared from suite to ModShared consumer repos ============
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File suite\tools\push_modshared.ps1 [-CopyOnly] [-Root <dir>] [-Source <dir>]
# Authority: <suite>\ModShared (the central copy). Dynamically discovers all sibling
# repos under -Root whose SurvivalLog.<Mod>\SurvivalLog.<Mod>.csproj references ModShared,
# mirrors ModShared into each repo with robocopy /MIR (excluding .git and game-contract.json),
# and either copies only (-CopyOnly, skipping dirty ModShared trees) or commits and pushes.
# ASCII-only on purpose (PS 5.1 reads BOM-less UTF-8 scripts as ANSI).
[CmdletBinding()]
param(
    [switch]$CopyOnly,
    [string]$Root,
    [string]$Source
)

$ErrorActionPreference = 'Stop'
$suite = Split-Path $PSScriptRoot -Parent
if (-not $Root) { $Root = Split-Path $suite -Parent }
if (-not $Source) { $Source = Join-Path $suite 'ModShared' }

function Get-ModSharedConsumerRepos {
    param([Parameter(Mandatory = $true)][string]$RootDir)
    $excluded = @('suite', 'survivallog-skills', 'survivallog-workshop-mods')
    $repos = @()
    foreach ($dir in (Get-ChildItem -LiteralPath $RootDir -Directory | Sort-Object Name)) {
        if ($excluded -contains $dir.Name) { continue }
        $csproj = Join-Path $dir.FullName ('SurvivalLog.' + $dir.Name + '\SurvivalLog.' + $dir.Name + '.csproj')
        if (-not (Test-Path -LiteralPath $csproj -PathType Leaf)) { continue }
        $raw = [System.IO.File]::ReadAllText($csproj)
        if ($raw -match 'ModShared[\\/]') {
            $repos += $dir.Name
        }
    }
    return $repos
}

if (-not (Test-Path -LiteralPath $Source -PathType Container)) { throw ('ModShared source missing or not a directory: ' + $Source) }
if ($Source -notmatch '^[A-Za-z]:[\\/]+$') {
    $trimmedSource = $Source.TrimEnd('\', '/')
    if ($trimmedSource) { $Source = $trimmedSource }
}

$mods = @(Get-ModSharedConsumerRepos -RootDir $Root)
$report = @()
foreach ($m in $mods) {
    $repo = Join-Path $Root $m
    $dst  = Join-Path $repo 'ModShared'
    if (-not (Test-Path -LiteralPath (Join-Path $repo '.git'))) { $report += ('MISSING REPO: ' + $m); continue }

    if ($CopyOnly) {
        $preDirty = @(git -C $repo status --porcelain -- ModShared)
        if ($LASTEXITCODE -ne 0) { $report += ('GIT STATUS FAIL: ' + $m); continue }
        if ($preDirty.Count -gt 0) { $report += ('DIRTY_SKIP: ' + $m); continue }
    }

    if (-not (Test-Path -LiteralPath $dst)) { New-Item $dst -ItemType Directory -Force | Out-Null }
    # /MIR mirrors (also deletes stray files), /XD .git and /XF game-contract.json protect repo metadata;
    # exit codes: 0=in sync, 1..7 = copies happened (ok), >=8 = failure.
    robocopy $Source $dst /MIR /XD .git /XF game-contract.json /NJH /NJS /NDL /NP /NS /NC | Out-Null
    if ($LASTEXITCODE -ge 8) { $report += ('ROBOCOPY FAIL (' + $LASTEXITCODE + '): ' + $m); continue }

    # commit + push (or report copied in -CopyOnly) only when the mirror actually changed content
    $dirty = @(git -C $repo status --porcelain -- ModShared)
    if ($LASTEXITCODE -ne 0) { $report += ('GIT STATUS FAIL: ' + $m); continue }
    if ($dirty.Count -eq 0) { $report += ('up to date: ' + $m); continue }
    if ($CopyOnly) { $report += ('copied: ' + $m); continue }

    git -C $repo add ModShared
    if ($LASTEXITCODE -ne 0) { $report += ('GIT ADD FAIL: ' + $m); continue }
    git -C $repo commit -m 'sync ModShared from suite'
    if ($LASTEXITCODE -ne 0) { $report += ('GIT COMMIT FAIL: ' + $m); continue }
    git -C $repo push
    if ($LASTEXITCODE -ne 0) { $report += ('GIT PUSH FAIL: ' + $m); continue }
    $report += ('pushed: ' + $m + ' (' + $dirty.Count + ' path(s))')
}

Write-Host ''
Write-Host '=== push_modshared summary ==='
$report | ForEach-Object { Write-Host ('  ' + $_) }
$pushed = @($report | Where-Object { $_ -like 'pushed:*' }).Count
$copied = @($report | Where-Object { $_ -like 'copied:*' }).Count
$uptodate = @($report | Where-Object { $_ -like 'up to date:*' }).Count
$dirtySkipped = @($report | Where-Object { $_ -like 'DIRTY_SKIP:*' }).Count
$failed = @($report | Where-Object { $_ -match '^(ROBOCOPY FAIL \(\d+\)|GIT [A-Z]+ FAIL|MISSING REPO):' })
if ($CopyOnly) {
    Write-Host ('repos: ' + $mods.Count + '  copied: ' + $copied + '  up to date: ' + $uptodate + '  dirty_skipped: ' + $dirtySkipped + '  failed: ' + $failed.Count)
} else {
    Write-Host ('repos: ' + $mods.Count + '  pushed: ' + $pushed + '  up to date: ' + $uptodate + '  failed: ' + $failed.Count)
}
if ($failed.Count -gt 0) { throw ('push_modshared failed for ' + $failed.Count + ' repo(s)') }
Write-Host '=== push_modshared done ==='
