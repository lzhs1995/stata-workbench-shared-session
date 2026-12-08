# Origin, Four-Generation Evolution, and Strategic Roadmap (2026.04 – 2026.12)

> **Why does this project exist alongside `tmonk/stata-workbench`, `hanlulong/stata-mcp`, and `Stata All in One (SAiO)`?**
>
> Because in empirical economics and social-science research, an AI assistant that runs Stata in a **second, hidden background process** breaks the interactive workflow: it cannot see the cleaned panel frames, macros, or baseline `e(b)` estimates already sitting in your live Stata memory, you cannot watch or soft-stop its run mid-iteration without killing your dataset, and unreviewed file edits can silently overwrite a working `.do` script.
>
> **Stata Workbench Shared Session** was built around one founding requirement:
> **"Human–agent real-time shared session inside VS Code — low latency, zero freeze, non-destructive `.do` execution, and graph output faithful to native Stata 18."**

---

## 1. Four-Generation Engineering Evolution (April – December 2026)

| Generation | Period | Milestone & Core Pain Points Solved |
| --- | --- | --- |
| **Gen 1 · Origin & Stress-Test Discovery** | 2026.04 – 2026.06 | Born while running 9,000+ line panel fixed-effects and causal-mediation `.do` pipelines on Stata 18 MP. Early trials of `hanlulong/stata-mcp` (black-box background runs, 300 s timeout drops on large longitudinal regressions, SSE/log duplication in experimental terminal bridges) and `tmonk/stata-workbench` (external MCP clients spawning isolated stdio Stata processes, `~106 KB` PyStata output buffer deadlocks, and a critical **bridge-fabrication bug** that returned fake `ok: true, rc: 0` when overloaded) motivated the first authenticated loopback visible-terminal bridge. Inspired on 2026-05-16 by studying **IMNMV/ClaudeR** (live `.GlobalEnv` sharing in RStudio), we prototyped a multi-session loopback registry and published the initial open-source staging commit (`ab95d85`). |
| **Gen 2 · macOS Migration & Anti-Fabrication Guards** | 2026.06 – 2026.09 | Replaced ad-hoc in-place patching with a reproducible source-patch pipeline, `release/runtime-manifest.json`, and automated VSIX verification (`tools/verify_release.py`). Eliminated SMCL garbling, added 3-tier execution cancellation (`execution_guard.js`, `ack ≠ terminal`, `SUPERSEDED` generation isolation), enforced **`perRunCompletionMarkerVerified`** single-run completion proof (permanently eliminating fake `rc: 0` reports), and added explicit macOS Automation (`-1743`) diagnostics (`v0.1.3-rc.7.39-public.2`). |
| **Gen 3 · Full-Pipeline Empirical Hardening** | 2026.09 – 2026.10 | Stress-tested across multi-chapter longitudinal causal-mediation replications and a 45-scenario cross-platform physical UI matrix (`rc.7.44 → rc.7.45`). Fixed false HTTP 500s when Stata printed red diagnostic text before exiting `0`, resolved macOS named-graph `r(693)` collisions, and introduced adaptive soft-`Stop` restoration budgets capable of recovering 160 stored estimates and 80 memory graphs cleanly across macOS and Windows. |
| **Gen 4 · Ordinary Multi-Window Sessions & Write-Only Diff Governance** | 2026.10 – 2026.12 | Benchmarked line-by-line against **SAiO** (`ZihaoVistonWang/stata-all-in-one`) and **IMNMV/ClaudeR**. Retired dedicated `--user-data-dir` profile launchers in favor of **ordinary VS Code windows** (`v0.2.1` candidate): `loadStataOnStartup = false` by default, up to **2 parallel isolated shared sessions** via `~/.stata-workbench/sessions/<sessionId>.json` (`0600` / Windows owner ACL) with dynamic loopback ports, human soft-`Stop` (`STOPPED_NO_RETRY` until explicit `continue`), **`propose-edit` write-only native VS Code Diff review** (dirty-buffer rejection; `Accept` writes disk only and never auto-runs Stata), and a unified CLI (`tools/workbench_agent.py`) for shell-capable AI agents (live host acceptance for the `0.2.1` candidate remains pending). |

---

## 2. What "Real-Time Human–Agent Shared Session" Actually Means (7 Operational Guarantees)

A true shared session is more than an HTTP endpoint around Stata. Every architectural decision in `v0.2.1` enforces seven concrete guarantees:

1. **Same-Process In-Memory State Continuity (Zero Disk Relay)** — Dataset frames, `global` macros, scalars, matrices, active `r()` / `e(b)` / `e(V)` estimates, and named memory graphs created by the researcher are immediately live for the AI agent's next turn, and models estimated by the agent can be inspected or plotted by the researcher on the very next line without saving and reloading `.dta` intermediates.
2. **Glass-Box Live Terminal & Graph Visibility** — Every agent run streams into the exact same VS Code `Stata Terminal` and `Stata Graphs` panels the researcher is watching, tagged with the agent's identity badge (`running · Claude Code`, `running · Codex`).
3. **True-Ready Single-Flight Queue (`trueReady`)** — Each window's Stata engine processes one request at a time in strict FIFO order. Status indicators reflect post-log and post-graph settlement (`trueReady`), preventing buffer deadlocks on multi-thousand-line `.do` scripts.
4. **Human Sovereignty: Soft-`Stop` Checkpoint Recovery & `STOPPED_NO_RETRY`** — Clicking `Stop` (`□`) interrupts execution softly; on a verified stop of an agent run it restores that run's pre-run checkpoint in the same Stata backend (no forced restart or reload of multi-GB panels) and locks the workflow into `STOPPED_NO_RETRY` (`paused`): agents are strictly prohibited from auto-retrying until the human issues an explicit `continue`. `Stata: KILL` remains a separate informed last-resort process-tree cleanup.
5. **Non-Intrusive `.do` Execution & Write-Only Diff Gate (`propose-edit`)** — Running a `.do` file never mutates the researcher's source file, and graph export matches native Stata 18 counts. When an agent suggests editing `.do`, `.ado`, or `.mata` files, VS Code opens a native read-only Diff (`Accept / Reject`): dirty unsaved editor buffers automatically reject overwrites, and **`Accept` only writes the file—it never triggers Stata execution**.
6. **Zero-Ceremony Ordinary Multi-Window Isolation** — Opening ordinary VS Code windows consumes zero Stata licenses until **Stata: Start Shared Session** is invoked. Opening a second VS Code window grants a second completely isolated shared session (own port, Bearer token, private runtime copy, temp/checkpoint directory); closing Window A cleanly reaps its backend without disturbing Window B.
7. **Host-Agnostic Single-Dispatch & Anti-Fabrication Receipts** — Any CLI or IDE agent connects via `tools/workbench_agent.py` under an at-most-`1 POST / 0 automatic retries` rule. Every run records a local receipt (`request.json`, exact `.do` bytes, `response.json`, `result.json`), certifying `PASS_VISIBLE_SHARED_RUN` only when the per-run completion marker is cryptographically matched in the log tail.

---

## 3. Candid Engineering Self-Audit & Clear Product Boundaries

### Where This Project Focuses (Not Reinventing the Wheel)
- **What makes this project unique (our core moat)**: Among open-source Stata integrations (`tmonk/stata-workbench`, `hanlulong/stata-mcp`, `SAiO + Stata-AI-Skill`), this is currently the **only** architecture where the researcher in VS Code and external shell/IDE AI agents take turns inside **the exact same visible, live Stata memory process** with soft-`Stop` checkpoint locking and write-only Diff governance—bringing the beloved **ClaudeR** (`IMNMV/ClaudeR`) live-console paradigm to Stata.
- **What we intentionally do NOT reinvent**: Static Stata editor language features (TextMate syntax highlighting, hover help, code completion, multi-level outline folding). Projects such as **Stata Enhanced** and **SAiO** already implement rich static language services under MIT licenses; instead of duplicating grammar engines, pair a Stata language extension for editing comfort while using **Stata Workbench Shared Session** as your live human–agent runtime.

### Known Rough Edges Being Addressed Next
- **Terminal control-footer verbosity (`v0.2.1` → fixed in `v0.2.2`)**: To verify per-run completion markers and graph manifests without modifying user `.do` files, `v0.2.1` echoes internal finalizer lines (`__codex_graph_*` / `___CODEX_RUN_DONE_*`) at the bottom of `Stata Terminal`. `v0.2.2` separates display projection from raw audit logs so the visible Terminal shows only clean research commands and output while receipts keep full verification markers.
- **Distribution friction (`v0.2.2 – v0.3`)**: Currently installed from verified release `.vsix` bundles with a local Python `mcp-stata 1.26.1` runtime; VS Code Marketplace / Open VSX publishing and one-click AI prompt copy are scheduled next.

---

## 4. Consensus Engineering Roadmap (`v0.2.2 → v0.3 → v1.0`)

Formulated through a multi-agent source-code review across the extension runtime (`dist/extension.js`, `scripts/`, `tools/`), `mcp-stata 1.26.1`, Stata's Python `sfi` API, and peer open-source designs (`SAiO`, `IMNMV/ClaudeR`, `tmonk/mcp-stata`, `hanlulong/stata-mcp`):

### `v0.2.2` — Clean Glass-Box UX & Zero-Friction Onboarding
1. **Control-Output Display Layering (Zero Terminal Probe Clutter)** — Tag internal finalizer and graph-manifest blocks with span/run metadata so the `Stata Terminal` webview renders only clean researcher/agent Stata output, while preserving raw SMCL completion markers on disk for `perRunCompletionMarkerVerified` (zero anti-fabrication regression).
2. **Collapsible `[Human]` / `[Agent]` Run Cards & One-Click `Copy AI Setup Prompt`** — Group runs by actor badge with safe collapse (never hiding errors or `Stop`) and add a toolbar button copying a static, token-free onboarding prompt for any AI host.
3. **Two-Tier Out-of-Band Interrupt State Machine & Explicit Peak-Disk Guards** — Formalize `L1` out-of-band break (`STOPPED_NO_RETRY` with verified pre-run snapshot scope) and `L2` human-approved generation rebuild on `continuity-lost` (verifying old worker exit before respawn so live engines never exceed the two-session cap), paired with double `statvfs` peak-space checks before large snapshots.
4. **Companion Language-Extension Pairing Guide** — Official tested pairing profiles with MIT Stata syntax/outline extensions without conflicting command registrations.

### `v0.3` — Live Memory Introspection (`sfi`), Unified Console History, Zero-Spawn MCP Proxy & Disk `.dta` Preview
1. **Zero-Side-Effect Live Memory Introspection (`workbench_agent.py inspect`)** — Query Stata's in-process Python **`sfi` API** (`Frame`, `Data`, `Macro`, `Scalar`, `Matrix`) inside the serialized worker thread to return paginated frames, `_N`, variable names/types/labels, and active `e(cmd)` / `e(N)` / `e(b)` metadata **without running Stata commands that mutate `_rc`, `r()`, `e()`, `s()`, sort order, or active frames** (inspired by `IMNMV/ClaudeR`).
2. **Unified Chronological Session Log (`workbench_agent.py tail-history`)** — Single-writer owner-only (`0600` / Windows owner DACL) bounded event stream (`runs/<sid>/unified-console.jsonl`) recording human and agent run metadata/summaries with cursor pagination and sensitive-token redaction, enabling an AI agent to diagnose a researcher's manual Stata error immediately without copy-pasting.
3. **Visible-Window `workbench-mcp-proxy` (Zero Background Stata Spawning)** — Thin stdio MCP adapter that forwards standard MCP tool calls into an already-open visible VS Code window via `verified_workbench.bind_session` (requiring explicit `session_id` whenever two windows are open, refusing cold-window auto-spawns, preserving `STOPPED_NO_RETRY`, and returning lightweight graph artifact references rather than context-bloating Base64 images per `ClaudeR Issue #29`).
4. **Bounded Named Checkpoints (`checkpoint / restore`)** — Opt-in versioned snapshots before high-risk `merge` / `reshape` / `drop` transformations with explicit restorable-scope manifests and disk-headroom admission gates.
5. **Zero-Stata `.dta` (Formats `117–119`) Read-Only Header & Paged Preview + Marketplace Release** — Inspect variable names, value labels, and paged rows of disk `.dta` files (with lazy `strL` and `.a–.z` extended-missing support, clearly badged as *Disk File* vs *Live Session Memory*) without consuming a Stata engine slot, alongside VS Code Marketplace and Open VSX distribution.

### `v1.0` — Reproducible Econometric Publication Workbench
1. **Auditable Full-Session Research Export** — Export an entire human + AI shared session (attributed code/output cards, vector SVG/PNG plots, dataset/code SHA-256 digests, and gap/stop markers) to standalone HTML, Markdown, or Jupyter Notebook archives (inspired by `SAiO`'s console export).
2. **Manuscript-to-Receipt Statistical Reconciliation & Comment Write-Back** — Anchor regression coefficients, standard errors, `p`-thresholds, and sample sizes `N` in `.docx` / `.tex` tables to verified `PASS_VISIBLE_SHARED_RUN` model receipts (`model + equation + parameter + sample + runId`), generating non-destructive review comments or diffs rather than blind numeric string replacements (inspired by `IMNMV/ClaudeR`'s `reconcile.R` / `writeback.R`).
