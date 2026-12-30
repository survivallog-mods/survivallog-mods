# ModCenter 第三方 Mod 接入指南

> 面向 Survival Log 模组开发者。你的 mod 接入 ModCenter（游戏内 MOD 管理中心）后，玩家无需手编 cfg 文件即可在游戏内查看与修改配置、启停你的 mod。
>
> 接入是**分档可选**的：什么都不做也能被自动识别（Tier 0），加一个清单文件获得中文定制页面（Tier 1，推荐），需要软停等深度能力再上 Tier 2。
>
> 文档版本：mcSpec 1（接口冻结承诺见 §7）。

## 一、总览：三档接入怎么选

```
你的 mod 用 BepInEx 6 (IL2CPP) + ConfigFile 存配置？
├─ 是 → Tier 0（零工作）  自动进面板：通用控件页 + 重启级启停
│        └─ 想要中文命名/分组/生效徽标/排序？ → Tier 1（加一个 modcenter.json，零代码）
│               └─ 想要软停（停用立即还原，不用重启）/ 状态回报？ → Tier 2（实现一个约定类型）
└─ 否（无 cfg / 纯数据 mod） → 面板中仅显示启停开关（Tier 0 退化形态）
```

| | Tier 0 自动识别 | Tier 1 声明式清单 | Tier 2 深度对接 |
|---|---|---|---|
| 开发者工作量 | 零 | 写一个 JSON | 实现约定类型（源码单文件） |
| 页面观感 | 通用控件页（英文键名） | 准套件级（中文/分组/徽标/排序） | 同 Tier 1 + 状态回报 |
| 配置生效 | 写入 cfg，生效时机取决于你的 mod | 同左 + 面板如实标注生效级别 | 同左 |
| 启停 | 重启级（dll 禁用） | 重启级；声明支持软停则两层 | 软停（停用即还原原值）+ 重启级 |

**核心原则：ModCenter 永远只读写你 mod 已声明的 cfg 键，绝不造键、绝不碰你的存档/内部数据。** 不装 ModCenter 时你的 mod 一切照常——对接不引入任何硬依赖。

## 二、Tier 0：零对接自动识别

ModCenter 启动后反射枚举 BepInEx Chainloader 的全部插件（套件 9 mod 与 ModCenter 自身除外），凡有 `ConfigFile` 的自动生成通用页：

- **每条 cfg entry 自动渲染**：`bool`→开关；数值且带 `AcceptableValueRange`→滑条；数值无范围→数值框；`string`→文本框；`enum`→下拉；
- **描述即文档**：`ConfigDescription` 里的 Description 显示为该项副文本；
- **写入即事件**：面板改值直接写 `ConfigEntry.Value`，会触发你订阅的 `SettingChanged`——如果你的 mod 逐次读 `.Value` 或订阅了该事件，当场热生效；否则写入 cfg 文件待你的 mod 下次读取。面板徽标统一如实标注"⚙ 已写入 cfg（生效视该 mod）"；
- **启停为重启级**：标记停用后，游戏退出时 ModCenter 把你的 dll 重命名为 `<原名>.disabled`（BepInEx 只加载 .dll 后缀，即不加载）；重新启用改回。面板会明确提示"本次会话仍在运行，下次启动后不再加载"。

你唯一需要做的（强烈建议，非必须）：

1. 给每条 `Config.Bind` 带上清晰的中文 `ConfigDescription`（玩家在 Tier 0 页面能直接看到）；
2. 给数值项加 `AcceptableValueRange`（面板自动变滑条，防玩家填出非法值）；
3. 需要热生效的逻辑直接读 `ConfigEntry.Value` 或订阅 `SettingChanged`，不要启动时快照后不再看。

## 三、Tier 1：声明式清单（推荐，零代码）

在你 mod 的 csproj 里内嵌一个清单资源：

```xml
<ItemGroup>
  <EmbeddedResource Include="modcenter.json" />
</ItemGroup>
```

> 注意：`modcenter.json` 文件请存为 **UTF-8 无 BOM**——带 BOM 的 JSON 解析必败，会被 ModCenter
> 的容错层静默降级 Tier 0（面板仍能识别你的 mod，只是清单定制不生效，ModCenter 日志有 warn 行）。

`modcenter.json` 全字段参考（v1）：

```json
{
  "mcSpec": 1,
  "id": "com.yourname.statsui",
  "display": "统计面板",
  "summary": "常驻显示资源与产量统计，可调刷新频率与布局。",
  "softDisable": false,
  "groups": [
    {
      "title": "显示",
      "items": [
        { "key": "UI:AlwaysOnTop", "label": "面板常显", "badge": "now", "note": "顶置于其他界面之上" },
        { "key": "UI:Scale", "label": "面板缩放", "badge": "now", "min": 0.5, "max": 2.0, "step": 0.05 }
      ]
    },
    {
      "title": "性能",
      "items": [
        { "key": "Perf:RefreshMs", "label": "刷新间隔（毫秒）", "badge": "now", "min": 100, "max": 5000, "step": 100 }
      ]
    }
  ]
}
```

字段说明：

| 字段 | 必填 | 说明 |
|---|---|---|
| `mcSpec` | 是 | 协议版本，当前 `1`。ModCenter 不认识的版本按 Tier 0 兜底，绝不报错 |
| `id` | 是 | 唯一标识，建议与 BepInEx GUID 一致 |
| `display` / `summary` | 是 | 面板显示名（可中文）/ 一句话简介 |
| `softDisable` | 否 | 默认 `false`。设 `true` 表示你的 mod 自带启停 gate（见 §5），面板会展示两层停用语义 |
| `groups[].title` | 是 | 分组标题 |
| `groups[].items[].key` | 是 | cfg 键，格式 `"Section:Key"`（对应 `Config.Bind("Section", "Key", ...)`）。**清单里没列出的键不出现在面板**——内部缓存键/调试键写进 cfg 但不进清单即可 |
| `label` / `note` | 是 / 否 | 中文显示名 / 项下补充说明小字 |
| `badge` | 否 | 生效级别 `now` / `reload` / `cold`，缺省 `cfg`（见 §6） |
| `min` / `max` / `step` | 否 | 覆盖滑条范围（缺省用你的 AcceptableValueRange） |
| `order` | 否 | 组/项排序权重，小的在前 |

**行为约定**：ModCenter 优先按清单渲染；清单键在实际 cfg 中不存在时该项自动隐藏（容忍版本差异）；同一 dll 多个 `modcenter.json` 取第一个，其余忽略并记日志。

### 3.1 mcSpec 2：套件清单扩展（2026-11-15 起）

> **套件 mod 现行格式是 `mcSpec 3`（见 §十）**：在 2 的基础上删掉一批冗余字段；已发布 dll 内嵌的 v2 清单继续有效，新写或改写清单一律用 3。

`mcSpec 2` 是 1 的**严格超集**（csproj 内嵌/资源发现/容错承诺与 §三 完全一致），新增字段全部可选——套件 mod（`com.local.survivallog.*` 组织仓）用它获得与第一方同款的面板能力；**扩展字段仅套件成员生效**，第三方清单写了 2 也能正常解析基本字段，但扩展字段会被搁置并记日志（启停仍走 §五 的 `.disabled` 语义、写入仍只走实际存在的键）。

```json
{
  "mcSpec": 2,
  "id": "com.local.survivallog.fridgechill",
  "display": "保鲜增强", "en": "FridgeChill",
  "summary": "冰箱/保鲜类容器食材保鲜时长倍率；天赋保鲜上限可调。",
  "usage": {
    "intro": "一句话功能说明（安装确认段取此行）",
    "sections": [ { "heading": "怎么用", "bullets": ["要点 1", "要点 2"] } ]
  },
  "enabled": { "section": "General", "key": "Enabled" },
  "groups": [
    { "title": "保鲜", "order": 1, "items": [
      { "key": "Chill:KeepMult", "label": "保鲜时长倍率", "badge": "now",
        "type": "float", "def": 2, "min": 1, "max": 50, "step": 0.5, "order": 10 }
    ] }
  ],
  "lists": [
    { "kind": "actionOverride", "key": "其他:Overrides", "label": "动作覆盖清单", "badge": "now" }
  ]
}
```

新增字段（v2，全可选）：

| 字段 | 说明 |
|---|---|
| `en` | 内部短名（面板短名路由兼容） |
| `usage` | 使用说明 `{intro, sections:[{heading, bullets[]}]}`——详情页「使用说明」弹窗 + 仓库页安装确认功能说明段两处消费；缺省=按钮不显示 |
| `enabled` | 启停键 `{section,key}`；省略=`General:Enabled`；字符串 `"none"`=无总开关（行恒亮锁定，面板不发启停写入） |
| item `type` / `def` | entry 尚不存在时的类型与默认值兜底（`int`/`float`/`bool`/`sel`/`str`/`ucb`）；**entry 在场时以反射类型为准** |
| item `opts` | sel 选项兜底（反射无 AcceptableValueList/enum 时） |
| item `writeKeys` | 联动等值写：同节多键数组（含主键）；省略=单键 |
| item `linkedSuffix` | 联动项动态 note 后缀（前缀"当前 宽w×高h"由 ModCenter 现场拼） |
| item `vis` | `{key,value}` 条件显示：宿主项（同 mod `"节:键"`）当前值==value 才显示，面板即时显隐 |
| item `cabs` | `type:"ucb"` 专用柜子白名单 `[{id,name,native}]`（下拉数据源） |
| `lists[]` | 清单编辑器宿主：`kind=actionOverride`（"id:ms" 表+动作目录下拉）/ `bagOverride`（"id:WxH" 表）——封闭词表 |
| `order` | 组/项排序权重（v1 已有，v2 语义钉死：**排序只在组内生效**，缺省 0，同权按声明序） |

**与 v1 的三处语义差异**（v1 冻结不变，v2 新约定）：

1. **区间优先级**：v1 = 清单 `min`/`max`/`opts` **覆盖** AcceptableValueRange 反射值；v2 = **反射优先**，清单只在反射缺失时兜底（套件迁移等价要求）。`step` 两个版本都只能来自清单。
2. **键缺失**：v1 = 清单键不在 cfg 一律隐藏；v2 = entry 缺失且清单给了 `type`+`def` → 兜底展示，无兜底才隐藏。
3. **扩展字段适用范围**：见本节开头——仅套件成员生效。

**分类与排序约定（软约定，建议照办）**：分组按用户意图分类（核心开关 / 常用数值 / 低频细调 / 调试），不按 cfg 节名；item `order` 分段留空隙：`10~19` 核心开关 / `20~39` 常用数值 / `40~69` 低频细调 / `90+` 调试；group 同风格。排序纯展示层，不影响写路由与 badge。

## 四、Tier 2：深度对接（软停与状态回报）

### 4.1 Contracts 单文件（无 dll 依赖）

将下面这份源码**直接编进你的 mod**（源码共享，不引用任何外部程序集——与 Survival Log 套件 ModShared 同款模式）。ModCenter 按类型名反射发现你——**duck-typing：按"类型名 + 静态成员签名"匹配调用，不做接口强转**（不同程序集各自编入的接口类型互不可 cast），接口源码只是契约文档：

```csharp
using System;
using System.Collections.Generic;

namespace ModCenter.Integration
{
    /// <summary>ModCenter 深度对接约定类型。
    /// 在你的插件类所在程序集定义 public static class ModCenterIntegration
    /// 并实现本接口即可被 ModCenter 发现（找不到时自动降级 Tier 1/0，不报错）。</summary>
    public interface IModCenterIntegration
    {
        /// <summary>协议版本，当前返回 1。</summary>
        int McSpec { get; }

        /// <summary>启停回调：enabled=false 时你的 mod 应立即停止全部生效行为
        /// （还原表值/卸下注入/放行官方逻辑），true 时恢复。
        /// 在 BepInEx 主线程调用。返回 true 表示已处理；返回 false 表示不支持软停
        /// （ModCenter 自动降级为重启级语义展示）。</summary>
        bool OnEnabledChanged(bool enabled);

        /// <summary>可选状态回报：返回给面板展示的运行时状态。
        /// 例：字节补丁安装失败时返回 failed 项让对应配置置灰。</summary>
        IReadOnlyList<McItemState> QueryStates();
    }

    /// <summary>单项运行时状态。</summary>
    public sealed class McItemState
    {
        /// <summary>cfg 键，格式 "Section:Key"；空串代表整个 mod。</summary>
        public string Key { get; set; } = "";
        /// <summary>ok=正常；failed=置灰并展示 Reason（如补丁未安装）。</summary>
        public string State { get; set; } = "ok";
        public string Reason { get; set; } = "";
    }
}
```

在你的插件程序集里（C# 的 `static class` 不能继承接口——协议按静态成员签名 duck-typing，写成下面这样即可）：

```csharp
public static class ModCenterIntegration
{
    public static int McSpec => 1;

    public static bool OnEnabledChanged(bool enabled)
    {
        MyPlugin.SetActive(enabled); // 你的启停 gate：还原/恢复原值（静态可达即可）
        return true;
    }

    public static IReadOnlyList<McItemState> QueryStates()
        => Array.Empty<McItemState>();
}
```

### 4.2 软停实现范式（与套件 mod 同款）

- 你的 mod 持有"进程内原值缓存"：首次改写游戏内存表/状态前记下原值；
- `OnEnabledChanged(false)`：把全部改动回写原值 → 停止 Ticker/注入/放行 Harmony prefix；
- `OnEnabledChanged(true)`：按当前 cfg 重新应用（幂等重算）；
- `Load()` 首行检查启停 cfg，false 直接 return（重启后彻底不加载）；
- 做不到立即还原的项（快照类字段），在清单里把徽标写成 `reload`，面板会如实告知玩家。

## 五、启停语义协议

| 你的支持 | 面板开关行为 | 实现方 |
|---|---|---|
| Tier 0/1（默认） | 标记停用 → 退出时 dll 改名 `.disabled` → 下次启动不加载；面板标注"重启级" | ModCenter |
| `softDisable: true`（Tier 1 声明 + 你自实现 gate） | 同上 + 面板展示两层文案（你保证关开关即还原） | 你 |
| Tier 2 `OnEnabledChanged` 返回 true | 关开关立即软停（你还原原值）+ 下次启动不加载（你 Load 首行 return） | 你 + ModCenter |

重启级禁用的工程细节（ModCenter 负责，知会你）：改名在进程退出钩子执行（运行中 dll 被锁）；强杀进程导致未改名时，下次启动 ModCenter 检测标记残留并提示玩家；ModCenter 除改名外不在你的目录写任何文件。

## 六、生效级别（徽标）定义

| badge | 面板显示 | 语义 | 什么时候标 |
|---|---|---|---|
| `now` | ⚡ 立即生效（≤5秒） | 改值后你的 mod 在秒级内应用 | 你逐次读 `.Value` 或订阅 `SettingChanged` |
| `reload` | 📁 读档后生效 | 表值即时改，但既有游戏对象要重读档才体现 | 改的是 `OnInit` 快照类字段 |
| `cold` | 🔄 重启后生效 | 只在启动期消费（如补丁安装判定） | 启动期一次性逻辑 |
| 缺省 `cfg` | ⚙ 已写入 cfg | 已写入，生效时机取决于你的 mod | 不确定时的诚实缺省 |

## 七、ModCenter 的兼容性承诺与边界

1. **接口冻结**：`mcSpec 1` 内的清单字段与 Contracts 接口签名保持不变；破坏性变更升 `mcSpec 2` 并对 1 保持兼容渲染（2026-11-15 起 `mcSpec 2` 为 1 的超集，见 §3.1；Tier 2 `ModCenterIntegration.McSpec` 门同步放行 {1,2}——对 1 是扩展放行，非破坏）；
2. **只动声明的键**：ModCenter 只写你清单/cfg 里已存在的键；不删键；不碰 BepInEx/config 之外的任何文件（唯一例外：启停的 `.disabled` 改名）；
3. **不拦截官方通道**：ModCenter 不挂 `WebUIVm.HandleCallback` 等官方消息链，与你的 UI 注入/消息监听互不干扰；
4. **无硬依赖**：不装 ModCenter，你的 mod（含 Tier 2）行为完全不变——约定类型只是静静躺在程序集里没人调用；
5. **不背书**：面板"第三方 MOD"分组与套件分组视觉区分，ModCenter 不为第三方 mod 的行为背书。

## 八、自测清单（对接完成后过一遍）

- [ ] 面板"第三方 MOD"分组出现你的 mod，显示名正确；
- [ ] 逐项核对：清单列出的键全部出现、没列的没出现；
- [ ] 改一个 `now` 徽标项 → 你的 mod ≤5 秒内实际生效（自己加日志确认）；
- [ ] 数值项滑条范围 = 你的 AcceptableValueRange 或清单覆盖值；
- [ ] Tier 0：Description 副文本正常显示；Tier 1：中文 label/分组/徽标正确；
- [ ] Tier 2：`OnEnabledChanged(false)` 后你的 mod 行为确实停止且可还原，`true` 恢复；
- [ ] 重启级停用 → 重启游戏 → 你的 mod 未加载（BepInEx 控制台无你的插件日志）；重新启用 → 恢复；
- [ ] 卸载 ModCenter 后你的 mod 独立运行正常。

## 九、FAQ

**Q：清单里能加 ModCenter 没有的控件类型吗（颜色选择器、按键绑定）？**
A：`mcSpec 1` 支持 开关/滑条/数值/文本/下拉；`mcSpec 2` 另有套件专属 `ucb`（柜子清单编辑器，仅套件生效）。再新的控件类型走下一版 mcSpec 提案（附 Issue 描述场景）。

**Q：cfg 键有中文 Section/Key 可以吗？**
A：可以，`key` 字段按 `"Section:Key"` 原样匹配（中文一致即可）。

**Q：玩家手改了 cfg 文件，面板会读到吗？**
A：会。面板每次打开时重新快照，不缓存旧值。

**Q：BepInEx cfg 首次运行会固化默认值，影响对接吗？**
A：不影响。ModCenter 写的是运行时 `ConfigEntry.Value`（改的是"当前值"），与默认值固化机制无关。

**Q：我的 mod 没有任何 cfg，只想被启停？**
A：Tier 0 即可——面板显示为"仅启停"页（与套件的柜子直达/灾前加速同款形态）。
## 十、套件统一对象（v2.5.0 起：名单带版本、清单 mcSpec 3）

设计原则：**一个对象、一份名单**。ModCenter 只定规则、只管自己——版本号、更新说明、git 状态由各 mod 自己的发版脚本把关；
规则只约定「数据长什么样、放在哪」。

### 10.1 桶根 `suite.json`：一个 mod 一条，版本都在条目里

```json
{
  "previewKeyHash": "e590e67b…",
  "mods": [
    {
      "mod": "EndlessGuard",
      "display": "囤鼠桃园",
      "summary": "一句话简介",
      "versions": [
        { "version": "1.8.1", "stage": "preview", "date": "2026-12-04", "md5": "…", "notes": "## v1.8.1 …" },
        { "version": "1.8.0", "stage": "release", "date": "2026-12-02", "md5": "…", "notes": "## v1.8.0 …" }
      ]
    }
  ]
}
```

| 字段 | 必填 | 释义 |
|---|---|---|
| `previewKeyHash` | 否 | 预览秘钥的 SHA-256（整套件只有这一把秘钥，放在顶层；面板据此判断玩家输入对不对，只是门槛不是安全机制）。不写 = 预览未开放 |
| `mod` | 是 | mod 标识 = 仓库名 = 桶内 `mods/` 下的目录名 |
| `display` / `summary` | 否 | 中文名（缺省用 `mod`）/ 一句话简介 |
| `versions` | 是（至少 1 行） | 版本，**新的在前** |
| `versions[].version` | 是 | 版本号（各仓 csproj `<Version>`） |
| `versions[].stage` | 是 | 状态枚举：`preview` 预览版 / `release` 正式版；**必须写**，缺或不认识的行按坏行丢弃 |
| `versions[].md5` | 是 | zip 的 MD5（小写），下载后校验 |
| `versions[].date` / `notes` | 否 | 发布日期 / 发版说明（markdown，取 CHANGELOG 本版节） |

按约定推导、不写进数据的：包名 `SurvivalLog.<mod>_v<version>.zip`、下载地址 `<桶基址>/mods/<mod>/<包名>`、
插件 GUID `com.local.survivallog.<小写 mod>`、dll `plugins/SurvivalLog.<mod>.dll`。

面板规则：版本号旁的状态标识（`release` / `preview`，点击切换；切到 `preview` 首次要输入秘钥、面板通过后会记住，秘钥变更后才需要重输；切回不用）是 `release` 时 = 只认 `release` 版本，第一个正式版本就是「最新版」，全是预览版本的 mod 不显示；
开着 = `versions[0]` 是最新版，预览版本带「预览」标记。没有秘钥、没有校验。版本列表直接取条目的 `versions`（零请求）。

**过渡期**：粉丝手里的旧版面板（≤2.4.0）只认旧格式（条目上的平铺字段 + 逐仓 `update.json` / `versions.json`），
所以发布脚本 `suite\tools\suite-common.ps1` 里 `$LegacyCompat = $true` 时这些旧字段和旧文件会继续写；新版面板铺开后改成 `$false`，
发版只写 `versions`。届时 `publish-index.ps1` 不再使用（名单只由各仓发版脚本增量维护）。
过渡期的不变量：条目上的平铺字段就是当前正式版。发预览（`stage.ps1`）会先把平铺正式版补进 `versions` 再并入预览行；
撤出预览删空后会把 `versions` 去掉。面板遇到「有平铺正式版但 `versions` 里没有它」的条目也会自动补上，不会因此漏掉正式版。

### 10.2 dll 内嵌 `modcenter.json`：mcSpec 3

同一个对象的配置页部分。与 §3.1（mcSpec 2）的差别只有「少写哪些字段」，渲染、写路由、容错承诺完全一致：

| 相对 mcSpec 2 | 处理 |
|---|---|
| `mcSpec` | 写 `3`（旧版面板遇到 3 会整单忽略、退回通用页，不会出错） |
| `id`、`en` | 不写：GUID 取插件元数据，mod 标识取 dll 文件名 |
| `suite`、`enabled`、`softDisable` | 不写：恒为套件清单、启停键恒为 `General:Enabled` |
| `order`（分组与条目） | 不写：顺序 = 数组顺序 |
| `def`、`opts`、`writeKeys`、`linkedSuffix` | 不写：cfg 里没有的键不显示；类型、选项、范围都以 cfg 反射为准 |
| `type` | 只有特殊控件才写：`ucb`（配 `cabs`）、`treeSelect`（配 `treeRef` 或内联 `tree`，支持层级多选与层级单选）、`pair`（固定双参数步进列，配 `axes`）、`pairList`（动态双参数清单，配 `entries`）、`actionOverride` / `bagOverride`（清单编辑器，取代顶层 `lists[]`，写在它该出现的分组里） |
| `notice`（顶层） | 可选字符串（≤500 字）：在详情页 Hero 卡片底部渲染橙色「使用提醒」横幅 |
| `groups[].note` / `badge` / `columns` | 分组标题栏右侧副说明 / 组级统一生效徽标（组内未写 `badge` 的项自动继承；设了组级 `badge` 的组行尾不再重复占宽） / 双参数表头与双轴默认值 `{ itemHeader, resultHeader, sep?, zeroLabel?, axes:[{ header, tag, min?, max?, step? }, ...] }` |
| `trees`（顶层） | 树定义复用池 `{ "<treeId>": TreeNode[] }`（`mcSpec 3` 套件专属，旧版面板自动忽略并将 `treeSelect` 字符串项退化为文本框） |
| `badge` | `now` / `reload` / `reboot`（`cold` 同义）；缺省 `cfg` |
| `min` / `max` / `step` | 数值项写：`step` 只能来自清单；Bind 没写 `AcceptableValueRange` 的，范围也靠清单的 `min` / `max` |
| `key` / `label` / `note` / `vis` / `cabs` / `usage` / `groups` | 同 mcSpec 2 |

```json
{
  "mcSpec": 3,
  "display": "保鲜增强",
  "summary": "冰箱/保鲜类容器食材保鲜时长倍率。",
  "usage": { "intro": "一句话功能说明", "sections": [ { "heading": "怎么用", "bullets": ["要点 1"] } ] },
  "groups": [
    { "title": "保鲜", "items": [
      { "key": "节:键", "label": "开关名", "badge": "now", "note": "项下说明小字" },
      { "key": "Chill:KeepMult", "label": "保鲜时长倍率", "badge": "now", "min": 1, "max": 50, "step": 0.5 },
      { "key": "节:键", "label": "柜子", "badge": "now", "type": "ucb", "cabs": [ { "id": 1, "name": "柜子名", "native": false } ], "vis": { "key": "节:键", "value": "true" } },
      { "key": "节:键", "label": "动作覆盖清单", "badge": "now", "type": "actionOverride" }
    ] }
  ]
}
```

从 mcSpec 2 迁移：删掉上表「不写」的字段和普通 `type`，`mcSpec` 改 3，顶层 `lists[]` 的每一项改成条目
`{ key, label, badge, type: <kind> }` 放进对应分组即可（现有清单的数组顺序本来就等于 `order` 顺序，不用重排）。

#### `treeSelect` 通用层级下拉（mcSpec 3 增量，仅套件生效）

绑定 `ConfigEntry<string>`（多选默认逗号分隔，如 `"1001,1013"`，空串 `""` 表示空态；单选存单个值）。同一结构通过 `multiple` 通吃层级多选与层级单选：

- **顶层 `trees`**：`{ "<treeId>": TreeNode[] }`；单个树节点深度上限 6 层、节点上限 512，空容器自动剪枝。
- **`TreeNode` 字段**：`label`（必填）、`value`（可选；无则纯分组容器，有且有 `children` 则自带值父节点）、`exclusive`（默认 `false`；`true` 时勾父节点仅写父 `value` 并锁灰全部后代，**不因全勾子项自动折算**）、`checkable`（纯分组在多选下是否带三态全选框，默认顶层 `true`、子层 `false`）、`cols`（直属叶子列数 `1..6`，默认 `4`）、`color`（`#RGB`/`#RRGGBB` 色点）、`desc`（悬停提示）、`children`（递归子节点）。
- **条目字段**（`type: "treeSelect"`）：`treeRef`（引用顶层 `trees` 键）或内联 `tree`、`multiple`（默认 `true`，`false` 为层级单选）、`emptyLabel`（空串占位文案，默认 `"未选择"`）、`sep`（分隔符，默认 `","`）、`searchable`（是否显示搜索框，默认 `true`）。

#### 双参数步进列（`pair` / `pairList`，mcSpec 3 增量，仅套件生效）

- **组级公共配置（`groups[]`）**：`note`（组头右侧副说明）、`badge`（组级统一生效徽标，条目省略 `badge` 时自动继承）、`columns`（`{ itemHeader, resultHeader, sep?, zeroLabel?, axes:[AxisCol, AxisCol] }`，`AxisCol = { header, tag, min?, max?, step? }`；`sep` 默认 `"×"`；`zeroLabel` 默认 `"原生"`，显式设为 `""` 关闭“0=原生”语义）。
- **固定双参数行（`type: "pair"`）**：外层不写 `key`，改写长度固定为 2 的 `axes[]`——每轴二选一：① 可调轴 `{ key, native?, tag?, min?, max?, step? }`（绑定各自独立 `int`/`float` cfg 键，范围仍以 Bind 的 `AcceptableValueRange` 优先，缺省回落轴级→组级）；② 锁定轴 `{ fixed, fixedText? }`（不绑 cfg 键，显示锁图标）。可选行级 `nativeText`（原生胶囊覆写文案）与 `highlight`（行底色高亮）。轴带 `native` 且 `min <= 0` 时启用 0=原生、点 `+` 从 `native+step` 起跳、单轴补齐生效值与一键归零重置。
- **动态双参数清单（`type: "pairList"`）**：绑定单个 `ConfigEntry<string>`（cfg 格式 `"id:WxH,id:WxH"`，删行还原原生）；配 `entries: [{ id, name, native?: [n0, n1], note? }]`（上限 256，`id` 可数字或字符串，禁含 `,`/`:`），可选 `placeholder`、`emptyText`、`valueSep`（默认 `"x"`，解析兼容 `x`/`X`）。

### 10.3 发布侧对应

- 正式发版：各仓 `.\release.ps1` 照旧 → `sync-cos.ps1` 把本次版本行以 `stage: "release"` 并入 `suite.json`。
- 发预览：`suite\tools\stage.ps1 -Mod <Mod>` → 版本行以 `stage: "preview"` 并入；不建 GitHub release。
- 转正：该仓照常 `.\release.ps1`——同版本行原地变成 `release`，不用清理。
- 撤出预览：`stage.ps1 -Mod <Mod> -Remove`——删掉该 mod 全部 `stage: "preview"` 的版本行（zip 留在桶内，已装的粉丝不受影响）。
