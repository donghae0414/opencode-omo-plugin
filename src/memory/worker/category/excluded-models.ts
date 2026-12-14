// senpi omo-config-core `models/excluded-models.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 주석을 한국어로 쓴다.
// `/`가 있는 패턴은 전체 선택자와 비교할 수 있다. 나머지는 모델 ID와 비교한다. `*`는 모든 문자에 맞고 대소문자는 구별하지 않는다.

function patternExpression(pattern: string): RegExp {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*")
  return new RegExp(`^${escaped}$`, "i")
}

// 게이트웨이의 모델 ID에도 `/`가 있을 수 있다. 각 `/` 뒤의 문자열을 따로 비교한다.
function selectorTails(model: string): readonly string[] {
  const tails: string[] = []
  for (let index = model.indexOf("/"); index !== -1; index = model.indexOf("/", index + 1)) {
    tails.push(model.slice(index + 1))
  }
  return tails.length === 0 ? [model] : tails
}

export function excludedModelPattern(model: string, patterns: readonly string[] | undefined): string | undefined {
  if (patterns === undefined || patterns.length === 0) return undefined
  const tails = selectorTails(model)
  for (const raw of patterns) {
    const pattern = raw.trim()
    if (pattern.length === 0) continue
    const expression = patternExpression(pattern)
    const subjects = pattern.includes("/") ? [model, ...tails] : tails
    if (subjects.some((subject) => expression.test(subject))) return raw
  }
  return undefined
}

export function isExcludedModel(model: string, patterns: readonly string[] | undefined): boolean {
  return excludedModelPattern(model, patterns) !== undefined
}
