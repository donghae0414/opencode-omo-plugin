// omo 원본 omo-senpi `components/memory/shutdown-drain.test.ts`(oh-my-openagent 4cda6c98f2)의 통합 사례를 이식했다.
// 바꾼 점: 플러그인의 stop과 reflection 메서드를 직접 부른다.
import { describe, expect, test } from "bun:test"
import { mkdir, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { TranscriptEntry } from "../../src/memory/core/journal/entries"
import { TranscriptJournal } from "../../src/memory/core/journal/store"
import { registerMemory } from "../../src/memory/register"
import { readSettings } from "../../src/options"
import { createFakeServerContext } from "../helpers/fake-context"
import { tempRoot } from "./commands/fixture"
import { withinDreamTest } from "./dream-trigger.test-support"

async function fixture(factsEnabled: boolean) {
  const root = tempRoot()
  const memoryRoot = join(root, "memory")
  const host = createFakeServerContext({ directory: root })
  const { id: sessionID } = await host.context.session.create()
  const warnings: string[] = []
  const reconcileFailure = Promise.withResolvers<void>()
  const settings = readSettings({
    memory: { agent: "drain-agent", dream: { idle_minutes: 0 }, facts: { enabled: factsEnabled } },
  }, (issue) => { throw new Error(issue) }).memory
  const wiring = await registerMemory(host.context, settings, {
    memoryRoot,
    now: () => 0,
    warn: (error) => {
      if (!(error instanceof Error)) throw error
      warnings.push(error.message)
      if (error.message.startsWith("memory bind-time reconcile failed")) reconcileFailure.resolve()
    },
    log: () => {},
    notify: async () => {},
  })
  const reflection = wiring.reflection
  if (reflection === undefined) throw new Error("reflection is not registered")
  const identity = await wiring.sessions.get(sessionID)
  if (identity === undefined) throw new Error("shutdown session did not bind")
  await reflection.prompted(sessionID)
  return { wiring, reflection, paths: identity.paths, sessionID, warnings, reconcileFailure }
}

function entry(kind: "user" | "assistant", messageId: string): TranscriptEntry {
  return {
    kind,
    text: `${kind} ${messageId}`,
    captured_at: "2026-08-10T00:00:00.000Z",
    source_line_id: `${messageId}:${kind}`,
    source_message_id: messageId,
  }
}

describe("plugin shutdown drain integration", () => {
  test("#given a bound session with journal rows and facts threshold met #when the plugin stops #then entries stay queued and no facts launch is invoked", async () => {
    const f = await fixture(true)
    const journal = new TranscriptJournal({ journalDir: join(f.paths.transcripts, f.sessionID) })
    await journal.append([entry("user", "m1"), entry("assistant", "m1")])

    await f.wiring.stop()

    const queued = await readdir(f.paths.factsQueue).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
      throw error
    })
    expect(queued.filter((name) => name.endsWith(".json") && name !== "consumed.json")).toHaveLength(1)
  })

  test("#given the reflection lock directory is a file #when first-user-settle reconcile rejects #then it is logged instead of crashing the host", async () => {
    const f = await fixture(false)
    await mkdir(f.paths.runtime, { recursive: true })
    await writeFile(f.paths.locks, "not a directory", "utf8")
    const failureLogged = withinDreamTest(f.reconcileFailure.promise, "bind-time reconcile failure was not logged")
    try {
      await Promise.all([f.reflection.settled(f.sessionID), failureLogged])
    } finally {
      await f.wiring.stop()
    }
    expect(f.warnings.filter((message) => message.startsWith("memory bind-time reconcile failed"))).toHaveLength(1)
  })
})
