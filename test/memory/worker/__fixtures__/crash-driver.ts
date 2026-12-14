// senpi omo-senpi `components/memory/worker/__fixtures__/crash-driver.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: dream 실행 옵션을 제외한다.
// 종료 지점에는 테스트 본체가 아니라 별도 환경으로 시작한 자식 프로세스만 도달한다.
//
//   --root <dir> --run [--child commit|noop|commit-fail|commit-hang|commit-late-ok] [--deadline-ms <n>] [--kill-self-after-supervisor-exit]
//   --root <dir> --reconcile [--fail-receipt <event>] [--now-offset-ms <n>]

import { join } from "node:path"

import { appendMemoryReceiptOnce, type MemoryReceiptInput } from "../../../../src/memory/core/receipts/receipts"
import { buildIdentityPaths } from "../../../../src/memory/core/identity/layout"
import { ReflectionReservationStore } from "../../../../src/memory/core/reflection/reservation"
import { TranscriptJournal } from "../../../../src/memory/core/journal/store"
import type { MemoryIdentity } from "../../../../src/memory/core/identity/resolve"

import type { MemoryReceiptsPort } from "../../../../src/memory/receipts-port"
import { resolveAndPreflightMemoryLaunch, type ResolveAndPreflightMemoryLaunch } from "../../../../src/memory/worker/memory-launch-preflight"
import { reconcileReflectionRuns } from "../../../../src/memory/worker/run-reconciliation"
import { createRunnerHarness } from "../runner.test-support"

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const value = (name: string) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
const root = value("--root")
if (root === undefined) throw new Error("--root is required")
const report = (line: string) => {
  process.stdout.write(`${line}\n`)
}
const childMode = (mode: string | undefined) => {
  if (mode === undefined) return "commit" as const
  if (mode === "noop" || mode === "commit-fail" || mode === "commit-hang" || mode === "commit-late-ok") return mode
  throw new Error(`unknown --child mode ${mode}`)
}

if (flag("--run")) {
  const killSelf = flag("--kill-self-after-supervisor-exit")
  const observed: ResolveAndPreflightMemoryLaunch = (input) =>
    resolveAndPreflightMemoryLaunch({
      ...input,
      attempt: async (candidate, attemptNumber, nextAttempt) => {
        try {
          return await input.attempt(candidate, attemptNumber, nextAttempt)
        } catch (error) {
          report(`supervisor-exit: ${error instanceof Error ? error.message : String(error)}`)
          if (killSelf) process.kill(process.pid, process.platform === "win32" ? undefined : "SIGKILL")
          throw error
        }
      },
    })
  const harness = await createRunnerHarness({
    root,
    childMode: childMode(value("--child")),
    ...(value("--deadline-ms") === undefined ? {} : { deadlineMs: Number(value("--deadline-ms")) }),
    resolveAndPreflightLaunch: observed,
  })
  report(`reserved: ${harness.run.runId}`)
  const result = await harness.runner.launch(harness.run)
  report(`launched: ${JSON.stringify({ runId: result.runId, outcome: result.outcome })}`)
} else if (flag("--reconcile")) {
  const identity: MemoryIdentity = {
    id: "agent-test",
    safeSlug: "agent-test",
    paths: buildIdentityPaths(root, "agent-test"),
  }
  const store = new ReflectionReservationStore({
    identity,
    config: { stepCount: 1, onCompaction: true },
    getJournal: async (conversationId) =>
      new TranscriptJournal({ journalDir: join(identity.paths.transcripts, conversationId) }),
    createRunId: () => {
      throw new Error("reconciliation mints no run id")
    },
  })
  const failing = value("--fail-receipt")
  const receipts: MemoryReceiptsPort = {
    append: async (runtimeDir: string, input: MemoryReceiptInput) => {
      if (input.event === failing) throw new Error(`injected receipt loss for ${failing}`)
      return appendMemoryReceiptOnce(runtimeDir, input)
    },
  }
  const offset = Number(value("--now-offset-ms") ?? "0")
  const results = await reconcileReflectionRuns({
    identity,
    reservation: store,
    now: () => Date.now() + offset,
    receipts,
    warn: (message, fields) => report(`receipt-warning: ${message} ${JSON.stringify(fields)}`),
  })
  report(`reconciled: ${JSON.stringify(results)}`)
} else {
  throw new Error(`unknown crash-driver mode in ${join(...args)}`)
}
