import { expect, onTestFinished } from "bun:test"
import { randomUUID } from "node:crypto"
import { appendFile, mkdtemp, readFile, readdir, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FactsQueue } from "../../../src/memory/core/facts/queue"
import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"
import type { MemoryIdentity } from "../../../src/memory/core/identity/resolve"
import type { TranscriptEntry } from "../../../src/memory/core/journal/entries"
import type { FactsExtractorRunnerOptions } from "../../../src/memory/facts/facts-runner"
import { DEFAULT_AGREEMENTS_POLICY } from "../../../src/memory/core/agreements/types"
import type { FactsLaunchInput, FactsRunLedger, FactsSettings } from "../../../src/memory/facts/facts-runner-types"
import type { FactsRecordTool } from "../../../src/memory/facts/facts-record-tool"
import { removeTree } from "../../../src/memory/core/fs/remove-tree"

export const AVAILABLE_MODEL = "omo-mock/mock-1"
export const settings = (): FactsSettings => ({
  facts: { enabled: true, debounceSettles: 4 },
  agreements: { enabled: true, ...DEFAULT_AGREEMENTS_POLICY },
  people: { enabled: true, max_entries: 40, max_entry_chars: 200 },
  agents: {},
})

export function findTool(input: FactsLaunchInput, name: string): FactsRecordTool {
  const tool = input.tools.find((candidate) => candidate.name === name)
  if (tool === undefined) throw new Error(`missing tool ${name}`)
  return tool
}

export async function fixture(now?: () => Date, options: { readonly registerCleanup?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "omo-facts-runner-"))
  const cleanup = () => removeTree(root)
  if (options.registerCleanup !== false) onTestFinished(cleanup)
  const identity: MemoryIdentity = {
    id: "facts-agent",
    safeSlug: "facts-agent",
    paths: buildIdentityPaths(root, "facts-agent"),
  }
  const queue = new FactsQueue({ identityPaths: identity.paths, ...(now === undefined ? {} : { now }) })
  await enqueue(queue, identity, "session-1", "m1", "The project uses Bun.")
  return { root, identity, queue, cleanup }
}

export async function enqueue(
  queue: FactsQueue,
  identity: MemoryIdentity,
  conversationId: string,
  messageId: string,
  text: string,
): Promise<void> {
  const entries: TranscriptEntry[] = [
    {
      kind: "user",
      text,
      captured_at: "2026-08-10T00:00:00.000Z",
      source_line_id: `${messageId}:user`,
      source_message_id: messageId,
    },
  ]
  await queue.enqueue({
    identity: identity.id,
    sessionId: conversationId,
    conversationId,
    entries,
  })
}

export function runnerOptions(
  _root: string,
  identity: MemoryIdentity,
  queue: FactsQueue,
  mode: "fact" | "empty" | "malformed" | "fail" | "person" | "timeout",
  overrides: Partial<FactsExtractorRunnerOptions> = {},
): FactsExtractorRunnerOptions {
  return {
    identity,
    queue,
    settings,
    resolveModel: async () => ({ kind: "resolved", model: AVAILABLE_MODEL }),
    deadlineMs: 10_000,
    // Fresh per launch, exactly like production `randomUUID`: a pinned batchId would hide the
    // failure-identity collision that pruned-name reuse used to cause.
    createBatchId: () => randomUUID(),
    launch: async (input) => {
      if (mode === "fail") return { status: "failed", cause: "child_failed" }
      if (mode === "timeout") return { status: "failed", cause: "deadline" }
      const tool = findTool(input, "record_fact")
      if (mode === "fact") {
        expect((await tool.execute({
          scope: "project",
          text: `fixture consumed ${input.payload.entries.length} queue entries`,
          date: "2026-08-10",
        })).isError).toBe(false)
      } else if (mode === "person") {
        expect((await tool.execute({
          scope: "person",
          person: { name: "Mina", aliases: ["Min"] },
          text: "Mina prefers concise reviews.",
          date: "2026-08-10",
        })).isError).toBe(false)
      } else if (mode === "malformed") {
        await appendFile(
          input.extractionPath,
          '{"scope":"project","person":{"name":"Mina","aliases":[]},"text":"bad","date":"2026-08-10"}\n',
        )
      }
      return { status: "completed" }
    },
    now: () => new Date("2026-08-10T12:00:00.000Z"),
    ...overrides,
  }
}

/**
 * Every facts run dir's ledger, in creation order. A drain produces several runs whose ledgers
 * carry a frozen test clock, so the ordering frame is the directory's own creation timestamp
 * (nanosecond `birthtimeNs`), never the injected `now`.
 */
export async function runLedgers(identity: MemoryIdentity): Promise<FactsRunLedger[]> {
  const runs = join(identity.paths.facts, "runs")
  const names = await readdir(runs)
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      createdAt: (await stat(join(runs, name), { bigint: true })).birthtimeNs,
      ledger: JSON.parse(await readFile(join(runs, name, "ledger.json"), "utf8")) as FactsRunLedger,
    })),
  )
  return dated
    .sort((left, right) =>
      left.createdAt === right.createdAt
        ? left.name.localeCompare(right.name)
        : left.createdAt < right.createdAt
          ? -1
          : 1,
    )
    .map((entry) => entry.ledger)
}

export async function onlyRunDir(identity: MemoryIdentity): Promise<string> {
  const runs = join(identity.paths.facts, "runs")
  const names = await readdir(runs)
  expect(names).toHaveLength(1)
  return join(runs, names[0] ?? "missing")
}
