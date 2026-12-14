import type { FactsFailureRecord, FactsFailuresFile } from "../../../src/memory/core/facts/failures-schema.ts"
import type { MemoryIdentityPaths } from "../../../src/memory/core/identity/layout.ts"
import { NOW, writeRepo } from "./fixture.ts"

export function parked(overrides: Partial<FactsFailureRecord> = {}): FactsFailureRecord {
  return {
    conversationId: "conv-parked",
    end_message_id: "msg-parked",
    end_snapshot_line: 2,
    state: "parked",
    streak: 5,
    firstFailureAt: "2026-08-16T09:00:00.000Z",
    lastFailureAt: "2026-08-16T11:00:00.000Z",
    lastReason: "deadline_exceeded",
    lastFailureId: "batch-parked",
    nextEligibleAt: null,
    parkedAt: "2026-08-16T11:00:00.000Z",
    ...overrides,
  }
}

export const BACKOFF: FactsFailureRecord = {
  conversationId: "conv-backoff",
  end_message_id: "msg-backoff",
  end_snapshot_line: 4,
  state: "backoff",
  streak: 2,
  firstFailureAt: "2026-08-16T10:00:00.000Z",
  lastFailureAt: "2026-08-16T11:30:00.000Z",
  lastReason: "child_exit",
  lastFailureId: "batch-backoff",
  nextEligibleAt: "2026-08-16T12:12:00.000Z",
}

export function seedFailures(paths: MemoryIdentityPaths, entries: readonly FactsFailureRecord[]): void {
  const ledger: FactsFailuresFile = { version: 1, updatedAt: new Date(NOW).toISOString(), entries }
  writeRepo(paths.factsQueue, "failures.json", JSON.stringify(ledger))
}
