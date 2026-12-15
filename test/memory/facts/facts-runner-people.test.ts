// omo 원본 omo-senpi `components/memory/facts-runner-people.test.ts`(oh-my-openagent 2253abb938)를 이식했다.
// 바꾼 점: omo 설정(`loadConfig`) 대신 이 플러그인의 facts 설정(`settings`)으로 people을 끈다.
import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { GitMemoryRepo } from "../../../src/memory/core/git/repo"
import type { FactsPayload } from "../../../src/memory/core/facts/extraction"
import { FactsExtractorRunner } from "../../../src/memory/facts/facts-runner"
import { fixture, runnerOptions, settings } from "./facts-runner.test-support"

describe("people routing gate", () => {
  test("#given default people settings #when a person record is applied #then it routes to the person ledger with a new card", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const runner = new FactsExtractorRunner(runnerOptions(root, identity, queue, "person"))

    // when
    const result = await runner.launchPending()

    // then
    expect(result.status).toBe("committed")
    expect(await readFile(join(identity.paths.repo, "people", "mina", "observations.md"), "utf8")).toContain(
      "Mina prefers concise reviews.",
    )
    expect(await readFile(join(identity.paths.repo, "people", "mina", "card.md"), "utf8")).toContain("kind: person")
  }, 90_000)

  test("#given people routing disabled #when a person record is applied #then it falls back to monthly notes", async () => {
    // given
    const { root, identity, queue } = await fixture()
    const runner = new FactsExtractorRunner(
      runnerOptions(root, identity, queue, "person", {
        settings: () => ({ ...settings(), people: { enabled: false, max_entries: 40, max_entry_chars: 200 } }),
      }),
    )

    // when
    const result = await runner.launchPending()

    // then
    expect(result.status).toBe("committed")
    expect(await readFile(join(identity.paths.repo, "notes", "facts", "2026-08.md"), "utf8")).toContain(
      "Mina prefers concise reviews.",
    )
    expect(existsSync(join(identity.paths.repo, "people", "mina"))).toBe(false)
  }, 90_000)

  test("#given person cards in the repo #when a batch launches #then the payload names the known people and the primary human aliases", async () => {
    // given
    const { root, identity, queue } = await fixture()
    await new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.id, installHooks: () => undefined }).init({
      seedFiles: [
        { relativePath: "system/human.md", content: '---\ndescription: who the user is\nkind: person\naliases: ["Boss"]\n---\n\nIDENTITY: the user\n' },
        { relativePath: "people/jane-doe/card.md", content: '---\ndescription: Person - Jane Doe\nkind: person\naliases: ["JD"]\n---\n\nIDENTITY: staff engineer\n' },
        { relativePath: "people/no-card/observations.md", content: "---\ndescription: Observations - nobody\n---\n" },
      ],
    })
    const payloads: FactsPayload[] = []
    const runner = new FactsExtractorRunner(
      runnerOptions(root, identity, queue, "fact", {
        launch: async (input) => {
          payloads.push(input.payload)
          return { status: "failed", cause: "child_failed" }
        },
      }),
    )

    // when
    await runner.launchPending()

    // then
    expect(payloads[0]?.knownPeople).toEqual([{ slug: "jane-doe", displayName: "Jane Doe", aliases: ["JD"] }])
    expect(payloads[0]?.primaryHuman).toEqual({ slug: "human", aliases: ["Boss"] })
  }, 90_000)
})
