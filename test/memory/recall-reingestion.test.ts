// senpi omo-senpi `components/memory/recall-reingestion.test.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// Re-ingestion guard for injected recall hints (plan .omo/plans/memorian-recall-m1.md unit 4).
//
// The facts queue payload and the reflection/dream transcript payload are BOTH derived from the
// transcript journal, and the journal is written from the session projection. That single seam is
// therefore the narrowest place where an injected omo-kibitzer:recall hint could re-enter memory,
// so it is pinned here for both consumers at once.
//
// 바꾼 점:
// - senpi 가지 항목과 `projectSessionEntries` 대신 opencode 메시지와 `transcriptProjections`(`transcript.ts`)를 쓴다.
// - opencode에서 recall 힌트와 notice는 사용자 메시지 metadata에 있다(`recall-drain.ts`, `notice.ts`). senpi의 숨은 custom 메시지와
//   옛 writer 모양은 opencode에서 플러그인이 넣는 `synthetic` 메시지에 해당한다. 사람에게 보이는 nudged 항목은 opencode에서 toast이고
//   세션에 남지 않으므로 그 행은 없다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import { TranscriptJournal } from "../../src/memory/core/journal/store"
import { createMemoryJournalWiring } from "../../src/memory/journal-wiring"
import { MEMORY_NOTICE_MARK } from "../../src/memory/notice.ts"
import { RECALL_CUSTOM_TYPE } from "../../src/memory/recall-wiring"
import { transcriptProjections } from "../../src/memory/transcript.ts"
import { rmSyncEfaultTolerant } from "./teardown.test-support"

const RECALL_TEXT = "<recalled-memory>drain kubernetes nodes before a rollout</recalled-memory>"
const SESSION_ID = "session-reingestion"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSyncEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})

function messages(): readonly Record<string, unknown>[] {
  return [
    {
      type: "user",
      id: "u1",
      text: "how do we ship",
      time: { created: 0 },
      // The shape the drain and the notice leave on an accepted prompt.
      metadata: {
        [RECALL_CUSTOM_TYPE]: RECALL_TEXT,
        [MEMORY_NOTICE_MARK]: "<memory_notice>1 previous message</memory_notice>",
      },
    },
    // A plugin-inserted message carrying the same payload.
    { type: "synthetic", id: "m1", text: RECALL_TEXT, time: { created: 0 } },
    { type: "assistant", id: "a1", content: [{ type: "text", text: "we ship on fridays" }], time: { created: 0 } },
  ]
}

describe("recall re-ingestion guard", () => {
  test("#given an injected recall hint in the session #when session messages are projected #then only real conversation rows survive", () => {
    // when
    const projections = transcriptProjections(messages())

    // then
    expect(projections.map((projection) => projection.messageId)).toEqual(["u1", "a1"])
    expect(JSON.stringify(projections)).not.toContain("recalled-memory")
    expect(JSON.stringify(projections)).not.toContain("memory_notice")
  })

  test("#given a reconciled session containing a recall hint #when the facts payload and the reflection snapshot read the journal #then neither carries the hint", async () => {
    // given
    const root = mkdtempSync(join(tmpdir(), "omo-memory-recall-reingestion-"))
    roots.push(root)
    const paths = buildIdentityPaths(root, "reingestion-agent")
    const wiring = createMemoryJournalWiring({ identityPaths: paths })

    // when
    await wiring.reconcileSession(SESSION_ID, messages())
    const journal = new TranscriptJournal({ journalDir: join(paths.transcripts, SESSION_ID) })
    // The facts queue publishes exactly these entries; the reflection/dream payload is built from
    // the cursor snapshot over the same rows.
    const factsEntries = await journal.readEntries()
    const snapshot = await journal.captureReflectionSnapshot()

    // then
    expect(factsEntries.map((entry) => entry.source_message_id)).toEqual(["u1", "a1"])
    expect(JSON.stringify(factsEntries)).not.toContain("recalled-memory")
    expect(JSON.stringify(snapshot)).not.toContain("recalled-memory")
    expect(JSON.stringify(snapshot)).not.toContain("memory_notice")
  }, 30_000)
})
