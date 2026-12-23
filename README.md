# opencode-omo-plugin

An [opencode](https://github.com/anomalyco/opencode) v2 plugin that brings omo-style agent workflow features to opencode.

> **Unofficial, not affiliated with oh-my-openagent/senpi. Inspired by them.**
>
> This is a personal learning project. It is not an official omo, oh-my-openagent, or senpi product and is not endorsed by their authors.

## Status

Built for opencode 2.5.1. Sixteen features so far, all following senpi:

- **todo**: a phased `todo` tool for the agent, plus a `/todo` command for you.
- **goal**: a goal the agent keeps working on until it is really done, with `/goal`.
- **explore**: opencode's built-in `explore` subagent gets senpi's explore prompt and senpi's read-only tool set: no shell, and the `gh`/`curl` broker for remote reads.
- **LSP tools**: `lsp_diagnostics`, `lsp_goto_definition`, `lsp_find_references` and `lsp_symbols` as native tools.
- **librarian**: a read-only `librarian` subagent for remote research. It has senpi's prompt and a `gh`/`curl` broker tool that uses no shell.
- **ast-grep tools**: `ast_grep_search`, `ast_grep_rewrite` and `ast_grep_scan` for structural code search and rewrites.
- **ultrawork**: type `ulw` or `ultrawork` in a prompt and the agent gets senpi's ultrawork directive as a hidden message. The directive is the body of the bundled `ultrawork` skill. A session that already loaded the skill gets only a short reminder.
- **skill pointers**: name `mass-ulw`, `ulw-plan` or `ulw-loop` in a prompt (for example `mass ulw`, `ulw plan`, `ulw-loop`) and the agent gets omo's hidden pointer to that bundled skill right before your message, after the ultrawork directive. A pointer asks the agent to load the skill only when you are asking to run it; a prompt that opens with a request such as `run mass ulw on ...` or `mass ulw 돌려줘` gets omo's binding `mass-ulw` mode block. Names in quotes, code, relayed reports, negations, longer identifiers and paths are ignored, as in omo, and subagent sessions get nothing. `skill_pointers: false` turns this off.
- **gate-reviewer**: a `gate-reviewer` subagent that audits finished work against its success criteria and writes a report.
- **bundled skills**: the `ast-grep`, `ultrawork`, `ulw-plan`, `ulw-loop`, `mass-ulw`, `ulw-execute`, `review-work`, `eval-integrity`, `programming`, `remove-ai-slops`, `refactor`, `git`, `debugging`, `data-scientist`, `lsp-setup`, `coding-agent-sessions`, `frontend` and `visual-qa` skills, loaded with opencode's `skill` tool. The `git` skill is omo's text with shell lines instead of eval cells, and the `git_master` option adds its settings to the text. The `eval-integrity`, `programming`, `remove-ai-slops` and `refactor` skills are omo's text; `programming` ships its references and scripts, and the model reads them from the skill directory. The `debugging`, `data-scientist`, `lsp-setup` and `coding-agent-sessions` skills are omo's text and ship their references and scripts; the model runs the scripts from the skill directory with `bun` or `uv` in the shell. In `lsp-setup`, the OpenCode config row names the `lsp` key of the opencode config files and the plugin's `lsp_*` tools. The `frontend` and `visual-qa` skills are omo's text and ship their references, scripts and third-party design references; the model runs the detect CLI with `bun` and the visual-qa evidence CLI with `node` in the shell, and captures pages with browser automation. The `review-work` skill is omo's text; the agent runs the manual QA on the real surface itself, then starts one `gate-reviewer` child to audit the work. The `ulw-execute` skill is omo's text; it runs a written plan with Boulder state in `.opencode-omo/boulder.json`, which the ulw-execute continuation reads. The `ulw-loop` skill is omo's text with its two references; it runs every loop step with the `ulw_loop` tool. The `mass-ulw` skill tells the agent how to plan, run and recover `workflow` graphs, and how to run a saved graph from `.opencode-omo/dags` by name.
- **skill commands**: `/ulw-plan <request>` and `/ulw-execute [plan-name]` send the arguments as text and the skill as an attachment, in the same session.
- **loop guard**: when the agent repeats the same tool call, it gets senpi's loop-guard reminder; when it keeps going, the call is blocked and then the turn is stopped.
- **compaction**: senpi's compaction policy: the summary prompt, the kept tail, the adaptive auto-compaction threshold, `/compact <instructions>`, and the tool-result reductions. opencode's own auto compaction stays as a safety net.
- **plan agents**: read-only `plan-consultant` and `plan-reviewer` subagents with senpi's prompts. They are not in the general agent list of the `task` tool, which names them in senpi's two lines instead.
- **plan gate**: the `plan-consultant` and `plan-reviewer` subagents can start only after you ask for the `ulw-plan` workflow yourself (with `/ulw-plan`, or with `/skills`) and the session touched a `.opencode-omo/plans/*.md` file, and never after the `ulw-execute` skill was loaded. `plan-reviewer` gets only one standard request that names one plan file, and `task_send` to it is always refused.
- **workflow**: a `workflow` tool that runs a dependency graph of nodes. Each node is a subagent run in its own opencode session. Nodes that do not depend on each other run at the same time, up to 5 per model. The run is written to disk, continues after a server restart, and wakes the calling session once when it ends or pauses. The agent can call the tool directly or from a Code Mode `execute` script. The `/dag [run_id]` command shows the runs of the session and the waves of one run, and the prompt footer shows a line for a live run.
- **task**: omo's `task` tool. It starts one subagent (`prompt`) or a batch (`tasks`) by `category` or `subagent_type`, with `load_skills`, `name`, `task_summary` and `run_in_background` (`false`, the default, waits for the result). Each child is a child session of the caller, so opencode wakes the caller when the child finishes. Children use the same model slots as `workflow` nodes. A `model` works only for a custom agent. A child can start another child only within `task.max_depth`. The description of `task` ends with omo's list of agents and categories. opencode's own `subagent` tool is removed, except when `task` is in `disabled_tools`. opencode's own `cancel` tool stays for the session's background jobs, but it refuses a `task` child: use `task_cancel` for those. `/tasks` comes in a later release.
- **task_send**, **task_output**, **task_cancel**: omo's tools for the caller's own `task` children, keyed by task id or name. `task_send` steers a running child or revives a finished one in the same session (cancelled and lost children are not revived; a plan-reviewer child refuses every message). `task_output` returns a status view, the last lines of the child's transcript (`tail`, 60 by default) or the whole transcript (`full`), each capped at 30,000 characters. `task_cancel` stops a running child. After a server restart, a child that was cut off mid-run continues in the same session and the caller is woken when it finishes. The `/tasks [--all]` command lists the session's tasks (or every session's) with their route, mode and status in a scrollable panel. The TUI command `/task-kill` asks which running task to cancel, asks for confirmation, and cancels it. The sidebar's AGENTS block lists the session's children with their status and elapsed time; click a row to open its card and its whole transcript.
- **ulw_loop**: omo's ulw-loop engine as one `ulw_loop` tool (`operation` plus `args`, the same `{ ok, operation, result, nextActions }` envelope as omo's SDK). The plan of each session is in `.opencode-omo/ulw-loop/<session>/` and its evidence in `.opencode-omo/evidence/ulw/<session>/`. The agent can call the tool directly or from a Code Mode `execute` script. `checkpoint` takes the driver goal from the session's goal. When a session starts, evidence folders in `.opencode-omo/evidence/` older than 30 days are deleted, as in omo (`evidence_retention_days`). When a turn ends and the session's plan has incomplete goals, the plugin sends omo's ulw-loop continuation message (at most 8 in a row, and not while the session's `task` children run). A prompt that you send while the session runs gets omo's ulw-loop reminder. While the plan and the goal are both active, the prompt footer shows `⚡ <spinner> ultraworking`. The full `ulw-loop` skill comes in a later release.
- **ulw-execute continuation**: when a turn ends and the session has an `active` or `paused` work in `.opencode-omo/boulder.json` (session key `opencode:<session>`) whose plan has top-level checkboxes, the plugin sends omo's ulw-execute continuation message with the plan, the remaining count and the next task. It sends at most 8 in a row, skips an unchanged work, and does not send while the session's `task` children run. A user prompt resets the count. A prompt that you send while the session runs gets omo's `<omo-senpi-ulw-execute>` reminder. While this work continues, the ulw-loop continuation stays off.

The todo and goal code started from [opencode-todo-goal](https://github.com/donghae0414/opencode-todo-goal) v0.2.0 and was then brought up to senpi's latest behavior. [docs/senpi-parity.md](docs/senpi-parity.md) (Korean) lists, item by item, what matches senpi, what was adapted for opencode, and what was left out and why. [docs/harness-status.md](docs/harness-status.md) (Korean) tracks every hook, subagent, tool, command, option and TUI piece: done, in progress, planned or undecided.

<img src="docs/images/sidebar.png" alt="opencode sidebar with the Goal block (Goal active and its objective) above the Todo block (active phase and its tasks)" width="404">

## Install

Add one entry to `opencode.json`. It loads both the server part and the TUI part:

```json
{
  "plugins": ["-opencode.goal", "github:donghae0414/opencode-omo-plugin#main"]
}
```

`"-opencode.goal"` turns off opencode's built-in goal so there's only one `/goal`. If the built-in goal is still on, the TUI shows a warning toast once per launch.

opencode stays on the commit it installed for a given spec. To pin a version or to upgrade, put a commit SHA or tag after `#`.

Three more settings are recommended:

- Add `"-opencode.sidebar.todo"` to `plugins` in `~/.config/opencode/cli.json` (the same config directory as `opencode.json`):

  ```json
  {
    "plugins": ["-opencode.sidebar.todo"]
  }
  ```

  opencode's built-in todo sidebar only shows the last built-in `todowrite` list and ignores `todo`.
- Keep opencode's `todo` experimental flag off (`OPENCODE_FLAGS=todo` or `experimental.todo`). With it on, the built-in `todowrite` shows up beside `todo`.
- Turn on opencode's experimental flags `full_codemode` and `codemode_repl` in `opencode.json`:

  ```json
  {
    "experimental": { "full_codemode": true, "codemode_repl": true }
  }
  ```

  Or set them in the environment: `OPENCODE_FLAGS=full_codemode,codemode_repl`. `OPENCODE_FLAGS` wins over the config file, and a `-` before a name turns that flag off (`OPENCODE_FLAGS=-codemode_repl`). In opencode release builds both flags are off until you turn them on. The plugin cannot turn them on for you, because an opencode plugin cannot change the config.

  - `full_codemode` turns on opencode's full Code Mode, which is still work in progress. The agent then works through the `execute` tool: it runs a script, and the script calls the other tools.
  - `codemode_repl` keeps the top-level declarations of an `execute` script for the next `execute` calls in the same session. A value that one call sets is still there in the next call. It needs `full_codemode`.

  senpi agents also work in a code kernel that keeps its state between calls, so these flags make opencode work more like senpi.

**Options.** Use the object form of the entry to set options:

```json
{
  "plugins": [
    "-opencode.goal",
    {
      "package": "github:donghae0414/opencode-omo-plugin#main",
      "options": { "backstop": false, "lsp": { "enabled": false }, "disabled_tools": ["lsp_diagnostics"] }
    }
  ]
}
```

| Option | Default | Effect |
|--------|---------|--------|
| `backstop` | `true` | `false` turns off the no-goal reminders (see below). |
| `lsp.enabled` | `true` | `false` registers no `lsp_*` tool and turns off post-edit diagnostics. |
| `lsp.diagnostics` | `true` | `false` turns off post-edit diagnostics (see LSP tools below). |
| `disabled_tools` | `[]` | Tool names to remove, such as `lsp_symbols` or `todo`. Built-in opencode tools can be named too. |
| `disabled_skills` | `[]` | omo's `disabled_skills`: names of bundled skills to hide, such as `review-work`. A hidden skill is not listed and its command (`/ulw-plan`, `/ulw-execute`) is not registered. `task` and `workflow` can still load it with `load_skills`, and the ultrawork keyword still works. `git-master` reads as `git`. Other skills are not hidden: use opencode's `permission.skill` for them. |
| `enabled_skills` | not set | omo's `enabled_skills`: when set, only these skills (minus `disabled_skills`) are listed, whatever their source: bundled, user, project, MCP or opencode's own. `[]` lists no skill. `load_skills` can still load a skill this hides. |
| `git_master` | `{}` | omo's `git_master` for the `git` skill: `git_env_prefix` (`"GIT_MASTER=1"`; `""` turns it off) is env assignments the skill puts before every git command, so your git hooks can detect it; `include_co_authored_by` (`false`; omo's default is `true`) adds one `Co-authored-by: sisyphus-dev-ai <...>` trailer to each commit; `commit_footer` (`false`; `true` or a string) adds a footer line to each commit body. The settings are added to the skill text when the `skill` tool or `load_skills` loads `git`, or the `read` tool reads its `SKILL.md`, as in omo. `git-master` loads `git`. |
| `keyword_detector` | `{}` | The same keys as omo's `keyword_detector`. `{ "disabled_keywords": ["ultrawork"] }`, or an `enabled_expansions` list without `"ultrawork"`, turns off the ultrawork keyword. |
| `todo_fanout_reminder` | `true` | `false` turns off only the fan-out reminder on the first todo list of an ultrawork session (omo's `omo-senpi-todo-fanout-reminder-disabled`). |
| `ulw_loop` | `true` | omo's `omo-senpi-ulw-loop-disabled`: `false` turns off the ulw-loop continuation, the ulw-loop prompt reminder and the `ultraworking` footer line. The `ulw_loop` tool stays. |
| `ulw_execute` | `true` | omo's `omo-senpi-ulw-execute-continuation-disabled`: `false` turns off the ulw-execute continuation and the ulw-execute prompt reminder. |
| `skill_pointers` | `true` | omo's `omo-senpi-skill-pointers-disabled`: `false` turns off the `mass-ulw`, `ulw-plan` and `ulw-loop` skill pointers. The ultrawork directive stays. |
| `evidence_retention_days` | `30` | omo's `evidence.retention_days`. When a session starts, folders in `.opencode-omo/evidence/` (and each session folder in `.opencode-omo/evidence/ulw/`) whose newest file is older than this are deleted. The sweep runs once for each directory in a server process and never for a child session. Links are removed as links, never followed, a session in your home directory deletes nothing, and omo's own `.omo/evidence/` is never touched. `0` turns it off. A malformed value turns it off without a report, as omo skips the sweep when its setting cannot be read. |
| `categories` | `{}` | Settings for each category agent, with a subset of the keys of omo's `categories.<name>`. See [Category agents](#category-agents). |
| `task` | `{}` | omo's `task` keys for the `workflow` and `task` tools: `default_concurrency` (`5`, running nodes and task children per model), `max_depth` (`1`, the deepest `task` child), `resume_children` (`true`, continue `task` children cut off by a restart), `state_dir`, and `dag.*` (`max_nodes_per_run` (`64`), `max_runs_per_session` (`16`), `retention_days` (`7`), `subscriber_ring`, `heartbeat_ms`, `history_default_limit`). Without `state_dir`, runs are kept in `~/.opencode-omo/agent/projects/<key>/senpi-task`. omo uses `~/.omo/agent`; the plugin does not read omo's `OMO_CODING_AGENT_DIR`, `SENPI_CODING_AGENT_DIR` or `PI_CODING_AGENT_DIR`. |
| `agents` | `{}` | omo's `agents.<name>.allowed_subagents` and `agents.<name>.max_depth`. As in omo, they apply when `task` starts that agent: a name in its own `allowed_subagents` list can start at any depth, and `max_depth` replaces `task.max_depth`. Other keys are reported and ignored. |
| `memory` | `{}` | omo's `memory` keys `enabled` (`true`), `agent` (`"auto"`), `auto_identity` (`"path"`), `projection.max_entries_per_directory` (`0`), `projection.max_bytes` (`40960`), `compile_warn_tokens` (`30000`), `facts.enabled` (`true`), `facts.debounce_settles` (`4`), `facts.model`, `agreements.enabled` (`true`), `agreements.needs_human_threshold` (`3`), `agreements.max_items` (`64`), `nudge.enabled` (`true`), `nudge.every_user_turns` (`10`), `reflection.*` (`enabled`, `trigger.step_count`, `trigger.on_compaction`, `merge`, `category`, `timeout_minutes`, `max_concurrent_runs`, `sandbox`), `soul.edit_notice` (`true`), `dream.*` (`enabled`, `idle_minutes` (`30`), `min_hours_between` (`24`), `shutdown_launch`, `auto_select_max` (`5`), `auto_select_max_chars` (`150000`)), `runtime.*` (`retention_days` (`7`), `abandoned_journal_days` (`14`), `completions_days` (`30`), `pass_budget_ms`, `discard_unreflected_journals` (`false`), `max_bytes` (2 GiB)), `people.*` (`enabled` (`true`), `max_entries` (`40`), `max_entry_chars` (`200`)), `project_scope.*` (`nudge` (`true`), `recall` (`true`)) and `agents.<identity>` (per-identity `reflection`, `soul`, `nudge`, `facts`, `dream`, `runtime` and `people` overrides). `enabled: false` removes the projection. The `memory` tool stays, as in senpi, and every call returns senpi's "no memory identity bound" error. See [Memory](#memory). |

The explore prompt only names the LSP tools that are registered, so with `lsp.enabled: false` or an `lsp_*` name in `disabled_tools` it never tells the model to call a missing tool. A malformed option is reported in the server log and its default is used.

## Category agents

The plugin adds senpi's nine categories as subagents: `visual-engineering`, `artistry`, `ultrabrain`, `deep`, `architect`, `quick`, `unspecified-low`, `unspecified-high` and `writing`. The main agent starts them with `task(category: ...)` and sees them in the category list of the `task` tool description, with senpi's description and caller guidance. A new category child gets senpi's category text after its prompt.

How the models are chosen:

- **Categories** are the nine subagents above. Each one runs on its `categories.<name>.model`. Without a model, it runs on the model of the session that calls it. There is no default model and no fallback chain.
- **`deep`** is one of the nine categories. Nothing else about it is special.
- **`gate-reviewer`** is a separate subagent, not a category. It borrows the model of `categories.deep`, else of `categories.unspecified-high`, and runs it at variant `high`. If neither has a model, it runs on the caller's model.
- Only the plugin's `categories` count for `gate-reviewer`. opencode's `agents.deep` changes the `deep` subagent, not `gate-reviewer`.
- opencode's `agents.gate-reviewer.model` (`"<provider>/<model>#<variant>"`) sets `gate-reviewer` directly and wins over all of the above.
- **`plan-consultant`** and **`plan-reviewer`** have no model of their own and borrow no category. They run on opencode's `agents.plan-consultant.model` and `agents.plan-reviewer.model`, else on the caller's model. There is no fallback chain. As in omo, `task` refuses a `model` for these builtin agents.

This `opencode.json` sets every category, `gate-reviewer`, `plan-consultant` and `plan-reviewer` to senpi's default models (the first entry of senpi's chain for the two plan agents). Replace the model ids with your own providers and models:

```json
{
  "plugins": [
    "-opencode.goal",
    {
      "package": "github:donghae0414/opencode-omo-plugin#main",
      "options": {
        "categories": {
          "visual-engineering": { "model": "google/gemini-4-argon", "variant": "low" },
          "artistry": { "model": "anthropic/claude-fable-5-2", "variant": "max" },
          "ultrabrain": { "model": "openai/gpt-6.3-astra", "variant": "max" },
          "deep": { "model": "openai/gpt-6.3-astra", "variant": "medium" },
          "architect": { "model": "anthropic/claude-fable-5-2", "variant": "xhigh" },
          "quick": { "model": "openai/gpt-6-luna-fast", "variant": "low" },
          "unspecified-low": { "model": "anthropic/claude-sonnet-5-5", "variant": "medium" },
          "unspecified-high": { "model": "anthropic/claude-opus-5-5", "variant": "medium" },
          "writing": { "model": "google/gemini-4-argon", "variant": "low" }
        }
      }
    }
  ],
  "agents": {
    "gate-reviewer": { "model": "openai/gpt-6.3-astra#high" },
    "plan-consultant": { "model": "anthropic/claude-fable-5-2#max" },
    "plan-reviewer": { "model": "openai/gpt-6.3-astra#xhigh" }
  }
}
```

| Key | Effect |
|-----|--------|
| `model` | The model, as `"<provider>/<model>"`. |
| `variant` | The variant of `model`. Use it instead of omo's `reasoning` or `reasoningEffort`. |
| `prompt_append` | Text added after senpi's category text. |
| `disable` | `true` removes the category agent. |
| `description` | Replaces senpi's description. The caller guidance stays. |
| `tools` | opencode permission action names, such as `shell`, `edit` and `webfetch`, each `true` (allow) or `false` (deny). They are not tool names: opencode checks a `write` as `edit`, so `edit: false` blocks writes and `write: false` does not. A deny also wins over a global `permission` allow. |

Other omo keys, such as `temperature`, `reasoningEffort` and `fallback_models`, have no opencode agent field. The plugin reports them in the server log and ignores them. A setting in opencode's own `agents.<category>` wins over the same setting in `categories`.

## The `todo` tool

The agent gets one native tool named `todo`. Tasks and phases are referenced by their exact text; there are no generated IDs like `task-1`.

| op | Required fields | Effect |
|----|-----------------|--------|
| `init` | `list: [{phase, items}]` or flat `items` | Initialize the full list (replaces existing) |
| `start` | `task` | Mark a task in progress (demotes the previous one) |
| `done` | `task` or `phase` | Mark completed |
| `drop` | `task` or `phase` | Mark abandoned |
| `rm` | `task` or `phase` (optional) | Remove a task or a phase's tasks; omit both to clear all |
| `append` | `phase?`, `items` | Append tasks; without a phase they go to the active phase |
| `view` | none | Read-only echo of the list |

Each call is all or nothing: if any part fails, the list stays as it was and the call returns an error. When a task finishes, the earliest open task is promoted to in progress.

Like senpi, the tool forgives near misses and says what it fixed, so the model learns the exact form:

- A call without `op` is read from its shape (a `list` means `init`), a list sent as a JSON string or wrapped one level too deep is unwrapped, and a repeated phase or task in `init` is merged.
- A task or phase named with different casing or spacing is matched (`[auto-matched] ...`); a miss suggests the closest one (`Did you mean ...?`).

Every result opens with `Ask:` (the user request the list serves, taken from the session's user messages), `Now:` and `Next:` lines.

On the first work request of a session (not a question), the model gets senpi's reminder to plan the whole request with `todo` first.

The list belongs to the session. It survives an opencode restart and compaction, a revert drops what the reverted turns did, and a fork starts with the parent's list at the fork point. If a session used the built-in `todowrite` earlier and never called `todo`, its last `todowrite` list loads as one phase named "Tasks".

Every model request whose tool list includes `todo` gets senpi's task-management section in the system prompt.

### `/todo`

| Command | Effect |
|---------|--------|
| `/todo` | Show the list (with Ask, Now and Next) in a toast |
| `/todo append [<phase>] <task...>` | Add a task; the phase is matched loosely or created |
| `/todo start <task>` | Mark a task in progress |
| `/todo done [<task\|phase>]` | Mark a task, a phase, or everything completed |
| `/todo drop [<task\|phase>]` | Mark a task, a phase, or everything abandoned |
| `/todo rm [<task\|phase>]` | Remove a task, a phase, or everything |

Tasks and phases are matched by a unique part of their text. After an edit, the model is told on its next turn what you changed.

## Goals

The agent gets three tools:

- `create_goal` sets a goal for the session. It fails while another goal is still unfinished, and only works in a top-level session.
- `update_goal` sets the status to `complete` or `blocked`. `blocked` needs a reason. Only you can pause or resume.
- `get_goal` returns the current goal.

You use `/goal`:

| Command | Effect |
|---------|--------|
| `/goal <objective>` | Set a goal and start working on it |
| `/goal pause` | Pause the goal; no new continuations start |
| `/goal resume` | Resume a paused or blocked goal |
| `/goal clear` | Remove the goal |

opencode's goal indicator and dialog under the prompt show this goal, its status and its reason. The sidebar's Goal block shows the status, the objective and, for a paused or blocked goal, why it stopped.

| Active | Paused | Blocked | Complete |
| --- | --- | --- | --- |
| <img src="docs/images/goal-active.png" alt="Goal active" width="200"> | <img src="docs/images/goal-paused.png" alt="Goal paused, with the reason Paused by the user" width="200"> | <img src="docs/images/goal-blocked.png" alt="Goal blocked, with the reason Waiting for the release key" width="200"> | <img src="docs/images/goal-complete.png" alt="Goal complete" width="200"> |

### Continuation rules

While a goal is active, each time the agent goes idle it gets senpi's continuation prompt and keeps working. GPT-6 Astra models get senpi's shorter version. The goal is blocked, with the reason shown, after 8 rounds in a row where nothing changed, or after 60 rounds without real tool progress.

The goal pauses when you interrupt the turn (ESC), when the session fails, and after a server restart. A connected TUI shows a toast when a goal pauses or gets blocked.

### Todo gate

`update_goal` with `status: "complete"` is refused while any todo is pending or in progress. When `init` or `append` leaves open tasks and there's no goal, or the goal is already complete, the todo result ends with a reminder to set a new goal.

### Reminders without a goal (backstop)

With no goal, or a complete one, a turn that ends with open todos and doesn't ask you a question gets a hidden reminder to finish them. That happens at most twice in a row; after that you get one warning toast instead. The count starts over when you send a message, or when a task that was open at the last reminder gets closed. Set the `backstop` option to `false` to turn reminders off.

## Explore agent

opencode's built-in `explore` subagent keeps its name, but gets senpi's description and system prompt: state the intent first, launch several searches at once, and end with a `<results>` block of absolute paths, the answer and next steps. The prompt uses opencode tool names: `glob`, `grep`, the LSP tools, `ast_grep_search` and `remote_research`.

As in senpi, explore is a curated read-only agent with the same rules as the librarian (see below). It can call `read`, `glob`, `grep`, the registered `lsp_*` tools, `ast_grep_search` and `remote_research`. It has no shell, no `webfetch` or `websearch`, no `edit`, `write` or `patch`, no Code Mode `execute`, and no subagents. It cannot call `ast_grep_rewrite` or `ast_grep_scan`, because these tools can write files. Remote reads, such as a GitHub pull request or a docs page, go through the `remote_research` broker.

opencode applies `agents.explore` from `opencode.json` (or `.opencode/agents/explore.md`) after this plugin, so a `system` or `description` you set there replaces what the plugin set. Fields you don't set keep the plugin's value. Your `permissions` cannot give explore a tool outside its list: see the librarian section.

## Librarian agent

The plugin adds a `librarian` subagent. It answers questions about other repositories, library internals and official docs. It has senpi's librarian prompt: classify the request, pin a commit SHA, and cite permalinks. It has no model of its own, so it runs on the model of the agent that calls it. It can read local files with `read`, `glob`, `grep` and the registered `lsp_*` tools. It has no shell, no `edit`, `write` or `patch`, no Code Mode `execute`, and no subagents.

The plugin applies these limits in two steps, for the librarian and for explore:

1. Permission rules. The plugin gives the agent a rule that denies everything, then one allow rule for each tool in its list. opencode removes every tool that a rule denies completely, both from the tool list and from Code Mode, so with the default config the agent does not see the other tools.
2. A `permission.evaluate` hook. opencode puts your config rules after the plugin's rules, and the last matching rule wins. Thus a global `"permission": "allow"`, or an allow in your config, makes the shell and the edit tools visible again. The hook runs after all rules and denies each permission check for an action that is not in the agent's list (for example `shell`, `edit` or `write`). Tools that never ask for permission, such as Code Mode `execute` and `todo`, can then appear for the agent, but they cannot reach the shell or the edit tools: a call from Code Mode goes through the same permission check. The agent stays read-only with any config.

Remote reads go through the `remote_research` tool. The tool takes `{ program: "gh" | "curl", args: [...] }` and runs that program directly, without a shell. Only these read-only forms pass:

- `gh repo view`, `gh search code|commits|issues|prs|repos`, `gh issue|pr view` and `gh release view|list`.
- `gh api` with GET only: no `--method`, no fields, no `--input` and no `graphql`.
- `curl` of one `https://` URL with harmless flags. The broker adds `--disable`, so curl ignores `~/.curlrc`.

The broker refuses all other requests before they run. Examples are shell syntax, clones, redirects, output files, uploads and request bodies. A call can take up to 120 seconds (default 30). The tool keeps only the first 50 KB or 2,000 lines of output. `gh` uses your existing login or `GH_TOKEN`.

Only explore, the librarian, `plan-consultant` and `plan-reviewer` get `remote_research`. Every other agent gets a deny rule that hides the tool. The tool also refuses calls from other agents. Thus later allow rules cannot give the tool to another agent. To remove the tool, put `remote_research` in `disabled_tools`. The librarian's prompt then says that remote retrieval is not available. As with explore, opencode applies your `agents.librarian` config after the plugin, so your config wins.

## Plan agents

The plugin adds senpi's `plan-consultant` (a pre-planning consultant that finds hidden intentions, ambiguities and AI failure points) and `plan-reviewer` (a reviewer that checks that a `.opencode-omo/plans/*.md` plan is executable and its references are valid). Each one has senpi's description and prompt. The consultant's prompt uses opencode tool names: `glob` and `remote_research`.

Both are curated read-only agents with the same two-step limits as the librarian. They can call `read`, `glob`, `grep`, the registered `lsp_*` tools and `remote_research`. They have no shell, no `edit`, `write` or `patch`, no Code Mode `execute`, and no subagents. With `remote_research` in `disabled_tools`, the consultant's prompt leaves out its remote-research lines.

As in senpi, they are not in the general agent list of the `task` tool. The description of that tool names them in senpi's two lines instead: which agents are plan-gated and when they can start, and that `plan-reviewer` is one-shot. The plan gate (see the feature list) decides when a call can start them. For their models, see the categories section.

## LSP tools

| Tool | Use |
|------|-----|
| `lsp_diagnostics` | Errors, warnings and hints for a file, or for a directory (up to 50 files of one language) |
| `lsp_goto_definition` | Where the symbol at a position is defined |
| `lsp_find_references` | Every reference to the symbol at a position |
| `lsp_symbols` | A file's outline, or a workspace symbol search with `query` |

Positions use a 1-based `line` and a 0-based `character`. Relative paths start at the session's directory.

The tools start the language server on first use and reuse it per project root; idle servers stop after five minutes, and all of them stop when the plugin unloads. They come with built-in definitions for common servers (`typescript-language-server`, `pyright`, `gopls`, `rust-analyzer` and more); a server must be installed and on `PATH` (or in the project's `node_modules/.bin`). They also read the `lsp` key of your opencode config, which opencode 2.5.1 accepts but doesn't use yet:

```json
{
  "lsp": {
    "typescript": { "command": ["typescript-language-server", "--stdio"] },
    "my-lang": { "command": ["my-lang-ls", "--stdio"], "extensions": [".mylang"] },
    "pyright": { "disabled": true }
  }
}
```

An entry with a built-in id replaces its command or extensions, `disabled: true` turns a server off, and `"lsp": false` turns them all off. The global config (`~/.config/opencode/opencode.json`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`) and the project's `opencode.json` / `.opencode/opencode.json` are read, nearer ones first; `{env:...}` and `{file:...}` substitutions are not applied.

Only the global config may set `command` and `env`, so a cloned repository can't make the tools run a program of its choice. A project entry can tune a built-in server (`extensions`, `priority`, `initialization`, `disabled`); its `command` and `env` are ignored, an entry for a server that isn't built in is skipped, and the server log gets one warning per ignored entry.

After opencode's `write`, `edit` or `patch` tool succeeds, the plugin also checks each edited file with `lsp_diagnostics` (errors only) and appends any errors to the tool result as `LSP errors detected in <file>, please fix:`, so the model sees a type error right after the edit that caused it. A file type with no server is skipped for the rest of the session, and a server that is not installed is mentioned once. `lsp.diagnostics: false`, `lsp.enabled: false` or `lsp_diagnostics` in `disabled_tools` turns this off.

## ast-grep tools

| Tool | What it does |
|---|---|
| `ast_grep_search` | Finds code that matches an AST pattern, such as `console.log($$$ARGS)`. You give one `language` and the `paths`. |
| `ast_grep_rewrite` | Shows a preview of a rewrite for each match, such as `rewrite: "logger.info($$$ARGS)"`. With `apply: true`, it writes the rewrite. |
| `ast_grep_scan` | Runs one YAML rule source: `ruleFile` or `inlineRules`. It never uses an `sgconfig.yml` file. With `apply: true`, it writes the fixes. |

These tools are senpi's ast-grep tools. They use the same parameters, limits and JSON result as senpi. A call returns at most 500 matches. The default is 50 matches. A call stops after 300 seconds of ast-grep work. Time spent waiting for a permission answer is not counted.

Paths and `workdir` start at the session directory.

`ast_grep_rewrite` and `ast_grep_scan` always make a preview first. They write files only in a second ast-grep run. They do the second run only when the preview is complete. A truncated preview never changes files.

Before the second run, the plugin checks the `edit` permission for every file in the preview, like opencode's own write tools. A file outside the session directory is first checked with `external_directory`. If a check is denied, no file changes. The second run searches the original `paths` again, as senpi does, so a file that starts to match after the preview is changed without a permission check. With an `ask` rule, this window lasts as long as you take to answer.

The plugin includes the binary. The `@ast-grep/cli` dependency installs a native `ast-grep` binary for your platform. The plugin runs this binary by its absolute path. The plugin never runs `sg` from `PATH`. On Linux, `sg` is usually a shadow-utils command.

If the native package is missing, each call returns `BINARY_NOT_FOUND` with the reason. This occurs when you install the plugin without optional dependencies.

To remove a tool, add its name to `disabled_tools`.

## Ultrawork

When a prompt you type contains `ulw` or `ultrawork` as a word of its own, the plugin gives the agent senpi's ultrawork directive. The directive tells the agent to collect context, register a goal and detailed todos, prove each result on the real surface, and commit each verified step. The agent's reply starts with `ULTRAWORK MODE ENABLED!`.

- The keyword does not trigger the directive when it is in quotes, in a code span or block, in a quoted reply (`>`), in a URL, part of a name or path (`mass-ulw`, `.omo/ulw/`, `ulw-plan.md`), or forbidden ("do not use ulw", "avoid ulw").
- The directive is a hidden message right before your prompt, as in senpi. It is not stored in the session. The plugin adds it again to each request of the session.
- The first keyword in a session gets the full directive. A later keyword gets only a short reminder, because the directive is still in the context. After a compaction removes the first keyword prompt, the next keyword gets the full directive again.
- Every model gets the same directive. senpi's GPT version of the directive is not ported (see [docs/senpi-parity.md](docs/senpi-parity.md)).
- A subagent's prompt never triggers the directive, also when it contains the keyword.
- In a session with the directive, the result of the first `todo` call that adds tasks (`init` or `append`) also gets omo's fan-out reminder as a separate text block after the list. The reminder tells the agent to size the work, decide whether to delegate to parallel subagents, and tell you the decision. Later `todo` results do not get it. After a compaction ends, or after the opencode server restarts, the next `todo` call that adds tasks gets it again, as in omo.

The directive delegates through omo's `task`, `task_send`, `task_output` and `task_cancel`, and names opencode's tools (`question`, shell `background`, Code Mode `execute`) instead of senpi's other tools. [docs/senpi-parity.md](docs/senpi-parity.md) lists each changed or removed line with its original text.

The `gate-reviewer` subagent is the reviewer that the directive's verification gate starts. It can read files, also outside the session directory (for example the notepad in the temporary directory), run commands, read the ulw-loop status with the `ulw_loop` tool and write its report to `<attemptDir>/<goalId>-gate-review.md` (the attempt directory comes from `ulw_loop` `status`), or to `.opencode-omo/evidence/<goal>-gate-review.md` when no ulw-loop plan exists. As in omo, a reviewer started as a `task` child reads its own session's plan, so the caller gives it the attempt directory of its plan. It cannot use other tools, also when your configuration allows them. Like senpi, it takes its model from `categories.deep` or else `categories.unspecified-high` (the first that is on and has a `model`) and runs that model at variant `high`. Without such a category, it runs on the model and variant of the agent that starts it. It reads only the plugin's `categories`, not opencode's `agents.deep` or `agents.unspecified-high`. To change its model, set `agents.gate-reviewer.model` in the opencode config. That setting wins over the categories.

## Comment checker

After opencode's `write`, `edit` or `patch` tool succeeds, the plugin checks each edited file with the [comment-checker](https://github.com/code-yeongyu/go-claude-code-comment-checker) binary, as omo does. When the checker finds comments that are not necessary, the plugin appends its warning to the tool result as a separate text block for each file, which starts with `comment-checker found issues in <file>:`. In Code Mode, a string result gets each warning after a blank line. The edit itself is not blocked, and no model is used. A file is reported at most once per assistant message. For a patch, each added, updated or moved file is checked; deleted files are not.

The plugin finds the binary in this order:

1. `OMO_COMMENT_CHECKER_BIN`, if it is an absolute path to an existing file.
2. The `@code-yeongyu/comment-checker` dependency (version 0.8.2). Its platform package (`@code-yeongyu/comment-checker-<os>-<cpu>`) is an optional dependency that contains the native binary.
3. `comment-checker` on `PATH`.
4. omo's shared cache: `~/.cache/oh-my-opencode/bin/comment-checker` (`$XDG_CACHE_HOME` when set, `%LOCALAPPDATA%\oh-my-opencode\bin` on Windows). The plugin uses it only when the `comment-checker.version` file next to it contains `0.8.0`, the version that omo writes.

The plugin never downloads the binary. If no binary is found, or the binary cannot start, the plugin writes one line to the opencode log and stops checking until the plugin reloads. Edits continue normally.

For a closed network, see [docs/comment-checker-closed-network.md](docs/comment-checker-closed-network.md) (Korean).

## Loop guard

The plugin watches the top-level tool calls of each session, as senpi's loop guard does, with the same thresholds and texts:

- 3 identical calls in a row (same tool, same arguments), 5 near-identical calls to one tool (argument similarity 85% or more), or a rotation of 2 to 6 calls repeated 3 times: the agent gets a `<system-reminder>` as a steer message. The TUI shows it as a notice line such as `◈ ⚠ Loop guard · identical calls ×3 (read)`. A growing pattern gets the next reminder only when its count doubles.
- After two identical-call reminders, the next identical call still runs. Each identical call after it fails with `Loop guard blocked repeated call <n> to <tool> ...`. In the TUI, a failed call is a red tool row. Click the row to show its error. With the TUI's default verbosity (`low`), the tool calls of a turn are folded into one row such as `+ 10 reads, 1 tool`. To see each call, set `session.verbosity` to `high` and `session.grouping` to `none` in the TUI settings file `cli.json` in the opencode config directory.
- At the third blocked call, the plugin stops the turn. As in senpi, that call fails with `Operation aborted` instead of the block reason. The TUI shows the notice line `◈ ! Loop guard · turn interrupted (read)`. When the session is idle, the plugin sends a recovery message that starts a new turn. The recovery message has no notice line (senpi also hides it), so the new turn starts directly under the interrupted line. Until the interrupted turn ends, every other call of that session, also a call inside a Code Mode script, fails with `Operation aborted` and is not counted, as senpi does not run the rest of a batch after it stops the turn.

The TUI after 10 identical parallel `read` calls in one response (captured with `bun run qa:tui-loop-guard`):

| Reminders (default verbosity) | Blocked calls, errors open (`verbosity: high`) | New turn after the recovery message |
| --- | --- | --- |
| <img src="docs/images/loop-guard-reminder.png" alt="The folded row + 10 reads, 1 tool, the interrupted turn footer, and the notice lines Loop guard identical calls x3 (read) and x6 (read)" width="300"> | <img src="docs/images/loop-guard-blocked.png" alt="Ten Read loop.txt rows, the failed ones in red, two of them open with the errors Loop guard blocked repeated call 1 and 2, then the reminder lines and the line Loop guard turn interrupted (read)" width="300"> | <img src="docs/images/loop-guard-recovery.png" alt="The line Loop guard turn interrupted (read) followed directly by the new turn: the reply DONE and the turn footer" width="300"> |

A different call starts the count again. Your next prompt clears the history of the session. Calls inside Code Mode scripts are not counted; the Code Mode `execute` call itself is.

The plugin does not add nested `AGENTS.md` files to `read` results: opencode 2.5.1 already loads the `AGENTS.md` (or `CLAUDE.md`) of the directory of a file that the agent reads, as a separate message.

## Compaction

The plugin applies senpi's compaction policy to opencode's compaction:

- **Summary.** Every compaction gets senpi's seven-section summary (user requests verbatim, goal, constraints, work done, working context, remaining tasks, next steps), written by the session's model (or the model of opencode's `compaction` agent, when you set one). When the kept messages start in the middle of a turn, the start of that turn is summarized separately and added below as a short turn context. A later compaction updates the earlier summary and keeps the original task intent. The newest messages (about 20,000 tokens, up to 5% of a very large window) stay as they are beside the summary.
- **When.** The plugin compacts before your next prompt reaches the model, or when the session goes idle, once the context passes senpi's threshold for the model's window (45% for small windows up to 80% for very large ones). opencode's own auto compaction stays on as a safety net for a long turn that grows past opencode's limit.
- **`/compact <instructions>`.** Type `/compact` with instructions for the summary, for example `/compact keep the failing test names`. The instructions apply to that compaction only. Choosing opencode's built-in `Compact session` entry from the autocomplete list compacts without instructions.
- **Failures.** A failed summary is retried. If it still fails, opencode writes the summary itself. After three failures in a row, automatic compactions use opencode's summary for 60 seconds.
- **Tool results.** A very large tool result is cut to its start and end when it arrives (`[tool result projected: ...]`). Once the context passes half the window (or nears the compaction ceiling) before a compaction can run (for example, inside one long turn), old tool results are cleared in an early part of the conversation. That part stays byte-identical until it must grow, so the provider can cache it. The recent tail after it is sent again in full each time the boundary moves. Close to the window limit, large results are truncated and the plugin asks for a compaction.
- **After a compaction.** The next prompt also tells the model which files it read or changed, and which skills it used, before the compaction.

The plugin adds no settings for this. The opencode `compaction` settings (`auto`, `keep`, `buffer`) still control opencode's own compaction.

## Memory

The plugin gives the agent senpi's persistent memory core: a git repository of markdown notes for each memory identity, the `memory` tool that edits it, and a projection of the notes into the system prompt. The code is a port of senpi's memory-core (see NOTICE.md), so the repository layout, the file format, the tool texts and the rules are the same as in senpi.

- **Location.** The notes are in `~/.opencode-omo/memory/agents/<id>/repo`. The plugin never reads or writes senpi's `~/.omo/memory`. The plugin creates nothing on disk until the first write.
- **Identity.** With `memory.agent: "auto"`, the id is the slug of the session directory name and the first 8 hex digits of the SHA-256 of its absolute path, for example `my-app-1a2b3c4d`. With `memory.auto_identity: "git"`, every linked git worktree uses the id of its main checkout. Another `memory.agent` value is a named identity. The session keeps the identity it was bound to.
- **The `memory` tool.** Commands: `create`, `str_replace`, `insert`, `delete`, `rename`, `update_description`, `apply_patch`. Each change is one git commit with the trailers `Omo-Writer`, `Omo-Session`, `Omo-Turn` and `Omo-Claim-Source`. A `source: "user"` write keeps its user source only when `user_quote` is your whole reply (a short approval such as `yes` or `네`) to the proposal right before it. Calls of one session run one at a time, and a writer lock keeps processes apart.
- **Stale reads.** When the agent reads a memory file with `read` and the file changes before the agent writes it, the write fails with `changed since your read`.
- **Projection.** Each request gets one system part with the files under `system/` and a list of the other files. A session keeps the bytes of its first request until the next compaction or `/recompile`, so a write does not change the prompt cache. New sessions see the new notes.
- **Notices.** With your next message the agent gets a hidden `<memory_notice>` when other writers changed memory after the session's prompt was fixed, when a note's `expires` time has passed, or when `memory.nudge.every_user_turns` of your messages came without a memory save. After a compaction, the first line of the notice tells the agent how many earlier messages were compacted out of the live context, as in senpi. The plugin counts the messages before the kept boundary of each compaction it saw (also with recall off). It leaves the line out when the count is 0 or when it did not see the session's compactions (for example a session from before the plugin, or a fork).
- **Write and read lines.** Each committed or refused `memory` write shows one TUI toast with senpi's notice text, such as `● Remembered · 2nd entry today`. Set `memory.write_notice.enabled` to `false` to turn it off. A successful `read` of a memory note gets the line `↳ Loaded <path>` under its read row. Inside a Code Mode script, the TUI's `execute` row does not show that line; the web and desktop apps do.

  The TUI (captured with `bun run qa:tui-memory`): the write toast, the read row with `session.verbosity: "high"`, and a read inside a Code Mode script.

  <img src="docs/images/memory-write-toast.png" alt="The toast Remembered, 2nd entry today: Added 5 lines to system/qa-build.md, system 3.4K injected, 8.1K total, 7 files, last entry just now" width="600">

  <img src="docs/images/memory-read-loaded.png" alt="The rows Explored 1 read, Read of the memory note system/qa-build.md, and under it Loaded system/qa-build.md" width="568">

  <img src="docs/images/memory-read-codemode.png" alt="The rows execute and read with the note path inside a Code Mode script, with no Loaded line" width="568">

- **Permissions.** For a file outside the session directory, opencode checks `external_directory` and then `read`, and each check follows your permission config (with an empty `permission: {}`, `external_directory` is already allowed). The plugin changes only one case: when a check made for a `read` call of the session itself returns `ask`, and the real path of the target is inside the session's bound memory repository, the plugin changes `ask` to `allow`. This includes a directory listing of a folder in the repository, as senpi never asks before it reads its own memory. The plugin pins the real path of the repository the first time it checks it, and resolves symbolic links in the target, or in its nearest existing parent when the target does not exist yet. A target that resolves outside the repository, a broken link and the `.git` folder (in any letter case, as in senpi) stay `ask`. A `deny`, every other tool (writes included) and every other path stay as your config says.

- **Agreements.** `system/agreements.md` is the ledger of standing working agreements with you, with how often each was broken. After a turn ends normally, the plugin queues the new part of the conversation. Every `memory.facts.debounce_settles` turns (`4`), a hidden `memory-facts` subagent reads the queued conversation in a child session, records durable facts and corrections with `record_fact` and `record_agreement`, and the plugin commits them and removes the child session. A fact about a named person goes to that person's record (`people/<slug>/card.md` and `people/<slug>/observations.md`; your own card is `system/human.md`). Other facts go to `notes/facts/<YYYY-MM>.md`. With `memory.people.enabled: false`, every fact goes to `notes/facts/`. The extractor uses `memory.facts.model`, else the `categories.quick` model, else the session's model. When an agreement is broken `memory.agreements.needs_human_threshold` times (`3`), the agent gets a notice to stop and ask you, and the TUI shows a warning once. `/agreements` lists your agreements; `/agreements add [--project] <text>` records one in your words; `/agreements ack <id>` resets its count; `/agreements drop <id>` removes it. The output is a TUI notice.

- **Commands.** The output is a TUI notice; an error is shown as a command error.

| Command | Does |
|---|---|
| `/memory [adopt \| doctor [--json] \| unlock <lock path> [--force]]` | Show the committed notes; commit edits made outside the tool; check the repository; remove a stranded git lock |
| `/memfs <status\|init\|sync\|repair\|reset\|backup\|restore\|diff\|tokens>` | Inspect and maintain the repository. `reset` needs `--force` and writes a backup first; `restore` needs a backup name |
| `/memory-init` | Create the repository and ask the agent to write its first notes (senpi's `/init`; opencode's `/init` writes AGENTS.md) |
| `/remember <text>` | Ask the agent to save the text |
| `/recompile` | Rebuild the memory part of the prompt from the latest notes on the next request |
| `/memory-repository <set\|unset\|status\|push> [url]` | Configure a push-only mirror remote. The plugin pushes only on `push` and `/memfs sync`, never after each commit |
| `/facts [retry [--conversation <id>]]` | Show the facts extractor's queue and failures; retry parked batches |
| `/sleeptime` | Show the resolved reflection, nudge, facts, dream, people and soul settings |
| `/reflect [--recent N \| --conversation <ids>] [focus]` | Start a background reflection run now |
| `/dream [--auto \| --recent N \| --conversation <ids> \| --from transcript:<path>] [--to <doc>] [focus]` | Start a background dream run that consolidates several conversations now |
| `/search <query> [--include-hidden]` | Search the conversations of past sessions and show numbered results with session, time, role, a snippet with each match in `**`, and the message id. `--include-hidden` adds archived sessions. The plugin's internal sessions never appear. In the TUI, a result list opens in a scrollable panel. This works also with `memory.enabled: false` |
| `/people [<name>] [--all] [--ask "<question>"]` | Show the people roster and relationship graph, one person's card and observations (the 20 newest per level; `--all` shows all), or answer one question about the person from their record and past conversations. With no evidence, `--ask` answers that it does not know |
| `/palace` | Build a private HTML viewer of the session's memory (core notes, other notes, commit history, reflection runs, people) at `~/.opencode-omo/memory/agents/<id>/runtime/viewers/palace-<time>.html` (`0600`). The server log always gets the path. When the server's environment is not remote (no `TMUX`, `SSH_CONNECTION`, `SSH_TTY` or `SSH_CLIENT`), the server opens the file with `open`, `start` or `xdg-open`; when it is remote or the opener fails, the TUI shows the path. Nothing goes to the model |
| `/doctor [--json] [--fix [--dry-run]]` | Run the memory health checks and repair missing `name:` in skill files. `--fix` releases a reflection lock that no live run holds. `--dry-run` only shows the lock it would release; the `name:` repair in skill files still writes, as in omo |

- **Dream.** The plugin also starts a dream when a session is idle for `memory.dream.idle_minutes`, when the opencode server stops, and when `system/` notes grow past 80% of `compile_warn_tokens`. To dream an opencode session, give its session ID: `/dream --conversation <session id>`. `--from transcript:<path>` accepts only a senpi session JSONL file; it does not accept the JSON of `opencode session export`.

- **People.** `--ask` searches the conversations that opencode gives to plugins. For a compacted session, these are only the messages after the last compaction.

- **Recall.** With `memory.recall.enabled` (default on), a hidden helper agent, the kibitzer, reads along each main session and tells the agent about memory notes that apply. It runs in one internal opencode session per main session (agent `memory-kibitzer`, no parent), which the plugin hides from other plugins and from `/search` and removes when you delete the main session or stop the server. Your prompt or a tool call wakes it when the note index has a match that it did not judge yet; it then reads the notes with its own five tools and accepts at most `memory.recall.max_items` hints. An accepted hint goes to the agent as a hidden `<recalled-memory>` message with your next message, or after the next tool result in the running turn. A hint never starts a turn of its own. A compaction drops the hints that were not delivered yet. The model of the kibitzer is the first connected model of the category `memory.recall.category` (default `quick`). The other settings (`max_items`, `event_caps`, `sidecar_max_tokens`, `max_concurrent_wakes`, `tool_budget`, `query_expansion`) and their defaults are the same as in senpi; `memory.agents.<id>.recall` overrides them for one identity.
- **Recall audit files.** For each main session, the plugin keeps `wakes.ndjson` (one line per wake: status, counts, timing, accepted hints) and `child.jsonl` (the kibitzer's whole conversation, as written, like senpi's child session file) in `~/.opencode-omo/memory/agents/<id>/recall/sidecars/<session>/`. The directory is private (`0700`, files `0600`), each file stops growing at 1 MiB, and a directory that no live session owns is removed after 7 days.

- **Project memory.** A project inside the session's directory (a subdirectory, or a directory linked in from outside a git work tree) can have its own memory identity. When a successful `read`, `edit` or `write` touches a file there, also inside Code Mode, the agent may read that project's committed notes (not its root, `.git` or `system/`, and not with `grep`, `glob` or writes), without a permission prompt for those notes, and recall also considers the notes of the three most recently touched projects. The first touch of each project adds one block to that tool result that lists its notes, `[Project memory: <dir>]`; you see it in the TUI too. A touch inside Code Mode adds the block to the result of the `execute` call that ran it. After a compaction the block comes again. `memory.project_scope.nudge` and `.recall` turn the block and the recall input off; with both off, no project notes are readable. The read access ends when you delete the session or stop the server.

senpi's desktop sync is not ported (see [docs/senpi-parity.md](docs/senpi-parity.md)).

## Limitations

- A server stop between a revert being staged and the plugin handling its outcome may leave the list as it was before the revert.
- A revert or fork whose boundary is hidden by a compaction isn't covered yet.
- Only normal use is supported: the plugin installed as shown above and loaded for the whole session.
- There's no desktop or web GUI panel; desktop, web and headless users still get continuations and reminders, but no toasts (including `/todo` output).
- Subagents get the `todo` tool and its prompt section too.
- opencode does not merge plugin options from the global and the project config: the project entry replaces the global one. So `disabled_skills` and `enabled_skills` are not combined across config files as omo combines them.
- `disabled_tools` removes tools registered before this plugin's own transform runs: opencode's built-in tools and this plugin's. Tools added later (such as MCP tools) are not removed, and the explore prompt is only rewritten for `lsp_*` names and `ast_grep_search`.
- Post-edit diagnostics and the comment checker only follow opencode's `write`, `edit` and `patch` tools; files changed by a shell command are not checked.
- Keep opencode's experimental `machines` flag off when you use the memory guard. With the flag on, the `cd` tool changes the session's working directory and file tools accept `local:` paths, so the guard can check a different path than the one the tool opens.
- On Windows, the memory guard reads `\\?\C:\...`, `\\.\C:\...` and `\\?\UNC\server\share\...` paths as the plain drive or UNC path. Admin share paths (`\\localhost\C$\...`) and volume GUID paths are not checked by path text, and the guard was not tested on a real Windows machine.

## Development

```sh
bun install
bun test             # unit tests
bun run typecheck    # tsc --noEmit
bun run qa:e2e       # real opencode 2.5.1 end-to-end suite (needs opencode credentials)
bun run qa:tui       # TUI screenshots
```

The plugin keeps each state for the same time that omo keeps it:

1. Work state that the agent reads or edits (plans, ledgers, loop state) goes in files under `.opencode-omo/`, where omo uses `.omo/`. The plugin does not read or write a project's `.omo/`, so it does not collide with omo in the same project.
2. Plugin state that must stay after a server restart goes in `ctx.storage` under the key `"<feature>:<sessionID>"` (for example `goal:<sessionID>` in `src/goal/store.ts`, and `first-turn:<sessionID>` in `src/todo/first-turn.ts`, because senpi keeps the first-turn reminder in the session history).
3. State that omo keeps in memory (state that a restart removes) goes in an in-memory Map or Set with the session ID as the key. The plugin removes it at the same time as omo, for example at a compaction (for example the "already reminded" record of the todo fan-out reminder in `src/todo/fanout-reminder.ts`).
4. A value that the plugin can find directly from the conversation is not stored. The plugin finds it again from the message history for each request (for example whether ultrawork is armed, in `src/ultrawork/inject.ts`).

In-memory state that only keeps the processing order or a cache, and that has no counterpart in omo (for example the `tails` Map in `src/goal/store.ts`), is not covered by rules 1-4.

## License

MIT, except the files that start with `SPDX-License-Identifier: LicenseRef-SUL-1.0`: `src/explore/prompt.ts` and `src/librarian/prompt.ts` (senpi's explore and librarian prompts) the ported ast-grep tools in `src/ast-grep/` (all but `binary.ts` and `register.ts`), the ultrawork files `src/ultrawork/classify.ts`, `src/ultrawork/directive.ts` and the `ultrawork` skill `skills/ultrawork/`, the skill pointer table and text `src/skill-pointers/pointers.ts`, the gate-reviewer prompt `src/gate-reviewer/prompt.ts`, the comment checker `src/comment-checker/`, the plan gate rules `src/plan-gate/guard.ts`, `src/plan-gate/tracker.ts` and `src/plan-gate/review-contract.ts`, the `ulw-plan` skill `skills/ulw-plan/` and the skill commands `src/skills/command.ts`, the `mass-ulw` skill `skills/mass-ulw/`, the `ulw-loop` skill `skills/ulw-loop/`, the `ulw-execute` skill `skills/ulw-execute/`, the `review-work` skill `skills/review-work/`, the `eval-integrity`, `programming`, `remove-ai-slops` and `refactor` skills in `skills/` (except `skills/programming/scripts/typescript/oxc/lint/oxlint-plugin/`, MIT, see its `LICENSE`), the `git` skill `skills/git/` with its settings code `src/git-master/` and `test/git-master/`, the `debugging`, `data-scientist`, `lsp-setup` and `coding-agent-sessions` skills in `skills/`, and the `frontend` and `visual-qa` skills in `skills/` (except the third-party content that `skills/frontend/ATTRIBUTION.md` lists, under Apache-2.0 or MIT) are under the Sustainable Use License 1.0 ([LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md)), which allows free non-commercial and internal use. The workflow code in `src/workflow/` and the tests ported from omo in `test/workflow/` are also under the Sustainable Use License 1.0, except `src/workflow/adapter/types.ts`, `src/workflow/adapter/opencode-sessions.ts`, `src/workflow/runtime/opencode-route.ts`, `src/workflow/runtime/logger.ts` and `src/workflow/register.ts`. These files keep the upstream text without an SPDX line, and their headers name the upstream file. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md) for third-party attributions.
