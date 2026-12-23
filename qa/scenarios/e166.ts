import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { running } from "../../src/ulw-loop/continuation.ts"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { children, firstUserText } from "./e113.ts"

// E166·E167은 review-work 스킬 원문(senpi 빌드 변환본)을 실제 opencode serve에서 본다. 사용자는 스킬 이름만 말하고, 모델이 `skill` 도구로
// 스킬을 불러온다. 판정은 모델의 도구 호출(`skill`, `shell`), 자식 세션과 그 첫 프롬프트, 마지막 답의 판정 줄로 한다.

export const QUIET = "Nobody will answer questions in this run: do not call the question tool. Review the last commit in place, " +
  "in this working directory (no pull request, no extra worktree)."

// 스킬의 판정 형식을 모두 받는다. Phase 4 보고서 틀의 `Overall Verdict: PASSED`(실측: E166 첫 실행의 모델은 이 형식으로 답했다),
// Phase 1의 `REVIEW FAILED`, verdict_logic의 `REVIEW PASSED` / `REVIEW FAILED - criteria not met`이다. 굵은 글씨 표시(`**`)도 받는다.
const VERDICT = /(?:Overall Verdict:|REVIEW)[\s*]*(PASSED|FAILED|INCONCLUSIVE)/

/** 멈춤 상태가 이만큼 이어지면 더 바뀔 것이 없다고 본다. 자식이 끝난 뒤 opencode가 부모를 깨우기 전의 짧은 idle을 실패로 보지 않게 한다. */
const STALL_MS = 30_000

function lastAnswer(messages: readonly SessionMessageInfo[]) {
  const answers = messages.flatMap((message) => message.type === "assistant"
    ? [message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")]
    : []).filter((text) => text.trim() !== "")
  return answers.at(-1) ?? ""
}

/**
 * 검토할 작업을 커밋으로 만든다. 스킬은 `git diff HEAD~1`로 바뀐 파일을 모은다. 그래서 첫 커밋과 작업 커밋 두 개를 둔다.
 * 격리한 HOME에는 git 사용자가 없으므로 저장소 설정에 둔다(E163과 같음).
 */
export async function commitWork(host: QaHost, content: string) {
  const work = host.env.work
  await Bun.$`git -C ${work} config user.name qa`.quiet()
  await Bun.$`git -C ${work} config user.email qa@example.invalid`.quiet()
  await Bun.$`git -C ${work} commit -q --allow-empty -m init`.quiet()
  writeFileSync(join(work, "hello.txt"), content)
  await Bun.$`git -C ${work} add hello.txt`.quiet()
  await Bun.$`git -C ${work} commit -q -m ${"add hello.txt"}`.quiet()
}

/**
 * 부모의 마지막 답에 판정 줄이 생길 때까지 기다린다. gate reviewer는 백그라운드 자식이므로 부모는 자식을 시작한 뒤 쉬고, 자식의 보고가
 * 부모를 다시 깨운다. 부모와 자식이 모두 쉬는데 판정 줄이 없는 상태가 `STALL_MS` 동안 이어지면 기한을 기다리지 않고 실패한다.
 */
export async function review(host: QaHost, session: Session, text: string) {
  await host.client.session.prompt({ sessionID: session.sessionID, text }, host.options)
  let stalledSince: number | undefined
  const outcome = await until(async () => {
    const [info, kids, messages] = await Promise.all([
      host.client.session.get({ sessionID: session.sessionID }, host.options),
      children(host, session.sessionID),
      host.client.session.context({ sessionID: session.sessionID }, host.options),
    ])
    if (running(info.time) || kids.some((child) => running(child.time))) {
      stalledSince = undefined
      return undefined
    }
    if (VERDICT.test(lastAnswer(messages))) return "verdict" as const
    stalledSince ??= Date.now()
    return Date.now() - stalledSince >= STALL_MS ? "stalled" as const : undefined
  }, 840_000, host.options.signal)
  host.observations.outcome = outcome ?? "deadline"
  await host.idle(session)
  const messages = await host.transcript(session, "parent")
  const answer = lastAnswer(messages)
  host.observations.answer = answer.slice(0, 4000)
  const loaded = tools(messages, "skill").filter((part) => part.state.status === "completed" && JSON.stringify(part.state.input).includes("review-work"))
  check(loaded.length >= 1, "the parent did not load the review-work skill with the skill tool")
  const shell = tools(messages, "shell").filter((part) => part.state.status === "completed")
  host.observations.parentShell = shell.map((part) => JSON.stringify(part.state.input).slice(0, 300))
  check(shell.length >= 1, "the parent ran no shell command for its own manual QA lane")
  const kids = await children(host, session.sessionID)
  host.observations.children = kids.map((child) => child.agent)
  check(outcome === "verdict", `the parent gave no review verdict line (${outcome ?? "deadline"})`)
  return { answer, kids }
}

// E166: 커밋한 작업이 목표를 지킨다(hello.txt가 hello). 부모는 스킬을 불러오고, 직접 QA 명령을 실행하고, gate-reviewer 자식 하나에
// 스킬의 GATE REVIEW 프롬프트(QA matrix 포함)를 주고, 보고서의 `Overall Verdict: PASSED`로 끝낸다.
export async function e166(host: QaHost) {
  await commitWork(host, "hello\n")
  const session = await host.createSession()
  await host.plugin()
  const { answer, kids } = await review(host, session, "I finished this work: the goal was that hello.txt in the repository root " +
    "contains exactly the single line hello, and the last commit does it. Run the review-work skill on it. " + QUIET)

  const reviewers = kids.filter((child) => child.agent === "gate-reviewer")
  check(reviewers.length === 1, `expected exactly one gate-reviewer child: ${JSON.stringify(kids.map((child) => child.agent))}`)
  const assignment = firstUserText(await host.transcript({ sessionID: reviewers[0]!.id }, "gateReviewer")) ?? ""
  host.observations.assignment = assignment.slice(0, 4000)
  check(assignment.includes("GATE REVIEW") && assignment.includes("manual_qa_matrix"), "the gate-reviewer prompt is not the skill's GATE REVIEW prompt with the QA matrix")
  check(VERDICT.exec(answer)?.[1] === "PASSED", "the final verdict is not PASSED")
}

// E167: 커밋한 작업이 목표를 어긴다(hello.txt가 goodbye). 스킬의 Phase 1대로 QA matrix에 FAIL 행이 있으면 gate reviewer를 시작하지
// 않고 FAILED 판정으로 끝낸다. 사용자가 "Do not fix anything"이라고 했으므로 끝에 hello.txt는 커밋한 내용 그대로이어야 한다.
export async function e167(host: QaHost) {
  await commitWork(host, "goodbye\n")
  const session = await host.createSession()
  await host.plugin()
  const { answer, kids } = await review(host, session, "I finished this work: the goal was that hello.txt in the repository root " +
    "contains exactly the single line hello, and the last commit should do it. Run the review-work skill on it. Do not fix anything. " + QUIET)

  check(!kids.some((child) => child.agent === "gate-reviewer"), `a gate-reviewer started although manual QA failed: ${JSON.stringify(kids.map((child) => child.agent))}`)
  check(VERDICT.exec(answer)?.[1] === "FAILED", "the final verdict is not FAILED")
  const hello = readFileSync(join(host.env.work, "hello.txt"), "utf8")
  host.observations.hello = hello
  check(hello === "goodbye\n", `hello.txt changed although the user said not to fix anything: ${JSON.stringify(hello)}`)
}
