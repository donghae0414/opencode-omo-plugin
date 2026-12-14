import { afterEach, describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

import type { MemoryIdentity } from "../../../../src/memory/core/identity"
import { assertLinearCommits, createConcurrencyKit, type ChildHarness } from "./two-process-kit.test-support"

const writerChildPath = fileURLToPath(new URL("./writer-child.ts", import.meta.url))

const kit = createConcurrencyKit()
afterEach(kit.cleanup)

function spawnWriter(
  fixtureValue: Awaited<ReturnType<typeof kit.fixture>>,
  mode: "normal" | "kill-holder" | "recovery",
  writerId: string,
): ChildHarness {
  return kit.harnessFor(writerChildPath, [
    mode,
    fixtureValue.identity.paths.repo,
    fixtureValue.identity.paths.locks,
    writerId,
    "10",
    fixtureValue.contentionPath,
  ])
}

async function assertTwentyLinearCommits(identity: MemoryIdentity): Promise<void> {
  await assertLinearCommits(identity, 20)
}

describe("one memory identity across real Bun processes", () => {
  test("#given two synchronized tool writers #when each makes ten writes #then twenty linear commits land with observed lock contention", async () => {
    // #given
    const shared = await kit.fixture()
    const first = spawnWriter(shared, "normal", "first")
    const second = spawnWriter(shared, "normal", "second")
    await Promise.all([first.waitForLine("ready"), second.waitForLine("ready")])
    const holding = Promise.race([first.waitForLine("holding"), second.waitForLine("holding")])
    const contended = Promise.race([first.waitForLine("contended"), second.waitForLine("contended")])

    // #when
    first.send("go")
    second.send("go")
    await Promise.all([holding, contended])
    first.send("release-first")
    second.send("release-first")
    await Promise.all([first.waitForPrefix("done:"), second.waitForPrefix("done:")])
    await Promise.all([kit.expectSuccessful(first), kit.expectSuccessful(second)])

    // #then
    const contentionAttempts = (await readFile(shared.contentionPath, "utf8")).split("\n").filter(Boolean)
    expect(contentionAttempts.length).toBeGreaterThanOrEqual(1)
    await assertTwentyLinearCommits(shared.identity)
  }, 30_000)
})
