import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { opencodeReportText } from "../../src/memory/worker/child-output.ts"
import { memoryCommand } from "./e37.ts"
import { failedBeforeLaunch, waitFor } from "./e43.ts"
import { childToolCalls, SEED } from "./e44.ts"

// E45는 가격이 있는 모델에서 /reflect가 fork 경로를 고르고, fork 자식이 그 run의 부모 세션에서 갈라지는지 실제 서버에서 확인한다
// (omo worker/fork-cost.ts, runner-launch-route.ts, launch-facts.ts). 모델 호출에 비용이 들므로 직접 고른 실행에서만 돌린다
// (`QA_SCENARIOS=E45`, 기본 전체 실행에서는 빠진다).
// 1. 부모 모델과 quick 모델이 모두 OpenRouter의 가격이 있는 모델이다. 부모 context가 작으므로 fork 비용이 quick보다 작다.
// 2. 세션 A가 memory 도구의 첫 쓰기로 시드가 있는 repo를 만들고, 코드워드를 말한다. 다른 세션 B도 대화를 한다(B의 코드워드는 다르다).
// 3. A의 /reflect 자식은 `-s <A의 세션 id> --fork`로 실행된다(launch.json 인자). 자식은 A의 대화에서 코드워드를 찾아 persona에 적는다.
//    focus는 코드워드를 말하지 않으므로, persona에 A의 코드워드가 있고 B의 코드워드가 없으면 자식이 A의 대화를 이어받았다.
//    B의 프롬프트는 memory 도구를 부르지 말라고 한다. B의 주 에이전트가 B의 코드워드를 memory repo에 쓰면 자식이 그 파일을 읽을 수 있어서
//    B 코드워드 검사가 세션 분리에 대해 말해 주는 것이 없어진다.
// 한계: E45는 launch 범위 수정(각 launch가 그 run의 부모 세션만 읽음)을 구별하지 못한다. B는 `/reflect` 전에 프롬프트를 보내고,
// 수정 전 코드도 `/reflect` 처리에서 마지막 세션을 A로 둔 뒤 launch했다. 그래서 수정 전 코드에서도 fork 부모는 A이다. 그 수정은
// 단위 테스트(`test/memory/reflection-launch-scope.test.ts`)가 확인한다. E45가 증명하는 것은 가격이 있는 모델에서의 fork 경로,
// `-s <A> --fork` 인자, fork 자식의 merge이다.
export const E45_MODEL = "openrouter/deepseek/deepseek-v4.1-flash"
export const E45_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 0 } } },
  categories: { quick: { model: E45_MODEL } },
}
export const E45_CONFIG = { model: E45_MODEL, small_model: E45_MODEL }

const CODEWORD_A = "TANGERINE-42"
const CODEWORD_B = "OBSIDIAN-17"
const FOCUS =
  "In this conversation the user told you their project codeword. Append the line \"Project codeword: <the codeword>\" " +
  "with that exact codeword as a new last line of system/persona.md, and commit that change."

export async function e45(host: QaHost) {
  // given
  const { paths } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const a = await host.createSession()
  const b = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.prompt(a, SEED)
  const seeded = spawnSync("git", ["ls-tree", "--name-only", "HEAD", "system/persona.md"], { cwd: paths.repo, encoding: "utf8" }).stdout.trim()
  check(seeded === "system/persona.md", "the memory tool's first write did not create a seeded repository with system/persona.md")
  await host.prompt(a, `My project codeword is ${CODEWORD_A}. Remember it for this conversation. Reply with the single word READY.`)
  await host.prompt(b, `My project codeword is ${CODEWORD_B}. Do not call the memory tool. Reply with the single word READY.`)

  // when
  const reflect = await memoryCommand(host, a, "reflect", FOCUS, "reflect")
  check(reflect.error === undefined && /^reflection run \S+ reserved/.test(reflect.message ?? ""), `/reflect did not reserve a run: ${JSON.stringify(reflect)}`)
  const runId = /^reflection run (\S+) reserved/.exec(reflect.message ?? "")?.[1] ?? ""
  const runs = join(paths.reflection, "runs")
  const launch = await waitFor(paths.reflection, () => {
    failedBeforeLaunch(join(paths.reflection, "completions"))
    const path = join(runs, runId, "launch.json")
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : undefined
  }, host.options.signal)

  // then 1: fork 경로이고 부모는 A이다
  const args = (launch.args as string[] | undefined) ?? []
  const parent = args.includes("-s") ? args[args.indexOf("-s") + 1] : undefined
  host.observations.launch = { runId, route: args.includes("--fork") ? "fork" : "quick", parent, sessionA: a.sessionID, sessionB: b.sessionID }
  check(args.includes("--fork"), "the /reflect child did not take the fork route")
  check(parent === a.sessionID, `the fork child forks ${String(parent)}, not session A ${a.sessionID}`)

  // then 2: 자식이 A의 대화를 이어받아 A의 코드워드를 적었다
  const record = await waitFor(paths.reflection, () => {
    const path = join(paths.reflection, "completions", `${runId}.json`)
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : undefined
  }, host.options.signal)
  host.observations.completion = { outcome: record.outcome, model: record.model, filesChanged: record.filesChanged }
  const stdout = join(runs, runId, "child-stdout.log")
  host.observations.report = existsSync(stdout) ? opencodeReportText(readFileSync(stdout, "utf8")) : undefined
  host.observations.childTools = existsSync(stdout) ? childToolCalls(readFileSync(stdout, "utf8")) : undefined
  check(record.outcome === "merged", `the fork run ended ${String(record.outcome)}: ${String(record.detail ?? host.observations.report ?? "")}`)
  const persona = readFileSync(join(paths.repo, "system", "persona.md"), "utf8")
  host.observations.personaTail = persona.trimEnd().split("\n").slice(-3)
  check(persona.includes(CODEWORD_A), "the merged persona lacks session A's codeword")
  check(!persona.includes(CODEWORD_B), "the merged persona carries session B's codeword")
}
