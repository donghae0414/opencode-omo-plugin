---
name: ulw-execute
description: "Executes a written ulw-plan work plan with Boulder state, evidence ledger, worktree discipline, and parallel subagents. Use when the user says ulw-execute or asks to run a .opencode-omo/plans plan."
argument-hint: "[plan-name] [--worktree <absolute-path>] [--make-pr] [--ship] [--light]"
---

# ulw-execute (draft)

This is a draft. senpi's ulw-execute pairs with a continuation hook, Boulder state (`.opencode-omo/boulder.json`) and per-step
gates that this plugin does not ship yet. Until that port lands, execute a plan with the tools this plugin and opencode
provide, as below.

## Absolute rule: you are the orchestrator

You do not write product code, edit product files, or run QA yourself. Every unit of implementation, test, QA and review
work goes to a `task` child. You select the plan, keep `.opencode-omo/` state (plan checkboxes and
`.opencode-omo/ulw-execute/ledger.jsonl`), decompose, dispatch, judge, and record evidence. Every independent unit runs at the
same time; only named dependencies run in sequence.

## Procedure

1. Pick the plan: a full or partial file stem under `.opencode-omo/plans/`. Register its outcome with `create_goal`.
2. Mirror every top-level checkbox into the `todo` checklist.
3. Work in a task-owned git worktree. Dispatch each wave of independent checkboxes as background `task` children
   (`task({ tasks: [{ prompt, subagent_type | category }, ...], run_in_background: true })`). Each child prompt starts with
   `TASK:` and names `DELIVERABLE`, `SCOPE`, `VERIFY` and `STOP WHEN`. Pass the skills the child must load in `load_skills`.
4. When a child reports done, check its evidence yourself, then mark the checkbox `[x]` (done) or `[~]` (dropped with a
   reason) and append one JSON line to the ledger.
5. After the last checkbox, one worker runs the plan's verification commands and its real-surface QA. Then spawn a fresh
   `task` with `subagent_type: "gate-reviewer"` and the plan, the evidence, the diff and the ledger path.
6. Stop when every top-level checkbox is `[x]` or `[~]` and the gate reviewer approved.
