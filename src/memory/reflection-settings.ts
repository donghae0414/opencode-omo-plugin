// senpi omo-senpi `components/memory/reflection-settings.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: omo 설정 스키마 대신 이 플러그인의 `MemorySettings`(`options.ts`)를 읽는다. 기본값은 `readSettings`가 이미 넣는다.
import type { MemoryReflectionSettings, MemorySettings } from "../options.ts"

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
