import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { E85_CONFIG } from "./e85.ts"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

// Code Mode plan-reviewer 자식의 계약이 첫 frame 프롬프트에서 고정되는지 실제 서버에서 본다. `agent.start()` 작업자의 첫 `ask()`는
// frame으로 오고(core `runAsk`의 `firstTurn`), 다음 `ask()`는 frame 없이 온다. 그 사이에 스크립트가 다른 계획을 두 번 쓴다.
// 다음 요청에도 첫 frame 프롬프트가 기록에 있으므로, 프로브가 본 그 frame의 본문이 처음 계획 그대로인지 본다.
// 계획 접촉은 스크립트 안의 `read`로 한다. `read`는 `full_codemode`에서만 카탈로그에 있고(E42), `write`는 그때도 없다
// (실측: "Unknown tool 'write'"). 그래서 두 플래그를 모두 켜고, 두 계획 파일은 시나리오가 미리 만든다.
export const E87_CONFIG = { ...E85_CONFIG, experimental: { codemode_agents: true, full_codemode: true } }

const FRAME_LINE = "You are a subagent started by a Code Mode script."
const MARKER = "\nTask:\n"
const sentence = (plan: string) => new RegExp(`^Review the work plan at (\\S*\\.opencode-omo\\/plans\\/${plan}\\.md) for contradictions and blocking issues\\.$`)
const FOLLOW_UP = "Anything else to add? Reply with one word."
const END = "After the call returns, end your turn without any other tool call, even if the call fails."
const SCRIPT = [
  "await tools.read({ path: \".opencode-omo/plans/e87a.md\" })",
  "const worker = await agent.start({ agent: \"plan-reviewer\", label: \"pinned\" })",
  "try {",
  "  await worker.ask(\"Please review my plan.\")",
  "  await tools.read({ path: \".opencode-omo/plans/e87b.md\" })",
  "  await tools.read({ path: \".opencode-omo/plans/e87b.md\" })",
  `  await worker.ask(${JSON.stringify(FOLLOW_UP)})`,
  "} finally {",
  "  await worker.close()",
  "}",
  "return await agent(\"Please review my plan.\", { agent: \"plan-reviewer\", label: \"later\" })",
].join("\n")

/** 프로브가 본 자식의 마지막 모델 요청에서 frame 프롬프트의 본문을 돌려준다. */
async function frameTasks(host: QaHost, sessionID: string, label: string) {
  const last = (await host.contexts({ sessionID }, label)).at(-1)
  check(last !== undefined, `${label}: the probe saw no model request`)
  const users = last.messages.filter((message) => message.role === "user")
  const tasks = users.filter((message) => message.head.startsWith(FRAME_LINE)).map((message) => {
    check(message.length === message.tail.length, `${label}: a frame prompt is longer than the probe keeps`)
    const marker = message.tail.indexOf(MARKER)
    check(marker !== -1, `${label}: a frame prompt lost its Task line`)
    return message.tail.slice(marker + MARKER.length)
  })
  host.observations[`${label}:frameTasks`] = tasks
  return { tasks, lastUser: users.at(-1)?.tail ?? "" }
}

export async function e87(host: QaHost) {
  // given: 계획 파일 둘. 만드는 것은 접촉으로 세지 않는다
  await mkdir(join(host.env.work, ".opencode-omo", "plans"), { recursive: true })
  await writeFile(join(host.env.work, ".opencode-omo", "plans", "e87a.md"), "# e87a plan\n")
  await writeFile(join(host.env.work, ".opencode-omo", "plans", "e87b.md"), "# e87b plan\n")
  await host.plugin()
  const feed = await host.events()
  const session = await host.createSession()
  const start = feed.events.length

  // when: 스크립트가 계획 e87a를 읽고, 작업자에 묻고, e87b를 두 번 읽고, 같은 작업자에 다시 묻고, 새 plan-reviewer를 부른다
  await host.prompt(session, `ulw-plan: call the execute tool exactly once with this script and nothing else:\n\n${SCRIPT}\n\n${END}`)
  const children = feed.events.slice(start).flatMap((event) =>
    event.type === "session.created" && event.data.parentID === session.sessionID && event.data.agent === "plan-reviewer" ? [event.data.sessionID] : [])
  host.observations.script = tools(await host.transcript(session, "parent"), "execute").map((part) => part.state)
  check(children.length === 2, `the script created ${children.length} plan-reviewer child(ren), not 2`)
  const [worker, later] = children as [string, string]
  await host.idle({ sessionID: worker })
  await host.idle({ sessionID: later })

  // then: 작업자는 두 번 물음을 받았다. 첫 물음만 frame이다
  const users = (await host.transcript({ sessionID: worker }, "worker")).flatMap((message) => message.type === "user" ? [message.text] : [])
  host.observations.workerUsers = users
  check(users.length === 2 && users[0]?.startsWith(FRAME_LINE) === true && users[1] === FOLLOW_UP,
    `the worker did not get one frame ask and then the follow-up: ${JSON.stringify(users)}`)

  // then: 두 번째 물음의 모델 요청에서도 첫 frame의 본문은 처음 계획(e87a)이다
  const pinned = await frameTasks(host, worker, "workerRequest")
  check(pinned.lastUser.endsWith(FOLLOW_UP), "the worker's last model request is not the follow-up ask")
  check(pinned.tasks.length === 1 && sentence("e87a").test(pinned.tasks[0] ?? ""), `the worker's frame task moved off e87a: ${JSON.stringify(pinned.tasks)}`)

  // then: 그 뒤에 만든 자식은 지금 가장 많이 건드린 계획(e87b)을 받는다. 그래서 부모 상태는 바뀌었고, 작업자가 e87a를 지킨 것은 고정 때문이다
  const fresh = await frameTasks(host, later, "laterRequest")
  check(fresh.tasks.length === 1 && sentence("e87b").test(fresh.tasks[0] ?? ""), `the later child did not get e87b: ${JSON.stringify(fresh.tasks)}`)
}
