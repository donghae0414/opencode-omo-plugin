import type { Plugin } from "@opencode/plugin"
import { LIBRARIAN, REMOTE_RESEARCH } from "./broker.ts"
import { LIBRARIAN_DESCRIPTION, buildLibrarianPrompt } from "./prompt.ts"

type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

const allow = (action: string): Rule => ({ action, resource: "*", effect: "allow" })

// opencode explore 에이전트의 읽기 규칙이다. 셸, webfetch, websearch는 뺀다. 원격 읽기는 브로커만 사용한다.
export function librarianPermissions(lspTools: readonly string[], research: boolean): Rule[] {
  return [
    { action: "*", resource: "*", effect: "deny" },
    allow("grep"),
    allow("glob"),
    allow("read"),
    { action: "read", resource: "*.env", effect: "ask" },
    { action: "read", resource: "*.env.*", effect: "ask" },
    { action: "read", resource: "*.env.example", effect: "allow" },
    ...lspTools.map(allow),
    ...(research ? [allow(REMOTE_RESEARCH)] : []),
    { action: "subagent", resource: "*", effect: "deny" },
    allow("external_directory"),
  ]
}

// 모델을 설정하지 않는다. 그래서 librarian은 호출한 에이전트의 모델로 실행한다. opencode는 사용자의
// `agents.librarian` 설정을 외부 플러그인 뒤에 적용한다. 그래서 사용자 설정이 우선한다.
export async function registerLibrarianAgent(
  agent: Pick<Plugin.Context["agent"], "transform">,
  lspTools: readonly string[],
  research: boolean,
) {
  await agent.transform((editor) => {
    editor.update(LIBRARIAN, (item) => {
      item.name = "Librarian" as typeof item.name
      item.description = LIBRARIAN_DESCRIPTION
      item.system = buildLibrarianPrompt(new Set(lspTools), research ? REMOTE_RESEARCH : undefined)
      item.mode = "subagent"
      item.permissions = librarianPermissions(lspTools, research)
    })
    if (!research) return
    // opencode는 전부 거부된 도구를 에이전트의 도구 목록에서 뺀다. 그래서 다른 에이전트는 브로커를 보지 못한다.
    for (const other of editor.list()) {
      if (other.id !== LIBRARIAN) other.permissions.push({ action: REMOTE_RESEARCH, resource: "*", effect: "deny" })
    }
  })
}
