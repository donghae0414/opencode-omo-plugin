import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PLAN_REVIEWER_ONE_SHOT_LINE, planGatedLine } from "../../src/task/description.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

// 목록 두 줄이 실제로 로드된 plan 에이전트만 따르는지 본다. 단계마다 opencode.json의 `agents`를 바꾸고 서버를 다시 시작한다.
// 각 단계의 기대값은 `buildTaskToolDescription`을 따른다. 로드된 plan 에이전트는 숨김 설정과 관계없이 plan 줄에만 있다.
// 호출자 규칙이 거부하면 두 목록 모두에서 뺀다.
type Case = {
  readonly name: string
  readonly agents: Readonly<Record<string, unknown>>
  /** 첫 줄에 남는 이름이다. 비어 있으면 두 줄을 모두 붙이지 않는다. */
  readonly names: readonly string[]
}

const CASES: readonly Case[] = [
  { name: "default", agents: {}, names: ["plan-consultant", "plan-reviewer"] },
  { name: "disabled", agents: { "plan-consultant": { disabled: true } }, names: ["plan-reviewer"] },
  { name: "visible", agents: { "plan-reviewer": { hidden: false } }, names: ["plan-consultant", "plan-reviewer"] },
  {
    name: "callerDenied",
    agents: { build: { permissions: [{ action: "subagent", resource: "plan-reviewer", effect: "deny" }] } },
    names: ["plan-consultant"],
  },
  { name: "none", agents: { "plan-consultant": { disabled: true }, "plan-reviewer": { disabled: true } }, names: [] },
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
    const list = (await host.contexts(session, `${item.name}Requests`)).find((request) => request.task !== undefined)?.task
    check(list !== undefined, `${item.name}: no request carried the task tool`)
    host.observations[`${item.name}Description`] = list
    const lines = list.split("\n")
    const general = lines.findIndex((line) => line.startsWith("- subagent_type invokes a loaded agent directly. Available agents: "))
    const categories = lines.findIndex((line) => line.startsWith("- category routes to the category worker. Available categories:"))
    check(general >= 0 && categories > general, `${item.name}: the task description lacks the ordered agent and category lists`)
    for (const id of ["plan-consultant", "plan-reviewer"])
      check(!lines[general]!.includes(id), `${item.name}: ${id} is in the general list`)
    const expected = item.names.length === 0 ? [] :
      [planGatedLine(item.names), ...(item.names.includes("plan-reviewer") ? [PLAN_REVIEWER_ONE_SHOT_LINE] : [])]
    check(JSON.stringify(lines.slice(general + 1, categories)) === JSON.stringify(expected),
      `${item.name}: the task description has the wrong lines between the lists`)
  }
}
