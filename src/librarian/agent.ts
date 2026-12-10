import type { Plugin } from "@opencode/plugin"
import { curatedPermissions, registerCuratedAgent } from "../agents/curated.ts"
import type { Rule } from "../agents/curated.ts"
import { LIBRARIAN, REMOTE_RESEARCH } from "./broker.ts"
import { LIBRARIAN_DESCRIPTION, buildLibrarianPrompt } from "./prompt.ts"

const librarianTools = (lspTools: readonly string[], research: boolean) =>
  ["grep", "glob", "read", ...lspTools, ...(research ? [REMOTE_RESEARCH] : [])]

// opencode explore 에이전트의 읽기 규칙이다. 셸, webfetch, websearch는 뺀다. 원격 읽기는 브로커만 사용한다.
const LIBRARIAN_RULES: readonly Rule[] = [
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
  { action: "subagent", resource: "*", effect: "deny" },
  { action: "external_directory", resource: "*", effect: "allow" },
]

export function librarianPermissions(lspTools: readonly string[], research: boolean): Rule[] {
  return curatedPermissions(librarianTools(lspTools, research), LIBRARIAN_RULES)
}

// 모델을 설정하지 않는다. 그래서 librarian은 호출한 에이전트의 모델로 실행한다. opencode는 사용자의
// `agents.librarian` 설정을 외부 플러그인 뒤에 적용한다. 그래서 사용자 설정이 우선한다.
export async function registerLibrarianAgent(
  agent: Pick<Plugin.Context["agent"], "transform">,
  lspTools: readonly string[],
  research: boolean,
) {
  await registerCuratedAgent(agent, {
    id: LIBRARIAN,
    tools: librarianTools(lspTools, research),
    rules: LIBRARIAN_RULES,
    configure(item) {
      item.name = "Librarian" as typeof item.name
      item.description = LIBRARIAN_DESCRIPTION
      item.system = buildLibrarianPrompt(new Set(lspTools), research ? REMOTE_RESEARCH : undefined)
      item.mode = "subagent"
    },
  })
  if (!research) return
  // opencode는 전부 거부된 도구를 에이전트의 도구 목록에서 뺀다. 그래서 다른 에이전트는 브로커를 보지 못한다.
  await agent.transform((editor) => {
    for (const other of editor.list()) {
      if (other.id !== LIBRARIAN) other.permissions.push({ action: REMOTE_RESEARCH, resource: "*", effect: "deny" })
    }
  })
}
