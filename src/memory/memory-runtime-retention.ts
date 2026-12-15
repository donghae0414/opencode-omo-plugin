// senpi `omo-senpi/src/components/memory/memory-runtime-retention.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 옵션에서 공통 runtime 설정과 identity별 설정을 읽는다.
import type { RuntimeRetentionPolicy } from "./core/retention"
import type { MemorySettings } from "../options"

export function resolveRuntimeRetentionPolicy(settings: Pick<MemorySettings, "runtime" | "agents">, identity: string): RuntimeRetentionPolicy {
  const base = settings.runtime
  const override = settings.agents[identity]?.runtime
  return {
    retentionDays: override?.retention_days ?? base.retention_days,
    abandonedJournalDays: override?.abandoned_journal_days ?? base.abandoned_journal_days,
    discardUnreflectedJournals: override?.discard_unreflected_journals ?? base.discard_unreflected_journals,
    completionsDays: override?.completions_days ?? base.completions_days,
    passBudgetMs: override?.pass_budget_ms ?? base.pass_budget_ms,
  }
}

export { resolveForeignIdentityDiscardUnreflected } from "./core/retention"

export function resolveRuntimeMaxBytes(settings: Pick<MemorySettings, "runtime" | "agents">, identity: string): number {
  return settings.agents[identity]?.runtime?.max_bytes ?? settings.runtime.max_bytes
}
