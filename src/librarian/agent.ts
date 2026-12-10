import type { Plugin } from "@opencode/plugin"
import { LIBRARIAN, REMOTE_RESEARCH } from "./broker.ts"
import { LIBRARIAN_DESCRIPTION, buildLibrarianPrompt } from "./prompt.ts"

type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

const allow = (action: string): Rule => ({ action, resource: "*", effect: "allow" })

// The read rules of opencode's own explore agent, without its shell, webfetch and websearch: remote reads go
// through the broker only.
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

// No model is set, so the librarian runs on the caller's model. A user's `agents.librarian` config is applied after
// external plugins and still wins.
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
    // A wholly denied tool is left out of an agent's tool list, so the other agents never see the broker.
    for (const other of editor.list()) {
      if (other.id !== LIBRARIAN) other.permissions.push({ action: REMOTE_RESEARCH, resource: "*", effect: "deny" })
    }
  })
}
