import { onTestFinished } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { Notice } from "../../../src/goal/notice.ts"
import { registerMemory } from "../../../src/memory/register.ts"
import { readSettings } from "../../../src/options.ts"
import { createFakeServerContext } from "../../helpers/fake-context.ts"

export const NOW = Date.parse("2026-08-16T12:00:00.000Z")
export const PERSONA = "---\ndescription: Persona\n---\nseeded persona\n"
export const SESSION = "memory-command-session"

export function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "memory-command-")))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return root
}

export function writeRepo(dir: string, path: string, content: string): string {
  const fullPath = join(dir, path)
  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content)
  return fullPath
}

export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`)
  return result.stdout.trim()
}

export async function fixture(options: Readonly<Record<string, unknown>> = {}) {
  const root = tempRoot()
  const memoryRoot = join(root, "memory")
  const work = join(root, "work")
  mkdirSync(work)
  const host = createFakeServerContext({ directory: work })
  async function register(config: Readonly<Record<string, unknown>>) {
    const notices: Notice[] = []
    const settings = readSettings({ memory: config }, (problem) => {
      throw new Error(String(problem))
    }).memory
    const registered = await registerMemory(host.context, settings, {
      warn: (error) => { throw error },
      log: () => {},
      notify: async (_sessionID, notice) => void notices.push(notice),
      memoryRoot,
      now: () => NOW,
    })
    async function command(name: string, text = ""): Promise<Notice> {
      const found = host.commands().filter((candidate) => candidate.name === name).at(-1)
      if (found === undefined) throw new Error(`/${name} is not registered`)
      notices.length = 0
      await found.execute({ sessionID: SESSION, prompt: { text }, delivery: "steer" } as never)
      const notice = notices.at(-1)
      if (notice === undefined) throw new Error(`/${name} ${text} did not notify`)
      return notice
    }
    return { command, sessions: registered.sessions }
  }
  const original = await register({ agent: "test-memory", ...options })
  const bound = await original.sessions.get(SESSION)
  if (bound === undefined) throw new Error("fixture session did not bind")
  const { paths, identity } = bound
  async function seedRepo(files: Readonly<Record<string, string>> = { "system/persona.md": PERSONA }) {
    await original.command("memfs", "init")
    for (const [path, content] of Object.entries(files)) writeRepo(paths.repo, path, content)
    if (Object.keys(files).length === 0) return
    git(paths.repo, "add", "--all")
    git(paths.repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--no-verify", "-m", "Seed command fixture")
  }
  return { ...original, register, paths, identity, seedRepo }
}
