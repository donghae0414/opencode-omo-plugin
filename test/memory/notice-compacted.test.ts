// senpi omo-senpi `components/memory/prompt.test.ts:91-192`(oh-my-openagent 3be31222a0)의 압축된 메시지 수 사례를 옮겼다.
// 바꾼 점(오너 결정 Q8):
// - senpi는 매 턴 가지(`compaction` 항목의 `firstKeptEntryId`)에서 센다. opencode는 압축 전후의 `session.context`를 보고
//   `recall-compacted.ts`가 쌓은 수를 요청의 `notice.context`에 준다. 그래서 사례는 "압축 전 문맥 → 압축 → 압축 후 문맥" 순서로 만든다.
//   senpi `firstKeptEntryId`는 opencode 압축 메시지의 `metadata.keepID`이다. senpi custom 항목은 opencode `synthetic` 메시지이다.
// - omo "firstKeptEntryId가 가지에 없음" 사례는 opencode에서 `keepID`가 없는 압축(native, 미리 만든 요약)이다. 둘 다 압축 앞의
//   메시지를 센다.
// - systemPrompt 블록 비교는 이 파일의 범위가 아니다(`notice-pin.test.ts`가 projection을 본다). notice 메시지 내용만 본다.
// - 추가: 확정할 수 없는 경우(보지 못한 압축, 늦은 읽기, revert)와 두 번째 압축의 누적, 저장 키 사례이다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import {
  createMemoryNotice,
  MEMORY_NOTICE_MARK,
  MEMORY_NUDGE_METADATA_TOKEN,
  MEMORY_SOUL_METADATA_TOKEN,
  renderMemoryNotice,
} from "../../src/memory/notice.ts"
import { createCompactedMessageCount } from "../../src/memory/recall-compacted"
import { readSettings } from "../../src/options.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"

const SESSION = "session-1"
const COMPACTED_LINE = (count: number) =>
  `- ${count} earlier messages were compacted out of the live context; what still matters from them arrives on its own as <recalled-memory> blocks`

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

type Message = Record<string, unknown>

function message(id: string, type: "user" | "assistant" = "user"): Message {
  return type === "user"
    ? { type, id, text: `text ${id}`, time: { created: 0 } }
    : { type, id, content: [{ type: "text", text: `reply ${id}` }], time: { created: 0 } }
}

function custom(id: string): Message {
  return { type: "synthetic", id, text: `custom ${id}`, time: { created: 0 } }
}

function compaction(id: string, keepID?: string): Message {
  return {
    type: "compaction",
    id,
    status: "completed",
    reason: "auto",
    summary: "summary",
    time: { created: 0 },
    ...(keepID === undefined ? {} : { metadata: { keepID } }),
  }
}

function harness() {
  const host = createFakeServerContext()
  const counts = createCompactedMessageCount({ storage: host.context.storage, session: host.context.session })
  const set = (messages: readonly Message[], sessionID = SESSION) => host.setMessages(sessionID, messages as never)
  /** 압축 하나를 관측한다. `before`는 압축 전 문맥, `after`는 압축 후 문맥이다. */
  const compact = async (before: readonly Message[], after: readonly Message[], sessionID = SESSION) => {
    set(before, sessionID)
    await counts.compacting(sessionID)
    set(after, sessionID)
    return counts.observe(sessionID)
  }
  const count = async (sessionID = SESSION) => (await counts.observe(sessionID)).count
  return { host, counts, set, compact, count }
}

function noticeFor(nudgeTurns?: number) {
  const root = mkdtempSync(join(tmpdir(), "memory-notice-compacted-"))
  roots.push(root)
  const paths = buildIdentityPaths(join(root, "memory"), "agent")
  return createMemoryNotice({
    sessions: { get: async () => ({ identity: "agent", paths }) as never },
    settings: readSettings({}, () => {}).memory,
    projection: { advance: async () => ({ revision: null, expired: [] }) },
    nudge: { nudgeTurns: async () => nudgeTurns },
    log: () => {},
    warn: (error) => {
      throw error
    },
    notify: async () => {},
  })
}

async function prompt(
  counts: { count: (sessionID?: string) => Promise<number | undefined> },
  sessionID = SESSION,
  nudgeTurns?: number,
) {
  const notice = noticeFor(nudgeTurns)
  const event: Pick<SessionPrompt, "sessionID" | "metadata"> = { sessionID: sessionID as SessionPrompt["sessionID"] }
  await notice.prompt(event)
  expect(event.metadata?.[MEMORY_NOTICE_MARK] ?? "").not.toContain("earlier messages were compacted")
  const request: Pick<SessionContext, "messages"> = {
    messages: [{ role: "user", content: [], metadata: event.metadata }],
  }
  notice.context(request, undefined, await counts.count(sessionID))
  return request.messages[1]?.content.find(part => part.type === "text")?.text
}

describe("compacted-message-count notice line", () => {
  test("#given a compaction that pushed three messages out #when the notice renders #then it reports three compacted-out messages", async () => {
    // given
    const h = harness()
    await h.compact(
      [message("m1"), message("m2", "assistant"), message("m3"), message("kept-1", "assistant")],
      [compaction("c1", "kept-1"), message("m4")],
    )

    // when
    const notice = await prompt(h)

    // then
    expect(notice).toContain(COMPACTED_LINE(3))
  })

  test("#given a session that never compacted and no other notice line #when the prompt is accepted #then no compacted-out line and no notice at all are injected", async () => {
    // given
    const h = harness()
    h.set(Array.from({ length: 15 }, (_, index) => message(`m${index}`, index % 2 === 0 ? "user" : "assistant")))

    // when
    const notice = await prompt(h)

    // then
    expect(await h.count()).toBe(0)
    expect(notice).toBeUndefined()
  })

  test("#given a compaction whose keepID is the eighth entry with five messages before it #when the notice renders #then it reports five compacted-out messages", async () => {
    // given
    const h = harness()
    const before = [
      message("m1"),
      message("m2", "assistant"),
      custom("x1"),
      message("m3"),
      message("m4", "assistant"),
      message("m5"),
      custom("x2"),
      message("kept-1", "assistant"),
      message("kept-2"),
    ]
    expect(before[7]).toMatchObject({ id: "kept-1" })
    await h.compact(before, [compaction("c1", "kept-1")])

    // when
    const notice = await prompt(h)

    // then
    expect(notice).toContain(COMPACTED_LINE(5))
  })

  test("#given a compaction without a kept boundary #when the notice renders #then it counts the messages before the compaction", async () => {
    // given
    const h = harness()
    await h.compact([message("m1"), message("m2", "assistant"), message("m3")], [compaction("c1"), message("m4")])

    // when
    const notice = await prompt(h)

    // then
    expect(notice).toContain(COMPACTED_LINE(3))
  })

  test("#given two sessions with different compacted counts #when the other notices change #then each notice carries its own count first", async () => {
    // given
    const h = harness()
    await h.compact([message("a1"), message("a2"), message("a3")], [compaction("ca", "a3")], "session-before-threshold")
    await h.compact(
      Array.from({ length: 13 }, (_, index) => message(`b${index}`)),
      [compaction("cb", "b12")],
      "session-after-threshold",
    )

    // when
    const before = await prompt(h, "session-before-threshold")
    const after = await prompt(h, "session-after-threshold", 12)
    const rendered = renderMemoryNotice({
      compactedMessageCount: 12,
      nudgeTurns: 12,
      soulNotice: { sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678" },
      turn: undefined,
      flaggedAgreements: [],
    })

    // then
    expect(before).toContain("2 earlier messages were compacted out of the live context")
    expect(after).toContain("12 earlier messages were compacted out of the live context")
    expect(after).toContain(MEMORY_NUDGE_METADATA_TOKEN)
    expect(rendered?.split("\n").slice(1, 4)).toEqual([
      COMPACTED_LINE(12),
      `- 12 ${MEMORY_NUDGE_METADATA_TOKEN}. Save durable facts now, or decide nothing qualifies.`,
      `- ${MEMORY_SOUL_METADATA_TOKEN} reflection a1b2c3d since your last run`,
    ])
  })
  test("#given a fork inherits a notice in user metadata #when its count is unknown #then the inherited count is not replayed", () => {
    // given: E59 2026-12-15T17-38-09.662Z/E59-attempt-1.json의 unobservedPrimary에 부모의 6이 나왔다.
    const notice = noticeFor()
    const historical: SessionContext["messages"][number] = {
      role: "user", content: [{ type: "text", text: "Reply with exactly DONE." }],
      metadata: { [MEMORY_NOTICE_MARK]: `<memory_notice>\n${COMPACTED_LINE(6)}\n</memory_notice>` },
    }
    const latest: SessionContext["messages"][number] = { role: "user", content: [{ type: "text", text: "Reply again." }] }
    const request: Pick<SessionContext, "messages"> = { messages: [historical, latest] }

    // when / then
    notice.context(request)
    expect(request.messages).toEqual([historical, latest])
    notice.context(request, undefined, 8)
    expect(request.messages).toEqual([historical, latest, {
      role: "user", content: [{ type: "text", text: `<memory_notice>\n${COMPACTED_LINE(8)}\n</memory_notice>` }],
    }])
  })
})

describe("createCompactedMessageCount", () => {
  test("#given an assistant message with finished tool calls before the kept boundary #when counted #then each finished tool call counts as a senpi toolResult entry", async () => {
    // given: senpi는 결과가 나온 도구 호출마다 toolResult 항목을 쓴다(오너 결정 d47). 실행 중인 호출은 아직 항목이 없다.
    const h = harness()
    const tool = (id: string, status: string) => ({ type: "tool", id, name: "read", state: { status, input: {} }, time: { created: 0 } })
    const withTools = {
      type: "assistant",
      id: "m2",
      content: [{ type: "text", text: "reading" }, tool("t1", "completed"), tool("t2", "error"), tool("t3", "running")],
      time: { created: 0 },
    }

    // when
    await h.compact([message("m1"), withTools, message("kept-1")], [compaction("c1", "kept-1")])

    // then: m1 + m2 + t1 + t2
    expect(await h.count()).toBe(4)
  })

  test("#given a second compaction #when it lands #then the messages the first one kept are counted with the new ones", async () => {
    // given
    const h = harness()
    await h.compact([message("m1"), message("m2"), message("k1"), message("k2")], [compaction("c1", "k1"), message("m3")])

    // when
    await h.compact(
      [compaction("c1", "k1"), message("m3"), message("m4"), message("k3")],
      [compaction("c2", "k3"), message("m5")],
    )

    // then: m1, m2 (first), k1, k2 (kept by the first), m3, m4 (second)
    expect(await h.count()).toBe(6)
  })

  test("#given a session whose earlier compaction the plugin never saw #when it compacts again #then the count is not established and the line is omitted", async () => {
    // given
    const h = harness()

    // when
    await h.compact([compaction("old", "x"), message("m1"), message("m2")], [compaction("c1", "m2")])

    // then
    expect(await h.count()).toBeUndefined()
    expect(await prompt(h)).toBeUndefined()
  })

  test("#given a resumed session whose context already starts with an unseen compaction #when counted #then it is not established", async () => {
    // given
    const h = harness()
    h.set([compaction("old"), message("m1")])

    // when / then
    expect(await h.count()).toBeUndefined()
  })

  test("#given no pre-compaction snapshot #when a compaction lands #then the count is not established", async () => {
    // given
    const h = harness()
    h.set([compaction("c1"), message("m1")])

    // when
    const seen = await h.counts.observe(SESSION)

    // then
    expect(seen).toEqual({ fresh: false, count: undefined })
    expect(await h.count()).toBeUndefined()
  })

  test("#given a snapshot read after the compaction landed #when the compaction ends #then the count is not established", async () => {
    // given
    const h = harness()
    await h.compact([message("m1")], [compaction("c1", "m1")])

    // when: the second snapshot already shows the new compaction
    await h.compact([compaction("c2"), message("m2")], [compaction("c2"), message("m2")])

    // then
    expect(await h.count()).toBeUndefined()
  })

  test("#given a keepID outside the observed context #when the compaction ends #then the count is not established", async () => {
    // given
    const h = harness()

    // when
    await h.compact([message("m1"), message("m2")], [compaction("c1", "not-seen")])

    // then
    expect(await h.count()).toBeUndefined()
  })

  test("#given a recorded compaction #when the live context no longer starts with it #then the count follows the live context", async () => {
    // given
    const h = harness()
    await h.compact([message("m1"), message("m2")], [compaction("c1", "m2")])
    expect(await h.count()).toBe(1)

    // when / then: a revert removed the compaction, so nothing is compacted out
    h.set([message("m1"), message("m2")])
    expect(await h.count()).toBe(0)

    // when / then: another compaction the plugin did not observe now leads the context
    h.set([compaction("c9"), message("m3")])
    expect(await h.count()).toBeUndefined()
  })

  // 압축 끝 사건은 구독으로 늦게 올 수 있어 다음 주 요청도 같은 확인을 한다. 먼저 온 쪽만 새 압축으로 처리한다.
  test("#given an observed compaction #when both the ended event and the next request observe it #then only the first is fresh and the count stays", async () => {
    // given
    const h = harness()

    // when
    const first = await h.compact([message("m1"), message("m2")], [compaction("c1", "m2")])
    const second = await h.counts.observe(SESSION)

    // then
    expect(first).toEqual({ fresh: true, count: 1 })
    expect(second).toEqual({ fresh: false, count: 1 })
  })

  test("#given a recorded count #when the session is forgotten #then the plugin storage key is removed", async () => {
    // given
    const h = harness()
    await h.compact([message("m1"), message("m2")], [compaction("c1", "m2")])
    expect(await h.host.context.storage.get(`recall-compacted:${SESSION}`)).toMatchObject({ compactionId: "c1", dropped: 1 })

    // when
    await h.counts.forget(SESSION)

    // then
    expect(await h.host.context.storage.get(`recall-compacted:${SESSION}`)).toBeUndefined()
  })
})
