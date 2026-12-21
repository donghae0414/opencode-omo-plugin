import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// mass-ulw `references/library.md`가 싣는 조회 코드(셸 대체 명령과 Code Mode 프로그램)를 문서에서 꺼내 그대로 실행한다.
// 저장 그래프는 `.opencode-omo/dags`에서만 찾는다. 실제 omo가 쓰는 `.omo/dags`는 읽지 않는다.
const library = readFileSync(join(import.meta.dir, "../../skills/mass-ulw/references/library.md"), "utf8")
const NAME = "nightly-audit"
const DEFINITION = JSON.stringify({ key: NAME, nodes: [{ id: "a", prompt: "TASK: a. STOP WHEN: done." }] })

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
  const save = (base: string) => {
    mkdirSync(join(base, ".opencode-omo", "dags"), { recursive: true })
    const path = join(base, ".opencode-omo", "dags", `${NAME}.json`)
    writeFileSync(path, DEFINITION)
    return path
  }
  return { pwd, home, save }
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

async function runShellLookup(pwd: string, home: string): Promise<string> {
  const child = Bun.spawn(["sh", "-c", shellLookup()], {
    cwd: pwd,
    env: { PATH: process.env.PATH ?? "", HOME: home, PWD: pwd },
    stdout: "pipe",
  })
  const output = await new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  return output.trim()
}

async function runProgram(pwd: string, home: string) {
  const program = runningProgram()
  const reads: string[] = []
  const started: unknown[] = []
  const tools = {
    shell: async () => ({ output: ["", pwd, home, "Linux"].join("\n") }),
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
})
