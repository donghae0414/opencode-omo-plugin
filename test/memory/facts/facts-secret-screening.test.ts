import { describe, expect, test } from "bun:test"

import { FactsFailureStore } from "../../../src/memory/core/facts/failures-store"

import { FactsExtractorRunner } from "../../../src/memory/facts/facts-runner"
import { findTool, fixture, runnerOptions } from "./facts-runner.test-support"

describe("facts secret screening", () => {
  test("#given a batch whose planned content carries a vendor token #when the apply is refused #then the endpoint parks after one failure with the secret reason", async () => {
    // given: the child's own extraction succeeded, so the refusal must come from the commit gate
    const { root, identity, queue } = await fixture()
    const runner = new FactsExtractorRunner(runnerOptions(root, identity, queue, "fact", {
      launch: async (input) => {
        const tool = findTool(input, "record_fact")
        expect((await tool.execute({
          scope: "project",
          text: "the token is ghp_Ab3dEf5hJ7kL9mN1pQ3rS5tU7vW9xY1zB3C5",
          date: "2026-08-10",
        })).isError).toBe(false)
        return { status: "completed" }
      },
    }))

    // when
    const result = await runner.launchPending()

    // then: non-retryable - parked after ONE failure, not after five
    expect(result.status).toBe("failed")
    const store = new FactsFailureStore({ identityPaths: identity.paths })
    const state = await store.readFailures()
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({
      state: "parked",
      streak: 1,
      lastReason: "secret_like_content",
      nextEligibleAt: null,
    })
    expect(state.entries[0]?.lastDetail ?? "").not.toContain("ghp_Ab3dEf5hJ7kL9mN1pQ3rS5tU7vW9xY1zB3C5")
  }, 30_000)
})
