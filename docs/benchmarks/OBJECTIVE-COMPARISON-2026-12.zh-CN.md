# Stata 共享会话的 macOS 实测与五项目源码对照结果摘要（2026-12）

- **文档性质**：方法与分批实测结果摘要（非独立完整复现归档包）。在 `v0.2.2` 候选版汇总的 `62` 条 macOS 真机工作流（`Build 12` `53` 条 + `Build 13` `9` 条）中，`Build 12` 的 `32/53` 条（`Build 13` 为 `0/9` 条）与 `PAYLOAD-MANIFEST-v2`（SHA-256 `083db3d059609a376642e4437d8878a8d402c7aaedf50f21e5d936b58b7b3288`）中 `30` 份冻结合成 / `sysuse auto` 脚本原字节一致，其余 `21/53` 条与 `9/9` 条为包装或构建专项回归脚本（`S0`、多空格 `S5`、`exit 459`、`D1–D3` `putdocx`）。
- **核对日期与 GitHub 元数据快照**：`2026-12-18`（GitHub REST API 快照采集于 `2026-12-18T17:28:34Z`，`stata-outline` 补采于 `17:36:47Z`；完整 SHA 与时间戳见 [`BENCHMARK-SUMMARY-20261218.json`](BENCHMARK-SUMMARY-20261218.json)）。
- **测试平台与引擎**：macOS Apple Silicon (`arm64`) + **StataNow 19.5 MP**。
- **本仓库被测构建（`AGPL-3.0-or-later`，两候选包 `package.json` 版本字段均为 `"0.2.2"`）**：
  - **基线 `v0.2.1`（`Arm W1`）**：与 `mhjung0822/stata-mcp 0.15.0`（`Arm M`）同轮执行的对照基线。
  - **`v0.2.2` 候选版 `buildId: "build-12"`**：提交 `72a748715b72f04a1b5855e03f722ec6ea4d8c88`，`dist/extension.js` SHA-256 `f742d8510cb856755042e8a62fa0957ca7eebec1484a19ee8a551d305a8646a0`，VSIX SHA-256 `9d12d41005ec279970d81889eb18b4fbf8dd3c6680728734110ec09cdfa4640d`（macOS 真机 `53` 条工作流：`50` 条 `PASS_VISIBLE_SHARED_RUN`、`2` 条 API `Stop` 返回 `EXECUTION_UNCONFIRMED_NO_RETRY` 且 `110/110` TSV 探针行全匹配、`1` 条 `exit 459` `STATA_ERROR_CONFIRMED`；每条单次 POST，`0` 自动重试）。
  - **`v0.2.2` 候选版 `buildId: "build-13"`**：提交 `44ca389b85079d10224e3a7e2b69a66ee82914e1`，`dist/extension.js` 摘要与 `Build 12` 完全一致（仅更新 `3` 个 macOS DOCX/PNG 辅助文件），VSIX SHA-256 `26efc9b72ccea6679b11363abbaa552aa0de18340b50bb8d6c5afdc35e656ebf`（`482` 个归档条目、`150` 个运行时清单文件、`151/151` 运行时身份检查、`346/346` 既有发布门禁日志检查，另加 macOS 真机 `9` 条 `D1/D2/D3/S8` `putdocx` 与多空格图形冒烟工作流；DOCX 增量 R3 盲审 `PASS_R3_SEALED`，`0 BLOCKER`）。
- **配套文件**：[`BENCHMARK-SUMMARY-20261218.json`](BENCHMARK-SUMMARY-20261218.json) · **English Version**: [`OBJECTIVE-COMPARISON-2026-12.md`](OBJECTIVE-COMPARISON-2026-12.md)

---

## 一、评测边界与核心结论

本摘要严格区分 **macOS 分批真机实测数据**（`Arm M`、`Arm W1`、`Build 12`、`Build 13`）与 **同行仓库固定提交源码核读**（`tmonk/stata-workbench` `d36f7be`、`tmonk/mcp-stata` `a2f9c4a`、`hanlulong/stata-mcp` `5b053cb`、`ZihaoVistonWang/stata-all-in-one` `SAiO 0.3.18` `5153089`）。凡某一构建未单独重跑的子项均如实记为 `未复跑` 或 `未测`，不做跨构建外推。

1. **研究者与外部 AI Agent 的命令在哪里运行**：
   - **`mhjung0822/stata-mcp 0.15.0`（`2bd0933`）**：本地 Go MCP 服务与 Java 桥直接挂载原生桌面 `StataMP.app`，人在原生窗口与外部 MCP 调用共享同一活内存。
   - **`lzhs1995/stata-workbench-shared-session`（`v0.2.2` 候选版）**：1 个普通 VS Code 窗口（至多 2 个隔离窗口）绑定 1 个可见 `mcp-stata`/`pystata` 活会话，提供运行前检查点 `Stop` 状态还原、单次派发回执与 `propose-edit` 只写 `.do` Diff 审阅门禁。
   - **`hanlulong/stata-mcp`（`5b053cb`）**：`localhost:4000` 服务支持多会话模式；编辑器运行与**省略 `session_id`** 的 MCP 请求共用 `"default"` 会话，传入具名 `session_id` 时创建独立 worker（`src/session_manager.py` 配置上限 `max_sessions=100`，每进程约 `200–300 MB`，本报告未实测 100 路并发）；外部 MCP 调用不在交互终端展示归属卡片，也无运行前检查点还原与只写 Diff 门禁。
   - **`tmonk/stata-workbench`（`d36f7be`）**（外部 MCP 宿主另起 stdio `mcp-stata` 的标准配置）与 **`SAiO 0.3.18`（`5153089`）+ `Stata-AI-Skill`**（VS Code C++ 内嵌控制台与 `127.0.0.1:19522` Rust 服务各自加载独立 Stata 运行时）中，外部 AI 均不与研究者的交互式控制台共用活内存（写盘 `.dta` 仅能传递观测与标签，不能直接传递活 `frames`、宏或活动 `e(b)`）。

2. **`mhjung0822/stata-mcp 0.15.0`（`Arm M`）实测胜出的 4 项表现**：
   - **原生 Stata 桌面 GUI**：直接在 `StataMP.app` 原生变量栏、数据编辑器和结果窗操作。
   - **低隔离进程 RSS**：隔离实例三进程空闲 RSS 为 **`157.4–157.5 MiB`**，压测后单次采样为 **`240.94 MiB`**（对比 VS Code `Arm W1` 历史宿主 + 后端采样约 `~1.32 GiB`）。
   - **忙态非阻塞帮助查询**：`Arm M` 同轮长任务运行期间，两次 `getHelp` 桥内耗时 **`109.68 / 128.29 ms`**（客户端往返 `990 / 2,188 ms`；先前独立 GUI 探针曾测得 `7.13 ms`）。
   - **轻量结构化元数据**：`getStataInfo`（先前 GUI 探针约 `~5.2 ms`）与 `graph_meta_put`（`Arm M` 实测 `566–604 B` JSON）。

3. **`mhjung0822/stata-mcp 0.15.0`（`Arm M` 与历史 GUI 记录）确认的 6 项边界**：
   - **未见运行前状态恢复机制**：本轮 `Arm M` 本地桥未暴露 `Stop` 接口（实际状态回滚未在本组验证）。在先前两次独立原生 GUI 测试中：① MCP `notifications/cancelled` 返回 HTTP `202` 后循环写入计数仍由 `3 -> 8 -> 12` 增长；② 另一次人工点击原生 GUI `Break` 后计数停在 `3 -> 5 -> 5`（该次赋值记录 `(0 real changes made)`）。
   - **`log close _all` 后返回文本缺失尾标**：`Arm M` 中 `log close _all` 后返回 `rc = 0`，但 MCP 返回输出缺失 `TAIL_MARKER_NON_ECHO`。
   - **本地桥 `1 MiB` 正文上限**：`64K / 106K / 256K` 编号载荷通过；`1M` 与 `2M` 触发本地桥 `BRIDGE_LIMIT_1MIB` 拒收。
   - **macOS 原生 GUI 直接导出 PNG 返回 `r(1)`**：在挂载的 macOS GUI 中直接 `graph export "g1.png"`、`"g2.png"` 返回 `r(1)`（直接导 `SVG` 通过）。
   - **默认 `llm push` 清空活动 `e()`**（需显式加 `, keep` 保留）。
   - **自定义许可证（`NOASSERTION`）且默认全局安装改配置**：早期默认全局安装会修改 `profile.do` 与 `ado/plus`；在隔离根目录运行时，观测的 `ado/plus` 目录 `695` 项清单前后摘要一致。

4. **`Stata Workbench Shared Session`（`v0.2.2` 候选版 `Build 12` 与 `Build 13`）实测确认的 5 项能力**：
   - **`110/110` API `Stop` 状态探针还原（`Build 12`）**：在已保存、未修改的 10 万行基线上，A/B 两轮 API `Stop`（`stopByPerson=false`）后 worker 返回 `EXECUTION_UNCONFIRMED_NO_RETRY`，会话保持暂停直至显式执行 `continue`，`110/110` 行 TSV 状态探针前后一致（`S3_PRE.tsv == S3_POST.tsv`，实测覆盖活动帧/`c(filename)`/`c(changed)`、`datasignature`、中文标签、前 `1,000` 行 `y` 值、辅助帧 `fr_aux`、活动模型及已存模型 `m1`/`m2` 的 `e(cmd)`/`e(depvar)`/`e(N)`/`e(b)`/`e(V)`/10 万行 `e(sample)` 掩码、`$WB_JOINT_TAG` 与 `scalar(__joint_nonce)`），切空目录 `continue` 返回 `HTTP 200`（`0` 次误报 `507`）。*（人工 UI `Stop` 的 `STOPPED_NO_RETRY` 条件、未纳入探针的一般 `r()`/随机种子/任意矩阵及 Stata 内存外的磁盘写入不在该 `110` 项范围内。）*
   - **热调用客户端中位耗时跨批描述性对比（`Build 12`）**：对比 `Arm W1`（`v0.2.1`）与 `Build 12`（跨批次分块顺序测量），客户端中位数在 `s1_light.do` 上相差 `-70.53%`（`5,218.03 ms` → **`1,537.97 ms`**，P90 `1,739.52 ms`，`n = 10`），在 10 万行回归 `s1_reg.do` 上相差 `-73.96%`（`5,208.61 ms` → **`1,356.32 ms`**，P90 `1,531.30 ms`，`n = 5`）。`v0.2.2` 实现了精确完成标记直通释放，但上述跨批次描述性差值不单独归因于单一机制。
   - **`64K–2M` 编号载荷比对与 `log close _all` 尾标保留（`Build 12`）**：剔除命令回显并仅剥除起始 SMCL `{txt}` 前缀、保留原换行（不做断行拼接修复）后，`64K / 106K / 256K / 1M / 2M` 五档 UTF-8 字面字节全部匹配（`joined = 0/0/0/0/0`），`discard`、`clear all`、`log close _all` 均保留 `1/1` 非回显尾标。
   - **macOS 命名 `PNG`/`SVG` 导出（`Build 12` 全矩阵 + `Build 13` 冒烟）与 `putdocx` 私有暂存插图（`Build 13`）**：`Build 12` 经 `scripts/mac/png_compat_transform.js`（SVG→`sips` PNG）与原生 SVG 通过正反序、引号/动态宏、单双空格相邻路径及无 `replace` `r(602)` 全矩阵；更新辅助脚本后，`Build 13` 通过 `D3` 多空格 PNG/SVG 冒烟，并实测 `8` 份新建 `.docx`（`10` 张内嵌 PNG/SVG 图 + `1` 份既有 `r(602)` 拒写对照）在 `0700` 私有暂存下逐字节匹配，所测 `c(rngstate)` 零变化。
   - **`propose-edit` 只写 `.do` Diff 门禁、`20 GB` `fs.statfsSync` 磁盘准入保护与 `AGPL-3.0-or-later` 开源可核查**：离线套件通过 `14` 项 Diff 单测（`test_acceptance_diff`，属 `8 + 20 + 14 = 42` 项 Mac 验收程序脚本检查）+ `16` 项 VSIX UI 完整性检查（`Accept` 仅写盘不自动运行 Stata；真人点击 `Accept/Reject` 另计）；`Build 12` 与 `Build 13` 运行前后观测的 `ado/plus` 目录 `695` 项清单摘要一致（`Build 12`/`Build 13` 未独立采样 `profile.do`；`W1` 两个受查 `profile.do` 路径在前后采样点均不存在），关窗后 `+5s` 与 `+30s` 观测时点均为 `0` 残留 Mac Stata 进程或监听端口。

---

## 二、S1 热调用客户端中位耗时表（跨批次按工具分块顺序测量，单位 `ms`）

*每组剔除前 `2` 次预热；因 `Arm M`/`Arm W1`、`Arm W2` 与 `Build 12` 分批按块顺序执行、未做随机交错或单变量消融，各列差值仅作描述性对照。*

| 载荷（`StataNow 19.5 MP`） | `mhjung 0.15.0` (`Arm M`) | `Workbench v0.2.1` (`Arm W1`) | `v0.2.2 build-08-r3` (`Arm W2` 参考) | `Workbench v0.2.2 Build 12` | `Build 13`（同 `dist/extension.js`） |
| --- | ---: | ---: | ---: | ---: | --- |
| `s1_light.do` (`n=10`) | `1,291.98`（桥内 `423.15`） | `5,218.03` | `5,494.83` (`n=10`) | **`1,537.97`** (P90 `1,739.52`，较 `W1` `-70.53%`) | `未复跑` |
| `s1_reg.do` 十万行回归 (`n=5`) | `1,910.96`（桥内 `551.99`） | `5,208.61` | `5,506.35` (`3/5` 触预算上限) | **`1,356.32`** (P90 `1,531.30`，较 `W1` `-73.96%`) | `未复跑` |

---

## 三、分场景 macOS 实测对照表

| 场景 | `mhjung0822/stata-mcp 0.15.0` (`Arm M`) | `Stata-Workbench v0.2.1` (`Arm W1`) | `Stata-Workbench v0.2.2`（按 `Build 12` / `Build 13` 分列） |
| --- | --- | --- | --- |
| **许可证与可审计性** | 自定义许可（`NOASSERTION`；编译二进制 + JAR + HelpDB） | `AGPL-3.0-or-later` | **`AGPL-3.0-or-later`**（`482` 包条目，`151/151` 运行时身份检查） |
| **观测的 `ado/plus`（`695` 项清单摘要）与 `profile.do`** | 隔离根目录运行：`695` 项清单前后摘要一致（早期默认全局安装曾改动 `profile.do`） | `695` 项清单前后摘要一致；两个受查 `profile.do` 路径在前后采样点均不存在 | **`B12` 与 `B13` 观测的 `695` 项清单前后摘要一致**；`B12`/`B13` 未独立采样 `profile.do` |
| **S0 `/tmp` 软链工作区与越界拒派** | `不适用`（原生 Stata GUI） | **FAIL**：`/tmp` 软链误判越界 | **`B12` PASS**（`/tmp` 与 `/private/tmp` `HTTP 200`；越界逃逸 `HTTP 409`，`payloadDispatched=false`）；`B13` `未复跑` |
| **S2 共享活内存接力** | **PASS**：双端接力 `mismatch=0`（`llm push` 须加 `, keep` 保 `e()`） | **PASS**：十万行双 CLI 接力 `mismatch=0`，保 `e()` | **`mac-08` 74 行 `sysuse auto` 真人 `Run Current File` → Agent 接力 PASS**（导出 `e(b)` SHA 全等）；十万行双 CLI `S2` 在 `B12`/`B13` `未复跑` |
| **S3 中途 `Stop` 与 `110` 行 TSV 状态探针** | 本轮桥未暴露 `Stop`（回滚未在本组验证；历史 GUI `202` `3->8->12`、另次 GUI `Break` `3->5->5` `0 real changes`，未见恢复机制） | **FAIL（`20/110` 同、`23` 异、`67` 缺）** | **`B12` API `Stop` PASS（已保存未修改基线上 A/B 两轮 `110/110` TSV 探针全匹配，`EXECUTION_UNCONFIRMED_NO_RETRY`，暂停至 `continue`，空目录续跑 `HTTP 200`）**；`B13` `未复跑` |
| **S4a 编号大载荷比对（`64K–2M`）** | `64K/106K/256K` 通过；**`1M/2M` 触本地桥 `BRIDGE_LIMIT_1MIB` 被拒** | `64K/106K` 通过；**`256K/1M/2M` `-1` 字节（LF）** | **`B12` PASS（至 `2 MiB` 五档 `joined=0/0/0/0/0`）**：剔除命令回显与起始 `{txt}`、保留原换行后 UTF-8 字面字节全匹配；`B13` `未复跑` |
| **S4b 含错误恢复连续 20 步序列** | **PASS (`20/20`)** | **PASS (`20/20`)** | `B12` / `B13` `未复跑` |
| **S4c 忙态拒派与忙态 `getHelp`** | **PASS**：第 2 执行桥内 `0.683 ms` 拒派；**同轮忙态 `getHelp` 桥内 `109.68/128.29 ms`（客户端 `990/2188 ms`；历史 GUI 探针 `7.13 ms`）** | 忙态 `BLOCKED_NO_DISPATCH` 通过；忙态 Help `不适用` | `B12` / `B13` `未复跑`（零引擎本地 `.sthlp` 读取器计划纳入 `v0.3`） |
| **S4d 错误码保真** | **PASS**（`r(111)`、`r(459)`、`r(9)` + `42` 恢复） | 日志可识别（`111`、`459`、`9`） | **`B12` PASS（`exit 459`）**：`HTTP 500 STATA_ERROR` 在 `7` 层全一致 + `42` 恢复；`B13` `未复跑` |
| **S4e `discard` / `clear all` / `log close _all`** | 前两项通过；**`log close _all` 返 `rc=0` 但缺 `TAIL_MARKER_NON_ECHO`** | **PASS**（`1/1` 保尾标） | **`B12` PASS**：`discard`、`clear all`、`log close _all` 均 `1/1` 保留非回显尾标；`B13` `未复跑` |
| **S5 macOS 命名 `PNG` & `SVG` 导出** | `SVG` 通过 + `566–604 B` JSON；**GUI 直导 `PNG` 返 `r(1)`** | **FAIL**：命名 PNG 覆盖错图与 SVG `r(693)` | **`B12` PASS 命名导图全矩阵**（经 SVG→`sips` PNG 与原生 SVG：正反序、宏、单双空格、无 `replace` `602`）；**`B13` PASS `D3` 多空格 PNG/SVG 冒烟**（全矩阵 `未复跑`） |
| **DOCX 报告嵌图（`putdocx`）** | `未测` | 同轮 `未测` | **`B13` PASS**：`8` 份新建 `.docx` / `10` 张内嵌 PNG+SVG 图 + `1` 份保留 `602` 对照（`0700` 暂存，所测 `c(rngstate)` 零变化） |
| **S6a 中文 + 空格 + `$MACRO` 路径** | 暖机残留宏首跑 `r(3498)`，清宏后通过 | **PASS**（首跑通过） | **`B12` PASS**（首跑通过，字面 `$WBPROBE` 未被误展开）；`B13` `未复跑` |
| **S6b `propose-edit` 只写 Diff 门禁** | `不适用` | 内置 `propose-edit` Diff 门禁 | **离线 PASS**：`14` 项 Diff 单测（属 `8+20+14=42` 项 Mac 验收程序检查）+ `16` 项 VSIX UI 检查（约束 `propose-edit` 通道；真人点击 UI 另计） |
| **S8 进程 RSS / 退出清场** | **三进程空闲 `157.4–157.5 MiB`；压测后单次 `240.94 MiB`** | 宿主 + 后端约 `~1.32 GiB`（`W1` 样本） | **清场 PASS（`B12` 与 `B13` 在 `+5s`、`+30s` 观测时点 `0` 残留引擎/端口）**；连续 RSS `未复跑` |

---

## 四、五项目源码核读对照总览与 GitHub API 元数据快照（`2026-12-18T17:28:34Z`）

| 项目 | 默认分支提交与 UTC 提交时间 | 许可证（仓库清单 / GitHub API） | 星标 (`2026-12-18`) | 外部 AI 命令运行位置 | 运行前检查点 `Stop` 还原 & 只写 Diff 门禁 |
| --- | --- | --- | ---: | --- | --- |
| **[`lzhs1995/stata-workbench-shared-session`](https://github.com/lzhs1995/stata-workbench-shared-session)** | [`fb31e67`](https://github.com/lzhs1995/stata-workbench-shared-session/commit/fb31e67c87dae733c27e4a851a12a9ac2aa8b04b)（`2026-12-16T21:41:39Z`）；被测 `v0.2.2` `B12`（`72a7487`）/ `B13`（`44ca389`） | `AGPL-3.0-or-later` / `AGPL-3.0` | 2 | `tools/workbench_agent.py` → 鉴权回环 bridge → 当前可见 VS Code 窗口的 `pystata` 会话（`<= 2` 窗） | **已保存未修改基线上 `110/110` API `Stop` TSV 探针还原（`B12`，`EXECUTION_UNCONFIRMED_NO_RETRY`，暂停至 `continue`）** + **`propose-edit` 只写 Diff** |
| **[`mhjung0822/stata-mcp`](https://github.com/mhjung0822/stata-mcp)** | `0.15.0` @ [`2bd0933`](https://github.com/mhjung0822/stata-mcp/commit/2bd093323f557d7f11580559bf7cde5adfa097c6)（`2026-12-13T14:19:17Z`） | 自定义许可 / `NOASSERTION` | 2 | 本地 Go MCP 服务 + Java 桥 → 已打开的原生 `StataMP` 桌面 GUI 窗口 | 未见运行前状态恢复机制（本地桥未暴露 `Stop`；无编辑器 Diff 门禁） |
| **[`ZihaoVistonWang/stata-all-in-one`](https://github.com/ZihaoVistonWang/stata-all-in-one)** (`SAiO`) | [`5153089`](https://github.com/ZihaoVistonWang/stata-all-in-one/commit/51530896cdb209f2c0db657009ee1f545c21464e)（`2026-11-27T09:10:44Z`，`package.json` `0.3.18`；最新 Release `0.3.17`） | MIT + 第三方说明 / `NOASSERTION` | 52 | `Stata-AI-Skill` 本地 Rust HTTP 服务（`127.0.0.1:19522`），与 VS Code C++ 内嵌控制台为两套独立运行时 | 仅控制台中断；无检查点还原与 `propose-edit` Diff 门禁 |
| **[`tmonk/stata-workbench`](https://github.com/tmonk/stata-workbench) + [`tmonk/mcp-stata`](https://github.com/tmonk/mcp-stata)** | `stata-workbench` [`d36f7be`](https://github.com/tmonk/stata-workbench/commit/d36f7be03711fe47eb5c7cecc0048f0fa49ab825)（`2026-05-10T10:21:53Z`）· `mcp-stata` [`a2f9c4a`](https://github.com/tmonk/mcp-stata/commit/a2f9c4abc2c7662e73684f8cf954895c6806ea27)（`2026-05-11T08:17:45Z`） | `AGPL-3.0-or-later` / `AGPL-3.0` | 33 / 93 | 外部 MCP 宿主另起独立 stdio `mcp-stata` 进程（与扩展内 `mcp-stata` 分离） | 基础中断；无 `110/110` 检查点还原与 `propose-edit` Diff 门禁 |
| **[`hanlulong/stata-mcp`](https://github.com/hanlulong/stata-mcp)** | [`5b053cb`](https://github.com/hanlulong/stata-mcp/commit/5b053cb63e7dfaa095a495fc8fc45683530b213b)（`2026-11-07T18:52:23Z`） | `MIT` / `MIT` | 539 | `localhost:4000` HTTP MCP：省略 `session_id` 进入 `"default"`；传具名 `session_id` 另起独立 worker（配置上限 `100`） | 支持停止执行；无终端归属卡片、无检查点还原、无只写 Diff 门禁 |
