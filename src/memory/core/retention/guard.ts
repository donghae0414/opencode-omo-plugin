// senpi `memory-core/src/retention/guard.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 내부의 memory-core 모듈을 사용한다.
import { join } from "node:path"

import { mkdir, readFile } from "../fs/resilient"
import { LockContentionError, createLockRecord, reflectionSchedulerLockPath, withLock } from "../locks"
import { recordReflectionRunIdMark, scanReflectionRunHighWater } from "../reflection/run-id-high-water"
import type { RetentionContext } from "./policy"

export interface ReflectionRetentionGuard {
  readonly highWater: number
  readonly reserved: ReadonlySet<string>
  readonly reservedConversationIds: ReadonlySet<string>
}

export async function readReflectionRetentionGuard(
  context: RetentionContext,
): Promise<ReflectionRetentionGuard | undefined> {
  await mkdir(context.paths.locks, { recursive: true, mode: 0o700 })
  const record = await createLockRecord("reflection-scheduler", { runId: "runtime-retention" })
  try {
    return await withLock(
      reflectionSchedulerLockPath(context.paths.locks),
      record,
      async () => {
        const highWater = await scanReflectionRunHighWater(context.paths)
        if (highWater > 0) await recordReflectionRunIdMark(context.paths.reflection, highWater)
        const reservations = await readReservations(context.paths.reflection)
        return { highWater, reserved: reservations.runIds, reservedConversationIds: reservations.conversationIds }
      },
      { waitTimeoutMs: 0 },
    )
  } catch (error) {
    if (error instanceof LockContentionError) return undefined
    throw error
  }
}

export async function reservedRunIds(reflectionDir: string): Promise<ReadonlySet<string>> {
  return (await readReservations(reflectionDir)).runIds
}

export async function readReservations(
  reflectionDir: string,
): Promise<{ readonly runIds: Set<string>; readonly conversationIds: Set<string> }> {
  const runIds = new Set<string>()
  const conversationIds = new Set<string>()
  for (const name of ["active.lock", "pending.json"]) {
    const record = await readFile(join(reflectionDir, name), "utf8")
      .then(
        (raw) =>
          JSON.parse(raw) as { readonly runId?: unknown; readonly request?: { readonly conversationIds?: unknown } },
      )
      .catch(() => undefined)
    if (typeof record?.runId === "string") runIds.add(record.runId)
    const ids = record?.request?.conversationIds
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") conversationIds.add(id)
  }
  return { runIds, conversationIds }
}

export class LazyRetentionGuard {
  private pending: Promise<ReflectionRetentionGuard | undefined> | undefined
  value: ReflectionRetentionGuard | undefined
  busy = false

  constructor(private readonly context: RetentionContext) {}

  async get(): Promise<ReflectionRetentionGuard | undefined> {
    this.pending ??= readReflectionRetentionGuard(this.context).then((guard) => {
      this.value = guard
      this.busy = guard === undefined
      return guard
    })
    return this.pending
  }
}
