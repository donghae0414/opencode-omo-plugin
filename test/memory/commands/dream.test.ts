// omo 원본 omo-senpi `components/memory/commands/dream.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: 명령을 직접 부르고 성공은 TUI 알림으로, 실패는 명령 오류로 확인한다.
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Notice } from "../../../src/goal/notice"
import { runDream } from "../../../src/memory/commands/dream"
import { stageDreamTranscript } from "../../../src/memory/commands/dream-staging"
import type { MemoryCommandDeps } from "../../../src/memory/commands/shared"
import { GitMemoryRepo } from "../../../src/memory/core/git"
import type { TranscriptEntry } from "../../../src/memory/core/journal/entries"
import { TranscriptJournal } from "../../../src/memory/core/journal/store"
import type { ManualDreamRequest } from "../../../src/memory/dream-trigger"
import { createMemorySessions } from "../../../src/memory/sessions"
import { readSettings } from "../../../src/options"
import { createFakeServerContext } from "../../helpers/fake-context"
import { SESSION, tempRoot } from "./fixture"

const NOW = new Date("2026-08-10T12:00:00.000Z")

async function harness() {
  const root = tempRoot()
  const requests: ManualDreamRequest[] = []
  const notices: Notice[] = []
  const host = createFakeServerContext({ directory: root })
  const settings = readSettings({ memory: { agent: "dream-agent" } }, (issue) => { throw new Error(issue) }).memory
  const sessions = createMemorySessions({
    storage: host.context.storage, settings, directory: root, memoryRoot: root,
    now: () => NOW.getTime(), log: () => {}, oneShot: async () => false,
  })
  const identity = await sessions.get(SESSION)
  if (identity === undefined) throw new Error("dream session did not bind")
  const deps: MemoryCommandDeps = {
    sessions,
    settings,
    notify: async (_sessionID, notice) => { notices.push(notice) },
    session: host.context.session,
    bustPromptCache: () => {},
    requestDream: async (_sessionID, request) => {
      requests.push(request)
      return { fired: true, runId: "dream-run-1", status: "active" }
    },
    directory: root,
    now: () => NOW.getTime(),
  }
  return { identity, requests, notices, root, invoke: (args: string) => runDream(deps, SESSION, args) }
}

function entry(conversationId: string, text: string, capturedAt: string): TranscriptEntry {
  return {
    kind: "user",
    text,
    captured_at: capturedAt,
    source_line_id: `${conversationId}:line`,
    source_message_id: `${conversationId}:message`,
  }
}

async function writeConversation(
  transcriptsDir: string,
  conversationId: string,
  text: string,
  capturedAt: string,
): Promise<void> {
  const journal = new TranscriptJournal({ journalDir: join(transcriptsDir, conversationId), now: () => NOW })
  await journal.append([entry(conversationId, text, capturedAt)])
}

describe("/dream scoring and selection", () => {
  test("#given --auto and focus #when invoked #then manual dream selection is delegated without explicit ids", async () => {
    const { requests, notices, invoke } = await harness()

    await invoke("--auto commit discipline")

    expect(requests).toEqual([{ focus: "commit discipline" }])
    expect(notices.at(-1)?.message).toContain("dream-run-1")
  })

  test("#given three conversations #when --recent 2 is invoked #then two conversations are chosen by last activity", async () => {
    const { identity, requests, invoke } = await harness()
    await writeConversation(identity.paths.transcripts, "older", "old", "2026-08-08T12:00:00.000Z")
    await writeConversation(identity.paths.transcripts, "newest", "new", "2026-08-10T11:00:00.000Z")
    await writeConversation(identity.paths.transcripts, "middle", "mid", "2026-08-09T12:00:00.000Z")

    await invoke("--recent 2")

    expect(requests[0]?.conversationIds).toEqual(["newest", "middle"])
  })

  test("#given explicit conversation ids #when invoked #then their parsed selection is submitted unchanged", async () => {
    const { requests, invoke } = await harness()

    await invoke("--conversation sess-a,sess-b")

    expect(requests[0]?.conversationIds).toEqual(["sess-a", "sess-b"])
  })
})

describe("/dream external transcript staging and target validation", () => {
  test("#given a senpi JSONL transcript with a malformed line #when imported twice #then message ids are staged once", async () => {
    const { identity, requests, root, invoke } = await harness()
    const transcript = join(root, "source.jsonl")
    await writeFile(
      transcript,
      [
        JSON.stringify({ type: "session", id: "source-session", timestamp: "2026-08-10T10:00:00.000Z" }),
        JSON.stringify({
          type: "message",
          id: "message-1",
          timestamp: "2026-08-10T10:01:00.000Z",
          message: { role: "user", content: [{ type: "text", text: "remember tabs" }] },
        }),
        "{ malformed",
        JSON.stringify({
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "tabs are preferred" }] },
        }),
      ].join("\n"),
      "utf8",
    )
    const fileMtime = new Date("2026-08-10T10:02:00.000Z")
    await utimes(transcript, fileMtime, fileMtime)

    const first = await stageDreamTranscript(transcript, identity.paths.transcripts, root)
    const second = await stageDreamTranscript(transcript, identity.paths.transcripts, root)
    await invoke(`--from transcript:${transcript}`)
    const rows = await new TranscriptJournal({
      journalDir: join(identity.paths.transcripts, first.conversationId),
    }).readEntries()

    const firstDerivedId = createHash("sha1").update(`${transcript}:1:remember tabs`).digest("hex").slice(0, 16)
    const secondDerivedId = createHash("sha1").update(`${transcript}:3:tabs are preferred`).digest("hex").slice(0, 16)
    expect(new Set(first.stagedMessageIds)).toEqual(new Set([firstDerivedId, secondDerivedId]))
    expect(second.stagedMessageIds).toEqual([])
    expect(new Set(second.skippedMessageIds)).toEqual(new Set(first.stagedMessageIds))
    expect(requests[0]?.conversationIds).toEqual([first.conversationId])
    expect(new Set(rows.map((row) => row.source_message_id)).size).toBe(2)
    const textRows = rows.filter((row) => row.kind !== "tool_call")
    expect(textRows.map((row) => row.text).sort()).toEqual(["remember tabs", "tabs are preferred"])
    expect(textRows.find((row) => row.source_message_id === firstDerivedId)?.captured_at).toBe(fileMtime.toISOString())
    expect(textRows.find((row) => row.source_message_id === secondDerivedId)?.captured_at).toBe(fileMtime.toISOString())
  })

  test("#given non-session JSONL #when imported #then it is rejected without submitting a dream", async () => {
    const { identity, requests, root, invoke } = await harness()
    const transcript = join(root, "not-session.jsonl")
    await writeFile(transcript, `${JSON.stringify({ kind: "user", text: "not senpi" })}\n`, "utf8")

    const stagingError = await stageDreamTranscript(transcript, identity.paths.transcripts, root).catch((error: unknown) => {
      if (!(error instanceof TypeError)) throw error
      return error
    })
    expect(stagingError).toBeInstanceOf(TypeError)
    if (!(stagingError instanceof TypeError)) throw new Error("staging did not reject")
    await expect(invoke(`--from transcript:${transcript}`)).rejects.toThrow(new Error(stagingError.message))
    expect(requests).toEqual([])
  })

  test("#given valid and escaping --to paths #when invoked #then only the memory-relative document is accepted", async () => {
    const { identity, requests, invoke } = await harness()
    await new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.identity }).init({ seedFiles: [
      { relativePath: "reference/style.md", content: "---\ndescription: Style\n---\nOriginal.\n" },
    ] })

    await invoke("--conversation sess-a --to reference/style.md")
    await expect(invoke("--conversation sess-a --to ../escape")).rejects.toThrow("memory-repo-relative")
    await expect(invoke("--conversation sess-a --to /abs")).rejects.toThrow("memory-repo-relative")

    expect(requests).toEqual([{ conversationIds: ["sess-a"], targetDoc: "reference/style.md" }])
  })
})
