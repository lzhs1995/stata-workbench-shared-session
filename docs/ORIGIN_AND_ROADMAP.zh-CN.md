# 项目缘起、四代演进脉络与战略演进路线图（2026.04 – 2026.12）

> **在已有 `tmonk/stata-workbench`、`hanlulong/stata-mcp` 和 `Stata All in One (SAiO)` 的情况下，为什么要开发并维护本项目？**
>
> 因为在经济学、社会学与公共政策实证研究中，如果外部 AI 助手在**第二个隐藏的后台进程**里跑 Stata，研究现场就会被一分为二：AI 看不到你刚刚在控制台清洗好的面板 `frames`、全局宏和驻留在内存里的基准回归 `e(b)`；AI 跑偏或 Bootstrap 耗时过久时，你无法在不杀掉几十 GB 数据集的前提下软中断接手；未经把关的自动改稿还可能静默覆盖正在调试的 `.do` 脚本。
>
> **Stata Workbench Shared Session** 从第一天起就只围绕一个核心初衷构建：
> **「VS Code 内的人机实时共享 Session —— 低延迟、无卡死、不篡改原始 `.do` 文件、图表输出与原生 Stata 18 一致。」**

---

## 1. 四代演进工程纪实（2026 年 4 月 – 12 月）

| 演进代际 | 时期 | 核心里程碑与攻克的真实痛点 |
| --- | --- | --- |
| **第一代 · 实证痛点起源与压测排雷** | 2026.04 – 2026.06 | 起源于在 Stata 18 MP 上运行 9,000+ 行纵向面板固定效应与因果中介 `.do` 流水线。先后实测 `hanlulong/stata-mcp`（默认后台黑箱、大样本面板回归遇 300 秒超时断连、实验性终端桥出现 SSE 与日志双流重复交错）和 `tmonk/stata-workbench`（外部 MCP 客户端各自另起独立 stdio Stata 进程、PyStata 日志约 `106 KB` 处缓冲死锁，以及极端负载下**未执行代码却伪造 `ok: true, rc: 0` 的严重桥接失真缺陷**）。2026-05-16 对标学习 RStudio 生态明星项目 **IMNMV/ClaudeR**（同进程共享 `.GlobalEnv`），在本地打通首版可见共享回环桥与多会话注册表原型，发布首个开源提交（`ab95d85`）。 |
| **第二代 · macOS 迁移与防伪守卫加固** | 2026.06 – 2026.09 | 告别手改已装扩展文件的脆弱维护方式，建立可重放源码补丁链、`release/runtime-manifest.json` 与自动化 VSIX 验签门禁（`tools/verify_release.py`）。解决 SMCL 终端乱码，落地三级执行守卫（`execution_guard.js`、`ack ≠ terminal`、`SUPERSEDED` 换代隔离）与 **`perRunCompletionMarkerVerified` 单次运行完成硬证据**（从根源杜绝伪报 `rc: 0`），补齐 macOS 自动化权限（`-1743`）显式诊断（`v0.1.3-rc.7.39-public.2`）。 |
| **第三代 · 全链条实证重跑淬炼与双机收口** | 2026.09 – 2026.10 | 以多章节纵向因果中介全量复现代码及双平台 45 场景物理交互矩阵反向锤炼插件（`rc.7.44 → rc.7.45`）。修复 Stata 输出含红字诊断但 `exit 0` 时误报 HTTP 500 的缺陷、修复 macOS 单脚本命名图形 `r(693)` 冲突，并实现自适应软 `Stop` 恢复预算（实测无损恢复 160 个存储估计结果与 80 张内存图）。 |
| **第四代 · 普通多窗口共管与只写不跑 Diff 治理** | 2026.10 – 2026.12 | 源码级对标 **SAiO**（`ZihaoVistonWang/stata-all-in-one`）与 **IMNMV/ClaudeR**。彻底取消专用 `--user-data-dir` 隔离启动门槛，升级为**日常普通 VS Code 窗口即开即用**（`v0.2.1` 候选版）：默认 `loadStataOnStartup = false` 零许可证空占，支持**至多 2 个独立并行共享窗口**（`~/.stata-workbench/sessions/<sessionId>.json` `0600` / Windows 所有者 ACL + 动态回环端口 + 关窗自动回收后端），落地人类软 `Stop` 锁死 `STOPPED_NO_RETRY`（须显式 `continue`）、**`propose-edit` 原生只读 Diff 审阅**（未保存脏缓冲区自动拒写；`Accept` 只写磁盘绝不偷跑 Stata），并提供面向各命令行 AI agent 的统一入口 `tools/workbench_agent.py`（`0.2.1` 候选版的各宿主实机验收仍待完成）。 |

---

## 2. 「人机实时共享 Session」的 7 项操作化硬承诺

真正的实时共享会话绝不只是给 Stata 套一层 HTTP 接口，`v0.2.1` 的每一层设计都严格兑现以下七条可核验准则：

1. **同进程活内存零落盘连续接力** —— 研究者在编辑器或终端加载清洗的数据集、创建的 `frames`、定义的 `global` 宏/标量/矩阵、刚估完驻留在内存里的 `r()` / `e(b)` / `e(V)` 与命名图形，AI 下一秒直接读取接力；AI 跑出的变量或存储的模型，研究者敲一行命令即刻接着画图或检验，**无需反复通过磁盘 `.dta` 中转重跑**。
2. **全程同屏白盒流式可见** —— AI 提交的每一次运行都实时流式呈现在研究者正在注视的同一个 VS Code `Stata Terminal` 与 `Stata Graphs` 面板中，并在卡片与状态栏明确标示执行主体（如 `running · Claude Code`、`running · Codex`）。
3. **真实物理就绪态（`trueReady`）与 FIFO 单飞队列** —— 每个窗口的 Stata 引擎严格按单队列依次执行，`IDLE / ready` 反映包含日志落盘与图形导出在内的真实物理就绪态，彻底消除万行 `.do` 脚本缓冲区假死。
4. **人类最高控制权：软 `Stop` 保内存快照与 `STOPPED_NO_RETRY`** —— 点击终端 `Stop`（`□`）即可软中断当前运行；对经核验的 agent 运行会在同一 Stata 后端内恢复其运行前检查点（免强杀重读大样本数据），同时将会话锁定为 `STOPPED_NO_RETRY`（`paused`）：**硬性禁止 AI 自动重投**，必须经人类确认后显式 `continue`；极端场景下另有需知情确认的 `Stata: KILL` 兜底清理整棵进程树。
5. **不篡改业务原件与只写不跑 Diff 门禁（`propose-edit`）** —— 运行 `.do` 文件绝不修改用户原始脚本，出图与原生 Stata 18 一致；AI 提议修改 `.do / .ado / .mata` 时弹出 VS Code 原生对比框（`Accept / Reject`），遇到未保存手改草稿自动拒写，且**点击 `Accept` 仅保存文件、绝不自动触发运行**。
6. **日常普通 VS Code 多窗口零配置隔离** —— 打开普通窗口看代码默认不启动 Stata；按需启动至多 2 个完全隔离的共享窗口（独立端口、令牌、私有运行时副本与检查点目录），关闭窗口 A 绝不误伤窗口 B。
7. **跨宿主单次派发与防伪造科研回执** —— 每次运行最多 `1 POST / 0 自动重试`，每次运行留存本地 `receipt/`（请求、精确 `.do` 字节、响应与日志尾部独立完成标记核验），仅物理证据完备时才判定 `PASS_VISIBLE_SHARED_RUN`。

---

## 3. 诚实工程自省与清晰产品边界（不重复造轮子）

- **本项目的独特护城河**：在现有开源 Stata 工具（`tmonk/stata-workbench`、`hanlulong/stata-mcp`、`SAiO + Stata-AI-Skill`）中，本项目是目前**唯一**让 VS Code 内的研究者与外部终端/IDE AI Agent 在**同一个可见活 Stata 内存进程**中轮流协作、且具备软 `Stop` 检查点锁与只写不跑 Diff 把关的架构（将 R 生态广受好评的 `IMNMV/ClaudeR` 同场协作体验带入 Stata）。
- **明确不重复造轮子的领域**：静态 Stata 编辑器语言服务（语法高亮、代码补全、悬停帮助、多级大纲折叠）。`Stata Enhanced` 与 `SAiO` 等 MIT 开源项目已把静态语言层做得非常出色；我们坚持专注打磨「人机实时共享会话内核与可复现科研工作台」，静态语法体验推荐直接搭配成熟的 Stata 语言扩展使用。
- **正优先消除的体验毛刺**：`v0.2.1` 为在不改用户原文件的前提下核验单次完成标记与导出图形清单，在可见 `Stata Terminal` 尾部回显了内部收尾控制行（`__codex_graph_*` / `___CODEX_RUN_DONE_*`）；`v0.2.2` 首要工作即实现控制输出与用户显示投影分层，让可见终端只呈现纯净的研究代码与统计结果，同时保留底层 `receipt` 的完整防伪标记。

---

## 4. 三方源码级共识演进路线图（`v0.2.2 → v0.3 → v1.0`）

经内核实现、独立验证与架构总控三方核查 `v0.2.1` 运行时源码、`mcp-stata 1.26.1`、Stata Python `sfi` 接口及四大参考项目源码后形成的分阶段演进路线：

### `v0.2.2` —— 清爽白盒终端净化与零门槛上手
1. **控制输出显示分层（彻底消除终端内部探针刷屏）** —— 以独立运行元数据标记内部收尾与图形清单控制段，Webview 显示层仅投影纯净的用户/Agent 输出与报错，底层原始 SMCL 日志与 `perRunCompletionMarkerVerified` 防伪核验保持不变。
2. **可折叠 `[Human]` / `[Agent]` 归属卡片与一键 `Copy AI Setup Prompt`** —— 按执行主体分组展示运行卡片（折叠绝不隐藏报错或 `Stop`），并在工具栏提供不含任何私密令牌的一键接入提示词复制按钮。
3. **两级带外中断状态机（`L1/L2`）与快照峰值磁盘准入守卫** —— 固化 `L1` 带外软中断（验证运行前快照范围后锁定 `STOPPED_NO_RETRY`）与 `L2` C 层阻塞超时后由人确认的换代干净重建（先核旧 worker 退出再拉起，严守全局两引擎上限），并在大快照写入前执行双采样磁盘余量准入检查。
4. **配套静态语法扩展官方兼容指南** —— 提供与主流 MIT Stata 语法高亮/大纲扩展无快捷键与命令冲突的推荐配对清单。

### `v0.3` —— 活内存零副作用自省（`sfi`）、统一会话日志、零自启 MCP 转发桥与免 Stata `.dta` 预览
1. **零副作用活内存自省（`workbench_agent.py inspect`）** —— 在持有引擎的串行 Python worker 内直接调用 Stata 官方 **`sfi` 接口**（`Frame`、`Data`、`Macro`、`Scalar`、`Matrix`），分页读取 `frames`、`_N`、变量名/类型/中文标签及当前 `e(cmd)` / `e(N)` / `e(b)` 摘要，**全程不跑污染 `_rc`、`r()`、`e()`、`s()`、活动 frame 或排序顺序的 Stata 命令**（借鉴 `IMNMV/ClaudeR`）。
2. **人机统一时间序会话日志（`workbench_agent.py tail-history`）** —— 建立仅当前用户可读（`0600` / Windows owner DACL）的单写有界事件流 `runs/<sid>/unified-console.jsonl`，支持游标分页与敏感字段脱敏；人手动跑回归报错后无需截屏粘贴，AI 直接读统一历史即可定位修复。
3. **转发进可见窗口的轻量 `workbench-mcp-proxy`（零后台私起 Stata）** —— 为习惯标准 stdio MCP 的客户端提供极薄转发代理：严禁自启后端、冷窗口原子拒绝；双窗口并存或写操作强制显式 `session_id` 防串窗；保留 `STOPPED_NO_RETRY` 语义，图形默认仅返回轻量引用而非撑爆上下文的 Base64 大图（规避 `ClaudeR Issue #29`）。
4. **有界命名检查点（`checkpoint / restore`）** —— 支持在高风险 `merge / reshape / drop` 前按需创建带恢复范围清单与磁盘配额护栏的版本化检查点。
5. **免占 Stata 席位的 `.dta`（117–119 格式）只读表头与分页预览 + Marketplace 上架** —— 独立只读文件 worker 随机读取表头、中文标签、惰性 `strL` 与 `.a–.z` 扩展缺失值（界面明确区分“磁盘 `.dta` 文件”与“可见会话活内存”），不占用宝贵的 Stata 引擎席位，并同步推进 VS Code Marketplace / Open VSX 分发。

### `v1.0` —— 面向顶刊发表的可复现计量科研工作台闭环
1. **整场人机共享分析实录可审阅导出** —— 将包含 `[Human]` 与 `[Agent]` 归属卡片、矢量图表、数据/代码 SHA-256 摘要及停止/缺口标记的完整会话一键导出为独立 HTML、Markdown 或 Jupyter Notebook 研究档案（借鉴 `SAiO`）。
2. **论文手稿统计数值与防伪回执自动对账回写** —— 将 `.docx` / `.tex` 正文与三线表中的系数、标准误、`p` 值阈值及样本量 `N` 锚定至经 `PASS_VISIBLE_SHARED_RUN` 验真的结构化模型回执（`模型 + 方程 + 参数 + 样本 + runId`），以新副本批注或 TeX diff 方式输出审阅意见，拒绝重名小数盲改原稿（借鉴 `IMNMV/ClaudeR` `reconcile.R` / `writeback.R`）。
