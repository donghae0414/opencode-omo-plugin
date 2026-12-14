import { onTestFinished } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FactsFailureStore } from "../../../src/memory/core/facts/failures-store"
import { buildIdentityPaths, type MemoryIdentityPaths } from "../../../src/memory/core/identity/layout"
import { readMemoryReceipts } from "../../../src/memory/core/receipts/receipts"

import { FactsTerminalWrites } from "../../../src/memory/facts/facts-terminal-writes"
import type { MemoryReceiptsPort } from "../../../src/memory/facts/receipts-port"
import { writeRunJsonAtomic } from "../../../src/memory/facts/worker/run-artifacts"

export const NOW = new Date("2026-08-11T10:00:00.000Z")
export const target = { conversationId: "conversation-a", endMessageId: "m-9", endSnapshotLine: 9 }

export async function factsRun(): Promise<{ paths: MemoryIdentityPaths; runDir: string; batchId: string }> {
  const root = await mkdtemp(join(tmpdir(), "facts-receipts-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const paths = buildIdentityPaths(root, "agent-test")
  const batchId = "batch-0001"
  const runDir = join(paths.facts, "runs", "facts-abc-1")
  await mkdir(runDir, { recursive: true })
  await writeRunJsonAtomic(join(runDir, "ledger.json"), {
    version: 1,
    runId: "facts-abc-1",
    kind: "facts",
    startedAt: NOW.toISOString(),
    hardDeadlineAt: 1,
    terminationGraceMs: 1,
    deadlineAt: 2,
    batchId,
    queued: [],
  })
  return { paths, runDir, batchId }
}

export function writes(paths: MemoryIdentityPaths, receipts?: MemoryReceiptsPort): FactsTerminalWrites {
  return new FactsTerminalWrites({
    failures: new FactsFailureStore({ identityPaths: paths, now: () => NOW }),
    now: () => NOW,
    markConsumed: async () => undefined,
    receiptsDir: paths.runtime,
    ...(receipts === undefined ? {} : { receipts }),
  })
}

export async function read(paths: MemoryIdentityPaths) {
  return [...(await readMemoryReceipts(paths.runtime, { kind: "facts" })).receipts].reverse()
}
