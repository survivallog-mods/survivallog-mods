# 07 - 游戏资料库（gamekb）：设计与机制

> 2026-10-23 首版设计定稿；**2026-12-30 完成 v2 架构演进并实机验收**（详见 [ADR 001](adr/001-hybrid-abi-scan-and-per-mod-contract.md)、[ADR 002](adr/002-gamekb-sync-three-layer-diff-and-dual-pass-abi.md)、[ADR 003](adr/003-tiered-autofix-boundary-and-safety-gates.md)）。本文档是 gamekb 的权威说明（"项目记忆文档"），
> 与 [05-版本管理与发版.md](05-版本管理与发版.md) 同级：05 管"怎么发版"，本文管"游戏更新了怎么同步资料、怎么核对 mod 兼容"。
> 状态：**v2 已实施（2026-12-30）**。工具在 `tools/gamekb/`，数据在 `..\gamekb\`（suite 仓外一层、
> 不在任何 git 仓内——2026-10-28 迁移 T5 定址；suite `.gitignore` 的 `/gamekb/` 锚位系预留未用）。

## 0. 已定决策（2026-10-23 初版 → 2026-12-30 v2 定案）

| 决策点 | 定案（v2 现行） |
|---|---|
| 采集范围 | **六层全采**：`binaries/`、`il2cpp/`、`tables/`、`webui/`、新增 `workshop_api/`（镜像 `<游戏>\Mods\_Guide\`）与 `meta.json` |
| ConfigDumpProbe（表数据探针） | **v2 升级**：从泛型实参动态取 `TKey`（完整采集 `Config_GlobalSetting` 等字符串键表）、按 `rowType` 去重跳过复合键二级字典、过滤 `Il2CppObjectBase` 属性与 `*_k__BackingField`；由 `-AutoProbe` 在 `plugins._sync_hold\` + `-nomods` 纯净沙箱临时注入，不常驻 `plugins\` |
| 存放位置 | **suite 仓外一层 `..\gamekb\`**（2026-10-28 迁移 T5 定址，天然不入库）；公开内容仅限工具源码、各仓契约与本文档 |
| 保留代数 | **保留最近 2 代完整快照**（2026-12-30 ADR 002 拍板，替代 11-05 的"只留 1 代"；`-KeepVersions 2` 默认；同日热修暂存 `.hotfix-prev` 后收尾清理；四层 diff 随新版留存在 `<ver>/diffs/`） |
| DummyDll / il2cpp.h | **不逐版留存**；保留源二进制（`GameAssembly.dll` + `global-metadata.dat`），按需随时重出 |
| 依赖契约与兼容检测 | **退役集中式 `moddeps.json` + `modcompat_check.js`**；全面切换至 **Cecil `AbiCheck`（Pass 1）+ `dotnet build`（Pass 2）+ 官方工坊 `-validate-mods-strict` + 每 Mod 极简 `game-contract.json`（`contractSpec: 1`）+ `compat_scan.js` + `survivallog-game-sync` Skill**（ADR 001/003） |
| 储物柜直达（CabinetEverywhere）筛选 NOFRAME 问题 | **不属 gamekb 范围**，作者自理（2026-10-23 历史排查记录） |

## 1. 背景与目标

2026-10-23 游戏更新（buildid 26157732）当日做了一次完整影响排查，全流程人工：保全旧 dump 基线 →
对更新后二进制跑 Il2CppDumper → 手工清洗 diff（TypeDelta/RVA 注释噪声两轮翻车）→ 逐 mod 核对
依赖清单 → 字节签名静态扫描 → 读运行时日志互证。约 1.5 小时，且产物散落（基线在 il2cppdumper
目录、对比报告在临时目录、核对结论在会话记忆）。

gamekb 的目标：把这套流程**工具化、版本化、一条命令化**——

1. 每次游戏更新后 `gamekb_sync.ps1` 一条命令完成：版本快照（代码/数据/界面/元数据）+ 与上一版的
   结构 diff + 全套件 mod 依赖兼容核对，产出 `diff_from_<上一版>.md` 一页定案。
2. mod 开发基于 gamekb：查类型/方法/字段/表数值不再临场跑 dumper 或探针；DESIGN.md 与 RE 笔记
   锁版本引用，杜绝旧地址/旧偏移混用。
3. 发版门禁的一环：游戏更新 → sync → modcompat 全绿 → 实机启动自证 → 发版（v1.3.7"改代码页权限
   必崩"与"发版前必须实机启动"教训的制度化）。

**非目标**：素材层全量解包（data.unity3d 不入 KB，需要时用现成 `tools/unityfs_extract.js` 按需解）；
MainPackage 加密 bundle 破解（无计划）；任何形式的公开分发（见 §5 红线）。

## 2. 采集范围（六层，渠道全部实证过）

| 层 | 内容 | 渠道 | 单版体积 |
|---|---|---|---|
| 代码层 (`il2cpp/`) | `dump.cs` / `script.json` / `stringliteral.json`（类·方法·字段·地址·字符串字面量） | Il2CppDumper v6.7.46（3 参 CLI，自动补 `RequireAnyKey=false`） | ~250MB |
| 数据层 (`tables/`) | **全部 145 张 `Config_*` 纯净配置表**（含 `Config_GlobalSetting` 等字符串键表，0 降级、无插件污染） | ConfigDumpProbe v2（纯净沙箱 `-AutoProbe` 运行时直读内存解密表） | ~10–20MB |
| 界面层 (`webui/`) | WebUI 全部 html/js/css/图（明文） | `robocopy /MIR` 镜像 `SurvivalLog_Data\StreamingAssets\WebUI` | ~500MB |
| 官方工坊接口层 (`workshop_api/`) | Schema（`mod.schema.json`/`content.schema.json`）、`ChangeLog_zh.md`、Lua API 存根（`slgame_mod_api.lua`）、官方数据（`OfficialRecipes.json`/`OfficialCooking.json` 等） | `robocopy /MIR` 镜像 `<游戏>\Mods\_Guide\` | ~几 MB |
| 元数据 (`meta.json`) | `buildid`、`runtime_assets_version`、`unity_version`（实读 `UnityPlayer.dll`）、`workshop_format_max`、`workshop_api_max`、`interop_assembly_hash`、`partial`、三件 SHA256 | `appmanifest_4164790.acf` + `RuntimeAssets_MainPackage.version` + `UnityPlayer.dll` + `mod.schema.json` + `interop\assembly-hash.txt` | 微量 |
| 源二进制 (`binaries/`) | `GameAssembly.dll` + `global-metadata.dat`（**一切的本源**，可随时重跑 dumper/sigscan/反汇编） | 拷贝 | ~140MB |

## 3. 目录结构与命名

```
gamekb/                            ← suite 仓外一层（..\gamekb）
  2026-12-30_27783103/            ← 每版一目录：<捕获日期>_<buildid>；默认保留最近 2 代（-KeepVersions 2）
    meta.json                      ← 见下方 v2 schema（含五元组哈希/Unity/工坊上限/interop 哈希/partial）
    binaries/
      GameAssembly.dll
      global-metadata.dat
    il2cpp/
      dump.cs  script.json  stringliteral.json
    tables/
      _index.json  _DONE.txt       ← 表名/行数/字段清单/纯净内容哈希（145 表、0 degraded）
      Config_GlobalSetting.json  Config_Item.json  Config_Furniture.json  ...
    webui/                         ← StreamingAssets\WebUI 全量镜像
    workshop_api/                  ← <游戏>\Mods\_Guide\ 全量镜像（schema/ChangeLog/Lua API/官方配方数据）
    diffs/                         ← 四层结构化 diff（清旧前前置落盘）+ 官方工坊严格校验报告
      diff_il2cpp.json    diff_il2cpp.md
      diff_webui.json     diff_webui.md
      diff_tables.json    diff_tables.md
      diff_workshop_api.json  diff_workshop_api.md
      workshop_mod_report.json
    compat_report.json             ← 全套件 34 单元双轨兼容性扫描报告（JSON + MD）
    compat_report.md
  2026-12-30_27783103.hotfix-prev/ ← 仅同日同 buildid 二次热修时短暂存在作 diff 基线，收尾自动清理
  steam_shots/  webui_shots/       ← 截图等工件目录（非 ^\d{4}-\d{2}-\d{2}_\d+$，sync 不碰）
```

- `meta.json` schema（v2）：

```json
{
  "buildid": 27783103,
  "runtime_assets_version": "1.3.26018",
  "unity_version": "6000.2.7f2 (9f600a1b48e4)",
  "workshop_format_max": 23,
  "workshop_api_max": 18,
  "captured_at": "2026-12-30T11:34:38+08:00",
  "sha256": {
    "GameAssembly.dll": "…",
    "global-metadata.dat": "…",
    "Mods/_Guide/ChangeLog_zh.md": "…"
  },
  "interop_assembly_hash": "e8d6e33eb2bb3e99bc5ec2208b4d288e",
  "tools": { "il2cppdumper": "6.7.46", "dumpdiff": "2.0" },
  "partial": false,
  "notes": "人工备注：本版要点"
}
```

- 工具不入 gamekb，归仓库 `suite/tools/gamekb/`（入库，见 §4）：
  - 同步编排：`gamekb_sync.ps1`、`gamekb_sync_lib.ps1`
  - 四层 diff：`dumpdiff.js`、`webuidiff.js`、`tablesdiff.js`、`workshopdiff.js`
  - 双轨兼容与契约：`compat_scan.js`、`contract_extract.js`、`AbiCheck/`（Mono.Cecil CLI）、`sigscan.js`、`suite-roster.json`、`modshared-contract.json`、`lib/`、`tests/`
  - 已退役（保留只读供 `--migrate-moddeps` 兼容）：`moddeps.json`、`modcompat_check.js`

## 4. git 与版权红线

- **数据目录在 suite 仓外一层（`..\gamekb\`），不在任何 git 仓内**（2026-10-28 迁移 T5 定址；
  早先"整目录 .gitignore"方案留有 `/gamekb/` 锚位未用）。理由：dump/表数值/游戏二进制/
  WebUI 资源/官方 `_Guide` 镜像均为游戏本体衍生物，仓库公开，公开即侵权风险，
  与 N网 mod 转载红线（[03-教训与红线.md](03-教训与红线.md)）同理。
- **公开内容仅限**：`suite/tools/gamekb/` 工具源码与 `suite-roster.json` / `modshared-contract.json`、各活跃仓 `SurvivalLog.<Mod>/game-contract.json`、工坊仓 `contracts/<slug>.game-contract.json`（只含接口软契约与调用链摘要）、本文档与 ADR 001–003。四层 diff 与 `compat_report.*` 含游戏符号明细，**留在本地 gamekb 内不入库**。
- 现有先例延续：`tools/il2cppdumper/`、`tools/webui_src/`、`tools/il2cpp_out/` 已在 .gitignore；
  `tools/webui_src/` 已停止更新（被 `gamekb/<ver>/webui` 取代）。

## 5. 同步流水线 `tools/gamekb/gamekb_sync.ps1`

纯 ASCII（PS 5.1 无 BOM 坑红线），全部 JSON/MD 产物强制 UTF-8 无 BOM。步骤：

1. **定位游戏 + Gate 0 注入链检查**：注册表 `HKCU:\Software\Valve\Steam` → `libraryfolders.vdf` → `appmanifest_4164790.acf` 定位安装目录；校验注入链 4 件套（`winhttp.dll`、`doorstop_config.ini`、`dotnet\`、`BepInEx\core\BepInEx.Unity.IL2CPP.dll`），`-AutoProbe` 时缺失即拒绝执行。
2. **五元组幂等闸与动作决策**：计算五元组 `(buildid, GameAssembly.dll SHA256, global-metadata.dat SHA256, runtime_assets_version, Mods\_Guide\ChangeLog_zh.md SHA256)`：
   - 与最新完整快照（`partial == false`）完全一致 → `noop` 退出 0；
   - 同目录五元组一致但 `partial == true` → `resume` 续跑缺项；
   - 同日同 `buildid` 但五元组任一项变化（热修）→ 将旧目录暂移为 `<ver>.hotfix-prev` 作本轮 diff 基线（独立于 `^\d{4}-\d{2}-\d{2}_\d+$` 排序，收尾随保留策略清理），走 `hotfix` 全采；
   - 新日期或新 `buildid` → `fresh` 新建 `<YYYY-MM-DD>_<buildid>`。
3. **6 层离线采集**：拷贝源二进制 → 跑 Il2CppDumper（跑前查残留防覆盖、自动将 `config.json` `RequireAnyKey` 改为 `false`、`try/finally` 释放进程句柄、跑后从 exe 目录**移动**产物至 `<ver>/il2cpp/`）→ `robocopy /MIR` 镜像 `webui/` 与 `workshop_api/`（`<游戏>\Mods\_Guide\`）→ 实读 `UnityPlayer.dll` 版本与 `workshop_api/schema/mod.schema.json` 上限写出初始 `meta.json`（`partial: true`）。
4. **前置离线三层 diff**：在 `<ver>/diffs/` 生成 `diff_il2cpp.{json,md}`（`dumpdiff.js` 剥 `|-RVA:`/短偏移/保留泛型元数与嵌套类）、`diff_webui.{json,md}`（`webuidiff.js` 按 `lib/roster.js` 动态排除套件自写图标）、`diff_workshop_api.{json,md}`（`workshopdiff.js` 拆 `ChangeLog_zh.md` + Schema + Lua API + 官方配方碰撞基线）。
5. **纯净沙箱 `-AutoProbe`（单次启动同采 `interop` + `tables`）**：
   - **单实例红线**：检测到 `SurvivalLog` 进程在跑时**绝不等待、绝不杀进程**，立即降级离线并保持 `meta.json.partial = true`。
   - **崩溃自愈与插件隔离**：空闲时先检查并还原历史残留的 `BepInEx\plugins._sync_hold\`，再将当前所有已装插件整体暂移至 `plugins._sync_hold\`，仅拷入最新构建的临时 `SurvivalLog.ConfigDumpProbe.dll`。
   - **强制刷新过期 `interop`**：若本机二进制 SHA256 与现有 `.gamekb-stamp.json` 不符，主动删除 `BepInEx\interop\assembly-hash.txt` 强制 BepInEx 重生 `interop/*.dll`。
   - **无弹窗直启**：写入临时 `<游戏>\steam_appid.txt`（`4164790`，仅新建时清理）并直接启动 `SurvivalLog.exe -nomods`（隔离全部工坊 Mod 且绕开 `steam://` 自定义参数确认弹窗）。
   - **自证与收尾**：同时轮询 `BepInEx\gamekb_tables\<raVer>\_DONE.txt` 与 `BepInEx\interop\assembly-hash.txt` 就绪 → 强杀并回读确认进程死透 → 移走表目录至 `<ver>/tables/` → 写入 `<游戏>\BepInEx\interop\.gamekb-stamp.json`（记录 `assemblyHash` + 双二进制 SHA256，取代 `LastWriteTime` 作为 Gate 0 权威新鲜度判据）→ 更新 `meta.json` 的 `interop_assembly_hash` 并置 `partial = false`；`finally` 内**无条件还原 `plugins._sync_hold\`、删临时探针 DLL 与新建的 `steam_appid.txt`**。
6. **官方工坊严格校验（`-SkipWorkshopValidate` 可跳过）**：沙箱还原后，在 `DOORSTOP_DISABLE=TRUE` + 临时 `steam_appid.txt` 下直跑 `SurvivalLog.exe -validate-mods -validate-mods-strict -modpath "<workshop>\mods"`（对未检查/禁用项逐个补跑单 Mod 校验），先判退出码 `2`/超时 → 标 `CANNOT_VALIDATE`（严禁读陈旧 `mod_report.json`），按 `folder` 归并写入 `<ver>/diffs/workshop_mod_report.json`。
7. **表 diff + 双轨兼容扫描 + 保留策略清理**：
   - 表齐后跑 `tablesdiff.js` → `<ver>/diffs/diff_tables.{json,md}`；
   - 跑 `compat_scan.js` → `<ver>/compat_report.{json,md}`；
   - 按 `-KeepVersions`（默认 **2**）清理更早快照目录及 `.hotfix-prev`；当新版仍 `partial == true` 或表未收齐时**绝不清理旧版**。

## 6. ConfigDumpProbe v2 规格（`suite/SurvivalLog.ConfigDumpProbe`）

一次性取证探针，与 ActionProbe/ViewportProbe 同族。**红线：探针 ≠ 玩家 mod**——绝不进发布白名单、安装器 `[Files]` 与 `InstallDelete` 名单，且 **v2 起不再常驻 `BepInEx\plugins\`**，仅由 `-AutoProbe` 临时注入并在 `finally` 移出。

- **触发**：轮询 `ConfigManager` 实例就绪 + 首个 `_Config_*_Dict` 非空（主菜单阶段即就绪），经两轮间隔快照比对（表数与各行数不变）确认加载稳定后开始 dump。
- **动态泛型枚举与去重**：反射 `ConfigManager` 全部 `_Config_*_Dict` 字段/属性，从泛型实参动态读取 `TKey` 与 `TValue`（不再硬编码 `typeof(int)`，完整覆盖 `Config_GlobalSetting` 等字符串键表）；按 `rowType` 去重并跳过复合键二级索引（如 `_Config_DailyWeather_DayHour_Dict`）。
- **纯净列序列化与去噪**：显式过滤 `Il2CppObjectBase` 属性（`Pointer`/`ObjectClass`/`WasCollected`）与编译器生成的 `*_k__BackingField`；主键写入行对象的 `_key`（经统一 `ValueToJson` 转换且不混入 `columns`），保证同类未变表跨版本内容 SHA256 100% 稳定。单表序列化包入 `try/catch`，非可序列化字段降级为 `ToString()` 并在 `_index.json` 标注 `degraded`（v2 实测 145 表 **0 degraded**）。
- **产物与自证**：逐表写 `BepInEx\gamekb_tables\<runtime_assets_version>\`，全部落盘并 Flush 后写 `_index.json` 与 `_DONE.txt`（格式：`tables=<N> rows=<R> deg=<D> ver=<raVer> at=<timestamp>`）。零配置（不写 cfg）、不挂 Harmony（纯读）。

## 7. 双层契约与双轨兼容扫描体系（替代旧 `moddeps.json` + `modcompat_check.js`）

> **历史迁移说明（2026-12-30）**：集中式 `suite/tools/gamekb/moddeps.json` 与 `modcompat_check.js` 已正式退役（保留只读仅用于 `contract_extract.js --migrate-moddeps` 向后兼容）。现行体系按 [ADR 001](adr/001-hybrid-abi-scan-and-per-mod-contract.md) 与 [ADR 003](adr/003-tiered-autofix-boundary-and-safety-gates.md) 运行。

1. **动态活跃花名册（`suite-roster.json` + `lib/roster.js`）**：自动扫描父工作区全部活跃 BepInEx 仓（排除 `suite-roster.json` 内 `archived` 归档仓）、`survivallog-workshop-mods/mods/*` 官方工坊 Mod 及 `suite/ModShared`（当前共 **34 个活跃单元**：28 BepInEx + 5 Workshop + 1 ModShared）。
2. **极简标准化软契约（`contractSpec: 1`）**：
   - BepInEx 活跃仓：`<Mod>/SurvivalLog.<Mod>/game-contract.json`（不入 `<EmbeddedResource>`，不打进 DLL）；
   - 公共源码 `ModShared`：`suite/tools/gamekb/modshared-contract.json`（避开 `push_modshared.ps1` 自动镜像，检测结论自动级联至全部下游消费仓）；
   - 官方工坊 Mod：`survivallog-workshop-mods/contracts/<slug>.game-contract.json`（不放进 `mods/<slug>/` 防污染上传包）。
   - **只登记机器猜不到的 6 维软契约与 1–5 条 `chains`**（`hooks`/`events`/`typeWatch`/`tables`/`enums`/`webui`/`assets`/`save`/`nativeSigs`/`workshop`/`chains`），普通 C# 编译期直调由 `AbiCheck` 零文档覆盖；空段省略。
3. **双轨硬校验 + 漂移防护**：
   - **Pass 1（`AbiCheck` Mono.Cecil CLI）**：注册 `interop` + `core` + `dotnet` 三目录，强制校验 `HasThis` 与 `.ctor`/`.cctor` 声明类型严格匹配，直接扫描每个活跃 BepInEx 仓最新 release zip（或未发版 bin DLL）中的全部 DLL，秒级捕获 `missing-type` / `missing-member` / `return-type-changed` / `optional-param-added` / `param-mismatch` / `static-mismatch`，并支持 `--verify-contract` 核对 `hooks`/`enums`（含 `global-metadata.dat` 常量值）。
   - **Pass 2（`dotnet build` + `*.Tests.csproj`）**：`compat_scan.js --build-all` 或定点修复时重编并再扫新编 DLL。
   - **工坊轨**：消费 `<ver>/diffs/workshop_mod_report.json` + `<游戏>\Mods\mod_report_runtime.txt` + `diff_workshop_api.json` + 官方配方多重集碰撞检测（含 `disabled:true`）+ `workshop.generators` 沙箱干跑。
   - **防漂移（`contract_extract.js`）**：按 `.csproj` 精确编译集与官方白名单抽取候选（`--extract`）并对 5 类高置信度软锚点执行 `--check-drift`（标出 `DRIFT`/`STALE`/`DISABLED_SOURCE`，支持精确 `ignoreDrift` 豁免）。
4. **编排与上层闭环**：`compat_scan.js <verDir>` 统一执行 Gate 0 + 双轨硬校验 + 6 维契约评估 + 漂移检查，产出 `<ver>/compat_report.{json,md}`（Gate 0 未绿顶栏标 `[PARTIAL_SCAN]`，有非 `GREEN`/`REVIEW` 项退出码 1）；`survivallog-game-sync` Skill 消费该报告，按 **L1 / L2 / L3 分级边界、4 条 L1→L3 硬红线、脏树 `DIRTY_SKIP`、L2 两轮熔断回滚与 UI 核验门禁**完成闭环适配。

## 8. 与开发/发版流程的联动

1. **契约与 DESIGN.md 同步**：改挂钩点、配置表字段、WebUI 注入面或工坊引用时，必须同步维护该仓 `game-contract.json`（或 `modshared-contract.json` / `contracts/<slug>.game-contract.json`）与 `DESIGN.md`，并跑 `contract_extract.js --check-drift` 与 `compat_scan.js --mod <Name>` 确认 `0 DRIFT / 0 STALE`。`verifiedGamekb` 仅在 Gate 0 全绿、单测/ABI 全过且无挂起 UI 核验项时才推进。
2. **RE 笔记版本锁定**：任何文档/记忆引用方法地址（RVA）、字段偏移，必须带 gamekb 版本号；跨版本引用旧地址先查 `<ver>/diffs/diff_il2cpp.md`。
3. **更新适配与发版门禁顺序**（接进 05 号文档与 `survivallog-game-sync` / `survivallog-release` Skill）：
   游戏更新 → `gamekb_sync.ps1 -AutoProbe` → 过目 `<ver>/compat_report.md` 与 `<ver>/diffs/` → 按 L1/L2/L3 边界适配并验证（WebUI 改动必经实机/浏览器核验）→ 无红灯后移交 `survivallog-release` / 各仓 `release.ps1` 发版。
4. **表数值查阅**：写 mod 找设定实数（含 `Config_GlobalSetting` 全局常量）直接查 `gamekb/<ver>/tables/`（145 张纯净表，无插件污染），不再临时写探针。

## 9. 首版基线（从现有产物迁入，实施第 2 步；两目录已于 2026-11-05 按"只留最新"策略清理，下表留档）

| 版本目录 | 来源 | 构成 |
|---|---|---|
| `2026-10-21_<prevbuildid>/` | `tools/il2cppdumper/base_v20261021/` 五件套 | partial: true（无 binaries/webui/tables；buildid 从 appmanifest 历史不可得时以 `2026-10-21_pre26157732` 命名并在 meta 注明） |
| `2026-10-23_26157732/` | 当日新 dump（`tools/il2cppdumper/` 现存五件套）+ 游戏目录拷 GameAssembly/global-metadata + WebUI + 首跑 ConfigDumpProbe | 完整版；`diff_from_2026-10-21.md` 用当日人工对比结论补齐（含 +39/-0 类型清单与全绿核对表） |

## 10. 实施步骤（概要；排期后按 writing-plans 出细案）

| # | 内容 | 验收 |
|---|---|---|
| 1 | `_dumpdiff.js`/`_sigscan.js` 转正为 `tools/gamekb/dumpdiff.js`/`sigscan.js`（去下划线、输出规范化、`-Focus` 支持从 moddeps 读） | 对两版基线重跑，结论与 2026-10-23 人工核对一致 |
| 2 | 建 `gamekb/` 目录 + .gitignore + 按 §9 迁入两版基线 | 目录结构齐、meta.json 齐、`git status` 不出现 gamekb |
| 3 | 写 ConfigDumpProbe 工程 + 实机跑 2026-10-23 版 | `_DONE.txt` 生成；抽查 Config_Action 行数≈4187（QuickAction v2.1.2 实测值）、Config_Furniture 含 ColdRate 字段 |
| 4 | 写 `moddeps.json`（9 mod + ModShared 全清单）+ `modcompat_check.js` | 对 2026-10-23 版跑出全绿 |
| 5 | 写 `gamekb_sync.ps1` 收编全流程 | 幂等重跑 exit 0；对当前 buildid 不重复建目录 |
| 6 | 本文档状态改"已实施" + 补迭代维护清单；CHANGELOG；05 号文档发版流程加 gamekb 门禁引用 | 文档互链无死链 |

## 11. 风险与对策

| 风险 | 对策 |
|---|---|
| dumper 输出落 exe 目录覆盖产物 / `RequireAnyKey` 卡死 | sync 脚本跑前检查残留、自动置 `RequireAnyKey=false`、跑后"移动而非复制"（§5.3） |
| 采表时本机插件污染内存表或工坊 Mod 干扰 | `-AutoProbe` 将插件移至 `plugins._sync_hold\` + 直启 `SurvivalLog.exe -nomods` + `finally` 无条件还原（§5.5） |
| Steam 时间戳导致 `interop` 假新鲜 | 彻底弃用 `LastWriteTime`，以 `BepInEx\interop\.gamekb-stamp.json` 双 SHA256 作 Gate 0 权威判据；二进制变更时主动删 `assembly-hash.txt` |
| 坏 BepInEx 插件拖死官方工坊校验或读取陈旧 `mod_report.json` | 沙箱还原后在 `DOORSTOP_DISABLE=TRUE` 下跑 `-validate-mods-strict`；先判退出码 `2`/超时标 `CANNOT_VALIDATE` |
| ConfigDumpProbe 混进发布套件或常驻拖慢启动 | 探针红线名单制（§6），publish 白名单不含它，且 `-AutoProbe` 用后即删 |
| 表 dump 时作者正在玩 | 检测到 `SurvivalLog` 进程运行即中止 `-AutoProbe` 并降级 `partial=true`（§5.5） |
| 磁盘增长 | 默认保留最近 2 代完整快照（`~2GB`，`-KeepVersions 2` 可调），表未收齐时不清理 |
| ps1 编码坑 | `.ps1` 一律 ASCII-only；JSON/MD 一律 UTF-8 无 BOM |
| 契约与源码漂移 | `contract_extract.js --check-drift` 纳入 `compat_scan.js` 常规门禁；改挂钩点必同步 `game-contract.json` 与 `DESIGN.md` |
| 假 L1 自动重编掩盖语义变化或污染脏工作区 | 4 条确定性 L1→L3 硬红线 + 脏工作区 `DIRTY_SKIP` + L2 两轮熔断回滚（ADR 003） |

## 12. 附：本机制验证过的实证链（2026-10-23）

- 更新检测：appmanifest buildid 26157732、RuntimeAssets 版本 1.1.19611；
- dump 对比：24754→24793 类型，+39/-0（新增 HomeStock 体系、工作台配方收藏/已看/拆包、配方静态缓存）；
- 依赖核对：11 个 ItemManager 挂钩、WebUIVm.HandleCallback、BagComponent.OnInit、
  Ac_ToolTable_RefreshBag、ToolTableManager.TryCreateItem/RefreshRecipeList、10 个表访问器、
  10 个配置行类、ActionType/FurnitureType 枚举——全部存活；
- 字节签名：FridgeChill 20 字节签名新 DLL 唯一命中 @0x29756C5、旧槽值 0.1，与运行时日志互证；
- 运行时：interop 自动重生、9 插件全部"生效"。

### 附：2026-11-05 同步实证（首次全流程半自动跑通，策略换为"只留最新"）

- 更新检测：appmanifest buildid 26454866（跨两个游戏版本：1.1.20151 10-29 与 1.1.20719 11-05，
  前者未单独快照）、RuntimeAssets 版本 1.1.20719；Unity 引擎未变（6000.2.7f2）；
- dump 对比：25296→25356 类型，+54/-0（CasualHorde 休闲尸潮体系、CookingDishPriority、
  TruthRecorderManager、SmartRecommendManager 扩展等）；
- 表：125 张 / 49047 行（上版 48534）；游戏运行中探照常落盘 `_DONE.txt`，无需拉起游戏；
- modcompat 全绿（RED=0 WARN=0，FridgeChill 签名 1 命中旧槽 0.1）；
- 修掉 sync 两个潜伏 bug（首跑即现）：kbRoot 误指 suite 内（实际数据在仓外一层）、`$prev`
  误选 `webui_shots` 等非版本目录；另加固 `$raVer` 反序列化污染（meta 里曾写入 PSPath 垃圾）；
- 保留策略执行：清理 2026-10-21/2026-10-23 两目录（释放 ~1.2GB）与游戏侧旧表 dump；
  幂等闸验证 `no update ... exit 0`。

### 附：2026-12-30 v2 架构实机同步与全套件验证实证（`2026-12-30_27783103`）

- 更新检测与元数据：appmanifest buildid `27783103`、RuntimeAssets `1.3.26018`、Unity `6000.2.7f2 (9f600a1b48e4)`、官方工坊上限 `workshop_format_max=23 / workshop_api_max=18`、`interop_assembly_hash=e8d6e33eb2bb3e99bc5ec2208b4d288e`、`partial=false`；
- 纯净沙箱采表：`gamekb_sync.ps1 -AutoProbe` 通过 `plugins._sync_hold\` + `steam_appid.txt` + `SurvivalLog.exe -nomods` 单次直启完成全表与 `interop` 采集，落盘 **145 张表 / 65,268 行 / 0 degraded**（完整涵盖 `Config_GlobalSetting` 等字符串键表，无 `Pointer`/`*_k__BackingField` 噪声），写出 `BepInEx\interop\.gamekb-stamp.json` 并完整还原全部已装插件；
- 四层 diff 与工坊校验：`<ver>/diffs/` 下产出 `diff_il2cpp.{json,md}`、`diff_webui.{json,md}`、`diff_tables.{json,md}`、`diff_workshop_api.{json,md}` 与 `workshop_mod_report.json`（`DOORSTOP_DISABLE=TRUE` 隔离校验）；
- 全套件双轨扫描：`compat_scan.js` 覆盖全部 **34 个活跃单元**（28 BepInEx + 5 Workshop + 1 ModShared），Gate 0 全绿、**`0 MISSING_CONTRACT`、`0 DRIFT`、`0 STALE`**；Pass 1 `AbiCheck` 当场命中真实断链（`CraftQueue` `BattleLogicWorld.get__lastPauseStack` `missing-member` L3、`PreDisasterLoot` `DropItemManager.DropItemFromBagAt` `optional-param-added` `DIRTY_SKIP(L1)`），WebUI 监听规则命中 `ShopUI`/`createViewportFit` 等变动并按级归类。

## 13. 迭代维护清单（改动类型 → 必须同步的章节）

| 改动 | 同步 |
|---|---|
| 新增活跃 Mod / 改挂钩点、表字段、WebUI 注入面、字节签名或工坊引用 | 对应 `game-contract.json`（或 `modshared-contract.json` / `survivallog-workshop-mods/contracts/<slug>.game-contract.json`）+ 该仓 `DESIGN.md`，并跑 `contract_extract.js --check-drift` 与 `compat_scan.js --mod <Name>` |
| 游戏更新 | 走 `survivallog-game-sync` Skill：跑 `gamekb_sync.ps1 -AutoProbe` → 过目 `compat_report.md` 与 `diffs/` → 按 L1/L2/L3 边界适配；新目录 `meta.json` 的 `notes` 补要点 |
| 探针行为变化（表格式/目录键/自证文件） | 本文 §6 + `suite/SurvivalLog.ConfigDumpProbe/ConfigDumpProbePlugin.cs` |
| 工具 CLI 或契约协议变化 | `suite/tools/gamekb/README.md` + `survivallog-game-sync` Skill + ADR 001–003 |
| 发版流程变化 | docs/05 与本文 §8 互相校对 |
