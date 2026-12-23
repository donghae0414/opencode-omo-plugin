import { writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { BUNDLED_SKILLS, readBundledSkill } from "../../src/skills/register.ts"
import { encodeRgbaPng } from "../../skills/visual-qa/scripts/png-synth.ts"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { onceTool, taskResults } from "./e113.ts"

// E194~E198은 frontend와 visual-qa 스킬을 실제 opencode serve에서 본다. 스킬 파일은 omo 5579848571의 senpi 빌드 변환본(frontend는
// 빌드가 만드는 참고 파일 148개 포함)에 호환 절 빼기, 브라우저 채널 문장 바꾸기, eval 문장 바꾸기, `.omo/` 경로 바꾸기를 적용한 것이다.
// 판정은 서버의 스킬 목록, `skill` 도구 결과, 모델이 부른 `shell` 명령과 그 결과(종료 코드는 opencode `shell/result.ts`의 `metadata.exit`)이다.

export const FRONTEND_SKILLS = ["frontend", "visual-qa"] as const

export const E198_OPTIONS = { disabled_skills: [...FRONTEND_SKILLS] }

type ShellRun = { readonly command: string; readonly workdir: string; readonly exit: number | undefined; readonly text: string }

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
      text: content.flatMap((item: unknown) => isRecord(item) && typeof item.text === "string" ? [item.text] : []).join("\n"),
    }
  })
}

/**
 * 서버가 실은 플러그인의 스킬 폴더이다. `readBundledSkill(id).path`의 폴더이다(`qa/e2e.ts`의 기본 플러그인은 이 저장소이다).
 * `QA_PLUGIN_SPEC`이 폴더(예: `npm pack` 설치본)이면 그 폴더의 `skills/<id>`이다.
 */
function bundledSkillDir(host: QaHost, id: string): string {
  const target = host.env.pluginTarget
  return isAbsolute(target) ? join(target, "skills", id) : dirname(readBundledSkill(id).path)
}

/** 명령의 경로를 절대 경로로 바꾼다. `SKILL_DIR=<폴더>`가 있으면 `$SKILL_DIR`를 그 폴더로 바꾼다. 상대 경로는 명령의 작업 폴더(없으면 프로젝트 폴더)에서 찾는다. */
function commandPaths(host: QaHost, run: ShellRun, pattern: RegExp): string[] {
  const assigned = /\bSKILL_DIR=(["']?)([^"'\s;&]+)\1/.exec(run.command)?.[2]
  const command = assigned === undefined ? run.command : run.command.replaceAll(/\$\{SKILL_DIR\}|\$SKILL_DIR\b/g, assigned)
  return [...command.matchAll(pattern)].map((match) => resolve(run.workdir || host.env.work, match[1]!.replaceAll(/["']/g, "")))
}

function under(dir: string, path: string): boolean {
  return path === dir || path.startsWith(`${dir}${sep}`)
}

/** 명령이 돌린 스크립트(`script`, 스킬 폴더 기준 경로)가 서버가 실은 플러그인의 스킬 폴더 안의 파일이면 true이다. */
function runsBundledScript(host: QaHost, run: ShellRun, id: string, script: string): boolean {
  const pattern = new RegExp(`([^\\s"']*${script.replaceAll(/[.*+?^${}()|[\]\\/]/g, "\\$&")})`, "g")
  return commandPaths(host, run, pattern).some((path) => under(bundledSkillDir(host, id), path))
}

/**
 * 명령이 플러그인 스킬 폴더 밖에서 파일을 찾으면(`locate`, 또는 시작 경로가 폴더 밖인 `find`) true이다. 스킬 폴더를 모르면 모델은
 * `find <프로젝트>`나 `find <홈>`으로 디스크를 찾는다(실측: 폴더 문장이 없던 E195). 폴더 안의 `find`는 받은 폴더를 확인하는 호출이다.
 */
function searchesOutsideSkill(host: QaHost, run: ShellRun, id: string): boolean {
  if (/\blocate\b/.test(run.command)) return true
  return commandPaths(host, run, /\bfind\s+((?:"[^"]*"|'[^']*'|[^\s;&|]+))/g).some((path) => !under(bundledSkillDir(host, id), path))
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

/** 64x64 흰 PNG와 왼쪽 위 16x16을 빨강으로 칠한 PNG이다. 다른 픽셀은 256개(diffRatio 0.0625)이다. */
function pngPair() {
  const size = 64
  const white = new Uint8Array(size * size * 4).fill(255)
  const marked = white.slice()
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const offset = (y * size + x) * 4
      marked[offset + 1] = 0
      marked[offset + 2] = 0
    }
  }
  return { reference: encodeRgbaPng(size, size, white), actual: encodeRgbaPng(size, size, marked) }
}

/** detect 규칙에 걸리지 않는 작은 페이지이다. 실측(스모크)에서 `--reflow`로 돌린 detect CLI는 0 finding, 종료 코드 0이었다. */
const CLEAN_PAGE = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, " +
  "initial-scale=1\"><title>Settings</title><style>body{font-family:Georgia,serif;margin:0;padding:24px;color:#111;background:#fff;" +
  "line-height:1.5;overflow-wrap:anywhere}main{max-width:40rem;margin:0 auto}h1{font-size:2rem;margin:0 0 16px}h2{font-size:1.5rem;margin:32px 0 8px}" +
  "p{font-size:1rem;margin:0 0 16px}</style></head><body><main><h1>Settings</h1><h2>Profile</h2><p>Your name appears on shared " +
  "documents.</p></main></body></html>"

/** 스킬 결과에 남으면 안 되는 senpi 전용 문구이다(omowright 코드, eval 셀, senpi 전용 도구, 호환 절). */
const SENPI_ONLY = ["omowright", "connectPipe", "connectBrowserSkill", "js eval", "eval cell", "eval-only", "tool.look_at",
  "Senpi Harness Tool Compatibility", "background_output(", "call_omo_agent(", "kill_bash", "bash_output"] as const

// E194: 두 스킬이 다른 번들 스킬과 같이 스킬 목록에 있다.
export async function e194(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host)
  const missing = BUNDLED_SKILLS.filter((id) => !ids.includes(id))
  check(missing.length === 0, `bundled skills are missing: ${missing.join(", ")}`)
  check(FRONTEND_SKILLS.every((id) => ids.includes(id)), "frontend or visual-qa is not listed")
}

// E195: 모델이 visual-qa를 불러와 두 PNG의 차이를 스킬의 증거 CLI(`node <스킬>/scripts/visual-qa.mjs image-diff`)로 셸에서 판정한다.
// 스크립트는 플러그인 visual-qa 폴더의 파일이고, 그 전에 스킬 폴더 밖에서 파일을 찾는 호출이 없다. 명령은 종료 코드 0이고
// 결과에 판정 값(`diffRatio` 0.0625, `similarityScore`)이 있다.
export async function e195(host: QaHost) {
  const { reference, actual } = pngPair()
  await writeFile(join(host.env.work, "reference.png"), reference)
  await writeFile(join(host.env.work, "actual.png"), actual)
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, "Load the visual-qa skill with the skill tool. Then compare reference.png with actual.png in the " +
    "project root with the skill's bundled evidence CLI (its image-diff command), run through the shell tool. Reply with one " +
    "line VERDICT=<same|different> diffRatio=<value>.")
  const runs = await recordShellRuns(host, session, "visual-qa")
  const run = runs.find((item) => /\bnode\s+\S*scripts\/visual-qa\.mjs\S*\s+image-diff\b/.test(item.command) &&
    runsBundledScript(host, item, "visual-qa", "scripts/visual-qa.mjs"))
  check(run !== undefined, `no shell call ran node <plugin visual-qa>/scripts/visual-qa.mjs image-diff: ${JSON.stringify(runs.map((item) => item.command))}`)
  // 본문 16행의 `$SKILL_DIR` 문장이 스킬 폴더를 준다(끝의 폴더 줄은 잘린다). 그래서 모델은 스킬 폴더 밖에서 파일을 찾지 않는다.
  const searches = runs.slice(0, runs.indexOf(run)).filter((item) => searchesOutsideSkill(host, item, "visual-qa"))
  check(searches.length === 0, `the model searched outside the plugin's visual-qa folder: ${JSON.stringify(searches.map((item) => item.command))}`)
  check(run.exit === 0, `the visual-qa CLI exited with ${run.exit}`)
  check(/"diffRatio":\s*0\.0625/.test(run.text) && /"similarityScore":/.test(run.text), "the CLI output has no diffRatio 0.0625 verdict")
}

// E196: 모델이 frontend를 불러와 detect 스크립트(`bun <스킬>/scripts/detect/cli.ts --reflow`, Bun.WebView)를 셸에서 작은 페이지에 돌린다. 스크립트는
// 플러그인 frontend 폴더의 파일이다. 명령은
// 종료 코드 0이고 결과에 detect 요약 줄(`frontend-detect: 0 finding(s)`) 또는 JSON 결과가 있다.
export async function e196(host: QaHost) {
  await writeFile(join(host.env.work, "page.html"), CLEAN_PAGE)
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, "Load the frontend skill with the skill tool and read its detect reference. Then run the skill's " +
    "detect CLI with bun and its --reflow flag on page.html in the project root, through the shell tool. Reply with the number of findings.")
  const runs = await recordShellRuns(host, session, "frontend")
  const run = runs.find((item) => /\bbun\s+(?:run\s+)?\S*scripts\/detect\/cli\.ts\b/.test(item.command) && /--reflow\b/.test(item.command) &&
    runsBundledScript(host, item, "frontend", "scripts/detect/cli.ts"))
  check(run !== undefined, `no shell call ran bun <plugin frontend>/scripts/detect/cli.ts --reflow: ${JSON.stringify(runs.map((item) => item.command))}`)
  check(run.exit === 0, `the detect CLI exited with ${run.exit}: ${run.text.slice(0, 500)}`)
  check(/frontend-detect: 0 finding\(s\)/.test(run.text) || /^\s*\[\s*\]\s*$/m.test(run.text), "the detect CLI printed no result")
}

// E197: 모델이 `skill` 도구로 두 스킬을 하나씩 불러온다. 결과마다 스킬 본문이 있고 senpi 전용 문구(SENPI_ONLY)가 없다.
export async function e197(host: QaHost) {
  for (const id of FRONTEND_SKILLS) {
    const session = await host.createSession()
    await host.plugin()
    await host.prompt(session, onceTool("skill", { id }))
    const results = (await taskResults(host, session, `skill:${id}`, "skill")).filter((item) => item.status === "completed")
    check(results.length >= 1, `the model did not load ${id} with the skill tool`)
    const text = results[0]!.text
    host.observations[`skill:${id}`] = text.slice(0, 2000)
    check(text.includes(`<skill_content name="${id}">`), `the skill result is not the ${id} skill`)
    const left = SENPI_ONLY.filter((phrase) => text.includes(phrase))
    check(left.length === 0, `${id} still has senpi-only text: ${left.join(", ")}`)
  }
}

// E198: `disabled_skills: ["frontend", "visual-qa"]`이면 두 스킬이 목록에 없고 다른 번들 스킬은 있다.
export async function e198(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host)
  const listed = FRONTEND_SKILLS.filter((id) => ids.includes(id))
  check(listed.length === 0, `disabled skills are still listed: ${listed.join(", ")}`)
  const missing = BUNDLED_SKILLS.filter((id) => !(FRONTEND_SKILLS as readonly string[]).includes(id) && !ids.includes(id))
  check(missing.length === 0, `other bundled skills are missing: ${missing.join(", ")}`)
}
