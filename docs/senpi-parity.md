# senpi parity

How this plugin's todo and goal compare with senpi at commit `fd94da8ccd`
(`packages/coding-agent/src/core/extensions/builtin/todotools` and `.../goal`), on opencode 2.5.1.

- **match**: same text or same rule.
- **adapted**: same intent, reshaped for an opencode v2 plugin; the reason says what changed.
- **skipped**: not ported; the reason says why.

## Todo

| senpi file / behavior | Plugin file | Status | Reason |
|---|---|---|---|
| `prompt.ts` `TODO_TOOL_DESCRIPTION` | `src/todo/prompt.ts` | match | Verbatim; `test/fixtures/senpi-prompts.json` holds the shipped copy. |
| `prompt.ts` `TASK_MANAGEMENT_SECTION` (default "diet" section) | `src/todo/prompt.ts`, `src/todo/system.ts` | match | Added to the system prompt of every request whose tools include `todo`. |
| `prompt.ts` `FULL_TASK_MANAGEMENT_SECTION`, `presetOwnsTodoRules` | none | skipped | Both depend on senpi prompt presets; opencode has none, so the default section applies. |
| `tools/todo.ts` parameter schema and field descriptions | `src/todo/prompt.ts` | match | Same fields and wording as JSON Schema; `op` stays optional so a call without it can be inferred. |
| `tools/todo.ts` prompt snippet and guidelines | `src/todo/prompt.ts`, `src/todo/system.ts` | adapted | opencode has no per-tool guideline slot, so they follow the section under `## todo`. |
| `normalize.ts` `prepareTodoArguments` (before schema validation) | `src/todo/tool.ts`, `src/todo/normalize.ts` | adapted | Runs in the tool `execute.before` hook, which opencode runs before validating input. |
| `normalize.ts` `normalizeTodoParams` (op inference, aliases, blank padding) | `src/todo/normalize.ts` | match | Ported unchanged. |
| `fuzzy-match.ts`, `todo-resolution.ts` (`[auto-matched]`, "Did you mean") | `src/todo/fuzzy.ts`, `src/todo/operations.ts` | match | The ambiguity hint names `/todo` instead of `/todo edit`, which is not ported. |
| `todo-operations.ts` (duplicate merge on init, append without a phase) | `src/todo/operations.ts` | match | Ported unchanged. |
| `todo-query.ts` | `src/todo/operations.ts`, `src/todo/state.ts` | match | Ported unchanged. |
| `todo-format.ts` `formatSummary` with `Ask:` / `Now:` / `Next:` | `src/todo/rendering.ts` | match | Every result and error opens with the three lines. |
| `todo-format.ts` handoff cues | none | skipped | The cue names the Ask / For you handoff block of senpi's prompt. opencode's prompt has no such block, and senpi sends no cue for prompts without one. |
| `todo-ask.ts` `captureListAsk` | `src/todo/ask.ts` | adapted | Reads opencode user messages: the first list anchors to the first request, a later list to the newest. The compaction restore request is not needed because the list lives in plugin storage. |
| `todo-storage.ts` (branch entries) | `src/todo/reader.ts` | adapted | The list is kept in plugin storage per assistant message, so revert, fork and compaction keep it consistent. |
| `first-turn.ts` `FIRST_TURN_REMINDER` | `src/todo/first-turn.ts` | match | Verbatim text. |
| `first-turn.ts` gate (first typed request, not a question or exclamation, not after synthetic input) | `src/todo/first-turn.ts` | adapted | Placed by the `context` hook right after the first request on every request of the session, the way senpi's persisted reminder stays in history. |
| `first-turn.ts` forced `tool_choice` | none | skipped | opencode 2.5.1 request options have no tool choice, so the reminder is the only nudge. |
| `todo.firstTurnPlan` setting, print/json mode gate | none | skipped | No plugin setting or run-mode signal for this in opencode. |
| `commands.ts` `/todo` view, append, start, done, drop, rm, help | `src/todo/command.ts` | adapted | Output is a TUI toast. A user edit leaves senpi's hidden note to the model as a synthetic message that waits for the next turn. |
| `commands.ts` `/todo edit`, `copy`, `export`, `import` | none | skipped | A server plugin has no editor overlay or clipboard, and it serves many directories, so `TODO.md` has no single base path. |
| `markdown.ts` | `src/todo/markdown.ts` | adapted | Only `phasesToMarkdown`, which `/todo` uses; the parser served the skipped verbs. |
| `todo-widget.ts`, `todo-widget-component.ts` | `src/tui/sidebar.tsx`, `src/tui/rows.ts` | adapted | The opencode sidebar Todo block shows the active phase and its tasks. |
| `session-working.ts` (paused title) | none | skipped | Needs senpi's session liveness watcher. |
| `native-todo-mirror.ts` (Cursor `todos`) | none | skipped | Specific to the Cursor provider. |
| Adopting todo results run on another process ("hands") | none | skipped | opencode has no remote tool execution. |

## Goal

| senpi file / behavior | Plugin file | Status | Reason |
|---|---|---|---|
| `transitions.ts` | `src/goal/transitions.ts` | match | Same allowed transitions per source and same errors. |
| `todo-gate.ts` completion error, `todoResultAddsOpenTasks` | `src/goal/gate.ts` | match | Same text; `test/fixtures/senpi-todo-gate.json` holds it. |
| `todo-gate.ts` stale-goal reminder | `src/goal/gate.ts` | adapted | Says a new goal "replaces" the completed one: goals are not archived here. |
| `validation.ts` 4,000 code point cap, cut at the nearest whitespace | `src/goal/validation.ts` | match | Same cap and lookback. |
| `validation.ts` side file with the full objective | `src/goal/validation.ts`, `src/goal/tools.ts` | adapted | The marker and notice say the full text is not kept; plugin storage is not something the model can read. |
| `tool-registration.ts` `update_goal`, `get_goal` descriptions and checks | `src/goal/tools.ts` | match | Same text and the same reason rules. |
| `tool-registration.ts` `create_goal` description | `src/goal/tools.ts` | adapted | Drops the side file and archive wording. |
| `prompt.ts` continuation prompt | `src/goal/prompt.ts` | adapted | Same text with the permission-exclusion clause. Drops the `stop_session` bullet (no such tool) and names opencode's `question` tool. |
| `prompt.ts` GPT-6 Astra prompt | `src/goal/prompt.ts` | match | Chosen from the session's model id with senpi's matcher. |
| `prompt.ts` generic stall notice | `src/goal/prompt.ts` | match | Same text. |
| `prompt.ts` stall notice for live channels | none | skipped | Its advice names senpi tools (`bash_output`, `task_output`, `eval`). |
| `prompt.ts` output-length recovery prompt | none | skipped | No plugin hook sees a length-cut response. |
| `todo-owed-backstop.ts` reminder text, two-reminder cap, reset on a closed task | `src/goal/backstop.ts` | match | Same text, cap and reset rule; the stop notice points at `/todo done` and `/todo drop`. |
| `todo-owed-backstop.ts` suppressions | `src/goal/continuation.ts`, `src/goal/backstop.ts` | adapted | Child sessions, background work, the `backstop: false` option, question tool calls and a closing question are honored. opencode's idle hook never runs after an interrupt or failure. Run mode and length-cut checks have no opencode signal. |
| `continuation.ts`, `agent-end-continuation.ts` | `src/goal/continuation.ts` | adapted | Continues from opencode's `experimental.idle` hook. A goal is blocked after 8 unchanged rounds or 60 rounds without progress. |
| `command.ts`, `command-registration.ts` `/goal` | `src/goal/command.ts` | adapted | Follows opencode's built-in `/goal` syntax (`pause`, `resume`, `clear`). A new objective replaces the goal without a confirm dialog, which a server plugin cannot show. |
| `store.ts`, `persistence.ts`, `goal-file-lock.ts` | `src/goal/store.ts` | adapted | Plugin storage under one server process instead of locked files; no archive. |
| `stop-pause.ts`, `direct-input-lifecycle.ts` | `src/goal/continuation.ts` | adapted | A user interrupt or a failed session pauses the goal, and a new message resumes one blocked by the round caps. |
| `session-start-continuation.ts`, `reload-reengagement.ts`, `continuation-recovery.ts` | `src/goal/continuation.ts` | adapted | An active goal found after a server restart is paused with its reason instead of re-engaged. |
| `ui.ts`, `renderers.ts`, `format.ts` | `src/tui/sidebar.tsx`, `src/goal/compat-rpc.ts` | adapted | The sidebar Goal block and opencode's own goal indicator show the goal. |
| `cache-warm*`, `monitor-continuation*`, `provider-retry.ts`, `rpc-wait-surface.ts`, `wait-*`, `elapsed-ticker.ts`, `turn-end-liveness*`, `parked-wait.ts` | none | skipped | Tied to senpi internals with no opencode v2 equivalent; out of scope. |

## Explore

Compared with senpi's `packages/senpi-task/src/agents/builtin/explore.ts` at oh-my-openagent commit `3979885dd1`.

| senpi file / behavior | Plugin file | Status | Reason |
|---|---|---|---|
| `EXPLORE_AGENT.description` | `src/explore/prompt.ts` | match | Verbatim. |
| `EXPLORE_AGENT.prompt` | `src/explore/prompt.ts` | adapted | Verbatim except the tool names: `find` is opencode's `glob`, and the read-only bash broker line names `webfetch`, `websearch` and the read-only shell. The two LSP lines list only the registered `lsp_*` tools and lose their LSP wording when none is. |
| A separate `explore` agent | `src/explore/agent.ts` | adapted | opencode already ships an `explore` subagent; the plugin replaces its description and prompt instead of adding a second one. |
| `tools` allow list (`read`, `find`, `grep`, `ls`, `bash`, `lsp_*`) | `src/explore/agent.ts` | adapted | opencode's explore permissions stay for grep, glob, read, webfetch, websearch and external_directory, with no subagents; allow rules for the registered `lsp_*` tools go right after its deny-all, so user rules still come later. |
| Read-only bash broker | `src/explore/agent.ts` | adapted | opencode's explore allows every shell command, so the plugin replaces that rule with `shell` deny-all, allows for read-only commands (`ls`, `cat`, `head`, `tail`, `wc`, `rg`, `grep`, `find`, read-only `git` and `gh` subcommands, ...), and denies after them for their writing forms (any `>` redirect, `find -exec`/`-delete`, `rg --pre`, `git --output`, ...). opencode checks each command of a shell line on its own, and refuses a line its scanner cannot analyze (`eval`, ...). Checked by E2E scenario E14. |
| `x_search` denied, `executionMode: "in-process"` | none | skipped | No such tool or execution mode in opencode. |
| User override of the agent | `src/explore/agent.ts` | adapted | opencode applies `agents.explore` from the user's config after external plugins, so the user's `system`, `description` and `permissions` win; checked by E2E scenario E13. |

## LSP tools

senpi gets its LSP tools from oh-my-openagent's lsp daemon. This plugin ports the MIT [lsp-tools-mcp](https://github.com/code-yeongyu/lsp-tools-mcp) at commit `9cc6f75` instead, and follows senpi's `components/lsp/index.ts` for names and switches.

| senpi / lsp-tools-mcp behavior | Plugin file | Status | Reason |
|---|---|---|---|
| `lsp_diagnostics`, `lsp_goto_definition`, `lsp_find_references`, `lsp_symbols` | `src/lsp/tools.ts`, `src/lsp/register.ts` | adapted | lsp-tools-mcp's executors and descriptions, registered as native opencode tools instead of MCP tools; relative paths start at the session's directory. |
| `lsp_prepare_rename`, `lsp_rename`, `status` | none | skipped | Not requested; rename writes files, which does not fit the read-only explore agent. |
| LSP client, JSON-RPC transport, server manager, server definitions | `src/lsp/` | match | Ported; each plugin instance owns one manager and stops its servers on cleanup. |
| Process signal cleanup handlers | none | skipped | A plugin must not install SIGINT/SIGTERM handlers in the opencode host; the plugin cleanup stops the servers. |
| Cargo workspace root detection | `src/lsp/workspace-root.ts` | skipped | Needs a `cargo metadata` run and a TOML parser; the marker walk (`Cargo.toml`, `package.json`, `.git`, ...) still finds Rust roots in the common case. |
| `.codex/lsp-client.json` server config | `src/lsp/config-loader.ts` | adapted | Reads the `lsp` key of the opencode config files instead (same entry shape as opencode's `ConfigLSP` schema). |
| lsp-core project entries use the built-in command; omo-senpi warns about project-local commands | `src/lsp/config-loader.ts`, `src/lsp/tools.ts` | match | An `opencode.json` or `.opencode/opencode.json` found by walking up from the project may only tune a built-in server (`extensions`, `priority`, `initialization`, `disabled`). Its `command` and `env` are ignored, an entry for a server that is not built in is skipped, and each such entry logs one warning that tells the user to move custom commands to the global config. Only the global config directory, `OPENCODE_CONFIG` and `OPENCODE_CONFIG_CONTENT` may set them, since a repository cannot choose those. |
| `omo-senpi-lsp-tools-enabled` flag | `src/options.ts` | adapted | Plugin option `lsp.enabled`. |
| `omo-senpi-lsp-post-edit-diagnostics-enabled` flag | `src/options.ts`, `src/lsp/register.ts` | adapted | Plugin option `lsp.diagnostics` (default `true`); it is also off with `lsp.enabled: false` or `lsp_diagnostics` in `disabled_tools`. |
| Post-edit diagnostics (`post-edit-diagnostics.ts`, lsp-core `post-edit`) | `src/lsp/post-edit.ts` | adapted | Own implementation in opencode's tool `execute.after` hook: after `write`, `edit` or `patch` succeeds, each edited file (patch: added, updated and moved-to files) gets `lsp_diagnostics` with `severity: "error"`, and errors are appended as `LSP errors detected in <file>, please fix:`. In Code Mode the note also goes into the string output a script receives. A file type with no configured server is cached per session and a missing server is noted once; compaction clears the cache. senpi's widget, its install-decision guidance and its project / temp / agent-dir file classification are not ported, so a missing-server note is shown for any file location. Checked by E2E scenario E14. |
| Tool search exposure (`exposure: "search"`) | `src/lsp/register.ts` | adapted | The tools keep opencode's default Code Mode setting, so with Code Mode on they sit in its catalog and the model finds them with `search` and calls them through `execute`, like senpi's search exposure. |
| omo-opencode `disabled_tools` | `src/options.ts`, `src/lsp/register.ts` | adapted | Removes the named tools from the tool list; the explore prompt drops the missing `lsp_*` tools. |
