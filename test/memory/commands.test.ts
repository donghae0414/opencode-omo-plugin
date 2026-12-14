import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import { readSettings } from "../../src/options.ts"
import { registerMemory } from "../../src/memory/register.ts"
import { MEMORY_NOTICE_MARK } from "../../src/memory/notice.ts"
import { REMEMBER_INSTRUCTION } from "../../src/memory/commands/turns.ts"

// 명령 입력(`{ sessionID, prompt: { text }, delivery }`)과 prompt 훅 입력의 모양은 실제 opencode serve에서 관찰한 것이다(#19 QA, 이 PR의 E2E 기록).
let root = ""
let work = ""
let memoryRoot = ""

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "memory-commands-")))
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

const create = { command: "create", reason: "remember the build command", file_path: "system/build.md", description: "Build commands", file_text: "Run bun run build." }

async function fixture(options: Record<string, unknown> = {}) {
  const host = createFakeServerContext({ directory: work })
  const notices: Array<{ readonly title: string; readonly variant: string; readonly message: string }> = []
  const clock = { now: 1_000 }
  const registered = await registerMemory(host.context, readSettings({ memory: options }, () => {}).memory, {
    warn: (error) => {
      throw error
    },
    log: () => {},
    notify: async (_sessionID, notice) => void notices.push(notice),
    memoryRoot,
    now: () => clock.now,
  })
  const tool = host.tools().find((candidate) => candidate.name === "memory")!
  let call = 0
  const run = (sessionID: string, input: Record<string, unknown>) =>
    tool.execute(input as never, { sessionID, messageID: `msg-${sessionID}`, id: `call-${++call}`, signal: new AbortController().signal } as never)
  const command = async (name: string, sessionID: string, text = "") => {
    const found = host.commands().find((candidate) => candidate.name === name)
    if (!found) throw new Error(`/${name} not registered`)
    await found.execute({ sessionID, prompt: { text }, delivery: "steer" } as never)
    return notices.at(-1)
  }
  const failure = (name: string, sessionID: string, text = "") =>
    command(name, sessionID, text).then(
      () => {
        throw new Error(`/${name} ${text} did not fail`)
      },
      (error: Error) => error.message,
    )
  const system = async (sessionID: string) => {
    const event = { sessionID, system: [] as Array<{ type: "text"; text: string }>, tools: { memory: { description: "", input: {} } } }
    await host.fire("context", event as never)
    return event.system[0]?.text ?? ""
  }
  let message = 0
  const prompt = async (sessionID: string) => {
    const event = { sessionID, messageID: `m${++message}`, prompt: { text: "hi" }, delivery: "steer", metadata: undefined as Record<string, unknown> | undefined }
    await host.fire("prompt", event as never)
    return event.metadata?.[MEMORY_NOTICE_MARK] as string | undefined
  }
  const paths = async (sessionID: string) => (await registered.sessions.get(sessionID))!.paths
  return { host, notices, clock, run, command, failure, system, prompt, paths, turns: registered.sessions.userTurns }
}

describe("memory commands", () => {
  it("/memfs init, backup, restore and reset keep senpi's noninteractive rules", async () => {
    // given
    const { command, failure, paths, run } = await fixture()

    // when
    const init = await command("memfs", "s1", "init")
    const { repo, root: identityRoot } = await paths("s1")
    await run("s1", create)
    const backup = await command("memfs", "s1", "backup")
    const backupName = readdirSync(identityRoot).find((entry) => entry.startsWith("memory-backup-"))!
    rmSync(join(repo, "system/build.md"))
    const unnamed = await failure("memfs", "s1", "restore")
    const restored = await command("memfs", "s1", `restore ${backupName}`)
    const restoredFile = existsSync(join(repo, "system/build.md"))
    const unforced = await failure("memfs", "s1", "reset")
    const reset = await command("memfs", "s1", "reset --force")

    // then
    expect(init?.message).toMatch(new RegExp(`^initialized memory repository at ${repo} \\(HEAD [0-9a-f]{8}\\)$`))
    expect(backup?.message).toBe(`backup written to ${join(identityRoot, backupName)}`)
    expect(unnamed).toBe(`specify a backup name: /memfs restore <name>; available: ${backupName}`)
    expect(restored?.message).toMatch(new RegExp(`^restored ${backupName} into ${repo}; safety backup at ${identityRoot}/memory-backup-`))
    expect(restoredFile).toBe(true)
    expect(unforced).toBe("reset requires --force in a noninteractive session (no confirmation UI available): /memfs reset --force")
    expect(reset?.message).toMatch(/^reset complete; backup at .*; new HEAD [0-9a-f]{8}$/)
    expect(existsSync(join(repo, "system/build.md"))).toBe(false)
  })

  it("/memfs status, diff and tokens warn on a dirty tree", async () => {
    // given
    const { command, paths, run } = await fixture()
    await run("s1", create)
    const { repo } = await paths("s1")
    writeFileSync(join(repo, "system/build.md"), "---\ndescription: Build commands\n---\nRun make.\n")

    // when
    const status = await command("memfs", "s1", "status")
    const diff = await command("memfs", "s1", "diff")
    const tokens = await command("memfs", "s1", "tokens")

    // then
    expect(status?.variant).toBe("warning")
    expect(status?.message).toContain("Working tree: dirty - 1 entry")
    expect(status?.message).toContain("Mirror: not configured")
    expect(diff?.variant).toBe("warning")
    expect(diff?.message).toContain("+Run make.")
    expect(tokens?.message).toContain("# System prompt token estimate (bytes/4): ")
    expect(tokens?.message).toContain("system/build.md")
  })

  it("/memory shows the committed tree, adopts an outside edit and points to /memory-init", async () => {
    // given
    const { command, failure, paths, run } = await fixture()
    const missing = await failure("memory", "s1")
    await run("s1", create)
    const { repo } = await paths("s1")
    writeFileSync(join(repo, "reference/outside.md"), "---\ndescription: Outside note\n---\nWritten by hand.\n")

    // when
    const view = await command("memory", "s1")
    const adopted = await command("memory", "s1", "adopt")
    const clean = await command("memory", "s1", "adopt")
    const unknown = await failure("memory", "s1", "list")

    // then
    expect(missing).toContain("; run /memfs init or /memory-init to create one")
    expect(view?.message).toContain("### system/build.md - Build commands\n\nRun bun run build.")
    expect(view?.message).toContain("## Uncommitted changes\n?? reference/")
    expect(adopted?.message).toMatch(/^adopted the external edit as [0-9a-f]{8}:\n- reference\/outside.md$/)
    expect(git(repo, "log", "-1", "--format=%B")).toContain("Omo-Writer: external")
    expect(clean?.message).toBe("memory repository is clean; nothing to adopt")
    expect(unknown).toBe('unknown /memory subcommand "list"; use /memory, /memory adopt, /memory doctor, or /memory unlock <lock path>')
  })

  it("/memory-repository and /memfs sync push only on request to a local bare mirror", async () => {
    // given
    const { command, failure, paths, run } = await fixture()
    await run("s1", create)
    const { repo } = await paths("s1")
    const bare = join(root, "mirror.git")
    git(root, "init", "--bare", "--quiet", "--initial-branch=main", bare)

    // when
    const unset = await command("memory-repository", "s1", "status")
    const set = await command("memory-repository", "s1", `set file://${bare}`)
    await run("s1", { ...create, file_path: "system/later.md", file_text: "Written later." })
    const ahead = await command("memory-repository", "s1", "status")
    const synced = await command("memfs", "s1", "sync")
    const pushed = await command("memory-repository", "s1", "push")
    await command("memory-repository", "s1", "unset")
    const noMirror = await failure("memfs", "s1", "sync")

    // then
    expect(unset?.message).toBe("no memory repository configured; set one with /memory-repository set <url>")
    expect(set?.message).toBe(`memory repository set to file://${bare}; initial push succeeded`)
    expect(ahead?.message).toContain("Commits ahead of mirror: 1")
    expect(synced?.message).toBe(`pushed main to file://${bare}`)
    expect(pushed?.message).toBe(`pushed main to file://${bare}`)
    expect(git(bare, "rev-parse", "main")).toBe(git(repo, "rev-parse", "HEAD"))
    expect(noMirror).toBe("no memory repository mirror configured; set one with /memory-repository set <url>")
  })

  it("/remember and /memory-init send a queued user turn that is not counted as a user turn", async () => {
    // given
    const { host, command, failure, paths, turns } = await fixture()

    // when
    const init = await command("memory-init", "s1")
    const again = await failure("memory-init", "s1")
    const remember = await command("remember", "s1", "Use bun, not npm.")
    for (const sent of host.prompts) await host.fire("prompt", { ...sent, messageID: "queued" } as never)

    // then
    const { repo } = await paths("s1")
    expect(init?.message).toBe(`initialized memory repository at ${repo}; initialization turn sent`)
    expect(again).toMatch(/^memory already initialized for .* \(HEAD [0-9a-f]{8}\); use \/memory to view or \/doctor to audit$/)
    expect(remember?.message).toMatch(/^memory request sent for /)
    expect(host.prompts.map((sent) => [sent.delivery, sent.metadata, sent.text.split("\n")[0]])).toEqual([
      ["queue", { source: "memory-command" }, "[MEMORY INITIALIZATION]"],
      ["queue", { source: "memory-command" }, REMEMBER_INSTRUCTION],
    ])
    expect(host.prompts[0]!.text).toContain("The user invoked /memory-init.")
    expect(await turns("s1")).toBe(0)
  })

  it("/recompile makes the next request compile from HEAD", async () => {
    // given
    const { command, run, system } = await fixture()
    await run("s1", create)
    const pinned = await system("s1")
    await run("s1", { ...create, file_path: "system/later.md", file_text: "Written later." })

    // when
    const before = await system("s1")
    const recompile = await command("recompile", "s1")
    const after = await system("s1")

    // then
    expect(before).toBe(pinned)
    expect(recompile?.message).toMatch(/the next agent run recompiles from HEAD \(the current run keeps its prompt\)$/)
    expect(after).toContain("Written later.")
  })

  it("/facts shows an empty pipeline and /facts retry has nothing to clear", async () => {
    // given
    const { command, run } = await fixture()
    await run("s1", create)

    // when
    const view = await command("facts", "s1")
    const retry = await command("facts", "s1", "retry")

    // then
    expect(view?.message).toMatch(/^# Facts pipeline: .*\n\nqueued: 0 pending\nno failing batches$/)
    expect(retry?.message).toBe("no failure records to clear for the facts ledger; nothing was retried")
  })

  it("/doctor reports the checks of the features this plugin has and fails without a repository", async () => {
    // given
    const { command, failure, run } = await fixture()
    const missing = await failure("doctor", "s1")
    await run("s1", create)

    // when
    const report = await command("doctor", "s1")
    const json = JSON.parse((await command("doctor", "s1", "--json"))!.message) as Record<string, unknown>
    const fix = await failure("doctor", "s1", "--fix")

    // then
    expect(missing).toContain("[fail] repository: missing at ")
    expect(report?.message.split("\n").map((line) => /^\[(\w+)\] ([\w:-]+):/.exec(line)?.slice(1, 3).join(" ")).filter(Boolean)).toEqual([
      "ok repository",
      "ok repository-integrity",
      "ok frontmatter",
      "ok persona",
      "ok soul-seed",
      "ok locks",
      "ok tokens",
      "ok projection",
      "ok audit",
      "info skills",
    ])
    expect(Object.keys(json)).toEqual(["identity", "level", "checks", "audit", "skills", "receipts", "quarantinedRuns", "runtimeSize"])
    expect([json["receipts"], json["quarantinedRuns"], json["runtimeSize"]]).toEqual([null, [], null])
    expect(fix).toBe("unknown flag --fix")
  })
})

describe("memory notice lines", () => {
  it("announces a change another session made after the pin, once", async () => {
    // given
    const { prompt, run } = await fixture()
    await run("s1", create)
    expect(await prompt("s1")).toBeUndefined()

    // when
    await run("s2", { ...create, file_path: "system/other.md", file_text: "From another session." })
    await run("s1", { ...create, file_path: "system/own.md", file_text: "From this session." })
    const announced = await prompt("s1")
    const repeated = await prompt("s1")

    // then: senpi projection-pin.ts renderProjectedChangesLine, 이 세션의 커밋은 빠진다
    expect(announced).toMatch(
      /^<memory_notice>\n- Memory changed after this session's prompt was pinned to [0-9a-f]{7}: added system\/other\.md\. The prompt keeps the pinned copy; read a file when it matters now\.\n<\/memory_notice>$/,
    )
    expect(repeated).toBeUndefined()
  })

  it("announces memory that expired after the pin, once", async () => {
    // given
    const { clock, prompt, run, paths } = await fixture()
    await run("s1", create)
    const { repo } = await paths("s1")
    writeFileSync(join(repo, "system/outage.md"), "---\ndescription: Outage\nexpires: 1970-01-01T00:00:05Z\n---\nprovider X is down\n")
    git(repo, "add", "system/outage.md")
    git(repo, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "outage")
    clock.now = 2_000
    await prompt("s1")

    // when
    clock.now = 6_000
    const expired = await prompt("s1")
    const repeated = await prompt("s1")

    // then: senpi projection-expiry.ts renderExpiredLine
    expect(expired).toBe("<memory_notice>\n- Expired since this prompt was pinned (no longer true): system/outage.md.\n</memory_notice>")
    expect(repeated).toBeUndefined()
  })

  it("nudges after every_user_turns turns without a save and stops after a save", async () => {
    // given
    const { prompt, run } = await fixture({ nudge: { every_user_turns: 2 } })
    await run("s1", create)

    // when
    const first = await prompt("s1")
    const second = await prompt("s1")
    await run("s1", { ...create, file_path: "system/saved.md", file_text: "Saved now." })
    const afterSave = await prompt("s1")

    // then: senpi prompt-notice.ts의 nudge 줄
    expect(first).toBeUndefined()
    expect(second).toBe("<memory_notice>\n- 2 user turns since your last memory save. Save durable facts now, or decide nothing qualifies.\n</memory_notice>")
    expect(afterSave).toBeUndefined()
  })
})
