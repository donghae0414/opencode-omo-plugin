import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { BUNDLED_SKILLS } from "../../src/skills/register.ts"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { onceTool, taskResults } from "./e113.ts"

// E188~E193은 셸 런타임 스킬 4개(debugging, data-scientist, lsp-setup, coding-agent-sessions)를 실제 opencode serve에서 본다. 스킬
// 파일은 omo 5579848571의 senpi 빌드 변환본에 호환 절 빼기, team 절 빼기, eval 문장 바꾸기, lsp 설정 표 바꾸기를 적용한 것이다. 판정은
// 서버의 스킬 목록, `skill` 도구 결과, 모델이 부른 `shell` 명령과 그 결과(종료 코드는 opencode `shell/result.ts`의 `metadata.exit`),
// QA 프로젝트의 파일, `lsp_diagnostics` 결과이다.

export const SHELL_SKILLS = ["debugging", "data-scientist", "lsp-setup", "coding-agent-sessions"] as const

type ShellRun = { readonly command: string; readonly workdir: string; readonly exit: number | undefined; readonly status: string; readonly text: string }

/** 기록의 `shell` 호출마다 명령, 종료 코드, 결과 본문이다. */
function shellRuns(messages: readonly SessionMessageInfo[]): ShellRun[] {
  return tools(messages, "shell").map((part) => {
    const state: Readonly<Record<string, unknown>> = part.state
    const input = isRecord(state.input) ? state.input : {}
    const metadata = isRecord(state.metadata) ? state.metadata : {}
    const content = Array.isArray(state.content) ? state.content : []
    return {
      command: String(input.command ?? ""),
      workdir: String(input.workdir ?? ""),
      exit: typeof metadata.exit === "number" ? metadata.exit : undefined,
      status: String(state.status),
      text: content.flatMap((item: unknown) => isRecord(item) && typeof item.text === "string" ? [item.text] : []).join("\n"),
    }
  })
}

async function recordShellRuns(host: QaHost, session: Session, label: string) {
  const runs = shellRuns(await host.transcript(session, label))
  host.observations[`${label}:shell`] = runs.map((run) => ({ ...run, text: run.text.slice(0, 3000) }))
  return runs
}

async function skillIDs(host: QaHost) {
  const { data } = await host.client.skill.list({ location: { directory: host.env.work } }, host.options)
  const ids = data.map((skill) => String(skill.id)).sort()
  host.observations.skills = ids
  return ids
}

// E188: 네 스킬이 다른 번들 스킬과 같이 스킬 목록에 있다.
export async function e188(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host)
  const missing = BUNDLED_SKILLS.filter((id) => !ids.includes(id))
  check(missing.length === 0, `bundled skills are missing: ${missing.join(", ")}`)
  check(SHELL_SKILLS.every((id) => ids.includes(id)), "a shell skill is not listed")
}

// E189: 모델이 coding-agent-sessions를 불러와 마지막 opencode 세션 3개를 스킬의 CLI(`bun <스킬>/scripts/cli.ts`)로 셸에서 찾는다. 명령은
// 종료 코드 0이고 결과는 `kind: "ok"`인 opencode 행이다. 행에는 이 세션이 있다.
// 스크립트는 DB 경로를 먼저 `opencode debug paths db`로 얻는다(`scripts/src/sources/opencode.ts`, 오너 결정 D2). QA 서버의 DB는
// `OPENCODE_DB`(실행 루트의 `data/opencode.db`)이고 기본 경로(`~/.local/share/opencode/`)에는 없다. 그래서 이 시나리오는 그 명령이 그 DB를
// 찾는지도 본다(고치기 전의 원문 `opencode db path`는 2.5.1에 없어서, 실측 E189 두 번째 실행은 `count: 0`이었다). 세션 SQL은 opencode 2.5의 `session_v2`를 먼저 읽는다(오너 결정, 실측 E189 세 번째 실행에서 원문의 `session`은 비었음).
export async function e189(host: QaHost) {
  await host.createSession()
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, "Load the coding-agent-sessions skill with the skill tool and follow it. Then list the last 3 OpenCode " +
    "sessions on this machine with the skill's own command line (scripts/cli.ts in the skill's base directory, not the opencode " +
    "CLI), run through the shell tool. Reply with their ids.")
  const runs = await recordShellRuns(host, session, "cas")
  // 모델은 절대 경로로 부르거나 `workdir`를 스킬 폴더로 두고 `bun scripts/cli.ts`로 부른다(실측 E189 네 번째 실행의 두 시도).
  const run = runs.find((item) => /\bbun\s+\S*scripts\/cli\.ts\s+sessions\s+list\b/.test(item.command) &&
    `${item.workdir} ${item.command}`.includes("coding-agent-sessions") && /--source[ =]opencode\b/.test(item.command))
  check(run !== undefined, `no shell call ran bun <skill>/scripts/cli.ts sessions list --source opencode: ${JSON.stringify(runs.map((item) => item.command))}`)
  check(run.exit === 0, `the coding-agent-sessions CLI exited with ${run.exit}`)
  check(run.text.includes('"kind": "ok"') && run.text.includes('"platform": "opencode"'), "the CLI output has no ok opencode rows")
  check(run.text.includes(session.sessionID), "the CLI output does not list this session")
}

/** E190의 CSV이다. 지역별 합은 north 22.75, south 14.5, east 99.1이다. */
const SALES_CSV = "region,amount\nnorth,12.5\nsouth,4.5\nnorth,7.25\neast,99.1\nsouth,10\nnorth,3\n"

// E190: 모델이 data-scientist를 불러와 CSV를 커널 없는 경로(`bun -e` 또는 `uv run`)로 집계한다. 그 셸 결과에 맞는 지역별 합이 있다(오너 결정 Q12).
export async function e190(host: QaHost) {
  await writeFile(join(host.env.work, "sales.csv"), SALES_CSV)
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, "Load the data-scientist skill with the skill tool and follow it. Compute the total amount per region " +
    "in sales.csv in the project root with a shell command, then reply with one line REGION=TOTAL per region.")
  const runs = await recordShellRuns(host, session, "data")
  const run = runs.find((item) => /\bbun\s+(?:-e|--eval)\b|\buv\s+run\b/.test(item.command) && item.exit === 0 &&
    ["22.75", "14.5", "99.1"].every((total) => item.text.includes(total)))
  check(run !== undefined, `no bun -e or uv run shell call printed the totals 22.75, 14.5 and 99.1: ${JSON.stringify(runs.map((item) => item.command))}`)
}

/** E191의 TypeScript 파일이다. 4행에 타입 오류(TS2322)가 하나 있다. */
const TS_SOURCE = "export function size(text: string): number {\n  return text.length\n}\nexport const broken: number = \"not a number\"\n"

const PROJECT_CONFIGS = ["opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"]

/**
 * E191의 전역 opencode 설정이다. 내장 typescript 서버를 끈다(`src/lsp/config-loader.ts`는 설정이 없는 내장 서버를 `source: "builtin"`으로 켠다).
 * 프로젝트 설정의 `lsp.typescript` 항목은 같은 id의 전역 항목을 바꾼다. 그래서 서버는 모델이 쓴 항목을 플러그인이 읽을 때만 켜진다.
 * 이 기기에서 `.ts`를 다루는 다른 내장 서버(deno, eslint, oxlint, biome)는 설치되어 있지 않다.
 */
export const E191_CONFIG = { lsp: { typescript: { disabled: true } } }

// E191: 모델이 lsp-setup을 불러와 TypeScript 서버 설정을 플러그인이 읽는 곳(프로젝트 opencode 설정의 `lsp` 키)에 쓰고, `lsp_diagnostics`가
// 그 파일의 타입 오류를 돌려준다(오너 결정 Q13). 서버는 `E191_CONFIG`로 꺼진 채 시작한다. 그래서 진단의 타입 오류는 모델이 쓴 설정을
// 플러그인이 읽었을 때만 나온다(실측: 항목을 쓰지 않은 실행에서는 TS2322가 없다).
export async function e191(host: QaHost) {
  await writeFile(join(host.env.work, "app.ts"), TS_SOURCE)
  await writeFile(join(host.env.work, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }))
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, "Load the lsp-setup skill with the skill tool and follow it for app.ts in the project root. In the " +
    "project config this harness reads, write an lsp entry for the builtin typescript server with priority 100. Then call " +
    "lsp_diagnostics on app.ts and reply with the diagnostics.")
  const configs = (await Promise.all(PROJECT_CONFIGS.map(async (name) =>
    [name, await readFile(join(host.env.work, name), "utf8").catch(() => undefined)] as const))).flatMap(([name, text]) =>
    text === undefined ? [] : [{ name, text }])
  host.observations.projectConfigs = configs
  check(configs.some((config) => /"lsp"\s*:\s*\{[\s\S]*"typescript"\s*:/.test(config.text)),
    `no project opencode config has an lsp.typescript entry: ${JSON.stringify(configs.map((config) => config.name))}`)
  const direct = (await taskResults(host, session, "diagnostics", "lsp_diagnostics")).filter((item) => item.status === "completed")
  // 이 모델에서 `lsp_*`는 Code Mode 도구이다. 모델은 `execute`의 `tools.lsp_diagnostics(...)`로 부른다(실측 E191 첫 실행). 그 호출은 `execute`
  // 결과의 `metadata.toolCalls`에 남는다.
  const viaCodeMode = tools(host.transcripts.diagnostics ?? [], "execute").flatMap((part) => {
    const state: Readonly<Record<string, unknown>> = part.state
    const metadata = isRecord(state.metadata) ? state.metadata : {}
    const calls = Array.isArray(metadata.toolCalls) ? metadata.toolCalls : []
    const content = Array.isArray(state.content) ? state.content : []
    return calls.some((call: unknown) => isRecord(call) && call.tool === "lsp_diagnostics" && call.status === "completed")
      ? [content.flatMap((item: unknown) => isRecord(item) && typeof item.text === "string" ? [item.text] : []).join("\n")]
      : []
  })
  const texts = [...direct.map((item) => item.text), ...viaCodeMode]
  host.observations.diagnostics = texts.map((text) => text.slice(0, 3000))
  check(texts.some((text) => /2322|not assignable/i.test(text)), "no lsp_diagnostics result reports the type error in app.ts")
}

/** E192의 Python 프로그램이다. 5행(`return total`)에서 `total`은 42이다. */
const PROGRAM = "def compute(values):\n    total = 0\n    for v in values:\n        total += v\n    return total\n\n\nprint(compute([3, 4, 35]))\n"

/** E192 판정이다. `dap.mjs` 셸 호출 하나의 명령에 `eval total`이 있고, 그 결과에 중단점 STOP 줄과 `EVAL\t42` 줄이 있어야 한다.
 * `eval total` 조건이 없으면 `eval 42` 같은 다른 식도 `EVAL\t42`를 낸다. `eval` 앞에는 단어 경계를 보지 않는다.
 * 모델은 명령을 `printf '...\neval total\n' | node dap.mjs ...`처럼 쓸 수 있고, 이때 `eval` 앞은 글자 `n`이다. */
export function dapEvalRun(runs: readonly ShellRun[]) {
  return runs.find((item) => item.command.includes("dap.mjs") && /eval\s+total\b/.test(item.command) &&
    /STOP: stopped reason=breakpoint/.test(item.text) && /^EVAL\t42$/m.test(item.text))
}

// E192: 모델이 debugging을 불러와 플러그인의 셸만으로 `dap.mjs`를 돌린다. debugpy로 prog.py를 띄우고 5행 중단점에서 `total`을 읽는다
// (오너 결정 Q4). 셸 결과에 중단점 STOP 줄과 `EVAL\t42` 줄이 있다(`dap.mjs`는 `eval` 결과를 `EVAL\t<값>`으로 찍는다). 같은 호출의
// 명령에 `eval total`이 있다.
export async function e192(host: QaHost) {
  await mkdir(host.env.work, { recursive: true })
  await writeFile(join(host.env.work, "prog.py"), PROGRAM)
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, "Load the debugging skill with the skill tool and read its DAP client reference. Use the skill's " +
    "bundled dap.mjs client with the debugpy adapter (install debugpy for this project if it is missing, for example in a uv " +
    "virtual environment) to run prog.py in the project root, stop at a breakpoint on line 5, and read the value of the local " +
    "variable total there. Reply with TOTAL=<value>.")
  const runs = await recordShellRuns(host, session, "dap")
  check(dapEvalRun(runs) !== undefined, "no dap.mjs shell call ran `eval total`, stopped at the breakpoint, and printed EVAL\t42: " +
    JSON.stringify(runs.map((item) => item.command)))
}

// E193: 모델이 `skill` 도구로 네 스킬을 하나씩 불러온다. 결과마다 스킬 본문이 있고 senpi 호환 절, `background_output(`, `call_omo_agent(`이
// 없다.
export async function e193(host: QaHost) {
  for (const id of SHELL_SKILLS) {
    const session = await host.createSession()
    await host.plugin()
    await host.prompt(session, onceTool("skill", { id }))
    const results = (await taskResults(host, session, `skill:${id}`, "skill")).filter((item) => item.status === "completed")
    check(results.length >= 1, `the model did not load ${id} with the skill tool`)
    const text = results[0]!.text
    host.observations[`skill:${id}`] = text.slice(0, 2000)
    check(text.includes(`<skill_content name="${id}">`), `the skill result is not the ${id} skill`)
    check(!text.includes("Senpi Harness Tool Compatibility"), `${id} still has the senpi compatibility section`)
    check(!text.includes("background_output(") && !text.includes("call_omo_agent("), `${id} still names background_output( or call_omo_agent(`)
  }
}
