# ADR 001 — 双层契约架构：Cecil 机器直扫硬引用 + 每 Mod 极简 `game-contract.json`

- **状态：** Accepted
- **日期：** 2026-12
- **采纳日期：** 2026-12-30
- **决策人：** 作者 & 架构设计

## 背景

`E:\Game\Mod\survivallog-mods\` 下现有 31 个活跃单元（26 个独立 BepInEx mod git 仓 + `survivallog-workshop-mods` 内 5 个官方创意工坊 mod）及共享源码 `suite/ModShared`。早期套件在 `suite/tools/gamekb/moddeps.json` 集中手工登记依赖，但截至 2026-12-30 已严重漂移：11 个活跃 BepInEx 仓漏登，复杂仓（`CabinetEverywhere` 47 `.cs` + 21 `.js`）仅登 4 个 Hook，且 `modcompat_check.js` 未读取手写 `apis` 段。2026-12-16 至 12-30 多轮更新接连暴露返回值改型（`ConsumeStoredPower` `void→float`）、追加默认参数（`TryAddItemToBag` 18→20 参、`DropItemFromBagAt` 4→5 参）、WebUI 间接缩放变形（`ShopUI` `needFit`）及工坊官方接口变动。手工集中清单维持不住，而把几千条直调方法或数百条派生 ID 写进文档又会沦为无法阅读的数据垃圾场。

## 决策

我们采用**双层分工契约架构**：
1. **硬引用与官方严格语法零文档维护**：BepInEx 侧所有 C# 编译期直调不写入文档，由 `Mono.Cecil` CLI（`AbiCheck`，加载 `interop`+`core`+`dotnet` 三目录并强制校验 `HasThis`）直接扫描已发布 zip 内全部 DLL 与新编 DLL；官方创意工坊 Mod 侧常规 JSON 字段与资源上限不写入文档，由新版 `workshop_api/schema/*.schema.json`、`slgame_mod_api.lua` 存根、官方配方表与官方 `-validate-mods-strict` 自动校验。
2. **每 Mod 维护一份极简标准化 JSON 契约（`contractSpec: 1`）**：BepInEx 活跃仓落在 `SurvivalLog.<Mod>/game-contract.json`（不内嵌进 DLL），官方工坊 Mod 落在 `survivallog-workshop-mods/contracts/<slug>.game-contract.json`（不放进 `mods/<slug>/` 防污染上传包），`suite/ModShared` 共享契约落在 `suite/tools/gamekb/modshared-contract.json`（避开 `push_modshared.ps1` 自动镜像）。文件仅登记机器猜不到的 6 维软契约与 1–5 条核心调用链，空段省略；整行克隆类表依赖允许 `cols: "*"`，工坊派生大表用 `generators` 指向生成脚本而非手抄 ID。
3. **高置信度防漂移与自动生成**：提供基于 `.csproj` 精确编译集与官方白名单过滤的 `contract_extract.js` 辅助 AI 蒸馏生成初稿；`--check-drift` 严格限定 5 类高置信度软锚点（并支持 `ignoreDrift` 豁免跨 Mod 反射，JS 选择器经 `webui/` 交集过滤后仅作初稿辅助不进强制差集），防止假漂移倒逼文档膨胀。全部活跃单元迁移完成后退役集中式 `suite/tools/gamekb/moddeps.json`。

## 理由

- **兼得零漏报与文档极简：** `RedAlertTowers` 对外引用高达 4538 处，Cecil 全量核对秒级 0 文档负担；而反射、表局部投影前提、UI 缩放风险、工坊引用与核心链通常仅 10–80 行 JSON，清晰可读。
- **确定性机器校验 + 可演进协议：** JSON 配合顶层 `contractSpec: 1` 版本号（与 `modcenter.json` `mcSpec: 3` 同构），既支持秒级红绿灯扫描，又允许向后兼容扩展新字段。
- **归属随仓 + 消除漂移死锁：** 契约随 mod 仓就地演进；将自建 DOM 选择器、跨 Mod 反射与派生大表 ID 排除出强制差集，根除“不写报 DRIFT、写了报 RED 或膨胀成垃圾场”的死锁。

## 权衡

| 收益 | 代价 |
| :--- | :--- |
| 单 mod 契约极简（10–80 行），杜绝数据堆积与假漂移死锁 | 需要一次性的轻量工具建设（`AbiCheck`、`compat_scan.js`、`contract_extract.js`） |
| 4500+ 处直调与官方工坊严格语法 100% 自动校验，0 手工维护 | 需为现有 31 个活跃单元做一次批量初稿生成与迁移自检 |
| 完整覆盖 6 个维度（含 WebUI 间接缩放、3D、存档、工坊接口） | JSON 不适合长篇图文取证（长篇机理分析仍保留在各仓 `DESIGN.md`） |
| `contractSpec` 版本号机制便于未来平滑演进 | `chains`/`invariants` 等纯语义描述在代码大改时仍需 AI/人工随手复核 |

## 影响

- **禁止**在 `game-contract.json` 中记录普通 C# 直调方法、Mod 自建 DOM 选择器、空数组占位段或 RVA 地址流水账。
- **禁止**将 `game-contract.json` 加入 `.csproj` 的 `<EmbeddedResource>` 或放进工坊 `mods/<slug>/` 目录。
- `contract_extract.js` 必须按 `.csproj`（`默认 **/*.cs` ∪ `Include` − `Remove` − `Exclude` − `ModShared`）及 `slgame_mod_api.lua` 官方白名单抽取，禁止裸目录全扫。
- 未来若要更换契约存储格式，只需替换 `compat_scan.js` 与 `contract_extract.js` 的解析适配层，不影响 `AbiCheck` 与上层 Skill。

## 备选方案

- **方案 B（每 Mod 纯 Markdown + AI 肉眼扫 diff）：** 前期少写校验脚本；但每次更新靠 AI 扫 31 单元 × 巨量 diff 慢且贵，缺乏确定性红绿灯，极易漏返回值/默认参数类细微 ABI 雷。
- **方案 C（无语义文档，纯源码正则全量抽取）：** 零文档维护；但无法表达业务不变量（如防御配方列回退）、间接 UI 缩放敏感面与开放集关注规则，结果在满屏噪音与漏报之间摇摆。
- **延续集中式 `moddeps.json`：** 已在 2026-10 至 12 月运行中实证无法随 31 单元规模同步维护。

## 重新评估的触发条件

- 若单仓 `game-contract.json` 普遍超过 150 行且维护吃力，或连续出现超过 3 类高频故障无法被现有 6 维字段表达，应升级至 `contractSpec: 2`。
- 若未来游戏官方开放完整的稳定原生接口使全部 BepInEx Mod 迁移为原生工坊格式，可逐步退役 C# 侧 `AbiCheck` 与 `hooks` 段。

## 参考

- [2026-12-30 游戏更新同步与契约体系设计文档](../superpowers/specs/2026-12-30-game-update-sync-contract-design.md)
- [07-游戏资料库gamekb.md](../07-游戏资料库gamekb.md)
- [survivallog-manifest SKILL.md](../../../survivallog-skills/survivallog-manifest/SKILL.md)
