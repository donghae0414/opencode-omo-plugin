import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scanOpencode } from "../../skills/coding-agent-sessions/scripts/src/sources/opencode.ts"

const temps: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "shell-skill-scripts-"))
  temps.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// 실측(opencode 2.5.1): `opencode debug paths db`는 exit 0과 DB 경로 한 줄을 낸다(XDG_DATA_HOME·OPENCODE_DB를 반영한다).
// `opencode db path`는 `Unexpected positional argument: "path"`와 exit 1이다.
test("coding-agent-sessions는 opencode debug paths db가 알려 준 DB에서 세션을 읽는다", async () => {
  const dir = tempDir()
  const dbFile = join(dir, "xdg", "opencode", "opencode.db")
  mkdirSync(join(dir, "xdg", "opencode"), { recursive: true })
  const db = new Database(dbFile)
  db.run(
    "create table session_v2 (id text, title text, directory text, time_created integer, time_updated integer, cost real, tokens_input integer, tokens_output integer, tokens_reasoning integer, tokens_cache_read integer, tokens_cache_write integer, model text, parent_id text, agent text, time_archived integer)",
  )
  db.run(
    "insert into session_v2 values ('ses_other', 'other folder', '/work/other', 1000, 2000, 0, 0, 0, 0, 0, 0, null, null, 'build', null)",
  )
  db.close()

  const sessions = await scanOpencode({
    env: { home: join(dir, "home"), get: () => undefined },
    exec: async (argv) => {
      if (argv.slice(1).join(" ") === "debug paths db") return { code: 0, stdout: `${dbFile}\n` }
      return { code: 1, stdout: "" }
    },
    roots: [],
    workers: 1,
  })

  expect(sessions.map((s) => [s.id, s.cwd])).toEqual([["ses_other", "/work/other"]])
})

test("lsp-setup detect-lsp는 opencode.json과 주석·끝 쉼표가 있는 opencode.jsonc의 lsp 키를 읽는다", async () => {
  const dir = tempDir()
  mkdirSync(join(dir, ".opencode"))
  writeFileSync(join(dir, "a.ts"), "export const x = 1\n")
  writeFileSync(join(dir, "opencode.json"), JSON.stringify({ lsp: { typescript: { command: ["x"] } } }))
  writeFileSync(
    join(dir, ".opencode", "opencode.jsonc"),
    '{\n  // project LSP\n  "lsp": {\n    /* builtin id */\n    "typescript": { "command": ["x"], },\n  },\n}\n',
  )

  const proc = Bun.spawn(["bun", join(import.meta.dir, "../../skills/lsp-setup/scripts/detect-lsp.ts"), dir, "--json"], {
    stdout: "pipe",
  })
  const report = JSON.parse(await new Response(proc.stdout).text()) as {
    configState: { path: string; serverIds: string[] }[]
    results: { server: { serverId: string }; configuredIn: string[] }[]
  }
  expect(await proc.exited).toBe(0)

  const configured = report.configState.filter((state) => state.serverIds.length > 0)
  expect(configured.map((state) => [state.path, state.serverIds])).toEqual([
    ["opencode.json", ["typescript"]],
    [".opencode/opencode.jsonc", ["typescript"]],
  ])
  expect(report.results.find((r) => r.server.serverId === "typescript")?.configuredIn).toEqual([
    "opencode.json",
    ".opencode/opencode.jsonc",
  ])
})
