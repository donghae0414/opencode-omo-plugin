---
name: ulw-loop
description: "A goal-like loop that decomposes work into systematic, evidence-bound ultrawork steps. Use when the user wants a goal loop or durable, checkpointed execution."
argument-hint: "<goal>"
metadata:
  short-description: Goal-like ultrawork loop for systematic decomposition
---

# ulw-loop

Use this skill when the user asks for `ulw-loop`, `ulw`, durable goal execution, evidence-led work, manual QA, or checkpointed long-running delivery.

This skill is compact by design: the run contract below is the whole bootstrap. `references/full-workflow.md` and `references/define-goal.md` carry the full doctrine; open a section only when the phase you are in needs it.

## Run contract

1. Create goals with the `ulw_loop` tool: `ulw_loop({ operation: "create-goals", args: { brief } })`. The tool binds this session, so never pass a session id or a plan path. If the envelope reports `ULW_LOOP_PLAN_EXISTS_COMPLETE` (this session's aggregate is already complete), unrelated new work needs a fresh session; `create-goals` with `args: { brief, force: true }` is only for deliberately overwriting completed evidence.
2. Register the aggregate objective from the returned handoff with `create_goal`, shaped by `references/define-goal.md`. Goal creation is NEVER skipped.
3. Mirror every atomic step into the live `todo` checklist: one granular step per action, exactly one in_progress, transitions marked the instant they happen. Use the ultrawork directive’s Task resources and todo rules; read those sections of the bundled `ultrawork` skill if absent from context.
4. Treat each goal as a phase: create its own worktree off the integration base; dispatch its dependency-ordered lanes as ONE `workflow` run (read the mass-ulw skill first; ordering-free lanes stay a `task` batch); verify every criterion with real-surface evidence; land the worktree on the integration base at `ulw_loop({ operation: "checkpoint", args: { goalId, status: "complete", evidence } })` per the repository's flow (direct merge or merged PR); define the next goal's run from what this one proved. Tests alone never prove done. When a mass-ulw pointer accompanies this skill, this contract still owns goals, criteria, evidence, and checkpoints.
5. Stop when the goal's WHEN-TO-STOP line holds with evidence in hand.

When the injected ultrawork directive accompanies this skill, its goal/notepad/todo bootstrap is subsumed by this contract: the loop SDK owns goal state and the loop ledger is the notepad. Do not create a second one.

## The tool: one call per operation

Every ulw-loop operation is one call of the plugin's `ulw_loop` tool: `operation` names the operation and `args` carries its argument fields. Call it directly, or as `tools.ulw_loop(...)` inside a Code Mode `execute` program. There is no SDK to import and no CLI to spawn.

```js
ulw_loop({ operation: "status" })
```

Rules that keep it working:

- Every call resolves to an envelope, never a throw: `{ ok: true, operation, result, nextActions, warnings? }` or `{ ok: false, operation, error: { code, message }, warnings? }`. `nextActions` are things to do next; `warnings` are facts to know (a driver objective that differs). Read `nextActions` before deciding the next step, and branch on `error.code`, not on the message text.
- `nextActions` and messages name SDK calls such as `agentToolkit.checkpoint({ ... })`. Run each one as the `ulw_loop` operation of the same name with the same fields in `args`: the camelCase method becomes the kebab-case operation (`recordEvidence` -> `record-evidence`).
- Never pass a session id or plan path. The tool binds the calling session's id and directory on each call; state lives under `.opencode-omo/ulw-loop/<session-id>/`. `status().result.binding` shows `{ cwd, sessionId, goalStoreKey }`.
- The driver snapshot is filled automatically from this session's goal store. Pass `codexGoalJson` only to override it.

Operations (argument fields are exact):

| Operation | Args |
|---|---|
| `help` | none; `result.operations[]` carries `name` (the operation to pass), `method` (its camelCase SDK name), `args` (field -> type, `?` = optional), `description`, `mutating` — enough to recover every call below after a compaction |
| `status` | none; `result` carries `plan`, `summary`, `nextActions`, `evidenceRoot` (stable plan-level artifact dir), `currentAttemptDir` (moves with the active goal), `binding` (`cwd`, `sessionId`, `goalStoreKey`), `driver` (`available`, `status`, `objectiveMatchesPlan`, `objectiveAcknowledged`) |
| `create-goals` | `{ brief, codexGoalMode?, force?, validationBatchesJson? }` |
| `complete-goals` | `{ retryFailed? }`; acquires the next eligible goal or resumes the in-progress one |
| `criteria` | `{ goalId }` |
| `record-evidence` | `{ goalId, criterionId, status: "pass" \| "fail" \| "blocked", evidence, notes?, artifacts? }`; every `artifacts` path must exist (resolved against the session cwd, `ULW_LOOP_EVIDENCE_ARTIFACT_MISSING` otherwise) and is stored on the criterion and the ledger entry, repo-relative when inside the cwd |
| `checkpoint` | `{ goalId, status: "complete" \| "failed" \| "blocked", evidence, codexGoalJson?, qualityGateJson? }`, or `{ printTemplate: true, goalId? }` for the quality-gate template |
| `steer` | `{ kind, source: "finding", evidence, rationale, ...kind fields }`; kinds and their fields are in `references/full-workflow.md` |
| `add-goal` | `{ title, objective, successCriteria? }` with `successCriteria: [{ scenario, expectedEvidence, userModel?, essential? }]`; omit it and the three seeded placeholders name the exact `steer` call (`kind: "revise_criterion"`) that replaces each one |
| `record-review-blockers` | `{ goalId, title, objective, evidence, codexGoalJson? }` |

## Non-Negotiables

- Write loop state only through the `ulw_loop` tool; it lives under `.opencode-omo/ulw-loop/<session-id>/` and is never hand-edited. Mutations are serialized across processes by the session's `.state.lock`, so parallel `record-evidence` calls from workers are safe.
- Register goals up front, shaped by `references/define-goal.md` (`ulw_loop({ operation: "create-goals", args: { brief } })`, then `create_goal` from the returned handoff), and mirror every atomic step into the live `todo` checklist: one ultra-granular step per action, exactly one in_progress, transitions marked the instant they happen.
- After any compaction or context loss, re-read brief + goals + ledger FIRST plus `ulw_loop({ operation: "status" })` (`help` lists every operation with its argument fields), then resume; never re-plan from scratch.
- If `create-goals` answers `ULW_LOOP_PLAN_EXISTS_COMPLETE`, this session's aggregate is already done: start unrelated new work in a fresh session instead of steering or forcing the completed state. Use `force: true` only to intentionally overwrite completed evidence.
- Every success criterion needs observable evidence from a real surface: a channel (terminal/TUI via the xterm.js web terminal, HTTP, browser, computer-use) or, for CLI- or data-shaped criteria, an auxiliary surface (CLI stdout, DB diff, parsed config dump).
- Evidence is bound to the tree it was captured at (`git rev-parse --short "HEAD^{tree}"`); it goes stale only when tracked content changes — a rebase or amend that keeps the tree identical keeps it valid. When the tree differs, re-run at the current HEAD and re-record, never relabel or regenerate. Record only after cleanup receipts exist.
- Delegate code edits, test writes, fixes, and QA execution to right-sized omo-senpi subagents through the native `task` tool or through `workflow` nodes when the phase's lanes carry ordering.
- Use `git` for git-tracked edits: inspect recent and touched-path commit history, then commit each verified work unit atomically in the repository's observed language, scope, and message style with only that unit's files staged. Never carry verified units into a later omnibus commit. Then push, open the PR, wait for CI and merge with the GitHub CLI (`gh`).

## Native Senpi Task Contract

Senpi already exposes its real subagent spawn surface through the omo-senpi `task` component. Use it directly. Do not route delegation through external agent-protocol threads or another harness.

| Intent | Native Senpi tool |
| --- | --- |
| Spawn one worker | `task({ prompt, subagent_type | category, run_in_background: true })` |
| Fan out independent workers | `task({ tasks: [{ prompt, subagent_type | category }, ...], run_in_background: true })` |
| Send context or correction | `task_send({ to, message })` (`to` is the task id or name) |
| Inspect one midpoint | `task_output({ task_id, mode: "tail" })` |
| Stop a runaway worker | `task_cancel({ task_id })` |

Every worker prompt starts with `TASK:` and names `DELIVERABLE`, `SCOPE`, `VERIFY`, and `STOP WHEN`. Put requested skill names and all required context inside `prompt`; children do not inherit interview context automatically.

## Driver goal lifecycle

The session goal you create with `create_goal` is a DRIVER the loop instructs, never a gate. A checkpoint accepts an optional driver snapshot, records it verbatim, and never rejects on its status or objective; the advice comes back in `nextActions`. The snapshot is filled from this session's goal store automatically, so pass `codexGoalJson` only to override it. If the driver was completed early, the advice tells you to `create_goal` again with the plan's objective verbatim - a completed goal is replaced, not reused. If the driver is paused or usage/budget limited, the advice tells you to resume it. A different objective is a warning, not a refusal, and it is reported once: the first checkpoint under that driver records the objective in the plan (`acknowledgedDriverObjectives`) and later calls stay quiet; `status().result.driver` shows the relation at any time. `create_goal` is advised only when the goal store really holds no goal. That is the `ulw_loop` tool's behavior only: the loop policy still treats a different active goal as a blocker — stop and surface the conflict (references/full-workflow.md, step 3).
