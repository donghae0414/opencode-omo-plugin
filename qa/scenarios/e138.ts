import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { children, once, onceTool } from "./e113.ts"

// E138~E143은 ulw-loop 엔진과 `ulw_loop` 도구(PR A)를 실제 opencode serve에서 본다. 모델이 도구를 정확히 한 번 부르도록 인자를 JSON으로
// 준다. 판정은 모델의 답이 아니라 도구 결과(envelope JSON), `.opencode-omo/ulw-loop/` 파일, 세션 목록으로 한다.

type Envelope = {
  readonly ok: boolean
  readonly operation: string
  readonly result?: Record<string, unknown> & {
    readonly binding?: { readonly sessionId?: string }
    readonly goal?: { readonly id?: string }
    readonly plan?: { readonly goals?: readonly { readonly id: string; readonly title: string }[] }
  }
  readonly nextActions?: readonly string[]
  readonly error?: { readonly code: string; readonly message: string }
}

const ulw = (args: Readonly<Record<string, unknown>>) => onceTool("ulw_loop", args)

type ToolPart = { readonly name: string; readonly state: { readonly status: string; readonly input?: unknown; readonly content?: unknown } }

const partText = (content: unknown) => Array.isArray(content)
  ? content.flatMap((part: unknown) => typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? [part.text] : []).join("\n")
  : String(content)

function envelopeOf(text: string): Envelope | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null && "operation" in value && "ok" in value ? value as Envelope : undefined
  } catch {
    return undefined
  }
}

/**
 * 세션의 `ulw_loop` 결과를 순서대로 envelope로 읽는다. opencode 2.5.1은 플러그인 도구를 직접 호출과 Code Mode `execute` 양쪽에 둔다. 모델은
 * 둘 중 하나를 고른다(실측: 첫 E138 실행에서 모델이 `tools.ulw_loop(...)`를 부르는 프로그램을 썼고, 프로그램이 돌려준 값은 같은
 * envelope JSON이었다). 그래서 직접 호출의 결과와 `ulw_loop`를 부르는 `execute` 프로그램의 결과를 모두 읽는다.
 */
async function envelopes(host: QaHost, session: Pick<Session, "sessionID">, label: string, via: "any" | "direct" | "execute" = "any") {
  const parts = (await host.transcript(session, label)).flatMap((message) => message.type === "assistant"
    ? (message.content as readonly unknown[]).filter((part): part is ToolPart => typeof part === "object" && part !== null &&
      "type" in part && part.type === "tool")
    : [])
  const found = parts.flatMap((part) => {
    const direct = part.name === "ulw_loop"
    const program = part.name === "execute" && JSON.stringify(part.state.input ?? "").includes("ulw_loop")
    if (!(direct && via !== "execute") && !(program && via !== "direct")) return []
    check(part.state.status === "completed", `${part.name} did not complete: ${JSON.stringify(part.state)}`)
    const envelope = envelopeOf(partText(part.state.content))
    return envelope === undefined ? [] : [{ via: direct ? "direct" : "execute", envelope }]
  })
  host.observations[label] = found
  return found.map((item) => item.envelope)
}

const planDir = (host: QaHost, sessionID: string) => join(host.env.work, ".opencode-omo", "ulw-loop", sessionID)

/** 계획을 만들고 첫 목표를 시작한다. 시작한 목표의 id를 돌려준다. */
async function startPlan(host: QaHost, session: Session, brief: string) {
  await host.prompt(session, ulw({ operation: "create-goals", args: { brief } }))
  await host.prompt(session, ulw({ operation: "complete-goals" }))
  const [created, started] = await envelopes(host, session, "start")
  check(created?.ok === true, `create-goals failed: ${JSON.stringify(created)}`)
  const goalId = started?.result?.goal?.id
  check(started?.ok === true && typeof goalId === "string", `complete-goals did not start a goal: ${JSON.stringify(started)}`)
  return goalId
}

// E138: 모델이 `ulw_loop`로 create-goals와 status를 부른다. 계획은 `.opencode-omo/ulw-loop/<sessionID>/goals.json`에 있고 status의 binding은 그 세션이다.
export async function e138(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()

  await host.prompt(session, ulw({ operation: "create-goals", args: { brief: "- a\n- b" } }))
  await host.prompt(session, ulw({ operation: "status" }))

  const [created, status] = await envelopes(host, session, "parent")
  check(created?.ok === true && created.operation === "create-goals", `create-goals failed: ${JSON.stringify(created)}`)
  const goals = join(planDir(host, session.sessionID), "goals.json")
  check(existsSync(goals), `${goals} does not exist`)
  check(status?.ok === true && status.operation === "status" && Array.isArray(status.nextActions),
    `status is not a success envelope: ${JSON.stringify(status)}`)
  check(status.result?.binding?.sessionId === session.sessionID,
    `status is bound to ${status.result?.binding?.sessionId}, not ${session.sessionID}`)
  check(status.result?.plan?.goals?.length === 2, `the plan does not have the two goals of the brief: ${JSON.stringify(status.result?.plan)}`)
}

// E139: Code Mode `execute` 프로그램 안에서 `ulw_loop`로 계획을 만들고 status를 돌려준다. 프로그램은 직접 호출과 같은 envelope를 받는다.
// `full_codemode`를 켠다(E130_CONFIG). 실측(첫 E139 실행): 이 설정에서는 모델에게 플러그인 도구가 `execute` 안에만 있어서 모델이 직접 호출을 하지
// 못한다. 그래서 프로브가 기록한 `execute.after`로 비교한다. 안쪽 `ulw_loop` 호출의 `content`는 직접 호출이 모델에게 주는 본문이고,
// 바깥 `execute`의 `output.output`은 프로그램이 돌려준 값이다(실측: 안쪽 호출에는 `output`이 없고, 바깥 값은 본문 문자열이었다). 프로브는
// 본문의 끝 2000자와 전체 길이를 남긴다.
export async function e139(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  await host.prompt(session, "Use the execute tool exactly once. In that one program, call the ulw_loop tool with " +
    `${JSON.stringify({ operation: "create-goals", args: { brief: "- codemode goal" } })}, then call the ulw_loop tool with ` +
    `${JSON.stringify({ operation: "status" })}, and return the status result unchanged. Do not call the ulw_loop tool outside the program. ` +
    "After the execute call returns, end your turn.")
  check((await envelopes(host, session, "directInProgram", "direct")).length === 0, "the model called ulw_loop outside the program")
  check(existsSync(join(planDir(host, session.sessionID), "goals.json")), "the program did not create the session plan")
  const program = (await envelopes(host, session, "program", "execute")).at(-1)
  check(program?.ok === true && program.operation === "status" && program.result?.binding?.sessionId === session.sessionID &&
    Array.isArray(program.nextActions), `the execute program did not get the status envelope: ${JSON.stringify(program)}`)

  const events = await host.toolEvents(session, "toolEvents")
  const completed = (tool: string, codemode: boolean) =>
    events.filter((event) => event.hook === "after" && event.tool === tool && event.codemode === codemode && event.status === "completed")
  const inner = completed("ulw_loop", true)
  check(inner.length === 2, `the probe saw ${inner.length} completed ulw_loop calls inside the program, not 2`)
  const outer = completed("execute", false).at(-1)
  const returned = outer?.output !== null && typeof outer?.output === "object" && "output" in outer.output ? outer.output.output : outer?.output
  const value = typeof returned === "string" ? envelopeOf(returned) : envelopeOf(JSON.stringify(returned))
  check(value?.ok === true && value.operation === "status" && Array.isArray(value.nextActions) && value.result?.binding?.sessionId === session.sessionID,
    `the program value is not the status envelope: ${JSON.stringify(returned)?.slice(0, 500)}`)
  const direct = inner.at(-1)!
  const length = (direct as { readonly contentLength?: number }).contentLength
  const body = JSON.stringify(value, null, 2)
  check(length === body.length && body.endsWith(partText(direct.content)),
    `the direct status body (${length} chars) is not the program value (${body.length} chars)`)
  host.observations.directVsProgram = { directLength: length, programLength: body.length }
}

// E140: recordEvidence의 artifact가 없으면 엔진의 오류 코드가 envelope로 온다.
export async function e140(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const goalId = await startPlan(host, session, "- a\n- b")

  await host.prompt(session, ulw({ operation: "record-evidence", args: {
    goalId, criterionId: "C001", status: "pass", evidence: "E140 proof", artifacts: [".opencode-omo/evidence/e140/missing.txt"],
  } }))
  const recorded = (await envelopes(host, session, "record")).at(-1)
  check(recorded?.ok === false && recorded.operation === "record-evidence" && recorded.error?.code === "ULW_LOOP_EVIDENCE_ARTIFACT_MISSING",
    `record-evidence did not report the missing artifact: ${JSON.stringify(recorded)}`)
}

const E141_OBJECTIVE = "E141 driver goal objective"

// E141: `create_goal` 뒤 첫 목표를 complete로 checkpoint한다. ledger의 checkpoint 항목에 그 세션 goal의 스냅샷이 있다(C6).
export async function e141(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, onceTool("create_goal", { objective: E141_OBJECTIVE }))
  const goalId = await startPlan(host, session, "- a\n- b")
  for (const criterionId of ["C001", "C002", "C003"])
    await host.prompt(session, ulw({ operation: "record-evidence", args: { goalId, criterionId, status: "pass", evidence: `E141 ${criterionId} proof` } }))

  await host.prompt(session, ulw({ operation: "checkpoint", args: { goalId, status: "complete", evidence: "E141 checkpoint proof" } }))
  const checkpoint = (await envelopes(host, session, "checkpoint")).at(-1)
  check(checkpoint?.ok === true && checkpoint.operation === "checkpoint", `checkpoint failed: ${JSON.stringify(checkpoint)}`)
  const ledger = readFileSync(join(planDir(host, session.sessionID), "ledger.jsonl"), "utf8").trim().split("\n")
    .map((line) => JSON.parse(line) as { readonly kind?: string; readonly codexGoal?: { readonly goal?: Record<string, unknown> } })
  const snapshots = ledger.flatMap((entry) => entry.codexGoal?.goal === undefined ? [] : [entry.codexGoal.goal])
  host.observations.ledgerSnapshots = snapshots
  // goal 상태는 보지 않는다. 모델이 중간에 `update_goal`로 goal을 끝낼 수 있다(실측: E141 두 번째 시도의 스냅샷은 `complete`).
  check(snapshots.some((goal) => goal.objective === E141_OBJECTIVE && goal.sessionID === session.sessionID),
    `the ledger lacks the session goal snapshot: ${JSON.stringify(snapshots)}`)
}

const DAY_MS = 86_400_000

// E142: 31일 지난 `.opencode-omo/evidence/old/`는 세션 시작 때 지워진다. 링크 폴더와 그 대상은 남는다. `evidence_retention_days: 0`이면 남는다.
// 단계마다 opencode.json의 플러그인 옵션을 바꾸고 서버를 다시 시작한다(E84와 같은 방법).
export async function e142(host: QaHost) {
  const evidence = join(host.env.work, ".opencode-omo", "evidence")
  const old = join(evidence, "old")
  const recent = join(evidence, "recent")
  const target = join(host.env.root, "e142-link-target")
  const linked = join(evidence, "linked")
  const at = new Date(Date.now() - 31 * DAY_MS)
  for (const dir of [old, recent, target]) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "capture.txt"), "E142\n")
  }
  for (const path of [join(old, "capture.txt"), old, join(target, "capture.txt"), target]) utimesSync(path, at, at)
  symlinkSync(target, linked)
  const file = join(host.env.root, "config", "opencode", "opencode.json")
  const base = JSON.parse(readFileSync(file, "utf8")) as { readonly plugins: readonly unknown[] }
  const off = { ...base, plugins: base.plugins.map((entry) => typeof entry === "string" && !entry.startsWith("-") ?
    { package: entry, options: { evidence_retention_days: 0 } } : entry) }

  // when: 보존 0으로 세션을 시작하고 턴 하나를 끝낸다
  await host.restart({ afterStop: () => writeFileSync(file, JSON.stringify(off)) })
  await host.plugin()
  const quiet = await host.createSession()
  await host.prompt(quiet, "Reply with the single word E142-OFF and use no tools.")
  host.observations.afterOff = { old: existsSync(old), recent: existsSync(recent), linked: existsSync(linked) }
  check(existsSync(old), "evidence_retention_days 0 still removed the old folder")

  // when: 기본 옵션(30일)으로 세션을 시작한다
  await host.restart({ afterStop: () => writeFileSync(file, JSON.stringify(base)) })
  await host.plugin()
  await host.createSession()
  const removed = await until(async () => existsSync(old) ? undefined : true, 30_000, host.options.signal)
  host.observations.afterDefault = { old: existsSync(old), recent: existsSync(recent), linked: existsSync(linked), target: existsSync(target) }
  check(removed === true, "the 31-day-old folder was not removed at session start")
  check(existsSync(join(recent, "capture.txt")), "the recent folder was removed")
  check(lstatSync(linked).isSymbolicLink() && existsSync(join(target, "capture.txt")), "the linked folder or its target was removed")
}

// E143: `task` 자식이 `ulw_loop`를 부르면 자식 id로 묶인다. 자식은 부모 계획을 읽지 않고 자기 계획을 만든다(C5).
export async function e143(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, ulw({ operation: "create-goals", args: { brief: "- parent goal" } }))

  await host.prompt(session, once({ category: "quick", run_in_background: false, prompt:
    `Call the ulw_loop tool exactly once with ${JSON.stringify({ operation: "status" })}. Then call the ulw_loop tool exactly once with ` +
    `${JSON.stringify({ operation: "create-goals", args: { brief: "- child goal" } })}. Then call the ulw_loop tool exactly once with ` +
    `${JSON.stringify({ operation: "status" })}. Then reply with the single word E143-CHILD-DONE.` }))
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  const results = await envelopes(host, { sessionID: child.id }, "child")
  const statuses = results.filter((envelope) => envelope.operation === "status")
  const before = statuses[0]
  const after = statuses.at(-1)
  check(before?.ok === false && before.error?.code === "ULW_LOOP_PLAN_MISSING",
    `the child status before its own plan is not plan-missing (it read the parent plan?): ${JSON.stringify(before)}`)
  check(existsSync(join(planDir(host, child.id), "goals.json")), "the child plan is not under the child session id")
  check(after?.ok === true && after.result?.binding?.sessionId === child.id,
    `the child status is bound to ${after?.result?.binding?.sessionId}, not ${child.id}`)
  check(after.result?.plan?.goals?.[0]?.title === "child goal", `the child status shows another plan: ${JSON.stringify(after.result?.plan)}`)
  const parentPlan = JSON.parse(readFileSync(join(planDir(host, session.sessionID), "goals.json"), "utf8")) as { readonly goals: readonly { readonly title: string }[] }
  check(parentPlan.goals.length === 1 && parentPlan.goals[0]?.title === "parent goal", "the parent plan changed")
}
