# 游戏更新同步、全套件影响检测与每 Mod 契约体系 — 设计文档

> 版本：2026-12-30 v1.3（经 1 轮构建审查 + 2 个 Carbon 高推理子代理交叉压测，全部 P0/P1/P2 实证隐患已闭环修正）
> 基线事实：工作区 `E:\Game\Mod\survivallog-mods\`（当前 26 个活跃 BepInEx mod 仓 + `survivallog-workshop-mods` 内 5 个官方创意工坊 mod = 31 个活跃单元，另含 `suite/ModShared` 公共源与 3 个已确认废弃老仓 `BackpackExpand`/`CabinetBurden`/`CabinetSize`）；现有 `gamekb` 快照 `2026-12-25_27649819`（无 `tables/` 与 `workshop_api/`），Steam 当前 `buildid=27783103`（`Mods\_Guide\` 已同步至 v1.3.26018 / `format 23` / `Lua api 18`）；实测以 `Mono.Cecil` 扫描当前 26 仓已发布包对 `27783103` 新版 `interop` 已当场抓出 2 处真实活体断链（`CraftQueue` v1.0.2 `get__lastPauseStack` 被删、`PreDisasterLoot` v1.0.0 `DropItemFromBagAt` 末尾追加可选参数 L1 案例）。
> 状态：**定稿待作者批准**（批准后进入 `writing-plans` 实施计划）
> 关联 ADR：
> - [ADR 001 — 双层契约架构：Cecil 机器直扫硬引用 + 每 Mod 极简 `game-contract.json`](../../adr/001-hybrid-abi-scan-and-per-mod-contract.md)
> - [ADR 002 — 游戏资料库 6 层采集（含官方工坊接口）、四层前置 diff、2 代快照保留与双轨检测门禁](../../adr/002-gamekb-sync-three-layer-diff-and-dual-pass-abi.md)
> - [ADR 003 — 更新后分级自动修复边界与安全门禁](../../adr/003-tiered-autofix-boundary-and-safety-gates.md)
> 标注口径：**【作者要求】** = 作者原话或直接拍板；**【实现裁定】** = 工程与交叉审查落定的默认方案，作者可随时覆盖。

---

## 1. 意图与背景

每次《生存日志（Survival Log）》游戏更新后，套件内 31 个活跃 Mod（26 BepInEx + 5 官方创意工坊）经常处于**被动滞后发现故障**的状态。现有 [suite/tools/gamekb](../../tools/gamekb/README.md) 在 2026-12-16 至 12-30 多轮真实更新中暴露了 5 个结构性缺陷：

1. **集中式手工清单必漂移**：[moddeps.json](../../tools/gamekb/moddeps.json) 漏登 11 个活跃仓，复杂仓（`CabinetEverywhere` 47 `.cs` + 21 `.js`）仅登 4 个 Hook。
2. **静态检查太浅且存在 L1 假绿陷阱**：`modcompat_check.js` 不查 `apis`、不查返回值改型（`ConsumeStoredPower` `void→float`）、不查末尾追加默认参数（`TryAddItemToBag` 18→20 参、`DropItemFromBagAt` 4→5 参）、不查 `static`↔实例切换（`GetTrapHudStatus`）、不查反射参数类型；`dumpdiff.js` 漏剥 `|-RVA:` 与短字段偏移 `// 0x28` 且嵌套类正则截断，单次更新刷出 4527 个假 `CHANGED` 类淹没真实变更。
3. **WebUI、配置表、官方工坊开放接口、3D 资产与存档完全无跨版监控**：`webui/` 与 `tables/` 从未做跨版 diff；`<游戏>\Mods\_Guide\`（官方 Schema、Lua API 存根、官方配方表、`ChangeLog_zh.md`）未入库；`ConfigDumpProbe` 硬编码 `int` 键漏采 `Config_GlobalSetting` 等 4 张字符串键表且导出堆指针 `Pointer` 污染全部表哈希；旧版同步完即删（`KeepVersions=1`）、`unity_version` 留空、`Tee-Object -Append` 写坏 UTF-16LE。
4. **运行期污染风险**：`-AutoProbe` 启动游戏时未隔离已装 BepInEx 插件与官方工坊 Mod，导致 `FurnitureRepack`/`StorageExpandScroll` 等插件在主菜单篡改内存配置表，采回脏表或因旧插件崩溃死锁。
5. **缺少闭环 Skill**：同步、全套件扫描、分级修复与每 Mod 契约自动生成/防漂移没有统一规程。

本设计目标是建立 **Skill（`survivallog-game-sync`）+ 升级版 `suite/tools/gamekb` 工具链 + 每 Mod 标准化极简契约（`game-contract.json`）**，将更新后维护转为「主动秒级定位 + 分级自动修复」。【作者要求】

---

## 2. 目标、非目标与反目标

### 目标
- **一键同步完整 6 层资料库**：自动判定更新、校验注入链与 Unity 版本、采集 `binaries` / `il2cpp` / `webui` / **`workshop_api`（官方 `<游戏>\Mods\_Guide\` 镜像）**；游戏空闲时在**纯净沙箱**下单次拉起同步完成 `BepInEx/interop/*.dll` 重生与 `ConfigDumpProbe` 全表纯净采集（补全 4 张字符串键表、跳过复合键二级索引、过滤堆指针）；清旧前产出 **il2cpp / webui / tables / workshop_api 四层结构化 diff**，保留最近 **2 份**完整快照。【作者要求】
- **双轨主动检测 + 分级自动修复**：零白名单自动发现全部活跃 **BepInEx C# Mod（26 仓）**、`suite/ModShared` 与 **官方创意工坊 Mod（5 个）**，秒级输出 1 道前置门禁 + 6 个维度的分级矩阵，按 **L1 自动重编 / L2 自动机械修+验过 / L3 呈报证据与方案等作者拍板** 执行修复。【作者要求】
- **每 Mod 自动生成极简、标准化、可扩展的游戏接口调用链文档**：高置信度源码抽取 + AI 蒸馏语义 + 自检落盘至各仓 `game-contract.json`（`contractSpec: 1`），后续扫描附带低噪音防漂移检查。【作者要求：不能纯堆积数据，尽可能精简，只保留需要的内容，格式标准化，保留优化空间】

### 非目标
- **不自动定版本号、不自动 commit、不自动发版**：版本号定义、commit 审核与四通道发版严格归 `survivallog-release` 与作者本人。
- **不自动修改玩法设计或业务规则**：L3 项（语义变化、UI 缩放变形、配方冲突、3D/存档/字节签名等）只给证据与方案，由作者拍板。
- **不解包加密 MainPackage bundle / 不把 `game-contract.json` 内嵌进玩家 DLL 或放进工坊 `mods/<slug>/` 目录**。【实现裁定】

### 反目标（出现即视为设计失败）
- **文档变成数据垃圾场**：把成百上千条普通 C# 直调、Mod 自建 DOM 选择器、240 条脚本生成 ID 或空数组塞进 `game-contract.json`。
- **假绿漏报**：用旧 `interop` 扫出假绿、仅跑 `dotnet build` 漏掉玩家旧 release zip 炸 `MissingMethodException`、或把脏工作区在研半成品当成 L1 可发版包。
- **污染资料库或误杀游戏**：采集被本机 Mod 改过的脏 `tables/`、探针残留拖慢日常启动、强杀作者正在玩的游戏、或 L2 试错留下半残脏代码。
- **UI 改完口头报“已修好”**：任何 WebUI 改动未经实机/浏览器核验即推进 `verifiedGamekb` 或宣称修好。

---

## 3. 架构约束（仓库硬规则）

全部工具与 Skill 必须严格遵守 [suite/AGENTS.md](../../AGENTS.md)：

1. **游戏单实例红线**：检测到 `SurvivalLog` 进程运行中时，**绝不等待、绝不杀进程**；同步降级为离线采集并写 `meta.json.partial = true`，提示作者退游后续跑 `-AutoProbe`。
2. **游戏启动方式与唯一官方例外**：常规启动与 `-AutoProbe` 必须走 `steam://rungameid/4164790//-nomods/`；**唯一例外**：官方工坊 CLI 校验 `-validate-mods-strict` 按官方 `ModFormatGuide_zh.md` 要求通过临时 `steam_appid.txt` 直启 `SurvivalLog.exe`，且子进程**必须注入环境变量 `DOORSTOP_DISABLE=TRUE`**（实证 `doorstop_config.ini` `ignore_disable_switch = false` 原生支持），彻底隔离 BepInEx 插件。强杀后均须 `Start-Sleep 3` 并回读 `Get-Process` 确认死透。
3. **纯净采表与探针红线**：`SurvivalLog.ConfigDumpProbe.dll` 仅在 `-AutoProbe` 期间临时部署，收表后立即移出 `BepInEx\plugins\`（防日常进游戏重复全量 dump），且绝不进入任何发版白名单/安装器/zip；采表期间其他启用插件临时移至同盘隔离夹 `BepInEx\plugins._sync_hold\` 并在 `try/finally` 无条件还原。
4. **版权红线**：`..\gamekb\` 与所有 diff/扫描报告留在仓外 `gamekb/` 目录，**绝不入 git**；入仓的只有工具源码、Skill 与不含游戏源码片段的极简 `game-contract.json`。
5. **编码与 Shell 规范**：PowerShell 5.1 `.ps1` 脚本一律 **ASCII-only**；产出 JSON/MD 统一 **UTF-8 无 BOM**（彻底移除 `Tee-Object -Append`）；构建判退出码严禁 `| tail`。
6. **无自动提交流水线与脏树保护**：自动修复禁止 `git add`/`git commit`/`git push`/`release.ps1` 或擅自改版本号；L1 与 L2 均受脏工作区门禁约束，绝不覆写未提交文件或把在研代码编入 L1 发版候选。
7. **工具链依赖**：复用本地便携 `E:\Game\Mod\survivallog-mods\sdk\dotnet\dotnet.exe`、`suite\tools\Cecil\Mono.Cecil.dll`（v0.11.4.0）、Node.js 与 PowerShell 5.1，零额外外部 npm/包依赖。

---

## 4. 方案取舍

详细论证见 [ADR 001](../../adr/001-hybrid-abi-scan-and-per-mod-contract.md)、[ADR 002](../../adr/002-gamekb-sync-three-layer-diff-and-dual-pass-abi.md) 与 [ADR 003](../../adr/003-tiered-autofix-boundary-and-safety-gates.md)：

- **已选方案（方案 A：硬契约机器直扫 + 每 Mod 极简 `game-contract.json`）**：BepInEx 侧由 `Mono.Cecil` 全量校验旧包/新包 ABI，工坊侧由官方 Schema + Lua 存根 + 官方配方表 + `-validate-mods-strict` 全量校验；每 Mod 只留 10–80 行极简 JSON 记录机器猜不到的 6 维软契约，配合 6 层采集、四层前置 diff 与分级自动修复。
- **未选方案 B（纯 Markdown + AI 肉眼扫 diff）**：31 个单元 × 巨量 diff 慢且贵，缺乏确定性红绿灯，极易漏细微 ABI 雷。
- **未选方案 C（无语义文档，纯源码正则全量抽取）**：抽不出业务不变量（防御配方列回退）、间接 UI 缩放耦合（改背包行数害 `ShopUI` 变形）与行为前提。
- **淘汰旧方案（集中式 `suite/tools/gamekb/moddeps.json`）**：已实证随仓库扩张必然漂移，全部活跃单元迁移完后退役。

---

## 5. 完整故障分类（1 道前置门禁 + 6 个维度）与 L1/L2/L3 分级规则

### 5.1 前置门禁（Gate 0，同步与扫描前必验）

| 检查项 | 判据（彻底弃用 `LastWriteTime` 比大小） | 异常处置 |
|---|---|---|
| 注入链三件套 | `<游戏>\winhttp.dll`、`doorstop_config.ini`、`dotnet\`、`BepInEx\core\BepInEx.Unity.IL2CPP.dll` 均存在 | **BLOCK**：中止扫描，提示重跑套件安装器 |
| `interop` 新鲜度【实现裁定】 | 比对 `<游戏>\BepInEx\interop\.gamekb-stamp.json`（及 `assembly-hash.txt`）记录的 `(gameAssemblySha256, globalMetadataSha256)` 是否与当前游戏二进制完全一致（解决 Steam 打包时间戳假绿与 `ComputeHash()` 未哈希 `global-metadata.dat` 的实坑） | **BLOCK (Pass 1/2)**：阻断 ABI 结论，顶栏标红 `PARTIAL_SCAN`，提示退游后跑 `-AutoProbe`（`-AutoProbe` 启动前若任一 SHA256 变更会主动删 `assembly-hash.txt` 强制重生） |
| 快照完整性 | `meta.json.partial == false` 且 `tables\_DONE.txt` 存在 | **WARN (`PARTIAL_SCAN`)**：表层校验标注受限，提示续跑采表 |
| Unity 引擎版本 | 新旧 `meta.json` 的 `unity_version` 比对（读自 `UnityPlayer.dll` `ProductVersion`，回退扫 `Player.log` 前 20 行） | **L3 告警**：全部声明 `assets.unitySensitive: true` 的 mod 立即升 L3 |

### 5.2 六维故障分类与修复边界矩阵

| 维度 | 检测来源 | L1（自动重编） | L2（自动机械修 + 验过，不提交） | L3（呈报证据与方案，等作者拍板） |
|---|---|---|---|---|
| **1. C# / IL2CPP 代码与消息总线** | Pass 1（旧包 Cecil 含 `HasThis`）+ Pass 2（`dotnet build` + `.Tests.csproj`）+ `hooks`/`events` 核对 + `diff_il2cpp` | 旧包在 Pass 1 报 `return-type-changed` 或 `optional-param-added`、工作区干净、Pass 2 源码**零改动编过**、新包 `AbiCheck` 0 缺失、且**未触发 §5.4 四条硬升级红线** | 方法/字段明确单一改名、`static`↔实例切换、Harmony/反射参数列表机械补齐、已删便捷包装改调明确公开替代（如 `IsFridge`→`IsFridgeConfig`）；**不涉及已分叉共享夹** | 触发 §5.4 任一硬升级红线、方法删除无明确替代、逻辑重写、`EnumNotify`/Redux/WebViewBridge 协议变更、命中 `typeWatch` 新增关键类、或涉及已分叉共享夹（`DefenseShared`/`CabinetShared` 等） |
| **2. 官方界面（WebUI）** | `diff_webui`（`Root`/`UI/*`/`Res/` + 缩放关键词）+ `webui.pages`（`anchors`/`vueState`/`globals`/`cssRules`）+ `watchPatterns` | — | 被删明确 CSS 属性补回（如 `.main-btn` 背景）、官方 JS 新增无守卫解引用 DOM 桩补齐（**强制标「待实机/浏览器核验」**） | **页面改版、新增/改动 `zoom`/`createViewportFit`/`needFit`/`cartLock` 导致变形、`mode:"inject"` 页面发生非空白变更（至少报 `REVIEW(UI)` 附 diff 摘要，绝不静默绿）、`vueState`/全局函数参数变更、新页面需接入筛选/滚动钳**（**强制标「待实机/浏览器核验」**） |
| **3. 配置表、枚举与常量数据** | `diff_tables`（列/行数/主键增删 + 局部投影字段 diff）+ `tables`/`enums` 核对 + `diff_il2cpp` 枚举/常量差 | — | 单纯配置表列名一对一改名 | 表新增行/新主键（含 `Config_GlobalSetting` 字符串键、新背包/功能包/规划卡/动作）、枚举/静态常量集新增值（如陷阱状态 4）、契约局部投影 `(keys × cols)` 值变更或回退语义变化 |
| **4. 3D 资产、渲染与音画** | `meta.json.unity_version` + `assets` 核对 + `diff_il2cpp` / `diff_webui` | — | 仅官方图标静态路径明确单处改名 | Unity 升级致 AssetBundle 风险、URP 材质/Shader 模板属性变化、场景节点/Prefab/Layer/Tag 变动、`Play*Sfx` 签名增必填参数 |
| **5. 存档持久化与底层字节码** | `save` 关注类 `diff_il2cpp` + `nativeSigs`（`sigscan.js`） | — | — | `GameSaveData`/`HistoryChild`/`GameSaveManager` 字段或命名/写盘链变更；原生字节签名 0 命中、多命中或旧槽值偏离 |
| **6. 官方创意工坊接口（Workshop API）** | `diff_workshop_api`（`ChangeLog_zh.md` 项级差 + `schema/*.json` + `slgame_mod_api.lua` + `data/Official*.json`）+ `workshop` 契约 + 官方 `-validate-mods-strict`（`workshop_mod_report.json` + `mod_report_runtime.txt`）+ `tests/<slug>/run.py` | — | JSON schema 字段明确单一改名、`mod.json` 最低 `format`/`api` 补升、被废弃冗余字段清理、以及**`workshop.generators` 派生脚本产物出现 diff 时自动重跑生成并过单测与 `-validate-mods-strict`** | 官方**移除**被引用的物品/Buff/规则/计数器/地点/音效、官方**新占用**配方材料组合冲突（含 `disabled:true` 官方配方）、Lua 事件/接口**行为变化**（如 `plan_bought` 负载类型变更、`game.info()` 难度档变化）、模型/数值**收紧**超限 |

### 5.3 附加状态标签
- **`GREEN`**：全维度无受影响命中、旧包过 Cecil、单测/校验全过，无需操作。
- **`REVIEW(UI)`**：`mode:"inject"` 的官方页面发生非空白改动但锚点全活，需人眼/AI 过目该页 diff 摘要确认无新增无守卫 DOM 解引用或布局偏移。
- **`DRIFT` / `STALE`**：高置信度白名单内的软锚点与源码不一致，提示刷新契约。
- **`DIRTY_SKIP`**：L1 或 L2 命中但该仓参与编译的代码（或工坊 `mods/<slug>/` 子目录）存在未提交脏改动 → **禁止自动改码或标记“L1 已重编可发版”**，改呈报拟改方案（L1 可提示用只读临时 `git worktree` 检出最新 release tag 复核）。
- **`MISSING_CONTRACT`**：活跃单元尚未生成契约 → 仍执行硬校验，并提示 `gen-contract`。
- **`DISABLED_SOURCE`**：`.csproj` 含非原型/非测试的 `<Compile Remove="*.cs" />`（如 `PrismHitSound.cs`）→ 报告附注提醒，防长期遗忘。

### 5.4 L1 → L3 确定性硬升级红线（替代“靠空 `dump.cs` 猜语义”）【实现裁定】

`dump.cs` 不含方法体，因此 Pass 1 报 `ABI_BROKEN` 且 Pass 2 零改动编过时，**满足以下任一条即禁止自动定 L1，强制升级为 L3（须反汇编核实或人工拍板）**：
1. 方法返回值由 `void` 变为 `bool` / 枚举 / 整数状态码，或方法名匹配 `^(Try|Can|Check|Is|Has|Validate)`；
2. 既有可选参数的**默认值字面量发生改变**，或新增参数**并非追加在参数列表最末尾**；
3. 该 Mod 挂了 Harmony 补丁的目标类新增了同名状态机嵌套类 `<MethodName>d__*`（捕获同步方法改 `async` / 迭代器）；
4. 变更方法直接命中该 Mod `game-contract.json` 的 `hooks[]` 或 `chains[]`。

---

## 6. 每 Mod 游戏接口调用链标准文档（`game-contract.json`，`contractSpec: 1`）

### 6.1 存放位置、归属与极简四铁律

- **BepInEx 单 Mod 路径**：`<工作区>\<Mod>\SurvivalLog.<Mod>\game-contract.json`（UTF-8 无 BOM，进各仓 git，**不**做 `EmbeddedResource`）。
- **官方创意工坊 Mod 路径**：`<工作区>\survivallog-workshop-mods\contracts\<slug>.game-contract.json`【实现裁定】（**严禁**放进 `mods\<slug>\` 内部，防污染 Steam 上传包与触发 `-validate-mods-strict`）。
- **公共代码路径**：`E:\Game\Mod\survivallog-mods\suite\tools\gamekb\modshared-contract.json`【实现裁定】（避开 `push_modshared.ps1` 自动镜像；扫描器按 `.csproj` 引用 `../ModShared/` 自动关联全部 22 个下游仓）。各仓本地独立演进的共享夹（`DefenseShared`/`FxShared`/`CabinetShared`/`ExpandShared`）按各仓 `.csproj` 实际编译集归入本 Mod 自身契约。
- **精简四铁律**：
  1. **绝不登普通直调与全量数据抄写**：C# 编译期直调交 Cecil Pass 1 + `dotnet build` Pass 2；工坊标准字段交官方 Schema + `-validate-mods-strict`；大表派生 ID 用 `generators` 指向生成脚本而非手抄 240 个 ID；整行克隆类 Mod 的 `tables[].cols` 支持写 `"*"` 而非手抄 60 列。
  2. **空段省略**：6 个业务段与可选键均为按需填写，没用到就不写。
  3. **单句语义**：`why` / `invariant` / `risk` / `chains[]` 限 1 句核心前提（建议 ≤ 60 字），禁止写历史叙事与 RVA 流水账。
  4. **版本演进预留**：顶层必填 `"contractSpec": 1`；向后兼容的可选增量字段沿用 `1`，工具安全忽略 `x_*` 扩展键；破坏性结构变更递增 `contractSpec`。

### 6.2 Schema 规范（`contractSpec: 1`）

```jsonc
{
  "contractSpec": 1,                       // [必填] 整数，当前固定为 1
  "modKind": "bepinex",                    // [可选] "bepinex"(默认，可省略) | "workshop"
  "verifiedGamekb": "2026-12-30_27783103", // [必填] 仅在全绿无挂起实机核验项时写回；初建未验填 ""
  "modScope": "active",                    // [可选] "active"(默认) | "archived"
  "ignoreDrift": ["SurvivalLog.CabinetBase.*"], // [可选] 显式豁免跨 Mod 反射等非游戏源的漂移提示

  // [可选] 维度 1：仅记 Harmony 补丁与目标属游戏程序集的字符串反射目标
  "hooks": [
    {
      "type": "GameCore.HotUpdate.Battle.Logic.Zombie", // [必填] 顶层类写全限定名；嵌套类写 "Outer.Inner" 或 "Ns.Outer+Inner"
      "member": "TakeHpDamage",                         // [必填] 方法/字段/属性名（构造填 ".ctor"）
      "kind": "reflect-method",                         // [必填] "harmony" | "reflect-method" | "reflect-field" | "reflect-type"
      "sig": "(int,float)",                             // [条件必填] 反射传参匹配或重载消歧时必填；规范化短类型表，无参填 "()"
      "ret": "void",                                    // [可选] 返回值敏感时填
      "static": false,                                  // [可选] 静态/实例敏感时填 bool
      "why": "捕获光棱塔命中以驱动扩散伤害"
    }
  ],

  // [可选] 维度 1：Redux Action / EnumNotify / WebUI postMessage / WebView 字符串桥
  "events": [
    {
      "kind": "notify",                                 // [必填] "notify" | "redux" | "postMessage" | "webviewBridge"
      "name": "GameCore.HotUpdate.EnumNotify_Cooking.CookingStart", // [必填] 枚举项全名 / Action 类型名 / 消息 type 或前缀串
      "value": 17006,                                   // [可选] notify/redux 枚举值校验
      "pageId": "CoreUI1",                              // [可选] postMessage 的 sourcePageId
      "why": "监听灶台起火"
    }
  ],

  // [可选] 维度 1/2/3：开放集新增类型监控（防漏接官方新增功能组件/新 WebUI 页面）
  "typeWatch": [
    { "pattern": "*Component$", "why": "新增家具功能组件须评估是否纳入 StorageGate 排除" }
  ],

  // [可选] 维度 3：配置表依赖（结构 + 局部投影行语义监控）
  "tables": [
    {
      "table": "Config_DefenseLv",                      // [必填] 行类名（对应 tables/<table >.json）
      "accessor": "_Config_DefenseLv_Dict",             // [可选] 缺省按 "_<table >_Dict" 校验 ConfigManager 访问器
      "cols": ["unlock_recipes", "unlock_recipes_p1"],  // [可选] 列名数组，整行克隆类 Mod 允许写 "*"
      "keys": ["1..5"],                                 // [可选] 机器可判主键集合（支持整数/字符串键/整数区间 "a..b"，如 ["Plant_RareSeedDiscover"]）
      "watch": ["schema", "rowSemantics"],              // [可选] "schema"(默认) | "newRows" | "removedRows" | "rowSemantics"（按 keys×cols 局部投影计算，防无关改字误报）
      "invariant": "角色列非空才覆盖通用列，全空行保持回退"
    }
  ],

  // [可选] 维度 3：游戏枚举与静态常量集监控（同时支持 C# enum 与 static class const int/string）
  "enums": [
    {
      "type": "TrapManager.TrapHudStatus",              // [必填] 顶层 enum 写全名；嵌套类/常量类写 "Outer.Inner" 或 "Ns.Outer+Inner"
      "used": [1, 3],                                   // [必填] 代码依赖的数值/常量清单
      "watchNew": true,                                 // [可选] true=新增成员时触发 L3 告警
      "why": "1/3 为可拾取状态，新增状态须评估是否排除"
    }
  ],

  // [可选] 维度 2：官方界面 WebUI（直接注入 + 间接布局变形敏感面）
  "webui": {
    "pages": [
      {
        "dir": "ShopUI",                                // [必填] "Root"=webui/ 根级全部文件；其余映射到 webui/UI/<dir>/
        "mode": "indirect",                             // [必填] "inject"(变更即触发 REVIEW(UI)) | "indirect"
        "anchors": [".shop-container", "needFit"],      // [可选] 仅写官方页面中存在的 DOM 选择器/CSS 类/关键字（禁止写 Mod 自建节点）
        "cssRules": [".main-btn{background}"],          // [可选] 校验某选择器规则块内特定 CSS 属性仍声明
        "globals": ["planBagDrop(12)"],                 // [可选] 校验全局 JS 函数名及形参个数
        "vueState": ["bag.trunkGridCols"],              // [可选] 校验页面脚本中依赖的 Vue 内部状态字段名
        "risk": "改背包行数可能触发官方整页 zoom 缩小变形"
      }
    ],
    "watchPatterns": ["body\\.style\\.zoom", "createViewportFit"] // [可选] 跨 Root 与全部变更/新增 UI/* 页面扫描
  },

  // [可选] 维度 4：3D 资产、渲染与音画
  "assets": {
    "unitySensitive": true,
    "shaders": ["Universal Render Pipeline/Lit"],
    "materialProps": ["_BaseMap", "_EMISSION"],
    "scenePaths": ["GameWorld/Towers"],
    "sfx": ["TowerDefenseShowManager.PlayDeviceHitSfx"],
    "icons": ["Res/Furniture/", "Res/Material/"],       // [可选] 相对 webui/ 的官方静态资源路径（自动排除套件自写图标）
    "risk": "克隆场景材质须清 _EMISSION 防整塔变色"
  },

  // [可选] 维度 5：存档持久化契约
  "save": {
    "paths": ["Saves/Save_*.bytes", "Saves/HistorySave.bytes"],
    "types": ["GameCore.HotUpdate.GameSaveData", "GameCore.HotUpdate.HistoryChild"],
    "invariants": ["Name 必须为 yyyy_MM_dd_HH_mm_ss", "注入前须重写 GameSaveData.FileName"]
  },

  // [可选] 维度 5：原生机器码字节签名（对接 sigscan.js）
  "nativeSigs": [
    {
      "name": "TalentCapBytePatch",
      "sigHex": "F30F5CD9F30F5FD3F30F59D0F30F1005????????F30F5FC2C3",
      "rel32ByteOff": 16,
      "expectOldSlot": 0.1,
      "expectHits": 1
    }
  ],

  // [可选] 维度 6：官方创意工坊接口（仅 modKind="workshop" 使用）
  "workshop": {
    "format": 23,                                       // [必填] mod.json 声明的 format
    "api": 10,                                          // [可选] 含 scripts/ 时声明的 Lua api
    "blocks": ["items", "buffs", "windows", "events"],  // [可选] data/*.json 顶层块
    "luaApis": ["event.on", "time.day", "wave.get"],    // [可选] 命中官方 slgame_mod_api.lua 白名单的接口调用
    "luaEvents": ["game_start", "day_start", "on_ui"],  // [可选] 监听的官方世界事件与条目回调
    "officialRefs": {                                   // [可选] 引用的官方内容键（按实际类别按需填）
      "items": [20004],
      "furniture": [],
      "buffs": [],
      "rules": ["siege"],
      "looks": ["neighborgirl"],
      "places": ["discount_mart"],
      "sounds": ["official:reward"],
      "counters": ["tough"]
    },
    "generators": ["tools/pact_gen_meat_dishes.py"],    // [可选] 从官方 JSON 派生大表的脚本（官方 JSON 变时触发干跑比对→L2）
    "invariants": ["plan_bought 买 Mod 规划节点时参数非整数，须判类型"]
  },

  // [可选] 核心调用链与行为假设（1–5 条）
  "chains": [
    "FireDevice -> ConsumeStoredPower（官方忽略返回值，mod 仅依赖扣电副作用）"
  ]
}
```

### 6.3 类型签名规范化规则【实现裁定】

`hooks[].sig` 与 `ret` 双向规范化规则：
- 基础类型：`System.Void`→`void`、`Boolean`→`bool`、`Int32`→`int`、`Int64`→`long`、`Single`→`float`、`Double`→`double`、`String`→`string`、`Object`→`object`。
- 数组与 IL2CPP 代理：`Il2CppStructArray<T>` / `Il2CppReferenceArray<T>` → `T[]`；`Il2CppStringArray` → `string[]`。
- 修饰符与泛型：保留 `out`/`ref`/`in` 前缀，忽略参数名与默认值；去掉命名空间仅保留类型短名及泛型参数（如 `List<int>`）；嵌套类参数保留 `Outer.Inner`。
- 嵌套类查找：`hooks`/`enums` 优先由 `AbiCheck`（Cecil 直读 `interop/*.dll`，无空命名空间问题）核对签名，再由 `dump.cs` 辅查 `private` 成员与 `const` 常量值；在 `dump.cs` 中查 `Ns.Outer+Inner` 时先验 `Ns.Outer` 存在、再剥命名空间查 `Outer.Inner`。

### 6.4 精简样例（验证“不堆积数据”）

**样例 1：`TrapPickup`（27 行）**
```json
{
  "contractSpec": 1,
  "verifiedGamekb": "2026-12-30_27783103",
  "events": [
    { "kind": "postMessage", "name": "TP_PICKUP", "pageId": "CoreUI1", "why": "按钮触发一键拾取" }
  ],
  "enums": [
    { "type": "TrapManager.TrapHudStatus", "used": [1, 3], "watchNew": true, "why": "嵌套常量类：仅拾取 1/3，状态 4 留给宠物" }
  ],
  "webui": {
    "pages": [
      { "dir": "CoreUI1", "mode": "inject", "anchors": [".trap-toggle-row", ".trap-toggle-chevron", ".trap-toggle-badge", ".mature-toggle-row"], "risk": "按钮挂载于陷阱行并按植物行对齐宽度" },
      { "dir": "Root", "mode": "inject", "anchors": ["syncNowAfterReflow"], "risk": "按钮增删后通知 webui-core.js 刷新点击穿透区" }
    ]
  },
  "chains": [
    "page.js postMessage(TP_PICKUP) -> WebUIVm.HandleCallback -> TrapManager.GetTrapHudStatus(t)"
  ]
}
```

**样例 2：`difficulty_overclock_hardcore`（12 行，位于 `survivallog-workshop-mods/contracts/difficulty_overclock_hardcore.game-contract.json`）**
```json
{
  "contractSpec": 1,
  "modKind": "workshop",
  "verifiedGamekb": "2026-12-30_27783103",
  "workshop": {
    "format": 23,
    "blocks": ["rules"],
    "officialRefs": { "rules": ["siege"] },
    "invariants": ["rules.siege 乘在开局尸潮强度上且受官方极强上限截断；悠闲囤货档 <1 无效"]
  }
}
```

---

## 7. 工具链详细设计（`suite/tools/gamekb/` 与探针）

### 7.1 模块清单与职责

| 文件 | 类型 | 职责与关键修正 |
|---|---|---|
| `suite/SurvivalLog.ConfigDumpProbe/ConfigDumpProbePlugin.cs` | 升级（C# 本地探针） | ① 发现阶段从 `pi.PropertyType.GetGenericArguments()` 提取 `(name, pi, keyType, rowType)`，按 `rowType` 去重跳过 `_Config_DailyWeather_DayHour_Dict` 等 `ValueTuple` 二级复合键字典，彻底支持 `Config_GlobalSetting` 等 4 张 `Dictionary<string, T>` 表；② 过滤 `Il2CppObjectBase`/`Il2CppSystem.Object` 属性（消除 `Pointer` 堆地址污染全表 SHA256）及 `*_k__BackingField` 重复列；③ `_key` 经 `ValueToJson` 写出但不混入 schema `columns`；④ 单表 `JsonSerializer.Serialize` + `WriteAllText` 全包 `try/catch` |
| `suite/tools/push_modshared.ps1` | 升级（PS 5.1） | 新增 **`-CopyOnly`** 开关（仅镜像文件不执行 `git add/commit/push`），并改为动态发现全工作区引用 `../ModShared/` 的全部活跃仓（由 16 仓补全至 22 仓），目标仓 `ModShared\` 有未提交脏改动时跳过告警 |
| `suite/tools/gamekb/gamekb_sync.ps1` | 升级（ASCII-only PS 5.1） | 五元组判重 → Gate 0 注入链检查 → 采集 binaries/il2cpp/webui/`workshop_api`/`unity_version`（`UnityPlayer.dll` 优先，回退 `Player.log` 前 20 行）/`workshop_format_max` & `workshop_api_max`（直读 `schema/mod.schema.json`）→ 空闲时在**纯净探针沙箱**拉起同采 `interop`+`tables`（并写 `.gamekb-stamp.json`）→ 隔离 Doorstop（`DOORSTOP_DISABLE=TRUE`）跑官方工坊校验归并 `workshop_mod_report.json` → 跑**四层 diff**落盘 `<ver>/diffs/`（含空基线容错）→ 调 `compat_scan.js` → 清理 `*.hotfix-prev` 并按 `-KeepVersions 2` 清理旧正式快照 |
| `suite/tools/gamekb/dumpdiff.js` | 升级（Node.js） | ① 清洗 `\|-RVA:\s*0x`、行尾短十六进制偏移 `// 0x[0-9a-f]+` 与 `// Slot: \d+`（消除 4527 个假 `CHANGED`）；② 类型名解析匹配至 `:`/`where`/`//` 前并规范泛型元数 `` `N ``（消灭 3300 处嵌套/闭包/泛型撞名）；③ 输出 `diffs/diff_il2cpp.{json,md}`（类型增删、成员精确签名、枚举/静态常量增删改、`<Method>d__*` 新增状态机） |
| `suite/tools/gamekb/webuidiff.js` | 新增（Node.js） | 按 **`Root`（`webui/` 根级全部文件含 `tailwind-static.css`/`vue*.js`）**、**`UI/<PageDir>`（全部页面）**、**`Res/` + `fonts/`（仅路径增删，自动从全套件 `.csproj` `<EmbeddedResource Include="Resources\*.png">` 剔除 Mod 自写图标）** 三组输出 `diffs/diff_webui.{json,md}`；提取布局/缩放关键词及页面新增 DOM 查询/全局函数签名变化 |
| `suite/tools/gamekb/tablesdiff.js` | 新增（Node.js） | 按表主键优先级 **`_key` → `MainKey` → `ID` → 首个业务列**（天然覆盖全库 145 张表），输出 `diffs/diff_tables.{json,md}`（表/列增删、行数与主键增删、纯净内容哈希变动、以及按契约 `(keys × cols)` 局部投影字段级 diff）；前版缺 `tables/` 时写 `{ "baselineMissing": true }` exit 0 |
| `suite/tools/gamekb/workshopdiff.js` | 新增（Node.js） | 对比 `<prev>/workshop_api/` 与 `<ver>/workshop_api/`（跳过 `examples/`），输出 `diffs/diff_workshop_api.{json,md}`：① 按各 `## ` 节内顶层 `- **...**` 项做集合差（捕获同节原地追加热修，五标签外归 `其他`）；② 比对 `schema/*.schema.json` 块/字段/上下限；③ 比对 `types/zh/slgame_mod_api.lua` API/事件签名；④ 比对 `data/Official*.json`（**保留 `disabled: true` 停用配方**，按 `id:count` 排序多重集检新占用）；前版缺 `workshop_api/` 时写 `{ "baselineMissing": true }` exit 0 |
| `suite/tools/gamekb/AbiCheck/` | 新增（.NET 6 CLI，引 `Mono.Cecil.dll` 0.11.4.0） | ① `DefaultAssemblyResolver` 固定注册三目录：`BepInEx\interop`、`BepInEx\core`、扁平 `<游戏>\dotnet`；② 仅检查目标属 `interop\` 程序集的引用，`mref.Resolve()` 非空后**强制断言 `mref.HasThis == def.HasThis`**；③ `Resolve()==null` 时沿继承链按同名候选细分 `return-type-changed` / `optional-param-added` / `param-mismatch` / `static-mismatch` / `member-missing`；④ 支持 `MemoryStream` 直读 zip 内**全部 `*.dll`**（如 `ModCenter` 双 DLL），并兼供 `compat_scan.js` 精确校 `hooks`/`enums` |
| `suite/tools/gamekb/compat_scan.js` | 新增（Node.js，替代 `modcompat_check.js`） | 双轨道零白名单扫描编排器：自动发现 26 BepInEx 仓（精确匹配 `<Root>\<Mod>\SurvivalLog.<Mod>\SurvivalLog.<Mod>.csproj` 防误扫 `*.Tests.csproj`）+ `modshared-contract.json` + 5 工坊 Mod（`survivallog-workshop-mods\mods\*\mod.json`）→ Gate 0 → 双轨硬校验 + 6 维契约核对 + 高置信度漂移检查 + 读取 `workshop_mod_report.json` / `mod_report_runtime.txt` → 输出 `<ver>/compat_report.{json,md}` |
| `suite/tools/gamekb/contract_extract.js` | 新增（Node.js） | 双轨道软契约抽取与漂移检查：① BepInEx 精确按 `**/*.cs (除 bin/obj)` ∪ `Compile Include` − `Compile Remove` − `Exclude` − `../ModShared/**` 解析源码（附报非原型 `DISABLED_SOURCE`），JS 选择器抽取结果与当前 `gamekb/<ver>/webui/` 取交集去噪；② 工坊按 `slgame_mod_api.lua` 抽取的官方白名单过滤本地 Lua 模块；③ `--check-drift` 严格限定 §7.2 D 的 5 类高置信度锚点，支持 `ignoreDrift` |
| `suite/tools/gamekb/suite-roster.json` | 新增（轻量例外排除表） | 仅维护例外排除：`archived`（如暂未删除的废弃仓，删目录后为 `[]`）、`workshopRepo: "survivallog-workshop-mods"`、`sharedContracts: ["suite/tools/gamekb/modshared-contract.json"]`。新增/删除任何活跃仓零配置自动同步 |

### 7.2 核心流水线细节（已修补全部 P0 竞态与死锁）

#### A. 更新判定、Resume 与 `.hotfix-prev` 清理
- 幂等五元组：`buildid` + `GameAssembly.dll` SHA256 + `global-metadata.dat` SHA256 + `raVer` + `Mods\_Guide\ChangeLog_zh.md` SHA256。
- 快照目录名严格维持 `YYYY-MM-DD_<buildid>`（匹配全部 28 仓 `release.ps1` 正则 `^\d{4}-\d{2}-\d{2}_\d+$`）。
- 遇到已有 `<今天>_<buildid>`：五元组完全一致且缺 `tables\_DONE.txt` → 原地 Resume 补采表；五元组任一变化 → 将旧目录改名 `<今天>_<buildid>.hotfix-prev` 再重新全采。
- diff 基线优先取 `.hotfix-prev`（若某层缺失向前找最近含该层的正式快照）；正式快照保留（`-KeepVersions 2`）**仅统计匹配 `^\d{4}-\d{2}-\d{2}_\d+$` 的目录**，收尾时先**无条件删除全部 `*.hotfix-prev`**，再在最新正式快照完整（`partial == false` 且 4 份 diff 齐备）的前提下清理超出最近 2 份的旧正式目录。

#### B. 纯净探针沙箱与工坊严格校验（`-AutoProbe`）
1. 进程红线检查：`Get-Process SurvivalLog` 存在 → 立即中止自动拉起，保留离线产物并写 `meta.json.partial = true`。
2. 崩溃恢复保护：若发现 `BepInEx\plugins._sync_hold\` 残留，先将其全部文件归位至 `BepInEx\plugins\`。
3. 进入沙箱（`try / finally` 保障无条件复原）：
   - 将 `BepInEx\plugins\` 下除 `SurvivalLog.ConfigDumpProbe.dll` 外的启用文件移至 `BepInEx\plugins._sync_hold\`；
   - 按需构建并临时复制 `SurvivalLog.ConfigDumpProbe.dll` 至 `BepInEx\plugins\`；
   - 若 `GameAssembly.dll` 或 `global-metadata.dat` SHA256 相对 `.gamekb-stamp.json` 已变，**主动删除 `BepInEx\interop\assembly-hash.txt`** 强制 BepInEx 重生；
   - `Start-Process 'steam://rungameid/4164790//-nomods/'`（隔离工坊 Mod 改表）；轮询至多 5 分钟等待 `BepInEx\gamekb_tables\<raVer>\_DONE.txt` 与 `BepInEx\interop\assembly-hash.txt` 同时就位；
   - 强杀 `SurvivalLog` → `Start-Sleep 3` → 回读确认死透 → 移走 `tables\` → 写入 `BepInEx\interop\.gamekb-stamp.json` 并回填 `meta.json` 的 `interop_assembly_hash` 与 `partial = false`；
   - **`finally`**：移除临时 `SurvivalLog.ConfigDumpProbe.dll`，将 `BepInEx\plugins._sync_hold\` 全部文件还原回 `BepInEx\plugins\`。
4. 工坊官方校验（同在空闲窗口内，与 BepInEx 完全隔离）：
   - 子进程注入 **`DOORSTOP_DISABLE=TRUE`**，经临时 `steam_appid.txt` 调用 `SurvivalLog.exe -validate-mods -validate-mods-strict -modpath <workshopRepo>\mods`；
   - 先判退出码：`exitCode == 2` 或超时记 `CANNOT_VALIDATE` 绝不读陈旧报告；成功或报告问题时立即读取 `<游戏>\Mods\mod_report.json`（对被跳过或 `disabled` 条目按单 Mod 补跑并立即按 `folder` 归并），统一落盘 `<ver>\diffs\workshop_mod_report.json`。

#### C. Pass 1 + Pass 2 双阶段 ABI 与单测验证
- **Pass 1**：按文件名 `v(\d+\.\d+\.\d+)` **SemVer 数值降序**选最新 `release\*.zip`（无 zip 回退 `bin\Release` / `plugins\`，报告注明 `zip:vX.Y.Z` vs `unreleased-bin`），`MemoryStream` 直读 zip 内**全部 `*.dll`** 送入 `AbiCheck`。
- **Pass 2 + 单测**：对 Pass 1 异常、无旧包或契约命中项跑 `dotnet build 主工程 -c Release`；若存在 `<Mod>\SurvivalLog.<Mod>.Tests\*.csproj`（现存 6 套）必跑 `dotnet test`；工坊侧若存在 `survivallog-workshop-mods\tests\<slug>\run.py` 必跑通过。
- **L2 熔断回滚**：单仓 L2 自动修复最多允许 **2 轮构建/测试**；仍未全绿立即还原该仓本轮 AI 修改（`git checkout -- <本轮修改文件>`）并降级归 **L3** 呈报，严禁留半残代码。

#### D. `--check-drift` 高置信度白名单（防误报与防膨胀）
仅对以下 5 类高置信度软锚点执行双向 `DRIFT` / `STALE` 强制差集（受 `ignoreDrift` 豁免）：
1. `[HarmonyPatch]`（含扫描无参类内的 `TargetMethod()`）；
2. 目标类型属游戏程序集（`GameCore.*` / `Vuplex.*`）的 `AccessTools.*`；
3. `_Config_*_Dict` / `Get_Config_*` **表级**依赖（列名不强制报 DRIFT，`cols: "*"` 放行）；
4. `EnumNotify_*`；
5. 工坊 `mod.json` `format`/`api`、`data/*.json` 顶层 `blocks` 及命中 `slgame_mod_api.lua` 官方白名单的 `luaEvents`/`on_*`。

---

## 8. Skill 设计（`survivallog-skills/survivallog-game-sync/`）

### 8.1 目录结构
```
survivallog-skills/
  survivallog-game-sync/
    SKILL.md                        # 主入口：触发条件、4 种模式与硬门禁决策树（≤150 行）
    references/
      contract-schema.md            # contractSpec: 1 字段速查、精简红线、样例与扩展规则
      triage-playbook.md            # 6 维度判定、L1→L3 四条硬升级红线、共享夹与脏树 SOP、L2 熔断回滚、UI 实机核验清单
```

### 8.2 四种模式与硬门禁
- **`sync`（默认）**：Phase 0 进程与注入链检查 → Phase 1 跑 `gamekb_sync.ps1`（空闲含 `-AutoProbe` + 工坊校验）→ Phase 2 跑 `compat_scan.js` → Phase 3 分级执行 L1/L2 修复（受脏树门禁、L1→L3 红线、共享夹保护、L2 两轮熔断与单测约束）及 L3 取证 → Phase 4 输出一页式 31 单元总表。
- **`scan`**：跳过采快照，先验 `meta.json.partial` 与 Gate 0（半残即顶栏标红 `PARTIAL_SCAN`），再跑 `compat_scan.js` 输出报告。
- **`gen-contract`**：跑 `contract_extract.js --extract`（含官方 `webui/` 交集过滤与 Lua 白名单过滤）→ AI 结合源码与 `DESIGN.md`（迁移期兼读 `moddeps.json`）压干水分落盘 `game-contract.json` → 跑 `compat_scan.js --mod <Mod>` 自检 0 红灯 0 漂移。
- **`fix <Mod>`**：读取该 Mod 命中项 + 四层 diff + 契约按规程定点修复；**`verifiedGamekb` 仅在全维度 0 红灯 0 漂移且无「待实机/浏览器核验」挂起项时写回**；改挂钩点同步更新 `DESIGN.md`。

### 8.3 `sync` 输出总表模板（覆盖全部 31 个活跃单元 + `ModShared`）

```markdown
# 游戏更新适配总表（<prevVer> → <newVer>）
- 前置门禁：注入链 ✓ | interop 哈希已同步 ✓ | Unity 6000.2.7f2（未升级）| 快照完整 ✓
- 四层 diff：il2cpp (+X/-Y/~Z) | webui (Root+N 页，zoom/fit M 处) | tables (K/145 表) | workshop_api (format 23/api 18，新增变更 P 项)

| 单元 | 轨道 | 状态 | 级别 | 命中原因 | 本轮已执行 | 下一步 |
|---|---|---|---|---|---|---|
| PreDisasterLoot | BepInEx | 已重编 | L1 | DropItemFromBagAt 4→5 参（旧 zip:v1.0.0 失效） | 重编通过 + Cecil 0 缺失 | 走 survivallog-release 发版 |
| CookQueue | BepInEx | 脏树跳过 | DIRTY_SKIP(L1) | 工作区含 6 个在研脏文件 | 未动工作区，仅报告 | 提交/暂存在研改动后再重编 |
| CraftQueue | BepInEx | 待拍板 | L3 | get__lastPauseStack 删除改双字段 | 未改代码，见 L3 详情 | 作者确认方案 |
| ModCenter | BepInEx | 已修待实机 | L2(UI) | .main-btn 背景被删 | 补样式+重编+更新契约（未推 verifiedGamekb） | 实机/浏览器核验 UI |
| challenge_pact | Workshop | 已更新 | L2 | OfficialCooking 新增含肉菜谱，生成脚本产物有差 | 重跑 pact_gen_meat_dishes.py + 单测 + strict 0 | 复核 diff 后工坊更新 |
| 其余 26 个单元 | 双轨 | 无影响 | GREEN | 硬校验 0 错 + 契约全绿 | 跳过 | 无需操作 |
```

---

## 9. 迁移与落地顺序

1. **升级底层工具链与探针**：升级 `ConfigDumpProbePlugin.cs`（补全字符串键表、跳过复合键二级索引、过滤堆指针与 backing field）与 `push_modshared.ps1`（`-CopyOnly` + 22 仓动态发现）；在 `suite/tools/gamekb/` 落地 `AbiCheck`、`dumpdiff.js`、`webuidiff.js`、`tablesdiff.js`、`workshopdiff.js`、`contract_extract.js`、`compat_scan.js`、`suite-roster.json` 与新版 `gamekb_sync.ps1`。
2. **编写并验证 Skill**：按 `writing-skills` 规范落地 `survivallog-skills/survivallog-game-sync/`（含场景验证）。
3. **真实更新实战验收**：拿当前真实待同步更新（`2026-12-25_27649819` → `27783103`）首跑 6 层同步与四层 diff（实测 `Config_GlobalSetting` 完整落盘与空基线容错）；批量生成并自检 `modshared-contract.json` + 26 个活跃 BepInEx 仓 + 5 个官方工坊 Mod 契约（吸收旧 `moddeps.json` 知识），实测全套件扫描与双活体断链捕获（`CraftQueue`、`PreDisasterLoot`）。
4. **文档收口与退役旧单源**：更新 `suite/docs/07-游戏资料库gamekb.md`、`suite/AGENTS.md` 与 `suite/tools/gamekb/README.md`；全部活跃单元契约齐备后退役 `suite/tools/gamekb/moddeps.json`。（废弃老仓 `BackpackExpand`/`CabinetBurden`/`CabinetSize` 物理目录删除由作者另行确认执行。）

---

## 10. 留给实施阶段（Builder）自主决定的细节

- `AbiCheck` 内部文件拆分与 Cecil 泛型形参 `!0`/`!!0` 归一化实现细节；
- `webuidiff.js` / `tablesdiff.js` / `workshopdiff.js` 的单表截断行数与 Markdown 排版细节；
- 工具链自动化单元测试夹具组织（严格遵守全局文件行数上限：模块 ≤ 500 行，辅助 ≤ 300 行）。
