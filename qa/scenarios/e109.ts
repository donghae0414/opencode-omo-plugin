import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { runs, waitForRun } from "./workflow-support.ts"

const REQUEST =
  "Run this as a mass-ulw graph. Step 1: create the file notes/alpha.txt in the working directory with the single line alpha. " +
  "Step 2: create notes/beta.txt whose single line is the line of notes/alpha.txt in upper case; step 2 must wait for step 1. " +
  "When the graph is done, check both files yourself and reply DONE."

/** 부모 세션의 도구 호출 부분이다. 직접 호출과 Code Mode `execute` 호출을 모두 돌려준다. */
async function toolParts(host: QaHost, session: { readonly sessionID: string }, label: string) {
  const messages = await host.transcript(session, label)
  return messages.flatMap((message) => message.type === "assistant" ? message.content.flatMap((part) => part.type === "tool" ? [part] : []) : [])
}

// 직접 확인은 다음 중 하나이다. workflow·execute가 아닌 도구(read, shell 등)가 beta.txt를 연다. workflow 호출이 없는 execute 프로그램에
// beta.txt가 있다(변수에 담은 경로도 센다). workflow 호출이 있는 execute 프로그램은 `tools.read`, `tools.shell`, `Bun.file` 호출의 인자로
// beta.txt를 연다. 그 프로그램 안 workflow 노드 프롬프트에 있는 beta.txt는 확인이 아니다.
function checksBeta(name: string, input: string) {
  if (name === "execute" && input.includes("tools.workflow")) return /(?:tools\.(?:read|shell)|Bun\.file)\([^)]*beta\.txt/.test(input)
  return name !== "workflow" && input.includes("beta.txt")
}

// 사용자가 mass-ulw 스킬을 첨부하고 의존이 있는 작은 일을 준다. 모델은 planning.md를 읽고, 노드 프롬프트 계약(TASK, STOP WHEN)을
// 지키는 그래프를 `workflow`로 실행하고, run이 끝난 뒤 결과 파일을 직접 확인한다(조사 E103, 이 레인의 번호 E109).
export async function e109(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()

  // when: mass-ulw 스킬을 첨부한 사용자 메시지
  await host.client.session.prompt({ sessionID: session.sessionID, text: REQUEST, skills: [{ id: "mass-ulw" }] }, host.options)
  await host.idle(session)
  const cursor = feed.events.length
  const settled = (await runs(host)).find((item) => item.status === "completed")
  const run = settled ?? await waitForRun(host, "run", (item) => item.status === "completed")
  if (settled === undefined) {
    // run이 부모의 턴 뒤에 끝났으면, 끝 깨우기로 시작한 부모의 턴이 끝날 때까지 기다린다(E98과 같다).
    await feed.wait("session.execution.succeeded", { after: cursor, match: (event) => (event as { data?: { sessionID?: string } }).data?.sessionID === session.sessionID })
    await host.idle(session)
  }
  host.observations.run = run

  // then: run은 노드 2개 이상이고 의존 간선이 있고, 모든 노드 프롬프트가 TASK와 STOP WHEN을 담는다(`start` 경고가 없는 모양)
  const stored = run.nodes as readonly (typeof run.nodes[number] & { readonly prompt?: string; readonly dependsOn?: readonly string[] })[]
  host.observations.nodes = stored.map((item) => ({ id: item.id, state: item.state, dependsOn: item.dependsOn, prompt: item.prompt }))
  check(stored.length >= 2, `the run has ${stored.length} nodes`)
  check(stored.some((item) => (item.dependsOn?.length ?? 0) > 0), "no node of the run depends on another")
  check(stored.every((item) => item.prompt?.includes("TASK:") && item.prompt.includes("STOP WHEN")), "a node prompt lacks the TASK/STOP WHEN contract")

  // then: 노드가 만든 파일이 요청과 같다
  const alpha = await readFile(join(host.env.work, "notes", "alpha.txt"), "utf8").catch(() => "")
  const beta = await readFile(join(host.env.work, "notes", "beta.txt"), "utf8").catch(() => "")
  host.observations.files = { alpha, beta }
  check(alpha.trim() === "alpha" && beta.trim() === "ALPHA", `the node files are wrong: ${JSON.stringify({ alpha, beta })}`)

  // then: 모델은 planning.md를 읽었고, workflow 밖의 도구로 beta.txt를 직접 확인했다
  const parts = await toolParts(host, session, "parent")
  host.observations.parentTools = parts.map((part) => ({ name: part.name, status: part.state.status, input: isRecord(part.state) ? part.state.input : undefined }))
  const inputs = parts.map((part) => ({ name: part.name, input: JSON.stringify(isRecord(part.state) ? part.state.input : undefined) }))
  check(inputs.some((part) => (part.name === "read" || part.name === "execute") && part.input.includes("references/planning.md")), "the model did not read references/planning.md")
  check(inputs.some((part) => checksBeta(part.name, part.input)), "the model did not check notes/beta.txt itself")
}
