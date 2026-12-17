// omo packages/senpi-task/src/store/record-store.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 어댑터가 쓰는 선언만 옮겼다.
import { existsSync, readdirSync, readFileSync, rmSync, statSync, type Stats } from "node:fs"
import { join } from "node:path"

import { parseTaskId, type TaskId, type TaskRecord } from "../state"
import { taskEventLogPath } from "./event-log"
import { withTaskRecordLock } from "./record-lock"
import { parseTaskRecord } from "./record-parse"
import { TaskRecordCollisionError, writeRecord, type RecordWriteDeps } from "./record-write"
import { resolveStateDir } from "./state-dir"
import type { ListTaskRecordsResult, StateDirConfig, TaskRecordDiagnostic, TaskRecordStore } from "./types"

export { TaskRecordCollisionError } from "./record-write"

export type TaskRecordStoreOptions = RecordWriteDeps & {
  // Test seam: the rename-retry branch is win32-only, so tests inject the platform instead of
  // running only on Windows CI. Production omits this and reads process.platform.
  readonly platform?: NodeJS.Platform
}

type CacheEntry = {
  readonly selectedPath: string
  readonly record: TaskRecord
  // Every rewrite is an atomic rename (record-write.ts), so a new inode marks it even when the size and a
  // coarse filesystem mtime both stay the same: a same-length effect_seq bump read stale without it (#10708).
  readonly ino: number
  readonly mtimeMs: number
  readonly size: number
}

export function createTaskRecordStore(
  config: StateDirConfig,
  options: TaskRecordStoreOptions = {},
): TaskRecordStore {
  const stateDir = resolveStateDir(config)
  const platform = options.platform ?? process.platform
  const cache = new Map<string, CacheEntry>()

  function cacheSet(path: string): void {
    const selectedPath = recordWritePath(path)
    const record = readSelectedRecord(selectedPath)
    if (record === null) return
    const stat = statSync(selectedPath)
    cache.set(path, { selectedPath, record, ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size })
  }

  return {
    stateDir,
    save(record) {
      const path = taskPath(stateDir, parseTaskId(record.task_id))
      if (existsSync(spawnFailurePath(path)))
        throw new TaskRecordCollisionError({ taskId: parseTaskId(record.task_id), path })
      writeRecord(path, record, "create", platform, options)
      cacheSet(path)
    },
    replace(record) {
      const taskId = parseTaskId(record.task_id)
      const path = taskPath(stateDir, taskId)
      withTaskRecordLock(path, () => {
        writeRecord(recordWritePath(path), record, "replace", platform, options)
        cacheSet(path)
      })
    },
    mutate(taskId, mutation) {
      const parsedTaskId = parseTaskId(taskId)
      const path = taskPath(stateDir, parsedTaskId)
      return withTaskRecordLock(path, () => {
        const current = readRecord(path)
        if (current === null) return null
        const next = mutation(current)
        if (next !== current) writeRecord(recordWritePath(path), next, "replace", platform, options)
        cacheSet(path)
        return next
      })
    },
    load(taskId) {
      return readCached(taskPath(stateDir, parseTaskId(taskId)), cache)
    },
    list() {
      return listRecords(stateDir, cache)
    },
    remove(taskId) {
      const parsedTaskId = parseTaskId(taskId)
      const path = taskPath(stateDir, parsedTaskId)
      withTaskRecordLock(path, () => removeRecord(stateDir, parsedTaskId, cache))
    },
  }
}

function removeRecord(
  stateDir: string,
  taskId: TaskId,
  cache: Map<string, CacheEntry>,
): void {
  // Record-last ordering: a crash mid-cleanup never orphans a record pointing at nothing.
  // (1) children/<taskId>/ recursively (session transcripts)
  rmSync(join(stateDir, "children", String(taskId)), { recursive: true, force: true })
  // (2) completion spill file
  rmSync(join(stateDir, "completion-results", `${taskId}.txt`), { force: true })
  // (3) task event log
  const logPath = taskEventLogPath(stateDir, String(taskId))
  rmSync(logPath, { force: true })
  // (4) record LAST
  const recordPath = taskPath(stateDir, taskId)
  rmSync(recordPath, { force: true })
  rmSync(spawnFailurePath(recordPath), { force: true })
  cache.delete(recordPath)
}

function listRecords(stateDir: string, cache: Map<string, CacheEntry>): ListTaskRecordsResult {
  const tasksDir = join(stateDir, "tasks")
  const records: TaskRecord[] = []
  const diagnostics: TaskRecordDiagnostic[] = []
  const seen = new Set<string>()

  for (const file of readDirectoryNames(tasksDir)
    .filter((entry) => entry.endsWith(".json"))
    .toSorted()) {
    const path = join(tasksDir, file)
    seen.add(path)
    try {
      const record = readCached(path, cache)
      if (record !== null) records.push(record)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      diagnostics.push({ type: "parse_error", path, message: error.message })
    }
  }

  // Prune cached records that no longer exist on disk (e.g. TTL cleanup in another process).
  for (const key of cache.keys()) {
    if (!seen.has(key) && key.startsWith(tasksDir)) cache.delete(key)
  }

  return { records, diagnostics }
}

function readDirectoryNames(directory: string): string[] {
  try {
    return readdirSync(directory)
  } catch (error) {
    if (isEnoent(error)) return []
    throw error
  }
}

function readCached(path: string, cache: Map<string, CacheEntry>): TaskRecord | null {
  const selectedPath = recordWritePath(path)
  let stat: Stats
  try {
    stat = statSync(selectedPath)
  } catch (error) {
    if (isEnoent(error)) {
      cache.delete(path)
      return null
    }
    throw error
  }

  const hit = cache.get(path)
  if (
    hit !== undefined &&
    hit.selectedPath === selectedPath &&
    hit.ino === stat.ino &&
    hit.mtimeMs === stat.mtimeMs &&
    hit.size === stat.size
  ) {
    return hit.record
  }

  const record = readSelectedRecord(selectedPath)
  if (record !== null)
    cache.set(path, { selectedPath, record, ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size })
  return record
}

function readRecord(path: string): TaskRecord | null {
  return readSelectedRecord(recordWritePath(path))
}

function readSelectedRecord(path: string): TaskRecord | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
    return parseTaskRecord(parsed, path)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    throw error
  }
}

function taskPath(stateDir: string, taskId: TaskId): string {
  return join(stateDir, "tasks", `${taskId}.json`)
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

function spawnFailurePath(path: string): string {
  return `${path}.spawn-failed`
}

function recordWritePath(path: string): string {
  const failed = spawnFailurePath(path)
  return existsSync(failed) ? failed : path
}
