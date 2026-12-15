// omo 원본 omo-senpi `components/memory/dream-trigger.test-support.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: senpi 이벤트 대신 세션 id와 비동기 idle probe를 주입한다.
import { onTestFinished } from "bun:test"
import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import type { MemoryIdentity } from "../../src/memory/core/identity"
import type { InFlightReads } from "../../src/memory/core/compile/in-flight-reads"
import type { TranscriptEntry } from "../../src/memory/core/journal/entries"
import { TranscriptJournal } from "../../src/memory/core/journal/store"
import type { ReservedRun } from "../../src/memory/core/reflection/machine"
import { ReflectionReservationStore } from "../../src/memory/core/reflection/reservation"
import { createDreamTriggerWiring, DEFAULT_DREAM_TRIGGER_SETTINGS, DREAM_VOLUME_GATE_BYTES,
  type DreamGateProbe, type DreamTriggerSession, type DreamTriggerSettings } from "../../src/memory/dream-trigger"
import type { ShutdownDrainSteps } from "../../src/memory/shutdown-drain"
import { remainingTestTime } from "./facts/test-deadline.test-support"
import { rmEfaultTolerant } from "./teardown.test-support"

export const CONVERSATION = "conversation-a"
export const NOW_MS = Date.parse("2026-08-10T12:00:00.000Z")
export const IDLE_MS = 30 * 60_000

export function triggerSettings(overrides: Partial<DreamTriggerSettings> = {}): DreamTriggerSettings {
  return { ...DEFAULT_DREAM_TRIGGER_SETTINGS, ...overrides }
}

interface FakeScheduled {
  readonly handle: number
  readonly delayMs: number
  readonly fire: () => void
  cancelled: boolean
}

// 테스트에서 callback을 직접 실행한다.
export class FakeScheduler {
  readonly scheduled: FakeScheduled[] = []
  private nextHandle = 0

  schedule(fire: () => void, delayMs: number): unknown {
    const entry: FakeScheduled = { handle: ++this.nextHandle, delayMs, fire, cancelled: false }
    this.scheduled.push(entry)
    return entry.handle
  }

  cancel(handle: unknown): void {
    const entry = this.scheduled.find((candidate) => candidate.handle === handle)
    if (entry !== undefined) entry.cancelled = true
  }

  latest(): FakeScheduled {
    const entry = this.scheduled.at(-1)
    if (entry === undefined) throw new Error("expected a scheduled timer")
    return entry
  }
}

export interface Fixture {
  readonly scheduler: FakeScheduler
  readonly store: ReflectionReservationStore
  readonly launches: ReservedRun[]
  readonly warnings: { readonly message: string; readonly details: unknown }[]
  readonly wiring: ReturnType<typeof createDreamTriggerWiring>
  readonly identity: MemoryIdentity
  readonly session: DreamTriggerSession
}

export async function fixture(
  options: {
    readonly settings?: Partial<DreamTriggerSettings>
    readonly lastDreamAt?: string
    readonly conversationText?: string | null
    readonly reservationStore?: Pick<DreamTriggerSession["store"], "tryReserve" | "readState">
    readonly now?: () => number
    readonly work?: InFlightReads
    readonly isIdle?: (sessionId: string) => Promise<boolean>
    readonly env?: NodeJS.ProcessEnv
  } = {},
): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "omo-dream-trigger-"))
  onTestFinished(() => rmEfaultTolerant(root))
  const identity: MemoryIdentity = {
    id: "agent-test",
    safeSlug: "agent-test",
    paths: buildIdentityPaths(root, "agent-test"),
  }
  const text =
    options.conversationText === undefined ? "x".repeat(DREAM_VOLUME_GATE_BYTES + 1) : options.conversationText
  if (text !== null) await writeConversation(identity.paths.transcripts, CONVERSATION, text)
  if (options.lastDreamAt !== undefined) {
    const dreamDir = join(identity.paths.runtime, "dream")
    await mkdir(dreamDir, { recursive: true })
    await writeFile(
      join(dreamDir, "state.json"),
      `${JSON.stringify({ last_dream_at: options.lastDreamAt, lastRunId: "run-0" })}\n`,
    )
  }
  let runCounter = 0
  const store = new ReflectionReservationStore({
    identity,
    config: {},
    getJournal: async (conversationId) => {
      return new TranscriptJournal({ journalDir: join(identity.paths.transcripts, conversationId) })
    },
    createRunId: () => `run-${++runCounter}`,
  })
  const launches: ReservedRun[] = []
  const session: DreamTriggerSession = {
    conversationId: CONVERSATION,
    identity: identity.id,
    identityPaths: identity.paths,
    getJournal: async (conversationId) =>
      new TranscriptJournal({ journalDir: join(identity.paths.transcripts, conversationId) }),
    store:
      options.reservationStore === undefined
        ? store
        : { ...options.reservationStore, complete: store.complete.bind(store) },
    launch: (run) => launches.push(run),
  }
  const scheduler = new FakeScheduler()
  const warnings: { readonly message: string; readonly details: unknown }[] = []
  const wiring = createDreamTriggerWiring({
    env: options.env ?? {},
    resolveSession: (sessionId) => (sessionId === CONVERSATION ? session : undefined),
    isIdle: options.isIdle ?? (async () => true),
    resolveSessionById: (sessionId) => (sessionId === CONVERSATION ? session : undefined),
    resolveSettings: () => triggerSettings(options.settings),
    now: options.now ?? (() => NOW_MS),
    scheduler,
    ...(options.work === undefined ? {} : { work: options.work }),
    logger: {
      info: () => {},
      warn: (message, details) => warnings.push({ message, details }),
      error: () => {},
    },
  })
  return { scheduler, store, launches, warnings, wiring, identity, session }
}

export async function writeConversation(transcriptsDir: string, conversationId: string, text: string): Promise<void> {
  const dir = join(transcriptsDir, conversationId)
  await mkdir(dir, { recursive: true })
  const entry: TranscriptEntry = {
    kind: "user",
    text,
    captured_at: "2026-08-10T11:00:00.000Z",
    source_line_id: `${conversationId}:line:0`,
    source_message_id: `${conversationId}:message:0`,
  }
  await writeFile(join(dir, "transcript.jsonl"), `${JSON.stringify(entry)}\n`)
}

export async function fireTimer(fixture: Fixture): Promise<void> {
  fixture.scheduler.latest().fire()
  await fixture.wiring.whenIdle()
}

export function gateProbe(input: { readonly lastDreamAtMs?: number | null; readonly unreflectedBytes?: number } = {}): {
  readonly probe: DreamGateProbe
  readonly calls: { lastDreamAt: number; unreflectedBytes: number }
} {
  const calls = { lastDreamAt: 0, unreflectedBytes: 0 }
  return {
    calls,
    probe: {
      nowMs: NOW_MS,
      lastDreamAtMs: async () => {
        calls.lastDreamAt += 1
        return input.lastDreamAtMs === undefined ? null : input.lastDreamAtMs
      },
      unreflectedBytes: async () => {
        calls.unreflectedBytes += 1
        return input.unreflectedBytes === undefined ? DREAM_VOLUME_GATE_BYTES + 1 : input.unreflectedBytes
      },
    },
  }
}

export const noopSteps: ShutdownDrainSteps = {
  flushJournal: async () => {},
  enqueueFinalDelta: async () => {},
  flushSkillsUsage: async () => {},
}

export async function withinDreamTest<T>(operation: Promise<T>, message: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), remainingTestTime())
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}
