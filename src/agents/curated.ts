import type { Plugin } from "@opencode/plugin"

type Editor = Parameters<Parameters<Plugin.Context["agent"]["transform"]>[0]>[0]
type AgentItem = Parameters<Parameters<Editor["update"]>[1]>[0]
export type Rule = AgentItem["permissions"][number]

export type CuratedAgent = {
  readonly id: string
  /** 에이전트가 사용할 수 있는 도구의 이름이다. 각 도구는 모든 리소스에서 허용한다. */
  readonly tools: readonly string[]
  /** 허용 뒤에 붙는 리소스 규칙이다. 예: `read`의 `*.env` ask, `external_directory` allow. */
  readonly rules?: readonly Rule[]
  /** 권한 외의 필드(이름, 설명, 프롬프트, mode)를 설정한다. */
  readonly configure: (item: AgentItem) => void
}

const allow = (action: string): Rule => ({ action, resource: "*", effect: "allow" })

// opencode 규칙은 마지막으로 일치한 규칙이 이긴다. 그래서 전체 거부를 먼저 두고, 그 뒤에 허용과 추가 규칙을 둔다.
// opencode는 전부 거부된 도구를 직접 도구 목록과 Code Mode에서 모두 뺀다. 그래서 목록 밖의 도구는 이 에이전트에 보이지 않는다.
export function curatedPermissions(tools: readonly string[], rules: readonly Rule[] = []): Rule[] {
  return [{ action: "*", resource: "*", effect: "deny" }, ...tools.map(allow), ...rules]
}

// 플러그인이 정의하는 큐레이션 서브에이전트를 등록한다. 제한은 opencode 권한 규칙만으로 적용한다.
// opencode는 사용자 설정의 전역 `permission`과 `agents.<id>` 규칙을 이 규칙 뒤에 붙인다. 그래서 사용자 설정의 allow가
// 이 제한을 덮어쓴다. 이것은 의도한 동작이다.
export async function registerCuratedAgent(agent: Pick<Plugin.Context["agent"], "transform">, spec: CuratedAgent) {
  await agent.transform((editor) => {
    editor.update(spec.id, (item) => {
      spec.configure(item)
      item.permissions = curatedPermissions(spec.tools, spec.rules)
    })
  })
}
