// senpi `memory-core/src/retention/reflection-health-signal.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 내부의 memory-core 모듈을 사용한다.
import { join } from "node:path"

import { readFile } from "../fs/resilient"
import { listNames } from "./policy"

const SUCCESS_OUTCOMES = new Set(["merged", "no_changes"])

export type ReflectionTerminalKind = "success" | "failed" | "abandoned" | "quarantined" | "parked"

export interface UnreflectedRetentionGate {
  readonly open: boolean
  readonly newest?: { readonly kind: Exclude<ReflectionTerminalKind, "success">; readonly at: string }
}

export async function readUnreflectedRetentionGate(
  reflectionDir: string,
  reflectionEnabled: boolean,
  admit: () => boolean = () => true,
): Promise<UnreflectedRetentionGate | undefined> {
  if (!reflectionEnabled) return { open: true }
  const parkedAt = await readJson(join(reflectionDir, "park.json")).then((park) => stringField(park, "parkedAt"))
  if (parkedAt !== undefined) return { open: false, newest: { kind: "parked", at: parkedAt } }
  let lastSuccess: number | undefined
  let lastFailure: { readonly kind: "failed" | "abandoned" | "quarantined"; readonly at: number } | undefined
  const failure = (kind: "failed" | "abandoned" | "quarantined", at: number): void => {
    if (lastFailure === undefined || at > lastFailure.at) lastFailure = { kind, at }
  }
  const completions = join(reflectionDir, "completions")
  for (const name of await listNames(completions)) {
    if (!name.endsWith(".json")) continue
    if (!admit()) return undefined
    const record = await readJson(join(completions, name))
    const outcome = stringField(record, "outcome")
    const at = parse(stringField(record, "finishedAt"))
    if (outcome === undefined || at === undefined) continue
    if (SUCCESS_OUTCOMES.has(outcome)) lastSuccess = Math.max(lastSuccess ?? at, at)
    else failure("failed", at)
  }
  const runs = join(reflectionDir, "runs")
  for (const name of await listNames(runs)) {
    if (!admit()) return undefined
    const abandoned = parse(stringField(await readJson(join(runs, name, "abandoned.json")), "generation"))
    if (abandoned !== undefined) failure("abandoned", abandoned)
    const quarantined = parse(stringField(await readJson(join(runs, name, "quarantined.json")), "generation"))
    if (quarantined !== undefined) failure("quarantined", quarantined)
  }
  if (lastFailure === undefined || (lastSuccess !== undefined && lastSuccess >= lastFailure.at)) return { open: true }
  return { open: false, newest: { kind: lastFailure.kind, at: new Date(lastFailure.at).toISOString() } }
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"))
  } catch {
    return undefined
  }
}

function stringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const field = (value as Record<string, unknown>)[key]
  return typeof field === "string" && field.length > 0 ? field : undefined
}

function parse(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const at = Date.parse(value)
  return Number.isNaN(at) ? undefined : at
}
