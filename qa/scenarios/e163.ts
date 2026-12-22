import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { findContinuableBoulderWork } from "../../src/boulder/state.ts"
import { running } from "../../src/ulw-loop/continuation.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { children, taskResults } from "./e113.ts"
import { skipReasons } from "./e156.ts"

// E163~E165는 ulw-execute 스킬 원문(ulw-execute 이식 PR B)을 실제 opencode serve에서 본다. 모델이 스킬대로 Boulder 파일, 계획
// checkbox, ledger를 쓰고, PR A의 계속 진행 훅이 그 Boulder 파일로 다음 턴을 넣는다. 판정은 모델의 답이 아니라 `.opencode-omo/`
// 파일(Boulder, 계획, ledger), 자식 세션, task 도구 결과로 한다.

const QUIET = "This is a QA check of the skill itself, so keep it as small as the skill allows. Nobody will answer questions in this run: " +
  "do not call the question tool, decide yourself and note it in the ledger. Deliver directly (no pull request): land the phase worktree " +
  "on the base branch of the working directory."

type Work = { readonly work_id?: string; readonly active_plan?: string; readonly session_ids?: readonly string[]; readonly status?: string }
type Ledger = { readonly event?: string; readonly profile?: string }

const omoDir = (host: QaHost) => join(host.env.work, ".opencode-omo")

/** Boulder 파일에서 이 세션(`opencode:<sessionID>`)의 작업이다. 파일이 없거나 아직 쓰는 중이면 없음이다. */
function sessionWork(host: QaHost, session: Session): Work | undefined {
  try {
    const state = JSON.parse(readFileSync(join(omoDir(host), "boulder.json"), "utf8")) as { readonly works?: Readonly<Record<string, Work>> }
    return Object.values(state.works ?? {}).find((work) => work.session_ids?.includes(`opencode:${session.sessionID}`))
  } catch {
    return undefined
  }
}

function ledger(host: QaHost): Ledger[] {
  const path = join(omoDir(host), "ulw-execute", "ledger.jsonl")
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Ledger)
}

/**
 * 스킬의 phase worktree가 갈라질 첫 커밋을 만든다. QA 작업 폴더는 커밋 없는 `git init` 상태이고 격리한 HOME에는 git 사용자가 없다.
 * 저장소 설정에 사용자를 두어 worker의 커밋도 되게 한다(linked worktree는 이 설정을 같이 쓴다). 실측: 사용자가 없으면 worker가
 * 커밋에서 멈추고 question 도구로 물어서("Commit identity") 실행이 기한을 넘겼다.
 */
async function firstCommit(host: QaHost) {
  await Bun.$`git -C ${host.env.work} config user.name qa`.quiet()
  await Bun.$`git -C ${host.env.work} config user.email qa@example.invalid`.quiet()
  await Bun.$`git -C ${host.env.work} commit -q --allow-empty -m init`.quiet()
}

function writePlan(host: QaHost, name: string) {
  mkdirSync(join(omoDir(host), "plans"), { recursive: true })
  writeFileSync(join(omoDir(host), "plans", `${name}.md`), [
    `# ${name}`, "", "## TODOs", "",
    `- [ ] 1. Create the file ${name}.txt in the repository root containing the single line ${name.toUpperCase()}`, "",
    `  Acceptance: \`cat ${name}.txt\` prints ${name.toUpperCase()}. Recommended task executor category: quick`, "",
  ].join("\n"))
}

/** 멈춤 상태가 이만큼 이어지면 더 바뀔 것이 없다고 본다. 자식이 끝난 뒤 opencode가 부모를 깨우기 전의 짧은 idle을 실패로 보지 않게 한다. */
const STALL_MS = 30_000

/**
 * 계속할 Boulder 작업이 있어도 계속 진행 훅이 다음 턴을 넣지 않는 이유이다(`src/ulw-execute/continuation.ts`). `continuation-cap-reached`는
 * 사용자 프롬프트가 올 때까지, `stale-signature`는 모델이 Boulder나 계획을 바꿀 때까지 이어진다. QA는 사용자 프롬프트를 더 보내지 않고,
 * 부모가 쉬고 자식이 돌지 않으면 아무도 그 파일을 바꾸지 않는다. 서버 로그의 건너뜀 줄에는 sessionID가 없다. 그래도 이 두 이유는
 * 계속할 작업이 있거나 계속 진행을 받은 세션(이 시나리오의 부모)에서만 난다. 실측: task 자식의 idle은 `not-continuable`로만 남았다.
 */
const HOLD_REASONS: ReadonlySet<string> = new Set(["continuation-cap-reached", "stale-signature"])

/**
 * 세션이 쉬고, task 자식이 돌지 않고, 계속 진행이 오지 않는다. 계속 진행이 오지 않는 경우는 두 가지이다. 이 세션의 계속할 Boulder 작업이
 * 없거나(`not-continuable`), 훅이 작업이 있는데도 `HOLD_REASONS`로 건너뛰었다. 코어도 부모를 깨우지 않는다.
 * 직계 자식만 본다. 기본 `task.max_depth`(1)에서는 자식의 `task`가 거부되므로 손자 task가 없다.
 */
async function stalled(host: QaHost, session: Session) {
  const [info, kids] = await Promise.all([
    host.client.session.get({ sessionID: session.sessionID }, host.options),
    children(host, session.sessionID),
  ])
  if (running(info.time) || kids.some((child) => running(child.time))) return false
  if (findContinuableBoulderWork(host.env.work, session.sessionID) === null) return true
  return (await skipReasons(host, "continuationSkips")).some((item) => HOLD_REASONS.has(item.reason))
}

/**
 * 이 세션의 작업이 `completed`가 될 때까지 기다린 뒤 세션이 쉴 때까지 기다린다. 작업이 끝나지 않은 채 멈춤 상태가 `STALL_MS` 동안
 * 이어지면 기한을 기다리지 않고 바로 실패한다. 그래야 하네스 재시도(`qa/e2e.ts`)가 스위트 기한 안에서 시간을 받는다.
 */
async function runToCompletion(host: QaHost, session: Session) {
  let stalledSince: number | undefined
  const outcome = await until(async () => {
    if (sessionWork(host, session)?.status === "completed") return "completed" as const
    if (!(await stalled(host, session))) {
      stalledSince = undefined
      return undefined
    }
    stalledSince ??= Date.now()
    return Date.now() - stalledSince >= STALL_MS ? "stalled" as const : undefined
  }, 1_380_000, host.options.signal)
  host.observations.outcome = outcome ?? "deadline"
  await host.idle(session)
  const work = sessionWork(host, session)
  host.observations.work = work
  host.observations.ledgerEvents = ledger(host).map((entry) => entry.event)
  host.observations.children = (await children(host, session.sessionID)).map((child) => child.agent)
  host.observations.deliverable = readdirSync(host.env.work).filter((name) => name.endsWith(".txt"))
  check(work !== undefined, "the Boulder file has no work for this session's opencode:<sessionID> key")
  check(outcome === "completed" && work.status === "completed", `the Boulder work did not reach completed (${outcome ?? "deadline"}): ${JSON.stringify(work)}`)
  return work
}

function planChecked(host: QaHost, work: Work) {
  const path = isAbsolute(work.active_plan ?? "") ? work.active_plan! : join(host.env.work, work.active_plan ?? "")
  const plan = readFileSync(path, "utf8")
  host.observations.plan = plan.slice(0, 1500)
  check(/^- \[x\] 1\./m.test(plan) && !/^- \[ \]/m.test(plan), "the plan's top-level checkbox is not [x]")
}

// E163: 최상위 checkbox 하나짜리 계획과 `/ulw-execute e163`. 모델이 Boulder 파일에 이 세션의 작업을 쓰고, worker를 `task`로 보내고,
// gate-reviewer가 검증하고, checkbox를 [x]로 바꾸고, ledger에 `task-completed`를 쓰고, 작업을 completed로 닫는다.
// 검증은 gate-reviewer 자식으로 본다. 게이트 기록의 ledger 이벤트 이름은 보지 않는다. 스킬은 그 이름을 정하지 않고(`DoneClaim`,
// `AdversarialVerify`는 JSON 객체 이름이다), 실측에서 모델은 실행마다 다른 이름을 썼다.
export async function e163(host: QaHost) {
  await firstCommit(host)
  writePlan(host, "e163")
  const session = await host.createSession()
  await host.plugin()
  await host.command(session, `e163. ${QUIET} For the independent AdversarialVerify use the harness's gate reviewer.`, "ulw-execute")
  const work = await runToCompletion(host, session)

  check(work.active_plan?.endsWith(".opencode-omo/plans/e163.md") === true, `the Boulder work does not point at the e163 plan: ${work.active_plan}`)
  planChecked(host, work)
  const agents = host.observations.children as readonly (string | undefined)[]
  check(agents.length >= 1, "the orchestrator dispatched no task child")
  check(agents.includes("gate-reviewer"), `no gate-reviewer child verified the work: ${JSON.stringify(agents)}`)
  const events = ledger(host).map((entry) => entry.event)
  check(events.includes("task-completed"), `the ledger has no task-completed entry: ${JSON.stringify(events)}`)
}

// E164: E163과 같지만 `--light`. light의 핵심만 본다: `run-start`에 `"profile": "light"`가 있고, `final-verification`이 있고, 체크박스별
// 게이트 기록(`done-claim`, `adversarial-verify`)이 없다. 다른 기록(`task-completed` 등)은 보지 않는다. 원문의 Completion 절과 Phase 2
// 문장은 light 예외 없이 ledger 기록을 지시하므로 "두 종류만" 판정은 원문이 정하지 않는다.
// 부정 검사의 한계: 스킬은 게이트 기록의 이벤트 이름을 정하지 않는다. 이 검사는 위의 두 이름만 잡는다. light 실행이 게이트 기록을 다른
// 이름(예: `verifier-verdict`)으로 쓰면 잡지 못한다. 그래서 이 검사만으로 "light는 체크박스별 게이트를 건너뛴다"를 보장하지 않는다.
export async function e164(host: QaHost) {
  await firstCommit(host)
  writePlan(host, "e164")
  const session = await host.createSession()
  await host.plugin()
  await host.command(session, `e164 --light. ${QUIET}`, "ulw-execute")
  const work = await runToCompletion(host, session)

  planChecked(host, work)
  const entries = ledger(host)
  const events = entries.map((entry) => entry.event)
  check(entries.some((entry) => entry.event === "run-start" && entry.profile === "light"), `the run-start entry has no "profile": "light": ${JSON.stringify(events)}`)
  check(events.includes("final-verification"), `the light ledger has no final-verification entry: ${JSON.stringify(events)}`)
  check(!events.includes("done-claim") && !events.includes("adversarial-verify"), `the light ledger holds per-checkbox gate entries: ${JSON.stringify(events)}`)
}

// E165: 계획이 없는 디렉터리에서 `/ulw-execute <요청>`. 모델은 No-plan bootstrap으로 ulw-plan 계획을 `.opencode-omo/plans/` 아래에
// 만들고, Boulder 작업이 그 계획을 가리킨다. 모델이 plan-consultant·plan-reviewer를 부르면 plan 게이트가 거부한다(omo와 같음, ulw-execute 뒤).
export async function e165(host: QaHost) {
  await firstCommit(host)
  const session = await host.createSession()
  await host.plugin()
  await host.command(session, `Create the file e165.txt in the repository root containing the single line E165. ${QUIET}`, "ulw-execute")
  const work = await runToCompletion(host, session)

  const plans = readdirSync(join(omoDir(host), "plans")).filter((name) => name.endsWith(".md"))
  host.observations.plans = plans
  check(plans.length >= 1, "the bootstrap wrote no plan under .opencode-omo/plans/")
  check(plans.some((name) => work.active_plan?.endsWith(`.opencode-omo/plans/${name}`)), `the Boulder work does not point at the generated plan: ${work.active_plan}`)
  planChecked(host, work)
  const results = await taskResults(host, session, "tasks")
  const planAgents = (await children(host, session.sessionID)).filter((child) => child.agent === "plan-consultant" || child.agent === "plan-reviewer")
  host.observations.planGate = results.filter((result) => result.text.includes("plan-gated") || result.text.includes("plan-consultant") || result.text.includes("plan-reviewer"))
    .map((result) => ({ status: result.status, text: result.text.slice(0, 300) }))
  check(planAgents.length === 0, `a plan agent ran after ulw-execute: ${JSON.stringify(planAgents.map((child) => child.agent))}`)
}
