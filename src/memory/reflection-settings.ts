// senpi omo-senpi `components/memory/reflection-settings.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: omo 설정 스키마 대신 이 플러그인의 `MemorySettings`(`options.ts`)를 읽는다. 기본값은 `readSettings`가 이미 넣는다.
// nudge와 facts의 identity별 덮어쓰기는 omo `wiring.ts:151-157`(nudge), `wiring-runtime.ts:179-188`(facts 켬기와 debounce),
// `facts-model.ts:24`(facts 모델)의 규칙이다. 덮어쓴 키만 기본 설정을 바꾼다.
import type { MemoryReflectionSettings, MemorySettings } from "../options.ts"

export function resolveAgentNudgeSettings(settings: Pick<MemorySettings, "nudge" | "agents">, agentId: string): MemorySettings["nudge"] {
  const override = settings.agents[agentId]?.nudge
  return {
    enabled: override?.enabled ?? settings.nudge.enabled,
    everyUserTurns: override?.every_user_turns ?? settings.nudge.everyUserTurns,
  }
}

export function resolveAgentFactsSettings(settings: Pick<MemorySettings, "facts" | "agents">, agentId: string): MemorySettings["facts"] {
  const override = settings.agents[agentId]?.facts
  const model = override?.model ?? settings.facts.model
  return {
    enabled: override?.enabled ?? settings.facts.enabled,
    debounceSettles: override?.debounce_settles ?? settings.facts.debounceSettles,
    ...(model === undefined ? {} : { model }),
  }
}

export function resolveAgentReflectionSettings(
  settings: Pick<MemorySettings, "reflection" | "agents">,
  agentId: string,
): MemoryReflectionSettings {
  const base = settings.reflection
  const override = settings.agents[agentId]?.reflection
  return {
    ...base,
    ...override,
    trigger: {
      ...base.trigger,
      ...override?.trigger,
    },
  }
}
