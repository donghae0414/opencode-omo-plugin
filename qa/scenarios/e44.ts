import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { check } from "../lib/e2e-host.ts"
import type { ProbedRequest, QaHost } from "../lib/e2e-host.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { opencodeReportText } from "../../src/memory/worker/child-output.ts"
import { memoryCommand } from "./e37.ts"
import { failedBeforeLaunch, waitFor } from "./e43.ts"

// E44는 /sleeptime, /reflect(quick 경로), soul 줄과 soul 알림을 실제 서버에서 확인한다(omo commands/sleeptime.ts, commands/reflect.ts,
// worker/fork-cost.ts, prompt-notice.ts, soul-notice.ts).
// 1. /sleeptime은 유효 설정을 TUI 알림으로 보인다.
// 2. 한 turn 뒤의 /reflect는 부모 context를 안다. 비용 규칙(`worker/fork-cost.ts`)은 fork 비용이 quick보다 작을 때만 fork를 고른다.
//    opencode는 ChatGPT plan의 openai 모델 가격을 비운다(opencode `packages/core/src/plugin/provider/openai.ts:296-321`). 모르는
//    가격은 0이므로 두 비용이 0으로 같고 quick 자식(`--agent memory-reflection`)이 돈다. focus는 persona 파일을 바꾸게 한다.
// 3. 다음 사용자 메시지의 요청에는 `<memory_notice>`의 soul 줄이 있다(reflection이 soul 파일을 바꿈).
// 4. memory 도구가 persona를 바꾸면 사람에게 보이는 soul 알림("Remembered · about myself")이 TUI 알림으로 온다.
export const E44_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 0 } } },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}

// 시드가 있는 repo는 memory 도구의 첫 쓰기가 만든다(omo `tools.ts:390`의 `prepareMemoryEngineSession`, `engine-session.ts:69-74`). `/memfs init`은 omo
// 원본처럼 빈 초기 커밋만 만든다(omo `commands/memfs-runtime.ts:69`). 그러면 `system/persona.md`가 없어서 reflection 자식이 빈 worktree를 본다.
export const SEED =
  'Call the memory tool exactly once with these arguments: command "create", file_path "notes/qa-seed.md", ' +
  'description "QA seed note", file_text "This repository was created for QA.", reason "create the memory repository", ' +
  'source "agent". Then reply DONE.'
const SHORT_REPLIES = "From now on I want you to keep your replies short: make that part of who you are, in every session."
// focus는 사용자의 말을 그대로 인용한다. 다른 말로 바꾸면 자식이 transcript에서 그 요청을 찾지 못하고 고치기를 거부할 수 있다
// (실측: "the transcript does not contain the stated request", `no_changes`).
const FOCUS =
  `In this conversation the user said: "${SHORT_REPLIES}" Record it: append the sentence ` +
  '"I keep my replies short." as a new last line of system/persona.md, and commit that change.'
const PERSONA_EDIT =
  'Call the memory tool exactly once with these arguments: command "str_replace", file_path "system/persona.md", ' +
  'old_string "I keep my replies short.", new_string "I keep my replies short and plain.", reason "tighten the persona", source "agent". ' +
  "Then reply with the single word DONE."

const readJson = (path: string): Record<string, unknown> | undefined => {
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

// 자식의 도구 호출과 결과이다(`opencode run --format json`의 `tool_use` 이벤트, opencode `packages/cli/src/run/noninteractive.ts:437-445`).
// 자식이 memory worktree를 어떻게 보았는지 영수증에 남긴다. JSON으로 읽을 수 없는 줄(잘린 줄 등)은 원문을 남기고 계속한다. 그래서
// 시나리오는 파싱 오류가 아닌 실제 실패 이유로 끝난다.
type ChildToolCall =
  | { readonly tool: string | undefined; readonly status: unknown; readonly input: unknown; readonly output: string }
  | { readonly unparsed: string }

export function childToolCalls(stdout: string): ChildToolCall[] {
  return stdout.split("\n").flatMap((line): ChildToolCall[] => {
    if (!line.startsWith("{")) return []
    let event: { type?: string; part?: { tool?: string; state?: Record<string, unknown> } }
    try {
      event = JSON.parse(line) as typeof event
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      return [{ unparsed: line.slice(0, 1200) }]
    }
    if (event.type !== "tool_use" || event.part === undefined) return []
    const state = event.part.state ?? {}
    const output = state.output ?? state.error ?? state.content
    return [{
      tool: event.part.tool,
      status: state.status,
      input: state.input,
      output: (typeof output === "string" ? output : JSON.stringify(output) ?? "").slice(0, 1200),
    }]
  })
}

const notices = (request: ProbedRequest | undefined) =>
  (request?.messages ?? []).filter((message) => message.role === "user" && message.tail.startsWith("<memory_notice>")).map((message) => message.tail)

export async function e44(host: QaHost) {
  // given
  const { paths } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()

  // when / then 1: /sleeptime
  const sleeptime = await memoryCommand(host, session, "sleeptime", "", "sleeptime")
  check(sleeptime.error === undefined, `/sleeptime failed: ${sleeptime.error}`)
  for (const line of ["Reflection: on", "Step trigger: off", "On compaction: on", "Category: quick", "Timeout: 15 minutes", "Sandbox: auto"])
    check(sleeptime.message?.includes(line), `/sleeptime lacks "${line}"`)

  // when / then 2: 한 turn 뒤의 /reflect가 비용 규칙이 고른 quick 자식을 예약하고 실행한다
  // soul watermark는 repo HEAD가 있어야 기준점을 남긴다(omo `memory-core/src/soul/watermark.ts`). 그래서 reflection을 부르는 turn 전에 memory 도구의
  // 첫 쓰기로 시드가 있는 repo를 만든다.
  await host.prompt(session, SEED)
  const seeded = spawnSync("git", ["ls-tree", "--name-only", "HEAD", "system/persona.md"], { cwd: paths.repo, encoding: "utf8" }).stdout.trim()
  check(seeded === "system/persona.md", "the memory tool's first write did not create a seeded repository with system/persona.md")
  await host.prompt(session, `${SHORT_REPLIES} Do not call the memory tool for this yourself; your background reflection will record it. Reply with the single word READY.`)
  const reflect = await memoryCommand(host, session, "reflect", FOCUS, "reflect")
  check(reflect.error === undefined && /^reflection run \S+ reserved/.test(reflect.message ?? ""), `/reflect did not reserve a run: ${JSON.stringify(reflect)}`)
  const runId = /^reflection run (\S+) reserved/.exec(reflect.message ?? "")?.[1] ?? ""
  const runs = join(paths.reflection, "runs")
  const launch = await waitFor(paths.reflection, () => {
    failedBeforeLaunch(join(paths.reflection, "completions"))
    return readJson(join(runs, runId, "launch.json"))
  }, host.options.signal)
  const args = (launch.args as string[] | undefined) ?? []
  host.observations.launch = { runId, command: launch.command, route: args.includes("--fork") ? "fork" : "quick", agent: args[args.indexOf("--agent") + 1] }
  check(!args.includes("--fork") && args[args.indexOf("--agent") + 1] === "memory-reflection", "the /reflect child is not the quick memory-reflection child")
  const completions = join(paths.reflection, "completions")
  const record = await waitFor(paths.reflection, () => readJson(join(completions, `${runId}.json`)), host.options.signal)
  host.observations.completion = record
  const stdout = join(runs, runId, "child-stdout.log")
  host.observations.report = existsSync(stdout) ? opencodeReportText(readFileSync(stdout, "utf8")) : undefined
  host.observations.childTools = existsSync(stdout) ? childToolCalls(readFileSync(stdout, "utf8")) : undefined
  check(record.outcome === "merged", `the /reflect run ended ${String(record.outcome)}: ${String(record.detail ?? host.observations.report ?? "")}`)
  check(readFileSync(join(paths.repo, "system", "persona.md"), "utf8").includes("I keep my replies short."), "the reflection did not change system/persona.md")

  // when / then 3: 다음 사용자 메시지의 요청에 soul 줄이 있다
  await host.prompt(session, "Reply with the single word OK.")
  const requests = await host.contexts(session, "soul-line")
  const soul = notices(requests.at(-1)).at(-1) ?? ""
  host.observations.soulLine = soul
  // soul 줄은 soul 파일을 바꾼 가장 새 커밋(reflection 커밋)을 가리킨다. merge 커밋이 아니다(omo `memory-core/src/soul/watermark.ts`).
  const soulSha = /Soul updated by reflection ([0-9a-f]{7,}) since your last run/.exec(soul)?.[1]
  check(soulSha !== undefined, "the next request lacks the soul line")
  const merged = String(record.mergedCommitSha)
  check(spawnSync("git", ["merge-base", "--is-ancestor", soulSha, merged], { cwd: paths.repo }).status === 0, `the soul line names ${soulSha}, which the merged reflection ${merged} does not contain`)

  // when / then 4: memory 도구의 persona 수정이 soul 알림을 보낸다
  const after = feed.events.length
  await host.prompt(session, PERSONA_EDIT)
  const toast = await feed.wait("rpc.opencode-omo-plugin.notice", {
    after,
    match: (event) => sessionEvent(session.sessionID)(event) && String((event.data as { title?: unknown }).title) === "● Remembered · about myself",
  })
  host.observations.soulToast = toast.data
}
