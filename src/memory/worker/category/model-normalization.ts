// senpi model-core `model-normalization.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 모델 선택자가 사용하는 정규화 함수만 남긴다.
export function normalizeModel(model?: string): string | undefined {
  const trimmed = model?.trim()
  return trimmed || undefined
}
