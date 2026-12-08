<div align="center">

<img src="media/icon.png" alt="Stata Workbench Shared Session 标志" width="96">

# Stata Workbench Shared Session

**VS Code 扩展：你和 AI agent 轮流使用同一个可见的 Stata 会话，共享数据、宏、scalar、结果和图形。**

[![Public Release Checks](https://github.com/lzhs1995/stata-workbench-shared-session/actions/workflows/release-checks.yml/badge.svg?branch=main)](https://github.com/lzhs1995/stata-workbench-shared-session/actions/workflows/release-checks.yml)
[![Pre-release v0.1.3-rc.7.45](https://img.shields.io/badge/pre--release-v0.1.3--rc.7.45-555)](https://github.com/lzhs1995/stata-workbench-shared-session/releases/tag/v0.1.3-rc.7.45)
[![License AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-39744b)](LICENSE)
![VS Code 1.75+](https://img.shields.io/badge/VS_Code-1.75%2B-356484)

[English](README.md) | 简体中文 | [繁體中文](README.zh-TW.md)

[观看演示](#demo) · [功能](#功能) · [架构](#架构) · [相关项目](#相关项目) · [安装](#安装) · [平台状态](#平台状态) · [已知限制](#已知限制)

<img src="https://raw.githubusercontent.com/lzhs1995/stata-workbench-shared-session/f051234eb5a87fe11b794c65a55a940efc4ae39b/.github/assets/hero.png" alt="示意图：smoke.do 在 VS Code 的 Stata Terminal 运行并输出 STATA_WORKBENCH_SMOKE_OK；用户设定 scalar public_shared_demo = 40，Agent 通过 tools/shared_stata.py 在同一会话加 2，原 Terminal 随后显示 42；回执写入 .stata-receipts/" width="900">

</div>

<a id="demo"></a>

## 演示

<a href="https://www.youtube.com/watch?v=o5j_lmpXTs0"><img src="https://i.ytimg.com/vi/o5j_lmpXTs0/maxresdefault.jpg" alt="共用同一会话" width="400"></a> <a href="https://www.youtube.com/watch?v=L7Q0aul5MkE"><img src="https://i.ytimg.com/vi/L7Q0aul5MkE/maxresdefault.jpg" alt="从载入到回归与回执" width="400"></a>
<br><sub>共用同一会话（0:30）· 从载入到回归与回执（3:20）· 英文 / 繁体中文字幕 · 合成数据</sub>

历史实录与真实彩排回执展示在 VS Code 载入合成数据，再把 do 文件送入同一个 Stata 会话；人的界面操作由脚本代打。详细版区分 1,200 行数据与 1,141 个观测的估计样本，并把模型存盘命令标为未执行的示例。两支视频都是无声剪辑版，带繁中和英文硬字幕。

## 项目导览

| 仓库 | 角色 |
| --- | --- |
| [Shared Session](https://github.com/lzhs1995/stata-workbench-shared-session) | 现役运行环境与版本发布 |
| [Operating skill](https://github.com/lzhs1995/stata-workbench-shared-session-skill) | 独立版本的 agent 操作指南与运行环境兼容检查 |
| [Next](https://github.com/lzhs1995/stata-workbench-next) | 使用独立配置与端口的开发预览版 |

三个仓库各自维护版本。请按兼容记录选用运行环境与操作 skill；Next 是独立预览版，
不会取代现有的研究会话。

## 这是什么

- 编辑器里：**Run Current File**、**Run Selection/Current Line**、Stata Terminal、
  Stata Graphs 面板和 Data Browser。
- 给 agent 用：`tools/shared_stata.py` 经本机 HTTP bridge 向正在运行的会话发送一条
  命令或一个已保存的 `.do` 文件，并写一份私有回执。
- 同一个 backend 的提交逐个执行。人和 agent 轮流操作；自动运行进行中时不要在编辑器里输入。
- 共享内存不是持久存储。重置、重启或关闭 VS Code 之前，把数据和结果存到磁盘。
- 不包含 Stata、Stata 许可、凭据或数据。bridge 只监听本机回环地址，不是远程或多用户服务。

派生自 [tmonk/stata-workbench](https://github.com/tmonk/stata-workbench)
（AGPL-3.0-or-later），见[许可证](#许可证)。

### 版本

| 版本 | 状态 | 平台证据 |
| --- | --- | --- |
| [`v0.1.3-rc.7.45`](https://github.com/lzhs1995/stata-workbench-shared-session/releases/tag/v0.1.3-rc.7.45) | 最新 pre-release（2026-10-31） | macOS 和 Windows，见[平台状态](#平台状态) |
| [`v0.1.3-rc.7.44`](https://github.com/lzhs1995/stata-workbench-shared-session/releases/tag/v0.1.3-rc.7.44) | 更早的 pre-release（2026-10-30） | macOS 和 Windows |
| [`v0.1.3-rc.7.39-public.2`](https://github.com/lzhs1995/stata-workbench-shared-session/releases/tag/v0.1.3-rc.7.39-public.2) | 更早的 pre-release（2026-09-09） | 仅 macOS |

本文档对应 `v0.1.3-rc.7.45`。每条结果都写明是在哪个版本上测的；除非另行注明，rc.7.45 的结果
都是在发布的 VSIX（`b371bc61…`）上测的。

### 文档

- 给 agent：[AGENTS.md](AGENTS.md)；操作规则以 [stata-workbench-shared-session-skill](https://github.com/lzhs1995/stata-workbench-shared-session-skill) 为准
- [跨平台开发与配置](docs/CROSS_PLATFORM.md)
- [Windows 实机验收手册](docs/WINDOWS_ACCEPTANCE.md)、[早期 Windows 工具的去向](docs/LEGACY_WINDOWS.md)
- [能力与证据台账](SYNC.md)、[验收范围](docs/ACCEPTANCE.md)
- [macOS 权限](docs/MAC_PERMISSIONS.md)、[故障排查](docs/TROUBLESHOOTING.md)
- [共享执行与并发](docs/shared-execution-and-concurrency.md)
- [共享会话交付经验](docs/shared-session-delivery-lessons.md)、
  [研究交接与归档经验](docs/empirical-review-and-archive.md)
- [发布维护](docs/RELEASE.md)、[更新日志](CHANGELOG.md)
- [中文使用指南](docs/USAGE.zh-CN.md)

## 功能

<p align="center"><img src="https://raw.githubusercontent.com/lzhs1995/stata-workbench-shared-session/7514315924c06bac5f11f69604e53b747fa0048d/.github/assets/features-overview.jpg" width="100%" alt="图 1：编辑器、Stata Terminal、Data Browser、状态栏、忙碌中的运行、agent 运行、导出的图形和回执文件夹的编号截图"></p>
<p align="center">图 1. 功能总览（2026-11-17/18 在 v0.1.3-rc.7.45 上彩排的真实截图，合成数据）</p>

下面的编号与图 1 对应。所有功能都作用于同一个本机、有许可的 Stata 会话。

### 1. 在编辑器里运行

- 对 `.do`、`.ado`、`.mata` 文件使用 **Stata: Run Current File**（`Ctrl+Shift+D`，macOS
  `Cmd+Shift+D`）和 **Stata: Run Selection/Current Line**（`Ctrl+Shift+Enter`，macOS
  `Cmd+Shift+Enter`）。
- `stataMcp.runFileWorkingDirectory` 设定 Run File 的起始目录。

### 2. Stata Terminal

- 输出上方显示文件、上一条命令、状态和返回码。
- 自带命令行，有 **Run**、**Stop** 和 **Clear**；PgUp/PgDown 翻看之前的命令。

### 3. Data Browser

- 显示当前 frame、行数和变量数，可以筛选、翻页（图 1：frame `default`，1,200 行，9 个变量）。
- 从 Terminal 里的 Data Browser 按钮或 **Stata: View Data** 打开。

### 4. 一次只运行一个

- 同一个 backend 的提交按顺序执行，不论是谁发的。运行进行中状态栏显示 **Stata: BUSY**，
  会话就绪时显示 **Stata: IDLE**。
- Terminal 里的 **Stop** 取消当前运行，backend 不变。状态栏的 **Stata: KILL** 是终止整条
  MCP/Stata 链的紧急手段。

### 5. agent 用同一个会话

- `tools/shared_stata.py` 经本机回环 bridge 向正在运行的会话发送一条命令（`--code`）或一个
  已保存的 `.do` 文件（`--file`）。它的标记打印在同一个 Terminal 里。
- 一方留下的数据、frame、宏、scalar 和已存储的估计结果，另一方下一次运行时都还在。图 1 里，
  人运行的 `graph.do` 恢复了 agent 的 `analysis.do` 存下的模型。
- 每次调用一次 POST，不自动重试。bundle 不对、会话忙或在恢复、backend 变了，客户端都会拒绝；
  见 [agent 客户端](#agent-客户端)。

### 6. 图形

- 运行写出的图形文件在 Terminal 里显示为缩略图。点 **Open** 后 Stata Graphs 面板显示这个文件，
  不会再跑一次 Stata。
- 图 1 展示的是导出的 PNG 本身；彩排截图里没有 Stata Graphs 面板。

### 7. 回执

- agent 每次调用都写一个私有回执文件夹（默认 `.stata-receipts/`，或 `--receipt-dir`），
  里面有请求、实际提交的 `.do` 字节、响应和运行日志。
- 回执里有你的代码和输出，不要提交到仓库。

## 架构

<p align="center"><img src="https://raw.githubusercontent.com/lzhs1995/stata-workbench-shared-session/7514315924c06bac5f11f69604e53b747fa0048d/.github/assets/architecture.png" width="100%" alt="图 2：人的路线从编辑器命令和 webview 面板经执行控制和 MCP 客户端到 mcp-stata 与 Stata；agent 的路线从 tools/shared_stata.py 经身份检查和本机回环 bridge 进入同一个队列；回执与工作区文件"></p>
<p align="center">图 2. Stata Workbench Shared Session 的架构与技术路线</p>

图 2 的每个方框都是 v0.1.3-rc.7.45 里真实的文件、端点或进程。颜色见图例（蓝色用户界面、青色 API 与接口、
绿色中间层与客户端、橙色执行、紫色本地文件）。实线箭头是请求，虚线箭头是结果或读取。

- **人（1、2 → 3 → 5 → 6 → 7）。** 编辑器命令和 Terminal 命令行交给扩展宿主
  （`dist/extension.js`）里的执行控制。它维护一个队列，跟踪忙碌和就绪状态，保存运行前
  checkpoint，处理 soft Stop、强制重置和恢复。MCP 客户端用 `uvx` 启动 `mcp-stata` 1.26.1
  （配 `mcp<2`），经 stdio 与它通信；`mcp-stata` 通过 `pystata` 驱动有许可的 Stata。
- **agent（8 → 4 → 3）。** 发送之前，`tools/shared_stata.py` 用 `tools/verified_workbench.py`（9）
  检查 bundle、监听方和 backend 是否一致、会话是否就绪；`mac_workbench.py` 和
  `windows_workbench.py` 做平台相关的检查。然后它向 `127.0.0.1:17485` 上的 bridge 发一次
  `POST /run-command`，bridge 把这次运行放进与人的运行相同的队列。
- **结果。** 输出、返回码和图形回到 Terminal 和 Stata Graphs。agent 客户端从 bridge 拿到状态和
  结果，并写一份回执（11）。
- **文件（10）。** 运行读写工作区（`.do` 文件、数据、`out/` 图形）。Stata Graphs 打开已保存的
  图形文件，不运行 Stata。

bridge 只监听本机回环地址，不是远程或多用户服务。同一个 VSIX 用于 macOS 和 Windows。
图 2、图 3 的可编辑 SVG 源文件在 `.github/assets/`。

## 相关项目

本项目派生自 tmonk/stata-workbench，同时与它、hanlulong/stata-mcp 和 Stata All in One（SAiO）
争取同一批用户：在 VS Code 里用 Stata、也想让 AI agent 运行 Stata 的人。本仓库不是其中任何一个的
GitHub fork。

<p align="center"><img src="https://raw.githubusercontent.com/lzhs1995/stata-workbench-shared-session/7514315924c06bac5f11f69604e53b747fa0048d/.github/assets/related-projects.png" width="100%" alt="图 3：tmonk/stata-workbench 是代码来源；tmonk/mcp-stata 是 Stata 服务；hanlulong/stata-mcp 是设计对比；参考了 SAiO 的功能设计与 README 结构，未复制代码；四者是相互竞争的 VS Code 扩展"></p>
<p align="center">图 3. 与同类项目的关系（2026-12-08 核对）</p>

| 项目 | 关系 |
| --- | --- |
| [tmonk/stata-workbench](https://github.com/tmonk/stata-workbench) | 代码来源。本项目是它在 AGPL-3.0-or-later 下的派生发行版，不是 GitHub fork。Stata Terminal、Data Browser、`stata-workbench.*` 命令和 `stataMcp.*` 设置都来自它 |
| [tmonk/mcp-stata](https://github.com/tmonk/mcp-stata) | 本项目运行的 Stata 服务（经 `uvx` 运行 `mcp-stata` 1.26.1）；tmonk/stata-workbench 也用它 |
| [hanlulong/stata-mcp](https://github.com/hanlulong/stata-mcp) | 设计对比，以及早期 Windows 对比脚本（[早期 Windows 工具](docs/LEGACY_WINDOWS.md)）。tmonk/stata-workbench 注明其中部分内容派生自它 |
| [ZihaoVistonWang/stata-all-in-one](https://github.com/ZihaoVistonWang/stata-all-in-one)（SAiO） | 参考其功能设计与 README 结构，未复制代码；本文的「功能」「架构」两节沿用它的版式 |

tmonk/stata-workbench、hanlulong/stata-mcp 和 SAiO 都在 [NOTICE](NOTICE) 里致谢。

### 相同点

- 四者都是 VS Code 扩展，在编辑器里调用本机有许可的 Stata，运行整份 `.do` 文件或选中内容。
- 都在 VS Code 里显示 Stata 输出，都有数据查看器，都能显示图形。
- 都让 AI agent 运行 Stata：经 MCP（tmonk、hanlulong）、经独立的 AI Skill 服务（SAiO），
  或经本项目的 bridge 客户端。
- 本项目与 tmonk/stata-workbench 还共用 `mcp-stata` 后端、Terminal 和 Data Browser、
  `stataMcp.*` 设置和 AGPL 许可证。

### 不同点

| | 本项目 | tmonk/stata-workbench | hanlulong/stata-mcp | SAiO |
| --- | --- | --- | --- | --- |
| 许可证 | AGPL-3.0-or-later | AGPL-3.0 | MIT | MIT |
| GitHub 星标（2026-12-08） | 1 | 33 | 538 | 51 |
| 安装 | GitHub Releases 的 VSIX（pre-release） | VS Code Marketplace、Open VSX | VS Code Marketplace、Open VSX、GitHub Releases | VS Code Marketplace、Open VSX、GitHub Releases |
| 平台（按各自文档） | macOS、Windows 已测；Linux 未验证 | macOS、Windows、Linux | Windows、macOS、Linux | macOS、Windows；Linux 经 Remote-SSH（x86_64，仅 Embedded Console） |
| Stata 后端 | 经 `uvx` 运行 `mcp-stata` 1.26.1（`pystata`） | 经 `uvx` 运行 `mcp-stata` | 扩展启动的 MCP 服务器（需要 `uv`） | Node.js worker 和加载 Stata 库的 C++ 插件 |
| agent 怎样运行 Stata | `tools/shared_stata.py` → 本机回环 bridge → 编辑器里已打开的会话 | agent 的 MCP 客户端自己启动一个 stdio `mcp-stata` | 经 HTTP 连 `localhost:4000` 的 MCP；多会话模式（默认开启）让每个会话有自己的数据和宏 | AI Skill：运行时独立于扩展的 Rust 服务 |
| 编辑器语言支持 | 无；需搭配 Stata 语言扩展 | 语法高亮 | 语法高亮 | 高亮、补全、悬停帮助、大纲 |
| 数据查看器 | Data Browser | Data Browser（Apache Arrow） | 可用 `if` 筛选的 Data Viewer | Data Viewer；不开 Stata 也能打开 `.dta` |
| 图形 | Terminal 缩略图和 Stata Graphs 面板 | 图形卡片 | VS Code 面板或浏览器 | 在 Embedded Console 里 |

本项目多出来的：人和 agent 轮流使用的同一个可见会话、每次 agent 运行前的身份检查、每次调用一次
POST、soft Stop、每次运行一份私有回执，并在 macOS 和 Windows 上用有许可的 Stata 测过
（见[平台状态](#平台状态)）。

本项目缺少的：编辑器语言功能（高亮、补全、大纲、悬停帮助）、Marketplace 或 Open VSX 条目、
正式版、Linux 测试和并行会话。同一个 backend 的提交只能逐个执行。

来源（2026-12-08 读取）：[tmonk/stata-workbench](https://github.com/tmonk/stata-workbench#readme)、
[hanlulong/stata-mcp](https://github.com/hanlulong/stata-mcp#readme)、
[SAiO](https://github.com/ZihaoVistonWang/stata-all-in-one#readme) 的 README、LICENSE 和仓库元数据，
以及 SAiO 的[架构说明](https://github.com/ZihaoVistonWang/stata-all-in-one/blob/main/architecture/ARCHITECTURE.md)。
星标数会变。

## 平台状态

同一个 VSIX 用于 macOS 和 Windows。候选版在 macOS 和 Windows CI 上打出的包，运行时
文件逐字节相同，只有随包文档的换行符不同。

| 平台 | 测试环境 | 结果 |
| --- | --- | --- |
| macOS，Apple Silicon | macOS 26.5 arm64、StataNow、VS Code 1.139.1、隔离 profile | 本发布文件已安装（身份核对通过）；冷启动首次运行 200、rc 0。在本文件上用物理按键重跑的 FULL45 场景：S2、S6、S10、S12、S16、S20、S26、S40 每一步都通过；S43 的 9 次 agent 选区运行都是 200、rc 0（唯一的失败是测试工具从错误的目录读输出）。在最后一次修复之前的构建上，S2、S6、S10、S16、S20、S26、S43 都因成功的 agent 运行被答成 HTTP 500 而失败。S9、S11、S33 每一步都执行了，只在测试工具的证据检查上失败（transport 回执；reopen 后恢复原前台应用）。S41 与 rc.7.44 一样失败（见已知限制）；S34 第一个按键没能发出（测试工具） |
| macOS，Intel | 只有 CI（macOS 15 Intel） | 离线测试与打包；没有用授权 Stata 实跑 |
| Windows 11 x64 | Windows 11 家庭中文版 24H2（build 26100）、Stata 18 MP、VS Code 1.121.0、Windows PowerShell 5.1、隔离 profile | rc.7.45（发布的 VSIX）：安装与身份核对；冷启动首次运行（backend 31.3 秒）；agent `do "<文件>"` 带红字和 `exit 0` 3/3 返回 200、rc 0（上一个构建是 500），force reset 后紧接着跑 3/3 同样通过；失败的正文返回自己的 rc 603 和报错文字；agent 路径的命名图形导出（task5：22 个 PNG、28 个 SVG）；运行前 checkpoint 期间按 Stop 完整恢复。在最后一次修复之前的构建上，代码开始运行后按 soft Stop，118 秒恢复了 160 个估计结果和 80 个图，没有升级。验收手册第 10 步（发布的 VSIX，事后核验）：用户锁屏、解锁并在 UAC 弹窗点「否」之后，backend 和扩展宿主仍是原来的进程（reset generation 不变），agent 运行（200、rc 0）、打开图形和 Data Browser 都正常。锁屏在 Winlogon 通知里有记录；UAC 点「否」只有用户口述。 rc.7.44：压测 32/32，三次 Reload Window 冷启动 |
| Windows，默认安装路线 | 同一台机器，空的 `uv` 缓存 | 带 `mcp<2` 时服务装好并能导入；不带时 `uv` 解析到 MCP 2.x，服务导入失败 |
| Windows Server 2022 x64 | 只有 CI | 离线测试、真实文件锁、进程匹配、PowerShell 5.1/7 入口；没有授权 Stata |
| Windows 10、Windows on ARM、Linux | — | 未验证 |

### Windows 测试步骤

来自 [Windows 验收手册](docs/WINDOWS_ACCEPTANCE.md)，只用合成数据。第 1–8 步在
dev.5 上通过。第 9 步在 dev.5 上失败（backend 冷启动超出 60 秒的运行前预算），修复后
在 dev.6 上通过。第 10 步在 dev.6 上做过，rc.7.45 上又做了一次（在发布的 VSIX 上事后核验：锁屏、解锁、UAC 点「否」之后 backend 和扩展宿主没变，agent 运行、打开图形和 Data Browser 都通过；UAC 点「否」只有用户口述）。第 1–8 步
没有在 dev.6–dev.8 上重跑；rc.7.45 做的是平台状态里列出的运行。

| 步骤 | 检查内容 |
| --- | --- |
| 1 | Run Current File：rc 0，6 行 / 4 个变量，CSV/DTA/GPH 和两张 800×480 PNG，GPH 可重新载入 |
| 2 | Terminal 里点图形缩略图 → **Open**：Stata Graphs 载入图片，执行计数不变 |
| 3 | Data Browser：6 行 / 4 个变量，Unicode 标签保留 |
| 4 | agent 客户端：一次 POST，零重试，共享 scalar 40 → 42 |
| 5 | Run Selection 在同一 backend 上读到 42 |
| 6 | 第一个客户端忙时提交第二个：等第一个释放后才派发，各一次 POST |
| 7 | 运行中点 Stop：任务和传输排空，没有硬重置，backend 不变 |
| 8 | 清理客户端：每项清理 rc 0，恢复原来的空 `default` frame |
| 9 | Reload Window 后第一次运行，backend 冷启动 |
| 10 | 空闲时锁屏/解锁并取消一次 UAC 弹窗：backend、扩展宿主和计数都不变 |

## 系统要求

| 项目 | 要求 |
| --- | --- |
| VS Code | 1.75 或更新（测试版本：macOS 1.139.1，Windows 1.121.0） |
| Stata | 本机已授权的安装（测试：macOS 上 StataNow，Windows 上 Stata 18 MP） |
| `uv` / `uvx` | 用来启动 `mcp-stata` 服务（`mcp-stata` 1.26.1，`mcp<2`） |
| Python 3 | 只有 `tools/` 里的 agent 和诊断工具需要。Windows 上用已安装的 `python.exe`，不要用 Microsoft Store 的别名 |
| macOS 权限 | 运行 agent 工具的宿主需要「系统事件」自动化和辅助功能权限，见 [macOS 权限](docs/MAC_PERMISSIONS.md) |

## 安装

从 [v0.1.3-rc.7.45 发布页](https://github.com/lzhs1995/stata-workbench-shared-session/releases/tag/v0.1.3-rc.7.45)
下载 `stata-workbench-shared-session-0.1.3-rc.7.45.vsix` 和 `SHA256SUMS`，放在同一个
文件夹。安装前用 `SHA256SUMS` 核对 VSIX（见[验证下载文件](#验证下载文件)）；发布说明里列着同一个哈希。

下面的命令装进一个单独、可识别的 profile，agent 工具按这个 profile 和端口找到会话。
只在编辑器里用的话，在平常的 VS Code 里执行 **Extensions: Install from VSIX...** 就够了。

### macOS

```sh
export STATA_WORKBENCH_PROFILE="$HOME/.stata-workbench-shared"
export STATA_WORKBENCH_PORT=17485
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --user-data-dir "$STATA_WORKBENCH_PROFILE/user-data" \
  --extensions-dir "$STATA_WORKBENCH_PROFILE/extensions" \
  --install-extension ./stata-workbench-shared-session-0.1.3-rc.7.45.vsix
```

在这个 profile 里把 `stataMcp.stataPath` 设为已授权的 Stata 可执行文件。

### Windows

在 PowerShell 里：

```powershell
$env:STATA_WORKBENCH_PROFILE = Join-Path $HOME '.stata-workbench-shared'
$env:STATA_WORKBENCH_PORT = '17485'
code --user-data-dir "$env:STATA_WORKBENCH_PROFILE\user-data" `
  --extensions-dir "$env:STATA_WORKBENCH_PROFILE\extensions" `
  --install-extension .\stata-workbench-shared-session-0.1.3-rc.7.45.vsix
```

`code` 就是 VS Code 的 `bin\code.cmd`；不在 `PATH` 里时见[故障排查](#故障排查)。把
`stataMcp.stataPath` 设为已授权的可执行文件，例如 `C:\Program Files\Stata18\StataMP-64.exe`。
用 `$env:` 设的变量只在当前 PowerShell 窗口有效。

Windows 上的测试用的是[验收工具](docs/WINDOWS_ACCEPTANCE.md)建的私有 profile 和 17497
端口，不是上面的默认 profile。

### agent 工具

agent 和诊断工具在本仓库里，不在 VSIX 里。按发布 tag 克隆，工具钉住的版本才和装好的
VSIX 一致：

```sh
git clone https://github.com/lzhs1995/stata-workbench-shared-session.git
cd stata-workbench-shared-session
git checkout v0.1.3-rc.7.45
python3 -B tools/verified_workbench.py --doctor
```

Windows 上把 `python3` 换成 `python`。`--doctor` 输出 JSON（系统与架构、Python、VS Code、
profile 和端口、Stata 候选路径、已安装和正在运行的身份），不会启动 VS Code 或 Stata。

## 快速开始

先设好同样的 `STATA_WORKBENCH_PROFILE` 和 `STATA_WORKBENCH_PORT`：

1. 只在 macOS 上做一次：在将要运行 agent 的宿主里执行
   `python3 -B tools/verified_workbench.py --request-permissions`，在系统弹窗里允许。
2. 用示例工作区打开这个 profile：
   `python3 tools/verified_workbench.py --open --workspace "$PWD/examples/minimal-workspace"`。
   `--open` 复用同一个 profile，没有时只启动一次。
3. 还没设 `stataMcp.stataPath` 的话现在设。
4. 执行 **Stata: Open Interactive Terminal**，打开 `smoke.do`，执行
   **Stata: Run Current File**。Terminal 打印 `STATA_WORKBENCH_SMOKE_OK`。

打开或重载后的第一次运行还要启动 Stata 服务。dev.8 的测试机上分别用了 14.1 秒（macOS）
和 25.2 秒（Windows）。等它跑完，不要重复提交。唯一的例外是 `PRE_RUN_SNAPSHOT_TIMEOUT`
（见[故障排查](#故障排查)）：那次运行在代码发出之前就被拒绝了，再运行一次是安全的。

### 共享会话

在 Stata Terminal 里执行 `scalar public_shared_demo = 40`，等它就绪。在设了同样
profile 和端口的 shell 里：

```sh
python3 tools/shared_stata.py --code 'scalar public_shared_demo = public_shared_demo + 2' --cwd "$PWD"
```

回到 Terminal，`display public_shared_demo` 显示 42。最后执行
`scalar drop public_shared_demo`。这个名字已经被你的工作占用时换一个。

## 使用

| 要做的事 | 怎么做 |
| --- | --- |
| 运行整份 `.do` 文件 | **Stata: Run Current File**（`Ctrl+Shift+D`，macOS `Cmd+Shift+D`） |
| 运行选中内容或当前行 | **Stata: Run Selection/Current Line**（`Ctrl+Shift+Enter`，macOS `Cmd+Shift+Enter`） |
| 打开 Terminal | **Stata: Open Interactive Terminal**（`Ctrl+Shift+C`，macOS `Cmd+Shift+C`） |
| 预览已保存的图 | 在 Terminal 里点缩略图，再点 **Open**。Stata Graphs 显示这个文件，不会再跑一次 Stata |
| 浏览数据 | Terminal 里的 **Data Browser** 按钮，或 **Stata: View Data** |
| 停止运行 | Terminal 里的 **Stop** |
| 让 agent 运行代码 | `tools/shared_stata.py`，见下 |

运行快捷键在 `.do`、`.ado`、`.mata` 文件（或 Stata 语言文件）获得焦点时生效。

- **图形。** 点开的预览会用这一张图替换当前显示的这批图；其他导出文件仍可从 Terminal 里的
  链接和磁盘上找到。没有打开 Graphs 面板时，自动出图的批次让 Terminal 保持可见。
- **Data Browser。** 显示行、变量和当前 frame（例如 `wb_platform`）。frame 名在浏览器打开时读取。
- **Stop。** soft Stop 取消当前运行、排空任务，backend 不变。Terminal 会显示例如
  `human-file cancelled by soft Stop (generation 1)`，`/status` 报
  `resetGenerationKind: "soft-stop"`。如果 Stop 落在运行还在保存运行前 checkpoint 的时候，
  运行在你的代码开始前就停下：正文不会发出（`payloadDispatched: false`；HTTP 409
  `PRE_RUN_CANCELLED_BY_STOP`，checkpoint 还不完整时是 500 `EXEC_REJECTED`）。下一次运行前先确认会话重新就绪。

### agent 客户端

```sh
python3 tools/shared_stata.py --code 'display 1+1' --cwd /absolute/workspace
python3 tools/shared_stata.py --file analysis.do --cwd /absolute/workspace --busy-policy wait --max-wait 60
```

- 每次调用一次 POST，不自动重试。超时或结果不明不能证明 Stata 没有执行；再提交前先查回执和会话。
- 遇到 bundle 或监听方不对、重复的启动器、会话忙或在恢复、backend 变了，都会拒绝。
  `--busy-policy wait` 只在提交前等待，最多 `--max-wait` 秒。
- 它从不启动、激活、重置或重试 Stata。它需要已经在运行的 backend：打开或重载 VS Code 后，
  先在编辑器或 Terminal 里运行一次（Run File、Run Selection 或 Terminal 命令都可以）。
- 机器负载很高时只读探测超时（`ps`/`lsof`，以及 macOS 上的被动权限检查和窗口查询），会重新观测，
  总共最多 3 次。权限检查超时报 `PERMISSION_CHECK_TIMEOUT`，不当作权限失败。POST 本身从不重发。
- 退出码 0 表示结论 `PASS_VISIBLE_SHARED_RUN`：执行和身份检查通过；不证明有人同时看着源码和
  Terminal。其他结果退出码为 2。
- 每次调用把请求、响应、实际提交的 `.do` 字节和运行日志写进 `.stata-receipts/`
  （或 `--receipt-dir`）。里面有你的代码和输出，不要提交到仓库。
- `.do` 路径可以含中文、空格和撇号；路径里有 Stata 宏分隔符、双引号或控制字符会被拒绝。
- Windows 上 `scripts/invoke_stata_visible_safe.ps1` 包装的是同一个客户端。它原来的
  `AllowHttp500Retry`、`BusyPolicy reset`、`SmokeAfterReset` 模式现在在派发前就失败。

## 配置

VS Code 设置：

| 设置 | 默认值 | 含义 |
| --- | --- | --- |
| `stataMcp.stataPath` | 空 | 本机 Stata 可执行文件的路径 |
| `stataMcp.visibleBridgePort` | `17485` | 本机 bridge 端口（`/status`、`/run-command`、`/soft-stop`），必须与 `STATA_WORKBENCH_PORT` 相同 |
| `stataMcp.runFileWorkingDirectory` | 空 | Run File 的工作目录，可用绝对路径、`~`、`${workspaceFolder}`、`${fileDir}` |
| `stataMcp.loadStataOnStartup` | `false` | VS Code 启动时启动 Stata |
| `stataMcp.requestTimeoutMs` | `100000` | 元数据和界面请求的超时 |
| `stataMcp.enableExecuteTimeout` | `false` | 给执行命令设超时；为长研究脚本默认关闭 |
| `stataMcp.maxOutputLines` | `2000` | Terminal 保留的行数 |
| `stataMcp.autoRevealOutput` | `false` | 运行后显示输出通道 |
| `stataMcp.showAllLogsInOutput` | `false` | 把 `mcp-stata` 原始日志全部写进输出通道 |
| `stataMcp.logStataCode` | `false` | 记录发给 backend 的 Stata 代码 |
| `stataMcp.autoConfigureMcp` | `false` | 在宿主的 MCP 配置里添加或更新 `mcp-stata` |
| `stataMcp.restoreFinalSnapshotAfterGraphRouting` | `false` | Run File 图形路由后恢复 do 文件结束时的数据快照 |

工具的环境变量：

| 变量 | 默认值 | 含义 |
| --- | --- | --- |
| `STATA_WORKBENCH_PROFILE` | `~/.stata-workbench-shared` | 隔离 profile 的根目录 |
| `STATA_WORKBENCH_PORT` | `17485` | 必须与 `stataMcp.visibleBridgePort` 相同 |
| `STATA_WORKBENCH_CODE` | 标准位置的 VS Code | macOS 是 app 的 CLI；Windows 是 `Code.exe`，或会被解析到 `Code.exe` 的 `code.cmd`/`code.bat` |
| `STATA_WORKBENCH_PYTHON` | — | Windows PowerShell 包装脚本使用的 Python |

端口被占用时工具会拒绝，这不是去关别的编辑器的理由。另选一个空闲的
`stataMcp.visibleBridgePort`，并把 `STATA_WORKBENCH_PORT` 设成同一个值。

## 验证下载文件

用同一个发布页的 `SHA256SUMS` 核对文件哈希。

macOS：

```sh
shasum -a 256 -c SHA256SUMS --ignore-missing
```

Windows PowerShell：

```powershell
$f = 'stata-workbench-shared-session-0.1.3-rc.7.45.vsix'
$expected = (Select-String -Path SHA256SUMS -SimpleMatch $f).Line.Split(' ')[0]
(Get-FileHash $f -Algorithm SHA256).Hash.ToLower() -eq $expected
```

最后一行必须输出 `True`。然后在按发布 tag 克隆的仓库里，用发布身份清单核对 VSIX 内容：

```sh
python3 tools/verify_release.py --vsix /path/to/stata-workbench-shared-session-0.1.3-rc.7.45.vsix
```

包版本和每个钉住的运行时文件都一致时，它输出含 `"verdict": "PASS"` 的 JSON。这只核对运行时身份，
不是实机验收。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 第一次运行很慢 | 打开或重载后的第一次运行还要启动 Stata 服务。等它，不要重复提交 |
| 打开或重载后的第一次运行报 `PRE_RUN_SNAPSHOT_TIMEOUT`（HTTP 504） | 机器繁忙时 Stata 启动超过了 60 秒。这次运行在派发前就被拒绝（`payloadDispatched:false`），你的代码没有执行。再运行一次 |
| Terminal 长时间显示忙 | 先查 bridge 状态（`python3 tools/verified_workbench.py --status`）再运行别的代码；不要再排一个长任务 |
| 长脚本卡住或超时 | 先核对原请求、原始日志和输出。超时不能证明 Stata 没有执行。见[存储与日志恢复](docs/storage-and-log-recovery.md) |
| 端口已被占用 | 别的编辑器占着。另选空闲的 `stataMcp.visibleBridgePort`，`STATA_WORKBENCH_PORT` 设成同一个值 |
| 状态栏显示 **Stata: STALE**，运行返回 HTTP 423 `recovery-required` | force reset 后没能确认 backend。运行一次经验证的恢复：`curl -X POST http://127.0.0.1:17485/recovery-smoke`（Windows：`Invoke-WebRequest -UseBasicParsing -Method Post -Uri http://127.0.0.1:17485/recovery-smoke`；端口换成你的）。它运行一条固定的标记命令，确认 rc 0 且日志里有标记后才解锁。不要杀 Stata，也不要删会话 |
| 图形不出现 | 给图命名；多个未命名的图会互相覆盖唯一的 `Graph` 窗口 |
| Windows：`code` 装不上 VSIX | 运行 `Get-Command code` 和 `code --version`；把 `PATH` 改成指向 VS Code 的 `bin\code.cmd`，或用 **Extensions: Install from VSIX...** |
| macOS：错误 `-1743` 或找不到窗口 | 在与 agent 相同的宿主里运行 `--doctor`，再运行一次 `--request-permissions`。见 [macOS 权限](docs/MAC_PERMISSIONS.md) |
| `No module named 'mcp.server.fastmcp'` | 服务装成了 MCP 2.x。默认路线会加 `mcp<2`；自定义的服务命令也要加这个约束 |
| `Failed to connect to mcp-stata`，并有 `No solution found when resolving tool dependencies` 和 “the network was disabled” | uv 处在离线模式（例如 `~/.config/uv/uv.toml` 里的 `offline = true`，或设置了 `UV_OFFLINE`），默认的 `uvx` 路线只能用缓存里已有的包。第一次启动时关掉离线模式，让 `uvx` 把服务下载一次，然后重载窗口 |

更多情况见[故障排查](docs/TROUBLESHOOTING.md)和[桌面恢复记录](docs/desktop-auth-terminal-recovery.md)。

## 已知限制

- Windows 10、Windows on ARM 和 Linux 未验证。macOS Intel 只有 CI。
- 授权完整测试集（FULL45）是在 rc.7.45 最后一次修复之前的构建上跑的。
  那次 45 个场景通过 26 个。在发布的文件上重跑了 14 个：8 个每一步都通过，S9、S11、S33、S43 只在测试工具的检查上失败，S34 没能开始（测试工具），S41 失败（见下条）。S4、S8、S13、S23、S29、S44 在 rc.7.45 上没有完整运行。
- 测试中的界面操作用的是 DevTools 自动化点击，不是人工按键。
- Windows 锁屏/解锁和 UAC 这一步，依据是 Winlogon 事件和会话状态未变；没有实时录屏，取消 UAC
  的情况来自操作者本人的报告。
- macOS 上 VS Code 窗口被隐藏时，Terminal 文字可能要到运行结束才出现。
- Stata 自身的启动仍算在运行前快照的 60 秒预算里，只有服务连接有单独的预算。在繁忙的 Windows
  机器上，打开或重载后的第一次运行在 6 次冷启动中被拒绝过 1 次（`PRE_RUN_SNAPSHOT_TIMEOUT`，
  代码没有发出），下一次运行通过。
- 多行选区（Run Selection 或 agent 选区）里，顶层的 `exit` 会结束整个选区。它前面的
  代码已经执行，但请求按失败返回（HTTP 500），报错文字取最后一行红字。do 文件里或
  program 里的 `exit` 不受影响。rc.7.44 就有这个问题。
- FULL45 S41 里，手动 Run Selection 停在 Stata 报错上（r(603)，路径用到了选区上方定义的 global），结果报成失败，但没有带返回码（「execution released without verified completion evidence」）。rc.7.44 也是这样。本版没有进一步排查。
- 一个 backend 一次只跑一个请求。多个实例需要各自的 profile 和端口；没有通用的多实例调度。
- Data Browser 的 frame 名在浏览器打开时更新，之后再 `frame change` 不会跟着变。面板较窄时
  FILTER 一行文字会重叠。
- 单独的 `graph use` 不会在 Terminal 里生成图形卡片。
- 不保证显示的源码与实际执行的字节完全一致。
- `dist/extension.js` 是维护中的 bundle。另有一个参考源码构建，但它与 bundle 的功能等价尚未证明。
- 远程桌面、所有 Stata 版本，以及测试过的路径以外的长路径，都未认证。

## 版本历史

日期为 UTC。详情见[更新日志](CHANGELOG.md)。

| Tag | 日期 | 类型 | 范围 |
| --- | --- | --- | --- |
| `v0.1.3-rc.7.45` | 2026-10-31 | Pre-release | macOS 和 Windows：冷启动后的第一次运行等 Stata 本身变成 running；等待期间按 Stop 仍是 soft Stop；Windows 上 force reset 等得起冷重连；agent 路径上的命名图形导出（`set more off` 前缀）；运行前 checkpoint 期间按 Stop 不再发送被拒的恢复命令；Windows 上 soft Stop 能恢复大会话；成功的 do 文件运行不再被报成失败 |
| `v0.1.3-rc.7.44` | 2026-10-30 | Pre-release | macOS 和 Windows：Windows 适配层与验收工具、运行前窗口里的 Stop 不再让正文执行、只读探测超时会重新观测、backend 冷启动不计入运行前预算、默认服务保持在 MCP 1.x、连上后再查取消、Stop 提示文案、Data Browser frame、已保存图形预览、递归 DO 引用扫描 |
| `v0.1.3-rc.7.39-public.2` | 2026-09-09 | Pre-release | macOS 权限诊断（Mac tools 1.1.0）；运行时不变 |
| `v0.1.3-rc.7.39-public.1` | 2026-09-07 | Pre-release | 对 Mac 验收过的 `0.1.3-rc.7.39` 做公开打包；去掉本机维护 token |
| `docs-2026.09.26` | 2026-09-26 | 文档 | 只有文档；运行时不变 |
| `v0.1.1` | 2026-05-19 | 正式版 | 教学示例和安装文档 |
| `v0.1.0` | 2026-05-19 | 正式版 | 首个公开预发版本 |

GitHub 把 `v0.1.1` 标为「Latest」，因为之后的版本都是 pre-release。

## 许可证

AGPL-3.0-or-later。派生自 [tmonk/stata-workbench](https://github.com/tmonk/stata-workbench)。
与 [hanlulong/stata-mcp](https://github.com/hanlulong/stata-mcp) 的设计对比在 [NOTICE](NOTICE)
里致谢，不表示两者运行时可以互换。参考了 [SAiO](https://github.com/ZihaoVistonWang/stata-all-in-one)
的功能设计与 README 结构，未复制代码，见[相关项目](#相关项目)。见 [LICENSE](LICENSE) 和
[SECURITY.md](SECURITY.md)。

发布渠道是 GitHub Releases。较早的 Open VSX 条目不是这个运行时，Visual Studio Marketplace
上也没有发布。

### 开发

```sh
npm ci --ignore-scripts
npm run check
python3 -B -m unittest discover -s tools -p 'test_*.py'
npm run package
python3 -B tools/verify_release.py --packaged
```

`npm run check` 只读，并有运行时摘要守卫。`check:legacy` 是旧的会改写文件的流程，不要对已封存的
候选版运行。打包用的是带版本的维护 bundle、可读补丁和界面源码，不是从上游 TypeScript 干净重建。
CI 在 macOS ARM、macOS Intel 和 Windows Server 2022 上运行，没有 Stata、图形界面或私有凭据。
改了运行时就需要新版本和新的授权验收，见[发布维护](docs/RELEASE.md)。
