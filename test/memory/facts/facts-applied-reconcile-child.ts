// Test child for facts-applied-recovery.test.ts: a fresh engine process running the facts
// extractor's own session-start reconcile over an identity whose onboarding apply was interrupted.
import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"

import { FactsExtractorRunner } from "../../../src/memory/facts/facts-runner"


const root = process.argv[2]
if (root === undefined) process.exit(2)

const runner = new FactsExtractorRunner({
  identity: { id: "apply-agent", paths: buildIdentityPaths(root, "apply-agent") },
  settings: () => ({ facts: { enabled: true, debounceSettles: 4 }, agreements: { enabled: true, needsHumanThreshold: 3, maxItems: 40 },
    people: { enabled: true, max_entries: 40, max_entry_chars: 200 }, agents: {} }),
  resolveModel: async () => { throw new Error("reconcile must not resolve a model") },
  launch: async () => { throw new Error("reconcile must not launch") },
  logger: { warn: (message, fields) => console.error(message, JSON.stringify(fields)) },
})
const result = await runner.reconcilePending()
process.exit(result.status === "empty" ? 0 : 1)
