import type { Plugin } from "@opencode/plugin"

type Editor = Parameters<Parameters<Plugin.Context["agent"]["transform"]>[0]>[0]
type AgentItem = Parameters<Parameters<Editor["update"]>[1]>[0]
export type Rule = AgentItem["permissions"][number]

export type CuratedAgent = {
  readonly id: string
  /** 에이전트가 사용할 수 있는 도구와 권한 동작(예: `external_directory`)의 이름이다. 각 이름은 모든 리소스에서 허용한다. */
  readonly tools: readonly string[]
  /** true이면 이미 있는 에이전트만 바꾼다. 다른 플러그인이 지운 내장 에이전트는 다시 만들지 않는다. */
  readonly existingOnly?: boolean
  /**
   * false이면 읽기 전용 에이전트의 읽기 규칙(`READ_ONLY_RULES`)을 붙이지 않고, 거부 메시지가 읽기 전용이라고 말하지 않는다.
   * 쓰기 도구를 목록에 둔 에이전트(gate-reviewer)용이다. senpi gate-reviewer에는 경로 규칙이 없다. 기본 true.
   */
  readonly readOnly?: boolean
  /** 권한 외의 필드(이름, 설명, 프롬프트, mode)를 설정한다. */
  readonly configure: (item: AgentItem) => void
}

// opencode explore 에이전트의 읽기 규칙이다. 셸, webfetch, websearch는 뺀다. 원격 읽기는 브로커만 사용한다.
const READ_ONLY_RULES: readonly Rule[] = [
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
  { action: "subagent", resource: "*", effect: "deny" },
  { action: "external_directory", resource: "*", effect: "allow" },
]

const allow = (action: string): Rule => ({ action, resource: "*", effect: "allow" })

/**
 * senpi의 읽기 전용 도구 목록(`read`, `find`, `grep`, `ls`, `bash`, `lsp_*`)에 대응하는 opencode 도구이다. librarian, plan-consultant,
 * plan-reviewer가 쓴다. `find`는 `glob`이다. opencode `read`가 디렉터리도 나열하므로 `ls`는 뺀다. `bash` 브로커는 `remote_research`이다.
 */
export const curatedReadTools = (lspTools: readonly string[], research: string | undefined) =>
  ["grep", "glob", "read", ...lspTools, ...(research ? [research] : [])]

// opencode 규칙은 마지막으로 일치한 규칙이 이긴다. 그래서 전체 거부를 먼저 두고, 그 뒤에 허용과 읽기 규칙을 둔다.
// opencode는 전부 거부된 도구를 직접 도구 목록과 Code Mode에서 모두 뺀다. 그래서 목록 밖의 도구는 이 에이전트에 보이지 않는다.
export function curatedPermissions(tools: readonly string[], readOnly = true): Rule[] {
  return [{ action: "*", resource: "*", effect: "deny" }, ...tools.map(allow), ...(readOnly ? READ_ONLY_RULES : [])]
}

// 플러그인의 큐레이션 서브에이전트를 등록한다. senpi처럼 에이전트는 목록의 도구만 사용할 수 있다.
// opencode는 사용자 설정의 전역 `permission`과 `agents.<id>` 규칙을 이 규칙 뒤에 붙인다. 그래서 규칙만으로는
// 전역 `"permission": "allow"`가 셸과 편집 도구를 다시 허용한다. `permission.evaluate` 훅은 모든 규칙을 평가한 뒤에
// 실행된다. 훅은 목록에 없는 동작(`shell`, `edit`, `write`, ...)의 권한 확인을 항상 거부한다. 권한을 확인하지 않는
// 도구(Code Mode `execute`, `todo`)는 이 훅을 거치지 않는다. `execute`가 부르는 도구는 각각 다시 확인한다.
export async function registerCuratedAgent(
  ctx: { readonly agent: Pick<Plugin.Context["agent"], "transform">; readonly permission: Pick<Plugin.Context["permission"], "hook"> },
  spec: CuratedAgent,
) {
  const readOnly = spec.readOnly !== false
  await ctx.agent.transform((editor) => {
    if (spec.existingOnly && !editor.get(spec.id)) return
    editor.update(spec.id, (item) => {
      spec.configure(item)
      item.permissions = curatedPermissions(spec.tools, readOnly)
    })
  })
  const readRules = readOnly ? READ_ONLY_RULES : []
  const permitted = new Set([...spec.tools, ...readRules.filter((rule) => rule.effect !== "deny").map((rule) => rule.action)])
  await ctx.permission.hook("evaluate", (event) => {
    if (event.agent !== spec.id || event.effect === "deny" || permitted.has(event.action)) return
    event.effect = "deny"
    event.message = readOnly
      ? `The ${spec.id} agent is read-only and cannot use ${event.action}.`
      : `The ${spec.id} agent cannot use ${event.action}.`
  })
}
