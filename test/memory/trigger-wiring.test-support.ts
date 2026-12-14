// senpi omo-senpi `components/memory/trigger-wiring.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: opencode 수명 주기 메서드를 직접 부르는 테스트에 예약 저장소를 제공한다.
import { onTestFinished } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout.ts"
import type { MemoryIdentity } from "../../src/memory/core/identity/resolve.ts"
import { ReflectionReservationStore } from "../../src/memory/core/reflection/reservation.ts"
import { TranscriptJournal } from "../../src/memory/core/journal/store.ts"
import type { ReflectionRequest } from "../../src/memory/core/reflection/machine.ts"
import type { MemoryPendingLedger } from "../../src/memory/context.ts"
import {
  createReflectionTriggerWiring,
  type ReflectionTriggerSession,
} from "../../src/memory/trigger-wiring.ts"

export const CONVERSATION = "conversation-a"

export type Fixture = {
  readonly ledger: MemoryPendingLedger
  readonly store: ReflectionReservationStore
  readonly launches: ReflectionRequest[]
  readonly logs: Array<{ level: string; message: string; details?: unknown }>
  readonly wiring: ReturnType<typeof createReflectionTriggerWiring>
}

export async function fixture(
  options: {
    readonly stepCount?: number
    readonly onCompaction?: boolean
    readonly steps?: number
    readonly onLaunch?: (request: ReflectionRequest) => void
    readonly withoutLaunchHandler?: boolean
    readonly session?: ReflectionTriggerSession | undefined
    readonly enabled?: boolean
    readonly onCompactionAccepted?: (conversationId: string) => void
  } = {},
): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "omo-trigger-wiring-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const identity: MemoryIdentity = {
    id: "agent-test",
    safeSlug: "agent-test",
    paths: buildIdentityPaths(root, "agent-test"),
  }
  const journal = new TranscriptJournal({ journalDir: join(identity.paths.transcripts, CONVERSATION) })
  await journal.reconcile(
    Array.from({ length: options.steps ?? 2 }, (_value, index) => ({
      kind: "assistant" as const,
      messageId: `assistant-${index + 1}`,
      textBlocks: [`step ${index + 1}`],
    })),
  )
  let nextRunId = 0
  const store = new ReflectionReservationStore({
    identity,
    config: { stepCount: options.stepCount ?? 1, onCompaction: options.onCompaction ?? true },
    getJournal: async (conversationId) => {
      if (conversationId !== CONVERSATION) throw new Error(`missing journal: ${conversationId}`)
      return journal
    },
    createRunId: () => `run-${++nextRunId}`,
  })

  const ledger: MemoryPendingLedger = { pendingCompaction: false }
  const launches: ReflectionRequest[] = []
  const logs: Array<{ level: string; message: string; details?: unknown }> = []
  const session: ReflectionTriggerSession = {
    conversationId: CONVERSATION,
    ledger,
    engine: store,
    ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
  }
  const resolvedSession = "session" in options ? options.session : session

  const wiring = createReflectionTriggerWiring({
    resolveSession: () => resolvedSession,
    ...(options.withoutLaunchHandler === true
      ? {}
      : { onLaunch: options.onLaunch ?? ((request: ReflectionRequest) => void launches.push(request)) }),
    ...(options.onCompactionAccepted === undefined ? {} : { onCompactionAccepted: options.onCompactionAccepted }),
    logger: {
      info: (message, details) => logs.push({ level: "info", message, details }),
      warn: (message, details) => logs.push({ level: "warn", message, details }),
      error: (message, details) => logs.push({ level: "error", message, details }),
    },
  })
  return { ledger, store, launches, logs, wiring }
}
