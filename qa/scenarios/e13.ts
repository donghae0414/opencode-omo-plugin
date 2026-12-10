import { EXPLORE_DESCRIPTION } from "../../src/explore/prompt.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

export const USER_EXPLORE_SYSTEM = "QA user explore prompt: answer with file paths only."

// Runs with { agents: { explore: { system: USER_EXPLORE_SYSTEM } } } in opencode.json.
export async function e13(host: QaHost) {
  // given
  await host.createSession()
  await host.plugin()

  // when
  const explore = await host.agent("explore", "explore")

  // then
  check(explore.system === USER_EXPLORE_SYSTEM, "the user's agents.explore.system did not win over the plugin prompt")
  check(explore.description === EXPLORE_DESCRIPTION, "fields the user did not set lost the plugin value")
  check(explore.permissions.some(rule => rule.action === "lsp_find_references" && rule.effect === "allow"),
    "explore lost the lsp_* allow rules")
}
