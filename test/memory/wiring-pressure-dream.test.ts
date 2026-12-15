// omo 원본 omo-senpi `components/memory/wiring-pressure-dream.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: 세션을 미리 바인딩하고 reflection 메서드를 직접 부른다. 압력 안내는 projection에서 확인한다.
import { describe, expect, spyOn, test } from "bun:test"
import { Session } from "@opencode/schema/session"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { GitMemoryRepo } from "../../src/memory/core/git"
import type { ReservedRun } from "../../src/memory/core/reflection/machine"
import { ReflectionReservationStore } from "../../src/memory/core/reflection/reservation"
import { createMemoryProjection, MEMORY_PRESSURE_METADATA_TOKEN } from "../../src/memory/projection"
import { createMemoryReflectionWiring } from "../../src/memory/reflection-wiring"
import { createMemorySessions } from "../../src/memory/sessions"
import { readSettings } from "../../src/options"
import { createFakeServerContext } from "../helpers/fake-context"
import { tempRoot } from "./commands/fixture"
import { withinDreamTest } from "./dream-trigger.test-support"

const PRESSURE_REQUEST = { trigger: "dream", origin: "pressure", conversationIds: [], snapshots: [] } as const

async function fixture(tokens: "above" | "below") {
  const root = tempRoot()
  const host = createFakeServerContext({ directory: root })
  const { storage, session } = host.context
  const sessionID = Session.ID.create()
  const now = () => 1_000
  const warn = (error: unknown): never => { throw error }
  const settings = readSettings({
    memory: { agent: "pressure-dream-agent", compile_warn_tokens: 50, dream: { idle_minutes: 0 }, reflection: { enabled: false } },
  }, (issue) => { throw new Error(issue) })
  const sessions = createMemorySessions({
    storage, settings: settings.memory, directory: root, memoryRoot: root, now, log: () => {}, oneShot: async () => false,
  })
  const identity = await sessions.get(sessionID)
  if (identity === undefined) throw new Error("pressure session did not bind")
  const repo = new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.identity })
  await repo.init({
    seedFiles: [{ relativePath: "system/persona.md", content: `---\ndescription: Persona\n---\n${"P".repeat(tokens === "above" ? 320 : 16)}` }],
  })
  const projection = createMemoryProjection({ sessions, session, storage, settings: settings.memory, now, warn })
  const wiring = createMemoryReflectionWiring(host.context, {
    sessions, settings, directory: root, pluginID: "fixture", now, notify: async () => {},
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    isIdle: async () => true, pressureReached: projection.pressureReached,
  })
  const attempts: ReservedRun["request"][] = []
  const reservation = Promise.withResolvers<ReservedRun>()
  const reserve = spyOn(ReflectionReservationStore.prototype, "tryReserve").mockImplementation(async (request) => {
    attempts.push(request)
    const run = { runId: "run-pressure", request }
    reservation.resolve(run)
    return { status: "pending", run }
  })
  const grow = async () => {
    await writeFile(join(repo.dir, "system", "learned.md"), `---\ndescription: Learned\n---\n${"L".repeat(320)}`)
    await repo.commitWrite(["system/learned.md"], "reflection grew system memory", {
      agentId: identity.identity,
      authorName: "Reflection Agent",
    })
  }
  const dispose = async () => {
    try {
      await wiring.stop()
    } finally {
      reserve.mockRestore()
    }
  }
  return { projection, wiring, attempts, reservation, grow, dispose, sessionID }
}

describe("memory pressure dream wiring", () => {
  test("#given committed system memory above pressure #when the first accepted turn settles #then one pressure dream launches after input and never before it", async () => {
    const f = await fixture("above")
    const realRead = ReflectionReservationStore.prototype.readState
    let pending: ReservedRun | undefined
    const readState = spyOn(ReflectionReservationStore.prototype, "readState").mockImplementation(
      async function (this: ReflectionReservationStore, options) {
        if (options === undefined && pending !== undefined) return { pending }
        return realRead.call(this, options)
      },
    )
    try {
      const context: Parameters<typeof f.projection.context>[0] = { sessionID: f.sessionID, system: [], tools: {} }
      await f.projection.context(context)
      await f.wiring.settled(f.sessionID)
      await f.wiring.settledAll()
      expect(context.system.some((part) => part.type === "text" && part.text.includes(MEMORY_PRESSURE_METADATA_TOKEN))).toBe(true)
      expect(f.attempts).toEqual([])

      const reserved = withinDreamTest(f.reservation.promise, "pressure reservation did not follow accepted input")
      f.wiring.input(f.sessionID)
      const [run] = await Promise.all([reserved, f.wiring.prompted(f.sessionID)])
      pending = run
      await f.wiring.settled(f.sessionID)
      await f.wiring.settledAll()
      expect(f.attempts).toEqual([PRESSURE_REQUEST])
    } finally {
      readState.mockRestore()
      await f.dispose()
    }
  })

  test("#given system memory below pressure at bind #when a later commit pushes it past the target and a turn settles #then the settle requests a pressure dream (#15054)", async () => {
    const f = await fixture("below")
    try {
      f.wiring.input(f.sessionID)
      await f.wiring.prompted(f.sessionID)
      await f.wiring.settled(f.sessionID)
      await f.wiring.settledAll()
      expect(f.attempts).toEqual([])

      await f.grow()
      f.wiring.input(f.sessionID)
      await f.wiring.settled(f.sessionID)
      await f.wiring.settledAll()
      expect(f.attempts).toEqual([PRESSURE_REQUEST])
    } finally {
      await f.dispose()
    }
  })

  test("#given system memory above pressure #when the reflection reconcile stalls #then the settle ends without it and the pressure dream is still requested (#15915, #12355)", async () => {
    const f = await fixture("below")
    const entered = Promise.withResolvers<void>()
    const parked = Promise.withResolvers<void>()
    let reconcileFinished = false
    const read = ReflectionReservationStore.prototype.readState
    const readState = spyOn(ReflectionReservationStore.prototype, "readState").mockImplementation(
      async function (this: ReflectionReservationStore, options) {
        if (options?.waitTimeoutMs === 0) {
          entered.resolve()
          await parked.promise
          reconcileFinished = true
        }
        return read.call(this, options)
      },
    )
    try {
      f.wiring.input(f.sessionID)
      await f.wiring.prompted(f.sessionID)
      await f.wiring.settledAll()
      await f.grow()
      const observing = withinDreamTest(entered.promise, "reflection reconcile did not start")
      const settled = f.wiring.settled(f.sessionID)
      await Promise.all([observing, withinDreamTest(settled, "settle did not end beside the parked reconcile")])
      await f.wiring.settledAll()
      expect(f.attempts).toEqual([PRESSURE_REQUEST])
      expect(reconcileFinished).toBe(false)
    } finally {
      parked.resolve()
      readState.mockRestore()
      await f.dispose()
    }
  })
})
