// senpi omo-senpi `components/memory/facts-agreements.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - omo 설정과 identity 재정의 대신 호출자가 해석한 FactsSettings를 쓴다.
// - memory-core의 실제 모듈에서 가져온다.
import { agreementItemsOf, knownAgreementsOf, readAgreementsWorktree } from "../core/agreements/ledger-file"
import type { AgreementsPolicy, FactsKnownAgreement } from "../core/agreements/types"
import type { FactsSettings } from "./facts-runner-types"

export const FACTS_AGREEMENTS_FILENAME = "agreements.jsonl"

export interface FactsAgreementsSettings {
  readonly enabled: boolean
  readonly policy: AgreementsPolicy
}

export function resolveFactsAgreements({ agreements }: FactsSettings): FactsAgreementsSettings {
  return { enabled: agreements.enabled, policy: {
    needsHumanThreshold: agreements.needsHumanThreshold,
    maxItems: agreements.maxItems,
  } }
}

export async function readFactsAgreementsPayload(
  repoDir: string,
  settings: FactsAgreementsSettings,
): Promise<{ readonly agreements?: readonly FactsKnownAgreement[] }> {
  if (!settings.enabled) return {}
  return { agreements: knownAgreementsOf(agreementItemsOf(await readAgreementsWorktree(repoDir))) }
}
