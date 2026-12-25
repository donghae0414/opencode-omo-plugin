import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFakeServerContext, type FakeServerHarness, type SessionInfo } from "../helpers/fake-context.ts"
import { readSettings } from "../../src/options.ts"
import { agreementItemsOf } from "../../src/memory/core/agreements/ledger-file"
import { FactsQueue } from "../../src/memory/core/facts/queue"
import { FACTS_AGENT } from "../../src/memory/extractor.ts"
import { internalSessionMetadata } from "../../src/internal-session.ts"
import { createLockRecord } from "../../src/memory/core/locks/lock-record"
import { FACTS_DEADLINE_MS } from "../../src/memory/facts/facts-run-storage"
import { registerMemory } from "../../src/memory/register.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"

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
// ChatGPT plan의 openai 모델은 opencode가 가격을 비운다(`cost: []`, opencode `packages/core/src/plugin/provider/openai.ts:296-321`).
const luna = { id: "gpt-6-luna", modelID: "gpt-6-luna", providerID: "openai", enabled: true, limit: { context: 400000, output: 128000 }, cost: [] }

async function fixture({ seedRepo = true, sessionModel = true, deadlineMs = undefined as number | undefined, memoryOptions = {} as Record<string, unknown>, excludeModels = [] as string[] } = {}) {
  const host = createFakeServerContext({ directory: work })
  const memory = readSettings({ memory: { facts: { debounce_settles: 1 }, ...memoryOptions } }, (problem) => { throw new Error(problem) }).memory
  const warnings: unknown[] = []
  const logs: string[] = []
  const registered = await registerMemory(host.context, memory, {
    warn: (error) => void warnings.push(error),
    log: (message) => void logs.push(message),
    notify: async () => {},
    memoryRoot: join(root, "memory"),
    excludeModels,
    ...(deadlineMs === undefined ? {} : { factsDeadlineMs: deadlineMs }),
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
  const paths = (await registered.sessions.get("s1"))!.paths
  return { host, registered, call, repo: paths.repo, paths, warnings, logs }
}

/**
 * opencode `session.wait`는 실행이 idle이 될 때까지 기다린다(`packages/core/src/session/session.ts`의 `Session.wait`는
 * `execution.awaitIdle`). `session.interrupt`는 실행을 멈추고 세션을 `interrupted` 결과로 idle로 만든다
 * (`packages/core/src/session/message-updater.ts`). 그래서 여기서는 자식의 wait가 그 세션의 interrupt가 올 때 끝난다.
 */
function interruptOnly(host: FakeServerHarness, running?: (sessionID: string) => void | Promise<void>) {
  const idle = new Map<string, PromiseWithResolvers<void>>()
  const of = (sessionID: string) => idle.get(sessionID) ?? idle.set(sessionID, Promise.withResolvers()).get(sessionID)!
  const interrupt = host.context.session.interrupt
  Object.assign(host.context.session, {
    interrupt: async (input: Parameters<typeof interrupt>[0]) => {
      const result = await interrupt(input)
      host.setSession(input.sessionID, { id: input.sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "interrupted" } as unknown as SessionInfo)
      of(input.sessionID).resolve()
      return result
    },
  })
  host.setWait(async ({ sessionID }) => {
    await running?.(sessionID)
    return of(sessionID).promise
  })
}

/**
 * opencode 세션 실행을 대신한다. `steps`의 항목 하나가 모델 요청 하나이고, 그 안의 값은 그 step이 보내는 record_fact 입력이다.
 * 동작은 실제 서버에서 본 것이다(QA E53, `qa/scenarios/e53.ts`):
 * - 한 step의 도구 호출은 함께 시작한다. 두 record_fact의 `execute.before`가 둘 다 `execute.after`보다 먼저 왔다.
 * - 도구 결과를 받은 뒤 모델 요청이 하나 더 있다. 도구를 부르지 않는 step(`finish: "stop"`) 뒤 실행은 succeeded이다.
 * - 도구가 실행 중인 세션을 interrupt하면 실행은 interrupted로 끝나고 `session.wait`가 돌아오며, 그 뒤 step은 없다.
 * 돌려주는 배열은 모델 요청마다 그 세션 id를 담는다.
 */
function modelSteps(host: FakeServerHarness, call: (name: string, sessionID: string, input: Record<string, unknown>) => Promise<unknown>, steps: readonly (readonly Record<string, unknown>[])[]) {
  const requests: string[] = []
  const interrupted = new Set<string>()
  const interrupt = host.context.session.interrupt
  Object.assign(host.context.session, {
    interrupt: (input: Parameters<typeof interrupt>[0]) => {
      interrupted.add(input.sessionID)
      return interrupt(input)
    },
  })
  const end = (sessionID: string, outcome: string) =>
    host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome } as unknown as SessionInfo)
  host.setWait(async ({ sessionID }) => {
    for (const step of steps) {
      requests.push(sessionID)
      await Promise.all(step.map((input) => call("record_fact", sessionID, input).catch(() => undefined)))
      if (interrupted.has(sessionID)) return end(sessionID, "interrupted")
    }
    requests.push(sessionID)
    end(sessionID, "succeeded")
  })
  return requests
}

const failureReasons = (paths: { readonly factsQueue: string }) => {
  const path = join(paths.factsQueue, "failures.json")
  if (!existsSync(path)) return []
  return (JSON.parse(readFileSync(path, "utf8")) as { readonly entries: readonly { readonly lastReason: string }[] }).entries.map((entry) => entry.lastReason)
}

describe("facts extractor", () => {
  it("runs the extractor in a removed internal session and commits the agreement it records", async () => {
    // given: 자식 세션의 모델이 사용자의 교정을 약속으로 기록하고 정상으로 끝난다
    const { host, registered, call, repo } = await fixture()
    host.setWait(async ({ sessionID }) => {
      await call("record_agreement", sessionID, {
        action: "new", applies: "global", text: "Never put emojis in commit messages.", date: "2026-12-14",
        source: { sessionId: "s1", messageId: "msg_u1" },
      })
      host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "succeeded" } as unknown as SessionInfo)
    })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    // 부모 대화에 결과 메시지가 들어가지 않도록 parentID 없는 내부 작업 세션이다(QA E53 실측).
    expect(host.creates).toEqual([{
      agent: FACTS_AGENT, model: { providerID: "openai", id: "gpt-6-luna" }, title: "memory facts extraction",
      location: { directory: work }, metadata: internalSessionMetadata(FACTS_AGENT),
    }])
    expect(host.prompts[0]!.text).toStartWith("Extract durable facts from this payload and record each accepted fact with record_fact.\n\n")
    expect(host.prompts[0]!.text).toContain('"source_message_id": "msg_u1"')
    expect(host.removes).toEqual([{ sessionID: "ses_child1" }])
    const items = agreementItemsOf(readFileSync(join(repo, "system", "agreements.md"), "utf8"))
    expect(items.map((item) => [item.by, item.text, item.n])).toEqual([["agent", "Never put emojis in commit messages.", 1]])
    expect(git(repo, "log", "-1", "--format=%B")).toContain("Omo-Writer: facts-extractor")
  })

  it("drops the phone notification of an internal session's turn by its mark, also one this process did not start", async () => {
    // given: opencode는 최상위 세션의 turn이 끝나면 푸시 알림을 `push` `send` 훅에 거친 뒤 보낸다(`packages/core/src/push/watcher.ts`).
    // 서버를 다시 시작하면 앞 프로세스의 추출 세션은 표시만 DB에 남는다. 이 프로세스는 그 세션을 만든 적이 없다.
    const { host, registered } = await fixture()
    await registered.facts!.settled()
    host.setSession("ses_before_restart", { id: "ses_before_restart", metadata: internalSessionMetadata(FACTS_AGENT) } as unknown as SessionInfo)
    const turn = (sessionID: string) =>
      host.firePush({ id: sessionID, type: "turn", sessionID, directory: work, time: 0, attention: false, data: {} as never, title: "t", body: "b", skip: false })

    // then
    expect((await turn("ses_before_restart")).skip).toBe(true)
    expect((await turn("s1")).skip).toBe(false)
    // 읽지 못하는(지운) 세션은 그대로 둔다. opencode가 지운 세션의 turn 푸시는 보내지 않는다(QA E54 실측).
    // 단, opencode가 세션을 읽은 뒤 훅 전에 세션이 지워지면 그 turn 푸시는 나갈 수 있다(받아들인 경합).
    expect((await turn("ses_removed")).skip).toBe(false)
  })

  it("removes internal sessions past the extraction deadline on every page when it registers, and keeps the rest", async () => {
    // given: 플러그인 시각 NOW. 세션은 목록에서 `time.updated` 내림차순으로 50개씩 나뉜다.
    // 기한이 지난 내부 작업 세션 둘(뒤 페이지, 하나는 지우기가 실패한다), 기한 안의 내부 작업 세션(같은 DB를 쓰는 다른 프로세스의
    // 실행 중인 추출), 사용자 세션 55개, 자식 세션, 추출할 사용자 세션 s1
    const NOW = 1797320000000
    const expired = NOW - FACTS_DEADLINE_MS - 1
    // 이 프로세스의 추출 세션은 서버 시각 `expired`에 만들어진다. 목록의 시각만으로는 기한 밖이지만 실행 중이다.
    const host = createFakeServerContext({ directory: work, startTime: expired })
    const at = (updated: number) => ({ time: { created: updated, updated } })
    const marked = (id: string, updated: number) => host.setSession(id, { id, metadata: internalSessionMetadata(FACTS_AGENT), ...at(updated) } as unknown as SessionInfo)
    marked("ses_left1", expired - 1_000)
    marked("ses_left2", expired - 2_000)
    marked("ses_fresh", NOW - FACTS_DEADLINE_MS)
    // 추출 기한을 넘긴 상주 세션도 소유자가 살아 있으면 남겨야 한다.
    host.setSession("ses_resident", {
      id: "ses_resident", metadata: {
        ...internalSessionMetadata("memory-kibitzer"),
        "opencode-omo-plugin.kibitzer-owner": JSON.stringify(await createLockRecord("memory-kibitzer")),
      }, ...at(expired - 600_000),
    } as unknown as SessionInfo)
    for (let i = 0; i < 55; i++) host.setSession(`s_user${i}`, { id: `s_user${i}`, ...at(NOW - i * 1_000) } as unknown as SessionInfo)
    host.setSession("s_child", { id: "s_child", parentID: "s_user0", ...at(NOW) } as unknown as SessionInfo)
    host.setSession("s1", { id: "s1", model: { providerID: "openai", id: "gpt-6-luna" }, ...at(NOW) } as unknown as SessionInfo)
    host.setMessages("s1", conversation as never)
    host.setModels([luna] as never)
    // sweep이 첫 페이지를 읽는 동안 s1의 추출이 시작된다. 그 추출은 sweep이 마지막 세션을 지울 때까지 실행 중이다.
    const { list, remove, create } = host.context.session
    const listing = Promise.withResolvers<void>()
    const created = Promise.withResolvers<string>()
    const release = Promise.withResolvers<void>()
    let pages = 0
    Object.assign(host.context.session, {
      list: async (input: Parameters<typeof list>[0]) => {
        if (pages++ === 0) await listing.promise
        return list(input)
      },
      create: async (input: Parameters<typeof create>[0]) => {
        const session = await create(input)
        created.resolve(session.id)
        return session
      },
      remove: async (input: Parameters<typeof remove>[0]) => {
        await remove(input)
        if (input.sessionID === "ses_left2") release.resolve()
        if (input.sessionID === "ses_left1") throw new Error("remove failed")
      },
    })
    host.setWait(async ({ sessionID }) => {
      await release.promise
      host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "succeeded" } as unknown as SessionInfo)
    })
    const memory = readSettings({ memory: { facts: { debounce_settles: 1 } } }, (problem) => { throw new Error(problem) }).memory
    const warnings: unknown[] = []

    // when
    const registered = await registerMemory(host.context, memory, { warn: (error) => void warnings.push(error), log: () => {}, notify: async () => {}, memoryRoot: join(root, "memory"), now: () => NOW })
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    const running = await created.promise
    listing.resolve()
    await registered.facts!.settled()

    // then: 목록을 끝(빈 페이지)까지 읽고, 기한이 지난 두 세션만 지운다. 실패는 warn으로만 남기고 다음 세션을 계속 지운다.
    // 실행 중인 추출 세션은 추출이 끝난 뒤 추출기 자신이 한 번 지운다.
    expect(pages).toBe(3)
    expect((await host.context.session.get({ sessionID: "ses_resident" })).id).toBe("ses_resident")
    expect(host.removes).toEqual([{ sessionID: "ses_left1" }, { sessionID: "ses_left2" }, { sessionID: running }])
    expect(warnings.map((error) => (error as Error).message)).toEqual(["remove failed"])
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

  it("gives the running extraction request only the persona and the two record tools", async () => {
    // given: opencode는 에이전트 system 뒤에 자신의 system 부분을 붙이고, 모든 도구를 context 훅에 넘긴다(QA E36에서 본 추출 요청)
    const { host, registered } = await fixture()
    const persona = host.agents().get(FACTS_AGENT)!.system!
    const request = {
      system: [{ type: "text", text: persona }, { type: "text", text: "# Your Model\n- Name: GPT-6 Luna" }, { type: "text", text: "# Code Mode\n" }],
      tools: { record_fact: {}, record_agreement: {}, read: {}, todo: {}, execute: {} },
      messages: [],
    }
    host.setWait(async ({ sessionID }) => {
      await host.fire("context", { ...request, sessionID } as never)
      host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "succeeded" } as unknown as SessionInfo)
    })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(request.system).toEqual([{ type: "text", text: persona }])
    expect(Object.keys(request.tools)).toEqual(["record_fact", "record_agreement"])
  })

  it("gives the extraction request only record_fact when agreements are off", async () => {
    // given: agreements를 끈 설정에서도 opencode는 등록된 두 record 도구를 context 훅에 넘긴다(QA E213에서 본 추출 요청)
    const { host, registered, warnings } = await fixture({ memoryOptions: { agreements: { enabled: false } } })
    const request = { system: [] as unknown[], tools: { record_fact: {}, record_agreement: {}, read: {} }, messages: [] }
    host.setWait(async ({ sessionID }) => {
      request.system = [{ type: "text", text: host.agents().get(FACTS_AGENT)!.system! }]
      await host.fire("context", { ...request, sessionID } as never)
      host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "succeeded" } as unknown as SessionInfo)
    })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(host.creates).toHaveLength(1)
    expect(Object.keys(request.tools)).toEqual(["record_fact"])
    expect(warnings).toEqual([])
  })

  it("removes an extraction session whose turn the restarted server resumed outside a run", async () => {
    // given: 관리 서비스가 다시 실행한 남은 추출 세션의 요청. 이 프로세스의 run은 없고 모든 도구가 온다(QA E214)
    const { host, warnings, logs } = await fixture()
    host.setSession("ses_leftover", { id: "ses_leftover", agent: FACTS_AGENT, metadata: internalSessionMetadata(FACTS_AGENT) } as unknown as SessionInfo)
    const request = { sessionID: "ses_leftover", agent: FACTS_AGENT, system: [], tools: { shell: {}, task: {}, read: {}, execute: {} }, messages: [] }

    // when
    await host.fire("context", request as never)

    // then: 도구를 모두 빼고 그 세션을 지운다
    expect(Object.keys(request.tools)).toEqual([])
    expect(host.removes.map((input) => input.sessionID)).toEqual(["ses_leftover"])
    expect(logs).toEqual(["facts: removed the resumed extraction session ses_leftover"])
    expect(warnings.map((error) => (error as Error).message)).toEqual([])
  })

  it("keeps a client session of the facts agent that has no internal-work mark", async () => {
    // given: 클라이언트가 `POST /api/session {agent: "memory-facts"}`로 만든 세션의 요청(QA E215). 내부 작업 표시가 없다
    const { host, warnings, logs } = await fixture()
    host.setSession("ses_client", { id: "ses_client", agent: FACTS_AGENT, location: { directory: work } } as unknown as SessionInfo)
    const request = { sessionID: "ses_client", agent: FACTS_AGENT, system: [], tools: { record_fact: {}, record_agreement: {}, read: {} }, messages: [] }

    // when
    await host.fire("context", request as never)

    // then: 다른 세션처럼 record 도구만 빼고 세션은 지우지 않는다
    expect(Object.keys(request.tools)).toEqual(["read"])
    expect(host.removes).toEqual([])
    expect(logs).toEqual([])
    expect(warnings).toEqual([])
  })

  it("replaces the extraction system with the persona and warns once per run when the persona part is not in it", async () => {
    // given: 에이전트 system 부분이 persona 문자열과 다르다. 추출 turn은 모델 요청을 두 번 보낸다(QA E213)
    const { host, registered, warnings } = await fixture()
    const system = [{ type: "text", text: "# Facts extractor (changed)" }, { type: "text", text: "# Your Model\n- Name: GPT-6 Luna" }]
    const requests = [0, 1].map(() => ({ system: [...system], tools: { record_fact: {}, record_agreement: {} }, messages: [] }))
    host.setWait(async ({ sessionID }) => {
      for (const request of requests) await host.fire("context", Object.assign(request, { sessionID }) as never)
      host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "succeeded" } as unknown as SessionInfo)
    })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    const persona = host.agents().get(FACTS_AGENT)!.system!
    for (const request of requests) expect(request.system).toEqual([{ type: "text", text: persona }])
    expect(warnings.map((error) => (error as Error).message)).toEqual([
      "memory-facts: the facts persona is not a system part of the extraction request, so the system is replaced with the persona",
    ])
  })

  it("uses the model of the last turn and creates the repository when nothing wrote memory yet", async () => {
    // given: memory 도구로 쓴 적이 없고, 세션에 `model`이 없다
    const { host, registered, call, repo } = await fixture({ seedRepo: false, sessionModel: false })
    host.setWait(async ({ sessionID }) => {
      await call("record_agreement", sessionID, {
        action: "new", applies: "global", text: "Never put emojis in commit messages.", date: "2026-12-14",
        source: { sessionId: "s1", messageId: "msg_u1" },
      })
      host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "succeeded" } as unknown as SessionInfo)
    })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then: 마지막 assistant 메시지의 모델로 돌고, 추출기가 시드와 함께 repo를 만들었다
    expect(host.creates[0]?.model).toEqual({ providerID: "openai", id: "gpt-6-luna" })
    expect(git(repo, "ls-files").split("\n")).toContain("system/persona.md")
    expect(agreementItemsOf(readFileSync(join(repo, "system", "agreements.md"), "utf8")).map((item) => item.text)).toEqual(["Never put emojis in commit messages."])
  })

  it("keeps the line before a compaction in the transcript journal, so the next entry's lead is the proposal", async () => {
    // given: 첫 추출은 기록하지 않고, 두 번째 추출은 압축 뒤 사용자의 답을 동의(user)로 기록한다
    const { host, registered, call, repo, paths } = await fixture()
    let runs = 0
    host.setWait(async ({ sessionID }) => {
      if (++runs === 2)
        await call("record_fact", sessionID, { scope: "project", text: "Commit messages carry no emojis.", date: "2026-12-14", source: "user", user_quote: "네" })
      host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "succeeded" } as unknown as SessionInfo)
    })
    const settle = async () => {
      await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
      await registered.facts!.settled()
    }

    // when: 첫 settle 뒤 압축이 앞 메시지를 읽기에서 빼고, 사용자가 제안에 답한다
    await settle()
    host.setMessages("s1", [
      { id: "msg_c1", type: "compaction", status: "completed", reason: "auto", summary: "s", time: { created: 1797210346700 } },
      { id: "msg_u2", type: "user", text: "네", time: { created: 1797210346800 } },
    ] as never)
    await settle()

    // then: journal은 압축 전 줄을 남긴다(senpi journal과 같음). 압축 뒤 첫 큐 항목의 lead는 압축 전 마지막 assistant 제안이고, 그래서 "네"가
    // 그 제안에 대한 동의로 묶인다
    const journal = readFileSync(join(paths.transcripts, "s1", "transcript.jsonl"), "utf8")
    expect(journal).toContain('"source_message_id":"msg_a1"')
    expect(journal).toContain('"source_message_id":"msg_u2"')
    const payload = JSON.parse(host.prompts[1]!.text.slice(host.prompts[1]!.text.indexOf("\n\n") + 2))
    expect(payload.entries[0].entries.map((entry: { readonly source_message_id: string }) => entry.source_message_id)).toEqual(["msg_u2"])
    expect(readFileSync(join(repo, "notes", "facts", "2026-12.md"), "utf8")).toContain('Commit messages carry no emojis. (source: user replied "네" to proposal ')
  })

  it("interrupts a child that passes the deadline, removes it, and records deadline_exceeded", async () => {
    // given: 자식 세션이 interrupt 전에는 끝나지 않는다
    const { host, registered, paths } = await fixture({ deadlineMs: 20 })
    interruptOnly(host)

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(host.interrupts).toEqual([{ sessionID: "ses_child1" }])
    expect(host.removes).toEqual([{ sessionID: "ses_child1" }])
    expect(failureReasons(paths)).toEqual(["deadline_exceeded"])
  })

  // omo 원본 2253abb938 `facts-engine-boundary.test.ts:359`(#16615)이다. omo는 실제 runner에 대본 모델을 넣는다. 여기는 실제
  // 추출기와 runner가 돌고, opencode 세션 실행만 `modelSteps`가 대신한다.
  it("#given a facts child that resends a refused record_fact call #when the second refusal ends the run with terminate #then the real runner settles it completed and commits the fact already recorded", async () => {
    const { host, registered, call, repo, paths } = await fixture()
    const accepted = { scope: "project", text: "The project uses Bun.", date: "2026-10-11" }
    // 도구 스키마는 문자열 날짜를 받지만 추출 검증기는 이 형식을 거부한다. 그래서 보낼 때마다 거부된다.
    const refused = { scope: "project", text: "The project lints with Biome.", date: "October 2026" }
    const headBefore = git(repo, "rev-parse", "HEAD")
    const requests = modelSteps(host, call, [[accepted, refused], [refused]])

    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts?.settled()

    // 두 번째 같은 거부가 terminate이므로 자식의 turn은 세 번째 모델 요청 없이 끝난다.
    expect(requests).toEqual(["ses_child1", "ses_child1"])
    expect(host.interrupts).toEqual([{ sessionID: "ses_child1" }])
    expect(await new FactsQueue({ identityPaths: paths }).listPending()).toHaveLength(0)
    expect(git(repo, "rev-parse", "HEAD")).not.toBe(headBefore)
    expect(readFileSync(join(repo, "notes", "facts", "2026-10.md"), "utf8")).toContain(accepted.text)
  })

  it("cancels a running child when the plugin stops, removes it, and abandons the run without a failure", async () => {
    // given
    const { host, registered, paths } = await fixture()
    const running = Promise.withResolvers<void>()
    interruptOnly(host, () => running.resolve())

    // when: 자식이 도는 동안 플러그인이 멈춘다
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await running.promise
    await registered.facts!.stop()

    // then: 종료는 실패가 아니므로 같은 항목을 다음에 다시 돌릴 수 있다
    expect(host.interrupts).toEqual([{ sessionID: "ses_child1" }])
    expect(host.removes).toEqual([{ sessionID: "ses_child1" }])
    expect(failureReasons(paths)).toEqual([])
    const receipts = readFileSync(join(paths.runtime, "receipts.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { readonly kind: string; readonly event: string; readonly reason?: string })
    expect(receipts.filter((receipt) => receipt.kind === "facts" && receipt.event !== "launched").map((receipt) => [receipt.event, receipt.reason])).toEqual([["abandoned", "session_shutdown"]])
  })

  it("records child_exit and removes the child when its run ends failed", async () => {
    // given: 자식의 마지막 실행이 실패로 끝난다(opencode 세션 `outcome`의 `failed`)
    const { host, registered, paths } = await fixture()
    host.setWait(async ({ sessionID }) => {
      host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "failed" } as unknown as SessionInfo)
    })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(host.removes).toEqual([{ sessionID: "ses_child1" }])
    expect(failureReasons(paths)).toEqual(["child_exit"])
  })

  it("records child_exit when the child session cannot be created", async () => {
    // given: opencode 플러그인의 `session.create`는 core `Session.create`의 오류로 거부된다(`packages/core/src/plugin/host.ts`)
    const { host, registered, paths, warnings } = await fixture()
    const refused = new Error("session create refused")
    Object.assign(host.context.session, { create: async () => { throw refused } })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then: 지울 자식이 없다
    expect(host.removes).toEqual([])
    expect(warnings).toContain(refused)
    expect(failureReasons(paths)).toEqual(["child_exit"])
  })

  it("skips without a child or a failure when the model is unavailable, and launches once it is available", async () => {
    // given: 지금 쓸 수 있는 모델 목록에 세션 모델이 없다
    const { host, registered, paths } = await fixture()
    host.setModels([])

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()
    const skipped = { creates: host.creates.length, failures: failureReasons(paths) }
    host.setModels([luna] as never)
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then: 처음에는 자식도 실패 기록도 없고, claim을 돌려놓아서 다음 settle이 같은 항목을 돌린다
    expect(skipped).toEqual({ creates: 0, failures: [] })
    expect(host.creates).toHaveLength(1)
    expect(host.removes).toEqual([{ sessionID: "ses_child1" }])
  })

  // omo `facts-model.ts:24`와 `wiring-runtime.ts:179-188`: `memory.agents.<id>.facts`가 그 identity의 모델과 켜기를 덮어쓴다.
  it("uses the identity's memory.agents facts model over the session model", async () => {
    // given
    const sol = { ...luna, id: "gpt-6-sol", modelID: "gpt-6-sol" }
    const identity = resolveAutoIdentity(work, join(root, "memory")).id
    const { host, registered } = await fixture({ memoryOptions: { agents: { [identity]: { facts: { model: "openai/gpt-6-sol" } } } } })
    host.setModels([luna, sol] as never)
    host.setWait(async ({ sessionID }) => host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "succeeded" } as unknown as SessionInfo))

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(host.creates.map((create) => create.model)).toEqual([{ providerID: "openai", id: "gpt-6-sol" }])
  })

  it("extracts when the identity's memory.agents facts override turns facts on over a global off", async () => {
    // given
    const identity = resolveAutoIdentity(work, join(root, "memory")).id
    const { host, registered } = await fixture({
      memoryOptions: { facts: { enabled: false, debounce_settles: 1 }, agents: { [identity]: { facts: { enabled: true } } } },
    })
    host.setWait(async ({ sessionID }) => host.setSession(sessionID, { id: sessionID, metadata: internalSessionMetadata(FACTS_AGENT), outcome: "succeeded" } as unknown as SessionInfo))

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(host.creates.map((create) => create.agent)).toEqual([FACTS_AGENT])
  })

  it("does not extract when the identity's memory.agents facts override turns facts off", async () => {
    // given
    const identity = resolveAutoIdentity(work, join(root, "memory")).id
    const { host, registered } = await fixture({ memoryOptions: { agents: { [identity]: { facts: { enabled: false } } } } })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(host.creates).toEqual([])
  })

  // omo `facts-model.ts:17-23`: exclude_models에 든 세션 모델은 물려받지 않는다.
  it("skips when exclude_models removes the session model", async () => {
    // given
    const { host, registered, paths } = await fixture({ excludeModels: ["openai/gpt-6-luna"] })

    // when
    await host.fire("experimental.idle", { sessionID: "s1", background: [] } as never)
    await registered.facts!.settled()

    // then
    expect(host.creates).toEqual([])
    expect(failureReasons(paths)).toEqual([])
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
