---
name: ulw-loop
description: "A goal-like loop that decomposes work into systematic, evidence-bound ultrawork steps. Use when the user wants a goal loop or durable, checkpointed execution."
argument-hint: "<goal>"
metadata:
  short-description: Goal-like ultrawork loop for systematic decomposition
---

# ulw-loop (draft)

This is a draft. senpi's ulw-loop keeps its state (goals, criteria, evidence ledger, attempt directories) in a loop SDK
that this plugin does not ship yet. Until that port lands, run the loop with the tools this plugin and opencode provide,
as below.

## Run contract

1. Register the aggregate objective with `create_goal`: every deliverable, the success criteria, and one line that says
   when to stop. Goal creation is never skipped.
2. Mirror every atomic step into the `todo` checklist: one step per action, exactly one in progress, each transition
   marked the instant it happens.
3. Treat each sub-goal as a phase. For each phase: name its criteria, dispatch independent lanes as background
   `task` children (`run_in_background: true`; disjoint write scopes; overlapping lanes run in sequence), verify every criterion with
   real-surface evidence, and commit the verified unit.
4. Keep a durable notepad file (`mktemp -t ulw-loop-XXXXXX.md`) as the ledger: append each criterion's evidence, the
   artifact path, and PASS or FAIL. After a compaction, read the notepad and the todo list before anything else.
5. Final gate: spawn a fresh `task` with `subagent_type: "gate-reviewer"` and the goal, the criteria, the evidence, the full diff and the
   notepad path. Fix the blockers it cites against a criterion, then ask for a new review of the delta.
6. Stop when the goal's stop line holds with evidence in hand, then close the goal with `update_goal`.

## Non-negotiables

- Every success criterion needs observable evidence from a real surface (terminal, HTTP, browser, desktop app), or for
  CLI- or data-shaped criteria, CLI output, a database diff, or a parsed config dump. Tests alone never prove done.
- Evidence is bound to the tree it was captured at. When tracked content changes, re-run and re-record.
- Commit each verified work unit atomically in the repository's observed commit style.
