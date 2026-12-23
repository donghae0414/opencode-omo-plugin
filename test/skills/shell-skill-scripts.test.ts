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

// 스킬 트리의 진입점을 실행한다. 그래서 import 그래프에서 파일이 빠지면(예: `scripts/vendor/surface/mcp.ts`) 테스트가 실패한다.
// 실측: `bun scripts/cli.ts --help`는 exit 0과 `coding-agent-sessions 2.0.0:` 줄을 낸다. `mcp.ts`가 없으면
// `Cannot find module './mcp.ts'`와 exit 1이다. lsp-setup의 `detect-lsp.ts`는 아래의 detectLsp()가 실행한다.
test("coding-agent-sessions scripts/cli.ts는 스킬 트리에서 --help로 실행된다", async () => {
  const proc = Bun.spawn(["bun", join(import.meta.dir, "../../skills/coding-agent-sessions/scripts/cli.ts"), "--help"], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])

  expect({ code: await proc.exited, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toStartWith("coding-agent-sessions 2.0.0:")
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

// 실측(opencode 2.5.1): `OPENCODE_DB=:memory: opencode debug paths db`는 exit 0과 `:memory:\n`을 낸다.
// `opencode session list --format json`은 id, title, updated, created, projectId, directory를 가진 배열을 낸다.
test("coding-agent-sessions는 DB가 :memory:이면 기본 DB 파일을 읽지 않고 opencode session list로 넘어간다", async () => {
  const dir = tempDir()
  const home = join(dir, "home")
  mkdirSync(join(home, ".local", "share", "opencode"), { recursive: true })
  const db = new Database(join(home, ".local", "share", "opencode", "opencode.db"))
  db.run(
    "create table session_v2 (id text, title text, directory text, time_created integer, time_updated integer, cost real, tokens_input integer, tokens_output integer, tokens_reasoning integer, tokens_cache_read integer, tokens_cache_write integer, model text, parent_id text, agent text, time_archived integer)",
  )
  db.run(
    "insert into session_v2 values ('ses_default_db', 'unused db', '/work/default', 1000, 2000, 0, 0, 0, 0, 0, 0, null, null, 'build', null)",
  )
  db.close()
  const listed = [
    { id: "ses_cli", title: "from cli", updated: 2000, created: 1000, projectId: "p", directory: "/work/cli" },
  ]

  const sessions = await scanOpencode({
    env: { home, get: () => undefined },
    exec: async (argv) => {
      const args = argv.slice(1).join(" ")
      if (args === "debug paths db") return { code: 0, stdout: ":memory:\n" }
      if (args.startsWith("session list ")) return { code: 0, stdout: JSON.stringify(listed) }
      return { code: 1, stdout: "" }
    },
    roots: [],
    workers: 1,
  })

  expect(sessions.map((s) => [s.id, s.cwd])).toEqual([["ses_cli", "/work/cli"]])
})

async function detectLsp(dir: string): Promise<{
  configState: { path: string; serverIds: string[] }[]
  results: { server: { serverId: string }; configuredIn: string[] }[]
}> {
  const proc = Bun.spawn(["bun", join(import.meta.dir, "../../skills/lsp-setup/scripts/detect-lsp.ts"), dir, "--json"], {
    stdout: "pipe",
  })
  const report = JSON.parse(await new Response(proc.stdout).text())
  expect(await proc.exited).toBe(0)
  return report
}

test("lsp-setup detect-lsp는 프로젝트 opencode 설정 파일 4개의 lsp 키를 주석·끝 쉼표와 함께 읽는다", async () => {
  const dir = tempDir()
  mkdirSync(join(dir, ".opencode"))
  writeFileSync(join(dir, "a.ts"), "export const x = 1\n")
  const jsonc = '{\n  // project LSP\n  "lsp": {\n    /* builtin id */\n    "typescript": { "command": ["x"], },\n  },\n}\n'
  writeFileSync(join(dir, "opencode.json"), JSON.stringify({ lsp: { typescript: { command: ["x"] } } }))
  writeFileSync(join(dir, "opencode.jsonc"), jsonc)
  writeFileSync(join(dir, ".opencode", "opencode.json"), JSON.stringify({ lsp: { typescript: { command: ["x"] } } }))
  writeFileSync(join(dir, ".opencode", "opencode.jsonc"), jsonc)

  const report = await detectLsp(dir)

  const files = ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"]
  const configured = report.configState.filter((state) => state.serverIds.length > 0)
  expect(configured.map((state) => [state.path, state.serverIds])).toEqual(files.map((file) => [file, ["typescript"]]))
  expect(report.results.find((r) => r.server.serverId === "typescript")?.configuredIn).toEqual(files)
})

// src/lsp/config-loader.ts의 loadJsonc()처럼 문법 오류는 버리고 jsonc-parser가 복구한 값을 쓴다.
test("lsp-setup detect-lsp는 문법 오류가 있는 opencode.jsonc에서도 복구한 lsp 키를 읽는다", async () => {
  const dir = tempDir()
  writeFileSync(join(dir, "a.ts"), "export const x = 1\n")
  writeFileSync(join(dir, "opencode.jsonc"), '{\n  "lsp": { "typescript": {} },\n  "model": oops\n')

  const report = await detectLsp(dir)

  expect(report.configState.find((state) => state.path === "opencode.jsonc")?.serverIds).toEqual(["typescript"])
})
