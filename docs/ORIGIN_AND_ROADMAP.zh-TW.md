# 專案緣起、四代演進脈絡與策略演進路線圖（2026.04 – 2026.12）

> **在已有 `tmonk/stata-workbench`、`hanlulong/stata-mcp` 與 `Stata All in One (SAiO)` 的情況下，為什麼要開發並維護本專案？**
>
> 因為在經濟學、社會學與公共政策實證研究中，若外部 AI 助手在**第二個隱藏的背景行程**裡執行 Stata，研究現場就會被一分為二：AI 讀不到你剛在主控台清理好的面板 `frames`、全域巨集與駐留在記憶體中的基準迴歸 `e(b)`；AI 跑偏或 Bootstrap 耗時過久時，你無法在不強制終止數十 GB 資料集的前提下軟中斷接手；未經審閱的自動改稿還可能靜默覆蓋正在除錯的 `.do` 腳本。
>
> **Stata Workbench Shared Session** 自第一天起便只圍繞一個核心初衷建構：
> **「VS Code 內的人機即時共享 Session —— 低延遲、無卡死、不篡改原始 `.do` 檔案、圖表輸出與原生 Stata 18 一致。」**

---

## 1. 四代演進工程紀實（2026 年 4 月 – 12 月）

| 演進代際 | 時期 | 核心里程碑與攻克的真實痛點 |
| --- | --- | --- |
| **第一代 · 實證痛點起源與壓測排雷** | 2026.04 – 2026.06 | 起源於在 Stata 18 MP 上執行 9,000+ 行縱向面板固定效應與因果中介 `.do` 流程。先後實測 `hanlulong/stata-mcp`（預設背景黑箱、大樣本面板迴歸遇 300 秒逾時斷線、實驗性終端橋出現 SSE 與日誌雙流重複交錯）與 `tmonk/stata-workbench`（外部 MCP 用戶端各自另起獨立 stdio Stata 行程、PyStata 日誌約 `106 KB` 處緩衝死鎖，以及極端負載下**未執行程式碼卻偽造 `ok: true, rc: 0` 的橋接失真缺陷**）。2026-05-16 對標學習 RStudio 生態代表專案 **IMNMV/ClaudeR**（同行程共享 `.GlobalEnv`），打通首版可見共享迴路橋與多工作階段註冊表原型，發布首個開源提交（`ab95d85`）。 |
| **第二代 · macOS 遷移與防偽守衛加固** | 2026.06 – 2026.09 | 告別原地手改已安裝擴充套件的脆弱維護模式，建立可重放原始碼修補鏈、`release/runtime-manifest.json` 與自動化 VSIX 驗簽門檻（`tools/verify_release.py`）。解決 SMCL 終端亂碼，落地三級執行守衛（`execution_guard.js`、`ack ≠ terminal`、`SUPERSEDED` 換代隔離）與 **`perRunCompletionMarkerVerified` 單次執行完成硬證據**（徹底根除偽報 `rc: 0`），補齊 macOS 自動化權限（`-1743`）顯式診斷（`v0.1.3-rc.7.39-public.2`）。 |
| **第三代 · 全鏈路實證重跑淬煉與雙機收口** | 2026.09 – 2026.10 | 以多章節縱向因果中介全量重現程式碼及雙平台 45 情境實體互動矩陣反向錘煉擴充套件（`rc.7.44 → rc.7.45`）。修復 Stata 輸出含紅字診斷但 `exit 0` 時誤報 HTTP 500 的缺陷、修復 macOS 單腳本命名圖形 `r(693)` 衝突，並實現自適應軟 `Stop` 還原預算（實測無損還原 160 個儲存估計結果與 80 張記憶體圖形）。 |
| **第四代 · 普通多視窗共管與只寫不跑 Diff 治理** | 2026.10 – 2026.12 | 原始碼級對標 **SAiO**（`ZihaoVistonWang/stata-all-in-one`）與 **IMNMV/ClaudeR**。徹底取消專用 `--user-data-dir` 隔離啟動門檻，升級為**日常普通 VS Code 視窗即開即用**（`v0.2.1` 候選版）：預設 `loadStataOnStartup = false` 零授權空占，支援**至多 2 個獨立並行共享視窗**（`~/.stata-workbench/sessions/<sessionId>.json` `0600` / Windows 擁有者 ACL + 動態迴路連接埠 + 關窗自動回收後端），落地人類軟 `Stop` 鎖定 `STOPPED_NO_RETRY`（須顯式 `continue`）、**`propose-edit` 原生唯讀 Diff 審閱**（未儲存髒緩衝區自動拒寫；`Accept` 只寫磁碟絕不偷跑 Stata），並提供面向各命令列 AI agent 的統一入口 `tools/workbench_agent.py`（`0.2.1` 候選版之各宿主實機驗收仍待完成）。 |

---

## 2. 「人機即時共享 Session」的 7 項操作化硬承諾

1. **同行程活記憶體零落盤連續接力** —— 研究者載入清理的資料集、`frames`、`global` 巨集/純量/矩陣、剛估完駐留在記憶體中的 `r()` / `e(b)` / `e(V)` 與命名圖形，AI 下一秒直接讀取接力；反之亦然，無需反覆透過磁碟 `.dta` 中轉重跑。
2. **全程同螢幕白盒串流可見** —— AI 提交的每一次執行皆即時串流呈現在同一個 VS Code `Stata Terminal` 與 `Stata Graphs` 面板中，並清楚標示執行主體徽章。
3. **真實實體就緒態（`trueReady`）與 FIFO 單飛佇列** —— 每個視窗嚴格單佇列依序執行，`ready / IDLE` 反映含日誌收尾與圖形匯出在內的真實就緒態。
4. **人類最高控制權：軟 `Stop` 保記憶體快照與 `STOPPED_NO_RETRY`** —— 點選 `Stop`（`□`）即軟中斷，對經核驗的 agent 執行會還原其執行前檢查點，同時鎖定 `STOPPED_NO_RETRY` 禁止 AI 自動重投，須經人類確認後顯式 `continue`。
5. **不篡改業務原件與只寫不跑 Diff 門檻（`propose-edit`）** —— 執行不修改使用者原始 `.do`；AI 提議改稿必須經 VS Code 原生 Diff 審閱，髒緩衝區自動拒寫，且 **`Accept` 僅寫入檔案、絕不自動觸發執行**。
6. **日常普通 VS Code 多視窗零設定隔離** —— 按需啟動至多 2 個完全隔離的共享視窗，關閉視窗 A 絕不影響視窗 B。
7. **跨宿主單次派發與防偽造科研回執** —— 每次執行最多 `1 POST / 0 自動重試`，僅在日誌尾部單次完成標記完整驗證時才判定 `PASS_VISIBLE_SHARED_RUN`。

---

## 3. 誠實工程自省與清晰產品邊界（不重複造輪子）

- **本專案的核心護城河**：在現有開源 Stata 工具中，本專案是目前**唯一**讓 VS Code 內的研究者與外部 AI Agent 在**同一個可見活 Stata 記憶體行程**中輪流協作、且具備軟 `Stop` 檢查點鎖與只寫不跑 Diff 把關的架構（將 `IMNMV/ClaudeR` 的即時同場協作體驗帶入 Stata）。
- **明確不重複造輪子的領域**：靜態 Stata 編輯器語言服務（語法突顯、自動完成、懸停說明、多層大綱摺疊）。推薦直接搭配 `Stata Enhanced` 等 MIT 靜態語言擴充套件使用，本專案專注深耕共享執行環境核心。
- **正優先消除的體驗毛刺**：`v0.2.1` 在可見 `Stata Terminal` 尾部仍會回顯內部完成標記與圖形清單控制行；`v0.2.2` 將實現顯示投影與原始稽核日誌分層，讓可見終端保持純淨。

---

## 4. 三方原始碼級共識演進路線圖（`v0.2.2 → v0.3 → v1.0`）

- **`v0.2.2`（清爽白盒終端淨化與零門檻上手）**：① 控制輸出顯示分層（消除終端內部探針刷屏，保留 `receipt` 防偽標記）；② 可摺疊 `[Human]` / `[Agent]` 歸屬卡片與一鍵 `Copy AI Setup Prompt`；③ 兩級帶外中斷狀態機（`L1/L2`）與大快照雙採樣磁碟容量守衛；④ 配套靜態語法擴充套件相容指南。
- **`v0.3`（活記憶體零副作用自省 `sfi`、統一歷史流、零自啟 MCP 轉發橋與免 Stata `.dta` 預覽）**：① 基於 Stata Python `sfi` 介面的零副作用活記憶體自省 `workbench_agent.py inspect`（不觸碰 `_rc / r() / e() / s()`）；② 單寫有界人機統一時間序日誌 `tail-history`；③ 僅轉發進現有可見視窗、絕不私起背景 Stata 的 `workbench-mcp-proxy`（預設回傳圖形引用而非 Base64 大圖）；④ 有界命名檢查點 `checkpoint / restore`；⑤ 免占 Stata 引擎的 `.dta`（117–119 格式）唯讀表頭與分頁預覽 + VS Code Marketplace / Open VSX 上架。
- **`v1.0`（可重現計量發表工作台閉環）**：① 整場人機協作實錄（HTML / Markdown / Jupyter Notebook）一鍵可審閱匯出；② 論文 `.docx` / `.tex` 三線表統計數值與 `PASS_VISIBLE_SHARED_RUN` 模型回執自動錨定對帳與批註回寫。
