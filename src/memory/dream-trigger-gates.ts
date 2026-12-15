// omo 원본 omo-senpi `components/memory/dream-trigger-gates.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: 설정은 이 플러그인의 `MemorySettings`(`options.ts`)에서 읽는다. 키와 기본값은 omo와 같다.
import { join } from "node:path"

import type { MemorySettings } from "../options.ts"
import { readFile } from "./core/fs/resilient"
import type { DreamOrigin } from "./core/reflection/machine"

/** transcript 기반 자동 dream origin의 unreflected-volume 하한이다. 단위는 UTF-8 바이트이다(plan todo 24). */
export const DREAM_VOLUME_GATE_BYTES = 8192

/**
 * pressure dream은 `min_hours_between` 대신 자기의 짧은 간격을 쓴다(#15054). `no_changes`로 끝난 idle dream이
 * 교정 trim을 하루 동안 막으면 안 된다. 그러나 목표에 계속 못 미치는 trim이 정상으로 끝난 turn마다
 * 다시 시작해서도 안 된다.
 */
const PRESSURE_DREAM_SPACING_MS = 3_600_000

export interface DreamTriggerSettings {
  readonly enabled: boolean
  readonly idleMinutes: number
  readonly minHoursBetween: number
  readonly shutdownLaunch: boolean
  readonly autoSelectMax: number
  readonly autoSelectMaxChars: number
}

export const DEFAULT_DREAM_TRIGGER_SETTINGS: DreamTriggerSettings = {
  enabled: true,
  idleMinutes: 30,
  minHoursBetween: 24,
  shutdownLaunch: true,
  autoSelectMax: 5,
  autoSelectMaxChars: 150000,
}

/** 바인딩된 identity의 확정된 dream 정책이다. 에이전트별 override가 필드마다 우선한다. */
export function resolveDreamTriggerSettings(settings: Pick<MemorySettings, "dream" | "agents">, agentName?: string): DreamTriggerSettings {
  const base = settings.dream
  const override = agentName === undefined ? undefined : settings.agents[agentName]?.dream
  return {
    enabled: override?.enabled ?? base.enabled,
    idleMinutes: override?.idle_minutes ?? base.idle_minutes,
    minHoursBetween: override?.min_hours_between ?? base.min_hours_between,
    shutdownLaunch: override?.shutdown_launch ?? base.shutdown_launch,
    autoSelectMax: override?.auto_select_max ?? base.auto_select_max,
    autoSelectMaxChars: override?.auto_select_max_chars ?? base.auto_select_max_chars,
  }
}

export type DreamGateRejection = "disabled" | "shutdown_disabled" | "too_soon" | "insufficient_volume"

export type DreamGateDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly rejection: DreamGateRejection }

/** gate 입력을 늦게 probe한다. 그러므로 이른 거부는 나중 probe의 비용을 내지 않는다. */
export interface DreamGateProbe {
  readonly nowMs: number
  readonly lastDreamAtMs: () => Promise<number | null>
  readonly unreflectedBytes: () => Promise<number>
}

/**
 * 하나뿐인 dream gate 평가이다. manual은 모든 자동 gate를 건너뛴다. pressure는 dream.enabled와
 * 자기의 1시간 간격을 적용한다. min_hours_between과 transcript volume은 적용하지 않는다. idle과
 * shutdown은 추가로 unreflected volume이 8192 바이트보다 커야 한다. shutdown은 shutdown_launch도
 * 필요하다.
 */
export async function evaluateDreamGates(
  origin: DreamOrigin,
  settings: DreamTriggerSettings,
  probe: DreamGateProbe,
): Promise<DreamGateDecision> {
  if (origin === "manual") return { allowed: true }
  if (!settings.enabled) return { allowed: false, rejection: "disabled" }
  if (origin === "shutdown" && !settings.shutdownLaunch) return { allowed: false, rejection: "shutdown_disabled" }
  const lastDreamAtMs = await probe.lastDreamAtMs()
  const spacingMs = origin === "pressure" ? PRESSURE_DREAM_SPACING_MS : settings.minHoursBetween * 3_600_000
  if (lastDreamAtMs !== null && probe.nowMs - lastDreamAtMs <= spacingMs) {
    return { allowed: false, rejection: "too_soon" }
  }
  if (origin !== "pressure" && (await probe.unreflectedBytes()) <= DREAM_VOLUME_GATE_BYTES) {
    return { allowed: false, rejection: "insufficient_volume" }
  }
  return { allowed: true }
}

/** todo 13 dream ledger(runtime/dream/state.json)를 읽는다. 없거나 형식이 잘못되면 dream이 없었던 것으로 본다. */
export async function readLastDreamAtMs(runtimeDir: string): Promise<number | null> {
  let raw: string
  try {
    raw = await readFile(join(runtimeDir, "dream", "state.json"), "utf8")
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null
    throw error
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || typeof parsed.last_dream_at !== "string") return null
    const parsedMs = Date.parse(parsed.last_dream_at)
    return Number.isFinite(parsedMs) ? parsedMs : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) return undefined
  return typeof error.code === "string" ? error.code : undefined
}
