import { registerCuratedAgent } from "../agents/curated.ts"
import { GATE_REVIEWER_DESCRIPTION, GATE_REVIEWER_PROMPT } from "./prompt.ts"

export const GATE_REVIEWER = "gate-reviewer"

// senpi의 도구 목록(eval, read, find, grep, ls, bash, write, lsp_*)에 대응하는 opencode 도구이다.
// eval은 Code Mode `execute`, find는 `glob`, bash는 `shell`이다. opencode에는 ls 도구가 없다. opencode는 `write`의
// 파일 쓰기를 `edit` 권한으로 확인한다. 그래서 보고서를 쓰려면 `edit`도 허용해야 한다.
export const gateReviewerTools = (lspTools: readonly string[]) =>
  ["read", "glob", "grep", "shell", "write", "edit", "execute", ...lspTools]

// 모델을 설정하지 않는다. 그래서 호출한 에이전트의 모델로 실행한다. 사용자의 `agents.gate-reviewer` 설정이 우선한다.
// senpi처럼 표시 이름을 따로 두지 않고, explore·librarian의 읽기 규칙도 붙이지 않는다(`readOnly: false`).
// senpi gate-reviewer에는 경로 규칙이 없다. 그래서 `external_directory`를 허용한다. 검토자는 작업 디렉터리 밖의
// notepad(`mktemp -t`)와 증거(`$RUN_TMP`)를 읽을 수 있다.
export async function registerGateReviewerAgent(ctx: Parameters<typeof registerCuratedAgent>[0], lspTools: readonly string[]) {
  await registerCuratedAgent(ctx, {
    id: GATE_REVIEWER,
    tools: [...gateReviewerTools(lspTools), "external_directory"],
    readOnly: false,
    configure(item) {
      item.description = GATE_REVIEWER_DESCRIPTION
      item.system = GATE_REVIEWER_PROMPT
      item.mode = "subagent"
    },
  })
}
