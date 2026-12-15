// omo 원본 omo-senpi `components/memory/commands/people.test.ts`, `people-selection.test.ts`, `people-gate.test.ts`
// (oh-my-openagent 2253abb938)를 이식했다.
// 바꾼 점: senpi 명령 컨텍스트의 알림 대신 이 플러그인의 알림(`notices`)과 명령 오류를 검사한다. 등록 확인은 opencode 명령 편집기에서 본다.
import { describe, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { GitMemoryRepo } from "../../../src/memory/core/git/repo"
import { parseMemoryFile } from "../../../src/memory/core/memfs/frontmatter"
import { parsePeopleCard } from "../../../src/memory/core/people"
import { registerMemoryCommands } from "../../../src/memory/commands/register.ts"
import { derivePeopleGraph, OBSERVATIONS_PER_LEVEL, resolvePersonQuery, selectObservations } from "../../../src/memory/commands/people-runtime"
import { createFakeServerContext } from "../../helpers/fake-context.ts"
import { fakeDeps, invoke, JANE_CARD, LIMITS, peopleFixture, seededRepo, tempIdentity } from "./people.test-support"

describe("people graph derivation", () => {
  test("#given three cards with four RELATIONSHIP lines #when the graph is derived #then nodes and edges match those lines exactly", async () => {
    // given
    const identity = await peopleFixture()

    // when
    const graph = await derivePeopleGraph(identity, LIMITS)

    // then
    expect(graph.nodes.map((node) => node.slug).sort()).toEqual(["human", "jane-doe", "nia-blank", "sam-rivers"])
    expect(graph.edges).toEqual([
      { source: "human", predicate: "works-with", target: "jane-doe", targetSlug: "jane-doe" },
      { source: "human", predicate: "mentors", target: "sam-rivers", targetSlug: "sam-rivers" },
      { source: "jane-doe", predicate: "reports-to", target: "human", targetSlug: "human" },
      { source: "sam-rivers", predicate: "collaborates", target: "unknown-person", targetSlug: undefined },
    ])
  }, 30_000)

  test("#given a repository without any card #when the graph is derived #then it holds no node and no edge", async () => {
    // given
    const identity = await tempIdentity()
    await seededRepo(identity, [{ relativePath: "system/persona.md", content: "---\ndescription: P\n---\nbody\n" }])

    // when
    const graph = await derivePeopleGraph(identity, LIMITS)

    // then
    expect(graph.nodes).toEqual([])
    expect(graph.edges).toEqual([])
  }, 30_000)
})

describe("person query resolution", () => {
  test("#given an alias #when the query resolves #then it hits the owning slug", async () => {
    // given
    const identity = await peopleFixture()
    const graph = await derivePeopleGraph(identity, LIMITS)

    // when
    const resolved = resolvePersonQuery(graph.nodes, "jd")

    // then
    expect(resolved).toEqual({ kind: "hit", slug: "jane-doe" })
  }, 30_000)

  test("#given an unknown name #when the query resolves #then it misses with close slugs", async () => {
    // given
    const identity = await peopleFixture()
    const graph = await derivePeopleGraph(identity, LIMITS)

    // when
    const resolved = resolvePersonQuery(graph.nodes, "jane doh")

    // then
    expect(resolved).toEqual({ kind: "miss", close: ["jane-doe"] })
  }, 30_000)
})

describe("observation selection", () => {
  test("#given more observations than the per-level cap #when they are selected #then each level keeps the newest twenty, newest first", async () => {
    // given
    const identity = await peopleFixture(25)

    // when
    const groups = await selectObservations(identity, "jane-doe", LIMITS, { all: false })

    // then
    const explicit = groups.find((group) => group.section === "Explicit")
    expect(OBSERVATIONS_PER_LEVEL).toBe(20)
    expect(explicit?.entries.length).toBe(20)
    expect(explicit?.entries[0]?.date).toBe("2026-03-25")
    expect(explicit?.entries.at(-1)?.date).toBe("2026-03-06")
    expect(groups.find((group) => group.section === "Inductive")?.entries.length).toBe(1)
  }, 30_000)

  test("#given the all flag #when observations are selected #then every entry survives", async () => {
    // given
    const identity = await peopleFixture(25)

    // when
    const groups = await selectObservations(identity, "jane-doe", LIMITS, { all: true })

    // then
    expect(groups.find((group) => group.section === "Explicit")?.entries.length).toBe(25)
  }, 30_000)
})

describe("/people command", () => {
  test("#given a fixture repository #when /people runs #then the derived roster and edge sets are surfaced through one notification", async () => {
    // given
    const identity = await peopleFixture()
    const harness = fakeDeps(identity)

    // when
    const result = await invoke(harness, "")

    // then
    expect(result.level).toBe("info")
    expect(result.text).toContain("# People (4)")
    for (const line of ["human  human (Boss)", "  |- works-with -> jane-doe", "  `- mentors -> sam-rivers", "  `- collaborates -> unknown-person (no card)"])
      expect(result.text).toContain(line)
    expect(result.text).toContain("4 relationships across 4 cards.")
    expect(harness.notices).toEqual([{ title: "/people", message: result.text, variant: "info" }])
  }, 30_000)

  test("#given an unknown name #when /people runs #then the error preserves close slugs", async () => {
    // given
    const identity = await peopleFixture()
    const harness = fakeDeps(identity)

    // when
    const result = await invoke(harness, "jane doh")

    // then
    expect(result).toEqual({ text: 'no person matches "jane doh"; closest slugs: jane-doe', level: "error" })
    expect(harness.notices).toEqual([])
  }, 30_000)

  test("#given a person with observations #when /people <name> runs #then parsed card fields and capped observation selection are surfaced", async () => {
    // given
    const identity = await peopleFixture(25)
    const harness = fakeDeps(identity)

    // when
    const card = parsePeopleCard(parseMemoryFile(JANE_CARD).body, LIMITS).card
    const observations = await selectObservations(identity, "jane-doe", LIMITS, { all: false })
    const result = await invoke(harness, "Jane")

    // then
    expect(card.entries).toEqual([
      { prefix: "IDENTITY", content: "staff engineer" },
      { prefix: "ATTRIBUTE", content: "prefers small diffs" },
      { prefix: "RELATIONSHIP", content: "reports-to: human" },
    ])
    expect(observations.find((group) => group.section === "Explicit")?.entries.map((entry) => entry.date)).toEqual(
      Array.from({ length: 20 }, (_, index) => `2026-03-${String(25 - index).padStart(2, "0")}`),
    )
    expect(result.text).toContain("# Jane Doe (jane-doe)\nkind: person | aliases: Jane, JD\nstate: committed | path: people/jane-doe/card.md")
    for (const line of ["IDENTITY: staff engineer", "ATTRIBUTE: prefers small diffs", "RELATIONSHIP: reports-to: human"])
      expect(result.text).toContain(line)
    expect(result.text).toContain("### Explicit (20)\n- [2026-03-25] explicit note 25")
    expect(harness.notices).toEqual([{ title: "/people", message: result.text, variant: "info" }])
  }, 30_000)

  test("#given the all flag #when /people <name> --all runs #then every observation renders", async () => {
    // given
    const identity = await peopleFixture(25)

    // when
    const result = await invoke(fakeDeps(identity), "jane-doe --all")

    // then
    expect(result.text).toContain("### Explicit (25)")
  }, 30_000)

  test("#given a card line carrying an aws key #when /people renders the card #then the key is masked", async () => {
    // given: a card committed before secret screening existed, so the repo has no screening hook
    const identity = await tempIdentity()
    await new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.identity, installHooks: () => undefined }).init({
      seedFiles: [
        {
          relativePath: "people/alice-wong/card.md",
          content: ["---", "description: Person - Alice Wong", "kind: person", "---", "", "IDENTITY: engineer", "ATTRIBUTE: AKIAABCDEFGHIJKLMNOP", ""].join("\n"),
        },
      ],
    })
    const harness = fakeDeps(identity)

    // when
    const result = await invoke(harness, "alice-wong")

    // then
    expect(result.text).not.toContain("AKIAABCDEFGHIJKLMNOP")
    expect(result.text).toContain("***")
    expect(harness.notices.at(-1)).toEqual({ title: "/people", message: result.text, variant: "info" })
  }, 30_000)
})

describe("people command people.enabled gate", () => {
  test("#given people.enabled false #when /people runs #then it refuses without reading any record", async () => {
    // given: repo 경로가 파일이라서 기록을 읽으면 실패하는 identity
    const identity = await tempIdentity()
    await mkdir(dirname(identity.paths.repo), { recursive: true })
    await writeFile(identity.paths.repo, "not a repository")
    const enabled = await invoke(fakeDeps(identity), "")
    const harness = fakeDeps(identity, { memory: { people: { enabled: false } } })

    // when
    const result = await invoke(harness, "")

    // then
    expect(enabled.level).toBe("error")
    expect(enabled.text).not.toBe("people records are disabled (memory.people.enabled)")
    expect(result).toEqual({ text: "people records are disabled (memory.people.enabled)", level: "error" })
    expect(harness.notices).toEqual([])
  }, 30_000)

  test("#given people.enabled false #when the suite registers #then /people is still present", async () => {
    // given
    const identity = await peopleFixture()
    const host = createFakeServerContext()

    // when
    await registerMemoryCommands(host.context.command, fakeDeps(identity, { memory: { people: { enabled: false } } }).deps)

    // then
    expect(host.commands().map((command) => command.name)).toContain("people")
  }, 30_000)
})
