// senpi model-core `model-family-matchers.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 주석을 한국어로 쓴다.
import { fuzzyMatchModel } from "./model-availability"
import { LATEST_MODEL_BY_FAMILY, type ModelFamily } from "./latest-models"

// 최신 기본 ID가 속하는 계열에서 정식 버전만 비교한다. 배포한 ID보다 오래된 버전은 선택하지 않는다.
const FAMILY_PATTERNS: Partial<Record<ModelFamily, RegExp>> = {
  claudeOpus: /^claude-opus-(\d{1,2})(?:[.-](\d{1,2}))?$/,
  claudeSonnet: /^claude-sonnet-(\d{1,2})(?:[.-](\d{1,2}))?$/,
  claudeHaiku: /^claude-haiku-(\d{1,2})(?:[.-](\d{1,2}))?$/,
  claudeFable: /^claude-fable-(\d{1,2})(?:[.-](\d{1,2}))?$/,
  gptAstra: /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-astra$/,
  gptSol: /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-sol$/,
  gptSolFast: /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-sol-fast$/,
  gptLunaFast: /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-luna-fast$/,
  glm: /^glm-(\d{1,2})(?:\.(\d{1,2}))?$/,
  glmFlash: /^glm-(\d{1,2})(?:\.(\d{1,2}))?-flash$/,
  kimi: /^(?:kimi-)?k(\d{1,2})(?:\.(\d{1,2}))?-pro$/,
  geminiPro: /^gemini-(\d{1,2})(?:\.(\d{1,2}))?-argon$/,
}

type FamilyVersion = readonly [major: number, minor: number]

const FAMILY_BY_LATEST_ID = new Map<string, ModelFamily>(
  (Object.entries(LATEST_MODEL_BY_FAMILY) as [ModelFamily, string][]).map(([family, id]) => [id, family]),
)

function bareModelId(model: string): string {
  return model.slice(model.lastIndexOf("/") + 1).toLowerCase()
}

function familyVersion(pattern: RegExp, model: string): FamilyVersion | undefined {
  const match = pattern.exec(bareModelId(model))
  if (match === null) return undefined
  return [Number(match[1]), Number(match[2] ?? 0)]
}

function compareVersions(left: FamilyVersion, right: FamilyVersion): number {
  return left[0] - right[0] || left[1] - right[1]
}

function familyOfLatestModel(model: string): ModelFamily | undefined {
  const family = FAMILY_BY_LATEST_ID.get(bareModelId(model))
  return family !== undefined && FAMILY_PATTERNS[family] !== undefined ? family : undefined
}

export function newestFamilyModelOnProvider(
  rungModel: string,
  provider: string,
  available: ReadonlySet<string>,
): string | null {
  const family = familyOfLatestModel(rungModel)
  const pattern = family === undefined ? undefined : FAMILY_PATTERNS[family]
  const floor = pattern === undefined ? undefined : familyVersion(pattern, rungModel)
  if (pattern === undefined || floor === undefined) return null

  let newest: { readonly model: string; readonly version: FamilyVersion } | undefined
  for (const model of available) {
    if (!model.startsWith(`${provider}/`)) continue
    const version = familyVersion(pattern, model.slice(provider.length + 1))
    if (version === undefined || compareVersions(version, floor) < 0) continue
    if (newest === undefined || compareVersions(version, newest.version) > 0) newest = { model, version }
  }
  return newest?.model ?? null
}

export function matchFallbackRungOnProvider(
  rungModel: string,
  provider: string,
  available: Set<string>,
  candidateModelIds: readonly string[],
  fuzzyMatch: (target: string, available: Set<string>, providers?: string[]) => string | null = fuzzyMatchModel,
): string | null {
  const newest = newestFamilyModelOnProvider(rungModel, provider, available)
  if (newest !== null) return newest
  for (const modelId of candidateModelIds) {
    const match = fuzzyMatch(`${provider}/${modelId}`, available, [provider])
    if (match !== null) return match
  }
  return null
}
