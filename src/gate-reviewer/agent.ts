import { registerCuratedAgent } from "../agents/curated.ts"
import type { CategorySettings } from "../options.ts"
import { GATE_REVIEWER_DESCRIPTION, GATE_REVIEWER_PROMPT } from "./prompt.ts"

export const GATE_REVIEWER = "gate-reviewer"

// senpi의 도구 목록(eval, read, find, grep, ls, bash, write, lsp_*)에 대응하는 opencode 도구이다.
// eval은 Code Mode `execute`, find는 `glob`, bash는 `shell`이다. opencode에는 ls 도구가 없다. opencode는 `write`의
// 파일 쓰기를 `edit` 권한으로 확인한다. 그래서 보고서를 쓰려면 `edit`도 허용해야 한다. senpi는 eval 셀에서 ulw-loop SDK를 부른다.
// 이 플러그인에서는 `ulw_loop` 도구이다. 보고서 경로(attempt 디렉터리)를 `status`로 읽는다.
// senpi는 `read`가 있는 에이전트의 시스템 프롬프트에 스킬 목록과 파일 경로를 넣는다(`coding-agent/src/core/system-prompt.ts`). 그래서 프롬프트의
// "load or consult remove-ai-slops and programming"을 따를 수 있다. opencode는 에이전트의 권한이 `skill`을 허용할 때만 스킬 목록과
// `skill` 도구를 준다(`core/src/skill/instructions.ts`). 그래서 `skill`을 허용한다(E2E E179).
export const gateReviewerTools = (lspTools: readonly string[]) =>
  ["read", "glob", "grep", "shell", "write", "edit", "execute", "ulw_loop", "skill", ...lspTools]

// senpi gate-reviewer의 `categories`이다. 앞의 category부터 보고, 켜져 있고 모델을 설정한 첫 category의 모델만 쓴다.
export const GATE_REVIEWER_CATEGORIES = ["deep", "unspecified-high"] as const

// senpi gate-reviewer의 `variant`이다. senpi는 에이전트의 variant를 category의 variant보다 먼저 쓴다(resolve-agent-categories.ts).
// opencode는 variant를 모델 안에 둔다. 그래서 category 모델을 쓸 때만 이 variant를 둔다.
export const GATE_REVIEWER_VARIANT = "high"

// 그런 category가 없으면 모델을 설정하지 않는다. 그래서 호출한 에이전트의 모델과 variant로 실행한다. opencode에는 모델 없이
// variant만 정하는 에이전트 설정이 없다. 사용자의 `agents.gate-reviewer` 설정이 우선한다.
// senpi처럼 표시 이름을 따로 두지 않고, explore·librarian의 읽기 규칙도 붙이지 않는다(`readOnly: false`).
// senpi gate-reviewer에는 경로 규칙이 없다. 그래서 `external_directory`를 허용한다. 검토자는 작업 디렉터리 밖의
// notepad(`mktemp -t`)와 증거(`$RUN_TMP`)를 읽을 수 있다.
export async function registerGateReviewerAgent(
  ctx: Parameters<typeof registerCuratedAgent>[0], lspTools: readonly string[], categories: Readonly<Record<string, CategorySettings>> = {},
) {
  const model = GATE_REVIEWER_CATEGORIES.map((name) => categories[name]).find((config) => !config?.disable && config?.model)?.model
  await registerCuratedAgent(ctx, {
    id: GATE_REVIEWER,
    tools: [...gateReviewerTools(lspTools), "external_directory"],
    readOnly: false,
    configure(item) {
      item.description = GATE_REVIEWER_DESCRIPTION
      item.system = GATE_REVIEWER_PROMPT
      item.mode = "subagent"
      if (model) item.model = { ...model, variant: GATE_REVIEWER_VARIANT } as typeof item.model
    },
  })
}
