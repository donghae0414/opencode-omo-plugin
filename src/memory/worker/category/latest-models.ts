// senpi model-core `latest-models.ts`(oh-my-openagent ceec5ecc4b)를 이식했다. omo 원본 2253abb938의 GPT-6.3 Astra(#16625)를 반영했다.
// 바꾼 점:
// - 주석을 한국어로 쓴다.
// 각 모델 계열의 최신 기본 ID를 이 목록에서 관리한다. `kimiK3`는 이전 세대로 고정한 항목이다.
// GPT-6.3 Astra 뒤의 GPT-6.2 Astra 단계처럼 일부러 둔 이전 단계는 문자열로 둔다.
export const LATEST_MODEL_BY_FAMILY = {
  claudeOpus: "claude-opus-5-5",
  claudeSonnet: "claude-sonnet-5-5",
  claudeHaiku: "claude-haiku-5-5",
  claudeFable: "claude-fable-5-2",
  gptAstra: "gpt-6.3-astra",
  gptSol: "gpt-6.2-sol",
  gptSolFast: "gpt-6.2-sol-fast",
  gptLunaFast: "gpt-6-luna-fast",
  glm: "glm-5.3",
  glmFlash: "glm-5.3-flash",
  kimi: "kimi-k3.1-pro",
  kimiK3: "kimi-k3",
  geminiPro: "gemini-4-argon",
} as const

export type ModelFamily = keyof typeof LATEST_MODEL_BY_FAMILY
