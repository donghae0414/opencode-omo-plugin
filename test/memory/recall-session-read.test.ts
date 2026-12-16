// senpi omo-senpi `components/memory/recall-session-read.test.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 바꾼 점:
// - senpi `before_agent_start` dispatch 대신 drain의 `prompt` 훅을 부른다.
// - omo 세 번째 사례는 recall 채널의 renderer가 등록되는지 본다. opencode에는 항목 renderer가 없다. 같은 채널이 살아 있는지를
//   opencode 길로 본다. drain이 남긴 metadata 블록이 `notice.ts`의 `context` 훅에서 숨은 사용자 메시지가 되고, 세션을 다시 읽으면
//   `RECALL_CUSTOM_TYPE`의 `custom_message` 항목이 된다.
// - 추가: `recallEntries`가 opencode 메시지를 senpi 가지 항목 모양으로 바꾸는 규칙(포트 경계)의 사례이다.
import { afterEach, describe, expect, test } from "bun:test"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"

import type { MemoryIdentityContext } from "../../src/memory/context"
import { GitMemoryRepo } from "../../src/memory/core/git/repo"
import { PendingNudges } from "../../src/memory/core/recall/gate"
import { RecallLedger } from "../../src/memory/core/recall/ledger"
import { renderNudgeBlock } from "../../src/memory/core/recall/render"
import { createMemoryNotice, MEMORY_NOTICE_MARK } from "../../src/memory/notice.ts"
import {
  MEMORY_NOTICE_CUSTOM_TYPE,
  judgeTranscript,
  readSession,
  recallEntries,
  userTexts,
} from "../../src/memory/recall-session-read"
import { RECALL_CUSTOM_TYPE, createMemoryRecallWiring } from "../../src/memory/recall-wiring"
import { rmEfaultTolerant } from "./teardown.test-support"
import {
  SESSION_ID,
  KUBERNETES_PROMPT,
  ROLLOUTS_PATH,
  assistantMessage,
  fakeSessions,
  fixture,
  memorySettings,
  syntheticMessage,
  toolMessage,
  userMessage,
} from "./recall-wiring.test-support"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rmEfaultTolerant(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })),
  )
})

function wiringFor(input: { readonly repo: GitMemoryRepo; readonly identity: MemoryIdentityContext }) {
  const sessions = fakeSessions()
  const wiring = createMemoryRecallWiring({
    resolveContext: (sessionId) => (sessionId === SESSION_ID ? input.identity : undefined),
    resolveSettings: () => memorySettings(),
    createRepo: () => input.repo,
    env: {},
    session: sessions.reader,
  })
  return { wiring, sessions }
}

async function prompt(drain: { prompt(event: Pick<SessionPrompt, "sessionID" | "metadata">): Promise<unknown> }) {
  const event: Pick<SessionPrompt, "sessionID" | "metadata"> = { sessionID: SESSION_ID as SessionPrompt["sessionID"] }
  await drain.prompt(event)
  return event
}

describe("createMemoryRecallWiring prompt hook", () => {
  test("#given a bound session matching the corpus #when the prompt hook runs #then nothing is injected", async () => {
    // given: the lexical auto-injection path is gone; only the gate may inject (plan todo 8)
    const { repo, context } = await fixture(tempDirs)
    const { wiring, sessions } = wiringFor({ repo, identity: context })
    sessions.set([userMessage("m1", KUBERNETES_PROMPT)])

    // when
    const event = await prompt(wiring.drain)

    // then
    expect(event.metadata).toBeUndefined()
  }, 30_000)

  test("#given a matching corpus #when the prompt hook runs #then the ledger records nothing", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const { wiring, sessions } = wiringFor({ repo, identity: context })
    sessions.set([userMessage("m1", KUBERNETES_PROMPT)])

    // when
    await prompt(wiring.drain)

    // then
    expect(await new RecallLedger(context.identityPaths.recallLedger).surfacedPaths(SESSION_ID)).toEqual(
      new Set<string>(),
    )
  }, 30_000)

  test("#given the recall channel #when a delivered block is sent and read back #then it rides a hidden user message and reads as the recall channel", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const nudge = { path: ROLLOUTS_PATH, hint: "Drain kubernetes nodes before a rollout." }
    await new PendingNudges(context.identityPaths.recallPending).write(SESSION_ID, [nudge])
    const { wiring, sessions } = wiringFor({ repo, identity: context })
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

    // when
    const event = await prompt(wiring.drain)
    const request: Pick<SessionContext, "messages"> = {
      messages: [{ role: "user", id: "m1", content: [{ type: "text", text: KUBERNETES_PROMPT }], metadata: event.metadata }],
    }
    const replay = { messages: [{ ...request.messages[0]!, id: "m2" }] }
    const block = event.metadata?.[RECALL_CUSTOM_TYPE]
    expect(block).toBe(renderNudgeBlock(nudge))
    notice.context(request, { blocks: new Map(), withheld: new Set() })
    notice.context(replay, { blocks: new Map(), withheld: new Set() })
    sessions.set([userMessage("m1", KUBERNETES_PROMPT, event.metadata)])
    const session = await readSession(sessions.reader, SESSION_ID)

    // then
    expect(request.messages.map((message) => message.content)).toEqual([
      [{ type: "text", text: KUBERNETES_PROMPT }],
      [{ type: "text", text: renderNudgeBlock(nudge) }],
    ])
    // E58: fork는 메시지 ID를 바꾸고 metadata를 복사한다.
    // .omo/evidence/e2e/2026-12-15T17-20-18.168Z/E58-attempt-1.json
    expect(replay.messages.map((message) => message.content)).toEqual(request.messages.map((message) => message.content))
    expect(session?.entries).toContainEqual(
      expect.objectContaining({ type: "custom_message", customType: RECALL_CUSTOM_TYPE }),
    )
  }, 30_000)
})

describe("recallEntries", () => {
  test("#given user and assistant messages #when converted #then they are senpi message entries the planner and judge read", () => {
    // given
    const messages = [userMessage("u1", KUBERNETES_PROMPT), assistantMessage("a1", "checking the runbook")]

    // when
    const entries = recallEntries(messages)

    // then
    expect(entries).toEqual([
      { type: "message", id: "u1", message: { role: "user", content: [{ type: "text", text: KUBERNETES_PROMPT }] } },
      {
        type: "message",
        id: "a1",
        message: { role: "assistant", content: [{ type: "text", text: "checking the runbook" }] },
      },
    ])
    expect(userTexts(entries)).toEqual([KUBERNETES_PROMPT])
    expect(judgeTranscript(entries)).toEqual([
      { role: "user", text: KUBERNETES_PROMPT },
      { role: "assistant", text: "checking the runbook" },
    ])
  })

  test("#given hidden notice and recall metadata on a user message #when converted #then they follow it as excluded custom messages", () => {
    // given
    const message = userMessage("u1", "ship it", { [MEMORY_NOTICE_MARK]: "<memory_notice/>", [RECALL_CUSTOM_TYPE]: "<recalled-memory/>" })

    // when
    const entries = recallEntries([message])

    // then
    expect(entries.slice(1)).toEqual([
      { type: "custom_message", id: `u1:${MEMORY_NOTICE_CUSTOM_TYPE}`, customType: MEMORY_NOTICE_CUSTOM_TYPE, content: "<memory_notice/>", display: false },
      { type: "custom_message", id: `u1:${RECALL_CUSTOM_TYPE}`, customType: RECALL_CUSTOM_TYPE, content: "<recalled-memory/>", display: false },
    ])
    expect(userTexts(entries)).toEqual(["ship it"])
  })

  test("#given a synthetic message and a tool call #when converted #then the synthetic text is a custom message and the tool part stays in the assistant entry", () => {
    // given
    const messages = [syntheticMessage("s1", "background result"), toolMessage("a1", { path: "notes/a.md" }, { text: "done" })]

    // when
    const entries = recallEntries(messages)

    // then
    expect(entries[0]).toEqual({ type: "custom_message", id: "s1", customType: "opencode:synthetic", content: "background result", display: false })
    expect(JSON.stringify(entries[1])).toContain("notes/a.md")
    expect(userTexts(entries)).toEqual([])
    expect(judgeTranscript(entries)).toEqual([])
  })
})
