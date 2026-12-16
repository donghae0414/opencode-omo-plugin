// senpi omo-senpi `components/memory/recall-drain.test.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 바꾼 점:
// - senpi `before_agent_start` dispatch 대신 drain의 `prompt` 훅(opencode `session.prompt`)을 부른다. 숨은 메시지 대신 그 사용자 메시지
//   metadata의 `RECALL_CUSTOM_TYPE` 블록을 본다.
// - senpi `pi.entries`(appendEntry) 대신 `trace` 포트가 받은 record를 본다.
// - preview: opencode preview 요청은 `session.prompt`를 부르지 않고 `context` 훅만 부른다. 그래서 notice의 `context` 훅을 먼저 실행해도
//   아무것도 소비하지 않고, 그 뒤의 진짜 prompt가 힌트를 넣는지 본다.
import { afterEach, describe, expect, test } from "bun:test"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"

import type { MemoryIdentityContext } from "../../src/memory/context"
import { GitMemoryRepo } from "../../src/memory/core/git/repo"
import { PendingNudges } from "../../src/memory/core/recall/gate"
import { RecallLedger } from "../../src/memory/core/recall/ledger"
import { renderNudgeBlock } from "../../src/memory/core/recall/render"
import { createMemoryNotice } from "../../src/memory/notice.ts"
import { createRecallDrain, type RecallNudgedTrace } from "../../src/memory/recall-drain"
import { RECALL_CUSTOM_TYPE, createMemoryRecallWiring } from "../../src/memory/recall-wiring"
import { rmEfaultTolerant } from "./teardown.test-support"
import { SESSION_ID, ROLLOUTS_PATH, fakeSessions, fixture, memorySettings } from "./recall-wiring.test-support"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rmEfaultTolerant(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })),
  )
})

interface WiringInput {
  readonly repo: GitMemoryRepo
  readonly identity: MemoryIdentityContext
  readonly recall?: Record<string, unknown>
  readonly env?: Record<string, string | undefined>
  readonly logs?: Array<{ message: string; details?: unknown }>
  readonly ledgerFor?: (context: MemoryIdentityContext) => RecallLedger
  readonly trace?: (sessionId: string, record: RecallNudgedTrace) => void
}

function wiringFor(input: WiringInput) {
  const settings = memorySettings({ recall: { ...input.recall } })
  const traces: RecallNudgedTrace[] = []
  const wiring = createMemoryRecallWiring({
    resolveContext: (sessionId) => (sessionId === SESSION_ID ? input.identity : undefined),
    resolveSettings: () => settings,
    createRepo: () => input.repo,
    env: input.env ?? {},
    session: fakeSessions().reader,
    trace: input.trace ?? ((_sessionId, record) => void traces.push(record)),
    ...(input.ledgerFor === undefined ? {} : { ledgerFor: input.ledgerFor }),
    ...(input.logs === undefined
      ? {}
      : {
          logger: {
            info: (message, details) => input.logs?.push({ message, details }),
            warn: (message, details) => input.logs?.push({ message, details }),
            error: (message, details) => input.logs?.push({ message, details }),
          },
        }),
  })
  return { wiring, traces }
}

/** omo `dispatch(pi, ctx)`이다. 사용자 메시지 하나를 받아들이고 그 metadata의 recall 블록을 돌려준다. */
async function prompt(drain: { prompt(event: Pick<SessionPrompt, "sessionID" | "metadata">): Promise<unknown> }) {
  const event: Pick<SessionPrompt, "sessionID" | "metadata"> = { sessionID: SESSION_ID as SessionPrompt["sessionID"] }
  await drain.prompt(event)
  return event.metadata?.[RECALL_CUSTOM_TYPE]
}

const NUDGE = { path: ROLLOUTS_PATH, hint: "Drain kubernetes nodes before a rollout." }

describe("createMemoryRecallWiring pending-nudge injection", () => {
  test("#given a pending nudge from delivery #when the prompt hook runs #then the hidden sourced block is injected", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    await new PendingNudges(context.identityPaths.recallPending).write(SESSION_ID, [NUDGE])
    const { wiring } = wiringFor({ repo, identity: context })

    // when
    const block = await prompt(wiring.drain)

    // then
    expect(block).toBe(renderNudgeBlock(NUDGE))
    expect(block).toContain(`<recalled-memory source="[[${ROLLOUTS_PATH}]]">`)
  }, 30_000)

  test("#given a pending nudge #when a preview request runs before a real turn #then preview consumes nothing and the real turn still injects it", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const pending = new PendingNudges(context.identityPaths.recallPending)
    await pending.write(SESSION_ID, [NUDGE])
    const { wiring, traces } = wiringFor({ repo, identity: context })
    const notice = createMemoryNotice({
      sessions: { get: async () => undefined },
      settings: memorySettings(),
      projection: { advance: async () => undefined },
      nudge: { nudgeTurns: async () => undefined },
      log: () => {},
      warn: (error) => {
        throw error
      },
      notify: async () => {},
    })

    // when: a preview only builds a request, so only the context hook runs
    const preview: Pick<SessionContext, "messages"> = { messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }
    notice.context(preview)
    expect(preview.messages).toHaveLength(1)
    expect(traces).toEqual([])
    const real = await prompt(wiring.drain)

    // then
    expect(real).toBe(renderNudgeBlock(NUDGE))
    expect(traces).toEqual([{ version: 1, nudges: [NUDGE], via: "prompt" }])
  }, 30_000)

  test("#given an injected nudge #when the turn starts #then the path is ledgered and the pending file is consumed", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const pending = new PendingNudges(context.identityPaths.recallPending)
    await pending.write(SESSION_ID, [NUDGE])
    const { wiring } = wiringFor({ repo, identity: context })

    // when
    await prompt(wiring.drain)

    // then
    expect(await new RecallLedger(context.identityPaths.recallLedger).surfacedPaths(SESSION_ID)).toEqual(
      new Set([ROLLOUTS_PATH]),
    )
    expect(await pending.take(SESSION_ID)).toEqual([])
  }, 30_000)

  test("#given an injected nudge #when the turn starts #then the visible trace entry names the surfaced path", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    await new PendingNudges(context.identityPaths.recallPending).write(SESSION_ID, [NUDGE])
    const { wiring, traces } = wiringFor({ repo, identity: context })

    // when
    await prompt(wiring.drain)

    // then
    expect(traces).toEqual([{ version: 1, nudges: [NUDGE], via: "prompt" }])
  }, 30_000)

  test("#given a failing ledger #when a nudge is injected #then the injection still lands and the failure is logged", async () => {
    // given: bookkeeping is advisory, so it must never consume an already-composed nudge
    const { repo, context } = await fixture(tempDirs)
    await new PendingNudges(context.identityPaths.recallPending).write(SESSION_ID, [NUDGE])
    const logs: Array<{ message: string; details?: unknown }> = []
    class BrokenLedger extends RecallLedger {
      override async markSurfaced(): Promise<void> {
        throw new Error("ledger unavailable")
      }
    }
    const { wiring } = wiringFor({
      repo,
      identity: context,
      logs,
      ledgerFor: (identity) => new BrokenLedger(identity.identityPaths.recallLedger),
    })

    // when
    const block = await prompt(wiring.drain)

    // then
    expect(block).toBe(renderNudgeBlock(NUDGE))
    expect(logs.length).toBeGreaterThan(0)
  }, 30_000)

  test("#given a trace port that throws #when a nudge is injected #then the model still receives it", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    await new PendingNudges(context.identityPaths.recallPending).write(SESSION_ID, [NUDGE])
    const logs: Array<{ message: string; details?: unknown }> = []
    const { wiring } = wiringFor({
      repo,
      identity: context,
      logs,
      trace: () => {
        throw new Error("entry channel unavailable")
      },
    })

    // when
    const block = await prompt(wiring.drain)

    // then
    expect(block).toBe(renderNudgeBlock(NUDGE))
    expect(logs.length).toBeGreaterThan(0)
  }, 30_000)

  test("#given no pending nudge #when the prompt hook runs #then no block and no entry are produced", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const { wiring, traces } = wiringFor({ repo, identity: context })

    // when
    const block = await prompt(wiring.drain)

    // then
    expect(block).toBeUndefined()
    expect(traces).toEqual([])
  }, 30_000)

  test("#given recall disabled by config #when a nudge is pending #then nothing is injected", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    await new PendingNudges(context.identityPaths.recallPending).write(SESSION_ID, [NUDGE])
    const { wiring, traces } = wiringFor({ repo, identity: context, recall: { enabled: false } })

    // when
    const block = await prompt(wiring.drain)

    // then
    expect(block).toBeUndefined()
    expect(traces).toEqual([])
  }, 30_000)

  test("#given a queued nudge #when the prompt hook runs #then the hidden sourced block is injected", async () => {
    const { context } = await fixture(tempDirs)
    const drain = createRecallDrain({
      resolveContext: () => context,
      resolveSettings: () => memorySettings(),
      env: {},
      ledgerFor: () => new RecallLedger(context.identityPaths.recallLedger),
      pendingFor: () => ({ take: async () => [] }),
      drainQueued: () => [NUDGE],
    })

    const block = await prompt(drain)

    expect(block).toBe(renderNudgeBlock(NUDGE))
  }, 30_000)

  test("#given a memory worker child sentinel #when a nudge is pending #then the child receives nothing", async () => {
    // given: a memory child must never be handed the very hints the sidecar exists to produce
    const { repo, context } = await fixture(tempDirs)
    await new PendingNudges(context.identityPaths.recallPending).write(SESSION_ID, [NUDGE])

    for (const sentinel of ["SENPI_MEMORY_REFLECTION", "SENPI_MEMORY_FACTS"]) {
      const { wiring, traces } = wiringFor({ repo, identity: context, env: { [sentinel]: "1" } })

      // when
      const block = await prompt(wiring.drain)

      // then
      expect({ sentinel, block, entries: traces }).toEqual({ sentinel, block: undefined, entries: [] })
    }
  }, 30_000)
})
