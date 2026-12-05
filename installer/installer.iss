; 生存日志 MOD 安装器（Inno Setup 7）
; 基座必装（NextButtonClick 校验强制），16 个 MOD 自选（推荐类型默认勾选，可自由增减），至少选一个。
; 文件源全部指向 release\ 下的正式版本目录。

#define MyAppName "生存日志 MOD"
; 版本号由编译参数注入（tools\build_installer.ps1 传 /DSuiteVer=x.y.z），单独编译时用默认值
#ifndef SuiteVer
#define SuiteVer "1.3.1"
#endif
#define MyAppVer SuiteVer
; 文件源根（release\ 正式版本目录）；编译参数可覆盖（本地验证用 /DRelRoot 指向现成 release 源）
#ifndef RelRoot
#define RelRoot "..\release"
#endif
; per-mod 版本（双轨：mod 包目录名 = mod 自身版本；由 tools\build_installer.ps1 注入 /DVer<Mod>=x.y.z）
; 2026-11-07 负重批退役：BackpackExpand/CabinetSize/CabinetBurden 三 mod 并入 CabinetEverywhere（背包/柜子高度+负重），不再随安装器分发
#ifndef VerFridgeChill
#define VerFridgeChill "1.7.0"
#endif
#ifndef VerQuickAction
#define VerQuickAction "1.7.0"
#endif
#ifndef VerCabinetEverywhere
#define VerCabinetEverywhere "1.7.0"
#endif
#ifndef VerCodexHint
#define VerCodexHint "1.0.0"
#endif
#ifndef VerCraftQueue
#define VerCraftQueue "1.0.0"
#endif
#ifndef VerUnlockHub
#define VerUnlockHub "1.8.0"
#endif
#ifndef VerRobotSpeed
#define VerRobotSpeed "1.7.0"
#endif
#ifndef VerModCenter
#define VerModCenter "1.7.0"
#endif
#ifndef VerEndlessGuard
#define VerEndlessGuard "1.7.0"
#endif
#ifndef VerPlanPick
#define VerPlanPick "1.7.0"
#endif
#ifndef VerPreDisasterSpeed
#define VerPreDisasterSpeed "1.7.0"
#endif
#ifndef VerSaveMgr
#define VerSaveMgr "1.0.2"
#endif
#ifndef VerRedAlertTowers
#define VerRedAlertTowers "1.2.0"
#endif
#ifndef VerDailySurprise
#define VerDailySurprise "1.1.0"
#endif
#ifndef VerTrapPickup
#define VerTrapPickup "1.0.0"
#endif
#ifndef VerPreDisasterLoot
#define VerPreDisasterLoot "1.0.0"
#endif
; 作者署名/防盗引流（2026-10-14）：每页底部署名条（TNewStaticText）+ 欢迎页二维码名片，均点击直达作者抖音主页
#define DouyinUrl "https://v.douyin.com/z99n5ZQfkyw/"

[Setup]
AppId={{7B1E6A54-C93E-4F0A-9D62-7C4E2F5A8D10}
AppName={#MyAppName}
AppVersion={#MyAppVer}
AppPublisher=Night（抖音号 166660371）· 免费分享，谨防盗版收费
AppPublisherURL={#DouyinUrl}
DefaultDirName={code:GetGameDir}
AppendDefaultDirName=no
UsePreviousAppDir=no
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
; Inno 7 默认自动跳过欢迎页 → 显式保留（欢迎页要展示抖音名片）
DisableWelcomePage=no
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
OutputDir={#RelRoot}
OutputBaseFilename=生存日志MOD安装器_v{#MyAppVer}
UninstallDisplayName={#MyAppName}（卸载/修复）
Uninstallable=yes

[Languages]
Name: "chs"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Types]
; recommended 必须排第一：Inno 默认选中 [Types] 首项。
; "推荐安装"只含默认开的组件（保鲜 + 储物系统 + 吃/交互/维护提速 + 机器人提速），家具功能/娱乐锻炼默认不勾；
; 下拉可切"全部安装"一键全勾。custom 实测会镜像前一个所选类型，不能用作默认不勾的载体。
Name: "recommended"; Description: "推荐安装（保鲜增强 + 更好的储物系统（直达/视图/筛选/高度/负重） + 图鉴解锁方案 + 制作队列 + 喜从天降 + 一键拾取 + 吃/交互/维护提速 + 机器人提速 + 红警防线）"
Name: "full"; Description: "全部安装（基座 + 全部 MOD）"
Name: "custom"; Description: "自选安装"; Flags: iscustom

[Components]
Name: "base"; Description: "MOD 框架基座（必装，不装它任何 MOD 都不生效）"; Types: recommended full custom
Name: "mod_chill"; Description: "冰箱保鲜：保鲜5倍→10倍"; Types: recommended full custom
Name: "mod_cabaccess"; Description: "更好的储物系统（直达+智能视图+筛选+高度+负重）：储物柜/橱柜/金属柜进工作台/无人机交易/烹饪等界面，制作自动取料；按界面场景视图（食物/材料）自动收窄页签，或下拉按标签筛选柜子页签；背包/柜子高度逐包可调（宽恒12）；背包负重按公斤可调 + 柜子负重解放（原「柜子标签筛选」「背包扩容」「柜子容量」「柜子负重解放」四 mod 已先后并入本组件）"; Types: recommended full custom
Name: "mod_codex"; Description: "图鉴解锁方案：生存图鉴未解锁条目直接列出具体获取途径（哪家超市哪个货架有售、哪张地图能捡、种什么收什么、哪种陷阱捕什么），数据启动时从游戏配置运行时推导，游戏加新物品自动跟随；只读增强不改存档"; Types: recommended full custom
Name: "mod_craftqueue"; Description: "制作队列：工作台制作入队即锁料进抽屉，关界面后台串行制作，成品自动入工作台抽屉（满则掉落地面），精力不足自动挂起；前台官方制作被预占时拦截防白干"; Types: recommended full custom
Name: "mod_unlockhub"; Description: "解锁中心：角色专属内容全解锁（藤蔓种子/防御配方/规划/花瓶）+ 交易解锁（无人机货架买完即刷新上架）；关闭即还原官方门槛"; Types: recommended full custom
Name: "mod_robotspeed"; Description: "机器人提速：修理/整理/种植机器人不再比手动慢（动作对齐手速+移速/充电/续航翻倍+三台货舱扩容；不含插槽与模块）"; Types: recommended full custom
Name: "mod_quick"; Description: "动作提速：按游戏官方分类统一提速，周期结算收益的动作自动保护"; Types: recommended full custom
Name: "mod_quick\qa_item"; Description: "物品使用：吃/喝/品尝/吞咽/药品 → 0.5秒（约2750条）"; Types: recommended full custom
Name: "mod_quick\qa_misc"; Description: "杂项交互：搜查/撬锁/翻找/开关电器/拾取/家务 → 0.5秒（约135条）"; Types: recommended full custom
Name: "mod_quick\qa_maint"; Description: "房屋维护：布置/安装/移动/拆除陷阱、安装家具 → 0.5秒（约78条）"; Types: recommended full custom
Name: "mod_quick\qa_furn"; Description: "家具功能：拆封包裹/种植/烹饪/升级大门/改装 → 0.5秒（约900条）"; Types: recommended full custom
Name: "mod_quick\qa_fun"; Description: "娱乐锻炼：看书/听音乐/按摩/运动/洗澡/空调吹风 → 0.5秒（约173条）"; Types: recommended full custom
Name: "mod_center"; Description: "MOD 管理中心：主菜单与游戏内 ESC 菜单各加入口，面板集中开关/调参本套件各 MOD（含第三方 MOD 通用页与重启级禁用），替代逐个手改 cfg 文件"; Types: recommended full custom
Name: "mod_endless"; Description: "无尽守卫（囤鼠桃园）：无尽模式新沦陷全拦+已沦陷交易点/探险图读档复活+倒计时清空，另加 11 条后期拾遗规划（超市/医院/学校，D100 起）防野外资源枯竭"; Types: recommended full custom
Name: "mod_planpick"; Description: "自选规划：生存规划三选一页加「自选规划」入口，全部规划可搜可买（非今日候选默认两倍价可调），告别等不到想要的三张"; Types: recommended full custom
Name: "mod_predisaster"; Description: "灾前加速：把官方灾后五键倍速条（暂停/慢速/原速/二倍/三倍）搬到灾前，按钮+快捷键(~1234)变速，走游戏自带换档通道"; Types: recommended full custom
Name: "mod_savemgr"; Description: "存档管理：每日结算自动存档（间隔可设）+局内暂停菜单立即存档；存档点与官方存档同列同名，读取即回档成新档（原档不动），崩溃/强退不丢进度"; Types: recommended full custom
Name: "mod_redalert"; Description: "红警防线：磁暴线圈（闪电链 + 全场联动增伤）与光棱塔（5 格内接力支援 + 扩散伤害），防线 Lv4 解锁；无尽守卫 v1.9.0 的磁暴线圈/光棱塔已迁入本 MOD"; Types: recommended full custom
Name: "mod_surprise"; Description: "喜从天降：每个游戏日睡醒随机降临一个天降事件（好运/平淡/霉运三轴掷骰，45 个事件），难度五档一键切换；高阶奖惩按存档天数解锁"; Types: recommended full custom
Name: "mod_trappickup"; Description: "陷阱一键拾取：「家中陷阱」栏加一个图标按钮，点一下角色自动走遍各楼层有猎物的陷阱并收取"; Types: recommended full custom
Name: "mod_predloot"; Description: "灾前一键拾取：灾前逛商店时一键把地上和所有容器里的免费物品收进背包，放不下的进购物车，再放不下的掉在脚下"; Types: recommended full custom

[InstallDelete]
; 安装前预清理：先移除本项目全部插件（无论本次是否勾选），再安装所选组件——
; 保证最终落地状态与勾选严格一致（解决"取消勾选不移除"）。只删本项目的固定文件名：
; 不碰第三方插件、不碰游戏原生文件、不碰玩家 cfg（未再勾选的 mod 只留 1 个惰性 cfg；
; 唯一例外=旧柜子标签筛选 cfg——该 mod 已并入储藏柜直达，cfg 永久失效，见下）。
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.BackpackExpand.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.CabinetExpand.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.CabinetSize.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.FridgeExpand.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.FridgeChill.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.QuickAction.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.CabinetEverywhere.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.CodexHint.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.CraftQueue.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.CabinetBurden.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.UnlockHub.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.RoleUnlock.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.RobotSpeed.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.ModCenter.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.EndlessGuard.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.PlanPick.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.PreDisasterSpeed.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.CabinetTagFilter.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.SaveMgr.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.RedAlertTowers.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.DailySurprise.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.TrapPickup.dll"
Type: files; Name: "{app}\BepInEx\plugins\SurvivalLog.PreDisasterLoot.dll"
; v1 旧清理器 MCCleaner.dll —— T16 单 dll 化后的**升级清理**：旧件必须移除，否则会与
; ModCenter.dll 内的 CleanupRunner 重复执行（改名/排序各跑两遍）；取消勾选 mod_center 时也一并移除
; （patchers 目录本身保留，不碰第三方 patcher）
Type: files; Name: "{app}\BepInEx\patchers\MCCleaner.dll"
; T16 引导壳 MCShell.dll（永久冻结，1.0.0 仅属性占位）：升级时先删旧再覆盖；
; 只有壳接口签名变更才需要随安装器更新（壳本身不参与游戏内更新）
Type: files; Name: "{app}\BepInEx\patchers\MCShell.dll"
; T16 自更新预置/卸载墓碑（BepInEx\ModCenter 运行期记录）：安装器升级即替换本体，
; 旧预置/墓碑必须作废（否则下次启动壳会按旧意图替换/删除刚装的新版）
Type: files; Name: "{app}\BepInEx\ModCenter\selfupdate.flag"
Type: files; Name: "{app}\BepInEx\ModCenter\uninstalled.flag"
Type: files; Name: "{app}\BepInEx\config\quickaction.boot.ini"
; 旧独立筛选 mod 的 cfg（合并后插件已不存在，此 cfg 永久失效——清掉防误导；
; 其开关由储藏柜直达 cfg 的 [Filter] Enable 接管，默认 true=筛选重新开启）
Type: files; Name: "{app}\BepInEx\config\com.local.survivallog.cabinettagfilter.cfg"
; 2026-11-07 负重批退役三 mod 的 cfg（同上口径：插件已不存在，cfg 永久失效清掉防误导；
; 高度/负重全部由更好的储物系统 cfg 的 [Rail]/[Burden] 区接管——老数值不自动迁移，面板重设即可）
Type: files; Name: "{app}\BepInEx\config\com.local.survivallog.backpackexpand.cfg"
Type: files; Name: "{app}\BepInEx\config\com.local.survivallog.cabinetsize.cfg"
Type: files; Name: "{app}\BepInEx\config\com.local.survivallog.cabinetburden.cfg"
Type: files; Name: "{app}\MOD说明\背包扩容.md"
Type: files; Name: "{app}\MOD说明\柜子扩容.md"
Type: files; Name: "{app}\MOD说明\柜子容量.md"
Type: files; Name: "{app}\MOD说明\冰箱扩容.md"
Type: files; Name: "{app}\MOD说明\冰箱保鲜.md"
Type: files; Name: "{app}\MOD说明\动作提速.md"
Type: files; Name: "{app}\MOD说明\储藏柜直达.md"
Type: files; Name: "{app}\MOD说明\柜子负重解放.md"
Type: files; Name: "{app}\MOD说明\解锁中心.md"
Type: files; Name: "{app}\MOD说明\角色专属解锁.md"
Type: files; Name: "{app}\BepInEx\config\com.local.survivallog.roleunlock.cfg"
Type: files; Name: "{app}\MOD说明\机器人提速.md"
Type: files; Name: "{app}\MOD说明\MOD管理中心.md"
Type: files; Name: "{app}\MOD说明\无尽守卫.md"
Type: files; Name: "{app}\MOD说明\自选规划.md"
Type: files; Name: "{app}\MOD说明\灾前加速.md"
Type: files; Name: "{app}\MOD说明\柜子标签筛选.md"
Type: files; Name: "{app}\MOD说明\红警防线.md"
Type: files; Name: "{app}\MOD说明\喜从天降.md"
Type: files; Name: "{app}\MOD说明\陷阱一键拾取.md"
Type: files; Name: "{app}\MOD说明\灾前一键拾取.md"
Type: dirifempty; Name: "{app}\MOD说明"

[Files]
; ---- 基座（必装）----
Components: base; Source: "{#RelRoot}\SurvivalLog.Base_v{#SuiteVer}\winhttp.dll"; DestDir: "{app}"; Flags: ignoreversion
Components: base; Source: "{#RelRoot}\SurvivalLog.Base_v{#SuiteVer}\doorstop_config.ini"; DestDir: "{app}"; Flags: ignoreversion
Components: base; Source: "{#RelRoot}\SurvivalLog.Base_v{#SuiteVer}\.doorstop_version"; DestDir: "{app}"; Flags: ignoreversion
Components: base; Source: "{#RelRoot}\SurvivalLog.Base_v{#SuiteVer}\dotnet\*"; DestDir: "{app}\dotnet"; Flags: ignoreversion recursesubdirs createallsubdirs
Components: base; Source: "{#RelRoot}\SurvivalLog.Base_v{#SuiteVer}\BepInEx\core\*"; DestDir: "{app}\BepInEx\core"; Flags: ignoreversion recursesubdirs createallsubdirs
; unity-libs：BepInEx 首启生成 interop 所需的未裁剪 Unity 基础库。官方默认从 unity.bepinex.dev
; 联网下载 {VERSION}.zip，境外源境内常失败 → mod 静默不生效；预置后命中 BepInEx.cfg
; UnityBaseLibrariesSource 的"同名 zip 本地优先"逻辑，首启全程离线（游戏大版本升级换
; Unity 版本时才会重新联网拉新版库）
Components: base; Source: "{#RelRoot}\SurvivalLog.Base_v{#SuiteVer}\BepInEx\unity-libs\*"; DestDir: "{app}\BepInEx\unity-libs"; Flags: ignoreversion recursesubdirs createallsubdirs
; cfg 不覆盖玩家已有配置（重装/换组件时保留调好的数值）
Components: base; Source: "{#RelRoot}\SurvivalLog.Base_v{#SuiteVer}\BepInEx\config\BepInEx.cfg"; DestDir: "{app}\BepInEx\config"; Flags: onlyifdoesntexist
; ---- 背包扩容/柜子扩容/柜子容量/柜子负重解放：2026-11-07 负重批退役，功能并入下方更好的储物系统；
;      此处只保留升级清理（InstallDelete 区的旧 dll/说明文件） ----
; ---- 冰箱保鲜 ----
Components: mod_chill; Source: "{#RelRoot}\SurvivalLog.FridgeChill_v{#VerFridgeChill}\BepInEx\plugins\SurvivalLog.FridgeChill.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_chill; Source: "{#RelRoot}\SurvivalLog.FridgeChill_v{#VerFridgeChill}\BepInEx\config\com.local.survivallog.fridgechill.cfg"; DestDir: "{app}\BepInEx\config"; Flags: onlyifdoesntexist
Components: mod_chill; Source: "{#RelRoot}\SurvivalLog.FridgeChill_v{#VerFridgeChill}\README.md"; DestDir: "{app}\MOD说明"; DestName: "冰箱保鲜.md"; Flags: ignoreversion
; ---- 储藏柜直达（更好的储物系统：2026-11-07 起含高度修改与负重调整） ----
Components: mod_cabaccess; Source: "{#RelRoot}\SurvivalLog.CabinetEverywhere_v{#VerCabinetEverywhere}\BepInEx\plugins\SurvivalLog.CabinetEverywhere.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_cabaccess; Source: "{#RelRoot}\SurvivalLog.CabinetEverywhere_v{#VerCabinetEverywhere}\BepInEx\config\com.local.survivallog.cabineteverywhere.cfg"; DestDir: "{app}\BepInEx\config"; Flags: onlyifdoesntexist
Components: mod_cabaccess; Source: "{#RelRoot}\SurvivalLog.CabinetEverywhere_v{#VerCabinetEverywhere}\README.md"; DestDir: "{app}\MOD说明"; DestName: "储藏柜直达.md"; Flags: ignoreversion
; ---- 图鉴解锁方案 ----
Components: mod_codex; Source: "{#RelRoot}\SurvivalLog.CodexHint_v{#VerCodexHint}\BepInEx\plugins\SurvivalLog.CodexHint.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_codex; Source: "{#RelRoot}\SurvivalLog.CodexHint_v{#VerCodexHint}\BepInEx\config\com.local.survivallog.codexhint.cfg"; DestDir: "{app}\BepInEx\config"; Flags: onlyifdoesntexist
Components: mod_codex; Source: "{#RelRoot}\SurvivalLog.CodexHint_v{#VerCodexHint}\README.md"; DestDir: "{app}\MOD说明"; DestName: "图鉴解锁方案.md"; Flags: ignoreversion
; ---- 制作队列 ----
Components: mod_craftqueue; Source: "{#RelRoot}\SurvivalLog.CraftQueue_v{#VerCraftQueue}\BepInEx\plugins\SurvivalLog.CraftQueue.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_craftqueue; Source: "{#RelRoot}\SurvivalLog.CraftQueue_v{#VerCraftQueue}\BepInEx\config\com.local.survivallog.craftqueue.cfg"; DestDir: "{app}\BepInEx\config"; Flags: onlyifdoesntexist
Components: mod_craftqueue; Source: "{#RelRoot}\SurvivalLog.CraftQueue_v{#VerCraftQueue}\README.md"; DestDir: "{app}\MOD说明"; DestName: "制作队列.md"; Flags: ignoreversion
; ---- 解锁中心（原角色专属解锁，v1.8.0 更名）----
Components: mod_unlockhub; Source: "{#RelRoot}\SurvivalLog.UnlockHub_v{#VerUnlockHub}\BepInEx\plugins\SurvivalLog.UnlockHub.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_unlockhub; Source: "{#RelRoot}\SurvivalLog.UnlockHub_v{#VerUnlockHub}\BepInEx\config\com.local.survivallog.unlockhub.cfg"; DestDir: "{app}\BepInEx\config"; Flags: onlyifdoesntexist
Components: mod_unlockhub; Source: "{#RelRoot}\SurvivalLog.UnlockHub_v{#VerUnlockHub}\README.md"; DestDir: "{app}\MOD说明"; DestName: "解锁中心.md"; Flags: ignoreversion
; ---- 机器人提速（cfg 不预置：首跑按代码默认生成完整中文注释配置） ----
Components: mod_robotspeed; Source: "{#RelRoot}\SurvivalLog.RobotSpeed_v{#VerRobotSpeed}\BepInEx\plugins\SurvivalLog.RobotSpeed.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_robotspeed; Source: "{#RelRoot}\SurvivalLog.RobotSpeed_v{#VerRobotSpeed}\README.md"; DestDir: "{app}\MOD说明"; DestName: "机器人提速.md"; Flags: ignoreversion
; ---- 动作提速 ----
Components: mod_quick; Source: "{#RelRoot}\SurvivalLog.QuickAction_v{#VerQuickAction}\BepInEx\plugins\SurvivalLog.QuickAction.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_quick; Source: "{#RelRoot}\SurvivalLog.QuickAction_v{#VerQuickAction}\BepInEx\config\com.local.survivallog.quickaction.cfg"; DestDir: "{app}\BepInEx\config"; Flags: onlyifdoesntexist
Components: mod_quick; Source: "{#RelRoot}\SurvivalLog.QuickAction_v{#VerQuickAction}\README.md"; DestDir: "{app}\MOD说明"; DestName: "动作提速.md"; Flags: ignoreversion
; ---- MOD 管理中心（cfg 不预置：首跑按代码默认生成） ----
Components: mod_center; Source: "{#RelRoot}\SurvivalLog.ModCenter_v{#VerModCenter}\BepInEx\plugins\SurvivalLog.ModCenter.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
; v2/T16 生命周期引导壳：基座级永久冻结组件（壳内无清理逻辑；清理逻辑在 ModCenter.dll 内，
; 游戏内更新 ModCenter 即更新清理逻辑）。安装器只在壳接口签名变更时需要更新它。
Components: mod_center; Source: "{#RelRoot}\SurvivalLog.ModCenter_v{#VerModCenter}\BepInEx\patchers\MCShell.dll"; DestDir: "{app}\BepInEx\patchers"; Flags: ignoreversion
Components: mod_center; Source: "{#RelRoot}\SurvivalLog.ModCenter_v{#VerModCenter}\README.md"; DestDir: "{app}\MOD说明"; DestName: "MOD管理中心.md"; Flags: ignoreversion
; ---- 无尽守卫（cfg 不预置：首跑按代码默认生成） ----
Components: mod_endless; Source: "{#RelRoot}\SurvivalLog.EndlessGuard_v{#VerEndlessGuard}\BepInEx\plugins\SurvivalLog.EndlessGuard.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_endless; Source: "{#RelRoot}\SurvivalLog.EndlessGuard_v{#VerEndlessGuard}\README.md"; DestDir: "{app}\MOD说明"; DestName: "无尽守卫.md"; Flags: ignoreversion
; ---- 自选规划（cfg 不预置：首跑按代码默认生成） ----
Components: mod_planpick; Source: "{#RelRoot}\SurvivalLog.PlanPick_v{#VerPlanPick}\BepInEx\plugins\SurvivalLog.PlanPick.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_planpick; Source: "{#RelRoot}\SurvivalLog.PlanPick_v{#VerPlanPick}\README.md"; DestDir: "{app}\MOD说明"; DestName: "自选规划.md"; Flags: ignoreversion
; ---- 灾前加速（cfg 不预置：首跑按代码默认生成） ----
Components: mod_predisaster; Source: "{#RelRoot}\SurvivalLog.PreDisasterSpeed_v{#VerPreDisasterSpeed}\BepInEx\plugins\SurvivalLog.PreDisasterSpeed.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_predisaster; Source: "{#RelRoot}\SurvivalLog.PreDisasterSpeed_v{#VerPreDisasterSpeed}\README.md"; DestDir: "{app}\MOD说明"; DestName: "灾前加速.md"; Flags: ignoreversion
; ---- 存档管理（cfg 不预置：首跑按代码默认生成；备份数据在 plugins-data，卸载不删） ----
Components: mod_savemgr; Source: "{#RelRoot}\SurvivalLog.SaveMgr_v{#VerSaveMgr}\BepInEx\plugins\SurvivalLog.SaveMgr.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_savemgr; Source: "{#RelRoot}\SurvivalLog.SaveMgr_v{#VerSaveMgr}\README.md"; DestDir: "{app}\MOD说明"; DestName: "存档管理.md"; Flags: ignoreversion
; ---- 红警防线（cfg 不预置：首跑按代码默认生成） ----
Components: mod_redalert; Source: "{#RelRoot}\SurvivalLog.RedAlertTowers_v{#VerRedAlertTowers}\BepInEx\plugins\SurvivalLog.RedAlertTowers.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_redalert; Source: "{#RelRoot}\SurvivalLog.RedAlertTowers_v{#VerRedAlertTowers}\README.md"; DestDir: "{app}\MOD说明"; DestName: "红警防线.md"; Flags: ignoreversion
; ---- 喜从天降（cfg 不预置：首跑按代码默认生成） ----
Components: mod_surprise; Source: "{#RelRoot}\SurvivalLog.DailySurprise_v{#VerDailySurprise}\BepInEx\plugins\SurvivalLog.DailySurprise.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_surprise; Source: "{#RelRoot}\SurvivalLog.DailySurprise_v{#VerDailySurprise}\README.md"; DestDir: "{app}\MOD说明"; DestName: "喜从天降.md"; Flags: ignoreversion
; ---- 陷阱一键拾取（cfg 不预置：首跑按代码默认生成） ----
Components: mod_trappickup; Source: "{#RelRoot}\SurvivalLog.TrapPickup_v{#VerTrapPickup}\BepInEx\plugins\SurvivalLog.TrapPickup.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_trappickup; Source: "{#RelRoot}\SurvivalLog.TrapPickup_v{#VerTrapPickup}\README.md"; DestDir: "{app}\MOD说明"; DestName: "陷阱一键拾取.md"; Flags: ignoreversion
; ---- 灾前一键拾取（cfg 不预置：首跑按代码默认生成） ----
Components: mod_predloot; Source: "{#RelRoot}\SurvivalLog.PreDisasterLoot_v{#VerPreDisasterLoot}\BepInEx\plugins\SurvivalLog.PreDisasterLoot.dll"; DestDir: "{app}\BepInEx\plugins"; Flags: ignoreversion
Components: mod_predloot; Source: "{#RelRoot}\SurvivalLog.PreDisasterLoot_v{#VerPreDisasterLoot}\README.md"; DestDir: "{app}\MOD说明"; DestName: "灾前一键拾取.md"; Flags: ignoreversion

; 抖音名片（仅向导期署名展示用，dontcopy 不落地安装目录）
Source: "assets\douyin_night_card.bmp"; DestDir: "{tmp}"; Flags: dontcopy
; QuickAction cfg 按勾选直写脚本（仅安装期 ApplyQuickActionCfg 提取用，不落地安装目录）
Source: "fix_quickaction_cfg.ps1"; DestDir: "{tmp}"; Flags: dontcopy

[Run]
Filename: "steam://rungameid/4164790"; Description: "通过 Steam 启动游戏"; Flags: postinstall shellexec skipifsilent unchecked

[Code]
const
  GameAppId = '4164790';
  GameDirSuffix = 'steamapps\common\Survival Log';
  AuthorDouyinUrl = '{#DouyinUrl}';

var
  SigWelcome: TNewStaticText;
  SigInner: TNewStaticText;
  SigFinish: TNewStaticText;
  DouyinCardHost: TPanel;
  DouyinCard: TBitmapImage;

// 点击打开作者抖音主页（署名条与二维码名片共用）
procedure OpenDouyinPage(Sender: TObject);
var
  ErrorCode: Integer;
begin
  ShellExec('open', AuthorDouyinUrl, '', '', SW_SHOWNORMAL, ewNoWait, ErrorCode);
end;

// 每页底部署名条：TNewStaticText（窗口控件）。不能用 TLabel——
// 2026-10-14 渲染对照实测：Inno7 皮肤绘制会盖住 TLabel（图形控件），TNewStaticText 正常显示可点击。
function PutSignature(host: TNewNotebookPage): TNewStaticText;
begin
  Result := TNewStaticText.Create(host);
  Result.Parent := host;
  Result.Caption := 'MOD免费分享·请支持正版 | 作者 Night · 抖音号 166660371（点击打开主页）';
  Result.Color := clWhite;
  Result.Font.Color := clNavy;
  Result.Font.Size := 9;
  Result.Alignment := taCenter;
  Result.Cursor := crHand;
  Result.OnClick := @OpenDouyinPage;
  Result.SetBounds(ScaleX(12), host.Height - ScaleY(34), host.Width - ScaleX(24), ScaleY(22));
end;

// 每个向导界面常驻底部署名条（欢迎页/内页=目录与组件与安装中/完成页三个宿主）+
// 欢迎页右下角抖音二维码名片（裸 TBitmapImage，实测可显示可点击）。
// 仅创建控件、无交互弹窗，/VERYSILENT 静默安装同样安全。
procedure InitializeWizard();
begin
  // 组件页列表本来顶到页底，压低 34 让署名条零遮挡（其余页面底部本来就空）
  try
    WizardForm.ComponentsList.Height := WizardForm.ComponentsList.Height - ScaleY(34);
  except
  end;

  SigWelcome := PutSignature(WizardForm.WelcomePage);
  SigInner := PutSignature(WizardForm.InnerPage);
  SigFinish := PutSignature(WizardForm.FinishedPage);

  ExtractTemporaryFile('douyin_night_card.bmp');
  // 二维码名片必须用 TPanel（窗口控件）包着 TBitmapImage：欢迎页正文标签 WelcomeLabel2
  // 是不透明窗口控件，矩形一直延伸到页面下部，会把裸图形位图的下半截盖住（10-14 实测）。
  // 面板创建晚于标签 → 窗口层级在上，完整显示；再压低标签高度双保险。
  try
    WizardForm.WelcomeLabel2.Height := WizardForm.WelcomeLabel2.Height - ScaleY(150);
  except
  end;
  DouyinCardHost := TPanel.Create(WizardForm.WelcomePage);
  DouyinCardHost.Parent := WizardForm.WelcomePage;
  DouyinCardHost.SetBounds(WizardForm.WelcomePage.Width - ScaleX(180),
    WizardForm.WelcomePage.Height - ScaleY(283),
    ScaleX(164), ScaleY(243));
  DouyinCard := TBitmapImage.Create(DouyinCardHost);
  DouyinCard.Parent := DouyinCardHost;
  DouyinCard.Bitmap.LoadFromFile(ExpandConstant('{tmp}\douyin_night_card.bmp'));
  DouyinCard.Stretch := True;
  DouyinCard.SetBounds(ScaleX(2), ScaleY(2), ScaleX(160), ScaleY(239));
  DouyinCard.Cursor := crHand;
  DouyinCard.OnClick := @OpenDouyinPage;

  // 几何自证（仅 /LOG 运行时落盘，平时零开销）
  Log('WT: innerHost=' + IntToStr(WizardForm.InnerPage.Width) + 'x' + IntToStr(WizardForm.InnerPage.Height) +
      ' welcomeHost=' + IntToStr(WizardForm.WelcomePage.Width) + 'x' + IntToStr(WizardForm.WelcomePage.Height) +
      ' finishHost=' + IntToStr(WizardForm.FinishedPage.Width) + 'x' + IntToStr(WizardForm.FinishedPage.Height) +
      ' sigInner.T=' + IntToStr(SigInner.Top) + ' H=' + IntToStr(SigInner.Height) +
      ' card L=' + IntToStr(DouyinCard.Left) + ' T=' + IntToStr(DouyinCard.Top) +
      ' W=' + IntToStr(DouyinCard.Width) + ' H=' + IntToStr(DouyinCard.Height) +
      ' compList bottom=' + IntToStr(WizardForm.ComponentsList.Top + WizardForm.ComponentsList.Height));
end;


// 游戏进程检测：dll 被占用时预清理会静默失败，必须在动手前拦下。
// 精确匹配：只有当运行中的 SurvivalLog.exe 的路径位于本次安装目标目录下才拦截
// （沙箱/其他目录的测试安装不受干扰）。
function IsGameRunningAt(const appDir: string): Boolean;
var
  ResultCode: Integer;
  tmpFile: string;
  lines: TArrayOfString;
  i: Integer;
begin
  Result := False;
  tmpFile := ExpandConstant('{tmp}') + '\slproc.txt';
  Exec(ExpandConstant('{cmd}'),
    '/C powershell -NoProfile -Command "(Get-Process SurvivalLog -ErrorAction SilentlyContinue).Path" > "' + tmpFile + '"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if FileExists(tmpFile) and LoadStringsFromFile(tmpFile, lines) then
    for i := 0 to GetArrayLength(lines) - 1 do
      if (lines[i] <> '') and (Pos(Uppercase(appDir), Uppercase(lines[i])) = 1) then
      begin
        Result := True;
        exit;
      end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if IsGameRunningAt(ExpandConstant('{app}')) then
    Result := '检测到游戏正在运行（SurvivalLog.exe）。' + #13#10 +
              '请先完全退出游戏（含后台进程），再重新运行安装程序，' + #13#10 +
              '否则插件文件被占用无法替换。';
end;

// 目录里存在游戏 exe 才算命中
function TryDir(dir: string): string;
begin
  Result := '';
  if dir <> '' then
    if FileExists(AddBackslash(dir) + 'SurvivalLog.exe') then
      Result := dir;
end;

// 自动探测 Steam 游戏目录：HKCU SteamPath → libraryfolders.vdf 逐库找 appmanifest
function GetGameDir(Param: string): string;
var
  steam, vdf, lib, s: string;
  lines: TArrayOfString;
  i, j: integer;
begin
  Result := '';
  steam := '';
  RegQueryStringValue(HKEY_CURRENT_USER, 'Software\Valve\Steam', 'SteamPath', steam);
  if steam = '' then
    RegQueryStringValue(HKEY_LOCAL_MACHINE, 'SOFTWARE\WOW6432Node\Valve\Steam', 'InstallPath', steam);
  if steam <> '' then
  begin
    StringChangeEx(steam, '/', '\', True);
    Result := TryDir(AddBackslash(steam) + GameDirSuffix);
    if Result <> '' then exit;
    vdf := AddBackslash(steam) + 'steamapps\libraryfolders.vdf';
    if LoadStringsFromFile(vdf, lines) then
      for i := 0 to GetArrayLength(lines) - 1 do
      begin
        s := lines[i];
        j := Pos('"path"', s);
        if j > 0 then
        begin
          Delete(s, 1, j + 5);
          j := Pos('"', s);
          if j > 0 then
          begin
            Delete(s, 1, j);
            j := Pos('"', s);
            if j > 0 then
            begin
              lib := Copy(s, 1, j - 1);
              StringChangeEx(lib, '\\', '\', True);
              Result := TryDir(AddBackslash(lib) + GameDirSuffix);
              if Result <> '' then exit;
            end;
          end;
        end;
      end;
  end;
  // 探测失败：给一个经典默认路径，目录页会提示玩家自行浏览
  Result := 'C:\Program Files (x86)\Steam\steamapps\common\Survival Log';
end;

// 组件勾选 → 参数值（勾=500ms，不勾=0）
function CompMs(const comp: string): string;
begin
  if WizardIsComponentSelected(comp) then Result := '500' else Result := '0';
end;

// 按勾选直写 QuickAction cfg 五个分类键（v1.3.2 起替代 quickaction.boot.ini 引导）。
// 旧机制的值只作 Bind 默认值，被玩家 cfg 已固化的旧值压住——"取消勾选"永不生效
// （新玩家落地预置全 500 cfg、老玩家首跑已固化 500，两条路全中）。改为安装完成时
// 用 PowerShell 把五键值直写 cfg：勾=500/不勾=0，其余内容（Overrides/注释）原样保留。
// 用 PowerShell 是因为 Inno 原生 LoadStrings/SaveStrings 处理无 BOM UTF-8 中文 cfg
// 会按 ANSI 误读导致字节损坏；ps1 统一 .NET UTF-8 无 BOM 读写。
procedure ApplyQuickActionCfg();
var
  rc: Integer;
  ps1, cfg: string;
begin
  if not WizardIsComponentSelected('mod_quick') then exit;
  try
    ExtractTemporaryFile('fix_quickaction_cfg.ps1');
    ps1 := ExpandConstant('{tmp}\fix_quickaction_cfg.ps1');
    cfg := ExpandConstant('{app}\BepInEx\config\com.local.survivallog.quickaction.cfg');
    if Exec(ExpandConstant('{cmd}'),
        '/C powershell -NoProfile -ExecutionPolicy Bypass -File "' + ps1 + '"' +
        ' -CfgPath "' + cfg + '"' +
        ' -ItemMs '  + CompMs('mod_quick\qa_item')  +
        ' -FurnMs '  + CompMs('mod_quick\qa_furn')  +
        ' -MaintMs ' + CompMs('mod_quick\qa_maint') +
        ' -MiscMs '  + CompMs('mod_quick\qa_misc')  +
        ' -FunMs '   + CompMs('mod_quick\qa_fun'),
        '', SW_HIDE, ewWaitUntilTerminated, rc) and (rc = 0) then
      Log('QA cfg 五键已按勾选直写')
    else
      Log('QA cfg 直写未成功（exit=' + IntToStr(rc) + '），cfg 保持原值/预置 500');
  except
    Log('QA cfg 直写异常: ' + GetExceptionMessage);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    ApplyQuickActionCfg();
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  // 静默安装（/VERYSILENT、/SILENT）时跳过一切交互校验，否则弹窗无人应答会挂死
  if WizardSilent() then exit;
  // 目录页：没有游戏 exe 时二次确认，防止装错地方
  if CurPageID = wpSelectDir then
  begin
    if not FileExists(AddBackslash(WizardDirValue()) + 'SurvivalLog.exe') then
      Result := MsgBox(
        '这个目录里没有找到 SurvivalLog.exe。' + #13#10 +
        '正确位置一般是 Steam\steamapps\common\Survival Log' + #13#10#13#10 +
        '仍要安装到这个目录吗？', mbConfirmation, MB_OKCANCEL) = IDOK;
  end;
  // 组件页：基座之外至少选一个 MOD
  if CurPageID = wpSelectComponents then
    if not WizardIsComponentSelected('base') then
    begin
      MsgBox('MOD 框架基座是所有 MOD 的运行前提，必须勾选。', mbError, MB_OK);
      Result := False;
      exit;
    end;
  begin
    if not (WizardIsComponentSelected('mod_chill') or
            WizardIsComponentSelected('mod_cabaccess') or
            WizardIsComponentSelected('mod_unlockhub') or
            WizardIsComponentSelected('mod_quick') or
            WizardIsComponentSelected('mod_robotspeed') or
            WizardIsComponentSelected('mod_center') or
            WizardIsComponentSelected('mod_endless') or
            WizardIsComponentSelected('mod_planpick') or
            WizardIsComponentSelected('mod_predisaster') or
            WizardIsComponentSelected('mod_savemgr') or
            WizardIsComponentSelected('mod_redalert') or
            WizardIsComponentSelected('mod_surprise') or
            WizardIsComponentSelected('mod_trappickup') or
            WizardIsComponentSelected('mod_predloot')) then
    begin
      MsgBox('基座之外至少需要选择一个 MOD（也可以全选）。', mbError, MB_OK);
      Result := False;
    end;
  end;
end;
