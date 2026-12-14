import { join } from "node:path"

import { createLockRecord, type LockRecord } from "../core/locks/lock-record"
import { withLock } from "../core/locks/acquire"
import { type AcquireLockOptions } from "../core/locks/acquire-core"

type TerminalLock = <T>(
  lockPath: string,
  record: LockRecord,
  operation: () => Promise<T>,
  options: AcquireLockOptions,
) => Promise<T>

export async function withRunTerminalGate<T>(
  runDir: string,
  runId: string,
  operation: () => Promise<T>,
  lock: TerminalLock = withLock,
  createRecord: typeof createLockRecord = createLockRecord,
): Promise<T> {
  const record = await createRecord("reflection-finalize", { runId })
  return lock(join(runDir, "terminalization.lock"), record, operation, {
    waitTimeoutMs: Number.POSITIVE_INFINITY,
  })
}
