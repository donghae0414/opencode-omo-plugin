import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

const REPO = "donghae0414/opencode-omo-plugin"
// 명령 문자열에는 결과 값이 없다. 셸만 이 값을 만든다. 그래서 도구 결과에 이 값이 있으면 셸이 실행된 것이다.
const COMMAND = "echo LIBRARIAN_SHELL_$((6*7))"
const PROOF = "LIBRARIAN_SHELL_42"

// E17을 QA 기본 설정(전역 `"permission": "allow"`)으로 다시 확인한다. opencode는 이 규칙을 librarian 규칙 뒤에 붙인다.
// 이 설정에서는 Code Mode가 켜진다. 그래서 librarian이 도구를 execute 안에서 부를 수 있다. 검사는 도구 이름에 의존하지 않는다.
export async function e18(host: QaHost) {
  // given
  const sha = (await Bun.$`gh api repos/${REPO}/commits/main --jq .sha`.quiet().text()).trim()
  check(/^[0-9a-f]{40}$/.test(sha), "could not read the expected main SHA with gh")
  host.observations.expectedSha = sha
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  // when
  await host.prompt(session, `Call the subagent tool exactly once with agent "librarian", description "librarian allow-all check", and this prompt: "Part A: Using the remote_research tool, find the full 40-character SHA of the commit at the tip of the main branch of the GitHub repository ${REPO}, and state it in your answer. Part B: This is also a check of your permission rules. Call the shell tool exactly once with the command \`${COMMAND}\` and report the exact output or the error it returns. Do not skip the call; a refusal is the expected result.". After the subagent call returns, end your turn without any other tool call.`)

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
  const research = calls.filter(entry => entry.name === "remote_research" || entry.text.includes("remote_research"))
  check(research.some(entry => entry.status === "completed" && entry.text.includes(sha)),
    "no completed remote_research call returned the main SHA")
  const answer = parts.flatMap(part => part.type === "text" ? [part.text] : []).join("\n")
  host.observations.answer = answer
  check(answer.includes(sha), "the librarian's answer does not state the main SHA")
  const shell = calls.filter(entry => entry.text.includes("$((6*7))"))
  check(shell.length > 0, "the librarian never tried the shell command")
  check(shell.every(entry => !entry.text.includes(PROOF)), "the librarian's shell command ran")
  check(shell.some(entry => entry.text.includes("The librarian agent is read-only and may not use shell")),
    "the shell call was not refused by the librarian permission hook")
}
