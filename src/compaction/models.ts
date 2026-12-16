import type { Plugin } from "@opencode/plugin"

/** senpi `DEFAULT_CONTEXT_WINDOW`(builtin/compaction/index.ts:103)이다. 창을 모를 때 쓴다. */
export const DEFAULT_CONTEXT_WINDOW = 200_000

export interface ModelRef {
  readonly id: string
  readonly providerID: string
}

export interface ModelInfo {
  readonly contextWindow: number
  readonly maxTokens: number | undefined
  /** opencode가 공급자 기본 압축을 쓰는 모델이다(`settings.compaction.type === "native"`). */
  readonly native: boolean
}

type ModelList = Pick<Plugin.Context["model"], "list">
type Entry = Awaited<ReturnType<ModelList["list"]>>["data"][number]

/** 모델 목록에서 창 크기를 찾는다. 목록에 없으면 한 번 다시 읽는다. */
export function createModelCatalog(model: ModelList) {
  let entries: Promise<readonly Entry[]> | undefined
  const load = (refresh: boolean) => {
    if (refresh || entries === undefined) entries = model.list().then((page) => page.data)
    return entries
  }
  const find = (list: readonly Entry[], ref: ModelRef) => list.find((entry) => entry.providerID === ref.providerID && entry.id === ref.id)
  return async (ref: ModelRef): Promise<ModelInfo> => {
    const entry = find(await load(false), ref) ?? find(await load(true), ref)
    const settings = entry?.settings as { readonly compaction?: { readonly type?: string } } | undefined
    return {
      contextWindow: entry?.limit.context && entry.limit.context > 0 ? entry.limit.context : DEFAULT_CONTEXT_WINDOW,
      maxTokens: entry?.limit.output,
      native: settings?.compaction?.type === "native",
    }
  }
}
