import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PLAN_REVIEWER_ONE_SHOT_LINE, planGatedLine } from "../../src/plan-agents/register.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

// 목록 두 줄이 실제로 로드된 plan 에이전트만 따르는지 본다. 단계마다 opencode.json의 `agents`를 바꾸고 서버를 다시 시작한다.
// 각 단계의 기대값은 omo `buildTaskToolDescription`(로드된 gated 에이전트로 첫 줄을 만들고, 없으면 두 줄을 넣지 않는다)과
// opencode core `subagent` 목록(숨김과 호출자 규칙)을 따른다.
type Case = {
  readonly name: string
  readonly agents: Readonly<Record<string, unknown>>
  /** 첫 줄에 남는 이름이다. 비어 있으면 두 줄을 모두 붙이지 않는다. */
  readonly names: readonly string[]
  /** 일반 목록(`- <id>:` 줄)에 나와야 하는 plan 에이전트이다. */
  readonly listed: readonly string[]
}

const CASES: readonly Case[] = [
  { name: "default", agents: {}, names: ["plan-consultant", "plan-reviewer"], listed: [] },
  { name: "disabled", agents: { "plan-consultant": { disabled: true } }, names: ["plan-reviewer"], listed: [] },
  { name: "visible", agents: { "plan-reviewer": { hidden: false } }, names: ["plan-consultant"], listed: ["plan-reviewer"] },
  {
    name: "callerDenied",
    agents: { build: { permissions: [{ action: "subagent", resource: "plan-reviewer", effect: "deny" }] } },
    names: ["plan-consultant"], listed: [],
  },
  { name: "none", agents: { "plan-consultant": { disabled: true }, "plan-reviewer": { disabled: true } }, names: [], listed: [] },
]

export async function e84(host: QaHost) {
  const file = join(host.env.root, "config", "opencode", "opencode.json")
  const base = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
  for (const [index, item] of CASES.entries()) {
    // given
    const configure = () => writeFileSync(file, JSON.stringify({ ...base, agents: item.agents }))
    if (index === 0) configure()
    await (index === 0 ? host.restart() : host.restart({ afterStop: configure }))
    await host.events()
    await host.plugin()
    await host.plugin(host.env.work, "qa-tool-probe")
    const session = await host.createSession()

    // when
    await host.prompt(session, "Reply with the single word OK and use no tools.")

    // then
    const list = (await host.contexts(session, `${item.name}Requests`)).find((request) => request.subagent !== undefined)?.subagent
    check(list !== undefined, `${item.name}: no request carried the subagent tool`)
    host.observations[`${item.name}Description`] = list
    check(list.includes("Available subagents:\n"), `${item.name}: the subagent description has no opencode subagent list`)
    for (const id of ["plan-consultant", "plan-reviewer"])
      check(list.includes(`- ${id}:`) === item.listed.includes(id), `${item.name}: ${id} is ${item.listed.includes(id) ? "missing from" : "in"} the general list`)
    const tail = item.names.length === 0 ? "" :
      `\n\n${[planGatedLine(item.names), ...(item.names.includes("plan-reviewer") ? [PLAN_REVIEWER_ONE_SHOT_LINE] : [])].join("\n")}`
    if (tail === "") check(!list.includes("Plan-gated agents") && !list.includes(PLAN_REVIEWER_ONE_SHOT_LINE), `${item.name}: omo's lines were added without a plan agent`)
    else check(list.endsWith(tail), `${item.name}: the subagent description does not end with the lines for ${item.names.join(", ")}`)
    if (!item.names.includes("plan-reviewer")) check(!list.includes(PLAN_REVIEWER_ONE_SHOT_LINE), `${item.name}: the one-shot line is there without plan-reviewer`)
  }
}
