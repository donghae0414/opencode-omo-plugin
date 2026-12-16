// omo 원본 omo-senpi `components/memory/palace/command.test.ts:60-136`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: opencode 명령 실행과 서버 로그를 검사한다. TUI 연결 여부는 판단하지 않는다.
import { describe, expect, test } from "bun:test"
import { SessionID } from "@opencode/schema/session-id"
import { readdir, readFile, rename } from "node:fs/promises"
import { join } from "node:path"
import type { Notice } from "../../../src/goal/notice"
import { registerMemoryCommands } from "../../../src/memory/commands/register"
import type { MemoryCommandDeps } from "../../../src/memory/commands/shared"
import { createMemorySessions } from "../../../src/memory/sessions"
import { readSettings } from "../../../src/options"
import { createFakeServerContext } from "../../helpers/fake-context"
import { createPalaceFixture } from "./palace.test-support"

const NOW = Date.parse("2026-08-09T12:00:00.123Z")

async function fixture(options: {
  readonly bound?: boolean
  readonly remote?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly open?: () => Promise<{ readonly code: number }>
} = {}) {
  const memory = await createPalaceFixture()
  const host = createFakeServerContext({ directory: memory.root })
  const notices: Notice[] = []
  const logs: string[] = []
  const opens: (readonly string[])[] = []
  const settings = readSettings({ memory: { agent: memory.identity, people: { enabled: false } } }, (problem) => {
    throw new Error(problem)
  }).memory
  const sessions = createMemorySessions({
    storage: host.context.storage, settings, directory: memory.root, memoryRoot: memory.root,
    now: () => NOW, log: () => {}, oneShot: async () => false,
  })
  const sessionID = SessionID.make("ses_palace")
  let viewers = memory.paths.viewers
  if (options.bound !== false) {
    const bound = await sessions.get(sessionID)
    if (bound === undefined) throw new Error("could not bind the test session")
    await rename(memory.paths.root, bound.paths.root)
    viewers = bound.paths.viewers
  }
  const open = options.open
  const deps: MemoryCommandDeps = {
    sessions: options.bound === false ? { get: async () => undefined } : sessions,
    settings, session: host.context.session, bustPromptCache: () => {}, now: () => NOW,
    notify: async (_sessionID, notice) => void notices.push(notice),
    log: (message) => void logs.push(message),
    palace: {
      env: options.remote ?? {},
      platform: options.platform ?? "darwin",
      ...(open === undefined ? {} : { exec: async (command, args) => {
        opens.push([command, ...args])
        return open()
      } }),
    },
  }
  await registerMemoryCommands(host.context.command, deps)
  const command = host.commands().find((entry) => entry.name === "palace")
  if (command === undefined) throw new Error("/palace is not registered")
  return {
    command, host, notices, logs, opens, viewers,
    path: join(viewers, "palace-2026-08-09T12-00-00-123Z.html"),
    run: () => command.execute({ sessionID, prompt: { text: "" }, delivery: "steer" }),
  }
}

const success = async () => ({ code: 0 })

describe("/palace command", () => {
  test.each([
    { platform: "darwin", opener: ["open"] },
    { platform: "linux", opener: ["xdg-open"] },
    { platform: "win32", opener: ["start", ""] },
  ] as const)("opens and logs the bound identity viewer without a notice on $platform", async ({ platform, opener }) => {
    const task = await fixture({ platform, open: success })

    await task.run()

    expect(task.command.description).toBe("Generate the memory palace HTML viewer for the bound identity.")
    expect(task.logs).toEqual([`/palace: ${task.path}`])
    expect(task.opens).toEqual([[...opener, task.path]])
    expect(task.notices).toEqual([])
    expect(task.host.prompts).toEqual([])
    const html = await readFile(task.path, "utf8")
    expect(html).toContain("fixture persona body")
    expect(html).not.toContain('id="panel-people"')
  }, 30_000)

  test.each([
    { failure: "non-zero exit", open: async () => ({ code: 1 }) },
    { failure: "spawn error", open: async () => { throw new Error("opener unavailable") } },
  ])("notifies and logs the path when the opener reports a $failure", async ({ open }) => {
    const task = await fixture({ open })

    await task.run()

    expect(task.logs).toEqual([`/palace: ${task.path}`])
    expect(task.notices).toEqual([{ title: "/palace", variant: "info", message: task.path }])
  }, 30_000)

  test.each(["TMUX", "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT"])("notifies without opening when %s is set on the server", async (key) => {
    const task = await fixture({ remote: { [key]: "remote" }, open: success })

    await task.run()

    expect(task.logs).toEqual([`/palace: ${task.path}`])
    expect(task.notices).toEqual([{ title: "/palace", variant: "info", message: task.path }])
    expect(task.opens).toEqual([])
  }, 30_000)

  test("notifies and logs the path when no opener is available", async () => {
    const task = await fixture()

    await task.run()

    expect(task.logs).toEqual([`/palace: ${task.path}`])
    expect(task.notices).toEqual([{ title: "/palace", variant: "info", message: task.path }])
  }, 30_000)

  test("warns without writing a viewer when the invoking session has no binding", async () => {
    const task = await fixture({ bound: false, open: success })

    await task.run()

    expect(task.notices).toEqual([{
      title: "/palace", variant: "warning", message: "memory is not bound in this session, so /palace has nothing to render",
    }])
    expect(task.logs).toEqual([])
    expect(task.opens).toEqual([])
    expect(await readdir(task.viewers)).toEqual([])
  }, 30_000)
})
