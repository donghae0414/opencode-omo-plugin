// senpi omo-senpi `components/config-resolution/index.ts`의 `SenpiOmoConfigResult`(oh-my-openagent ceec5ecc4b)와 같은 자리이다.
// 이식한 reflection 코드가 읽는 omo 설정(`categories`, `exclude_models`, `memory`)을 이 플러그인의 옵션(`readSettings`)에서 만든다.
// 연결 코드는 이 패키지의 MIT 코드이다.
// 바꾼 점: omo는 omo.json 파일을 다시 읽고 그 파일 목록(`sources`)을 모델 목록 캐시 키에 쓴다. 이 플러그인의 옵션은 opencode 설정에서
// 오고 서버가 다시 읽을 때 플러그인을 다시 만든다. 그래서 `sources`는 비어 있고, 모델 목록 캐시는 omo의 2분 TTL로만 끝난다.
import type { CategoryModelEntry, CategorySettings, MemorySettings, Settings } from "../../options.ts"
import type { OmoCategoryConfig, OmoConfig as CategoryOmoConfig } from "./category/types"

export type OmoConfig = CategoryOmoConfig & { readonly memory: MemorySettings }

export type MemoryConfigResult = {
  readonly config: OmoConfig
  readonly sources: readonly { readonly path: string; readonly exists: boolean }[]
}

export function memoryConfig(settings: Pick<Settings, "categories" | "excludeModels" | "memory">): MemoryConfigResult {
  return {
    config: {
      categories: Object.fromEntries(Object.entries(settings.categories).map(([name, category]) => [name, omoCategory(category)])),
      exclude_models: settings.excludeModels,
      memory: settings.memory,
    },
    sources: [],
  }
}

function omoCategory(category: CategorySettings): OmoCategoryConfig {
  const entries = (list: readonly CategoryModelEntry[]) => list.map((entry) => (typeof entry === "string" ? entry : { ...entry }))
  return {
    ...(category.model === undefined ? {} : { model: `${category.model.providerID}/${category.model.id}` }),
    ...(category.model?.variant === undefined ? {} : { variant: category.model.variant }),
    ...(category.disable === undefined ? {} : { disable: category.disable }),
    ...(category.models === undefined ? {} : { models: entries(category.models) }),
    ...(category.fallbackModels === undefined ? {} : { fallback_models: entries(category.fallbackModels) }),
  }
}
