// senpi omo-senpi `components/memory/journal-wiring.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: senpi 이벤트 대신 세션 메시지를 직접 조정한다. custom 가지 항목, 등록 이벤트, 잘못된 이벤트 컨텍스트 검사는 제외했다. opencode는 가린 추론 블록과 사용자 내용 블록을 별도로 주지 않는다.
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths, type MemoryIdentityPaths } from "../../src/memory/core/identity/layout.ts"
import { JournalLockTimeoutError } from "../../src/memory/core/journal/lock.ts"
import { TranscriptJournal } from "../../src/memory/core/journal/store.ts"
import { createMemoryJournalWiring } from "../../src/memory/journal-wiring.ts"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

function fixture(): { readonly paths: MemoryIdentityPaths } {
  const root = mkdtempSync(join(tmpdir(), "omo-memory-journal-wiring-"))
  roots.push(root)
  return { paths: buildIdentityPaths(root, "agent-test") }
}

// 실제 opencode serve의 session.context 응답(QA E11, 2026-12-14)을 따른다. transcript.test.ts를 참조한다.
type ToolCallSpec = {
  readonly id: string
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
  readonly result: string
  readonly failed?: boolean
}

type AssistantSpec = {
  readonly texts?: readonly string[]
  readonly thinkings?: readonly string[]
  readonly toolCalls?: readonly ToolCallSpec[]
  readonly errorMessage?: string
}

function userEntry(id: string, text: string) {
  return { id, type: "user", text, time: { created: 1 } }
}

function assistantEntry(id: string, spec: AssistantSpec) {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { id: "gpt-6-luna", providerID: "openai" },
    time: { created: 2, completed: 3 },
    content: [
      ...(spec.texts ?? []).map((text) => ({ type: "text", text })),
      ...(spec.thinkings ?? []).map((text) => ({ type: "reasoning", text })),
      ...(spec.toolCalls ?? []).map(({ id, name, args, result, failed }) => ({
        type: "tool", id, name, time: { created: 2 },
        state: failed
          ? { status: "error", input: args, error: { _tag: "Tool.Error", message: result } }
          : { status: "completed", input: args, content: [{ type: "text", text: result }] },
      })),
    ],
    ...(spec.errorMessage === undefined ? {} : { error: { _tag: "Provider.Error", message: spec.errorMessage } }),
  }
}

describe("memory journal wiring", () => {
  test("#given a 3-turn session with a tool call #when messages reconcile #then rows are projected and steps equal 3", async () => {
    const { paths } = fixture()
    const wiring = createMemoryJournalWiring({ identityPaths: paths })
    const entries = [
      userEntry("u1", "first question"),
      assistantEntry("a1", { texts: ["answer one"] }),
      { id: "c0", type: "compaction", status: "completed", reason: "auto", summary: "summary", time: { created: 3 } },
      userEntry("u2", "second question"),
      assistantEntry("a2", {
        texts: ["answer two"],
        toolCalls: [{ id: "c1", name: "read", args: { path: "/tmp/x" }, result: "file body" }],
      }),
      userEntry("u3", "third question"),
      assistantEntry("a3", { texts: ["answer three"] }),
    ]

    const results = await wiring.reconcileSession("session-alpha", entries)

    expect(results).toEqual({ appended: 7, skipped: 0 })
    const journal = wiring.journalFor("session-alpha")
    const rows = await journal.readEntries()
    expect(rows.map((row) => row.kind)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "tool_call",
      "user",
      "assistant",
    ])
    expect(rows.map((row) => row.source_line_id)).toEqual([
      "u1:user",
      "a1:assistant",
      "u2:user",
      "a2:assistant",
      "a2:tool:c1",
      "u3:user",
      "a3:assistant",
    ])
    expect(rows[4]).toMatchObject({
      kind: "tool_call",
      name: "read",
      argsText: '{"path":"/tmp/x"}',
      resultText: "file body",
      resultOk: true,
    })
    const state = await journal.getState()
    expect(state.total_completed_steps).toBe(3)
    expect(state.steps_since_last_successful_reflection).toBe(3)
    expect(existsSync(join(paths.transcripts, "session-alpha", "transcript.jsonl"))).toBe(true)
  })

  test("#given turn 1 journaled before a crash #when restart reconciles the full transcript #then only missing rows are appended", async () => {
    const { paths } = fixture()
    const turn1 = [userEntry("u1", "first question"), assistantEntry("a1", { texts: ["answer one"] })]
    const turn2 = [userEntry("u2", "second question"), assistantEntry("a2", { texts: ["answer two"] })]
    const beforeCrash = createMemoryJournalWiring({ identityPaths: paths })
    await beforeCrash.reconcileSession("session-alpha", turn1)

    const afterRestart = createMemoryJournalWiring({ identityPaths: paths })
    const recovered = await afterRestart.reconcileSession("session-alpha", [...turn1, ...turn2])

    expect(recovered).toEqual({ appended: 2, skipped: 2 })
    const rows = await afterRestart.journalFor("session-alpha").readEntries()
    expect(rows).toHaveLength(4)
    expect(new Set(rows.map((row) => row.source_line_id)).size).toBe(4)
    const settledAgain = await afterRestart.reconcileSession("session-alpha", [...turn1, ...turn2])
    expect(settledAgain).toEqual({ appended: 0, skipped: 4 })
    const state = await afterRestart.journalFor("session-alpha").getState()
    expect(state.total_completed_steps).toBe(2)
  })

  test("#given a tool-only assistant message #when settled #then no assistant row and no step increment", async () => {
    const { paths } = fixture()
    const wiring = createMemoryJournalWiring({ identityPaths: paths })
    const entries = [
      userEntry("u1", "run ls"),
      assistantEntry("a1", { toolCalls: [{ id: "c1", name: "bash", args: { command: "ls" }, result: "total 0" }] }),
    ]

    const results = await wiring.reconcileSession("session-alpha", entries)

    expect(results).toEqual({ appended: 2, skipped: 0 })
    const rows = await wiring.journalFor("session-alpha").readEntries()
    expect(rows.map((row) => row.kind)).toEqual(["user", "tool_call"])
    expect(rows[1]).toMatchObject({
      source_line_id: "a1:tool:c1",
      resultText: "total 0",
      resultOk: true,
    })
    const state = await wiring.journalFor("session-alpha").getState()
    expect(state.total_completed_steps).toBe(0)
  })

  test("#given visible reasoning blocks #when settled #then reasoning rows use the visible text and source index", async () => {
    const { paths } = fixture()
    const wiring = createMemoryJournalWiring({ identityPaths: paths })
    const entries = [
      userEntry("u1", "think"),
      assistantEntry("a1", { texts: ["done"], thinkings: ["first thought", "visible thought"] }),
    ]

    await wiring.reconcileSession("session-alpha", entries)

    const rows = await wiring.journalFor("session-alpha").readEntries()
    expect(rows.map((row) => row.kind)).toEqual(["user", "assistant", "reasoning", "reasoning"])
    expect(rows[2]).toMatchObject({ text: "first thought", source_line_id: "a1:reasoning:0" })
    expect(rows[3]).toMatchObject({ text: "visible thought", source_line_id: "a1:reasoning:1" })
  })

  test("#given a transcript with an assistant error #when settled #then rows still journal including an error row", async () => {
    const { paths } = fixture()
    const wiring = createMemoryJournalWiring({ identityPaths: paths })
    const entries = [
      userEntry("u1", "go"),
      assistantEntry("a1", { texts: ["partial answer"], errorMessage: "request aborted" }),
    ]

    const results = await wiring.reconcileSession("session-alpha", entries)

    expect(results).toEqual({ appended: 3, skipped: 0 })
    const rows = await wiring.journalFor("session-alpha").readEntries()
    expect(rows.map((row) => row.kind)).toEqual(["user", "assistant", "error"])
    expect(rows[2]).toMatchObject({ text: "request aborted", source_line_id: "a1:error" })
    const state = await wiring.journalFor("session-alpha").getState()
    expect(state.total_completed_steps).toBe(1)
  })

  test("#given prejoined user text and split assistant texts #when settled #then texts concatenate canonically", async () => {
    const { paths } = fixture()
    const wiring = createMemoryJournalWiring({ identityPaths: paths })
    const entries = [
      userEntry("u1", "hi\nthere"),
      assistantEntry("a1", { texts: ["Hello", "", "world"] }),
    ]

    await wiring.reconcileSession("session-alpha", entries)

    const rows = await wiring.journalFor("session-alpha").readEntries()
    expect(rows.map((row) => row.kind)).toEqual(["user", "assistant"])
    expect(rows[0]).toMatchObject({ text: "hi\nthere" })
    expect(rows[1]).toMatchObject({ text: "Hello\nworld" })
  })

  test("#given a fresh session #when messages first reconcile #then the branch reconciles like a settle", async () => {
    const { paths } = fixture()
    const wiring = createMemoryJournalWiring({ identityPaths: paths })
    const entries = [userEntry("u1", "hi"), assistantEntry("a1", { texts: ["hello"] })]

    const results = await wiring.reconcileSession("session-alpha", entries)

    expect(results).toEqual({ appended: 2, skipped: 0 })
    const state = await wiring.journalFor("session-alpha").getState()
    expect(state.total_completed_steps).toBe(1)
  })

  test("#given an errored tool result #when settled #then the tool_call row joins resultOk false", async () => {
    const { paths } = fixture()
    const wiring = createMemoryJournalWiring({ identityPaths: paths })
    const entries = [
      userEntry("u1", "read it"),
      assistantEntry("a1", { toolCalls: [{ id: "c1", name: "read", args: { path: "/missing" }, result: "ENOENT: no such file", failed: true }] }),
    ]

    await wiring.reconcileSession("session-alpha", entries)

    const rows = await wiring.journalFor("session-alpha").readEntries()
    expect(rows[1]).toMatchObject({
      kind: "tool_call",
      resultText: "ENOENT: no such file",
      resultOk: false,
    })
  })

  test("#given the journal lock times out under contention #when messages reconcile #then the handler degrades to a no-op and warns instead of rejecting", async () => {
    // 실제 저널과 같은 잠금 제한 시간 오류를 돌려준다.
    const { paths } = fixture()
    const lockedPaths: string[] = []
    const warnings: Array<{ message: string; details?: unknown }> = []
    const wiring = createMemoryJournalWiring({
      identityPaths: paths,
      createJournal: (journalDir) =>
        new TranscriptJournal({
          journalDir,
          lock: async (lockPath) => {
            lockedPaths.push(lockPath)
            throw new JournalLockTimeoutError(lockPath)
          },
        }),
      logger: { info: () => {}, warn: (message, details) => warnings.push({ message, details }), error: () => {} },
    })
    const entries = [userEntry("u1", "question"), assistantEntry("a1", { texts: ["answer"] })]

    // 실행
    const result = await wiring.reconcileSession("session-contended", entries)

    // 확인
    expect(lockedPaths).toEqual([join(paths.transcripts, "session-contended", "state.lock")])
    expect(result).toEqual({ appended: 0, skipped: 0 })
    expect(warnings.length).toBe(1)
    expect(warnings[0]?.message).toMatch(/lock contention|journal/)
  })

  test("#given a session that never carried a message #when empty context reconciles twice #then no journal is created (#9737)", async () => {
    const { paths } = fixture()
    const wiring = createMemoryJournalWiring({ identityPaths: paths })

    const started = await wiring.reconcileSession("control-session", [])
    const settled = await wiring.reconcileSession("control-session", [])

    expect(started).toEqual({ appended: 0, skipped: 0 })
    expect(settled).toEqual({ appended: 0, skipped: 0 })
    expect(existsSync(join(paths.transcripts, "control-session"))).toBe(false)
  })
})
