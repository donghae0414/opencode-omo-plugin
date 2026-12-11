import { registerCuratedAgent } from "../agents/curated.ts"
import { EXPLORE_DESCRIPTION, buildExplorePrompt } from "./prompt.ts"

// senpi의 explore는 셸이 없는 큐레이션된 읽기 전용 에이전트이다. 원격 읽기는 구조화된 gh/curl 브로커만 사용한다.
// opencode에는 내장 explore가 있다. 그래서 새 에이전트를 추가하지 않고 기존 에이전트를 바꾼다.
// 이 transform은 opencode 내장 에이전트 플러그인 뒤, 설정 에이전트 플러그인 앞에서 실행된다. 그래서 사용자의
// `agents.explore` 설정은 여기서 정한 설명과 시스템 프롬프트를 여전히 바꿀 수 있다.
/** `tools`는 explore가 호출할 수 있는 읽기 전용 플러그인 도구이다. 등록된 LSP 도구, `ast_grep_search`, `remote_research`이다. */
export async function registerExploreAgent(ctx: Parameters<typeof registerCuratedAgent>[0], tools: readonly string[]) {
  await registerCuratedAgent(ctx, {
    id: "explore",
    tools: ["grep", "glob", "read", ...tools],
    existingOnly: true,
    configure(item) {
      item.description = EXPLORE_DESCRIPTION
      item.system = buildExplorePrompt(new Set(tools))
    },
  })
}
