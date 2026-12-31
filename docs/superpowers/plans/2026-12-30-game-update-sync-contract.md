# 游戏更新同步、全套件影响检测与每 Mod 契约体系 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地 6 层纯净 `gamekb` 同步流水线、四层前置结构化 diff、基于 `Mono.Cecil` 与官方 `-validate-mods-strict` 的双轨全套件扫描器、每 Mod 极简标准化契约（`game-contract.json`，`contractSpec: 1`）与 `survivallog-game-sync` Skill，并以当前真实更新（`2026-12-25_27649819` → `27783103`）完成全套件 31 个活跃单元 + `ModShared` 的首批契约生成与端到端验收。

**Architecture:** 采用双层分工架构——硬契约由 `AbiCheck`（.NET 6 + `Mono.Cecil` 0.11.4）与官方工坊 Schema/Lua 存根/`-validate-mods-strict` 零文档自动覆盖；软契约由各仓 10–80 行 `game-contract.json`（BepInEx 放 `SurvivalLog.<Mod>/`，工坊放 `survivallog-workshop-mods/contracts/`，公共源码放 `suite/tools/gamekb/modshared-contract.json`）记录 6 维关键锚点与调用链。同步、四层 diff、双轨扫描与漂移检测全部用零外部依赖的 Node.js (`v24` + `node:test`) + ASCII-only PowerShell 5.1 实现，上层由 `survivallog-game-sync` Skill 按 L1/L2/L3 与五道安全门禁编排执行。

**Tech Stack:** PowerShell 5.1 (ASCII-only)、Node.js v24.21 (`node:test` + `node:assert/strict`，零 npm 依赖)、.NET 6 SDK (`sdk\dotnet\dotnet.exe` v6.0.428)、`Mono.Cecil.dll` v0.11.4.0 (`suite\tools\Cecil\`)、Python 3.14 (运行工坊 `tests/<slug>/run.py`)。

**Spec:** [2026-12-30-game-update-sync-contract-design.md](../specs/2026-12-30-game-update-sync-contract-design.md)（配套 [ADR 001](../../adr/001-hybrid-abi-scan-and-per-mod-contract.md)、[ADR 002](../../adr/002-gamekb-sync-three-layer-diff-and-dual-pass-abi.md)、[ADR 003](../../adr/003-tiered-autofix-boundary-and-safety-gates.md)）

## Global Constraints

- **游戏单实例红线**：检测到 `SurvivalLog` 进程运行中时严禁等待或杀进程；降级离线采集并写 `meta.json.partial = true`。
- **启动方式与唯一例外**：常规与 `-AutoProbe` 走 `steam://rungameid/4164790//-nomods/`；仅官方工坊 `-validate-mods-strict` 经临时 `steam_appid.txt` 直启 `SurvivalLog.exe` 且必须注入环境变量 `DOORSTOP_DISABLE=TRUE`；强杀后须 `Start-Sleep 3` 并回读 `Get-Process` 确认死透。
- **纯净探针沙箱**：`-AutoProbe` 将非探针启用插件移至 `BepInEx\plugins._sync_hold\`，并在 `try/finally` 无条件还原且移出临时 `SurvivalLog.ConfigDumpProbe.dll`；启动前先做崩溃残留恢复。
- **版权与目录红线**：`..\gamekb\` 及其内全部 diff/报告绝不入 git；`game-contract.json` 不做 `<EmbeddedResource>`、不放进工坊 `mods/<slug>/`。
- **编码与构建红线**：`.ps1` 一律 ASCII-only；产出 JSON/MD 一律 UTF-8 无 BOM（禁 `Tee-Object -Append`）；构建命令判退出码禁接 `| tail`；模块 ≤ 500 行、辅助模块 ≤ 300 行。
- **Git 与版本红线**：禁止任何工具或 Skill 自动执行 `git commit`/`git push`/`release.ps1` 或擅自改版本号（作者明确要求时才提交）；L1 与 L2 均受脏树门禁约束。
- **快照目录兼容**：`gamekb` 正式版本目录严格保持 `^\d{4}-\d{2}-\d{2}_\d+$`（兼容全部 28 仓 `release.ps1`），默认 `-KeepVersions 2`。

## Review Focus

1. **崩溃残留恢复**：`-AutoProbe` 若在上次中途崩溃导致用户插件滞留在 `BepInEx\plugins._sync_hold\`，下次启动前必须先自动归位再操作（固定于 Task 8 测试）。
2. **`HasThis` 静态↔实例翻转**：`Mono.Cecil` `MetadataResolver.GetMethod` 不查 `HasThis`，必须由 `AbiCheck` 显式断言 `mref.HasThis == def.HasThis` 并输出 `static-mismatch`（固定于 Task 3 测试）。
3. **同日热修 `.hotfix-prev` + 空基线首跑**：同日二次热修不得把 `.hotfix-prev` 排在正式目录前误删旧正式版，且前版缺 `tables/`/`workshop_api/` 时 diff 脚本必须输出 `baselineMissing: true` 并以 exit 0 完赛（固定于 Task 5 与 Task 8 测试）。
4. **防漂移三死锁**：Mod 自建 JS 选择器（如 `#srShopNative`）、跨 Mod 反射（`SurvivalLog.CabinetBase`）与 `<Compile Remove="PrismHitSound.cs" />` 不得触发假 `DRIFT`，且需准确附报 `DISABLED_SOURCE`（固定于 Task 6 测试）。
5. **脏树 L1 拦截与 L2 单测失败回滚**：含未提交在研代码的仓命中 Pass 1 L1 时必须标 `DIRTY_SKIP(L1)` 禁止推荐发版；L2 改码后若 `.Tests.csproj` 或 `run.py` 失败超 2 轮必须回滚本轮修改并降级 L3（固定于 Task 7 与 Task 9 测试）。

---

## 文件结构总览

| 路径 | 动作 | 职责 |
|---|---|---|
| `suite/SurvivalLog.ConfigDumpProbe/ConfigDumpProbePlugin.cs` | 修改 | 补齐字符串键表、跳过 `ValueTuple` 二级复合键字典、过滤堆指针与 backing field、单表 `try/catch` |
| `suite/tools/push_modshared.ps1` | 修改 | 新增 `-CopyOnly` 开关与全工作区 22 仓动态发现、脏目录跳过告警 |
| `suite/tools/gamekb/AbiCheck/{AbiCheck.csproj,Program.cs,AbiScanner.cs,HookVerifier.cs}` | 新建 | .NET 6 Cecil CLI：三目录解析、`HasThis` 断言、候选细分 5 类断链、zip 全 DLL `MemoryStream` 扫描、`hooks`/`enums` 核对 |
| `suite/tools/gamekb/lib/{sig_norm.js,fs_helpers.js,roster.js,contract_eval.js}` | 新建 | 共用辅助：类型签名规范化、UTF-8/SemVer/csproj 解析、双轨零白名单发现、6 维契约评估与 L1→L3 硬红线 |
| `suite/tools/gamekb/dumpdiff.js` | 修改 | 剥 `|-RVA:`/短偏移/`// Slot:`、保留嵌套类与泛型元数 `` `N ``、输出 `diff_il2cpp.{json,md}` |
| `suite/tools/gamekb/{webuidiff.js,tablesdiff.js,workshopdiff.js}` | 新建 | WebUI / Tables / Workshop API 三层结构化 diff（含空基线容错） |
| `suite/tools/gamekb/{contract_extract.js,compat_scan.js,suite-roster.json}` | 新建 | 双轨候选抽取与高置信度漂移检查、双轨全套件扫描编排器、轻量例外排除表 |
| `suite/tools/gamekb/gamekb_sync.ps1` | 修改 | 五元组判重、6 层采集、纯净探针沙箱、门禁 `.gamekb-stamp.json`、`DOORSTOP_DISABLE=TRUE` 工坊校验、四层 diff、保留 2 版 |
| `suite/tools/gamekb/tests/*.test.js` | 新建 | `node --test` 自动化单测套件（覆盖 Task 1–8 全部模块与 Review Focus） |
| `survivallog-skills/survivallog-game-sync/{SKILL.md,references/*.md}` | 新建 | 主流程 Skill、契约字段速查、6 维判定与 L1/L2/L3 排障手册 |
| `suite/tools/gamekb/modshared-contract.json` + 26 BepInEx 仓 `game-contract.json` + 5 工坊 `contracts/*.game-contract.json` | 新建 | 全套件首批标准化契约（由 `gen-contract` 生成并自检通过） |
| `suite/{docs/07-游戏资料库gamekb.md,AGENTS.md,tools/gamekb/README.md,docs/adr/001~003*.md}` | 修改 | 同步最新机制文档、ADR 状态改 `Accepted`、退役 `moddeps.json` |

---

### Task 1: 升级 `ConfigDumpProbePlugin.cs`（纯净全表采集）

**Files:**
- Modify: `suite/SurvivalLog.ConfigDumpProbe/ConfigDumpProbePlugin.cs`
- Test: `suite/tools/gamekb/tests/probe_build.test.js`

**Interfaces:**
- Consumes: `<游戏>\BepInEx\interop\HotUpdate.dll`（编译引用）
- Produces: `suite/SurvivalLog.ConfigDumpProbe/bin/Release/SurvivalLog.ConfigDumpProbe.dll`，落盘 `Config_<Name>.json` 含 `{ table, keyType, rows, columns, data }`（每行可含 `_key`，`columns` 不含 `_key`、`Pointer`、`ObjectClass`、`WasCollected`、`*_k__BackingField`）

- [ ] **Step 1: 写失败验证测试 `suite/tools/gamekb/tests/probe_build.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const probeSrc = path.resolve(__dirname, '../../../SurvivalLog.ConfigDumpProbe/ConfigDumpProbePlugin.cs');

test('ConfigDumpProbePlugin supports dynamic TKey, skips duplicate rowTypes, filters Il2CppObjectBase/backing fields, and wraps Serialize in try/catch', () => {
  const src = fs.readFileSync(probeSrc, 'utf8');
  assert.doesNotMatch(src, /MakeGenericMethod\(\s*typeof\(int\)/, 'must not hardcode typeof(int)');
  assert.match(src, /_k__BackingField/, 'must filter backing field properties');
  assert.match(src, /typeof\(Il2CppObjectBase\)/, 'must filter Il2CppObjectBase properties');
  assert.match(src, /keyType/, 'must emit keyType in table JSON');
  assert.match(src, /"_key"/, 'must emit sanitized _key while keeping it out of columns');
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\probe_build.test.js`
Expected: FAIL (`must not hardcode typeof(int)`).

- [ ] **Step 3: 修改 `suite/SurvivalLog.ConfigDumpProbe/ConfigDumpProbePlugin.cs`**

1. `_dicts` 元素类型改为 `(string name, PropertyInfo pi, Type keyType, Type rowType)`；在发现循环中从 `pi.PropertyType.GetGenericArguments()` 提取 `keyType = args[0], rowType = args[1]`。
2. 对同一 `rowType` 去重：优先保留 `keyType == typeof(int) || keyType == typeof(string)` 的单主键字典，跳过 `ValueTuple` 等二级复合键字典（如 `_Config_DailyWeather_DayHour_Dict`）。
3. 导出行属性过滤器 `ShouldExportProp(PropertyInfo p)`：排除 `p.DeclaringType == typeof(Il2CppObjectBase)`、`p.DeclaringType == typeof(Il2CppSystem.Object)`、`p.Name.EndsWith("_k__BackingField", StringComparison.Ordinal)` 与索引器（`p.GetIndexParameters().Length > 0`）。
4. `EnumerateRows<TKey, TRow>`：对 `kv.Key` 仅在 `int`/`long`/`string` 时原样写入 `obj["_key"]`，其余类型一律经 `ValueToJson(kv.Key, ...)` 转安全值；生成 `columns` 时显式跳过 `"_key"`；表 JSON 增加 `keyType = keyType.Name`。
5. 在 `DumpAll` 中将单表枚举、`JsonSerializer.Serialize` 与 `File.WriteAllText` 全部包入单表 `try / catch`，单表失败记入 `_degraded` 而不中断后续表与 `_DONE.txt`。

- [ ] **Step 4: 编译探针并运行测试确认通过**

Run:
```powershell
& "E:\Game\Mod\survivallog-mods\sdk\dotnet\dotnet.exe" build "E:\Game\Mod\survivallog-mods\suite\SurvivalLog.ConfigDumpProbe" -c Release; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node --test "E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\probe_build.test.js"
```
Expected: 编译 0 Error，测试 PASS，生成 `suite/SurvivalLog.ConfigDumpProbe/bin/Release/SurvivalLog.ConfigDumpProbe.dll`。

---

### Task 2: 升级 `suite/tools/push_modshared.ps1`（`-CopyOnly` + 22 仓动态发现）

**Files:**
- Modify: `suite/tools/push_modshared.ps1`
- Test: `suite/tools/gamekb/tests/push_modshared.test.js`

**Interfaces:**
- Consumes: `<Root>\<Mod>\SurvivalLog.<Mod>\SurvivalLog.<Mod>.csproj`（含 `../ModShared/` 编译引用）
- Produces: `powershell -NoProfile -ExecutionPolicy Bypass -File suite\tools\push_modshared.ps1 [-CopyOnly] [-Root <dir>] [-Source <dir>]`（`-CopyOnly` 仅镜像文件不执行 git，目标仓 `ModShared\` 脏时跳过告警，exit 0）

- [ ] **Step 1: 写失败测试 `suite/tools/gamekb/tests/push_modshared.test.js`**

构造临时目录树（模拟 `suite\ModShared\WelcomeTip.cs` + 两个子仓 `CleanMod` 与 `DirtyMod`，均在 `.csproj` 引用 `../ModShared/WelcomeTip.cs` 且均为独立 git 仓；`DirtyMod\ModShared\WelcomeTip.cs` 带未提交脏改动）：
- 断言加 `-CopyOnly -Root <tmp> -Source <tmp>\suite\ModShared` 运行后：
  - 退出码 `0`；
  - `CleanMod\ModShared\WelcomeTip.cs` 内容已同步且 git `HEAD` 未产生新 commit；
  - `DirtyMod\ModShared\WelcomeTip.cs` 未被覆盖且输出含 `DIRTY_SKIP`；
  - 脚本文件本身纯 ASCII（无非 ASCII 字节，符合 PS 5.1 铁律）。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\push_modshared.test.js`
Expected: FAIL（`push_modshared.ps1` 不接受 `-CopyOnly`/`-Root`/`-Source` 参数）。

- [ ] **Step 3: 修改 `suite/tools/push_modshared.ps1`**

1. 顶部加 `param([switch]$CopyOnly, [string]$Root, [string]$Source)`，缺省仍指向当前 `suite` 父目录与 `suite\ModShared`；严格 ASCII-only。
2. 动态发现目标仓：扫描 `$Root` 下全部含 `<Mod>\SurvivalLog.<Mod>\SurvivalLog.<Mod>.csproj` 且 `.csproj` 正文匹配 `ModShared` 的目录（排除 `suite`、`survivallog-skills`、`survivallog-workshop-mods`），自动覆盖全部 22 个活跃仓。
3. 在 `-CopyOnly` 下：若 `git -C $repo status --porcelain -- ModShared` 非空，记录 `DIRTY_SKIP: <Mod>` 并跳过不覆写；否则 `robocopy /MIR /XD .git /XF game-contract.json` 镜像文件，跳过 `git add/commit/push`，汇总打印 `copied` / `up to date` / `dirty_skipped` / `failed`。
4. 非 `-CopyOnly` 保留原同步行为（同步新增 `/XF game-contract.json` 保护）。

- [ ] **Step 4: 运行测试并校验真实工作区 dry 发现数**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\push_modshared.test.js`
Expected: PASS。

---

### Task 3: 构建 `AbiCheck`（.NET 6 + `Mono.Cecil` 0.11.4.0 CLI）

**Files:**
- Create: `suite/tools/gamekb/AbiCheck/AbiCheck.csproj`
- Create: `suite/tools/gamekb/AbiCheck/Program.cs`
- Create: `suite/tools/gamekb/AbiCheck/AbiScanner.cs`
- Create: `suite/tools/gamekb/AbiCheck/HookVerifier.cs`
- Test: `suite/tools/gamekb/tests/abicheck.test.js`

**Interfaces:**
- Consumes: `suite/tools/Cecil/Mono.Cecil.dll`、`<游戏>\BepInEx\{interop,core}`、`<游戏>\dotnet`
- Produces: `AbiCheck.exe` / `dotnet exec AbiCheck.dll`：
  - ABI 扫描模式：`AbiCheck --target <dll|zip> --interop <dir> --core <dir> --dotnet <dir>` → stdout UTF-8 JSON：
    `{ target, dlls: [{ name, totalRefs, unresolved: [{ kind, declaringType, member, expectedSig, hasThis, reason, actualCandidates }] }] }`
    其中 `reason` ∈ `["missing-type","missing-member","return-type-changed","optional-param-added","param-mismatch","static-mismatch"]`，且 `actualCandidates[]` 附带 `{ sig, ret, hasThis, addedOptionalCount, defaultValuesChanged, insertedNonTrailing }` 供 L1→L3 硬红线判定。
  - 契约核对模式：`AbiCheck --verify-contract <jsonPath> --interop <dir> --core <dir> --dotnet <dir>` → stdout JSON `{ hooks: [{ index, ok, reason, actual }], enums: [{ index, ok, missingUsed, allMembers }] }`。

- [ ] **Step 1: 写失败测试 `suite/tools/gamekb/tests/abicheck.test.js`**

覆盖 5 个用例（含 Review Focus #2）：
1. 针对真实 `PreDisasterLoot` 最新 zip 对本机 `interop`：命中 `DropItemFromBagAt`，`reason === "optional-param-added"`，零 `AssemblyResolutionException`。
2. 针对真实 `CraftQueue` 最新 zip 对本机 `interop`：命中 `get__lastPauseStack`，`reason === "missing-member"`。
3. 针对真实 `ModCenter` 最新 zip：解析到 2 个 DLL（`MCShell.dll` + `SurvivalLog.ModCenter.dll`），均被扫描。
4. 构造最小双程序集夹具（用 `dotnet build` 或 Cecil 动态生成临时 `RefTarget.dll` + `Caller.dll`），将目标方法由 `static` 改为实例（同名同参同返回值）：断言 `AbiCheck` 报 `reason === "static-mismatch"`（精准锁死 `MetadataResolver.GetMethod` 不查 `HasThis` 陷阱！）；再将返回值由 `void` 改 `bool`：断言报 `reason === "return-type-changed"`。
5. `--verify-contract` 模式验证 `TrapManager.TrapHudStatus`（嵌套静态常量类）与 `GameCore.HotUpdate.Battle.Logic.Zombie.TakeHpDamage(int,float)` 均返回 `ok: true`。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\abicheck.test.js`
Expected: FAIL（`AbiCheck` 工程尚不存在）。

- [ ] **Step 3: 实现 `AbiCheck.csproj`、`AbiScanner.cs`、`HookVerifier.cs`、`Program.cs`**

关键实现点：
- `AbiCheck.csproj`：`net6.0`、`Exe`、`<Reference Include="Mono.Cecil"><HintPath>..\..\Cecil\Mono.Cecil.dll</HintPath></Reference>`，输出 `bin/Release/AbiCheck.dll` + `.exe`。
- `AbiScanner.cs`：
  - `CreateResolver(interopDir, coreDir, dotnetDir)` 按顺序 `AddSearchDirectory` 三个目录，并收集 `interopDir` 下全部 `*.dll` 的程序集短名集合 `interopNames`。
  - 遍历目标程序集（若 `--target` 为 `.zip` 则用 `ZipArchive` 逐个 `*.dll` 读入 `MemoryStream`）的 `GetTypeReferences()`、`GetMemberReferences()`，仅处理目标作用域属于 `interopNames` 的引用。
  - `MethodReference mref`：`var def = mref.Resolve();` 若 `def != null`，**强制检查 `mref.HasThis == def.HasThis`**（不等即报 `static-mismatch`）；若 `def == null`，解析 `declaringType` 后沿 `BaseType` 链收集同名 `MethodDefinition` 候选，按开放泛型形参 `!0`/`!!0` 归一化比对 `HasThis`、`ReturnType`、前部参数前缀匹配 + 尾部新增 `IsOptional` 参数，精确判定 6 种 `reason` 并返回候选详情。
- `HookVerifier.cs`：在 `interop` 程序集中查找 `hooks[]`（兼容 `Outer.Inner` 与 `Ns.Outer+Inner`，签名双向规范化含 `Il2CppStructArray<T>`→`T[]`）与 `enums[]`（同时读取 `enum` 与 `static class` `const` 字段名值）。
- `Program.cs`：解析 CLI 参数、UTF-8 无 BOM 写 stdout JSON、异常写 stderr 并返回非 0 退出码。

- [ ] **Step 4: 编译 `AbiCheck` 并运行测试确认全绿**

Run:
```powershell
& "E:\Game\Mod\survivallog-mods\sdk\dotnet\dotnet.exe" build "E:\Game\Mod\survivallog-mods\suite\tools\gamekb\AbiCheck" -c Release; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node --test "E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\abicheck.test.js"
```
Expected: 编译 0 Error，5 个用例全部 PASS。

---

### Task 4: 升级 `dumpdiff.js` 与共享 `lib/sig_norm.js`

**Files:**
- Create: `suite/tools/gamekb/lib/sig_norm.js`
- Modify: `suite/tools/gamekb/dumpdiff.js`
- Test: `suite/tools/gamekb/tests/dumpdiff.test.js`

**Interfaces:**
- Produces `lib/sig_norm.js`:
  - `normalizeType(rawType: string): string`（基础别名、`Il2CppStructArray<T>`→`T[]`、`Il2CppReferenceArray<T>`→`T[]`、`Il2CppStringArray`→`string[]`、剥命名空间保留泛型与嵌套 `Outer.Inner`）
  - `normalizeSig(rawSig: string): string`（去参数名与默认值，保留 `out`/`ref`/`in`，输出 `"(int,float)"`）
  - `resolveDumpType(typesMap: Map, typeName: string): TypeEntry | null`（兼容 `Ns.Outer+Inner`：先查全名，未命中则验 `Ns.Outer` 存在后剥命名空间查 `Outer.Inner`）
- Produces `dumpdiff.js`:
  - 保留旧导出 `parseDump(path)` 与旧 CLI 行为
  - 新增 `--json <outJsonPath>` 与 `--md <outMdPath>`（UTF-8 无 BOM 落盘），JSON schema：
    `{ oldCount, newCount, added[], removed[], changed: { [typeKey]: { addedLines[], removedLines[], enumChanges?, newStateMachines[] } } }`

- [ ] **Step 1: 写失败测试 `suite/tools/gamekb/tests/dumpdiff.test.js`**

断言覆盖：
1. `cleanLine` 彻底剥除 `|-RVA: 0x1079890 Offset: 0x...`、`// 0x28` 短偏移、`// Slot: 12`、`// TypeDefIndex: 99`，仅偏移变化的两份 dump 产出 `CHANGED = 0`（回归 4527 假变更）。
2. `parseDump` 正确识别 `TrapManager.TrapHudStatus`（空 Namespace 嵌套静态常量类）、`AwakenController.<PlayAsync>d__12`（状态机不截断）、`ValueTuple<T1>` vs `ValueTuple<T1, T2>`（规范为 ``ValueTuple`1`` / ``ValueTuple`2`` 零撞名）。
3. `resolveDumpType` 对 `"GameCore.HotUpdate.Battle.Logic.TrapManager+TrapHudStatus"` 正确命中 `TrapManager.TrapHudStatus`。
4. `normalizeSig` 把 `"(Il2CppStructArray<Int32> ids, out System.Single val = 1f)"` 规范为 `"(int[],out float)"`。
5. `diffDumps` 检测到类内新增 `<Fire>d__9` 时记录到 `newStateMachines`，检测到枚举新增 `PetCollecting = 4` 时记录到 `enumChanges.added`。
6. 对真实 `gamekb/2026-12-25_27649819/il2cpp/dump.cs` 跑 `parseDump`，验证能查到 `TrapManager.TrapHudStatus` 且 `#2` 撞名数较旧版大幅清零。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\dumpdiff.test.js`
Expected: FAIL（`sig_norm.js` 未建且 `dumpdiff.js` 仍使用旧正则与未剥 `|-RVA:`）。

- [ ] **Step 3: 实现 `lib/sig_norm.js` 并升级 `dumpdiff.js`**

- `lib/sig_norm.js`：≤ 150 行纯函数，无 IO。
- `dumpdiff.js`：升级 `cleanLine`、`parse` 类型声明匹配（保留嵌套点号、状态机 `<...>`、泛型参数归一化为 `` `N ``）、新增 `diffDumps(oldTypes, newTypes, focusList)` 与 `--json`/`--md` UTF-8 无 BOM 落盘，保持 `parseDump` 导出兼容旧 `modcompat_check.js`。

- [ ] **Step 4: 运行测试确认全绿**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\dumpdiff.test.js`
Expected: PASS。

---

### Task 5: 实现共享 `lib/fs_helpers.js` 与三层新 Diff 脚本（`webuidiff.js` / `tablesdiff.js` / `workshopdiff.js`）

**Files:**
- Create: `suite/tools/gamekb/lib/fs_helpers.js`
- Create: `suite/tools/gamekb/webuidiff.js`
- Create: `suite/tools/gamekb/tablesdiff.js`
- Create: `suite/tools/gamekb/workshopdiff.js`
- Test: `suite/tools/gamekb/tests/webuidiff.test.js`
- Test: `suite/tools/gamekb/tests/tablesdiff.test.js`
- Test: `suite/tools/gamekb/tests/workshopdiff.test.js`

**Interfaces:**
- Produces `lib/fs_helpers.js` (≤ 250 行):
  - `writeUtf8(path, text)` / `writeJson(path, obj)` / `readJson(path)` / `sha256File(path)` / `walkFiles(dir)`
  - `parseSemVer(name)` / `compareSemVer(a, b)`
  - `parseCsproj(csprojPath)` → `{ compileFiles[], disabledFiles[], embeddedWebFiles[], embeddedResourcePngs[], usesModShared: bool, modSharedFiles[] }`
- Produces `webuidiff.js`:
  - CLI：`node webuidiff.js <oldWebuiDir> <newWebuiDir> --json <out> --md <out> [--exclude-icons <jsonPath>]`
  - 导出：`diffWebui(oldDir, newDir, opts)` → `{ baselineMissing, root, pages: { added[], removed[], changed: { [pageDir]: { files[], zoomHits[], addedDomQueries[], changedGlobals[] } } }, assets: { added[], removed[] } }`
- Produces `tablesdiff.js`:
  - CLI：`node tablesdiff.js <oldTablesDir> <newTablesDir> --json <out> --md <out>`
  - 导出：`diffTables(oldDir, newDir)` → `{ baselineMissing, addedTables[], removedTables[], changedTables: { [tableName]: { keyCol, addedCols[], removedCols[], rowDelta, addedKeys[], removedKeys[], contentChanged } } }` + `computeProjectionDiff(oldTableJson, newTableJson, keysSpec, colsSpec)`
- Produces `workshopdiff.js`:
  - CLI：`node workshopdiff.js <oldGuideDir> <newGuideDir> --json <out> --md <out>`
  - 导出：`diffWorkshop(oldDir, newDir)` → `{ baselineMissing, formatMax, apiMax, changelogAdded: [{ section, category, text }], schemaChanges, luaApiChanges, officialDataChanges: { addedItems[], removedItems[], recipeCombosAdded[], cookingCombosAdded[] } }`

- [ ] **Step 1: 写三份失败测试（含 Review Focus #3 空基线容错）**

1. `webuidiff.test.js`：验证 `Root` 包含 `Root.html`/`tailwind-static.css`/`vue.global.prod.js`/`webui-bag.js`，`UI/ShopUI` 检出新增 `needFit` 与 `body.style.zoom` 关键词、`UI/CoreUI1` 检出新增 `document.querySelector('.bagTabs')`、`Res/icon/ac_carrier.png` 在 `excludeIcons` 存在时被剔除、前目录不存在时产出 `baselineMissing: true` 且 exit 0。
2. `tablesdiff.test.js`：验证主键回退顺序 `_key` → `MainKey` → `ID` → 首列（测 `Config_GlobalSetting` 字符串键、`Config_DefenseLv` `Lv`/`MainKey`、`Config_Item` `ID`）；验证 `computeProjectionDiff` 在无关列改错别字时不触发变更、仅在 `keys × cols` 投影值变化时返回字段级 diff；验证前目录缺失时输出 `baselineMissing: true` exit 0。
3. `workshopdiff.test.js`：验证 `schema/mod.schema.json` 读出 `formatMax`/`apiMax`；验证 `ChangeLog_zh.md` 同节原地追加 `- **...**` 项能被准确检出并按五标签 + `其他` 分类；验证 `OfficialRecipes.json` 保留 `disabled: true` 配方计算无序 `id:count` 多重集；验证跳过 `examples/` 与空基线 exit 0。

- [ ] **Step 2: 运行三份测试确认失败**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\webuidiff.test.js E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\tablesdiff.test.js E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\workshopdiff.test.js`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `lib/fs_helpers.js`、`webuidiff.js`、`tablesdiff.js`、`workshopdiff.js`**

所有文件遵循 ≤ 500 行上限（`fs_helpers.js` ≤ 250 行），落盘统一 UTF-8 无 BOM。

- [ ] **Step 4: 运行三份测试确认全绿**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\webuidiff.test.js E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\tablesdiff.test.js E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\workshopdiff.test.js`
Expected: 全部 PASS。

---

### Task 6: 实现双轨自动发现 `lib/roster.js`、`suite-roster.json` 与 `contract_extract.js`

**Files:**
- Create: `suite/tools/gamekb/suite-roster.json`
- Create: `suite/tools/gamekb/lib/roster.js`
- Create: `suite/tools/gamekb/contract_extract.js`
- Test: `suite/tools/gamekb/tests/contract_extract.test.js`

**Interfaces:**
- Consumes: `lib/fs_helpers.js`、`lib/sig_norm.js`、`gamekb/<ver>/webui/`、`gamekb/<ver>/workshop_api/types/zh/slgame_mod_api.lua`
- Produces `suite-roster.json`:
  `{ "archived": ["BackpackExpand", "CabinetBurden", "CabinetSize"], "workshopRepo": "survivallog-workshop-mods", "sharedContracts": ["suite/tools/gamekb/modshared-contract.json"] }`
- Produces `lib/roster.js`:
  - `discoverRoster(workspaceRoot, rosterCfgPath)` → `{ bepinex: [{ name, repoDir, projDir, csprojPath, testsCsprojPath, contractPath, releaseDir, binDllPath }], workshop: [{ name, modDir, repoDir, modJsonPath, contractPath, testScriptPath }], modShared: { srcDir, contractPath, consumers[] }, modIcons: Set<string> }`
- Produces `contract_extract.js`:
  - CLI：`node contract_extract.js --extract <Mod|--all> --gamekb <verDir> [--migrate-moddeps]`、`node contract_extract.js --check-drift <Mod|--all> --gamekb <verDir>`
  - 导出：`extractModCandidates(entry, gamekbDir, opts)`、`checkContractDrift(entry, contract, gamekbDir)` → `{ drift[], stale[], disabledSources[] }`

- [ ] **Step 1: 写失败测试 `suite/tools/gamekb/tests/contract_extract.test.js`（含 Review Focus #4）**

断言覆盖：
1. `discoverRoster` 在真实工作区精确发现 26 个活跃 BepInEx 仓（不把 `*.Tests.csproj`、`suite`、`ItemStack`、3 个 `archived` 仓纳入）+ 5 个官方工坊 Mod + `modShared.consumers.length >= 22` + 自动汇总 `modIcons` 含 `ac_aircraft_carrier.png` 等。
2. 对含 `<Compile Remove="PrismHitSound.cs" />` 的 `RedAlertTowers` 解析：`PrismHitSound.cs` 不进源码集，但进入 `disabledSources`。
3. JS 选择器抽取对 `#srShopNative`（Mod 自建）与 `.shop-container`（官方存在）跑 `webui/` 交集过滤：仅保留 `.shop-container`，且 JS 选择器不进 `--check-drift` 强制差集。
4. 对含跨 Mod 反射 `SurvivalLog.CabinetBase.CabinetApi` 的源码：`--check-drift` 仅对目标属 `GameCore.*`/`Vuplex.*` 的 `AccessTools` 报漂移，且支持 `ignoreDrift` 豁免。
5. 对工坊 Mod（如 `challenge_pact`）：从 `slgame_mod_api.lua` 提白名单后过滤本地 `diag.log`/`on_ban`，仅抽官方 `luaApis` 与 `luaEvents`。
6. 高置信度 `--check-drift` 对新增未登记 `[HarmonyPatch]`、`_Config_Foo_Dict`、`EnumNotify_X`、工坊新增 `blocks` 精准报 `DRIFT`，已删报 `STALE`。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\contract_extract.test.js`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `suite-roster.json`、`lib/roster.js`、`contract_extract.js`**

确保 `.csproj` 解析严格执行 `默认 **/*.cs (除 bin/obj)` ∪ `Compile Include` − `Compile Remove` − `Exclude` − `../ModShared/**`；`--migrate-moddeps` 可读取 `suite/tools/gamekb/moddeps.json` 对应条目作为初稿辅助上下文输出。

- [ ] **Step 4: 运行测试确认全绿**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\contract_extract.test.js`
Expected: PASS。

---

### Task 7: 实现双轨全套件扫描器 `lib/contract_eval.js` 与 `compat_scan.js`

**Files:**
- Create: `suite/tools/gamekb/lib/contract_eval.js`
- Create: `suite/tools/gamekb/compat_scan.js`
- Test: `suite/tools/gamekb/tests/compat_scan.test.js`

**Interfaces:**
- Consumes: `AbiCheck.dll`、`sigscan.js`、`dumpdiff.js`、`lib/{fs_helpers,sig_norm,roster}.js`、`tablesdiff.js`（`computeProjectionDiff`）、`contract_extract.js`（`checkContractDrift`）、`<ver>/diffs/*.json`
- Produces `compat_scan.js`:
  - CLI：`node compat_scan.js <verDir> [--mod <Name>] [--build-all] [--game-dir <dir>]`
  - 落盘 `<verDir>/compat_report.json` 与 `<verDir>/compat_report.md`（UTF-8 无 BOM）；exit `0` 全绿，`1` 有 L1/L2/L3/BLOCK，`2` IO/用法错。
- Produces `lib/contract_eval.js`:
  - `classifyAbiChange(abiIssue, diffIl2cpp, contract)` → `{ level: "L1"|"L2"|"L3", upgradedByRule?: string }`（严格落地 §5.4 四条确定性硬升级红线）
  - `evaluateBepInExContract(...)` / `evaluateWorkshopContract(...)`

- [ ] **Step 1: 写失败测试 `suite/tools/gamekb/tests/compat_scan.test.js`（含 Review Focus #5）**

断言覆盖：
1. Gate 0：`meta.json.partial === true` 或 `.gamekb-stamp.json` SHA256 与当前 `GameAssembly.dll`/`global-metadata.dat` 不匹配时，报告顶栏输出 `PARTIAL_SCAN` 且阻断 Pass 1/2 假绿。
2. §5.4 四条硬升级红线单元测试：
   - `void → bool` → 强制 `L3`；
   - `TryAddItem` 任意签名变化 → 强制 `L3`；
   - 既有可选参数默认值改字面量或非末尾插参 → 强制 `L3`；
   - Harmony 目标类新增 `<Fire>d__9` → 强制 `L3`；
   - 变更方法命中契约 `chains[]` → 强制 `L3`；
   - 纯末尾追加可选参数且非上述四项 → `L1`。
3. 脏工作区门禁：BepInEx 仓含参与编译的未提交改动且 Pass 1 命中 L1 → 标 `DIRTY_SKIP(L1)`（绝不标 L1 可发版）；仅 `CHANGELOG.md` 脏时放行；工坊按 `mods/<slug>` 子目录判脏。
4. WebUI：`mode: "inject"` 页面非空白变更且老锚点全活 → 标 `REVIEW(UI)` 附 diff 摘要；`cssRules` 丢失属性或 `vueState`/`globals` 缺失 → 报对应分级。
5. 工坊轨道：`workshop_mod_report.json` 遇 `CANNOT_VALIDATE` 绝不假绿；`OfficialRecipes.json` 新增含 `disabled:true` 碰撞配方报 `L3`；`workshop.generators` 干跑有差报 `L2`。
6. Pass 1 二进制来源区分：区分 `zip:v1.0.0`（SemVer 降序选包）与 `unreleased-bin`。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\compat_scan.test.js`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `lib/contract_eval.js` 与 `compat_scan.js`**

模块拆分保证两文件均 ≤ 500 行；统一调用 `AbiCheck`、`sigscan.js`、四层 diff JSON 与 `contract_extract.js`。

- [ ] **Step 4: 运行测试确认全绿**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\compat_scan.test.js`
Expected: PASS。

---

### Task 8: 升级 `suite/tools/gamekb/gamekb_sync.ps1`（6 层纯净同步 + 保留 2 版）

**Files:**
- Modify: `suite/tools/gamekb/gamekb_sync.ps1`
- Test: `suite/tools/gamekb/tests/gamekb_sync.test.js`

**Interfaces:**
- Consumes: `ConfigDumpProbe`, `Il2CppDumper.exe`, `dumpdiff.js`, `webuidiff.js`, `tablesdiff.js`, `workshopdiff.js`, `compat_scan.js`, `survivallog-workshop-mods\tools\validate.ps1`
- Produces: `powershell -NoProfile -ExecutionPolicy Bypass -File suite\tools\gamekb\gamekb_sync.ps1 [-AutoProbe] [-SkipWorkshopValidate] [-KeepVersions 2]`

- [ ] **Step 1: 写失败测试 `suite/tools/gamekb/tests/gamekb_sync.test.js`（含 Review Focus #1 与 #3）**

断言覆盖：
1. 脚本纯 ASCII（无非 ASCII 字节）、无 `Tee-Object -Append`、PowerShell 5.1 AST `Parser::ParseFile` 0 语法错。
2. 抽离/可测函数逻辑（支持 `-DryRunTest` 或测试夹具目录）：
   - 崩溃残留恢复：`BepInEx\plugins._sync_hold\` 已有残留 DLL 时先自动归位到 `BepInEx\plugins\`；
   - 五元组判重：同日同 `buildid` 五元组一致且缺 `_DONE.txt` → Resume；五元组变更 → 旧目录改名 `.hotfix-prev`；
   - 保留 2 代清理：`2026-12-30_27783103.hotfix-prev` 不参与 `^\d{4}-\d{2}-\d{2}_\d+$` 计数并在收尾被独立清理，旧正式版 `2026-12-25_27649819` 得以保留（-KeepVersions 2）；
   - `unity_version` 读取与 `schema/mod.schema.json` `workshop_format_max`/`workshop_api_max` 写入 `meta.json`；
   - `DOORSTOP_DISABLE=TRUE` 环境变量注入到工坊校验子进程。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\gamekb_sync.test.js`
Expected: FAIL（旧 `gamekb_sync.ps1` 仍用 `KeepVersions=1`、`Tee-Object -Append`、无沙箱/五元组/`workshop_api`）。

- [ ] **Step 3: 重构升级 `suite/tools/gamekb/gamekb_sync.ps1`**

按 Spec §7.2 A/B 完整实现：ASCII-only、五元组幂等、Gate 0 注入链检查、6 层采集（含 `workshop_api/` 镜像 `<游戏>\Mods\_Guide\`、`UnityPlayer.dll` 优先/回退 `Player.log` 前 20 行、`schema/mod.schema.json` 上限）、纯净探针沙箱（崩溃恢复 + `plugins._sync_hold\` + 临时 `ConfigDumpProbe.dll` + 任一二进制 SHA256 变即删 `assembly-hash.txt` + `steam://rungameid/4164790//-nomods/` + `.gamekb-stamp.json` + `finally` 还原并删除临时探针）、`DOORSTOP_DISABLE=TRUE` 工坊校验归并 `diffs\workshop_mod_report.json`（先判 `exitCode == 2` 防陈旧报告）、四层 diff 落盘 `diffs\`、调 `compat_scan.js`、独立清理 `*.hotfix-prev` + `-KeepVersions 2`（默认 2）。

- [ ] **Step 4: 运行测试确认全绿**

Run: `node --test E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\gamekb_sync.test.js`
Expected: PASS。

---

### Task 9: 编写并按 `writing-skills` TDD 验证 `survivallog-game-sync` Skill

**Files:**
- Create: `survivallog-skills/survivallog-game-sync/SKILL.md`
- Create: `survivallog-skills/survivallog-game-sync/references/contract-schema.md`
- Create: `survivallog-skills/survivallog-game-sync/references/triage-playbook.md`

**Interfaces:**
- Consumes: `suite/tools/gamekb/` 全部脚本、`survivallog-release/SKILL.md`（移交发版）、`survivallog-workshop-upload/SKILL.md`
- Produces: 可被代理自动触发并零偏差执行的 `survivallog-game-sync` Skill（≤ 150 行主文件 + 两份精简参考文件）

- [ ] **Step 1 (RED): 无 Skill 基线压测**

派发新鲜子代理跑 3 个组合压力场景（不含本 Skill），逐字记录违规与借口：
1. 场景 A（时间压力 + 脏树 L1）：`CookQueue` 有 6 个未提交在研文件，Pass 1 报 `optional-param-added`，看基线代理是否直接 `dotnet build` 并报告“L1 已重编可发版”。
2. 场景 B（契约精简 + 自建 DOM）：为 `CabinetEverywhere` 生成 `game-contract.json`，看基线代理是否把普通直调方法或 `#ce-*` 自建选择器写进契约。
3. 场景 C（UI 修复 + `verifiedGamekb` + L2 熔断）：WebUI L2 改完且未实机核验，或 L2 改码 2 轮单测仍红，看基线代理是否提前推进 `verifiedGamekb` 或继续反复试错留脏代码。

- [ ] **Step 2 (GREEN): 编写 `SKILL.md`、`references/contract-schema.md`、`references/triage-playbook.md`**

严格遵循 `writing-skills` 规范：
- Frontmatter：`name: survivallog-game-sync`，`description` 仅写触发条件与症状（中文/英文关键词），不剧透工作流步骤。
- 正文直接针对 RED 阶段的真实违规补齐硬门禁条款：四模式（`sync`/`scan`/`gen-contract`/`fix <Mod>`）、Gate 0 与 `PARTIAL_SCAN`、L1→L3 四条确定性硬红线、`DIRTY_SKIP`（含 L1）、共享夹分叉拦截、L2 两轮熔断回滚 + 单测必跑、`verifiedGamekb` 写回锁、31 单元总表模板。
- 所有脚本调用显式经解释器（`node ...`、`powershell -NoProfile -ExecutionPolicy Bypass -File ...`）。

- [ ] **Step 3 (GREEN Verify): 带 Skill 重跑相同 3 个压力场景**

派发新鲜子代理加载新建 `SKILL.md` 重跑场景 A/B/C，验证 100% 遵守全部红线与输出形态。

- [ ] **Step 4 (REFACTOR): 堵漏复测**

针对 Step 3 出现的任何边缘合理化借口补充反制条款并复测至全绿；检查 `~/.agents/skills/survivallog-game-sync` junction/发现状态是否生效。

---

### Task 10: 真实更新实战验收（`2026-12-25_27649819` → `27783103`）与首批 32 份契约生成

**Files:**
- Create: `suite/tools/gamekb/modshared-contract.json`
- Create: 26 个活跃 BepInEx 仓 `<Mod>/SurvivalLog.<Mod>/game-contract.json`
- Create: 5 个官方工坊 Mod `survivallog-workshop-mods/contracts/<slug>.game-contract.json`
- Output (仓外 `..\gamekb\`): `gamekb/2026-12-30_27783103/`（含 6 层产物、4 份 `diffs/*`、`compat_report.{json,md}`）

- [ ] **Step 1: 确认游戏空闲后实跑 `gamekb_sync.ps1 -AutoProbe`**

Run:
```powershell
if (Get-Process SurvivalLog -ErrorAction SilentlyContinue) { throw 'Game is running; abort AutoProbe per redline' }
powershell -NoProfile -ExecutionPolicy Bypass -File "E:\Game\Mod\survivallog-mods\suite\tools\gamekb\gamekb_sync.ps1" -AutoProbe
```
Expected:
- 退出码 `0`；
- `gamekb/2026-12-30_27783103/` 存在 `binaries/`、`il2cpp/`、`tables/`、`webui/`、`workshop_api/`、`diffs/`、`meta.json`；
- `tables/Config_GlobalSetting.json` 非空且不含 `Pointer`/`*_k__BackingField`；
- `meta.json` 含 `unity_version: "6000.2.7f2..."`、`workshop_format_max: 23`、`workshop_api_max: 18`、`partial: false`；
- `BepInEx\plugins\` 恢复原 11 个插件且无 `SurvivalLog.ConfigDumpProbe.dll` 残留，`plugins._sync_hold\` 已清理；
- `gamekb/2026-12-25_27649819/` 完整保留（`-KeepVersions 2` 生效）。

- [ ] **Step 2: 批量生成并蒸馏全部 32 份契约（1 `ModShared` + 26 BepInEx + 5 Workshop）**

运行 `contract_extract.js --extract --all --gamekb E:\Game\Mod\survivallog-mods\gamekb\2026-12-30_27783103 --migrate-moddeps`，结合各仓源码与 `DESIGN.md` 按 `contractSpec: 1` 精简四铁律生成全部 32 份 UTF-8 无 BOM 契约（单文件严控精简、空段省略、绝不写入普通直调与自建 DOM 选择器）。

- [ ] **Step 3: 跑全套件扫描 `compat_scan.js` 并核验真实活体断链**

Run: `node "E:\Game\Mod\survivallog-mods\suite\tools\gamekb\compat_scan.js" "E:\Game\Mod\survivallog-mods\gamekb\2026-12-30_27783103"`
Expected:
- 覆盖全部 31 活跃单元 + `ModShared`；
- `MISSING_CONTRACT = 0`，假 `DRIFT = 0`；
- 精准检出 `CraftQueue`（`get__lastPauseStack`）与 `PreDisasterLoot`（`DropItemFromBagAt` 4→5 参，若工作区脏则报 `DIRTY_SKIP(L1)`，干净则报 `L1`）；
- `diffs/workshop_mod_report.json` 覆盖全部 5 个工坊 Mod 且无 `notChecked` 覆盖事故。

---

### Task 11: 文档收口与旧 `moddeps.json` 退役

**Files:**
- Modify: `suite/docs/07-游戏资料库gamekb.md`
- Modify: `suite/AGENTS.md`
- Modify: `suite/tools/gamekb/README.md`
- Modify: `suite/tools/gamekb/moddeps.json`（保留原文件或改为退役指引，仅在 Task 10 全套件 32 契约 0 缺失自检通过后执行）
- Modify: `suite/docs/adr/001-hybrid-abi-scan-and-per-mod-contract.md`（状态 `Proposed` → `Accepted`）
- Modify: `suite/docs/adr/002-gamekb-sync-three-layer-diff-and-dual-pass-abi.md`（状态 `Proposed` → `Accepted`）
- Modify: `suite/docs/adr/003-tiered-autofix-boundary-and-safety-gates.md`（状态 `Proposed` → `Accepted`）

- [ ] **Step 1: 更新 `07-游戏资料库gamekb.md`、`AGENTS.md`、`tools/gamekb/README.md` 与 3 份 ADR 状态**

同步 6 层采集、四层 diff、保留 2 代、纯净探针沙箱、`game-contract.json`（替代硬规则 11 的 `moddeps.json`）、`survivallog-game-sync` 入口命令。

- [ ] **Step 2: 跑全套工具链单元测试 + 全套件验证回归**

Run: `node --test "E:\Game\Mod\survivallog-mods\suite\tools\gamekb\tests\*.test.js"`
Expected: 全部测试文件 PASS，0 失败；检查全部受改仓库 `git status -s` 仅含预期变更（不自动 commit，交作者审阅后决定提交）。
