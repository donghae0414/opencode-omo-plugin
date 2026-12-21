import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// mass-ulw `references/library.md`가 싣는 조회 코드(셸 대체 명령과 Code Mode 프로그램)를 문서에서 꺼내 그대로 실행한다.
// 저장 그래프는 `$OPENCODE_OMO_DAG_LIBRARY`의 폴더와 `.opencode-omo/dags`에서만 찾는다. 실제 omo가 쓰는 `$OMO_DAG_LIBRARY`와 `.omo/dags`는 읽지 않는다.
const library = readFileSync(join(import.meta.dir, "../../skills/mass-ulw/references/library.md"), "utf8")
const NAME = "nightly-audit"
const DEFINITION = JSON.stringify({ key: NAME, nodes: [{ id: "a", prompt: "TASK: a. STOP WHEN: done." }] })

type Env = Readonly<Record<string, string>>

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "mass-ulw-library-"))
  roots.push(root)
  const pwd = join(root, "work")
  const home = join(root, "home")
  for (const base of [pwd, home]) {
    mkdirSync(join(base, ".omo", "dags"), { recursive: true })
    writeFileSync(join(base, ".omo", "dags", `${NAME}.json`), DEFINITION)
  }
  const store = (dir: string) => {
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `${NAME}.json`)
    writeFileSync(path, DEFINITION)
    return path
  }
  const save = (base: string) => store(join(base, ".opencode-omo", "dags"))
  return { root, pwd, home, store, save }
}

// "Running it" 절 아래의 첫 js 블록이다. 앞에 다른 js 블록이 생겨도 이 블록을 고른다. 절이나 블록이 없으면 테스트가 실패한다.
function runningProgram(): string {
  const heading = /^## Running it\b.*$/m.exec(library)
  expect(heading).not.toBeNull()
  const rest = library.slice((heading?.index ?? 0) + (heading?.[0].length ?? 0))
  const next = rest.search(/^## /m)
  const program = /```js\n([\s\S]*?)\n```/.exec(next === -1 ? rest : rest.slice(0, next))?.[1]
  expect(program).toBeDefined()
  return program ?? ""
}

function shellLookup(): string {
  const program = runningProgram()
  const start = program.indexOf("(set -f;")
  const end = program.indexOf("done)", start)
  expect(start).toBeGreaterThan(-1)
  return program.slice(start, end + "done)".length).replaceAll("${name}", NAME)
}

async function sh(command: string, pwd: string, home: string, env: Env, shell = "sh"): Promise<string> {
  const child = Bun.spawn([shell, "-c", command], {
    cwd: pwd,
    env: { PATH: process.env.PATH ?? "", HOME: home, PWD: pwd, ...env },
    stdout: "pipe",
  })
  const output = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  return output
}

// opencode `shell` 도구는 사용자의 `$SHELL`로 명령을 돌린다. zsh는 따옴표 없는 `$VAR`를 IFS로 나누지 않는다(E111 실측).
// 그래서 설치된 셸마다 같은 결과를 내야 한다.
const SHELLS = ["sh", "bash", "zsh"].filter((shell) => Bun.which(shell) !== null)

async function runShellLookup(pwd: string, home: string, env: Env = {}): Promise<string> {
  const found = await Promise.all(SHELLS.map(async (shell) => (await sh(shellLookup(), pwd, home, env, shell)).trim()))
  expect(new Set(found).size).toBe(1)
  return found[0] ?? ""
}

// `tools.shell`은 프로그램이 넘긴 명령을 실제 `sh`로 돌리고 `{ output }`을 돌려준다. `tools.read`는 없는 파일에 "File not found"로 실패한다.
async function runProgram(pwd: string, home: string, env: Env = {}) {
  const program = runningProgram()
  const reads: string[] = []
  const started: { action: string; definition?: { key?: string } }[] = []
  const tools = {
    shell: async ({ command }: { command: string }) => ({ output: await sh(command, pwd, home, env) }),
    read: async ({ path }: { path: string }) => {
      reads.push(path)
      try {
        return { content: readFileSync(path, "utf8") }
      } catch {
        throw new Error(`File not found: ${path}`)
      }
    },
    workflow: async (input: { action: string }) => {
      started.push(input)
      return { run_id: "run-1" }
    },
  }
  const run = new Function("tools", `return (async () => {\n${program}\n})()`) as (t: typeof tools) => Promise<void>
  const error = await run(tools).then(() => undefined, (failure: Error) => failure)
  return { reads, started, error }
}

describe("mass-ulw saved graph lookup", () => {
  test("the shell lookup never returns a .omo/dags definition", async () => {
    const { pwd, home, save } = workspace()
    expect(await runShellLookup(pwd, home)).toBe("")
    const saved = save(home)
    expect(await runShellLookup(pwd, home)).toBe(saved)
    const project = save(pwd)
    expect(await runShellLookup(pwd, home)).toBe(project)
  })

  test("the Code Mode program reads only .opencode-omo/dags and starts nothing from .omo/dags", async () => {
    const { pwd, home, save } = workspace()
    const missing = await runProgram(pwd, home)
    expect(missing.error?.message).toContain(`dag library: definition "${NAME}" not found`)
    expect(missing.started).toEqual([])
    expect(missing.reads).toEqual([
      join(pwd, ".opencode-omo", "dags", `${NAME}.json`),
      join(home, ".opencode-omo", "dags", `${NAME}.json`),
    ])

    save(home)
    const found = await runProgram(pwd, home)
    expect(found.error).toBeUndefined()
    expect(found.reads.some((path) => path.includes("/.omo/"))).toBe(false)
    expect(found.started).toHaveLength(2)
  })

  test("both lookups search $OPENCODE_OMO_DAG_LIBRARY first and ignore $OMO_DAG_LIBRARY", async () => {
    const { root, pwd, home, store, save } = workspace()
    const omoLibrary = join(root, "omo-library")
    store(omoLibrary)
    save(pwd)

    // OMO_DAG_LIBRARY만 있으면 그 폴더는 조회 순서에 없다.
    const omoOnly = { OMO_DAG_LIBRARY: omoLibrary }
    expect(await runShellLookup(pwd, home, omoOnly)).toBe(join(pwd, ".opencode-omo", "dags", `${NAME}.json`))
    const ignored = await runProgram(pwd, home, omoOnly)
    expect(ignored.reads.some((path) => path.startsWith(omoLibrary))).toBe(false)

    // 빈 항목과 없는 폴더는 건너뛰고, `:`로 나눈 다음 폴더의 정의가 `$PWD`의 정의보다 먼저 쓰인다.
    const absent = join(root, "absent")
    const library = join(root, "library")
    const stored = store(library)
    const env = { OPENCODE_OMO_DAG_LIBRARY: `${absent}::${library}`, OMO_DAG_LIBRARY: omoLibrary }
    expect(await runShellLookup(pwd, home, env)).toBe(stored)
    const found = await runProgram(pwd, home, env)
    expect(found.error).toBeUndefined()
    expect(found.reads).toEqual([join(absent, `${NAME}.json`), stored])
    expect(found.started[0]?.definition?.key).toMatch(/^nightly-audit-\d{8}-\d{6}$/)
  })
})
