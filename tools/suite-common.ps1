# ============ Suite shared helpers（发布侧共享助手：COS 事实源读取 + suite.json upsert） ============
# Usage: . <本文件>（dot-source 进调用方脚本；只定义函数和路径变量，不自动执行任何动作）
# 供套件各仓 release.ps1 / publish 脚本共用：桶内 mods/ 目录 = 套件成员事实源；suite.json 行
# v2.3.0 起扩展 guid/display/summary/dll（身份取自各仓 SurvivalLog.<Mod>\modcenter.json）。
# v2.5.0 统一对象：suite.json 一个 mod 一条，版本都在条目的 versions[]（每行 version/stage/date/md5/notes，
# stage = preview | release 必填；包名/地址/GUID/dll 按约定不写）。新版面板只读 versions；过渡期旧版面板
# （≤2.4.0）还在读条目上的旧平铺字段和 mods/<Mod>/update.json、versions.json，由 $LegacyCompat 控制继续写。
# 只走 COS，不碰 GitHub。coscli.exe + coscli.yaml（含密钥，不入 git）都在本目录（见 sync-cos.ps1 头注）。
# CDN：玩家只经 https://static.nightmods.cn 读；源站开回源鉴权后不可匿名读——脚本读桶内文件一律走
# Read-CosJson（带签名读源站，不经 CDN 缓存），上传走 coscli 并带缓存头（$cosNoCacheMeta / $cosZipCacheMeta）。
# 名单 suite.json 只能经 Publish-Suite 发布：它同步写指纹 suite.ver 并读回核对，其它入口一律拒绝。
# Continue 而非 Stop（PS5.1 同款坑，见 sync-cos.ps1 头注）：coscli 的 logrus 日志走 stderr，Stop 下会
# 被包成 NativeCommandError 炸脚本——失败语义由 $LASTEXITCODE 显式判定。
$ErrorActionPreference = 'Continue'
$coscli  = Join-Path $PSScriptRoot 'coscli\coscli.exe'
$cfg     = Join-Path $PSScriptRoot 'secrets\coscli.yaml'
$cosBase = 'https://static.nightmods.cn'   # 玩家直连点（CDN）：拼名单里的下载地址；读取调用也拿它拼 URL，但 Read-CosJson 只取路径、实际读源站
# 上传对象的响应头。腾讯云按流量计费：CDN 命中只收 CDN 流量费（0.21 元/GB），未命中回源另由 COS 收
# CDN 回源流量费（0.15 元/GB）——zip 是流量大头，长缓存才省钱；名单与过渡期小文件必须发完立刻可见，
# 不缓存（体量小，回源费可忽略）。zip 同名覆盖（预览转正/重发）后必须刷新 CDN 上该 URL，否则玩家拿到旧包、md5 不符。
$cosNoCacheMeta  = 'Cache-Control:no-cache'        # suite.json / update.json / versions.json
$cosZipCacheMeta = 'Cache-Control:max-age=2592000'  # zip：30 天
# 过渡开关（v2.5.0）：$true = 除 versions 外，继续写旧版面板认的旧字段和旧文件（suite.json 条目的平铺字段 +
# mods/<Mod>/update.json + versions.json）；新版面板铺开后改 $false，发版只写 versions。
$LegacyCompat = $true

# ---- 桶内 mods/ 一级目录名（= 套件成员事实源；按名称排序返回） ----
function Get-CosModNames {
    $out = & $coscli -c $cfg ls 'cos://sl/mods/'
    if ($LASTEXITCODE -ne 0) { throw 'coscli ls mods/ failed' }
    $names = foreach ($line in $out) {
        if ($line -match '^\s*mods/([^/]+)/\s+\|\s+DIR') { $Matches[1] }
    }
    return @($names | Sort-Object)
}

# ---- 桶内 JSON → PSCustomObject。传入 URL 只取路径：换成带签名的源站直读（源站已开回源鉴权，匿名读 403；
# 也不能经 CDN 读——边缘节点有缓存，写回名单前读到的必须是最新）。（PS5.1 对无 charset 响应按
# ISO-8859-1 解 .Content 会 mojibake，一律 RawContentStream 字节读 + UTF-8 解码——沿用 publish-index.ps1
# 实证写法；-ErrorAction Stop 让 404/网络错以 WebException 进调用方 catch，可按状态码分流） ----
function Read-CosJson {
    param([string]$Url)
    $c = [Text.Encoding]::UTF8.GetString([byte[]](Read-CosBytes $Url))
    return ($c | ConvertFrom-Json)
}

# ---- 桶内对象的原始字节（带签名读源站，同上）；一元逗号保住数组不拆散 ----
function Read-CosBytes {
    param([string]$Url)
    $rw = Invoke-WebRequest -UseBasicParsing -Uri (Get-SignedCosUrl $Url) -ErrorAction Stop
    return ,($rw.RawContentStream.ToArray())
}

function Read-CosText {
    param([string]$Url)
    return [Text.Encoding]::UTF8.GetString([byte[]](Read-CosBytes $Url))
}

function Get-Md5Hex([byte[]]$Bytes) {
    return ([BitConverter]::ToString([Security.Cryptography.MD5]::Create().ComputeHash($Bytes))).Replace('-', '').ToLowerInvariant()
}

# ---- 桶内对象的预签名 URL（10 分钟有效）；coscli 的输出行形如 msg="https://..." ----
function Get-SignedCosUrl {
    param([string]$Url)
    $key = ([Uri]$Url).AbsolutePath.TrimStart('/')
    $out = & $coscli -c $cfg signurl ('cos://sl/' + $key) -t 600
    if ($LASTEXITCODE -ne 0) { throw ('coscli signurl failed: ' + $key) }
    foreach ($line in $out) { if ($line -match 'msg="(https?://[^"]+)"') { return $Matches[1] } }
    throw ('coscli signurl: no url in output for ' + $key)
}

# ---- 读一份 suite.json → 对象；文件不存在（404）/ 坏 JSON / 顶层非对象 = $null（调用方从空表开始）。
# 其余失败（网络/5xx）上抛——否则一次网络抖动会把共享名单覆盖成单行。 ----
function Read-SuiteOrEmpty {
    param([string]$Url = ($cosBase + '/suite.json'))
    $suite = $null
    try {
        $suite = Read-CosJson $Url
    } catch {
        $ex = $_.Exception
        $is404 = ($ex -is [Net.WebException]) -and $ex.Response -and ($ex.Response.StatusCode -eq [Net.HttpStatusCode]::NotFound)
        # 只有 404（文件尚不存在）从空表开始，其余一律上抛——网络错是 WebException，签名失败（coscli 挂了）
        # 是别的异常，都不能当成空表写回。坏 JSON 不进 catch（Continue 下 ConvertFrom-Json 的错非终止，
        # Read-CosJson 返回 $null），由下方检查兜住
        if (-not $is404) { throw }
        $suite = $null
    }
    if (-not ($suite -is [pscustomobject])) { return $null }
    return $suite
}

# ---- 预览秘钥门槛（v2.5.0）：整套件只有一把秘钥，存本地 secrets\preview-key.txt（不入 git；作者发到粉丝群）。
# 名单顶层 previewKeyHash = 秘钥去首尾空白后按 UTF-8 的 SHA-256 小写十六进制，面板据此判断玩家输入对不对
# （只是门槛，挡住随手乱点的人，不是安全机制）。每次写名单都顺手刷新——改了秘钥文件，下一次发版/发预览即生效；
# 要立刻生效跑 set-preview-key.ps1 -Publish。文件不存在 = 不写该字段 = 面板不接受任何秘钥（预览未开放）。 ----
function Get-PreviewKeyHash {
    $keyPath = Join-Path $PSScriptRoot 'secrets\preview-key.txt'
    if (-not (Test-Path $keyPath)) { return $null }
    $key = [IO.File]::ReadAllText($keyPath, [Text.Encoding]::UTF8).Trim()
    if (-not $key) { return $null }
    return ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($key)))).Replace('-', '').ToLowerInvariant()
}

function Set-SuitePreviewKeyHash {
    param($Suite)
    if (-not $Suite) { return }
    $hash = Get-PreviewKeyHash
    if (-not $hash) { return }
    if ($Suite -is [System.Collections.Specialized.OrderedDictionary]) { $Suite['previewKeyHash'] = $hash }
    elseif ($Suite.PSObject.Properties['previewKeyHash']) { $Suite.previewKeyHash = $hash }
    else { $Suite | Add-Member -NotePropertyName previewKeyHash -NotePropertyValue $hash }
}

# ---- suite.json 整体写回桶根（临时文件 + 上传，用后即删；顺手刷新顶层 previewKeyHash） ----
function Save-Suite {
    param($Suite)
    Set-SuitePreviewKeyHash $Suite
    $temp = Join-Path $env:TEMP ('suite_' + [Guid]::NewGuid().ToString('N') + '.json')
    [IO.File]::WriteAllText($temp, ($Suite | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
    try {
        Publish-Suite $temp
    } finally { Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue }
}

# ---- mod 身份：读 <仓>/SurvivalLog.<Mod>/modcenter.json 的 display/summary；清单缺失回退命名约定。
# guid 一律按命名约定（清单 mcSpec 3 起不再写 id） ----
function Get-ModIdentity {
    param([string]$Mod)
    $guid = 'com.local.survivallog.' + $Mod.ToLowerInvariant()
    if ($Mod -eq 'ModCenter') {
        # ModCenter 自身无清单（管理端不发 modcenter.json），身份硬编码
        return [ordered]@{ guid = $guid; display = 'Mod 管理中心'; summary = '' }
    }
    $suiteRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent   # suite\tools -> suite -> 套件根
    $manifest  = Join-Path $suiteRoot ($Mod + '\SurvivalLog.' + $Mod + '\modcenter.json')
    if (Test-Path $manifest) {
        $m = [IO.File]::ReadAllText($manifest, [Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($m.id) { $guid = [string]$m.id }
        return [ordered]@{ guid = $guid; display = $m.display; summary = $m.summary }
    }
    return [ordered]@{ guid = $guid; display = $Mod; summary = '' }
}

# ---- suite.json 条目的版本行（v2.5.0 统一对象）：stage 必填；包名/地址按约定，不写 ----
function New-VersionRow {
    param([string]$Version, [ValidateSet('preview','release')][string]$Stage, [string]$Md5, [string]$Notes)
    return [ordered]@{ version = $Version; stage = $Stage; date = (Get-Date -Format 'yyyy-MM-dd'); md5 = $Md5; notes = $Notes }
}

function Get-VersionKey([string]$v) {
    $x = $null
    if ([version]::TryParse($v, [ref]$x)) { return $x }
    return [version]'0.0'
}

# ---- 版本行并入 versions：同版本号整行替换（预览转正 = 同版本行 stage 变 release；重发 = 覆盖），
# 版本号新的在前（不可解析的版本号排在最后） ----
function Merge-Versions {
    param($Versions, $Row)
    $rows = New-Object System.Collections.Generic.List[object]
    foreach ($r in @($Versions)) { if ($null -ne $r -and [string]$r.version -ne [string]$Row.version) { $rows.Add($r) } }
    $rows.Add($Row)
    # 一元逗号：结果始终是数组（否则只剩一个版本时 PowerShell 会把它拆成单个对象，写出 "versions": {...} 而不是 [...]）
    return ,@($rows | Sort-Object { Get-VersionKey ([string]$_.version) } -Descending)
}

# ---- suite.json 行构造（字段顺序固定；dll = 套件包内安装路径） ----
function New-SuiteRow {
    param([string]$Mod, $Update, $Identity)
    return [ordered]@{
        mod      = $Mod
        guid     = $Identity.guid
        display  = $Identity.display
        summary  = $Identity.summary
        dll      = 'plugins/SurvivalLog.' + $Mod + '.dll'
        version  = $Update.version
        asset    = $Update.asset
        md5      = $Update.md5
        gamekb   = $Update.gamekb
        assetUrl = $cosBase + '/mods/' + $Mod + '/' + $Update.asset
        notes    = $Update.notes
    }
}

# ---- v2.5.0 统一对象：把一个版本行并入桶根 suite.json 该 mod 条目的 versions[]（条目不存在则新建）。
# 只动 versions，不动条目上的旧平铺字段（过渡期旧版面板还在读它们） ----
function Upsert-SuiteVersion {
    param([string]$Mod, $Row)
    $suite = Read-SuiteOrEmpty
    $mods = @()
    if ($suite) { $mods = @($suite.mods) }
    $entry = $null
    foreach ($m in $mods) { if ($m -and [string]$m.mod -eq $Mod) { $entry = $m; break } }
    if (-not $entry) {
        $id = Get-ModIdentity $Mod
        $entry = [ordered]@{ mod = $Mod; display = $id.display; summary = $id.summary; versions = @() }
        $mods = @($mods + $entry)
    }
    $versions = @()
    if ($entry.PSObject.Properties['versions']) { $versions = @($entry.versions) }
    # 过渡期条目：旧平铺字段就是“当前正式版”，但它从没进过 versions——先补一行正式版。否则发完预览，
    # 新面板在 release 状态下找不到正式版本，会把整个 mod 藏起来（已装的还会掉进第三方区）
    $flatVer = ''
    if ($entry.PSObject.Properties['version']) { $flatVer = [string]$entry.version }
    if ($flatVer -and -not (@($versions | Where-Object { $_ -and [string]$_.version -eq $flatVer }).Count)) {
        $flatMd5 = ''
        if ($entry.PSObject.Properties['md5']) { $flatMd5 = [string]$entry.md5 }
        $flatNotes = $null
        if ($entry.PSObject.Properties['notes']) { $flatNotes = [string]$entry.notes }
        $versions = @($versions) + @([ordered]@{ version = $flatVer; stage = 'release'; md5 = $flatMd5; notes = $flatNotes })
    }
    $merged = Merge-Versions $versions $Row
    if ($entry -is [System.Collections.Specialized.OrderedDictionary]) { $entry['versions'] = $merged }
    elseif ($entry.PSObject.Properties['versions']) { $entry.versions = $merged }
    else { $entry | Add-Member -NotePropertyName versions -NotePropertyValue $merged }
    if ($suite) { $suite.mods = $mods } else { $suite = [ordered]@{ mods = $mods } }
    Save-Suite $suite
}

# ---- 撤出预览：从 suite.json 该 mod 条目的 versions[] 删掉全部 stage=preview 的版本行（zip 留在桶内）。
# 删空后条目若还带旧平铺正式版字段（过渡期），连 versions 一起去掉，回到纯旧格式行。
# 返回被删的版本号数组（空 = 该 mod 没有预览版本，未改动） ----
function Remove-SuitePreviewVersions {
    param([string]$Mod)
    $suite = Read-SuiteOrEmpty
    $entry = $null
    if ($suite) { foreach ($m in @($suite.mods)) { if ($m -and [string]$m.mod -eq $Mod) { $entry = $m; break } } }
    if (-not $entry -or -not $entry.PSObject.Properties['versions']) { return ,@() }
    $all = @($entry.versions)
    $pv = @($all | Where-Object { $_ -and [string]$_.stage -eq 'preview' })
    if ($pv.Count -eq 0) { return ,@() }
    $rest = @($all | Where-Object { -not ($_ -and [string]$_.stage -eq 'preview') })
    if ($rest.Count -eq 0 -and $entry.PSObject.Properties['version'] -and $entry.version) { $entry.PSObject.Properties.Remove('versions') }
    else { $entry.versions = $rest }
    Save-Suite $suite
    return ,@($pv | ForEach-Object { [string]$_.version })
}

# ---- suite.json upsert（过渡期正式发版用）：读桶根 -> 按 mod 原地替换/追加旧平铺行 -> 写临时文件 ->
# Publish-Suite 回桶根。-VersionRow 给出时并入该条目的 versions[]（随行保留，不清空） ----
function Upsert-SuiteRow {
    param($Row, [string]$SuiteUrl = ($cosBase + '/suite.json'), [switch]$EnsureV2, $VersionRow)
    $suite = Read-SuiteOrEmpty -Url $SuiteUrl
    $mods = @()
    if ($suite -and $suite.PSObject.Properties['mods']) { $mods = @($suite.mods) }
    $hit = $false
    for ($i = 0; $i -lt $mods.Count; $i++) {
        if ($mods[$i].mod -eq $Row.mod) {
            $carry = @()
            if ($mods[$i].PSObject.Properties['versions']) { $carry = @($mods[$i].versions) }
            if ($VersionRow) { $carry = Merge-Versions $carry $VersionRow }
            if ($carry.Count -gt 0) { $Row['versions'] = $carry }
            $mods[$i] = $Row; $hit = $true; break
        }
    }
    if (-not $hit) {
        if ($VersionRow) { $Row['versions'] = Merge-Versions @() $VersionRow }
        $mods = @($mods + $Row)
    }
    if ($suite -and $suite.PSObject.Properties['mods']) { $suite.mods = $mods; $out = $suite }
    elseif ($EnsureV2) { $out = [ordered]@{ schema = 2; generatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); mods = $mods } }
    else { $out = [ordered]@{ mods = $mods } }   # 顶层缺 mods 时 PS5.1 对不存在属性赋值抛语句级错，从空表重建
    Set-SuitePreviewKeyHash $out
    $temp = Join-Path $env:TEMP ('suite_' + [Guid]::NewGuid().ToString('N') + '.json')
    [IO.File]::WriteAllText($temp, ($out | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
    try {
        Publish-Suite $temp
    } finally { Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue }
}

# ---- 版本台账过滤：只保留桶内 mods/<Mod>/ 实际存在的 asset 行（含刚上传的新 zip；防僵尸版本），
# 其余顶层字段与行内字段原样保留；返回过滤后临时文件路径 ----
function Filter-VersionsByBucket {
    param([string]$Mod, [string]$VersionsPath)
    # Continue 偏好下 .NET/解析错只终止单条语句不终止函数（实测会带着 $null 继续产出空台账），前置条件显式抛错
    if (-not (Test-Path $VersionsPath)) { throw ('versions file not found: ' + $VersionsPath) }
    $v = [IO.File]::ReadAllText($VersionsPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if (-not $v.versions) { throw ('versions.json 缺 versions 数组: ' + $VersionsPath) }
    $out = & $coscli -c $cfg ls ('cos://sl/mods/' + $Mod + '/')
    if ($LASTEXITCODE -ne 0) { throw ('coscli ls mods/' + $Mod + '/ failed') }
    $bucketAssets = @{}
    foreach ($line in $out) {
        # 对象行 TYPE 列为存储类型（STANDARD 等），DIR 行排除；文件名 = key 最后一段
        if ($line -match '^\s*mods/[^/]+/(\S+)\s+\|\s+(?!DIR\b)') { $bucketAssets[$Matches[1]] = $true }
    }
    $kept = @($v.versions | Where-Object { $bucketAssets.ContainsKey([string]$_.asset) })
    $v.versions = $kept
    $temp = Join-Path $env:TEMP ('versions_' + $Mod + '_filtered.json')
    [IO.File]::WriteAllText($temp, ($v | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
    return $temp
}

# ---- 条目 versions[] 按桶内实际 zip 过滤（包名按约定 SurvivalLog.<Mod>_v<version>.zip）：只留桶里还有包的
# 版本行，防僵尸版本；返回数组（可为空） ----
function Filter-SuiteVersionsByBucket {
    param([string]$Mod, $Versions)
    $rows = @($Versions | Where-Object { $null -ne $_ })
    if ($rows.Count -eq 0) { return ,@() }
    $ledger = Join-Path $env:TEMP ('suitever_' + $Mod + '.json')
    $stub = @($rows | ForEach-Object { [ordered]@{ version = [string]$_.version; asset = ('SurvivalLog.' + $Mod + '_v' + [string]$_.version + '.zip'); md5 = [string]$_.md5 } })
    [IO.File]::WriteAllText($ledger, ([ordered]@{ versions = $stub } | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding($false)))
    $kept = @(([IO.File]::ReadAllText((Filter-VersionsByBucket $Mod $ledger), [Text.Encoding]::UTF8) | ConvertFrom-Json).versions | ForEach-Object { [string]$_.version })
    return ,@($rows | Where-Object { $kept -contains [string]$_.version })
}

# ---- coscli cp 底层（失败抛错；目标须写完整对象路径，见 sync-cos.ps1 cp 注；只传名单类对象，一律带 $cosNoCacheMeta） ----
function Send-CosObject {
    param([string]$LocalPath, [string]$CosObjectPath)
    & $coscli -c $cfg cp $LocalPath $CosObjectPath --meta $cosNoCacheMeta
    if ($LASTEXITCODE -ne 0) { throw ('coscli upload failed: ' + $CosObjectPath) }
}

# ---- 过渡期小文件上传（mods/<Mod>/update.json、versions.json）。名单 suite.json 不许走这里：必须经
# Publish-Suite（它会同步写指纹 suite.ver） ----
function Upload-File {
    param([string]$LocalPath, [string]$CosObjectPath)
    if ($CosObjectPath -eq 'cos://sl/suite.json') { throw 'suite.json 只能经 Publish-Suite 发布（要同步写指纹 suite.ver）' }
    Send-CosObject $LocalPath $CosObjectPath
}

# ---- 名单发布唯一入口（全套件写 suite.json 的只有这里）：上传名单 → 用同一份本地字节算 MD5 写指纹
# suite.ver → 带签名读回两者核对。指纹是客户端「名单没变就不下载名单」的依据（suite.ver 几十字节，省掉
# 玩家每次启动的名单流量）；指纹与名单不一致 = 玩家看不到新版本，所以三条硬保证：
#   ① 先名单后指纹（名单没传成功就不写指纹）② 指纹取自刚上传的那份文件，不另外计算
#   ③ 传完读回核对，不一致抛错中止——重跑同一命令即修复 ----
function Publish-Suite {
    param([string]$LocalPath)
    $md5 = (Get-FileHash -Algorithm MD5 -LiteralPath $LocalPath).Hash.ToLowerInvariant()
    Send-CosObject $LocalPath 'cos://sl/suite.json'
    $stamp = Join-Path $env:TEMP ('suite_' + [Guid]::NewGuid().ToString('N') + '.ver')
    try {
        [IO.File]::WriteAllText($stamp, $md5, (New-Object Text.UTF8Encoding($false)))
        Send-CosObject $stamp 'cos://sl/suite.ver'
    } finally { Remove-Item -LiteralPath $stamp -ErrorAction SilentlyContinue }
    Assert-SuiteStamp $md5 (Read-CosBytes ($cosBase + '/suite.json')) (Read-CosText ($cosBase + '/suite.ver'))
    Write-Host ('=== cos suite.json + suite.ver 已发布（指纹 ' + $md5 + '，读回核对通过）===')
}

# ---- 指纹一致性核对（纯函数，可单测）：桶内名单字节的 MD5、桶内指纹，都必须等于本地名单的 MD5 ----
function Assert-SuiteStamp {
    param([string]$Md5, [byte[]]$RosterBytes, [string]$Stamp)
    $remoteMd5 = Get-Md5Hex $RosterBytes
    $stamp = ([string]$Stamp).Trim()
    if ($remoteMd5 -ne $Md5 -or $stamp -ne $Md5) {
        throw ('名单指纹不一致，玩家可能看不到这次更新——重跑同一命令即可：本地=' + $Md5 + ' 桶内名单=' + $remoteMd5 + ' 桶内指纹=' + $stamp)
    }
}

function Read-CosJsonOptional {
    param([string]$Url)
    try {
        return (Read-CosJson $Url)
    } catch {
        $ex = $_.Exception
        if (($ex -is [Net.WebException]) -and $ex.Response -and ($ex.Response.StatusCode -eq [Net.HttpStatusCode]::NotFound)) { return $null }
        throw
    }
}
