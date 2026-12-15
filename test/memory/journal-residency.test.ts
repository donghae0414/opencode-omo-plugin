// senpi omo-senpi `components/memory/journal-residency.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 임시 디렉터리를 Node 파일 API로 지운다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { buildIdentityPaths, type MemoryIdentityPaths } from "../../src/memory/core/identity/layout.ts"
import { TranscriptJournal } from "../../src/memory/core/journal/store.ts"

import { JOURNAL_IDLE_EVICTION_MS } from "../../src/memory/journal-residency.ts"
import { createMemoryJournalWiring } from "../../src/memory/journal-wiring.ts"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

class TrackedJournal extends TranscriptJournal {
  released = false

  override releaseCache(): void {
    this.released = true
    super.releaseCache()
  }
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "omo-memory-journal-residency-"))
  roots.push(root)
  const clock = { at: 1_000_000 }
  const created = new Map<string, TrackedJournal[]>()
  const paths: MemoryIdentityPaths = buildIdentityPaths(root, "agent-test")
  const wiring = createMemoryJournalWiring({
    identityPaths: paths,
    now: () => clock.at,
    createJournal: (journalDir) => {
      const journal = new TrackedJournal({ journalDir })
      const sessionId = basename(journalDir)
      created.set(sessionId, [...(created.get(sessionId) ?? []), journal])
      return journal
    },
  })
  return { wiring, clock, created }
}

function turns(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    kind: "user" as const,
    messageId: `m${index}`,
    text: `turn ${index}`,
  }))
}

describe("journal residency (code-yeongyu/senpi#8168)", () => {
  test("#given many restored sessions that settled once and went idle #when a live session settles after the idle window #then every idle journal drops its rows and the live one keeps its own", async () => {
    // 준비
    const f = fixture()
    for (let index = 0; index < 50; index += 1) await f.wiring.journalFor(`parked-${index}`).reconcile(turns(8))

    // 실행
    f.clock.at += JOURNAL_IDLE_EVICTION_MS
    await f.wiring.journalFor("live").reconcile(turns(3))

    // 확인
    const parked = [...f.created.entries()].filter(([id]) => id.startsWith("parked-")).flatMap(([, list]) => list)
    expect(parked).toHaveLength(50)
    expect(parked.every((journal) => journal.released)).toBe(true)
    expect(f.created.get("live")?.[0]?.released).toBe(false)
  })

  test("#given sessions settling again inside the idle window #when another session settles #then none of them is evicted", async () => {
    // 준비
    const f = fixture()
    for (let index = 0; index < 50; index += 1) await f.wiring.journalFor(`storm-${index}`).reconcile(turns(8))

    // 실행
    f.clock.at += JOURNAL_IDLE_EVICTION_MS - 1
    await f.wiring.journalFor("probe").reconcile(turns(1))

    // 확인
    expect([...f.created.values()].flat().some((journal) => journal.released)).toBe(false)
  })

  test("#given a session evicted for idleness #when it settles again #then it reloads its journal from disk without duplicating rows", async () => {
    // 준비
    const f = fixture()
    await f.wiring.journalFor("session-0").reconcile(turns(8))
    f.clock.at += JOURNAL_IDLE_EVICTION_MS
    await f.wiring.journalFor("other").reconcile(turns(1))
    expect(f.created.get("session-0")?.[0]?.released).toBe(true)

    // 실행
    const result = await f.wiring.journalFor("session-0").reconcile(turns(9))

    // 확인
    expect(result).toEqual({ appended: 1, skipped: 8 })
    expect(await f.wiring.journalFor("session-0").readEntries()).toHaveLength(9)
  })

  test("#given a resident session #when the session closes #then its cached rows are released and its journal on disk is kept", async () => {
    // 준비
    const f = fixture()
    const journal = f.wiring.journalFor("session-alpha")
    await journal.reconcile(turns(5))

    // 실행
    f.wiring.release("session-alpha")

    // 확인
    expect(f.created.get("session-alpha")?.[0]?.released).toBe(true)
    const reopened = f.wiring.journalFor("session-alpha")
    expect(reopened).not.toBe(journal)
    expect(await reopened.readEntries()).toHaveLength(5)
  })
})
