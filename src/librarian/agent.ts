import type { Plugin } from "@opencode/plugin"
import { curatedPermissions, curatedReadTools, registerCuratedAgent } from "../agents/curated.ts"
import type { Rule } from "../agents/curated.ts"
import { REMOTE_RESEARCH } from "../agents/remote-research.ts"
import { LIBRARIAN_DESCRIPTION, buildLibrarianPrompt } from "./prompt.ts"

const LIBRARIAN = "librarian"

const librarianTools = (lspTools: readonly string[], research: boolean) =>
  curatedReadTools(lspTools, research ? REMOTE_RESEARCH : undefined)

export function librarianPermissions(lspTools: readonly string[], research: boolean): Rule[] {
  return curatedPermissions(librarianTools(lspTools, research))
}

// 모델을 설정하지 않는다. 그래서 librarian은 호출한 에이전트의 모델로 실행한다. opencode는 사용자의
// `agents.librarian` 설정을 외부 플러그인 뒤에 적용한다. 그래서 사용자 설정이 우선한다.
export async function registerLibrarianAgent(
  ctx: Parameters<typeof registerCuratedAgent>[0],
  lspTools: readonly string[],
  research: boolean,
) {
  await registerCuratedAgent(ctx, {
    id: LIBRARIAN,
    tools: librarianTools(lspTools, research),
    configure(item) {
      item.name = "Librarian" as typeof item.name
      item.description = LIBRARIAN_DESCRIPTION
      item.system = buildLibrarianPrompt(new Set(lspTools), research ? REMOTE_RESEARCH : undefined)
      item.mode = "subagent"
    },
  })
}
