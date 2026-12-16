import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFakeServerContext, type SessionMessages } from "../helpers/fake-context.ts"
import { readSettings } from "../../src/options.ts"
import { memoryHookChecker } from "../../src/memory/engine.ts"
import { registerMemory } from "../../src/memory/register.ts"
import { MEMORY_PROMPT_SNIPPET } from "../../src/memory/tool.ts"
import { MEMORY_NOTICE_MARK } from "../../src/memory/notice.ts"
import { renderAgreementsFile } from "../../src/memory/core/agreements/ledger-file"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve"

// 기대값 출처: senpi가 만든 실제 memory repo에서 관찰한 `git config --local --list`와 `git log` 출력이다.
let root = ""
let work = ""
let memoryRoot = ""

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "memory-register-")))
  work = join(root, "proj")
  memoryRoot = join(root, "memory")
  mkdirSync(work)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`)
  return result.stdout
}

async function fixture(options: Record<string, unknown> = {}, host = createFakeServerContext({ directory: work }), extra: { readonly callTimeoutMs?: number } = {}) {
  const logs: string[] = []
  const warnings: unknown[] = []
  const notices: Array<{ readonly sessionID: string; readonly message: string }> = []
  const memory = readSettings({ memory: options }, () => {}).memory
  const registered = await registerMemory(host.context, memory, {
    warn: (error) => void warnings.push(error),
    log: (message) => void logs.push(message),
    notify: async (sessionID, notice) => void notices.push({ sessionID, message: notice.message }),
    memoryRoot,
    now: () => 1_000,
    ...extra,
  })
  const tool = host.tools().find((candidate) => candidate.name === "memory")
  if (!tool) throw new Error("memory tool not registered")
  let call = 0
  const run = (sessionID: string, input: Record<string, unknown>) =>
    tool.execute(input as never, {
      sessionID,
      messageID: `msg-${sessionID}`,
      id: `call-${++call}`,
      signal: new AbortController().signal,
    } as never)
  const system = async (sessionID: string) => {
    const event = { sessionID, system: [] as Array<{ type: "text"; text: string }>, tools: { memory: { description: "", input: {} } } }
    await host.fire("context", event as never)
    return event.system.map((part) => part.text)
  }
  const identity = async (sessionID: string) => (await registered.sessions.get(sessionID))!
  const turns = (sessionID: string) => registered.sessions.userTurns(sessionID)
  const command = (sessionID: string, text: string) => {
    const agreements = host.commands().find((candidate) => candidate.name === "agreements")
    if (!agreements) throw new Error("/agreements not registered")
    return agreements.execute({ sessionID, prompt: { text } } as never)
  }
  return { host, run, system, identity, turns, logs, warnings, notices, command, stop: registered.stop }
}

const flagged = { id: "0123456789", scope: "global", by: "agent", text: "Never push to main.", n: 3, since: "2026-12-01", last: "2026-12-14", status: "needs-human" } as const

function seedLedger(repo: string, items: Parameters<typeof renderAgreementsFile>[1]) {
  mkdirSync(join(repo, "system"), { recursive: true })
  writeFileSync(join(repo, "system/agreements.md"), renderAgreementsFile(undefined, items))
  git(repo, "add", "system/agreements.md")
  git(repo, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "ledger")
}

const sha256 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex")

const create = { command: "create", reason: "remember the build command", file_path: "system/build.md", description: "Build commands", file_text: "Run bun run build." }

describe("memory wiring", () => {
  it("projects the metadata before any write and creates no storage", async () => {
    // given
    const { system, identity } = await fixture()

    // when
    const parts = await system("s1")

    // then: id = basename slug + sha256(cwd)[:8], like senpi's auto identity
    const { identity: id, paths } = await identity("s1")
    expect(id).toBe(`proj-${new Bun.CryptoHasher("sha256").update(work).digest("hex").slice(0, 8)}`)
    expect(parts[0]).toContain(`<!-- opencode-omo-memory:${id}:begin -->`)
    expect(parts[0]).toContain(`<memory_metadata>\n- AGENT_ID: ${id}\n</memory_metadata>`)
    expect(parts[1]).toStartWith("## memory\nmemory - edit omo memory blocks")
    expect(existsSync(paths.root)).toBe(false)
  })

  it("adds the tool section once even when a memory note repeats the snippet line", async () => {
    // given
    const { host, run } = await fixture()
    await run("s1", { ...create, file_text: MEMORY_PROMPT_SNIPPET })
    const event = { sessionID: "s1", system: [] as Array<{ type: "text"; text: string }>, tools: { memory: { description: "", input: {} } } }

    // when
    await host.fire("context", event as never)
    await host.fire("context", event as never)

    // then
    expect(event.system[0]?.text).toContain(MEMORY_PROMPT_SNIPPET)
    expect(event.system.filter((part) => part.text.startsWith("## memory\n"))).toHaveLength(1)
  })

  it("adds the tool section in Code Mode, where memory is reachable only inside execute", async () => {
    // given: Code Mode에서는 context 이벤트의 tools에 memory가 없고 execute가 있다(실측, qa/scenarios/e35.ts)
    const { host } = await fixture()
    const codeMode = { sessionID: "s1", system: [] as Array<{ type: "text"; text: string }>, tools: { execute: { description: "", input: {} } } }
    const noTools = { sessionID: "s2", system: [] as Array<{ type: "text"; text: string }>, tools: {} }

    // when
    await host.fire("context", codeMode as never)
    await host.fire("context", noTools as never)

    // then
    expect(codeMode.system.filter((part) => part.text.startsWith("## memory\nmemory - edit omo memory blocks"))).toHaveLength(1)
    expect(noTools.system.some((part) => part.text.startsWith("## memory\n"))).toBe(false)
  })

  it("keeps the tool when memory is disabled, like senpi, and answers every call with the unbound error", async () => {
    // given
    const { run, system } = await fixture({ enabled: false })

    // when
    const failure = await run("s1", create).then(() => undefined, (error: unknown) => error)
    const parts = await system("s1")

    // then
    expect((failure as Error).message).toBe(
      "memory: no memory identity bound to this session yet; the binding is re-established on the next user turn, or start a new session if this persists",
    )
    expect(parts).toHaveLength(1)
    expect(parts[0]).toStartWith("## memory\nmemory - edit omo memory blocks")
    expect(existsSync(memoryRoot)).toBe(false)
  })

  it("creates the repo with senpi's seeds, hooks and local config on the first write", async () => {
    // given
    const { host, run, identity } = await fixture()
    await host.fire("prompt", { sessionID: "s1", messageID: "m1", prompt: { text: "remember it" }, delivery: "steer" } as never)

    // when
    const result = await run("s1", create)

    // then
    const { identity: id, paths } = await identity("s1")
    expect(result).toEqual({ content: expect.stringMatching(/^Memory create committed locally \([0-9a-f]{7}\)\.$/) })
    const config = git(paths.repo, "config", "--local", "--list")
    for (const line of [`omo.agentid=${id}`, `user.email=${id}@omo.local`, "user.name=OmO Agent", "commit.gpgsign=false", "gc.auto=0", "core.autocrlf=false", "omo.owneronly=1"])
      expect(config.split("\n")).toContain(line)
    expect(git(paths.repo, "ls-files").trim().split("\n").sort()).toEqual([
      "reference/self/observations.md", "skills/memory-discipline/SKILL.md", "system/boundaries.md", "system/build.md",
      "system/human.md", "system/persona.md", "system/self-aware.md",
    ])
    expect(git(paths.repo, "log", "-1", "--format=%an <%ae>|%cn <%ce>").trim()).toBe(`${id} <${id}@omo.local>|${id} <${id}@omo.local>`)
    expect(git(paths.repo, "log", "-1", "--format=%B").trim()).toBe(
      ["remember the build command", "", "Omo-Writer: memory-tool", "Omo-Session: s1", "Omo-Turn: 1", "Omo-Claim-Source: inferred"].join("\n"),
    )
    expect(existsSync(join(paths.repo, ".git", "hooks", "pre-commit"))).toBe(true)
    expect(existsSync(join(paths.repo, ".git", "hooks", "commit-msg"))).toBe(true)
    expect(existsSync(join(paths.repo, ".git", "hooks", "post-commit"))).toBe(false)
  })

  it("moves a stale omo hook to the current checker before the next write, like senpi, and leaves other hooks alone", async () => {
    // given
    const { run, identity } = await fixture()
    await run("s1", create)
    const { paths } = await identity("s1")
    const hooks = join(paths.repo, ".git", "hooks")
    const current = readFileSync(join(hooks, "pre-commit"), "utf8")
    const checker = memoryHookChecker().script
    writeFileSync(join(hooks, "pre-commit"), current.replace(checker, "/old/install/memory-hook-cli.ts"))
    rmSync(join(hooks, "commit-msg"))

    // when
    await run("s1", { ...create, file_path: "system/second.md" })
    const migrated = readFileSync(join(hooks, "pre-commit"), "utf8")
    const foreign = "#!/bin/sh\nexit 0\n"
    writeFileSync(join(hooks, "pre-commit"), foreign)
    await run("s1", { ...create, file_path: "system/third.md" })

    // then
    expect(current).toContain(checker)
    expect(migrated).toBe(current)
    expect(existsSync(join(hooks, "commit-msg"))).toBe(false)
    expect(readFileSync(join(hooks, "pre-commit"), "utf8")).toBe(foreign)
  })

  it("counts overlapping prompts of a session once each and a repeated message id once", async () => {
    // given
    const { host, turns } = await fixture()
    const prompt = (messageID: string) =>
      host.fire("prompt", { sessionID: "s1", messageID, prompt: { text: "hi" }, delivery: "steer" } as never)

    // when
    await Promise.all([prompt("m1"), prompt("m2"), prompt("m3")])
    await prompt("m3")

    // then
    expect(await turns("s1")).toBe(3)
  })

  it("keeps a user claim only when the quote is the reply to the proposal right before it", async () => {
    // given
    const { host, run, identity } = await fixture()
    const exchange = (reply: string) => [
      { type: "user", id: "u1", text: "what do you suggest?" },
      { type: "assistant", id: "a1", content: [{ type: "text", text: "Shall I remember that builds use bun run build?" }] },
      { type: "user", id: "u2", text: reply },
      { type: "assistant", id: "msg-s1", content: [{ type: "tool", id: "call-x", name: "memory" }] },
    ] as unknown as SessionMessages

    // when
    host.setMessages("s1", exchange("네"))
    await run("s1", { ...create, source: "user", user_quote: "네" })
    const { paths } = await identity("s1")
    const approved = git(paths.repo, "log", "-1", "--format=%B")
    host.setMessages("s1", exchange("maybe later"))
    await run("s1", { ...create, file_path: "system/other.md", source: "user", user_quote: "maybe later" })
    const downgraded = git(paths.repo, "log", "-1", "--format=%B")

    // then
    expect(approved).toContain("Omo-Claim-Source: user")
    expect(approved).toContain("Omo-User-Quote: 네")
    expect(downgraded).toContain("Omo-Claim-Source: agent")
    expect(downgraded).toContain("Omo-Claim-Downgraded: unverified-user-quote")
  })

  it("reads the conversation only for a user claim and downgrades the claim when it cannot", async () => {
    // given
    const host = createFakeServerContext({ directory: work })
    let reads = 0
    Object.assign(host.context.session, {
      context: async () => {
        reads += 1
        throw new Error("context unavailable")
      },
    })
    const { run, identity, warnings } = await fixture({}, host)

    // when
    await run("s1", { ...create, source: "agent" })
    await run("s1", { ...create, file_path: "system/inferred.md" })
    const readsWithoutUserClaim = reads
    await run("s1", { ...create, file_path: "system/user.md", source: "user", user_quote: "네" })

    // then
    const { paths } = await identity("s1")
    const message = git(paths.repo, "log", "-1", "--format=%B")
    expect(readsWithoutUserClaim).toBe(0)
    expect(reads).toBe(1)
    expect(message).toContain("Omo-Claim-Source: agent")
    expect(message).toContain("Omo-Claim-Downgraded: unverified-user-quote")
    expect(warnings).toEqual([new Error("context unavailable")])
  })

  it("stops a call whose conversation read never settles and frees the session queue", async () => {
    // given
    const host = createFakeServerContext({ directory: work })
    Object.assign(host.context.session, { context: () => new Promise(() => {}) })
    const { run } = await fixture({}, host, { callTimeoutMs: 2_000 })

    // when
    const stuck = await run("s1", { ...create, source: "user", user_quote: "네" }).then(() => undefined, (error: unknown) => error)
    const next = await run("s1", { ...create, file_path: "system/next.md" })

    // then
    expect((stuck as Error).message).toStartWith("memory: create did not finish within 2s (stopped while preparing the memory repository).")
    expect(String((next as { content: string }).content)).toStartWith("Memory create committed locally")
  }, 15_000)

  it("refuses a write to a block that changed after this session read it", async () => {
    // given
    const { host, run, identity } = await fixture()
    await run("s1", create)
    const { paths } = await identity("s1")
    const file = join(paths.repo, "system", "build.md")
    const before = readFileSync(file)
    const read = { tool: "read", sessionID: "s1", id: "r1", codemode: false, input: { path: file } }
    await host.fireTool("execute.before", read as never)
    await host.fireTool("execute.after", { ...read, status: "completed", result: { content: "" } } as never)
    writeFileSync(file, readFileSync(file, "utf8").replace("Run bun run build.", "Run make."))
    git(paths.repo, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-am", "outside edit")

    // when
    const failure = await run("s1", { command: "str_replace", reason: "fix", file_path: "system/build.md", old_string: "make", new_string: "bun" })
      .then(() => undefined, (error: unknown) => error)

    // then
    expect(failure).toMatchObject({ _tag: "Tool.Error", metadata: { errorCode: "stale_read" } })
    expect((failure as Error).message).toBe(
      `memory: ${file} changed since your read (expected ${sha256(before)}, now ${sha256(readFileSync(file))}). Re-read it and retry.`,
    )
  })

  it("pins the projection for the session until a compaction, also across a restart", async () => {
    // given
    const host = createFakeServerContext({ directory: work })
    const first = await fixture({}, host)
    await first.run("s1", create)
    const before = await first.system("s1")

    // when
    await first.run("s1", { ...create, file_path: "system/later.md", file_text: "Written later." })
    const pinned = await first.system("s1")
    const restarted = await fixture({}, createFakeServerContext({ directory: work }))
    restarted.host.store.clear()
    for (const [key, value] of host.store) restarted.host.store.set(key, value)
    const afterRestart = await restarted.system("s1")
    const fresh = await first.system("s2")
    host.setMessages("s1", [{ type: "compaction", id: "c1" }] as unknown as SessionMessages)
    const repinned = await first.system("s1")

    // then
    expect(before[0]).toContain("Run bun run build.")
    expect(pinned[0]).toBe(before[0]!)
    expect(afterRestart[0]).toBe(before[0]!)
    expect(fresh[0]).toContain("Written later.")
    expect(repinned[0]).toContain("Written later.")
  })

  it("allows reads of the session's own repo and nothing else", async () => {
    // given
    const { host, run, identity } = await fixture()
    await host.fire("context", { sessionID: "s1", system: [], tools: {} } as never)
    await run("s1", create)
    const { paths } = await identity("s1")
    const file = join(paths.repo, "system", "build.md")
    const start = (tool: string, id: string) =>
      host.fireTool("execute.before", { tool, sessionID: "s1", messageID: "m1", id, codemode: false, input: { path: file } } as never)
    const evaluate = (action: string, resources: string[], id: string, effect = "ask") =>
      host.evaluate({ sessionID: "s1", action, resources, source: { type: "tool", id }, effect } as never)

    // when
    await start("read", "r1")
    await start("write", "w1")
    const results = [
      await evaluate("external_directory", [`${join(paths.repo, "system")}/*`], "r1"),
      await evaluate("read", [file], "r1"),
      await evaluate("read", [join(paths.repo, ".git", "config")], "r1"),
      await evaluate("read", [join(root, "elsewhere.md")], "r1"),
      await evaluate("external_directory", [`${join(paths.repo, "system")}/*`], "w1"),
      await evaluate("read", [file], "r1", "deny"),
    ]

    // then
    expect(results.map((result) => result.effect)).toEqual(["allow", "allow", "ask", "ask", "ask", "deny"])
  })

  // 오너 결정 Q2·Q3·Q4: 바깥 read 결과에 nudge 블록, grant된 노트 읽기는 묻지 않고 허용, 사용자 deny와 루트·.git은 그대로, 세션 삭제 뒤 grant 없음.
  it("nudges an outer read of a child project, allows its granted notes, and drops the grant when the session is deleted", async () => {
    // given
    const { host } = await fixture()
    const child = join(work, "child")
    mkdirSync(child)
    const childRepo = resolveAutoIdentity(child, memoryRoot).paths.repo
    mkdirSync(join(childRepo, "reference"), { recursive: true })
    writeFileSync(join(childRepo, "reference", "deploy.md"), "---\ndescription: how the child deploys\n---\nShip on Fridays.\n")
    git(childRepo, "init", "-q")
    git(childRepo, "add", "-A")
    git(childRepo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "seed")
    const note = join(childRepo, "reference", "deploy.md")
    const touch = { tool: "read", sessionID: "s1", messageID: "m1", id: "t1", codemode: false, input: { path: join(child, "a.ts") } }
    const result = { content: [{ type: "text", text: "file body" }] }

    // when
    await host.fireTool("execute.before", touch as never)
    await host.fireTool("execute.after", { ...touch, status: "completed", result } as never)
    await host.fireTool("execute.before", { tool: "read", sessionID: "s1", messageID: "m2", id: "r1", codemode: false, input: { path: note } } as never)
    const evaluate = async (action: string, resources: string[], effect = "ask") =>
      (await host.evaluate({ sessionID: "s1", action, resources, source: { type: "tool", id: "r1" }, effect } as never)).effect
    const before = [
      await evaluate("external_directory", [`${join(childRepo, "reference")}/*`]),
      await evaluate("read", [note]),
      await evaluate("read", [note], "deny"),
      await evaluate("read", [join(childRepo, ".git", "config")]),
      await evaluate("read", [childRepo]),
      await evaluate("external_directory", [`${childRepo}/*`]),
    ]
    const removed = Promise.withResolvers<void>()
    const remove = host.context.storage.remove.bind(host.context.storage)
    spyOn(host.context.storage, "remove").mockImplementation(async (key) => { await remove(key); if (key === "memory-binding:s1") removed.resolve() })
    host.emit({ type: "session.deleted", data: { sessionID: "s1" } } as never)
    await removed.promise
    const after = await evaluate("read", [note])

    // then
    expect(result.content).toHaveLength(2)
    expect(result.content[1]?.text).toContain(`[Project memory: ${child}]`)
    expect(result.content[1]?.text).toContain("- reference/deploy.md: how the child deploys")
    expect(before).toEqual(["allow", "allow", "deny", "ask", "ask", "ask"])
    expect(after).toBe("ask")
  })

  // 리뷰 6364695502 major: opencode `read`는 디렉터리 목록을 돌려준다. grant는 노트 파일 읽기만 열고 디렉터리 read는 ask로 둔다.
  it("denies a read of a directory inside a granted child project repo and leaves its ask", async () => {
    // given
    const { host } = await fixture()
    const child = join(work, "child")
    mkdirSync(child)
    const childRepo = resolveAutoIdentity(child, memoryRoot).paths.repo
    const reference = join(childRepo, "reference")
    mkdirSync(reference, { recursive: true })
    writeFileSync(join(reference, "deploy.md"), "---\ndescription: how the child deploys\n---\nShip on Fridays.\n")
    git(childRepo, "init", "-q")
    git(childRepo, "add", "-A")
    git(childRepo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "seed")
    const touch = { tool: "read", sessionID: "s1", messageID: "m1", id: "t1", codemode: false, input: { path: join(child, "a.ts") } }
    await host.fireTool("execute.before", touch as never)
    await host.fireTool("execute.after", { ...touch, status: "completed", result: { content: [{ type: "text", text: "file body" }] } } as never)
    const evaluate = async (action: string, resources: string[]) =>
      (await host.evaluate({ sessionID: "s1", action, resources, source: { type: "tool", id: "d1" }, effect: "ask" } as never)).effect

    // when
    const guarded = await host.fireTool("execute.before", { tool: "read", sessionID: "s1", messageID: "m2", id: "d1", codemode: false, input: { path: reference } } as never)
      .then(() => "allowed", (error: unknown) => (error instanceof Error ? error.message : String(error)))
    const results = [await evaluate("external_directory", [`${reference}/*`]), await evaluate("read", [reference])]

    // then
    expect(guarded).toBe(`cross-identity memory access denied: read to ${reference} belongs to another memory identity`)
    expect(results).toEqual(["ask", "ask"])
  })

  it("allows only paths whose real location is inside the repo it saw first, like senpi's project grants", async () => {
    // given
    const { host, run, identity } = await fixture()
    await run("s1", create)
    const { paths } = await identity("s1")
    const outside = join(root, "outside")
    mkdirSync(outside)
    writeFileSync(join(outside, "note.md"), "outside")
    symlinkSync(outside, join(paths.repo, "linked"))
    symlinkSync(join(root, "not-yet"), join(paths.repo, "dangling.md"))
    await host.fireTool("execute.before", { tool: "read", sessionID: "s1", messageID: "m1", id: "r1", codemode: false, input: {} } as never)
    const read = async (path: string) =>
      (await host.evaluate({ sessionID: "s1", action: "read", resources: [path], source: { type: "tool", id: "r1" }, effect: "ask" } as never)).effect

    // when
    const results = [
      await read(join(paths.repo, "system", "build.md")),
      await read(join(paths.repo, "system", "missing.md")),
      await read(join(paths.repo, "system")),
      await read(join(paths.repo, "linked", "note.md")),
      await read(join(paths.repo, "linked", "missing.md")),
      await read(join(paths.repo, "dangling.md")),
      await read(join(paths.repo, "system", "build.md", "missing.md")),
    ]
    const moved = `${paths.repo}.moved`
    renameSync(paths.repo, moved)
    mkdirSync(join(root, "other", "system"), { recursive: true })
    writeFileSync(join(root, "other", "system", "build.md"), "other")
    symlinkSync(join(root, "other"), paths.repo)
    const replaced = await read(join(paths.repo, "system", "build.md"))

    // then
    expect(results).toEqual(["allow", "allow", "allow", "ask", "ask", "ask", "ask"])
    expect(replaced).toBe("ask")
  })

  it("leaves ask when the read call belongs to another session or the Code Mode origin is unclear", async () => {
    // given
    const { host, run, identity } = await fixture()
    await run("s1", create)
    await identity("s2")
    const { paths } = await identity("s1")
    const file = join(paths.repo, "system", "build.md")
    const start = (id: string, tool: string, sessionID: string, messageID: string, codemode: boolean) =>
      host.fireTool("execute.before", { tool, sessionID, messageID, id, codemode, input: {} } as never)
    const evaluate = async (id: string) =>
      (await host.evaluate({ sessionID: "s1", action: "read", resources: [file], source: { type: "tool", id }, effect: "ask" } as never)).effect

    // when
    await start("other", "read", "s2", "m9", false)
    const foreign = await evaluate("other")
    await start("x1", "execute", "s1", "m1", false)
    await start("x1-read", "read", "s1", "m1", true)
    const codemodeRead = await evaluate("x1")
    await start("x2", "execute", "s1", "m1", false)
    const twoExecutes = await evaluate("x1")
    await start("x3", "execute", "s1", "m3", false)
    await start("x3-write", "write", "s1", "m3", true)
    const codemodeWrite = await evaluate("x3")

    // then
    expect([foreign, codemodeRead, twoExecutes, codemodeWrite]).toEqual(["ask", "allow", "ask", "ask"])
  })

  it("refuses the git metadata in any letter case on every platform, like senpi", async () => {
    // given
    const { host, run, identity } = await fixture()
    await run("s1", create)
    const { paths } = await identity("s1")
    await host.fireTool("execute.before", { tool: "read", sessionID: "s1", messageID: "m1", id: "r1", codemode: false, input: {} } as never)

    // when
    const result = await host.evaluate({ sessionID: "s1", action: "read", resources: [join(paths.repo, ".GIT", "config")], source: { type: "tool", id: "r1" }, effect: "ask" } as never)

    // then
    expect(result.effect).toBe("ask")
  })

  it("serializes a session's parallel calls", async () => {
    // given: 찫 호출은 준비 단계(대화 읽기)에서 멈춘다
    const host = createFakeServerContext({ directory: work })
    const held = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const order: string[] = []
    let reads = 0
    Object.assign(host.context.session, {
      context: async () => {
        reads += 1
        order.push(`read ${reads}`)
        if (reads === 1) {
          entered.resolve()
          await held.promise
        }
        return []
      },
    })
    const { run, identity } = await fixture({}, host)
    const user = { source: "user", user_quote: "네" }

    // when: 두 번째 호출을 넣고, 찫 호출이 멈춘 뒤에 풀어 준다
    const first = run("s1", { ...create, file_path: "system/n1.md", ...user }).then((result) => {
      order.push("call 1 done")
      return result
    })
    const second = run("s1", { ...create, file_path: "system/n2.md", ...user })
    await entered.promise
    held.resolve()
    const results = await Promise.all([first, second])

    // then: 두 번째 호출은 찫 호출이 끝난 뒤에야 준비를 시작한다
    const { paths } = await identity("s1")
    expect(order).toEqual(["read 1", "call 1 done", "read 2"])
    expect(results.every((result) => String((result as { content: string }).content).startsWith("Memory create committed locally"))).toBe(true)
    expect(git(paths.repo, "log", "--format=%s").trim().split("\n")).toHaveLength(3)
  })

  it("/agreements adds, acknowledges and drops the person's agreements as human-command commits", async () => {
    // given: needs-human이 된 자동 항목 하나
    // 이 테스트는 agreements 알림만 본다. memory 쓰기 알림은 끈다.
    const { run, identity, notices, command } = await fixture({ write_notice: { enabled: false } })
    await run("s1", create)
    const { paths } = await identity("s1")
    seedLedger(paths.repo, [flagged])

    // when
    await command("s1", "add --project Ask before deleting a branch.")
    const id = /^([0-9a-f]{10}) {2}\[project\]/m.exec(notices.at(-1)!.message)![1]!
    await command("s1", `ack ${flagged.id}`)
    const acked = notices.at(-1)!.message
    await command("s1", `drop ${id}`)
    const unknown = await Promise.resolve(command("s1", `drop ${id}`)).catch((error: Error) => error.message)
    const usage = await Promise.resolve(command("s1", "remove x")).catch((error: Error) => error.message)
    await command("s1", "")

    // then: senpi commands/agreements.ts의 목록 형식(needs-human 먼저)과 커밋 트레일러
    expect(notices[0]!.message).toContain(
      `\n${flagged.id}  [global] [agent] broken x3  NEEDS-HUMAN\n  Never push to main.\n  since 2026-12-01, last 2026-12-14\n${id}  [project] [human] broken x0\n  Ask before deleting a branch.\n  since 1970-01-01, last never`,
    )
    expect(acked).toContain(`\n${flagged.id}  [global] [agent] broken x0\n`)
    expect(unknown).toBe(`no agreement has id ${id}`)
    expect(usage).toBe("usage: /agreements [list] | add [--project] <agreement> | ack <id> | drop <id>")
    expect(notices.at(-1)!.message).toBe(`${flagged.id}  [global] [agent] broken x0\n  Never push to main.\n  since 2026-12-01, last 2026-12-14`)
    const log = git(paths.repo, "log", "-3", "--format=%s%n%b---")
    expect(log).toContain(`drop agreement ${id}`)
    expect(log).toContain(`ack agreement ${flagged.id}`)
    expect(log).toContain("Omo-Writer: human-command")
    expect(log).toContain("Omo-Session: s1")
  })

  it("/agreements refuses a session without a memory repository", async () => {
    // given
    const { command } = await fixture()

    // when
    const refused = await Promise.resolve(command("s1", "list")).catch((error: Error) => error.message)

    // then
    expect(refused).toBe("memory repository is not initialized yet; run /memfs init first")
  })

  it("announces a newly needs-human agreement once, next to the prompt it was read on", async () => {
    // given: 원장에 needs-human 항목 하나가 커밋되어 있다
    // 이 테스트는 agreements 알림만 본다. memory 쓰기 알림은 끈다.
    const { host, run, identity, notices } = await fixture({ write_notice: { enabled: false } })
    await run("s1", create)
    const { paths } = await identity("s1")
    seedLedger(paths.repo, [flagged])
    const prompt = (messageID: string) => ({ sessionID: "s1", messageID, prompt: { text: "hi" }, metadata: undefined as Record<string, unknown> | undefined })

    // when: 두 번의 사용자 프롬프트와, 표시된 메시지를 담은 요청
    const first = prompt("m1")
    await host.fire("prompt", first as never)
    const second = prompt("m2")
    await host.fire("prompt", second as never)
    const request = {
      sessionID: "s1", system: [], tools: {},
      messages: [
        { role: "user", content: [{ type: "text", text: "hi" }], metadata: first.metadata },
        { role: "assistant", content: [{ type: "text", text: "ok" }] },
        { role: "user", content: [{ type: "text", text: "hi" }], metadata: second.metadata },
      ],
    }
    await host.fire("context", request as never)

    // then: senpi prompt-notice.ts의 줄 하나가 첫 프롬프트 바로 뒤에만 있다
    const notice = '<memory_notice>\n- Agreement NEEDS-HUMAN (broken x3): "Never push to main." Do not break it again this session; if the task needs it, stop and ask your person.\n</memory_notice>'
    expect(first.metadata).toEqual({ [MEMORY_NOTICE_MARK]: notice })
    expect(second.metadata).toBeUndefined()
    expect(request.messages.map((message) => message.content[0]!.text)).toEqual(["hi", notice, "ok", "hi"])
    // 사람에게는 senpi agreement-notice.ts의 내용을 TUI 경고 알림으로 한 번 보인다(오너 결정 D3)
    expect(notices).toEqual([{
      sessionID: "s1",
      message: '"Never push to main." was broken 3 times.\n/agreements ack 0123456789 resets it; /agreements drop 0123456789 removes it.\n0123456789 · learned by the agent',
    }])
  })
})

// omo는 memory 설정과 상관없이 `/search`에 세션 폴더를 넘긴다(omo wiring-static.ts:270,335, commands/search.ts:63-80).
it("with memory disabled /search still reads the opencode sessions", async () => {
  const host = createFakeServerContext({ directory: work })
  host.setSession("ses_old", { id: "ses_old", title: "old", time: { created: 1, updated: 1 } } as never)
  host.setMessages("ses_old", [{ id: "msg_old", type: "user", text: "how do I run the linter before committing", time: { created: 1 } }] as never)
  const { notices } = await fixture({ enabled: false }, host)
  const search = host.commands().find((candidate) => candidate.name === "search")
  if (!search) throw new Error("/search not registered")
  await search.execute({ sessionID: "ses_now", prompt: { text: "linter" } } as never)
  expect(notices.at(-1)?.message).toContain("session ses_old")
  expect(notices.at(-1)?.message).toContain("entry msg_old")
})

// omo wiring.ts:69-90처럼 컴파일한 memory 블록을 repo의 .git 안에 저장한다. 다시 시작한 프로세스가 같은 revision을 다시 컴파일하지 않는다.
it("the projection stores the compiled memory block for the next process", async () => {
  const { run, system, identity, stop } = await fixture()
  await run("s1", { command: "create", reason: "seed", file_path: "system/notes.md", description: "Notes", file_text: "remember this", source: "agent" })
  expect((await system("s1")).join("\n")).toContain("remember this")
  await stop()
  const { paths } = await identity("s1")
  expect(readdirSync(join(paths.repo, ".git")).filter((name) => name.startsWith("omo-memory-block-")).length).toBeGreaterThan(0)
})
