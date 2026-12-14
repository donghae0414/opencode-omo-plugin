import type { PluginOptions } from "@opencode/plugin"
import { CATEGORIES } from "./category/definitions.ts"

/**
 * omo.json `categories.<이름>`의 키 중 이 플러그인이 읽는 키이다. opencode 에이전트 설정에 바로 대응하는 키만 읽는다.
 * `temperature`, `reasoningEffort`, `fallback_models` 같은 키는 opencode 에이전트에 대응하는 필드가 없다.
 */
export type CategorySettings = {
  readonly model?: { readonly providerID: string; readonly id: string; readonly variant?: string }
  readonly promptAppend?: string
  readonly disable?: boolean
  readonly description?: string
  /** 도구(권한 동작) 이름별 허용(true) 또는 거부(false)이다. */
  readonly tools?: Readonly<Record<string, boolean>>
}

export type Settings = {
  readonly lsp: { readonly enabled: boolean; readonly diagnostics: boolean }
  readonly disabledTools: ReadonlySet<string>
  /** false이면 ultrawork 키워드가 지시문을 넣지 않는다. */
  readonly ultrawork: boolean
  /** false이면 todo fan-out 리마인더만 끈다. omo의 `omo-senpi-todo-fanout-reminder-disabled` 플래그와 같다. */
  readonly todoFanoutReminder: boolean
  /** category 이름별 설정이다. 설정이 없는 category는 키가 없다. */
  readonly categories: Readonly<Record<string, CategorySettings>>
  readonly memory: MemorySettings
}

/** omo.json `memory`의 키 중 이 플러그인이 읽는 키이다. 기본값은 senpi 설정 스키마(`omo-config-core` `schema/memory.ts`)와 같다. */
export type MemorySettings = {
  readonly enabled: boolean
  /** `"auto"`이면 세션 디렉터리에서 id를 만든다. 다른 값은 그 이름으로 id를 만든다. */
  readonly agent: string
  readonly autoIdentity: "path" | "git"
  readonly projection: { readonly maxEntriesPerDirectory: number; readonly maxBytes: number }
  readonly compileWarnTokens: number
  /** facts 추출기이다. `model`이 없으면 선언된 `categories.quick` 모델, 그다음 세션 모델을 쓴다. */
  readonly facts: { readonly enabled: boolean; readonly debounceSettles: number; readonly model?: string }
  readonly agreements: { readonly enabled: boolean; readonly needsHumanThreshold: number; readonly maxItems: number }
  /** user turn 수가 `everyUserTurns` 이상 쌓이고 그동안 memory 쓰기가 없으면 `<memory_notice>`에 nudge 줄을 넣는다. */
  readonly nudge: { readonly enabled: boolean; readonly everyUserTurns: number }
}

const MEMORY_DEFAULTS: MemorySettings = {
  enabled: true,
  agent: "auto",
  autoIdentity: "path",
  projection: { maxEntriesPerDirectory: 0, maxBytes: 40960 },
  compileWarnTokens: 30000,
  facts: { enabled: true, debounceSettles: 4 },
  agreements: { enabled: true, needsHumanThreshold: 3, maxItems: 64 },
  nudge: { enabled: true, everyUserTurns: 10 },
}
const MEMORY_KEYS = new Set(["enabled", "agent", "auto_identity", "projection", "compile_warn_tokens", "facts", "agreements", "nudge"])
const PROJECTION_KEYS = new Set(["max_entries_per_directory", "max_bytes"])
const FACTS_KEYS = new Set(["enabled", "debounce_settles", "model"])
const AGREEMENTS_KEYS = new Set(["enabled", "needs_human_threshold", "max_items"])
const NUDGE_KEYS = new Set(["enabled", "every_user_turns"])
const isBoolean = (item: unknown): item is boolean => typeof item === "boolean"

const isCount = (value: unknown, min: number): value is number => Number.isSafeInteger(value) && (value as number) >= min

/**
 * omo.json의 `memory`와 같은 모양이다. 잘못된 값은 보고하고 그 키에는 기본값을 쓴다. 이 플러그인에 없는 기능의 키(recall, reflection, sync 등)는
 * 보고하고 무시한다.
 */
function readMemory(value: unknown, report: (problem: string) => void): MemorySettings {
  if (value === undefined) return MEMORY_DEFAULTS
  if (!isRecord(value)) {
    report('option "memory" must be an object like { "enabled": true, "agent": "auto" }')
    return MEMORY_DEFAULTS
  }
  for (const key of Object.keys(value).filter((key) => !MEMORY_KEYS.has(key)))
    report(`option "memory.${key}" is not supported and is ignored`)
  const pick = <T>(key: string, valid: (item: unknown) => item is T, fallback: T, shape: string): T => {
    const item = value[key]
    if (item === undefined) return fallback
    if (valid(item)) return item
    report(`option "memory.${key}" must be ${shape}`)
    return fallback
  }
  const projection = pick("projection", isRecord, {}, 'an object like { "max_entries_per_directory": 0, "max_bytes": 40960 }')
  for (const key of Object.keys(projection).filter((key) => !PROJECTION_KEYS.has(key)))
    report(`option "memory.projection.${key}" is not supported and is ignored`)
  const projectionCount = (key: string, fallback: number) => {
    const item = projection[key]
    if (item === undefined) return fallback
    if (isCount(item, 0)) return item
    report(`option "memory.projection.${key}" must be an integer of 0 or more`)
    return fallback
  }
  // senpi `schema/memory.ts`의 `OmoMemoryFactsSchema`, `OmoMemoryNudgeSchema`, `schema/memory-agreements.ts`의
  // `OmoMemoryAgreementsSchema`와 같은 범위이다.
  const facts = section("facts", FACTS_KEYS)
  const agreements = section("agreements", AGREEMENTS_KEYS)
  const nudge = section("nudge", NUDGE_KEYS)
  const model = facts.pick("model", (item): item is string => typeof item === "string" && item.length > 0, undefined, 'a non-empty "provider/model" string')
  return {
    enabled: pick("enabled", isBoolean, MEMORY_DEFAULTS.enabled, "true or false"),
    agent: pick("agent", (item): item is string => typeof item === "string" && item.length > 0, MEMORY_DEFAULTS.agent, 'a non-empty string, such as "auto"'),
    autoIdentity: pick("auto_identity", (item): item is "path" | "git" => item === "path" || item === "git", MEMORY_DEFAULTS.autoIdentity, '"path" or "git"'),
    projection: {
      maxEntriesPerDirectory: projectionCount("max_entries_per_directory", MEMORY_DEFAULTS.projection.maxEntriesPerDirectory),
      maxBytes: projectionCount("max_bytes", MEMORY_DEFAULTS.projection.maxBytes),
    },
    compileWarnTokens: pick("compile_warn_tokens", (item): item is number => isCount(item, 1), MEMORY_DEFAULTS.compileWarnTokens, "a positive integer"),
    facts: {
      enabled: facts.pick("enabled", isBoolean, MEMORY_DEFAULTS.facts.enabled, "true or false"),
      debounceSettles: facts.pick("debounce_settles", (item): item is number => isCount(item, 1), MEMORY_DEFAULTS.facts.debounceSettles, "a positive integer"),
      ...(model === undefined ? {} : { model }),
    },
    agreements: {
      enabled: agreements.pick("enabled", isBoolean, MEMORY_DEFAULTS.agreements.enabled, "true or false"),
      needsHumanThreshold: agreements.pick("needs_human_threshold", (item): item is number => isCount(item, 1), MEMORY_DEFAULTS.agreements.needsHumanThreshold, "a positive integer"),
      maxItems: agreements.pick("max_items", (item): item is number => isCount(item, 8) && item <= 256, MEMORY_DEFAULTS.agreements.maxItems, "an integer from 8 to 256"),
    },
    nudge: {
      enabled: nudge.pick("enabled", isBoolean, MEMORY_DEFAULTS.nudge.enabled, "true or false"),
      everyUserTurns: nudge.pick("every_user_turns", (item): item is number => isCount(item, 1), MEMORY_DEFAULTS.nudge.everyUserTurns, "a positive integer"),
    },
  }

  function section(name: string, keys: ReadonlySet<string>) {
    const object = pick(name, isRecord, {}, `an object with the keys ${[...keys].join(", ")}`)
    for (const key of Object.keys(object).filter((key) => !keys.has(key)))
      report(`option "memory.${name}.${key}" is not supported and is ignored`)
    return {
      pick<T, F extends T | undefined>(key: string, valid: (item: unknown) => item is T, fallback: F, shape: string): T | F {
        const item = object[key]
        if (item === undefined) return fallback
        if (valid(item)) return item
        report(`option "memory.${name}.${key}" must be ${shape}`)
        return fallback
      },
    }
  }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

/**
 * omo.jsonc의 `keyword_detector`와 같다. `disabled_keywords`는 거부 목록이고 `enabled_expansions`는 허용 목록이다.
 * 둘 중 하나로 ultrawork 키워드를 끈다.
 */
function readUltrawork(detector: unknown, report: (problem: string) => void): boolean {
  if (detector === undefined) return true
  const disabled = isRecord(detector) ? detector.disabled_keywords : undefined
  const enabled = isRecord(detector) ? detector.enabled_expansions : undefined
  if (!isRecord(detector) || (disabled !== undefined && !isStringList(disabled)) || (enabled !== undefined && !isStringList(enabled))) {
    report('option "keyword_detector" must be an object like { "disabled_keywords": ["ultrawork"] }')
    return true
  }
  if (disabled?.includes("ultrawork")) return false
  return enabled === undefined || enabled.includes("ultrawork")
}

const CATEGORY_NAMES = new Set(CATEGORIES.map((category) => category.name))
const CATEGORY_KEYS = new Set(["model", "variant", "prompt_append", "disable", "description", "tools"])
const MODEL = /^([^/]+)\/(.+)$/
const isToolMap = (value: unknown): value is Record<string, boolean> =>
  isRecord(value) && Object.values(value).every((item) => typeof item === "boolean")

/**
 * omo.json의 `categories`와 같은 모양이다. `model`은 `"<provider>/<model>"`이고 `variant`는 그 모델의 variant이다.
 * 잘못된 항목은 보고하고 그 category에는 설정이 없는 것으로 한다. 읽지 않는 키는 보고하고 무시한다.
 */
function readCategories(value: unknown, report: (problem: string) => void): Record<string, CategorySettings> {
  if (value === undefined) return {}
  if (!isRecord(value)) {
    report('option "categories" must be an object like { "quick": { "model": "openai/gpt-6-luna" } }')
    return {}
  }
  const result: Record<string, CategorySettings> = {}
  for (const [name, entry] of Object.entries(value)) {
    if (!CATEGORY_NAMES.has(name)) {
      report(`option "categories" has an unknown category "${name}"`)
      continue
    }
    const fields = isRecord(entry) ? entry : {}
    const model = typeof fields.model === "string" ? MODEL.exec(fields.model) : null
    const optional = (key: string, type: "string" | "boolean") => fields[key] === undefined || typeof fields[key] === type
    const valid = isRecord(entry) && (fields.model === undefined || model !== null)
      && optional("variant", "string") && (fields.variant === undefined || model !== null)
      && optional("prompt_append", "string") && optional("description", "string") && optional("disable", "boolean")
      && (fields.tools === undefined || isToolMap(fields.tools))
    if (!valid) {
      report(`option "categories.${name}" must be an object like { "model": "<provider>/<model>", "variant": "high", "prompt_append": "...", "disable": false, "description": "...", "tools": { "shell": false } }`)
      continue
    }
    for (const key of Object.keys(fields).filter((key) => !CATEGORY_KEYS.has(key))) {
      report(`option "categories.${name}.${key}" is not supported and is ignored`)
    }
    const { variant, prompt_append: promptAppend, disable, description, tools } = fields as {
      variant?: string; prompt_append?: string; disable?: boolean; description?: string; tools?: Record<string, boolean>
    }
    result[name] = {
      ...(model ? { model: { providerID: model[1]!, id: model[2]!, ...(variant !== undefined ? { variant } : {}) } } : {}),
      ...(promptAppend !== undefined ? { promptAppend } : {}),
      ...(disable !== undefined ? { disable } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(tools !== undefined ? { tools } : {}),
    }
  }
  return result
}

/**
 * `lsp.enabled`, `lsp.diagnostics`, `disabled_tools`, `keyword_detector`, `todo_fanout_reminder`, `categories`, `memory`를 읽는다. 잘못된 값은 보고하고 기본값을 쓴다.
 */
export function readSettings(options: PluginOptions | undefined, report: (problem: string) => void): Settings {
  const lsp = options?.lsp
  let enabled = true
  let diagnostics = true
  if (lsp !== undefined) {
    const flag = (value: unknown) => value === undefined ? true : typeof value === "boolean" ? value : undefined
    const read = isRecord(lsp) ? { enabled: flag(lsp.enabled), diagnostics: flag(lsp.diagnostics) } : undefined
    if (read?.enabled !== undefined && read.diagnostics !== undefined) {
      enabled = read.enabled
      diagnostics = read.diagnostics
    } else report('option "lsp" must be an object like { "enabled": false }')
  }
  const disabled = options?.disabled_tools
  let disabledTools: string[] = []
  if (disabled !== undefined) {
    if (Array.isArray(disabled) && disabled.every((name) => typeof name === "string")) disabledTools = disabled
    else report('option "disabled_tools" must be an array of tool names')
  }
  const fanout = options?.todo_fanout_reminder
  if (fanout !== undefined && typeof fanout !== "boolean") report('option "todo_fanout_reminder" must be true or false')
  return {
    lsp: { enabled, diagnostics },
    disabledTools: new Set(disabledTools),
    ultrawork: readUltrawork(options?.keyword_detector, report),
    todoFanoutReminder: fanout !== false,
    categories: readCategories(options?.categories, report),
    memory: readMemory(options?.memory, report),
  }
}
