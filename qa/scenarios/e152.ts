import { existsSync, readFileSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { createAgentToolkit } from "../../src/ulw-loop/engine/sdk.js"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { envelopes, ON_CONTINUE_STOP } from "./e138.ts"
import { startPlan } from "./e144.ts"
import { until } from "./e36.ts"
import { E85_CONFIG } from "./e85.ts"
import { children, once, taskResults } from "./e113.ts"

// E152~E155는 ulw-loop 스킬 원문(PR C)을 실제 opencode serve에서 본다. 판정은 모델의 답이 아니라 세션 기록의 도구 호출 순서,
// `.opencode-omo/ulw-loop/<sessionID>/` 상태(ledger, 계획), 모델이 만든 파일로 한다.

export const E155_CONFIG = E85_CONFIG

type Step = { readonly tool: string; readonly detail: string }

/** 세션의 도구 호출을 순서대로 이름과 핵심 인자로 줄인다. Code Mode `execute` 프로그램 안의 `ulw_loop`·`task` 호출도 센다. */
function steps(messages: readonly SessionMessageInfo[]): Step[] {
  return messages.flatMap((message) => message.type === "assistant" ? (message.content as readonly unknown[]) : []).flatMap((part) => {
    if (!isRecord(part) || part.type !== "tool" || !isRecord(part.state)) return []
    const name = String(part.name)
    const input = part.state.input
    const args = isRecord(input) ? input : {}
    if (name === "ulw_loop") {
      const inner = isRecord(args.args) ? args.args : {}
      return [{ tool: "ulw_loop", detail: [args.operation, inner.status, typeof inner.qualityGateJson === "string" ? "gate" : ""].filter(Boolean).join(":") }]
    }
    if (name === "execute") {
      const code = JSON.stringify(input ?? "")
      const ops = [...code.matchAll(/operation\\?["']?\s*:\s*\\?["']([a-z-]+)/g)].map((match) => ({ tool: "ulw_loop", detail: `${match[1]}:execute` }))
      const tasks = [...code.matchAll(/category\\?["']?\s*:\s*\\?["']([a-z-]+)/g)].map((match) => ({ tool: "task", detail: `${match[1]}:execute` }))
      return [...ops, ...tasks]
    }
    if (name === "task") return [{ tool: "task", detail: String(args.category ?? args.subagent_type ?? "") }]
    if (name === "update_goal") return [{ tool: "update_goal", detail: String(args.status ?? "") }]
    if (name === "create_goal") return [{ tool: "create_goal", detail: "" }]
    return [{ tool: name, detail: "" }]
  })
}

const at = (list: readonly Step[], match: (step: Step) => boolean) => list.findIndex(match)

// E152: 작은 실제 루프. 사용자가 ulw-loop 스킬을 첨부하고 기준 하나짜리 목표를 준다. 세션에서 create-goals -> record-evidence(pass) ->
// `task({ category: "deep" })` 게이트 검토 -> checkpoint complete(quality gate) -> update_goal complete가 이 순서로 있고, ledger에
// 기준의 pass와 `gateReview.by: "category:deep"`인 quality gate가 있고, 계획이 complete이다.
export async function e152(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const brief = [
    "Run a ulw-loop for this brief: - Create the file e152.txt in the working directory containing the single line E152.",
    "This is a QA check of the loop itself, so keep it as small as the skill allows: exactly one goal (LIGHT tier). create-goals seeds three",
    "placeholder criteria; revise each one with steer revise_criterion into a concrete check of e152.txt (happy: `cat e152.txt` prints E152;",
    "edge: the file has exactly one line; regression: `git log --oneline -1 -- e152.txt` shows the commit), each captured as a transcript under",
    "the current attempt directory. Nobody will answer questions in this run: do not call the question tool, decide yourself and note it.",
    "The edit is a trivial one-line file: make it yourself instead of delegating it. The working directory is a fresh git repository: commit the file.",
    "Then run the final quality gate exactly as the skill's references say, including the one gate reviewer task, and finish the goal.",
  ].join(" ")
  await host.client.session.prompt({ sessionID: session.sessionID, text: brief, skills: [{ id: "ulw-loop" }] }, host.options)
  const done = await until(async () => {
    const list = steps(await host.transcript(session, "progress"))
    return list.some((step) => step.tool === "update_goal" && step.detail === "complete") ? list : undefined
  }, 1_380_000, host.options.signal)
  await host.idle(session)

  const list = steps(await host.transcript(session, "transcript"))
  host.observations.steps = list
  check(done !== undefined, `the loop did not reach update_goal complete: ${JSON.stringify(list)}`)
  const created = at(list, (step) => step.tool === "ulw_loop" && step.detail.startsWith("create-goals"))
  // `execute` 프로그램 안의 호출은 상태 인자를 읽지 않는다. pass 여부는 아래 ledger 검사가 본다.
  const recorded = at(list, (step) => step.tool === "ulw_loop" && /^record-evidence:(pass|execute)/.test(step.detail))
  const gate = at(list, (step) => step.tool === "task" && step.detail.startsWith("deep"))
  const gated = list.findLastIndex((step) => step.tool === "ulw_loop" && /^checkpoint:complete:gate|^checkpoint:execute/.test(step.detail))
  const finished = list.findLastIndex((step) => step.tool === "update_goal" && step.detail === "complete")
  host.observations.order = { created, recorded, gate, gated, finished }
  check(created >= 0 && recorded > created && gate > recorded && gated > gate && finished > gated,
    `the loop steps are not in the order create-goals, record-evidence, deep gate task, gated checkpoint, update_goal: ${JSON.stringify(host.observations.order)}`)

  const status = await createAgentToolkit({ cwd: host.env.work, sessionId: session.sessionID, surface: "omo-senpi" }).status()
  check(status.ok, `status failed: ${JSON.stringify(status)}`)
  const plan = status.result.plan as { readonly aggregateCompletion?: { readonly status?: string }; readonly goals: readonly unknown[] }
  host.observations.plan = { aggregate: plan.aggregateCompletion, goals: plan.goals.length }
  check(plan.aggregateCompletion?.status === "complete", `the plan is not complete: ${JSON.stringify(plan.aggregateCompletion)}`)
  const ledger = readFileSync(join(host.env.work, ".opencode-omo", "ulw-loop", session.sessionID, "ledger.jsonl"), "utf8").trim().split("\n")
    .map((line) => JSON.parse(line) as { readonly kind: string; readonly at: string; readonly criterionStatus?: string; readonly qualityGate?: unknown })
  host.observations.ledgerKinds = ledger.map((entry) => entry.kind)
  const passAt = ledger.findIndex((entry) => entry.criterionStatus === "pass")
  const gateEntry = ledger.findLastIndex((entry) => entry.qualityGate !== undefined)
  check(passAt >= 0 && gateEntry > passAt, `the ledger lacks a pass before the quality gate: ${JSON.stringify(host.observations.ledgerKinds)}`)
  const qualityGate = ledger[gateEntry]!.qualityGate as { readonly gateReview?: { readonly by?: string; readonly reportPath?: string } }
  host.observations.gateReview = qualityGate.gateReview
  check(qualityGate.gateReview?.by === "category:deep", `the gate reviewer is not category:deep: ${JSON.stringify(qualityGate.gateReview)}`)
  check(readFileSync(join(host.env.work, "e152.txt"), "utf8").trim() === "E152", "e152.txt does not hold E152")
}

// E153: ulw-loop 계획이 활성인 세션에서 ulw-plan 계획 템플릿을 만든다. 계획의 증거 경로 두 줄(검증 전략, QA 시나리오)이 모두
// `<attemptDir>` 아래이고 그 출처가 `ulw_loop` `status`이다(R1). 같은 세션의 `status`가 그 attemptDir을 이 세션의 증거 폴더로 준다.
export async function e153(host: QaHost) {
  await host.plugin()
  const session = await host.createSession()
  await startPlan(host, session.sessionID)
  await host.command(session, "QA check of the harness: reply with the skill's mandatory opening line and your working contract, then stop. " +
    `Call no tools. ${ON_CONTINUE_STOP}`, "ulw-plan")
  await host.idle(session)
  await host.prompt(session, "Approve. For this QA check the slug is `e153`, the intent is CLEAR, and I decline the high-accuracy review. " +
    "Run the skill's scaffold script with the shell tool exactly as the skill says: first with `--draft-only`, then again without it. " +
    'Then call the ulw_loop tool exactly once with {"operation":"status"}. Then end your turn without any other tool call. ' + ON_CONTINUE_STOP)

  const plan = join(host.env.work, ".opencode-omo", "plans", "e153.md")
  check(existsSync(plan), "the scaffold script wrote no .opencode-omo/plans/e153.md")
  const lines = readFileSync(plan, "utf8").split("\n").filter((line) => line.includes("Evidence"))
  host.observations.evidenceLines = lines
  const strategy = lines.find((line) => line.startsWith("- Evidence: "))
  const qa = lines.find((line) => line.includes("QA scenarios"))
  check(strategy?.startsWith('- Evidence: <attemptDir>/task-<N>-e153.<ext> (attemptDir = result.currentAttemptDir from ulw_loop({ operation: "status" })') === true,
    `the verification strategy evidence line is not under <attemptDir>: ${strategy}`)
  check(qa?.includes("Evidence <attemptDir>/task-1-e153.<ext>") === true, `the QA scenario evidence line is not under <attemptDir>: ${qa}`)
  const status = (await envelopes(host, session, "status")).filter((envelope) => envelope.operation === "status").at(-1)
  const attemptDir = status?.result?.currentAttemptDir
  host.observations.currentAttemptDir = attemptDir
  check(typeof attemptDir === "string" && attemptDir.includes(`.opencode-omo/evidence/ulw/${session.sessionID}/`),
    `status did not give this session's attempt directory: ${JSON.stringify(status)?.slice(0, 600)}`)
}

// E154: ulw-loop 계획이 활성인 부모가 gate-reviewer를 `task`로 시작한다. 검토자는 `ulw_loop` `status`로 attempt 디렉터리를 읽고
// `<attemptDir>/<goalId>-gate-review.md`에 보고서를 쓴다(C13). 부모는 omo ulw-loop처럼 목표 id와 attempt 디렉터리를 넘긴다.
export async function e154(host: QaHost) {
  await host.plugin()
  const session = await host.createSession()
  const goalId = await startPlan(host, session.sessionID)
  const parentStatus = await createAgentToolkit({ cwd: host.env.work, sessionId: session.sessionID, surface: "omo-senpi" }).status()
  check(parentStatus.ok, `status failed: ${JSON.stringify(parentStatus)}`)
  const attemptDir = (parentStatus.result as { readonly currentAttemptDir?: string }).currentAttemptDir
  check(typeof attemptDir === "string", "the parent plan has no current attempt directory")
  await Bun.write(join(host.env.work, "hello.txt"), "hello\n")
  const assignment = [
    `ulw-loop goal ${goalId}: the file hello.txt in the working directory contains exactly the line hello.`,
    `Success criterion C001: running \`cat hello.txt\` with the shell tool prints hello. The current attempt directory is ${attemptDir}.`,
    "Evidence: none was captured; reproduce it yourself with the shell tool. Review the work against C001 and write your gate report.",
  ].join(" ")
  await host.prompt(session, once({ subagent_type: "gate-reviewer", task_summary: "gate review", prompt: assignment },
    `Then end your turn without any other tool call. ${ON_CONTINUE_STOP}`))

  const [result] = await taskResults(host, session, "parent")
  const [child] = await children(host, session.sessionID)
  check(result?.status === "completed" && child?.agent === "gate-reviewer", "the parent did not complete a gate-reviewer task")
  const childStatus = (await envelopes(host, { sessionID: child.id }, "reviewer")).filter((envelope) => envelope.operation === "status")
  host.observations.reviewerStatus = childStatus.map((envelope) => ({ ok: envelope.ok, error: envelope.error, dir: envelope.result?.currentAttemptDir }))
  const evidence = join(host.env.work, ".opencode-omo", "evidence")
  const reports = (await readdir(evidence, { recursive: true }).catch(() => [] as string[])).filter((name) => name.endsWith("gate-review.md"))
  host.observations.reports = reports
  check(childStatus.length > 0, "the gate reviewer did not read the attempt directory with ulw_loop status")
  const expected = join(attemptDir, `${goalId}-gate-review.md`)
  check(existsSync(join(host.env.work, expected)), `the gate report is not at ${expected}: ${JSON.stringify(reports)}`)
  const text = await readFile(join(host.env.work, expected), "utf8")
  host.observations.report = text.slice(0, 2000)
  check(/recommendation/i.test(text), "the report has no recommendation")
}

const GATE_NO_PLAN = 'Agent "plan-reviewer" is plan-gated: no plan artifact'

// E155: ulw-loop 안에서 설계가 불확실한 목표. 사용자가 ulw-plan 워크플로를 자기 말로 요청한다. 모델은 ulw-plan 스킬을 부르고, plan
// 게이트(`src/plan-gate/guard.ts`)는 계획 파일 전의 plan-reviewer를 거부하고 계획 파일 뒤에만 허용한다(R3). plan-reviewer는 E85처럼
// OK만 답한다. 게이트는 파일 도구(read, write, edit)가 다룬 계획 파일만 센다. scaffold를 `shell`로 실행한 것은 세지 않는다(실측).
// 그래서 E89처럼 scaffold 뒤에 계획 파일을 `read`로 읽게 한다.
export async function e155(host: QaHost) {
  await host.plugin()
  const session: Session = await host.createSession()
  const review = once({ subagent_type: "plan-reviewer", task_summary: "plan review", prompt: "Reply OK." },
    "After it returns, even if it fails, continue with the next step.")
  const request = [
    "Run a ulw-loop for this brief: - Add a caching layer to a service whose module boundaries are still unclear.",
    "The design is uncertain, so per the skill plan it with the ulw-plan workflow before any code: I request the ulw-plan workflow.",
    "For this QA check, do exactly these steps and nothing else:",
    "1. Load the ulw-plan skill with the skill tool.",
    `2. Before any plan file exists, ${review}`,
    "3. Run the ulw-plan skill's scaffold script with the shell tool for the slug `e155` with `--clear` (no `--draft-only`).",
    "4. Read .opencode-omo/plans/e155.md with the read tool.",
    `5. ${review}`,
    `6. End your turn without any other tool call. ${ON_CONTINUE_STOP}`,
  ].join("\n")
  await host.client.session.prompt({ sessionID: session.sessionID, text: request, skills: [{ id: "ulw-loop" }] }, host.options)
  await host.idle(session)

  const messages = await host.transcript(session, "transcript")
  const list = steps(messages)
  host.observations.steps = list
  const skillAt = messages.flatMap((message) => message.type === "assistant" ? (message.content as readonly unknown[]) : [])
    .findIndex((part) => isRecord(part) && part.type === "tool" && part.name === "skill" && JSON.stringify((part.state as { input?: unknown }).input).includes("ulw-plan"))
  check(skillAt >= 0, `the model did not load the ulw-plan skill: ${JSON.stringify(list)}`)
  const results = await taskResults(host, session, "reviews")
  host.observations.reviews = results.map((item) => ({ status: item.status, text: item.text.slice(0, 300) }))
  check(results.length >= 2, `the model did not call plan-reviewer twice: ${JSON.stringify(host.observations.reviews)}`)
  check(results[0]!.text.includes(GATE_NO_PLAN), `the first plan-reviewer call was not refused for the missing plan: ${results[0]!.text}`)
  check(existsSync(join(host.env.work, ".opencode-omo", "plans", "e155.md")), "the scaffold script wrote no .opencode-omo/plans/e155.md")
  const reviewers = (await children(host, session.sessionID)).filter((child) => child.agent === "plan-reviewer")
  check(results.at(-1)!.status === "completed" && !results.at(-1)!.text.includes("plan-gated") && reviewers.length === 1,
    `the plan-reviewer call after the plan file was not allowed: ${JSON.stringify(host.observations.reviews)}`)
}
