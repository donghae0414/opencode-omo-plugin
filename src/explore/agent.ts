import type { Plugin } from "@opencode/plugin"
import { EXPLORE_DESCRIPTION, buildExplorePrompt } from "./prompt.ts"

// Our transform runs after opencode's built-in agent plugin and before its config agent plugin, so a user's own
// `agents.explore` settings still replace what is set here.
export async function registerExploreAgent(agent: Pick<Plugin.Context["agent"], "transform">, lspTools: readonly string[]) {
  await agent.transform((editor) => {
    if (!editor.get("explore")) return
    editor.update("explore", (item) => {
      item.description = EXPLORE_DESCRIPTION
      item.system = buildExplorePrompt(new Set(lspTools))
      // Rules match last-wins: right after the built-in deny-all, the LSP allows stay below any rule a user adds.
      const denyAll = item.permissions.findIndex((rule) => rule.action === "*" && rule.resource === "*" && rule.effect === "deny")
      item.permissions.splice(denyAll + 1, 0, ...lspTools.map((action) => ({ action, resource: "*", effect: "allow" as const })))
    })
  })
}
