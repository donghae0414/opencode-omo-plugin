// senpi senpi-task `category/fallback-chains.ts`(oh-my-openagent ceec5ecc4b)를 이식했다. omo 원본 2253abb938의 GPT-6.2 Astra 단계(#16625)를 반영했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import type { DelegateFallbackEntry } from "./model-selection"
import { LATEST_MODEL_BY_FAMILY } from "./latest-models"

// `model-core/src/category-model-requirements.ts`를 기준으로 한다. senpi 레지스트리의 공급자 ID, 모델 ID, 지원 추론 수준을 쓴다.
// Claude와 GPT는 구독 공급자를 API 공급자보다 먼저 쓴다.
export const CATEGORY_FALLBACK_CHAINS: Readonly<Record<string, readonly DelegateFallbackEntry[]>> = {
  "visual-engineering": [
    // Argon은 지원되는 최소 추론 수준인 `low`를 쓴다 (#10187).
    { providers: ["google", "google-vertex", "opencode"], model: LATEST_MODEL_BY_FAMILY.geminiPro, variant: "low" },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.claudeFable,
      variant: "max",
    },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: "claude-fable-5-1",
      variant: "max",
    },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.claudeOpus,
      variant: "max",
    },
    {
      providers: ["kimi-coding", "kimi-for-coding", "moonshotai", "opencode-go"],
      model: LATEST_MODEL_BY_FAMILY.kimi,
      variant: "max",
    },
  ],
  architect: [
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.claudeFable,
      variant: "xhigh",
    },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: "claude-fable-5-1",
      variant: "xhigh",
    },
  ],
  // 모델은 정확히 일치해야 한다. Fast 모델은 쓰지 않고, 최신 단계를 더 오래된 Astra로 바꾸지 않는다.
  ultrabrain: [
    {
      providers: ["chatgpt-subscription", "openai", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.gptAstra,
      variant: "max",
    },
    { providers: ["chatgpt-subscription", "openai", "opencode"], model: "gpt-6.2-astra", variant: "max" },
  ],
  deep: [
    {
      providers: ["chatgpt-subscription", "openai", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.gptAstra,
      variant: "medium",
    },
    { providers: ["chatgpt-subscription", "openai", "opencode"], model: "gpt-6.2-astra", variant: "medium" },
  ],
  artistry: [
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.claudeFable,
      variant: "max",
    },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: "claude-fable-5-1",
      variant: "max",
    },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.claudeOpus,
      variant: "max",
    },
    {
      providers: ["kimi-coding", "kimi-for-coding", "moonshotai", "opencode-go"],
      model: LATEST_MODEL_BY_FAMILY.kimi,
      variant: "max",
    },
  ],
  quick: [
    { providers: ["chatgpt-subscription", "openai"], model: LATEST_MODEL_BY_FAMILY.gptLunaFast, variant: "low" },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot"],
      model: LATEST_MODEL_BY_FAMILY.claudeHaiku,
      variant: "medium",
    },
    { providers: ["deepseek"], model: "deepseek-flash", variant: "off" },
    {
      providers: ["qwen-token-plan", "alibaba-token-plan", "bailian-coding-plan"],
      model: "qwen3.6-flash",
      variant: "low",
    },
    { providers: ["opencode-go"], model: "minimax-m3" },
    { providers: ["opencode-go"], model: "minimax-m2.7" },
    { providers: ["xai"], model: "grok-4.20-0309-non-reasoning" },
    // Z.ai 또는 Xiaomi만 쓸 수 있을 때를 위해 이 두 항목을 체인 끝에 둔다.
    { providers: ["zai", "zai-coding-cn"], model: LATEST_MODEL_BY_FAMILY.glmFlash, variant: "low" },
    { providers: ["xiaomi"], model: "mimo-v2.6-flash", variant: "low" },
  ],
  "unspecified-low": [
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.claudeSonnet,
      variant: "medium",
    },
    { providers: ["xiaomi", "opencode-go"], model: "mimo-v2.6-pro", variant: "high" },
    { providers: ["xai", "github-copilot", "opencode-go"], model: "grok-4.7", variant: "xhigh" },
    // Claude와 Z.ai를 함께 쓰면 GLM을 GPT보다 먼저 확인한다 (#10306).
    { providers: ["zai", "zai-coding-cn", "opencode-go"], model: LATEST_MODEL_BY_FAMILY.glm, variant: "high" },
    // GPT-6.2 Sol을 제공하지 않는 공급자는 뒤에 있는 이전 세대 Sol을 쓸 수 있다 (#9844).
    { providers: ["chatgpt-subscription", "openai"], model: LATEST_MODEL_BY_FAMILY.gptSol, variant: "medium" },
    { providers: ["chatgpt-subscription", "openai"], model: "gpt-6.1-sol", variant: "medium" },
    {
      providers: ["chatgpt-subscription", "openai", "github-copilot", "opencode"],
      model: "gpt-5.6-sol",
      variant: "medium",
    },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: "claude-sonnet-5",
      variant: "low",
    },
    { providers: ["qwen-token-plan", "qwen-token-plan-cn"], model: "qwen3.8-max", variant: "xhigh" },
    { providers: ["alibaba-token-plan", "alibaba-token-plan-cn"], model: "qwen3.8-max", variant: "high" },
    { providers: ["deepseek", "opencode-go"], model: "deepseek-v4-pro", variant: "max" },
    { providers: ["xiaomi", "opencode-go"], model: "mimo-v2.5-pro", variant: "high" },
  ],
  "unspecified-high": [
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.claudeOpus,
      variant: "medium",
    },
    { providers: ["zai", "zai-coding-cn", "opencode-go"], model: LATEST_MODEL_BY_FAMILY.glm, variant: "max" },
    {
      providers: ["kimi-coding", "kimi-for-coding", "moonshotai", "opencode-go"],
      model: LATEST_MODEL_BY_FAMILY.kimi,
      variant: "max",
    },
  ],
  writing: [
    // Argon은 지원되는 최소 추론 수준인 `low`를 쓴다 (#10187).
    { providers: ["google", "google-vertex", "opencode"], model: LATEST_MODEL_BY_FAMILY.geminiPro, variant: "low" },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: LATEST_MODEL_BY_FAMILY.claudeOpus,
      variant: "low",
    },
    {
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: "claude-opus-4-6",
      variant: "max",
    },
  ],
}
