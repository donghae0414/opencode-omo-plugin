// senpi omo-senpi `components/memory/recall-wiring.test.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 바꾼 점:
// - hook ctx(`eventContext`) 대신 가짜 `session.context`에 opencode 메시지를 넣고 세션 ID로 모은다.
// - senpi의 toolCall/toolResult 항목은 opencode assistant 메시지의 tool 조각(`state.input`, `state.content`, `state.metadata`)이다.
//   senpi 숨은 recall custom 메시지는 opencode에서 사용자 메시지 metadata의 recall 블록이다(`recall-drain.ts`).
// - 숨은 notice는 사용자 메시지 metadata의 `MEMORY_NOTICE_MARK`이다.
import { afterEach, describe, expect, test } from "bun:test"

import { GitMemoryRepo } from "../../src/memory/core/git/repo"
import { RecallLedger } from "../../src/memory/core/recall/ledger"
import type { MemoryIdentityContext } from "../../src/memory/context"
import { MEMORY_NOTICE_MARK } from "../../src/memory/notice.ts"
import { recallEntries } from "../../src/memory/recall-session-read"
import { RECALL_CUSTOM_TYPE, createMemoryRecallWiring, resolveAgentRecallSettings } from "../../src/memory/recall-wiring"
import { rmEfaultTolerant } from "./teardown.test-support"
import {
  IDENTITY,
  SESSION_ID,
  ROLLOUTS_PATH,
  DRAINS_PATH,
  DRAINS_DESCRIPTION,
  DRAINS_BODY,
  KUBERNETES_PROMPT,
  assistantMessage,
  fakeSessions,
  fixture,
  memorySettings,
  toolMessage,
  userMessage,
  type SessionMessage,
} from "./recall-wiring.test-support"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rmEfaultTolerant(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })),
  )
})

interface WiringInput {
  readonly context?: MemoryIdentityContext | undefined
  readonly repo: GitMemoryRepo
  readonly identity: MemoryIdentityContext
  readonly recall?: Record<string, unknown>
  readonly env?: Record<string, string | undefined>
  readonly logs?: Array<{ message: string; details?: unknown }>
  readonly ledgerFor?: (context: MemoryIdentityContext) => RecallLedger
}

function wiringFor(input: WiringInput) {
  const settings = memorySettings({ recall: { ...input.recall } })
  const sessions = fakeSessions()
  const wiring = createMemoryRecallWiring({
    resolveContext: (sessionId) => (sessionId === SESSION_ID ? (input.context ?? input.identity) : undefined),
    resolveSettings: () => settings,
    createRepo: () => input.repo,
    env: input.env ?? {},
    session: sessions.reader,
    ...(input.ledgerFor === undefined ? {} : { ledgerFor: input.ledgerFor }),
    ...(input.logs === undefined
      ? {}
      : {
          logger: {
            info: (message, details) => input.logs?.push({ message, details }),
            warn: (message, details) => input.logs?.push({ message, details }),
            error: (message, details) => input.logs?.push({ message, details }),
          },
        }),
  })
  return {
    ...wiring,
    /** omo `collectCandidates(eventContext(entries, sessionId), extraTexts)`이다. */
    collect(messages: readonly SessionMessage[], extraTexts?: readonly string[], sessionId = SESSION_ID) {
      sessions.set(messages, sessionId)
      return wiring.collectCandidates(sessionId, extraTexts)
    },
  }
}

describe("RECALL_CUSTOM_TYPE", () => {
  test("#given the recall injection channel #when the custom type is read #then it is the kibitzer recall channel", () => {
    // given / when / then
    expect(RECALL_CUSTOM_TYPE).toBe("omo-kibitzer:recall")
  })
})

describe("resolveAgentRecallSettings", () => {
  test("#given a per-agent recall override with a partial event_caps #when resolved for that agent #then the sidecar settings merge per field and the other agents keep the root values", () => {
    // given
    const settings = memorySettings({
      recall: { event_caps: { tool_args: 300, result_head: 900, assistant: 1500, prompt: 4000 } },
      agents: { research: { recall: { category: "deep", tool_budget: 4, event_caps: { tool_args: 200 } } } },
    })

    // when
    const research = resolveAgentRecallSettings(settings, "research")
    const other = resolveAgentRecallSettings(settings, "default")

    // then
    expect(research).toEqual({
      enabled: true,
      max_items: 2,
      category: "deep",
      event_caps: { tool_args: 200, result_head: 900, assistant: 1500, prompt: 4000 },
      sidecar_max_tokens: 48000,
      max_concurrent_wakes: 2,
      tool_budget: 4,
      query_expansion: false,
    })
    expect(other).toEqual({
      enabled: true,
      max_items: 2,
      category: "quick",
      event_caps: { tool_args: 300, result_head: 900, assistant: 1500, prompt: 4000 },
      sidecar_max_tokens: 48000,
      max_concurrent_wakes: 2,
      tool_budget: 8,
      query_expansion: false,
    })
  })
})

describe("createMemoryRecallWiring collectCandidates", () => {
  test("#given a settled session matching the corpus #when candidates are collected #then the matching path is returned", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context })

    // when
    const collected = await wiring.collect([userMessage("m1", KUBERNETES_PROMPT)])

    // then
    expect(collected?.sessionId).toBe(SESSION_ID)
    expect(collected?.candidates.map((candidate) => candidate.path)).toEqual([ROLLOUTS_PATH])
  }, 30_000)

  test.each([
    { channel: "user text", message: userMessage("seen", `Already read ${ROLLOUTS_PATH}`) },
    { channel: "assistant text", message: assistantMessage("seen", `Read ${ROLLOUTS_PATH}`) },
    { channel: "tool call arguments", message: toolMessage("seen", { path: `/memory/${ROLLOUTS_PATH}` }) },
    {
      channel: "tool result text",
      message: toolMessage("seen", { path: "elsewhere.ts" }, { text: `Read ${ROLLOUTS_PATH}` }),
    },
    {
      channel: "nested tool result details",
      message: toolMessage("seen", { path: "elsewhere.ts" }, { metadata: { files: [{ path: ROLLOUTS_PATH }] } }),
    },
    { channel: "custom message", message: userMessage("seen", "earlier turn", { [RECALL_CUSTOM_TYPE]: ROLLOUTS_PATH }) },
  ])(
    "#given a transcript-visible path in $channel #when candidates are collected #then only the absent control remains",
    async ({ message }) => {
      // given
      const { repo, context } = await fixture(tempDirs, [
        {
          relativePath: DRAINS_PATH,
          content: `---\ndescription: ${DRAINS_DESCRIPTION}\n---\n${DRAINS_BODY}`,
        },
      ])
      const wiring = wiringFor({ repo, identity: context, recall: { max_items: 2 } })

      // when
      const collected = await wiring.collect([message, userMessage("m1", KUBERNETES_PROMPT)])

      // then
      expect(collected?.candidates.map((candidate) => candidate.path)).toEqual([DRAINS_PATH])
    },
    30_000,
  )

  test.each([
    { suffix: ".bak", excluded: false },
    { suffix: "x", excluded: false },
    { suffix: "_backup", excluded: false },
    { suffix: "-backup", excluded: false },
    { suffix: "/child.md", excluded: false },
    { suffix: "\uD55C\uAE00", excluded: false },
    { suffix: "]]", excluded: true },
    { suffix: "`", excluded: true },
    { suffix: ")", excluded: true },
    { suffix: "\nnext line", excluded: true },
  ])(
    "#given a path with suffix $suffix #when candidates are collected #then filename boundaries determine exclusion",
    async ({ suffix, excluded }) => {
      // given
      const { repo, context } = await fixture(tempDirs, [
        {
          relativePath: DRAINS_PATH,
          content: `---\ndescription: ${DRAINS_DESCRIPTION}\n---\n${DRAINS_BODY}`,
        },
      ])
      const wiring = wiringFor({ repo, identity: context, recall: { max_items: 2 } })

      // when
      const collected = await wiring.collect([
        assistantMessage("seen", `[[${ROLLOUTS_PATH}${suffix}`),
        userMessage("m1", KUBERNETES_PROMPT),
      ])

      // then
      expect(collected?.candidates.map((candidate) => candidate.path).sort()).toEqual(
        (excluded ? [DRAINS_PATH] : [DRAINS_PATH, ROLLOUTS_PATH]).sort(),
      )
    },
    30_000,
  )

  test("#given a real absolute memory path in tool arguments #when candidates are collected #then only the absent control remains", async () => {
    // given
    const { repo, context } = await fixture(tempDirs, [
      {
        relativePath: DRAINS_PATH,
        content: `---\ndescription: ${DRAINS_DESCRIPTION}\n---\n${DRAINS_BODY}`,
      },
    ])
    const wiring = wiringFor({ repo, identity: context, recall: { max_items: 2 } })

    // when
    const collected = await wiring.collect([
      toolMessage("seen", { path: `${repo.dir}/${ROLLOUTS_PATH}` }),
      userMessage("m1", KUBERNETES_PROMPT),
    ])

    // then
    expect(collected?.candidates.map((candidate) => candidate.path)).toEqual([DRAINS_PATH])
  }, 30_000)

  test.each([
    { newerEntries: 199, excluded: true },
    { newerEntries: 200, excluded: false },
  ])(
    "#given a transcript-visible path with $newerEntries newer entries #when collected #then the last 200 entries bound exclusion",
    async ({ newerEntries, excluded }) => {
      // given: filler exceeds the judge's six-turn window without relying on elapsed time
      const { repo, context } = await fixture(tempDirs)
      const wiring = wiringFor({ repo, identity: context })
      const messages = [
        assistantMessage("seen", ROLLOUTS_PATH),
        ...Array.from({ length: newerEntries - 1 }, (_, index) =>
          assistantMessage(`filler-${index}`, "Continuing the investigation"),
        ),
        userMessage("m1", KUBERNETES_PROMPT),
      ]

      // when
      const collected = await wiring.collect(messages)

      // then
      expect(collected?.candidates.map((candidate) => candidate.path) ?? []).toEqual(excluded ? [] : [ROLLOUTS_PATH])
    },
    30_000,
  )

  test("#given a transcript-visible path in a captured snapshot #when collected twice #then exclusion is deterministic and session-local", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context })
    const snapshot = {
      id: SESSION_ID,
      entries: recallEntries([userMessage("m1", KUBERNETES_PROMPT), assistantMessage("seen", ROLLOUTS_PATH)]),
    }

    // when
    const first = await wiring.collectCandidatesFromSnapshot(snapshot)
    const second = await wiring.collectCandidatesFromSnapshot(snapshot)
    const unseen = await wiring.collectCandidatesFromSnapshot({
      id: SESSION_ID,
      entries: recallEntries([userMessage("m1", KUBERNETES_PROMPT)]),
    })

    // then
    expect(first).toBeUndefined()
    expect(second).toBeUndefined()
    expect(unseen?.candidates.map((candidate) => candidate.path)).toEqual([ROLLOUTS_PATH])
    expect(await new RecallLedger(context.identityPaths.recallLedger).surfacedPaths(SESSION_ID)).toEqual(
      new Set<string>(),
    )
  }, 30_000)

  test("#given only assistant prose mentioning the corpus #when candidates are collected #then nothing is collected", async () => {
    // given: the planner input is USER-role text only, so assistant prose never skews matching
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context })

    // when
    const collected = await wiring.collect([
      userMessage("m1", "so what should we do about it"),
      assistantMessage("a1", "we always drain kubernetes nodes before a rollout"),
    ])

    // then
    expect(collected).toBeUndefined()
  }, 30_000)

  test("#given more matching documents than max_items #when candidates are collected #then the cap holds", async () => {
    // given
    const { repo, context } = await fixture(tempDirs, [
      {
        relativePath: DRAINS_PATH,
        content: `---\ndescription: ${DRAINS_DESCRIPTION}\n---\n${DRAINS_BODY}`,
      },
    ])
    const wiring = wiringFor({ repo, identity: context, recall: { max_items: 1 } })

    // when
    const collected = await wiring.collect([userMessage("m1", KUBERNETES_PROMPT)])

    // then
    expect(collected?.candidates).toHaveLength(1)
  }, 30_000)

  test("#given an inflected Korean prompt and no recall setting #when candidates are collected #then the stem memory is collected", async () => {
    // given
    const { repo, context } = await fixture(tempDirs, [
      {
        relativePath: "reference/publish.md",
        content: "---\ndescription: npm 퍼블리시 절차\n---\n배포 토큰은 키체인에 저장한다\n",
      },
    ])
    const prompt = "퍼블리시할 때 막히면 어디서 꺼내 써"
    const wiring = wiringFor({ repo, identity: context })

    // when
    const collected = await wiring.collect([userMessage("m1", prompt)])

    // then
    expect(collected?.candidates.map((candidate) => candidate.path)).toEqual(["reference/publish.md"])
  }, 30_000)

  test("#given a path already surfaced in the session #when candidates are collected #then it never repeats", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context })
    await new RecallLedger(context.identityPaths.recallLedger).markSurfaced(SESSION_ID, [
      { path: ROLLOUTS_PATH, hash: "head" },
    ])

    // when
    const collected = await wiring.collect([userMessage("m1", KUBERNETES_PROMPT)])

    // then
    expect(collected).toBeUndefined()
  }, 30_000)

  test("#given memory-owned hidden entries carrying the only match #when candidates are collected #then they are excluded from the query window", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context })

    // when
    const collected = await wiring.collect([
      userMessage("m1", "so what is it that we should do", {
        [RECALL_CUSTOM_TYPE]: "<recalled-memory>kubernetes rollouts</recalled-memory>",
        [MEMORY_NOTICE_MARK]: "<memory_notice>kubernetes rollouts</memory_notice>",
      }),
    ])

    // then
    expect(collected).toBeUndefined()
  }, 30_000)

  test("#given recall disabled by config #when candidates are collected #then nothing is collected", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context, recall: { enabled: false } })

    // when
    const collected = await wiring.collect([userMessage("m1", KUBERNETES_PROMPT)])

    // then
    expect(collected).toBeUndefined()
  }, 30_000)

  test("#given a per-agent recall override #when candidates are collected #then the override beats the base block", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const sessions = fakeSessions()
    sessions.set([userMessage("m1", KUBERNETES_PROMPT)])
    const wiring = createMemoryRecallWiring({
      resolveContext: () => context,
      resolveSettings: () => memorySettings({ agents: { [IDENTITY]: { recall: { enabled: false } } } }),
      createRepo: () => repo,
      env: {},
      session: sessions.reader,
    })

    // when
    const collected = await wiring.collectCandidates(SESSION_ID)

    // then
    expect(collected).toBeUndefined()
  }, 30_000)

  test("#given a memory worker child sentinel #when candidates are collected #then nothing is collected", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const reflection = wiringFor({ repo, identity: context, env: { SENPI_MEMORY_REFLECTION: "1" } })
    const facts = wiringFor({ repo, identity: context, env: { SENPI_MEMORY_FACTS: "1" } })
    const kibitzer = wiringFor({ repo, identity: context, env: { SENPI_MEMORY_FACTS: "1" } })

    // when
    const messages = [userMessage("m1", KUBERNETES_PROMPT)]
    const reflectionCollected = await reflection.collect(messages)
    const factsCollected = await facts.collect(messages)
    const kibitzerCollected = await kibitzer.collect(messages)

    // then
    expect(reflectionCollected).toBeUndefined()
    expect(factsCollected).toBeUndefined()
    // A gate child must not spawn a second gate over its own transcript.
    expect(kibitzerCollected).toBeUndefined()
  }, 30_000)

  test("#given a settled turn #when candidates are collected #then the judge input carries both roles and the surfaced set", async () => {
    // given: the PLANNER stays user-only; the JUDGE's window is user+assistant
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context })

    // when
    const collected = await wiring.collect([
      userMessage("m1", KUBERNETES_PROMPT),
      assistantMessage("a1", "I will check the rollout runbook"),
    ])

    // then
    expect(collected?.transcript).toEqual([
      { role: "user", text: KUBERNETES_PROMPT },
      { role: "assistant", text: "I will check the rollout runbook" },
    ])
    expect(collected?.surfaced).toEqual(new Set<string>())
  }, 30_000)

  test("#given an unbound session #when candidates are collected #then nothing is collected", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context })

    // when
    const collected = await wiring.collect([userMessage("m1", KUBERNETES_PROMPT)], undefined, "unbound-session")

    // then
    expect(collected).toBeUndefined()
  }, 30_000)

  test("#given conversation text matching nothing in the corpus #when candidates are collected #then nothing is collected", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context })

    // when
    const collected = await wiring.collect([userMessage("m1", "zzzqqq unrelated chatter")])

    // then
    expect(collected).toBeUndefined()
  }, 30_000)

  test("#given a collectFrom call with a neutral user text and extraTexts naming a word from a seeded memory description #when candidates are collected #then that candidate is yielded", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const wiring = wiringFor({ repo, identity: context })

    // when
    const collected = await wiring.collect([userMessage("m1", "please continue with the checklist")], [
      "printf",
      "grep",
      "rollout.md",
      "rollout",
    ])

    // then
    expect(collected?.candidates.map((candidate) => candidate.path)).toEqual([ROLLOUTS_PATH])
  }, 30_000)

  test("#given a corpus load failure #when candidates are collected #then the settle path is unaffected and the failure is logged", async () => {
    // given
    const { repo, context } = await fixture(tempDirs)
    const logs: Array<{ message: string; details?: unknown }> = []
    class BrokenRepo extends GitMemoryRepo {
      override async head(): Promise<string | null> {
        throw new Error("git head unavailable")
      }
    }
    const broken = new BrokenRepo({ dir: repo.dir, agentId: IDENTITY })
    const wiring = wiringFor({ repo: broken, identity: context, logs })

    // when
    const collected = await wiring.collect([userMessage("m1", KUBERNETES_PROMPT)])

    // then
    expect(collected).toBeUndefined()
    expect(logs.length).toBeGreaterThan(0)
  }, 30_000)
})
