// omo 원본 omo-senpi `components/memory/commands/people.test-support.ts`(oh-my-openagent 2253abb938)를 이식했다. 카드와 관찰 내용은 같다.
// 바꾼 점: senpi 명령 컨텍스트 대신 이 플러그인의 명령 포트(`MemoryCommandDeps`)를 만든다. 알림은 `notices`에, 명령 오류는 결과의 `error`에 있다.
import { onTestFinished } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Notice } from "../../../src/goal/notice.ts"
import { GitMemoryRepo } from "../../../src/memory/core/git/repo"
import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"
import type { MemoryCommandDeps, MemoryCommandIdentity } from "../../../src/memory/commands/shared.ts"
import { runPeople } from "../../../src/memory/commands/people.ts"
import { readSettings } from "../../../src/options.ts"
import { createFakeServerContext } from "../../helpers/fake-context.ts"

export const SESSION = "people-session"
export const LIMITS = { maxEntries: 40, maxEntryChars: 200 } as const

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

export const JANE_CARD = [
  "---",
  "description: Person - Jane Doe",
  "kind: person",
  'aliases: ["Jane","JD"]',
  "---",
  "",
  "IDENTITY: staff engineer",
  "ATTRIBUTE: prefers small diffs",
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

/** A person whose record holds nothing at all: no card entry, no observation ledger. */
const BLANK_CARD = ["---", "description: Person - Nia Blank", "kind: person", "---", ""].join("\n")

function observationsFile(count: number): string {
  const lines = ["---", "description: Observations - Jane Doe", "---", "", "## Explicit", ""]
  for (let index = 0; index < count; index += 1) {
    const day = String(index + 1).padStart(2, "0")
    lines.push(`- [2026-03-${day}] explicit note ${index + 1} <!-- src: s-${index + 1} -->`)
  }
  lines.push(
    "",
    "## Inductive",
    "",
    "- [2026-01-05] tends to review in the morning <!-- pattern: cadence; confidence: low -->",
  )
  return `${lines.join("\n")}\n`
}

export async function tempIdentity(): Promise<MemoryCommandIdentity> {
  const root = await mkdtemp(join(tmpdir(), "memory-people-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return { identity: "people-agent", paths: buildIdentityPaths(root, "people-agent") }
}

export async function seededRepo(identity: MemoryCommandIdentity, files: readonly { readonly relativePath: string; readonly content: string }[]) {
  await new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.identity, installHooks: () => undefined }).init({ seedFiles: files })
}

export async function peopleFixture(observationCount = 0): Promise<MemoryCommandIdentity> {
  const identity = await tempIdentity()
  await seededRepo(identity, [
    { relativePath: "system/human.md", content: HUMAN_CARD },
    { relativePath: "people/jane-doe/card.md", content: JANE_CARD },
    { relativePath: "people/sam-rivers/card.md", content: SAM_CARD },
    { relativePath: "people/nia-blank/card.md", content: BLANK_CARD },
    ...(observationCount === 0
      ? []
      : [{ relativePath: "people/jane-doe/observations.md", content: observationsFile(observationCount) }]),
  ])
  return identity
}

export function fakeDeps(
  identity: MemoryCommandIdentity,
  options: { readonly memory?: Readonly<Record<string, unknown>>; readonly people?: MemoryCommandDeps["people"]; readonly transcripts?: MemoryCommandDeps["transcripts"] } = {},
) {
  const notices: Notice[] = []
  const deps: MemoryCommandDeps = {
    settings: readSettings({ memory: options.memory ?? {} }, (problem) => { throw new Error(problem) }).memory,
    sessions: { get: async (sessionID) => (sessionID === SESSION ? { identity: identity.identity, paths: identity.paths } as never : undefined) },
    session: createFakeServerContext().context.session,
    notify: async (_sessionID, notice) => void notices.push(notice),
    bustPromptCache: () => {},
    ...(options.people === undefined ? {} : { people: options.people }),
    ...(options.transcripts === undefined ? {} : { transcripts: options.transcripts }),
  }
  return { deps, notices }
}

export async function invoke(
  harness: { readonly deps: MemoryCommandDeps; readonly notices: readonly Notice[] },
  args: string,
): Promise<{ readonly text: string; readonly level: "info" | "error" }> {
  return runPeople(harness.deps, SESSION, args).then(
    () => ({ text: harness.notices.at(-1)?.message ?? "", level: "info" as const }),
    (error: unknown) => ({ text: error instanceof Error ? error.message : String(error), level: "error" as const }),
  )
}
