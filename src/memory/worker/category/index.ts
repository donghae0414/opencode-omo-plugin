// senpi senpi-task `category/index.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 메모리 모델 선택에서 사용하지 않는 커버리지 계산을 내보내지 않는다.
export {
  BUILTIN_CATEGORY_DEFAULTS,
  BUILTIN_CATEGORY_REQUIRES_MODEL,
  CATEGORY_CALLER_GUIDANCE,
  CATEGORY_DESCRIPTIONS,
  CATEGORY_PROMPT_APPENDS,
  DEFAULT_CATEGORIES,
  categoryGateModels,
  isCategoryChainRungResolvable,
  isCategoryChainViable,
  isCategoryGateSatisfied,
} from "./builtins"
export { builtinCategoryChainCandidates, resolveAvailableCategoryNames, resolveCategory } from "./resolver"
export type {
  BuiltinCategoryDefinition,
  CategoryModelSelection,
  CategoryResolutionResult,
  ModelSelectionSource,
  ResolveCategoryOptions,
  ResolvedChildSpec,
  SenpiModelPort,
  SenpiModelRegistryPort,
} from "./types"
