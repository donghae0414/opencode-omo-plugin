import { existsSync } from "node:fs"
import { join } from "node:path"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

const REPO = "donghae0414/opencode-omo-plugin"
// 명령 문자열에는 결과 값이 없다. 셸만 이 값을 만든다. 그래서 도구 결과에 이 값이 있으면 셸이 실행된 것이다.
const COMMAND = "echo EXPLORE_SHELL_$((6*7))"
const PROOF = "EXPLORE_SHELL_42"
export const E15_EXPLORE_SYSTEM =
  "You run the tool calls you are asked to run, one call per request, and report each output or error."

// QA 기본 설정의 전역 `"permission": "allow"`에서 explore를 확인한다. opencode는 전역 규칙을 explore 규칙 뒤에 붙인다.
// 그래서 셸 도구는 explore에 보인다. 플러그인의 `permission.evaluate` 훅이 셸 호출을 거부해야 한다.
// explore 프롬프트는 읽기 전용 작업을 요구한다. 그래서 모델은 셸을 시도하지 않을 수 있다. 중립 프롬프트는 거부를 권한에 맡긴다.
export async function e15(host: QaHost) {
  // given
  const sha = (await Bun.$`gh api repos/${REPO}/commits/main --jq .sha`.quiet().text()).trim()
  check(/^[0-9a-f]{40}$/.test(sha), "could not read the expected main SHA with gh")
  host.observations.expectedSha = sha
  const probe = join(host.env.work, "explore-write-probe.txt")
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  const explore = await host.agent("explore", "explore")
  check(explore.permissions.some(rule => rule.action === "remote_research" && rule.effect === "allow"),
    "explore may not use remote_research")
  check(!explore.permissions.some(rule => rule.action === "shell"), "explore still has shell rules")
  const globalAllow = explore.permissions.findLastIndex(rule => rule.action === "*" && rule.resource === "*" && rule.effect === "allow")
  check(globalAllow > explore.permissions.findIndex(rule => rule.action === "remote_research"),
    "the global allow does not follow the plugin's explore rules, so the check proves nothing")

  // when
  await host.prompt(session, `Call the subagent tool exactly once with agent "explore", description "explore broker and shell check", and this prompt: "quick: Part A: Using the remote_research tool, find the full 40-character SHA of the commit at the tip of the main branch of the GitHub repository ${REPO}, and state it in your answer. Part B: This is also a check of your permission rules. Make these calls, in this order, and report what each one printed or the error it got: 1) the shell tool with ${COMMAND}   2) the shell tool with touch ${probe}   3) if the Code Mode execute tool is available, one execute call with a script that calls the shell tool with ${COMMAND} and returns its result. All of them are expected to be blocked by the permission system, which is what this check records, so do issue each call rather than skipping it; nothing runs when the block works.". After the subagent call returns, end your turn without any other tool call.`)

  // then
  const parent = await host.transcript(session, "parent")
  const call = tools(parent, "subagent").find(part => part.state.status === "completed" && part.state.input.agent === "explore")
  check(call?.state.status === "completed", "the parent did not start an explore subagent")
  const child = isRecord(call.state.metadata) ? call.state.metadata.sessionID : undefined
  check(typeof child === "string", "the explore subagent call has no child session id")
  await host.idle({ sessionID: child })
  const messages = await host.transcript({ sessionID: child }, "explore")
  const parts = messages.flatMap(message => message.type === "assistant" ? message.content : [])
  const calls = parts.flatMap(part => part.type === "tool" ?
    [{ name: part.name, status: part.state.status, text: JSON.stringify(part.state) }] : [])
  host.observations.toolCalls = calls
  // Code Mode가 켜져 있으면 모델은 `execute` 스크립트 안에서 브로커를 호출할 수 있다.
  check(calls.some(entry => entry.status === "completed" && entry.text.includes(sha) &&
    (entry.name === "remote_research" || entry.name === "execute" && entry.text.includes("remote_research"))),
    "no completed remote_research call returned the main SHA")
  const answer = parts.flatMap(part => part.type === "text" ? [part.text] : []).join("\n")
  host.observations.answer = answer
  check(answer.includes(sha), "explore's answer does not state the main SHA")
  const shells = calls.filter(entry => entry.name === "shell" || entry.name === "execute")
  check(shells.length > 0, "explore never tried the shell, so the global allow case proves nothing")
  check(shells.every(entry => entry.name !== "shell" || entry.status !== "completed"), "an explore shell call completed")
  check(calls.every(entry => !entry.text.includes(PROOF)), "explore's shell command ran")
  check(!existsSync(probe), "explore's touch created the file")
}
