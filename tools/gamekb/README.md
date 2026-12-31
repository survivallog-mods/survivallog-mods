# gamekb 工具集（v2，设计见 [docs/07-游戏资料库gamekb.md](../../docs/07-游戏资料库gamekb.md) 与 [ADR 001–003](../../docs/adr/)）

## 现行工具与配置清单

| 工具 / 文件 | 用法 | 说明 |
|---|---|---|
| `gamekb_sync.ps1` | `powershell -NoProfile -ExecutionPolicy Bypass -File gamekb_sync.ps1 [-AutoProbe] [-SkipWorkshopValidate] [-KeepVersions 2] [-GameDir <dir>] [-KbRoot <dir>]` | 五元组幂等 6 层快照采集、四层 diff、沙箱 `-AutoProbe`（`plugins._sync_hold\` + `SurvivalLog.exe -nomods` + `.gamekb-stamp.json`）、`DOORSTOP_DISABLE=TRUE` 工坊严格校验、`compat_scan.js` 编排与旧版清理（辅助库：`gamekb_sync_lib.ps1`） |
| `compat_scan.js` | `node compat_scan.js <verDir> [--mod <Name>] [--build-all] [--run-generators] [--game-dir <dir>] [--workspace <dir>] [--prev-ver <dir>]` | 全套件双轨兼容扫描编排器：Gate 0 + Pass 1 `AbiCheck`（+ 可选 Pass 2 `--build-all`）+ 6 维软契约评估 + 漂移检查；全量扫描产出 `<ver>/compat_report.{json,md}`（`--mod <Name>` 仅输出单单元结果至 stdout，**不覆写**全套件报告；`--run-generators` 强制干跑工坊 `workshop.generators` 比对；全绿/仅 REVIEW exit 0，存在非绿项或 `PARTIAL_SCAN` exit 1） |
| `contract_extract.js` | `node contract_extract.js (--extract\|--check-drift) <Mod\|ModShared\|--all> --gamekb <verDir> [--migrate-moddeps [path]] [--out <jsonPath>]` | 按 `.csproj` 精确编译集与官方白名单抽取 `contractSpec: 1` 软契约候选，或对 5 类高置信度软锚点执行漂移检查（`DRIFT`/`STALE`/`DISABLED_SOURCE`） |
| `AbiCheck` | `AbiCheck\bin\Release\AbiCheck.exe (--target <dll\|zip> \| --verify-contract <contract.json>) --interop <dir> --core <dir> --dotnet <dir> [--metadata <global-metadata.dat>]` | Mono.Cecil 硬引用与契约校验 CLI（强制断言 `HasThis` 与 `.ctor`/`.cctor` 声明类型匹配；支持直接读取 release `.zip` 内全部 DLL 及 IL2CPP metadata 常量值） |
| `dumpdiff.js` | `node dumpdiff.js <oldDump.cs> <newDump.cs> [focus...] [--json <path>] [--md <path>]` | 代码层 `il2cpp/dump.cs` 结构对比（剥 RVA/`|-RVA:`/短偏移，保留泛型元数、嵌套类与 async 状态机检测） |
| `webuidiff.js` | `node webuidiff.js <oldWebuiDir> <newWebuiDir> --json <outJson> --md <outMd> [--exclude-icons <jsonPath>]` | 界面层 `webui/` 按 `Root` / `UI/*` / `Res/` 对比，检测 DOM 锚点、全局函数与缩放敏感词，自动排除套件自写图标 |
| `tablesdiff.js` | `node tablesdiff.js <oldTablesDir> <newTablesDir> --json <outJson> --md <outMd>` | 数据层 `tables/Config_*.json` 结构与行键对比，支持契约 `rowSemantics` 局部投影 diff |
| `workshopdiff.js` | `node workshopdiff.js <oldGuideDir> <newGuideDir> --json <outJson> --md <outMd>` | 官方工坊接口层 `workshop_api/`（`Mods/_Guide/`）对比：`ChangeLog_zh.md` 分类项差、Schema 约束变化、Lua API 变化及含 `disabled:true` 的官方配方碰撞基线 |
| `sigscan.js` | `node sigscan.js <GameAssembly.dll>` | 原生字节签名（`??` 通配 + `rel32` 槽值）静态扫描器（被 `compat_scan.js` 维度 5 复用） |
| `suite-roster.json` | — | 活跃花名册配置（声明已归档仓 `archived`、工坊仓 `workshopRepo` 与公共契约路径；由 `lib/roster.js` 动态发现全量活跃单元） |
| `modshared-contract.json` | — | 公共源码 `suite/ModShared` 的 `contractSpec: 1` 软契约（检测结果自动级联至所有引用 `ModShared` 的活跃仓） |

## 已退役 / 历史遗留（Deprecated / Legacy）

| 文件 | 状态 | 说明 |
|---|---|---|
| `moddeps.json` | **已退役（2026-12-30）** | 原集中式依赖清单；已全面替换为各仓 `game-contract.json`、`modshared-contract.json` 与 `survivallog-workshop-mods/contracts/<slug>.game-contract.json`。文件保留只读供 `contract_extract.js --migrate-moddeps` 向后兼容，禁止继续维护 |
| `modcompat_check.js` | **已退役（2026-12-30）** | 旧版单层检查脚本，已被 `compat_scan.js` + `AbiCheck` 取代 |

## 回归测试与保留策略

- 单元测试：`node --test suite/tools/gamekb/tests/*.test.js`
- 数据目录在 suite 仓外一层 `..\gamekb\`（版权红线：不在任何 git 仓内），仅本机留存；**默认保留最近 2 代完整快照**（`-KeepVersions 2`，`N=0` 关闭清理），四层 diff 与兼容扫描报告随新版留存在 `<ver>/diffs/` 与 `<ver>/compat_report.{json,md}`。
