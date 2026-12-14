import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { FactsExtractorRunner } from "../../../src/memory/facts/facts-runner"
import { fixture, runnerOptions } from "./facts-runner.test-support"

describe("people routing gate", () => {
  test("#given people routing disabled #when a person record is applied #then it falls back to monthly notes", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const runner = new FactsExtractorRunner(runnerOptions(root, identity, queue, "person"))

    // when
    const result = await runner.launchPending()

    // then
    expect(result.status).toBe("committed")
    expect(await readFile(join(identity.paths.repo, "notes", "facts", "2026-08.md"), "utf8")).toContain(
      "Mina prefers concise reviews.",
    )
    expect(existsSync(join(identity.paths.repo, "people", "mina"))).toBe(false)
  }, 90_000)
})
