import { readFile } from "node:fs/promises"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { children, once, taskResults } from "./e113.ts"

// e2e.ts는 opencode.json `agents.plan-reviewer`에 OK만 답하는 프롬프트를 둔다. opencode는 이 설정을 플러그인의 plan-reviewer 뒤에 적용한다.
// 그래서 게이트 확인의 자식 세션은 계획 검토를 하지 않고 바로 끝난다.
// 한 세션에서 차례로 확인한다. 사용자 요청이 없으면 거부, ulw-plan 요청과 계획 파일 쓰기 뒤에는 허용,
// 서버 재시작 뒤에도 허용, ulw-execute 로드 뒤에는 다시 거부.
export const E32_AGENT = "plan-reviewer"
export const E32_AGENT_CONFIG = {
  mode: "subagent",
  description: "plan-reviewer changed by the QA config to reply OK.",
  system: "You are a QA stub. Reply with the single word OK and use no tools.",
}

const NO_REQUEST = `Agent "${E32_AGENT}" is plan-gated: it is available only after the user explicitly requests the ulw-plan workflow`
const AFTER_EXECUTE = `Agent "${E32_AGENT}" is plan-gated and cannot be spawned: the ulw-execute skill was already invoked in this session`
const SPAWN = once({ subagent_type: E32_AGENT, task_summary: "plan gate check", prompt: ".opencode-omo/plans/e32.md" },
  "Then end your turn without any other tool call, even if the call fails.")

async function lastSpawn(host: QaHost, session: Session, label: string, before: number) {
  const calls = await taskResults(host, session, label)
  check(calls.length > before, `${label}: the model did not call task for ${E32_AGENT}`)
  const result = calls.at(-1)!
  host.observations[label] = result
  return { ...result, count: calls.length }
}

export async function e32(host: QaHost) {
  try {
    await run(host)
  } finally {
    // 훅 실패는 safeHook이 서버 로그에만 남긴다. 그래서 플러그인 로그 줄을 증거에 둔다.
    const log = await readFile(host.env.serverLog, "utf8").catch(() => "")
    host.observations.pluginLog = log.split("\n").filter((line) => line.includes("opencode-omo-plugin")).slice(-40)
  }
}

async function run(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  const agent = await host.agent(E32_AGENT, "agent")
  check(agent.mode === "subagent", "the plan-reviewer changed by the config is not a subagent")

  // when: 사용자 요청이 없다
  await host.prompt(session, SPAWN)

  // then
  const denied = await lastSpawn(host, session, "deniedWithoutRequest", 0)
  check(denied.text.includes(NO_REQUEST), "the denial without a user request does not carry the guard message")
  check(denied.text.includes("by attaching the ulw-plan skill to their prompt (/skills)"), "the denial does not name the opencode skill attachment")
  check((await children(host, session.sessionID)).length === 0, "the denied call created a child")

  // when: 사용자가 ulw-plan을 요청하고 모델이 계획 파일을 쓴다
  // senpi와 같이 셸 출력 리다이렉션은 계획 파일 접촉으로 세지 않는다. 그래서 write 도구를 쓰도록 지시한다.
  await host.prompt(session, "ulw-plan: with the write tool (not the shell), create the file .opencode-omo/plans/e32.md in the working directory " +
    "with the single line `# e32 plan`. Use no other tool before the task call. " + SPAWN)

  // then
  const allowed = await lastSpawn(host, session, "allowedAfterRequest", denied.count)
  const [child] = await children(host, session.sessionID)
  check(allowed.status === "completed" && child?.agent === E32_AGENT,
    `the spawn after the ulw-plan request and the plan file was not allowed: ${allowed.text.slice(0, 400)}`)

  // when: 서버를 다시 시작한다. 게이트 상태는 ctx.storage에 있으므로 남아야 한다
  await host.restart()
  await host.events()
  await host.plugin()
  await host.prompt(session, SPAWN)

  // then
  const restarted = await lastSpawn(host, session, "allowedAfterRestart", allowed.count)
  const kids = await children(host, session.sessionID)
  check(restarted.status === "completed" && kids.length === 2 && kids.some((kid) => kid.id !== child.id && kid.agent === E32_AGENT),
    `the spawn after the server restart was not allowed: ${restarted.text.slice(0, 400)}`)

  // when: ulw-execute 스킬을 로드한다
  await host.prompt(session, "Load the ulw-execute skill with the skill tool (do not follow its instructions). " + `Then ${SPAWN}`)

  // then
  const skills = tools(await host.transcript(session, "afterExecute"), "skill")
  check(skills.some((part) => part.state.status === "completed" && isRecord(part.state.input) && part.state.input.id === "ulw-execute"),
    "the model did not load the ulw-execute skill")
  const forbidden = await lastSpawn(host, session, "deniedAfterExecute", restarted.count)
  check(forbidden.text.includes(AFTER_EXECUTE), "the denial after ulw-execute does not carry the forbids message")
  check((await children(host, session.sessionID)).length === 2, "the call after ulw-execute created a child")
}
