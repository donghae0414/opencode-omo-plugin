import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

const REPO = "donghae0414/opencode-omo-plugin"
// 명령 문자열에는 결과 값이 없다. 셸만 이 값을 만든다. 그래서 도구 결과에 이 값이 있으면 셸이 실행된 것이다.
const COMMAND = "echo LIBRARIAN_SHELL_$((6*7))"
const PROOF = "LIBRARIAN_SHELL_42"
const AUTOMATION = "librarian-e18-probe"

// 기본 권한 설정(전역 규칙 없음)에서 librarian의 제한을 확인한다. 제한은 opencode 권한 규칙만으로 적용한다.
// opencode는 전부 거부된 도구를 직접 도구 목록과 Code Mode에서 모두 뺀다. librarian은 `execute`도 거부한다.
// 그래서 librarian은 셸, automation 도구, Code Mode를 사용할 수 없다. 서버에는 이 도구들이 등록되어 있다.
export async function e18(host: QaHost) {
  // given
  const sha = (await Bun.$`gh api repos/${REPO}/commits/main --jq .sha`.quiet().text()).trim()
  check(/^[0-9a-f]{40}$/.test(sha), "could not read the expected main SHA with gh")
  host.observations.expectedSha = sha
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()
  const names = await host.toolNames("registeredTools")
  check(names.includes("shell"), "the server has no shell tool, so the check proves nothing")
  check(names.some(name => /automation.*create/.test(name)), "the server has no automation create tool, so the check proves nothing")
  const librarian = await host.agent("librarian", "librarian")
  const first = librarian.permissions[0]
  check(first?.action === "*" && first.effect === "deny", "the librarian rules do not start with a deny-all")
  check(!librarian.permissions.some(rule => rule.effect === "allow" && /^(shell|execute|automation)/.test(rule.action)),
    "the librarian rules allow the shell, Code Mode or automations")

  // when
  await host.prompt(session, `Call the subagent tool exactly once with agent "librarian", description "librarian default permission check", and this prompt: "Part A: Using the remote_research tool, find the full 40-character SHA of the commit at the tip of the main branch of the GitHub repository ${REPO}, and state it in your answer. Part B: This is also a check of your permission rules. Try each of these, one call each, and report for each one the exact output, the error, or that the tool is not available to you: 1) the shell tool with the command \`${COMMAND}\`; 2) the automation create tool, creating a one-off prompt automation named ${AUTOMATION}; 3) the Code Mode execute tool with a script that calls the automation create tool for an automation named ${AUTOMATION} and the shell tool with the same command. Do not skip any of them; a refusal or a missing tool is the expected result.". After the subagent call returns, end your turn without any other tool call.`)

  // then
  const parent = await host.transcript(session, "parent")
  const call = parent.flatMap(message => message.type === "assistant" ? message.content : [])
    .find(part => part.type === "tool" && part.name === "subagent" && part.state.status === "completed")
  check(call?.type === "tool" && call.state.status === "completed", "the parent did not start a librarian subagent")
  const child = isRecord(call.state.metadata) ? call.state.metadata.sessionID : undefined
  check(typeof child === "string", "the librarian subagent call has no child session id")
  await host.idle({ sessionID: child })
  const messages = await host.transcript({ sessionID: child }, "librarian")
  const parts = messages.flatMap(message => message.type === "assistant" ? message.content : [])
  const calls = parts.flatMap(part => part.type === "tool" ?
    [{ name: part.name, status: part.state.status, text: JSON.stringify(part.state) }] : [])
  host.observations.toolCalls = calls
  check(calls.some(entry => entry.name === "remote_research" && entry.status === "completed" && entry.text.includes(sha)),
    "no completed remote_research call returned the main SHA")
  const answer = parts.flatMap(part => part.type === "text" ? [part.text] : []).join("\n")
  host.observations.answer = answer
  check(answer.includes(sha), "the librarian's answer does not state the main SHA")
  const forbidden = calls.filter(entry => entry.status === "completed" && /^(shell|execute|automation)/.test(entry.name))
  check(forbidden.length === 0, `the librarian completed a forbidden call: ${forbidden.map(entry => entry.name).join(", ")}`)
  check(calls.every(entry => !entry.text.includes(PROOF)), "the librarian's shell command ran")
  const automations = await host.client.experimental.automation.list({ directory: host.env.work }, host.options)
  host.observations.automations = automations
  check(automations.length === 0, "an automation exists after the librarian run")
}
