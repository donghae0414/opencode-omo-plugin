// senpi omo-senpi `components/memory/recall-drain-union.test.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 바꾼 점: senpi `before_agent_start` dispatch 대신 drain의 `prompt` 훅을 부르고, `pi.entries` 대신 `trace` 포트를 본다.
import { afterEach, describe, expect, test } from "bun:test"
import type { SessionPrompt } from "@opencode/plugin/promise/session"

import { PendingNudges } from "../../src/memory/core/recall/gate"
import { RecallLedger } from "../../src/memory/core/recall/ledger"
import { renderNudgeBlock } from "../../src/memory/core/recall/render"
import { createRecallDrain, type RecallDrain, type RecallNudgedTrace } from "../../src/memory/recall-drain"
import { RECALL_CUSTOM_TYPE } from "../../src/memory/recall-notice"
import { rmEfaultTolerant } from "./teardown.test-support"
import { ROLLOUTS_PATH, SESSION_ID, fixture, memorySettings } from "./recall-wiring.test-support"

const NUDGE = { path: ROLLOUTS_PATH, hint: "Drain kubernetes nodes before a rollout." }
const OTHER_NUDGE = { path: "reference/deployments.md", hint: "Review deployment ownership." }

async function setup(
  tempDirs: string[],
  options: {
    readonly queued?: readonly (typeof NUDGE)[]
    readonly pending?: readonly (typeof NUDGE)[]
    readonly take?: () => Promise<(typeof NUDGE)[]>
    readonly logs?: Array<{ message: string; details?: unknown }>
    readonly drainQueued?: () => (typeof NUDGE)[]
  } = {},
) {
  const { context } = await fixture(tempDirs)
  const pending = new PendingNudges(context.identityPaths.recallPending)
  if (options.pending !== undefined) await pending.write(SESSION_ID, options.pending)
  const traces: RecallNudgedTrace[] = []
  const logs = options.logs ?? []
  const queued = options.queued
  const drain = createRecallDrain({
    resolveContext: (sessionId) => (sessionId === SESSION_ID ? context : undefined),
    resolveSettings: () => memorySettings(),
    env: {},
    ledgerFor: () => new RecallLedger(context.identityPaths.recallLedger),
    pendingFor: () => ({ take: options.take ?? (() => pending.take(SESSION_ID)) }),
    ...(options.drainQueued === undefined
      ? queued === undefined
        ? {}
        : { drainQueued: () => [...queued] }
      : { drainQueued: options.drainQueued }),
    trace: (_sessionId, record) => void traces.push(record),
    logger: {
      info: (message, details) => logs.push({ message, details }),
      warn: (message, details) => logs.push({ message, details }),
      error: (message, details) => logs.push({ message, details }),
    },
  })
  return { context, pending, drain, traces, logs }
}

async function dispatch(drain: RecallDrain): Promise<unknown> {
  const event: Pick<SessionPrompt, "sessionID" | "metadata"> = { sessionID: SESSION_ID as SessionPrompt["sessionID"] }
  await drain.prompt(event)
  return event.metadata?.[RECALL_CUSTOM_TYPE]
}

describe("recall prompt-drain union", () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rmEfaultTolerant(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })),
    )
  })

  test("#given queued and file nudges share a path #when the prompt starts #then one block and one prompt entry are produced", async () => {
    const { pending, drain, traces } = await setup(tempDirs, { queued: [NUDGE], pending: [NUDGE] })
    const block = await dispatch(drain)

    expect(block).toBe(renderNudgeBlock(NUDGE))
    expect(typeof block === "string" ? block.match(/<recalled-memory /g) : []).toHaveLength(1)
    expect(traces).toEqual([{ version: 1, nudges: [NUDGE], via: "prompt" }])
    expect(await pending.take(SESSION_ID)).toEqual([])
  })

  test("#given a queued path is already ledgered #when the prompt starts #then the queued nudge still injects", async () => {
    const { context, drain } = await setup(tempDirs, { queued: [NUDGE] })
    await new RecallLedger(context.identityPaths.recallLedger).markSurfaced(SESSION_ID, [
      { path: NUDGE.path, hash: "prior" },
    ])

    const block = await dispatch(drain)

    expect(block).toBe(renderNudgeBlock(NUDGE))
  })

  test("#given draining the queue throws #when the prompt starts #then the file nudge injects and warns", async () => {
    const logs: Array<{ message: string; details?: unknown }> = []
    const { drain } = await setup(tempDirs, {
      pending: [NUDGE],
      logs,
      drainQueued: () => {
        throw new Error("queue unavailable")
      },
    })
    const block = await dispatch(drain)

    expect(block).toBe(renderNudgeBlock(NUDGE))
    expect(logs.some(({ message }) => message.includes("queued drain skipped"))).toBe(true)
  })

  test("#given taking the pending file throws #when the prompt starts #then the queued nudge injects and warns", async () => {
    const logs: Array<{ message: string; details?: unknown }> = []
    const { drain } = await setup(tempDirs, {
      queued: [OTHER_NUDGE],
      logs,
      take: async () => {
        throw new Error("pending unavailable")
      },
    })

    const block = await dispatch(drain)

    expect(block).toBe(renderNudgeBlock(OTHER_NUDGE))
    expect(logs.some(({ message }) => message.includes("pending take skipped"))).toBe(true)
  })
})
