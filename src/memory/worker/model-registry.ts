// senpi 모델 registry(`SenpiModelRegistryPort`, omo `model-registry-resolver.ts`가 읽는 `ctx.modelRegistry`)와 같은 모양을
// opencode 모델 목록(`ctx.model.list`)으로 만든다. 연결 코드는 이 패키지의 MIT 코드이다.
// - 항목 모양은 senpi registry 항목과 같다: `provider`, `id`, `contextWindow`, `maxTokens`, `cost`(`input`, `output`, `cacheRead`,
//   백만 token당 USD). 이식한 omo 코드(`registry-fallback.ts`, `runner-launch-route.ts`)가 이 필드를 읽는다.
// - 가격: opencode `cost`에서 context tier가 없는 기본 가격을 쓴다. 가격이 없는 모델(`cost: []`)은 senpi registry처럼 모든 값을 0으로
//   둔다. 그래서 omo처럼 가격을 모르는 모델은 0으로 읽힌다(오너 결정 B3-Q4).
// - `getAvailable()`은 opencode가 켜 둔(`enabled`) 모델이다(senpi `getAvailable`은 인증된 provider의 모델이다).
import type { SenpiModelRegistryPort } from "./category/types"

/** opencode `Model.Info`(`@opencode/schema` `model.ts`) 중 registry가 읽는 필드이다. */
export type OpencodeModelInfo = {
  readonly id: string
  readonly modelID: string
  readonly providerID: string
  readonly enabled: boolean
  readonly limit: { readonly context: number; readonly output: number }
  readonly cost: readonly {
    readonly tier?: unknown
    readonly input: number
    readonly output: number
    readonly cache: { readonly read: number }
  }[]
}

export type RegistryModel = {
  readonly provider: string
  readonly id: string
  readonly contextWindow: number
  readonly maxTokens: number
  readonly cost: { readonly input: number; readonly output: number; readonly cacheRead: number }
}

export function createModelRegistry(models: readonly OpencodeModelInfo[]): SenpiModelRegistryPort<RegistryModel> {
  const entries = models.map((model) => ({ enabled: model.enabled, entry: registryModel(model), modelID: model.modelID }))
  return {
    getAvailable: () => entries.filter((item) => item.enabled).map((item) => item.entry),
    find: (provider, modelId) =>
      entries.find((item) => item.entry.provider === provider && (item.entry.id === modelId || item.modelID === modelId))?.entry,
  }
}

function registryModel(model: OpencodeModelInfo): RegistryModel {
  const price = model.cost.find((cost) => cost.tier === undefined) ?? model.cost[0]
  return {
    provider: model.providerID,
    id: model.id,
    contextWindow: model.limit.context,
    maxTokens: model.limit.output,
    cost: price === undefined
      ? { input: 0, output: 0, cacheRead: 0 }
      : { input: price.input, output: price.output, cacheRead: price.cache.read },
  }
}
