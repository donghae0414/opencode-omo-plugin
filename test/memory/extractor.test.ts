import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFakeServerContext, type SessionInfo } from "../helpers/fake-context.ts"
import { readSettings } from "../../src/options.ts"
import { agreementItemsOf } from "../../src/memory/core/agreements/ledger-file"
import { FACTS_AGENT } from "../../src/memory/extractor.ts"
import { registerMemory } from "../../src/memory/register.ts"

// 메시지·세션·모델 모양은 실제 opencode serve에서 본 값을 따른다: session.context 메시지(QA E11 영수증), 세션의 `outcome`,
// model.list의 `limit`(client generated types).
let root = ""
let work = ""

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "memory-extractor-")))
  work = join(root, "proj")
  mkdirSync(work)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const git = (cwd: string, ...args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout

const conversation = [
  { id: "msg_u1", type: "user", text: "Stop adding emojis to commit messages. I told you before.", time: { created: 1797210346664 } },
  {
    id: "msg_a1", type: "assistant", agent: "build", model: { id: "gpt-6-luna", providerID: "openai" },
    time: { created: 1797210346681 }, content: [{ type: "text", text: "Understood, no emojis in commit messages." }],
  },
]
const luna = { id: "gpt-6-luna", modelID: "gpt-6-luna", providerID: "openai", enabled: true, limit: { context: 400000, output: 128000 } }

async function fixture({ seedRepo = true, sessionModel = true } = {}) {
  const host = createFakeServerContext({ directory: work })
  const memory = readSettings({ memory: { facts: { debounce_settles: 1 } } }, () => {}).memory
  const warnings: unknown[] = []
  const registered = await registerMemory(host.context, memory, {
    warn: (error) => void warnings.push(error),
    log: () => {},
    notify: async () => {},
    memoryRoot: join(root, "memory"),
  })
  const tool = (name: string) => host.tools().find((candidate) => candidate.name === name)!
  const call = (name: string, sessionID: string, input: Record<string, unknown>) =>
    tool(name).execute(input as never, { sessionID, messageID: `msg-${sessionID}`, id: "call-1", signal: new AbortController().signal } as never)
  // 첫 memory 쓰기가 repo를 만든다
  if (seedRepo) await call("memory", "s1", { command: "create", reason: "seed", file_path: "system/build.md", description: "Build", file_text: "bun run build", source: "agent" })
  // 설정의 기본 모델을 쓰는 실제 세션에는 `model`이 없다(QA E36 영수증의 세션 기록)
  host.setSession("s1", { id: "s1", ...(sessionModel ? { model: { providerID: "openai", id: "gpt-6-luna" } } : {}) } as unknown as SessionInfo)
  host.setMessages("s1", conversation as never)
  host.setModels([luna] as never)
  const repo = (await registered.sessions.get("s1"))!.paths.repo
  return { host, registered, call, repo, warnings }
}

describe("facts extractor", () => {
  it("runs the extractor in a removed child session and commits the agreement it records", async () => {
    // given: 자식 세션의 모델이 사용자의 교정을 약속으로 기록하고 정상으로 끝난다
    const { host, registered, call, repo } = await fixture()
    host.setWait(async ({ sessionID }) => {
      await call("record_agreement", sessionID, {
        action: "new", applies: "global", text: "Never put emojis in commit messages.", date: "2026-12-14",
        source: { sessionId: "s1", messageId: "msg_u1" },
      })
      host.setSession(sessionID, { id: sessionID, parentID: "s1", outcome: "succeeded" } as unknown as SessionInfo)
    })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(host.creates).toEqual([{ parentID: "s1", agent: FACTS_AGENT, model: { providerID: "openai", id: "gpt-6-luna" }, title: "memory facts extraction" }])
    expect(host.prompts[0]!.text).toStartWith("Extract durable facts from this payload and record each accepted fact with record_fact.\n\n")
    expect(host.prompts[0]!.text).toContain('"source_message_id": "msg_u1"')
    expect(host.removes).toEqual([{ sessionID: "ses_child1" }])
    const items = agreementItemsOf(readFileSync(join(repo, "system", "agreements.md"), "utf8"))
    expect(items.map((item) => [item.by, item.text, item.n])).toEqual([["agent", "Never put emojis in commit messages.", 1]])
    expect(git(repo, "log", "-1", "--format=%B")).toContain("Omo-Writer: facts-extractor")
  })

  it("registers a hidden agent that can only record, and keeps the record tools out of other sessions", async () => {
    // given
    const { host, call } = await fixture()
    const request = { sessionID: "s1", tools: { record_fact: {}, record_agreement: {}, memory: {} }, system: [], messages: [] }

    // when
    await host.fire("context", request as never)
    const outside = await host.evaluate({ sessionID: "s1", agent: "build", action: "record_fact", resources: ["*"], effect: "allow" } as never)
    const inside = await host.evaluate({ sessionID: "x", agent: FACTS_AGENT, action: "bash", resources: ["*"], effect: "allow" } as never)
    const stray = await Promise.resolve(call("record_fact", "s1", { scope: "project", text: "x", date: "2026-12-14" })).catch((error: Error) => error.message)

    // then
    const agent = host.agents().get(FACTS_AGENT)!
    expect([agent.mode, agent.hidden, agent.system?.startsWith("# Facts extractor")]).toEqual(["subagent", true, true])
    expect(Object.keys(request.tools)).toEqual(["memory"])
    expect([outside.effect, inside.effect]).toEqual(["deny", "deny"])
    expect(stray).toBe("record_fact: the facts run is no longer active")
    expect(host.tools().filter((tool) => tool.name.startsWith("record_")).map((tool) => tool.options?.codemode)).toEqual([false, false])
  })

  it("uses the model of the last turn and creates the repository when nothing wrote memory yet", async () => {
    // given: memory 도구로 쓴 적이 없고, 세션에 `model`이 없다
    const { host, registered, call, repo } = await fixture({ seedRepo: false, sessionModel: false })
    host.setWait(async ({ sessionID }) => {
      await call("record_agreement", sessionID, {
        action: "new", applies: "global", text: "Never put emojis in commit messages.", date: "2026-12-14",
        source: { sessionId: "s1", messageId: "msg_u1" },
      })
      host.setSession(sessionID, { id: sessionID, parentID: "s1", outcome: "succeeded" } as unknown as SessionInfo)
    })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then: 마지막 assistant 메시지의 모델로 돌고, 추출기가 시드와 함께 repo를 만들었다
    expect(host.creates[0]?.model).toEqual({ providerID: "openai", id: "gpt-6-luna" })
    expect(git(repo, "ls-files").split("\n")).toContain("system/persona.md")
    expect(agreementItemsOf(readFileSync(join(repo, "system", "agreements.md"), "utf8")).map((item) => item.text)).toEqual(["Never put emojis in commit messages."])
  })

  it("keeps the last line across a compaction as the next entry's lead, overwrites it each settle, and forgets it with the session", async () => {
    // given: 첫 추출은 기록하지 않고, 두 번째 추출은 압축 뒤 사용자의 답을 동의(user)로 기록한다
    const { host, registered, call, repo } = await fixture()
    let runs = 0
    host.setWait(async ({ sessionID }) => {
      if (++runs === 2)
        await call("record_fact", sessionID, { scope: "project", text: "Commit messages carry no emojis.", date: "2026-12-14", source: "user", user_quote: "네" })
      host.setSession(sessionID, { id: sessionID, parentID: "s1", outcome: "succeeded" } as unknown as SessionInfo)
    })
    const settle = async () => {
      await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
      await registered.facts!.settled()
    }

    // when: 첫 settle 뒤 압축이 앞 메시지를 읽기에서 빼고, 사용자가 제안에 답한다
    await settle()
    const first = host.store.get("facts-lead:s1")
    host.setMessages("s1", [
      { id: "msg_c1", type: "compaction", status: "completed", reason: "auto", summary: "s", time: { created: 1797210346700 } },
      { id: "msg_u2", type: "user", text: "네", time: { created: 1797210346800 } },
    ] as never)
    await settle()
    const second = host.store.get("facts-lead:s1")
    await host.deliver({ type: "session.deleted", id: "evt_1", created: 0, data: { sessionID: "s1" } } as never)

    // then: 압축 뒤 첫 큐 항목의 lead는 압축 전 마지막 assistant 제안이다(senpi journal과 같음). 그래서 "네"가 그 제안에 대한 동의로 묶인다
    expect(first).toMatchObject({ kind: "assistant", source_message_id: "msg_a1" })
    const payload = JSON.parse(host.prompts[1]!.text.slice(host.prompts[1]!.text.indexOf("\n\n") + 2))
    expect(payload.entries[0].entries.map((entry: { readonly source_message_id: string }) => entry.source_message_id)).toEqual(["msg_u2"])
    expect(readFileSync(join(repo, "notes", "facts", "2026-12.md"), "utf8")).toContain('Commit messages carry no emojis. (source: user replied "네" to proposal ')
    expect(second).toMatchObject({ kind: "user", source_message_id: "msg_u2" })
    expect(host.store.has("facts-lead:s1")).toBe(false)
  })

  it("does not extract from a subagent session", async () => {
    // given
    const { host, registered } = await fixture()
    host.setSession("s1", { id: "s1", parentID: "parent", model: { providerID: "openai", id: "gpt-6-luna" } } as unknown as SessionInfo)

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(host.creates).toEqual([])
  })
})
