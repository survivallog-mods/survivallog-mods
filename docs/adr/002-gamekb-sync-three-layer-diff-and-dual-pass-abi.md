# ADR 002 — 游戏资料库 6 层采集（含官方工坊接口）、四层前置 diff、2 代快照保留与双轨检测门禁

- **状态：** Accepted
- **日期：** 2026-12
- **采纳日期：** 2026-12-30
- **决策人：** 作者 & 架构设计

## 背景

2026-12-16 至 12-30 期间，游戏连续推出多轮更新与热修。现有 `gamekb_sync.ps1`、`ConfigDumpProbe` 与 `dumpdiff.js` 经实证暴露了七项机制硬伤：① 仅以 `buildid` 判更新，忽略热修与官方 `Mods\_Guide\` 开放接口同步；② `KeepVersions=1` 收表后立删上一版目录，且从未生成 `webui`/`tables`/`workshop_api` diff；③ `ConfigDumpProbe` 硬编码 `typeof(int)` 漏采 `Config_GlobalSetting` 等 4 张字符串键表（7 个主力 mod 重度依赖），存在第 5 个复合键二级字典 `_Config_DailyWeather_DayHour_Dict`（`ValueTuple` 含 `IntPtr` 会炸穿序列化），且每行导出 `Il2CppObjectBase.Pointer` 堆地址导致 145 张表 SHA256 每次必假变；④ `-AutoProbe` 未隔离本机已装插件与工坊 Mod，导致主菜单改表插件污染内存表甚至启动死锁，且常驻探针拖慢日常启动；⑤ Gate 0 若按 `LastWriteTime` 判 `interop` 新鲜度会被 Steam 打包时间戳绕过（实证 BepInEx `ComputeHash()` 看 `assembly-hash.txt` 且未哈希 `global-metadata.dat`）；⑥ `dumpdiff.js` 漏剥 `|-RVA:` 与短字段偏移且截断嵌套类，单次刷出 4527 个假 `CHANGED`；⑦ 仅跑 `dotnet build` 漏掉旧 release zip 炸 `MissingMethodException`（实测当前 `27783103` 已命中 `PreDisasterLoot` v1.0.0 活体 L1 案例），而工坊 `-validate-mods-strict` 未隔离 Doorstop 且逐个跑会覆写唯一 `mod_report.json`。

## 决策

我们在 `suite/tools/gamekb/` 与 `suite/SurvivalLog.ConfigDumpProbe/` 实施四项同步与检测门禁：
1. **五元组判定 + 兼容命名 + 6 层采集 + 纯净探针沙箱**：以 `(buildid, GameAssembly SHA256, global-metadata SHA256, raVer, Mods\_Guide\ChangeLog_zh.md SHA256)` 判更新；快照目录严格维持 `YYYY-MM-DD_<buildid>` 兼容全部 28 仓 `release.ps1`（同日热修旧目录改名 `.hotfix-prev` 并独立于 `^\d{4}-\d{2}-\d{2}_\d+$` 排序与清理）；新增第 6 层 `workshop_api/` 镜像 `<游戏>\Mods\_Guide\`，实读 `UnityPlayer.dll` 版本与 `schema/mod.schema.json` 上限；`-AutoProbe` 在空闲时通过 `plugins._sync_hold\` + `-nomods` 纯净沙箱单次拉起同采 `interop`+`tables`（任一二进制 SHA256 变即主动删 `assembly-hash.txt` 强制重生），以 `.gamekb-stamp.json` 取代时间戳作 Gate 0 权威判据，收尾无条件还原插件并移出临时探针。
2. **探针纯净全表采集**：升级 `ConfigDumpProbePlugin.cs` 从属性泛型实参取 `keyType`、按 `rowType` 去重跳过复合键二级索引、过滤 `Il2CppObjectBase` 属性与 `*_k__BackingField`、`_key` 过 `ValueToJson` 且不混入 `columns`，并将单表序列化包入 `try/catch`。
3. **四层 diff 前置落盘 + 保留最近 2 代快照**：清旧前落盘 `diffs/diff_il2cpp.{json,md}`（剥 `|-RVA:`/短偏移 + 保留泛型元数与嵌套类）、`diffs/diff_webui.{json,md}`（`Root`/`UI/*`/`Res/` 自动排除套件自写图标）、`diffs/diff_tables.{json,md}`（主键 `_key`→`MainKey`→`ID`→首业务列 + 契约局部投影 diff）与 `diffs/diff_workshop_api.{json,md}`（`ChangeLog_zh.md` 项级差 + Schema + Lua API + 含 `disabled:true` 的官方配方多重集碰撞差），统一 UTF-8 无 BOM（含空基线容错），默认 `-KeepVersions 2`。
4. **双轨硬校验门禁**：BepInEx 侧先用 `AbiCheck`（注册 `interop`+`core`+`dotnet` 三目录、强制断言 `HasThis`、SemVer 选最新 zip 并 `MemoryStream` 直读其内全部 `*.dll`）查旧包 ABI，再视需跑 `dotnet build` 与现有 `.Tests.csproj`；工坊侧在 `DOORSTOP_DISABLE=TRUE` 隔离下跑官方 `-validate-mods-strict`（先判 `exitCode==2` 防陈旧报告、按 `folder` 归并 `workshop_mod_report.json`）并运行 `tests/<slug>/run.py`。

## 理由

- **根治双向假绿与污染：** 纯净沙箱杜绝了本机插件把 99400000+ 合成行写进 `gamekb`；`.gamekb-stamp.json` + 主动删 `assembly-hash.txt` 消除了 Steam 时间戳假绿与资源热修 5 分钟死锁；Cecil `HasThis` + 三目录解析在 `27783103` 当场验证成功抓出 `CraftQueue` 与 `PreDisasterLoot` 两处真实断链。
- **保留 2 代快照 + 四层结构化 diff 互补：** 仅多占 ~1GB 磁盘，排查 L3 复杂界面变形或整表语义变化时可直接翻上一版完整 `webui/`、`tables/` 与 `workshop_api/` 原文件，而常规排查只需读 4 份去噪后的结构化 diff。
- **双轨物理隔离互不连坐：** 采表隔离插件与 `-nomods`、工坊校验用 `DOORSTOP_DISABLE=TRUE` 隔离 BepInEx，彻底切断 C# 坏插件拖死工坊校验或污染内存表的交叉事故。

## 权衡

| 收益 | 代价 |
| :--- | :--- |
| 100% 提前捕获 L1/L2 ABI 断链、官方工坊接口变动与纯净表差异 | 本地 `gamekb/` 空间由 ~1GB 增至 ~2GB（保留 2 代完整快照） |
| 单次纯净启动拿齐最新 `interop` + 145 张无污染配置表（含字符串键表） | 作者玩游戏期间只能离线半采（`partial: true`），需退游后二次续跑 |
| 消除 4527 个假 `CHANGED` 类与 100% 假表哈希，信噪比提升两个数量级 | 需同步改造探针、4 个 diff 脚本、Cecil CLI 与同步脚本，首期工作量较高 |
| 零修改全部 28 仓 `release.ps1` | 同日同 `buildid` 二次热修需走 `.hotfix-prev` 临时命名与收尾清理 |

## 影响

- `gamekb_sync.ps1` 默认 `-KeepVersions` 由 `1` 改为 `2`；diff 产物迁入 `<ver>/diffs/`；Gate 0 彻底禁止用 `LastWriteTime` 判定 `interop` 新鲜度。
- 检测到 `SurvivalLog` 运行中时严禁执行 `-AutoProbe` 与 `-validate-mods-strict`，必须写 `meta.json.partial = true` 并在后续 `scan` 顶栏标红 `PARTIAL_SCAN`。
- `-AutoProbe` 必须在 `try/finally` 内保障 `BepInEx\plugins._sync_hold\` 还原与临时探针清理，且启动前自带崩溃残留恢复。
- 将来若需进一步省磁盘，可直接传 `-KeepVersions 1` 而不改检测流水线。

## 备选方案

- **仅跑 `dotnet build` 不做旧包 Cecil 校验：** 实证漏掉所有返回值改型与末尾追加可选参数类 L1 故障（如本次 `PreDisasterLoot` v1.0.0），玩家旧 zip 照常崩溃。
- **不隔离本机插件直接 `-AutoProbe`：** 实现更简单，但会直接把 `FurnitureRepack`/`StorageExpandScroll` 改过的脏数据采进资料库作为全套件基线。
- **沿用 `KeepVersions=1` 与单层 `il2cpp` diff：** 省约 1GB 空间，但面对 L3 WebUI 缩放变形、配置表列值变化与工坊接口变动时完全无历史对照。

## 重新评估的触发条件

- 若单版 `gamekb` 体积因游戏 WebUI/二进制膨胀超过 4GB，评估对次新旧版仅保留 `il2cpp`+`tables`+`webui`+`workshop_api`（不留旧 `binaries`）或回调 `-KeepVersions 1`。
- 若上游支持纯离线无启动从 `GameAssembly.dll` + `global-metadata.dat` 生成 `interop/*.dll`，可将 BepInEx Pass 1/2 从“需启动游戏一次”解耦。

## 参考

- [2026-12-30 游戏更新同步与契约体系设计文档](../superpowers/specs/2026-12-30-game-update-sync-contract-design.md)
- [07-游戏资料库gamekb.md](../07-游戏资料库gamekb.md)
- `RedAlertTowers` commit `ea8d003`（`ConsumeStoredPower` 返回值变更实证）与 2026-12-30 `27783103` Cecil 实测（`CraftQueue` / `PreDisasterLoot`）
