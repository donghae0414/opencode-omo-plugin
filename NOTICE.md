# Third-party notices

This package contains or is derived from the following third-party work, each used under its upstream license.

## opencode-todo-goal

Copyright (c) 2026 Dongwuk Yang. MIT License. Upstream v0.2.0 (commit 3291146): the todo and goal plugin this package grew from.

## senpi

Copyright (c) 2025 Mario Zechner (upstream pi-mono), Copyright (c) 2026 Yeongyu Kim and senpi contributors. MIT License. Upstream commit fd94da8ccd: todo tool prompt, schema, input normalization, fuzzy matching, Ask/Now/Next format, first-turn reminder, `/todo` command, goal prompts and rules, and the loop guard (`packages/coding-agent/src/core/extensions/builtin/loop-guard/`: thresholds, detectors, escalation and texts in `src/loop-guard/`; modified for opencode's `execute.before` hook, as each file's header says), and the rules injection (`packages/coding-agent/src/core/extensions/builtin/rules/`, vendored from code-yeongyu/pi-rules 0.2.0, and `builtin/rule-activation/`: the rule sources and order, frontmatter parser, glob matcher, block format, truncation and dedup keys in `src/rules/`; modified for opencode's `context` and `execute.after` hooks, as each file's header says). Upstream commit c9c559e711: the compaction policy (`packages/coding-agent/src/core/extensions/builtin/compaction/` and `packages/coding-agent/src/core/compaction/`: the summary prompts, task intent, thresholds, cut point, circuit breaker, summary retry, tool-result admission, context reduction, emergency prune and post-compaction restoration in `src/compaction/`; `packages/ai/src/utils/retry.ts`: the retry classifier in `src/compaction/retry.ts`). Modified for opencode's `compaction`, `generate`, `context`, `prompt` and `execute.after` hooks, as each file's header says. `src/compaction/register.ts` (the hooks) is this package's own MIT code.

## pi-todotools

Copyright (c) 2026 Yeongyu Kim. MIT License. Upstream commit 0cfa96b.

## oh-my-pi todo port (carried by pi-todotools and senpi)

Copyright (c) 2025 Mario Zechner, Copyright (c) 2025-2026 Can Bölük. MIT License.

## senpi explore and librarian prompts (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 3979885dd1, `packages/senpi-task/src/agents/builtin/explore.ts` and `librarian.ts`: the agent descriptions and prompts in `src/explore/prompt.ts` and `src/librarian/prompt.ts`, the only files of this package under that license. Modified: tool names adapted to opencode, and the LSP, ast-grep and broker lines built from the registered tools.

The `remote_research` broker in `src/librarian/broker.ts` is this package's own MIT code. Its allowlist and limits match senpi's read-only broker (`packages/senpi-task/src/runners/in-process/curated-readonly-bash.ts` at the same commit).

## senpi plan-consultant and plan-reviewer prompts (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 5579848571, `packages/senpi-task/src/agents/builtin/plan-consultant.ts` and `plan-reviewer.ts`: the agent descriptions and prompts in `src/plan-agents/plan-consultant.ts` and `src/plan-agents/plan-reviewer.ts`. Modified: in the plan-consultant prompt, tool names adapted to opencode (`find` to `glob`, the read-only `bash` broker to `remote_research`). The registration and the subagent-list hook in `src/plan-agents/register.ts` are this package's own MIT code.

## senpi ast-grep tools (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 3979885dd1, `packages/ast-grep-mcp/src/`: the tool schemas and descriptions, the three tool executors, the ast-grep runner, match normalization and pattern hints in `src/ast-grep/` (`tools.ts`, `search.ts`, `rewrite.ts`, `scan.ts`, `sg-runner.ts`, `normalize.ts`, `pattern-hints.ts`). Modified: native opencode tools instead of an MCP server, the workdir from the opencode session, and the binary from `@ast-grep/cli`. Each file's header names its changes.

## senpi ultrawork, gate-reviewer and ulw skills (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 3979885dd1:

- `packages/omo-senpi/skills/ultrawork/SKILL.md`: the `ultrawork` skill in `skills/ultrawork/SKILL.md`, whose body is the directive text. The file has no license header, because the plugin sends its text to the model unchanged. Modified: senpi tool names are replaced with opencode tools, and some lines are removed. `docs/senpi-parity.md` lists each change with the original text.
- `packages/omo-senpi/src/components/ultrawork/classify-input.ts`, `packages/omo-senpi/src/components/ultrawork/index.ts`, `packages/omo-senpi/src/components/skill-pointers/strip-quoted-regions.ts` and `packages/omo-senpi/plugin/scripts/embed-directive.mjs`: the keyword rules in `src/ultrawork/classify.ts`, and the directive loading and the reminder in `src/ultrawork/directive.ts`. The masking rules in `src/ultrawork/classify.ts` follow commit e702578 (the `not`, `instead of` and article negations).
- At commit e702578, `packages/omo-senpi/src/components/skill-pointers/index.ts` and `packages/omo-senpi/src/components/skill-pointers/pointer-text.ts`: the keyword table, the binding forms and the pointer text in `src/skill-pointers/pointers.ts`. Modified: only the `mass-ulw`, `ulw-plan` and `ulw-loop` targets, a skill that the `skill` tool can load is loaded with it instead of the read tool, eval cells are Code Mode `execute` programs, and the ulw-loop SDK sentence names the `ulw_loop` tool and `.opencode-omo/ulw-loop`.
- `packages/omo-senpi/src/components/todo-fanout-reminder/reminder.ts`: the todo fan-out reminder text in `src/ultrawork/directive.ts`. Modified: one line names opencode's `subagent` instead of categories.
- `packages/senpi-task/src/agents/builtin/gate-reviewer.ts`: the description and prompt in `src/gate-reviewer/prompt.ts`. Modified: the command line and the report path line.
- At commit 573e7885f6, `packages/omo-senpi/skills/ulw-loop/` (`SKILL.md`, `references/full-workflow.md` and `references/define-goal.md`): the `ulw-loop` skill in `skills/ulw-loop/`. Modified: the JS SDK calls are `ulw_loop` tool calls, senpi tool names are replaced with opencode tools, and the project folder is `.opencode-omo/`.
- At commit 573e7885f6, `packages/shared-skills/skills/ulw-execute/SKILL.md` as the senpi build (`packages/omo-senpi/plugin/scripts/sync-skills.mjs`) ships it: the `ulw-execute` skill in `skills/ulw-execute/SKILL.md`. Modified: senpi tool names are replaced with opencode tools, and the project folder is `.opencode-omo/`.

The skill files have no license header, because the plugin gives the text to the model unchanged. `docs/senpi-parity.md` lists each change with the original text.

`src/ultrawork/inject.ts` and `src/skill-pointers/inject.ts` (the prompt and context hooks) and `src/todo/fanout-reminder.ts` (the fan-out reminder hook) are this package's own MIT code.

## senpi ulw-plan skill and skill commands (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 5579848571:

- `packages/omo-senpi/skills/ulw-plan/`: the `ulw-plan` skill in `skills/ulw-plan/` (`SKILL.md`, the four files in `references/`, and `scripts/scaffold-plan.mjs` and `scripts/plan-templates.mjs`). The files have no license header, because the plugin gives the text to the model and runs the scripts as files, with no header added. Modified: senpi tool names are replaced with opencode tools (`task` with `subagent`, `task_send` with a `subagent` call that gives the `sessionID`, the `ast_grep` MCP server with the three `ast_grep_*` tools, the question tool with `question`, and `category=` with the category agents); the `Senpi Harness Tool Compatibility` sections are removed; the `required` field and the wait flags of the approval questions are removed; and the plan template's evidence path is `.omo/evidence/task-<N>-<slug>.<ext>`. `docs/senpi-parity.md` lists each change with the original text.
- `packages/omo-senpi/src/components/skill-commands/`: the `/ulw-plan` and `/ulw-execute` commands in `src/skills/command.ts`. Modified: omo changes the typed input `/<skill> args` to `/skill:<skill> args`. opencode has no `/skill:` input syntax, so the plugin registers two opencode commands. Each command sends the arguments as text and the skill as a `skills` attachment in a prompt to the same session. Only the two commands that the skill text uses are registered. As in omo, a user command with the same name wins, because opencode applies the config commands after the plugin commands.

## senpi comment-checker (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 3979885dd1, `packages/omo-senpi/src/components/comment-checker/` and `packages/comment-checker-core/src/`: the hook, the binary lookup, the checker runner and the patch parser in `src/comment-checker/` (`hook.ts`, `resolver.ts`, `runner.ts`). Modified: an opencode `execute.after` hook instead of a senpi `tool_result` handler, no binary download, a binary lookup limited to `OMO_COMMENT_CHECKER_BIN` and the npm dependency (no `PATH` or shared cache), and patch edits sent with their content. Each file's header names its changes.

## senpi plan gate (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 428ec99350, `packages/senpi-task/src/agents/invocation-guard.ts` and `packages/omo-senpi/src/components/task/skill-invocation-tracker.ts`: the plan-gated agent conditions, the verdict and its denial messages in `src/plan-gate/guard.ts`, and the session state and observation rules in `src/plan-gate/tracker.ts`. Modified: opencode `execute.after` results and prompt skill attachments instead of senpi `tool_result` and `input` events. Each file's header names its changes. `src/plan-gate/register.ts` (the hooks) is this package's own MIT code.

## senpi memory core (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit ceec5ecc4b:

- `packages/memory-core/src/`: the files in `src/memory/core/`, in the same layout, and the tests in `test/memory/core/` taken from the tests next to those files. Modified: the memory root is `~/.opencode-omo/memory` and is a function argument instead of `OMO_MEMORY_HOME`, the legacy slug directory rule and the post-commit mirror push are left out, and the projection sentinel is `opencode-omo-memory`. Each changed place has a comment.
- `packages/utils/src/home-directory.ts`: `src/memory/core/identity/home-directory.ts`, unchanged.
- `test-support/remove-tree.ts` (repository root): `test/memory/core/_support/remove-tree.ts`, unchanged.
- `packages/omo-senpi/src/components/memory/`: the tool texts and the session, projection, pin, read-version, consent and call-bound logic in `src/memory/` (`binding.ts`, `consent.ts`, `engine.ts`, `projection.ts`, `read-path.ts`, `read-versions.ts`, `sessions.ts`, `tool.ts`, `tool-call-bound.ts`), and the canonical-path rules of `project-memory-grants.ts` in `src/memory/permission.ts`; the facts extractor, its queue wiring, record tools, run storage, finalize and recovery in `src/memory/facts/`, the extractor launch and model choice in `src/memory/extractor.ts`, the journal projection in `src/memory/transcript.ts`, the agreements notice in `src/memory/notice.ts` the `/agreements` command in `src/memory/agreements-command.ts`, the memory commands (`commands/memory.ts`, `memory-unlock.ts`, `memfs*.ts`, `backup.ts`, `remember.ts`, `init.ts`, `recompile.ts`, `memory-repository.ts`, `facts*.ts`, `doctor*.ts`, `skill-frontmatter.ts`, `tokens.ts`, `args.ts`, `types.ts`, `repo.ts`, and `worker/failure-detail.ts`) in `src/memory/commands/` (all files but `register.ts`), and the notice lines and the nudge of `prompt-notice.ts`, `projection-pin.ts`, `projection-expiry.ts` and `nudge-wiring.ts` in `src/memory/notice.ts`, `src/memory/projection.ts` and `src/memory/nudge.ts`. Modified for opencode hooks, tools, sessions and `ctx.storage`, as each file's header says. The tests in `test/memory/notice-pin.test.ts`, `test/memory/notice-nudge.test.ts` and `test/memory/commands/` are taken from the tests next to those files and changed to drive the opencode hooks and commands.
- `packages/omo-senpi/src/components/memory/` (background reflection): the transcript journal wiring in `src/memory/journal-wiring.ts`, the memory and skill usage ledgers in `src/memory/memory-usage-*.ts` and `src/memory/skills-usage-*.ts`, the trigger, reflection, stale-holder, user-activity and live-session wiring in `src/memory/trigger-wiring.ts`, `src/memory/reflection-*.ts`, `src/memory/user-activity.ts` and `src/memory/session-context-resolver.ts`, the soul notice in `src/memory/notice.ts` and `src/memory/core/soul/watermark.ts`, the `/reflect` and `/sleeptime` commands in `src/memory/commands/`, the reflection worker (run machine, supervisor, spawn, finalization, completion records and renderers, health, park, remediation, model ladder, fork cost, model miss and preflight) in `src/memory/worker/`, the category resolution and model-error classifiers in `src/memory/worker/category/`, and the sandbox (`omo-native/` sandbox and trust-userns files) in `src/memory/sandbox*.ts`. Modified: the child is a detached `opencode run` instead of `senpi -p`, models and prices come from the opencode model list, and human notices are TUI toasts. Each changed place has a comment. The tests in `test/memory/worker/` and the reflection, journal, ledger and sandbox tests in `test/memory/` are taken from the tests next to those files.

`src/memory/register.ts` is this package's own MIT code. senpi's memory design is inspired by letta-code (Apache-2.0); senpi states that no letta-code source was copied.

## senpi workflow engine (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 26b30fd7af:

- `packages/senpi-task/src/dag/`: the workflow (DAG) engine in `src/workflow/engine/dag/`, unchanged except one import path in `held-trigger.ts`, and the engine tests, fixtures and harnesses in `test/workflow/engine/dag/`, with import paths adapted to the `test/` directory.
- `packages/senpi-task/src/` (`agents`, `isolation`, `lifecycle`, `manager`, `pause`, `runners`, `state`, `steering`, `store`, `tools/task`): only the declarations that the engine and its tests use, in the same layout under `src/workflow/engine/` and `test/workflow/engine/`. Modified: `CURATED_READONLY_AGENT_NAMES` lists the four agent names directly, and `createFsSkillLoader` searches the filesystem order plus the opencode skill list and the bundled skills, with the provenance, symlink and checked-read rules of `packages/skills-loader-core/src/`. `docs/senpi-parity.md` lists each copied declaration and each change.
- `packages/senpi-task/src/store/record-store.ts`, `state/record.ts` and the parse, write and lock files they use: the task record store in `src/workflow/engine/store/` and `src/workflow/engine/state/`, only the declarations the adapter and the tests use.
- `packages/omo-senpi/src/components/task/dag-*.ts` and `register-workflow-tool.ts`: the workflow runtime, recovery, wake and tool in `src/workflow/runtime/` and `src/workflow/tool/`, and their tests in `test/workflow/runtime/` and `test/workflow/tool/`. Modified for one opencode plugin that serves every session of a project: synthetic messages instead of the idle-injection coordinator, recovery at plugin start, opencode JSON Schema parameters, and the tool description's Code Mode and wake sentences. Each file's header names its changes.
- `packages/utils/src/logger.ts`: `src/workflow/engine/utils/logger.ts`, unchanged.
- `packages/senpi-task/src/manager/manager.ts`, `manager-outcome.ts` and `dag/recovery.ts`: the ownership rules, start queue, outcome handling and dropped-run recovery of the opencode session adapter in `src/workflow/adapter/` (`admission.ts`, `executions.ts`, `recovery.ts`, `task-manager.ts`, `task-records.ts`). Modified: the `TaskManager` contract runs on opencode sessions instead of senpi runners. Each file's header names its source.

`src/workflow/adapter/types.ts`, `src/workflow/adapter/opencode-sessions.ts`, `src/workflow/runtime/opencode-route.ts`, `src/workflow/runtime/logger.ts` and `src/workflow/register.ts` are this package's own MIT code.

## omo ulw-loop engine (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 573e7885f6:

- `packages/omo-codex/plugin/components/ulw-loop/src/`: the ulw-loop engine in `src/ulw-loop/engine/`, the 43 files that `packages/omo-senpi/bundle-inputs.json` lists. Modified: the project folder paths `.omo/ulw-loop` and `.omo/evidence`, with the messages that name them, are `.opencode-omo/ulw-loop` and `.opencode-omo/evidence` in `constants.ts`, `paths.ts`, `evidence-retention.ts`, `evidence-ignore.ts`, `plan-missing-recovery.ts`, `checkpoint-template.ts` and `status-next-actions.ts`. Each changed place has a comment. The other files are unchanged. The Codex-only files (the CLI, the Codex hooks and the spawn guards) are not copied.
- `packages/omo-codex/plugin/components/ulw-loop/test/`: the engine tests and fixtures in `test/ulw-loop/engine/`, the tests that cover only the copied files. Modified: imports from `bun:test` and the new paths, fixture paths, the project folder paths, bun's stricter `expect` types, a sorted directory listing, and separate `bun` processes instead of `vi.resetModules` in `plan-io-cross-process.test.ts`.
- `packages/omo-senpi/src/components/ulw-loop/sdk/` (`session-toolkit.ts`, `driver-goal.ts`, `driver-relation.ts`) and `packages/omo-senpi/src/components/evidence-retention/index.ts`, with their tests: the session toolkit in `src/ulw-loop/toolkit.ts`, the evidence retention in `src/ulw-loop/register.ts`, and `test/ulw-loop/register.test.ts`. Modified: the plan binds to the opencode session that calls the `ulw_loop` tool and to its directory instead of the senpi environment, the driver goal comes from this package's goal store, and the sweep runs on opencode's `session.created` event with the `evidence_retention_days` option, once for each directory in a server process and never for a child session. Each file's header names its changes.

The `ulw_loop` tool registration in `src/ulw-loop/register.ts` is this package's own MIT code.

## senpi mass-ulw skill (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 26b30fd7af, `packages/omo-senpi/skills/mass-ulw/`: the `mass-ulw` skill in `skills/mass-ulw/` (`SKILL.md`, `references/planning.md` and `references/library.md`). The files have no license header, because the plugin gives the text to the model unchanged. Modified: the JS SDK (`sdk.js`) and the saved-graph library (`library.js`) examples are replaced with `workflow` tool calls (`tools.workflow` in a Code Mode `execute` program), and the library steps (look up, key rotation, placeholders) are written as a Code Mode program; the Python cell paragraphs, the team lines and the mass research section are removed; eval cells, `monitor` and `task` are replaced with Code Mode programs, background shell commands and `subagent`; and the `required` field of the authorization question is removed. `docs/senpi-parity.md` lists each change with the original text.

## senpi review-work skill (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 5579848571, `packages/shared-skills/skills/review-work/SKILL.md` as the senpi build (`packages/omo-senpi/plugin/scripts/sync-skills.mjs`) ships it: the `review-work` skill in `skills/review-work/SKILL.md`. The file has no license header, because the plugin gives the text to the model unchanged. Modified: the `Senpi Harness Tool Compatibility` section is removed, the gate reviewer is `gate-reviewer`, and the web QA channel names browser automation instead of omowright. `docs/senpi-parity.md` lists each change with the original text.

## senpi eval-integrity, programming, remove-ai-slops and refactor skills (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 5579848571, `packages/shared-skills/skills/eval-integrity/`, `programming/`, `remove-ai-slops/` and `refactor/` as the senpi build (`packages/omo-senpi/plugin/scripts/sync-skills.mjs`) ships them: the four skills in `skills/eval-integrity/`, `skills/programming/` (`SKILL.md` and the 88 files in `references/` and `scripts/`; the build leaves out the six `*.test.ts` files), `skills/remove-ai-slops/` and `skills/refactor/`. The files have no license header, because the plugin gives the text to the model unchanged and the model runs the scripts as files. Modified: the `Senpi Harness Tool Compatibility` sections are removed (in `remove-ai-slops/SKILL.md`, `refactor/SKILL.md` and `programming/references/rust-ub/README.md`); `call_omo_agent` and `background_output` calls are `task` and `task_output` calls, and `bash(...)` calls are `shell(...)` calls; in `refactor`, the team mode section is removed and the rename lines use `lsp_find_references` with `edit` or `ast_grep_rewrite`. Apart from that section, `eval-integrity/SKILL.md` and the `programming` files are the senpi build text, unchanged. `docs/senpi-parity.md` lists each change with the original text.

`skills/programming/scripts/typescript/oxc/lint/oxlint-plugin/` is MIT (Copyright (c) 2026 T3 Tools Inc.), as its `LICENSE` file says; it ships unchanged.

## senpi git skill and git-master settings (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 5579848571: `packages/shared-skills/skills/git/SKILL.md` as the senpi build (`packages/omo-senpi/plugin/scripts/sync-skills.mjs`) ships it, in `skills/git/SKILL.md`; the git-master settings code (`packages/omo-senpi/src/components/git-master/`, `packages/omo-senpi/src/components/task/task-skill-loader.ts`, `packages/skills-loader-core/src/features/opencode-skill-loader/git-master-template-injection.ts`, `packages/omo-config-core/src/schema/git-master.ts`), in `src/git-master/` and the `git_master` option in `src/options.ts`; and the directive and component tests (`packages/omo-senpi/src/components/git-master/directive.test.ts`, `packages/omo-senpi/src/components/git-master/index.test.ts`), in `test/git-master/`. The skill file has no license header, because the plugin gives the text to the model unchanged. Modified: the eval cell examples are shell lines, the skill is loaded with the `skill` tool or the `read` tool, the env prefix block names only the `shell` line form, the settings are added to the `skill` tool result as well as the `read` result (after opencode's numbered frontmatter), and `include_co_authored_by` defaults to false. `docs/senpi-parity.md` lists each change with the original text.

## senpi debugging, data-scientist, lsp-setup and coding-agent-sessions skills (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 5579848571, `packages/shared-skills/skills/debugging/`, `data-scientist/`, `lsp-setup/` and `coding-agent-sessions/` as the senpi build (`packages/omo-senpi/plugin/scripts/sync-skills.mjs`) ships them: the four skills in `skills/debugging/` (24 files; the build leaves out `references/scripts/dap.test.ts`), `skills/data-scientist/` (11 files), `skills/lsp-setup/` (25 files) and `skills/coding-agent-sessions/` (53 files, with `scripts/vendor/surface/`; the build leaves out `scripts/tests/`, `.npmignore` and `agents/openai.yaml`). The files have no license header, because the plugin gives the text to the model unchanged and the model runs the scripts as files. Modified: the `Senpi Harness Tool Compatibility` sections and the team path of `debugging` are removed, one `coding-agent-sessions` sentence names a bun script instead of a js eval cell, `coding-agent-sessions/scripts/src/sources/opencode.ts` reads opencode's `session_v2` table before the `session` table (marked with a comment), and the OpenCode config row and the tool names in `lsp-setup/SKILL.md` name this plugin's `lsp` config key and `lsp_*` tools. `docs/senpi-parity.md` lists each change with the original text.

`skills/debugging/references/tools/dap.md` and `references/scripts/dap.mjs` state that their design follows the `debug` tool of oh-my-pi (github.com/can1357/oh-my-pi); they ship unchanged.

## senpi frontend and visual-qa skills (Sustainable Use License 1.0, with third-party content)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 5579848571, `packages/shared-skills/skills/frontend/` and `visual-qa/` as the senpi build ships them: the build first writes the third-party reference files (`packages/shared-skills/scripts/materialize-frontend-refs.mjs`, from the pinned submodules in `packages/shared-skills/upstreams/`), then `packages/omo-senpi/plugin/scripts/sync-skills.mjs` copies the skills. The two skills are in `skills/frontend/` (399 files, 148 of them written from the submodules; the build leaves out the `*.test.ts` files, `.gitignore` and `.npmignore`) and `skills/visual-qa/` (14 files; the build leaves out the `*.test.ts` files). The files have no license header, because the plugin gives the text to the model unchanged and the model runs the scripts as files. Modified: the `Senpi Harness Tool Compatibility` section of `visual-qa` is removed; the browser-capture sentences of `visual-qa/SKILL.md`, `frontend/SKILL.md` and `frontend/references/design/clone-from-url.md` and the omowright code of `visual-qa/references/browser-setup.md` are replaced with plain browser-automation sentences; two eval-cell sentences name a Code Mode `execute` program; the TUI capture command of `visual-qa/SKILL.md` names the capture pattern instead of the senpi repository script; the project folder in `visual-qa/SKILL.md` and `frontend/references/designpowers/` is `.opencode-omo/`; and `frontend/scripts/detect/render/renderer.ts` drops the last `;` of the content stress script (marked with a comment), because the Chrome backend of Bun.WebView refuses it. `docs/senpi-parity.md` lists each change with the original text.

The third-party content in `skills/frontend/` keeps its own licenses. `skills/frontend/ATTRIBUTION.md` (sections 1-7) and `skills/frontend/LICENSE-Apache-2.0.txt` ship unchanged and give the full notices:

- nexu-io/open-design commit 6afe7eae15 (Apache-2.0, Copyright 2026 Open Design contributors): the brand design-system files `skills/frontend/references/design/<brand>.md`, path-mapped copies of `design-systems/<brand>/DESIGN.md`. Brand names and trademarks belong to their owners.
- Leonxlnx/taste-skill commit b17742737e (MIT, Copyright (c) 2026 Leonxlnx): the taste and image-generation skill files in `skills/frontend/references/design/`.
- nextlevelbuilder/ui-ux-pro-max-skill commit f32d6a61cd (MIT, Copyright (c) 2024 Next Level Builder): `skills/frontend/references/ui-ux-db/` (scripts, data and README).
- Owl-Listener/designpowers commit cb00757da9 (MIT, Copyright (c) 2026 MC Dean): `skills/frontend/references/designpowers/vendor/`, with its `LICENSE`.
- pbakaus/impeccable commit 5e745ace7e (Apache-2.0, Copyright 2025 Paul Bakaus): the rules adapted in `skills/frontend/references/perfection/craft-floor.md`, `skills/frontend/SKILL.md` and `skills/visual-qa/SKILL.md`, and the detector rule logic reimplemented in `skills/frontend/scripts/detect/`.
- changeroa/StyleGallery commit 0bf928f626 (MIT, Copyright (c) 2026 IYEN): the `viewport-reflow` rule and the reflow pass in `skills/frontend/scripts/detect/`.

## comment-checker

Copyright (c) YeonGyu Kim. MIT License. The `@code-yeongyu/comment-checker` dependency provides the `comment-checker` binary; it is installed from npm, not copied into this package.

## ast-grep skill

Copyright (c) 2026 Yeongyu Kim. MIT License (`skills/ast-grep/LICENSE`). Upstream code-yeongyu/ast-grep-skill commit 3148c69, vendored through code-yeongyu/oh-my-openagent commit 3979885dd1 `packages/shared-skills/skills/ast-grep/`: every file in `skills/ast-grep/`, unchanged.

## ast-grep

Copyright (c) 2022 Herrington Darkholme. MIT License. The `@ast-grep/cli` dependency provides the `ast-grep` binary; it is installed from npm, not copied into this package.

## lsp-tools-mcp

Copyright (c) 2026 Yeongyu Kim. MIT License. Upstream code-yeongyu/lsp-tools-mcp commit 9cc6f75: the LSP client, server manager, server definitions and the four tools in `src/lsp/`. Adapted: native opencode tools instead of MCP, servers from the opencode config `lsp` key, no Cargo workspace detection, rename or status tools, and no process signal handlers. lsp-tools-mcp itself includes code adapted from codex-lsp and pi-lsp-client.

## opencode

Copyright (c) 2025 opencode. MIT License. Upstream commit 133aa05, for ported goal command parsing helpers.
