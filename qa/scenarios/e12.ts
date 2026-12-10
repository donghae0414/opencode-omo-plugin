import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

// Runs with the plugin option { lsp: { enabled: false } } and the QA tool probe plugin.
export async function e12(host: QaHost) {
  // given
  await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  // when
  const names = await host.toolNames("tools")
  const explore = await host.agent("explore", "explore")

  // then
  check(names.includes("todo"), "the tool probe does not see this plugin's tools")
  check(!names.some(name => name.startsWith("lsp_")), "an lsp_* tool is registered with lsp.enabled false")
  check(typeof explore.system === "string" && explore.system.includes("You are a codebase search specialist"),
    "explore agent does not carry the senpi prompt")
  check(!/lsp/i.test(explore.system), "the explore prompt mentions LSP with lsp.enabled false")
  check(!explore.permissions.some(rule => rule.action.startsWith("lsp_")), "explore allows an lsp_* tool with lsp.enabled false")
}
