// senpi omo-config-core `schema/legacy-category-names.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 카테고리 별칭 변환만 남긴다.
// - 주석을 한국어로 쓴다.
// 이전 카테고리 이름 `deep-low`와 `deep-high`를 `deep`으로 바꾼다.
export const LEGACY_CATEGORY_NAME_ALIASES: Readonly<Record<string, string>> = {
  "deep-low": "deep",
  "deep-high": "deep",
}

export function canonicalCategoryName(name: string): string {
  return Object.hasOwn(LEGACY_CATEGORY_NAME_ALIASES, name) ? (LEGACY_CATEGORY_NAME_ALIASES[name] ?? name) : name
}
