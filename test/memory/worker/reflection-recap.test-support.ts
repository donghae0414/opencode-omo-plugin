// senpi omo-senpi `components/memory/worker/reflection-recap.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 보고서를 opencode 2.5.1의 text 이벤트 한 줄로 기록한다.
// 바꾼 점: 플러그인의 메모리 세션에서 identityContext를 만든다.
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"
import { identityContext } from "../../../src/memory/context"
import type { ReflectionCompletionRecord } from "../../../src/memory/worker/completion-contracts"

export function textEvent(text: string): string {
  return JSON.stringify({ type: "text", part: { type: "text", text } }) + "\n"
}

export async function recapFixture(root: string, overrides: Partial<ReflectionCompletionRecord> = {}) {
  const paths = buildIdentityPaths(root, "agent-test")
  const context = identityContext({
    identity: "agent-test",
    paths,
    durableRoot: paths.root,
  })
  const record: ReflectionCompletionRecord = {
    schemaVersion: 1,
    runId: "reflection-run-7",
    identity: context.identity,
    category: "quick",
    conversationIds: ["conversation-a", "conversation-b"],
    trigger: "manual",
    outcome: "merged",
    startedAt: "2026-09-09T12:00:00.000Z",
    finishedAt: "2026-09-09T12:00:01.000Z",
    mergedCommitSha: "a".repeat(40),
    filesChanged: 1,
    delivery: { status: "pending" },
    ...overrides,
  }
  const runDir = join(context.identityPaths.reflection, "runs", record.runId)
  const completionsDir = join(context.identityPaths.reflection, "completions")
  await mkdir(runDir, { recursive: true })
  await mkdir(completionsDir, { recursive: true })
  const ledger = {
    version: 1,
    runId: record.runId,
    attempt: 1,
    kind: "reflection",
    trigger: "manual",
    startedAt: record.startedAt,
    finalizedAt: record.finishedAt,
    hardDeadlineAt: 1000,
    terminationGraceMs: 100,
    deadlineAt: 1100,
    mergePolicy: "auto",
    worktreeDir: "synthetic",
    worktreeBranch: "synthetic",
    baseSha: "b".repeat(40),
    gitFilePath: "synthetic",
    gitFileSnapshot: "synthetic",
    commonConfigPath: "synthetic",
    commonConfigSnapshot: null,
    finalizePhase: "integrated",
    finalizeOutcome: "merged",
    integrationSha: record.mergedCommitSha,
    validatedChangedPaths: ["reference/synthetic.md"],
    conversationIds: record.conversationIds,
  }
  const outcome = {
    version: 1,
    runId: record.runId,
    attempt: 1,
    finishedAt: record.finishedAt,
    childExit: { code: 0, signal: null },
    timedOut: false,
  }
  const report = "# RECAP_SENTINEL\n\n한국어 기록\n- Saved synthetic preference\n"
  await Promise.all([
    writeFile(join(runDir, "ledger.json"), JSON.stringify(ledger)),
    writeFile(join(runDir, "outcome.json"), JSON.stringify(outcome)),
    writeFile(join(runDir, "child-stdout.log"), textEvent(report)),
    writeFile(join(completionsDir, `${record.runId}.json`), JSON.stringify(record)),
  ])
  return { context, record, runDir, completionsDir, ledger, outcome, report }
}
