// omo 원본 omo-senpi `components/memory/palace/people.test.ts`(oh-my-openagent 2253abb938)의 `collectPeople` 테스트를 이식했다.
// 카드 내용은 omo `palace.test-support.ts`와 같다.
// omo 원본 `components/memory/palace/people.test.ts:113-150`(oh-my-openagent 12aa4f6e90)의 HTML 검사도 포함한다.
// 바꾼 점: 그래프 검사의 fixture는 seed 파일로 한 번에 커밋한다. HTML 검사는 palace 공통 fixture를 쓴다.
import { describe, expect, onTestFinished, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { GitMemoryRepo } from "../../../src/memory/core/git/repo"
import { collectPeople } from "../../../src/memory/palace/people"
import { readFile } from "node:fs/promises"
import { generatePalaceHtml } from "../../../src/memory/palace/generator"
import { createPalaceFixture, inlineJson, seedPalacePeople } from "./palace.test-support"

const LIMITS = { maxEntries: 40, maxEntryChars: 200 } as const

const PERSONA = "---\ndescription: who the agent is\n---\n\nfixture persona body\n"
const HUMAN = "---\ndescription: who the user is\n---\n\nfixture human body\n"
const HUMAN_CARD = [
  "---",
  "description: who the user is",
  "kind: person",
  'aliases: ["Boss"]',
  "---",
  "",
  "IDENTITY: the person you work with",
  "RELATIONSHIP: works-with: jane-doe",
  "RELATIONSHIP: mentors: sam-rivers",
  "",
].join("\n")
const JANE_CARD = [
  "---",
  "description: Person - Jane Doe",
  "kind: person",
  'aliases: ["Jane","JD"]',
  "---",
  "",
  "IDENTITY: staff engineer",
  "ATTRIBUTE: senior-engineer: prefers small diffs",
  "RELATIONSHIP: reports-to: human",
  "",
].join("\n")
const SAM_CARD = [
  "---",
  "description: Person - Sam Rivers",
  "kind: person",
  "---",
  "",
  "IDENTITY: designer",
  "RELATIONSHIP: collaborates: unknown-person",
  "",
].join("\n")

async function fixture(options: { readonly people?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "memory-palace-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const repo = new GitMemoryRepo({ dir: join(root, "repo"), agentId: "palace-agent", installHooks: () => undefined })
  await repo.init({
    seedFiles: [
      { relativePath: "system/persona.md", content: PERSONA },
      ...(options.people === true
        ? [
            { relativePath: "system/human.md", content: HUMAN_CARD },
            { relativePath: "people/jane-doe/card.md", content: JANE_CARD },
            { relativePath: "people/sam-rivers/card.md", content: SAM_CARD },
          ]
        : [{ relativePath: "system/human.md", content: HUMAN }]),
    ],
  })
  const head = await repo.head()
  return { repo, head }
}

async function writeWorkingFile(repo: GitMemoryRepo, relativePath: string, content: string) {
  const target = join(repo.dir, relativePath)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, "utf8")
}

describe("palace people graph", () => {
  test("#given committed people cards #when the graph is collected #then nodes carry slug, name and kind from card frontmatter", async () => {
    const { repo, head } = await fixture({ people: true })

    const people = await collectPeople(repo, head, { enabled: true, limits: LIMITS })

    expect(people?.nodes.map((node) => node.slug).sort()).toEqual(["human", "jane-doe", "sam-rivers"])
    const jane = people?.nodes.find((node) => node.slug === "jane-doe")
    expect(jane?.displayName).toBe("Jane Doe")
    expect(jane?.kind).toBe("person")
    expect(jane?.aliases).toEqual(["Jane", "JD"])
  }, 30_000)

  test("#given RELATIONSHIP card lines #when the graph is collected #then edges match those lines and resolve to known slugs", async () => {
    const { repo, head } = await fixture({ people: true })

    const people = await collectPeople(repo, head, { enabled: true, limits: LIMITS })

    expect(people?.edges).toEqual([
      { source: "human", predicate: "works-with", target: "jane-doe", targetSlug: "jane-doe" },
      { source: "human", predicate: "mentors", target: "sam-rivers", targetSlug: "sam-rivers" },
      { source: "jane-doe", predicate: "reports-to", target: "human", targetSlug: "human" },
      { source: "sam-rivers", predicate: "collaborates", target: "unknown-person", targetSlug: undefined },
    ])
  }, 30_000)

  test("#given a card line that is not a RELATIONSHIP #when the graph is collected #then it produces no edge", async () => {
    const { repo, head } = await fixture({ people: true })

    const people = await collectPeople(repo, head, { enabled: true, limits: LIMITS })

    expect(people?.edges.some((edge) => edge.predicate === "senior-engineer")).toBe(false)
    expect(people?.edges.every((edge) => edge.target.length > 0)).toBe(true)
  }, 30_000)

  test("#given an uncommitted people card #when the graph is collected #then the node is labelled as absent from the system prompt", async () => {
    const { repo, head } = await fixture({ people: true })
    await writeWorkingFile(repo, "people/kim-lee/card.md", '---\ndescription: Person - Kim Lee\nkind: person\naliases: ["Kim"]\n---\n\nIDENTITY: draft person\n')

    const people = await collectPeople(repo, head, { enabled: true, limits: LIMITS })

    const kim = people?.nodes.find((node) => node.slug === "kim-lee")
    expect(kim?.state).toBe("uncommitted - not active in system prompt")
    expect(people?.nodes.find((node) => node.slug === "jane-doe")?.state).toBe("committed")
  }, 30_000)

  test("#given a repo without a people directory #when the graph is collected #then only the primary human node is present and no edges are derived", async () => {
    const { repo, head } = await fixture()

    const people = await collectPeople(repo, head, { enabled: true, limits: LIMITS })

    expect(people?.nodes.map((node) => node.slug)).toEqual(["human"])
    expect(people?.edges).toEqual([])
  }, 30_000)

  test("#given people.enabled false #when the graph is collected #then no people section is produced", async () => {
    const { repo, head } = await fixture({ people: true })

    const people = await collectPeople(repo, head, { enabled: false, limits: LIMITS })

    expect(people).toBeUndefined()
  }, 30_000)

  test("#given a card whose entry exceeds the configured limit #when the graph is collected #then the diagnostic is surfaced with its card path", async () => {
    const { repo, head } = await fixture({ people: true })

    const people = await collectPeople(repo, head, { enabled: true, limits: { maxEntries: 40, maxEntryChars: 10 } })

    expect(people?.diagnostics.some((entry) => entry.path === "people/jane-doe/card.md")).toBe(true)
  }, 30_000)
})

describe("palace people HTML", () => {
  test("#given people.enabled true #when the palace is generated #then the inline payload carries the derived graph", async () => {
    const fixture = await createPalaceFixture()
    await seedPalacePeople(fixture)

    const result = await generatePalaceHtml(fixture.context, { people: { enabled: true, limits: LIMITS } })
    const html = await readFile(result.path, "utf8")
    const data = inlineJson(html)

    const people = data.people
    expect(people).not.toBeUndefined()
    expect(JSON.stringify(people)).toContain("jane-doe")
    expect(html).toContain('data-tab="people"')
  }, 30_000)

  test("#given people.enabled false #when the palace is generated #then the panel and its tab are absent", async () => {
    const fixture = await createPalaceFixture()
    await seedPalacePeople(fixture)

    const result = await generatePalaceHtml(fixture.context, { people: { enabled: false, limits: LIMITS } })
    const html = await readFile(result.path, "utf8")
    const data = inlineJson(html)

    expect(data.people).toBeUndefined()
    expect(html).not.toContain('data-tab="people"')
    expect(html).not.toContain('id="panel-people"')
  }, 30_000)

  test("#given a people card carrying a script-breakout payload #when the palace is generated #then the raw payload never reaches the document", async () => {
    const fixture = await createPalaceFixture()
    await seedPalacePeople(fixture, { injection: true })

    const result = await generatePalaceHtml(fixture.context, { people: { enabled: true, limits: LIMITS } })
    const html = await readFile(result.path, "utf8")

    expect(html).not.toContain("</script><img")
    expect(JSON.stringify(inlineJson(html))).toContain("onerror=alert(1)")
  }, 30_000)
})
