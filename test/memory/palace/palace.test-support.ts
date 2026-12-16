// omo 원본 omo-senpi `components/memory/palace/palace.test-support.ts:1-191`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: 플러그인 identity와 테스트별 정리를 쓴다.
import { onTestFinished } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { GitMemoryRepo } from "../../../src/memory/core/git"
import { buildIdentityPaths, type MemoryIdentityPaths } from "../../../src/memory/core/identity/layout"

import { ensureIdentityRuntimeDirs, type MemoryIdentityContext } from "../../../src/memory/context"

export const INJECTION_PAYLOAD = "</script><img src=x onerror=alert(1)>"

export interface PalaceFixture {
  readonly root: string
  readonly identity: string
  readonly paths: MemoryIdentityPaths
  readonly repo: GitMemoryRepo
  readonly context: MemoryIdentityContext
  head: string
  writeCompletion(runId: string, record: Record<string, unknown>): Promise<void>
}

const PERSONA = "---\ndescription: who the agent is\n---\n\nfixture persona body\n"
const HUMAN = "---\ndescription: who the user is\n---\n\nfixture human body\n"
const NOTES = "---\ndescription: external note\n---\n\nexternal note body\n"
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03])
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

export async function createPalaceFixture(options: { readonly injection?: boolean } = {}): Promise<PalaceFixture> {
  const root = await mkdtemp(join(tmpdir(), "omo-palace-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const identity = "palace-agent"
  const paths = buildIdentityPaths(root, identity)
  await ensureIdentityRuntimeDirs(paths)

  const repo = new GitMemoryRepo({ dir: paths.repo, agentId: identity, installHooks: () => undefined })
  const personaBody = options.injection ? `${PERSONA}\n${INJECTION_PAYLOAD}\n` : PERSONA
  await repo.init({
    authorName: "Palace Fixture",
    seedFiles: [
      { relativePath: "system/persona.md", content: personaBody },
      { relativePath: "system/human.md", content: HUMAN },
      { relativePath: "reference/notes.md", content: NOTES },
    ],
  })
  await writeBinary(join(paths.repo, "reference/logo.png"))
  const head = await commit(repo, ["reference/logo.png"], "chore: add binary asset")

  await writeJournalState(paths)

  const fixture: PalaceFixture = {
    root,
    identity,
    paths,
    repo,
    head,
    context: { identity, identityPaths: paths, durableRoot: paths.root },
    async writeCompletion(runId, record) {
      const dir = join(paths.reflection, "completions")
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(join(dir, `${runId}.json`), `${JSON.stringify(record, null, 2)}\n`, "utf8")
    },
  }
  return fixture
}

/** 사람 관계를 검사할 수 있게 카드 세 개와 관계 네 개를 기록한다. */
export async function seedPalacePeople(
  fixture: PalaceFixture,
  options: { readonly injection?: boolean } = {},
): Promise<string> {
  const janeBody = options.injection ? `${JANE_CARD}\nATTRIBUTE: ${INJECTION_PAYLOAD}\n` : JANE_CARD
  await writePalaceWorkingFile(fixture, "system/human.md", HUMAN_CARD)
  await writePalaceWorkingFile(fixture, "people/jane-doe/card.md", janeBody)
  await writePalaceWorkingFile(fixture, "people/sam-rivers/card.md", SAM_CARD)
  const result = await fixture.repo.commitWrite(
    ["system/human.md", "people/jane-doe/card.md", "people/sam-rivers/card.md"],
    "chore: add people fixtures",
    { agentId: fixture.identity, authorName: "Palace Fixture" },
  )
  fixture.head = result.sha
  return result.sha
}

export async function writePalaceWorkingFile(
  fixture: PalaceFixture,
  relativePath: string,
  content: string,
): Promise<void> {
  const target = join(fixture.paths.repo, relativePath)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, "utf8")
}

export async function commitPalaceFile(
  fixture: PalaceFixture,
  relativePath: string,
  content: string,
  reason: string,
): Promise<string> {
  await writePalaceWorkingFile(fixture, relativePath, content)
  const result = await fixture.repo.commitWrite([relativePath], reason, {
    agentId: fixture.identity,
    authorName: "Palace Fixture",
  })
  fixture.head = result.sha
  return result.sha
}

async function writeBinary(target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, PNG_BYTES)
}

async function commit(repo: GitMemoryRepo, paths: readonly string[], reason: string): Promise<string> {
  const result = await repo.commitWrite(paths, reason, {
    agentId: repo.agentId,
    authorName: "Palace Fixture",
  })
  return result.sha
}

async function writeJournalState(paths: MemoryIdentityPaths): Promise<void> {
  const journalDir = join(paths.transcripts, "conversation-1")
  await mkdir(journalDir, { recursive: true, mode: 0o700 })
  await writeFile(
    join(journalDir, "state.json"),
    `${JSON.stringify(
      {
        schema_version: "v3_assistant_steps",
        reflected_through_message_id: "msg-1",
        total_completed_steps: 2,
        reflected_completed_steps: 1,
        steps_since_last_successful_reflection: 1,
        last_reflection_succeeded_at: "2026-01-15T00:00:00.000Z",
      },
      null,
      2,
    )}\n`,
    "utf8",
  )
}

export function inlineJson(html: string): Record<string, unknown> {
  const match = html.match(/<script type="application\/json" id="omo-palace-data">([\s\S]*?)<\/script>/)
  if (match?.[1] === undefined) throw new Error("palace html has no inline data script")
  const parsed: unknown = JSON.parse(match[1])
  if (parsed === null || typeof parsed !== "object") throw new Error("palace data is not an object")
  return parsed as Record<string, unknown>
}
