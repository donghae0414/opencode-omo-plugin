// senpi omo-senpi `components/memory/worker/registry-capabilities.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: senpi registry 항목에는 context window가 없을 수 있어서 omo는 model-core의 번들 capability snapshot을 대체값으로 쓴다.
// opencode 모델 목록의 항목(`model-registry.ts`)은 언제나 `limit.context`를 가지므로 registry 항목의 값만 읽는다. 이식한 코드는
// `contextWindow`만 읽으므로 thinking 단계 계산은 옮기지 않았다.

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/** One registry model's capabilities (#16248): the registry entry's own context window. */
export function registryModelCapabilities(
  _provider: string,
  _modelId: string,
  entry: unknown,
): { readonly contextWindow?: number } {
  if (!isRecord(entry)) return {}
  const contextWindow = entry.contextWindow
  return typeof contextWindow === "number" && contextWindow > 0 ? { contextWindow } : {}
}
