// senpi `memory-core/src/retention/stamp.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 내부의 memory-core 모듈을 사용한다.
import { randomUUID } from "node:crypto"
import { join } from "node:path"

import { readFile, rename, rm, writeFile } from "../fs/resilient"
import type { RetentionCursor } from "./budget"
import type { RuntimeCapCursor } from "./cap"

const CURSOR_FILE = "retention.json"
const STAMPS_FILE = "maintenance.json"

export type MaintenanceStamp = "maintenanceAt" | "retentionAt"

export async function readMaintenanceStamp(runtimeDir: string, stamp: MaintenanceStamp): Promise<number | undefined> {
  const value = (await readMaintenanceStamps(runtimeDir))[stamp]
  return value !== undefined && Number.isFinite(value) ? value : undefined
}

export async function writeMaintenanceStamp(runtimeDir: string, stamp: MaintenanceStamp, at: number): Promise<void> {
  const stamps = await readMaintenanceStamps(runtimeDir)
  await writeJsonAtomically(join(runtimeDir, STAMPS_FILE), { version: 1, ...stamps, [stamp]: at })
}

async function readMaintenanceStamps(runtimeDir: string): Promise<Partial<Record<MaintenanceStamp, number>>> {
  let parsed: { readonly maintenanceAt?: unknown; readonly retentionAt?: unknown }
  try {
    parsed = JSON.parse(await readFile(join(runtimeDir, STAMPS_FILE), "utf8")) as typeof parsed
  } catch {
    return {}
  }
  return {
    ...(typeof parsed?.maintenanceAt === "number" ? { maintenanceAt: parsed.maintenanceAt } : {}),
    ...(typeof parsed?.retentionAt === "number" ? { retentionAt: parsed.retentionAt } : {}),
  }
}

export function retentionCursorPath(runtimeDir: string): string {
  return join(runtimeDir, CURSOR_FILE)
}

export interface RetentionResumePoints {
  readonly cursor?: RetentionCursor
  readonly cap?: RuntimeCapCursor
  readonly capStalled?: true
}

interface StoredCursor {
  readonly store?: unknown
  readonly lastName?: unknown
  readonly tier?: unknown
  readonly clock?: unknown
}

export async function readRetentionResumePoints(runtimeDir: string): Promise<RetentionResumePoints> {
  let parsed: { readonly cursor?: StoredCursor; readonly cap?: StoredCursor; readonly capStalled?: unknown }
  try {
    parsed = JSON.parse(await readFile(retentionCursorPath(runtimeDir), "utf8")) as typeof parsed
  } catch {
    return {}
  }
  if (parsed.cursor?.store === "cap") return capResumePoint(parsed.cursor)
  const resumed = capResumePoint(parsed.cap)
  const cap =
    resumed.cap !== undefined && parsed.capStalled === true ? { ...resumed, capStalled: true as const } : resumed
  const cursor = parsed.cursor
  if (typeof cursor?.store !== "string") return cap
  return {
    cursor: { store: cursor.store, ...(typeof cursor.lastName === "string" ? { lastName: cursor.lastName } : {}) },
    ...cap,
  }
}

function capResumePoint(cursor: StoredCursor | undefined): RetentionResumePoints {
  if (cursor?.store !== "cap" || typeof cursor.tier !== "string" || typeof cursor.lastName !== "string") return {}
  if (typeof cursor.clock !== "number" || !Number.isFinite(cursor.clock)) return {}
  return { cap: { store: "cap", tier: cursor.tier, clock: cursor.clock, lastName: cursor.lastName } }
}

export async function retentionResumePending(runtimeDir: string): Promise<boolean> {
  const points = await readRetentionResumePoints(runtimeDir)
  return points.cursor !== undefined || (points.cap !== undefined && points.capStalled !== true)
}

export async function writeRetentionResumePoints(runtimeDir: string, points: RetentionResumePoints): Promise<void> {
  await writeJsonAtomically(retentionCursorPath(runtimeDir), { version: 1, ...points })
}

async function writeJsonAtomically(target: string, value: object): Promise<void> {
  const temporary = `${target}.tmp-${randomUUID()}`
  try {
    await writeFile(temporary, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600 })
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

export async function clearRetentionCursor(runtimeDir: string): Promise<void> {
  await rm(retentionCursorPath(runtimeDir), { force: true })
}
