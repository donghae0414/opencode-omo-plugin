import type { PluginOptions } from "@opencode/plugin"
import { CATEGORIES } from "./category/definitions.ts"
import { DEFAULT_MAX_RESULT_CHARS, DEFAULT_MAX_RULE_CHARS } from "./rules/constants.ts"
import type { RulesMode, RulesSettings } from "./rules/types.ts"
import { resolveSkillAlias } from "./skills/register.ts"
import type { SkillFilter } from "./skills/register.ts"
import { DAG_SETTINGS_DEFAULTS } from "./workflow/engine/dag/types"
import type { DagSettings } from "./workflow/engine/dag/types"

/** omo.json `categories.<이름>.models`와 `fallback_models`의 항목이다. `"<provider>/<model>"` 또는 그 모델과 reasoning 값이다. */
export type CategoryModelEntry =
  | string
  | { readonly model: string; readonly variant?: string; readonly reasoning?: string; readonly reasoningEffort?: string }

/**
 * omo.json `categories.<이름>`의 키 중 이 플러그인이 읽는 키이다. opencode 에이전트 설정에 바로 대응하는 키는 category 에이전트가 읽는다.
 * `temperature`, `reasoningEffort` 같은 키는 opencode 에이전트에 대응하는 필드가 없다. `models`와 `fallback_models`는 opencode 에이전트에는 대응하는
 * 필드가 없고, memory 모델 사다리(reflection, facts)만 읽는다(omo `worker/resolve-model.ts`).
 */
export type CategorySettings = {
  readonly model?: { readonly providerID: string; readonly id: string; readonly variant?: string }
  readonly promptAppend?: string
  readonly disable?: boolean
  readonly description?: string
  /** 도구(권한 동작) 이름별 허용(true) 또는 거부(false)이다. */
  readonly tools?: Readonly<Record<string, boolean>>
  readonly models?: readonly CategoryModelEntry[]
  readonly fallbackModels?: readonly CategoryModelEntry[]
}

export type Settings = {
  readonly lsp: { readonly enabled: boolean; readonly diagnostics: boolean }
  readonly disabledTools: ReadonlySet<string>
  /** omo `disabled_skills`와 `enabled_skills`이다. 별칭을 푼 이름이다. */
  readonly skills: SkillFilter
  /** false이면 ultrawork 키워드가 지시문을 넣지 않는다. */
  readonly ultrawork: boolean
  /** false이면 todo fan-out 리마인더만 끈다. omo의 `omo-senpi-todo-fanout-reminder-disabled` 플래그와 같다. */
  readonly todoFanoutReminder: boolean
  /**
   * omo의 `omo-senpi-ulw-loop-disabled` 플래그이다. false이면 ulw-loop 계속 진행, 입력 steering 리마인더, 상태 표시(footer 줄과
   * 그 RPC)를 끄고 `ulw_loop` 도구는 남긴다.
   */
  readonly ulwLoop: boolean
  /** omo의 `omo-senpi-ulw-execute-continuation-disabled` 플래그이다. false이면 ulw-execute 계속 진행과 입력 steering 리마인더를 끈다. */
  readonly ulwExecute: boolean
  /** omo의 `omo-senpi-skill-pointers-disabled` 플래그이다. false이면 mass-ulw, ulw-plan, ulw-loop 스킬 포인터를 넣지 않는다. */
  readonly skillPointers: boolean
  /** omo `evidence.retention_days`이다. 세션 시작 때 이보다 오래된 `.opencode-omo/evidence/` 폴더를 지운다. 0이면 끈다. */
  readonly evidenceRetentionDays: number
  /** category 이름별 설정이다. 설정이 없는 category는 키가 없다. */
  readonly categories: Readonly<Record<string, CategorySettings>>
  /** omo.json `exclude_models`이다. memory 모델 사다리의 모든 단에서 뺀다. */
  readonly excludeModels: readonly string[]
  readonly memory: MemorySettings
  readonly task: WorkflowTaskSettings
  /** omo.json `agents.<이름>`의 키 중 `task` 도구의 깊이 판정이 읽는 키이다. 설정이 없는 에이전트는 키가 없다. */
  readonly agents: Readonly<Record<string, AgentTaskSettings>>
  readonly gitMaster: GitMasterSettings
  readonly rules: RulesSettings
}

/**
 * omo `OmoGitMasterSettingsSchema`(`omo-config-core/src/schema/git-master.ts`)이다. git 스킬을 불러올 때 문구에 더하는 설정이다.
 * 수정: `include_co_authored_by`의 기본값은 omo(true)와 달리 false이다(오너 결정).
 */
export type GitMasterSettings = {
  /** 커밋 본문 꼬리말이다. `true`이면 기본 문장, 문자열이면 그 문장이다. */
  readonly commit_footer: boolean | string
  /** 모든 커밋에 `Co-authored-by: sisyphus-dev-ai <...>` trailer를 한 번 붙인다. */
  readonly include_co_authored_by: boolean
  /** git 명령 앞에 붙이는 환경 변수 할당이다. git hook이 이 값으로 git 스킬을 알아본다. `""`이면 끈다. */
  readonly git_env_prefix: string
}

export const GIT_MASTER_DEFAULTS: GitMasterSettings = { commit_footer: false, include_co_authored_by: false, git_env_prefix: "GIT_MASTER=1" }
const GIT_MASTER_KEYS = new Set(["commit_footer", "include_co_authored_by", "git_env_prefix"])
// omo `GIT_ENV_ASSIGNMENT_PATTERN`과 같다. 셸 안전한 `NAME=value` 할당을 공백 하나로 잇는다.
const GIT_ENV_ASSIGNMENT_PATTERN = /^(?:[A-Za-z_][A-Za-z0-9_]*=[A-Za-z0-9_-]*)(?: [A-Za-z_][A-Za-z0-9_]*=[A-Za-z0-9_-]*)*$/
export const isGitEnvPrefix = (item: unknown): item is string =>
  typeof item === "string" && (item === "" || GIT_ENV_ASSIGNMENT_PATTERN.test(item))

function readGitMaster(value: unknown, report: (problem: string) => void): GitMasterSettings {
  const section = readSection("git_master", value, GIT_MASTER_KEYS, report)
  return {
    commit_footer: section.pick("commit_footer", (item): item is boolean | string => typeof item === "boolean" || typeof item === "string",
      GIT_MASTER_DEFAULTS.commit_footer, "true, false or a footer string"),
    include_co_authored_by: section.pick("include_co_authored_by", isBoolean, GIT_MASTER_DEFAULTS.include_co_authored_by, "true or false"),
    git_env_prefix: section.pick("git_env_prefix", isGitEnvPrefix, GIT_MASTER_DEFAULTS.git_env_prefix,
      'empty or shell-safe env assignments like "GIT_MASTER=1"'),
  }
}

const RULES_MODES: ReadonlySet<unknown> = new Set<RulesMode>(["static", "dynamic", "both", "off"])

/** senpi `pi-rules-mode`(기본 `both`)와 `PI_RULES_MAX_RULE_CHARS`(12000), `PI_RULES_MAX_RESULT_CHARS`(40000)이다. `off`가 `pi-rules-disabled`를 대신한다. */
function readRules(value: unknown, report: (problem: string) => void): RulesSettings {
  const section = readSection("rules", value, new Set(["mode", "max_rule_chars", "max_result_chars"]), report)
  const limit = (key: string, fallback: number) => section.pick(key, (item): item is number => isCount(item, 1), fallback, "a positive integer")
  return {
    mode: section.pick("mode", (item): item is RulesMode => RULES_MODES.has(item), "both", '"static", "dynamic", "both" or "off"'),
    maxRuleChars: limit("max_rule_chars", DEFAULT_MAX_RULE_CHARS),
    maxResultChars: limit("max_result_chars", DEFAULT_MAX_RESULT_CHARS),
  }
}

/** omo `OmoAgentDefSchema`(`schema/agent.ts`)의 `allowed_subagents`와 `max_depth`이다. 둘 다 그 에이전트를 자식으로 시작할 때 본다. */
export type AgentTaskSettings = {
  readonly allowedSubagents?: readonly string[]
  readonly maxDepth?: number
}

// omo packages/omo-config-core/src/schema/task.ts (oh-my-openagent 26b30fd7af)의 workflow 옵션이다.
type WorkflowDagKey = "max_nodes_per_run" | "max_runs_per_session" | "retention_days" | "subscriber_ring" | "heartbeat_ms" | "history_default_limit"
  | "history_max_limit" | "max_prompt_bytes"
export type WorkflowTaskSettings = {
  readonly default_concurrency: number
  /** `task` 자식의 최대 깊이이다. omo처럼 기본 1이고, 사용자의 최상위 세션이 시작한 자식이 깊이 1이다. */
  readonly max_depth: number
  /** omo처럼 기본 true이다. 서버가 다시 시작한 뒤 끊긴 `task` 자식을 같은 세션에서 이어 간다. */
  readonly resume_children: boolean
  readonly state_dir?: string
  readonly dag: Pick<DagSettings, WorkflowDagKey>
}
const TASK_DAG_KEYS = new Set([
  "max_nodes_per_run", "max_runs_per_session", "retention_days", "subscriber_ring", "heartbeat_ms", "history_default_limit",
  "history_max_limit", "max_prompt_bytes",
])

function readTask(value: unknown, report: (problem: string) => void): WorkflowTaskSettings {
  const task = readSection("task", value, new Set(["default_concurrency", "max_depth", "resume_children", "state_dir", "dag"]), report)
  const dag = readSection("task.dag", isRecord(value) ? value.dag : undefined, TASK_DAG_KEYS, report)
  const limit = (key: WorkflowDagKey) => dag.pick(key, (item): item is number => isCount(item, 1), DAG_SETTINGS_DEFAULTS[key], "a positive integer")
  const stateDir = task.pick("state_dir", (item): item is string => typeof item === "string", undefined, "a string")
  return {
    // omo처럼 0은 제한 없음이다(src/workflow/adapter/admission.ts `ModelSlots`).
    default_concurrency: task.pick("default_concurrency", (item): item is number => isCount(item, 0), 5, "an integer of 0 or more"),
    max_depth: task.pick("max_depth", (item): item is number => isCount(item, 0), 1, "an integer of 0 or more"),
    resume_children: task.pick("resume_children", (item): item is boolean => typeof item === "boolean", true, "a boolean"),
    ...(stateDir === undefined ? {} : { state_dir: stateDir }),
    dag: {
      max_nodes_per_run: limit("max_nodes_per_run"), max_runs_per_session: limit("max_runs_per_session"),
      retention_days: limit("retention_days"), subscriber_ring: limit("subscriber_ring"),
      heartbeat_ms: limit("heartbeat_ms"), history_default_limit: limit("history_default_limit"),
      history_max_limit: limit("history_max_limit"), max_prompt_bytes: limit("max_prompt_bytes"),
    },
  }
}

/** omo `OmoMemoryReflectionSchema`(`schema/memory.ts`)와 같은 키와 같은 기본값이다. 이식한 reflection 코드가 이 모양을 그대로 읽는다. */
export type MemoryReflectionSettings = {
  readonly enabled: boolean
  readonly trigger: { readonly step_count: number; readonly on_compaction: boolean }
  readonly merge: "auto" | "integration"
  readonly category: string
  readonly timeout_minutes: number
  readonly max_concurrent_runs: number
  readonly sandbox: "auto" | "required" | "off"
}

/** omo `OmoMemoryDreamSchema`(`schema/memory.ts:129-138`)와 같은 키와 같은 기본값이다. */
export type MemoryDreamSettings = {
  readonly enabled: boolean
  readonly idle_minutes: number
  readonly min_hours_between: number
  readonly shutdown_launch: boolean
  readonly auto_select_max: number
  readonly auto_select_max_chars: number
}

/** omo `OmoMemoryRuntimeSchema`(`schema/memory.ts:302-316`)와 같은 키와 같은 기본값이다. identity별 runtime/ 보존 기간과 크기 한도이다. */
export type MemoryRuntimeSettings = {
  readonly retention_days: number
  readonly abandoned_journal_days: number
  readonly completions_days: number
  readonly pass_budget_ms: number
  readonly discard_unreflected_journals: boolean
  /** identity별 runtime 크기 한도(바이트)이다. 0이면 한도가 없다. */
  readonly max_bytes: number
}

/** omo `OmoMemoryRecallSchema`(`schema/memory.ts`)와 같은 키와 같은 기본값이다. omo `OmoMemoryRecall`과 같은 모양이다. */
export type MemoryRecallSettings = {
  readonly enabled: boolean
  readonly max_items: number
  readonly category: string
  readonly event_caps: { readonly tool_args: number; readonly result_head: number; readonly assistant: number; readonly prompt: number }
  readonly sidecar_max_tokens: number
  readonly max_concurrent_wakes: number
  readonly tool_budget: number
  readonly query_expansion: boolean
}

/** omo `resolveAgentRecallSettings`(`recall-wiring.ts`)가 돌려주는 값이다. 루트 recall에 agent 덮어쓰기를 합친 결과이다. */
export type ResolvedMemoryRecallSettings = MemoryRecallSettings

/** omo `OmoMemoryRecallLayerSchema`이다. 값이 있는 키만 있고, `event_caps`는 필드별로 합친다. */
export type MemoryRecallLayer = Partial<Omit<MemoryRecallSettings, "event_caps">> & { readonly event_caps?: Partial<MemoryRecallSettings["event_caps"]> }

/** omo `OmoMemoryAgentOverridesSchema` 중 이 플러그인이 읽는 키이다. 값이 있는 키만 기본 설정을 덮어쓴다. */
export type MemoryAgentOverrides = {
  readonly reflection?: {
    readonly enabled?: boolean
    readonly trigger?: { readonly step_count?: number; readonly on_compaction?: boolean }
    readonly merge?: "auto" | "integration"
    readonly category?: string
    readonly timeout_minutes?: number
    readonly sandbox?: "auto" | "required" | "off"
  }
  readonly soul?: { readonly edit_notice?: boolean }
  readonly nudge?: { readonly enabled?: boolean; readonly every_user_turns?: number }
  readonly facts?: { readonly enabled?: boolean; readonly debounce_settles?: number; readonly model?: string }
  readonly dream?: Partial<MemoryDreamSettings>
  readonly runtime?: Partial<MemoryRuntimeSettings>
  readonly people?: Partial<MemoryPeopleSettings>
  readonly recall?: MemoryRecallLayer
  /** 아무 코드도 읽지 않는다. omo도 `search.enabled`를 읽는 곳이 없다. */
  readonly search?: { readonly enabled?: boolean }
  readonly write_notice?: { readonly enabled?: boolean }
}

/** omo `OmoMemoryPeopleSchema`(`schema/memory.ts:144-150`)와 같은 키와 같은 기본값이다. people 기록과 facts의 사람 라우팅이다. */
export type MemoryPeopleSettings = {
  readonly enabled: boolean
  readonly max_entries: number
  readonly max_entry_chars: number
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
  readonly reflection: MemoryReflectionSettings
  /** omo `OmoMemorySoulSchema`이다. */
  readonly soul: { readonly edit_notice: boolean }
  /** omo `OmoMemoryWriteNoticeSchema`이다. 켜지면 커밋한 memory 쓰기와 거부된 쓰기마다 TUI 알림 하나를 보낸다(`src/memory/tool.ts`). */
  readonly writeNotice: { readonly enabled: boolean }
  readonly dream: MemoryDreamSettings
  readonly runtime: MemoryRuntimeSettings
  readonly people: MemoryPeopleSettings
  readonly recall: MemoryRecallSettings
  /**
   * omo `OmoMemoryProjectScopeSchema`이다. `nudge`는 프로젝트 nudge 블록, `recall`은 프로젝트 recall 입력을 켠다. 둘 다 꺼지면 프로젝트
   * 노트 읽기 grant도 없다(`src/memory/project-memory-nudge.ts`).
   */
  readonly projectScope: { readonly nudge: boolean; readonly recall: boolean }
  /** omo `OmoMemorySearchSchema`이다. omo도 이 값을 읽는 곳이 없으므로 여기서도 아무 코드도 읽지 않는다. */
  readonly search: { readonly enabled: boolean }
  /** identity별 덮어쓰기이다(omo `memory.agents`). */
  readonly agents: Readonly<Record<string, MemoryAgentOverrides>>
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
  reflection: {
    enabled: true,
    trigger: { step_count: 25, on_compaction: true },
    merge: "auto",
    category: "quick",
    timeout_minutes: 15,
    max_concurrent_runs: 1,
    sandbox: "auto",
  },
  soul: { edit_notice: true },
  writeNotice: { enabled: true },
  dream: { enabled: true, idle_minutes: 30, min_hours_between: 24, shutdown_launch: true, auto_select_max: 5, auto_select_max_chars: 150000 },
  runtime: {
    retention_days: 7,
    abandoned_journal_days: 14,
    completions_days: 30,
    pass_budget_ms: 60000,
    discard_unreflected_journals: false,
    max_bytes: 2 * 1024 * 1024 * 1024,
  },
  people: { enabled: true, max_entries: 40, max_entry_chars: 200 },
  recall: {
    enabled: true,
    max_items: 2,
    category: "quick",
    event_caps: { tool_args: 400, result_head: 600, assistant: 1500, prompt: 4000 },
    sidecar_max_tokens: 48000,
    max_concurrent_wakes: 2,
    tool_budget: 8,
    query_expansion: false,
  },
  projectScope: { nudge: true, recall: true },
  search: { enabled: true },
  agents: {},
}
const MEMORY_KEYS = new Set([
  "enabled", "agent", "auto_identity", "projection", "compile_warn_tokens", "facts", "agreements", "nudge", "reflection", "soul", "dream",
  "runtime", "people", "recall", "project_scope", "search", "write_notice", "agents",
])
const RECALL_KEYS = new Set([
  "enabled", "max_items", "category", "event_caps", "sidecar_max_tokens", "max_concurrent_wakes", "tool_budget", "query_expansion",
])
const EVENT_CAPS_KEYS = new Set(["tool_args", "result_head", "assistant", "prompt"])
const PROJECT_SCOPE_KEYS = new Set(["nudge", "recall"])
const SEARCH_KEYS = new Set(["enabled"])
const PEOPLE_KEYS = new Set(["enabled", "max_entries", "max_entry_chars"])
const DREAM_KEYS = new Set(["enabled", "idle_minutes", "min_hours_between", "shutdown_launch", "auto_select_max", "auto_select_max_chars"])
const RUNTIME_KEYS = new Set([
  "retention_days", "abandoned_journal_days", "completions_days", "pass_budget_ms", "discard_unreflected_journals", "max_bytes",
])
const REFLECTION_KEYS = new Set(["enabled", "trigger", "merge", "category", "timeout_minutes", "max_concurrent_runs", "sandbox"])
const TRIGGER_KEYS = new Set(["step_count", "on_compaction"])
const SOUL_KEYS = new Set(["edit_notice"])
const WRITE_NOTICE_KEYS = new Set(["enabled"])
const AGENT_KEYS = new Set(["reflection", "soul", "nudge", "facts", "dream", "runtime", "people", "recall", "search", "write_notice"])
const isMerge = (item: unknown): item is "auto" | "integration" => item === "auto" || item === "integration"
const isSandbox = (item: unknown): item is "auto" | "required" | "off" => item === "auto" || item === "required" || item === "off"
const isName = (item: unknown): item is string => typeof item === "string" && item.length > 0
const PROJECTION_KEYS = new Set(["max_entries_per_directory", "max_bytes"])
const FACTS_KEYS = new Set(["enabled", "debounce_settles", "model"])
const AGREEMENTS_KEYS = new Set(["enabled", "needs_human_threshold", "max_items"])
const NUDGE_KEYS = new Set(["enabled", "every_user_turns"])
const isBoolean = (item: unknown): item is boolean => typeof item === "boolean"

const isCount = (value: unknown, min: number): value is number => Number.isSafeInteger(value) && (value as number) >= min

/**
 * omo.json의 `memory`와 같은 모양이다. 잘못된 값은 보고하고 그 키에는 기본값을 쓴다. 이 플러그인에 없는 기능의 키(sync 등)는
 * 보고하고 무시한다.
 */
function readMemory(value: unknown, report: (problem: string) => void): MemorySettings {
  if (value === undefined) return MEMORY_DEFAULTS
  if (!isRecord(value)) {
    report('option "memory" must be an object like { "enabled": true, "agent": "auto" }')
    return MEMORY_DEFAULTS
  }
  const memory = value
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
  const projectScope = section("project_scope", PROJECT_SCOPE_KEYS)
  const search = section("search", SEARCH_KEYS)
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
    reflection: readReflection("memory.reflection", value.reflection, MEMORY_DEFAULTS.reflection, report),
    soul: { edit_notice: readSection("memory.soul", value.soul, SOUL_KEYS, report).pick("edit_notice", isBoolean, MEMORY_DEFAULTS.soul.edit_notice, "true or false") },
    writeNotice: { enabled: section("write_notice", WRITE_NOTICE_KEYS).pick("enabled", isBoolean, MEMORY_DEFAULTS.writeNotice.enabled, "true or false") },
    dream: readDream("memory.dream", value.dream, MEMORY_DEFAULTS.dream, report),
    runtime: readRuntime("memory.runtime", value.runtime, MEMORY_DEFAULTS.runtime, report),
    people: readPeople("memory.people", value.people, MEMORY_DEFAULTS.people, report),
    recall: readRecall("memory.recall", value.recall, MEMORY_DEFAULTS.recall, report),
    projectScope: {
      nudge: projectScope.pick("nudge", isBoolean, MEMORY_DEFAULTS.projectScope.nudge, "true or false"),
      recall: projectScope.pick("recall", isBoolean, MEMORY_DEFAULTS.projectScope.recall, "true or false"),
    },
    search: { enabled: search.pick("enabled", isBoolean, MEMORY_DEFAULTS.search.enabled, "true or false") },
    agents: readAgents(value.agents, report),
  }

  function section(name: string, keys: ReadonlySet<string>) {
    return readSection(`memory.${name}`, memory[name], keys, report)
  }
}

/** omo `OmoMemoryReflectionSchema`와 같은 범위이다. `fallback`이 없는 키는 값이 있을 때만 넣는다(agent 덮어쓰기의 layer). */
function readReflection(name: string, value: unknown, fallback: MemoryReflectionSettings, report: (problem: string) => void): MemoryReflectionSettings {
  const section = readSection(name, value, REFLECTION_KEYS, report)
  const trigger = readSection(`${name}.trigger`, isRecord(value) ? value.trigger : undefined, TRIGGER_KEYS, report)
  return {
    enabled: section.pick("enabled", isBoolean, fallback.enabled, "true or false"),
    trigger: {
      step_count: trigger.pick("step_count", (item): item is number => isCount(item, 0), fallback.trigger.step_count, "an integer of 0 or more"),
      on_compaction: trigger.pick("on_compaction", isBoolean, fallback.trigger.on_compaction, "true or false"),
    },
    merge: section.pick("merge", isMerge, fallback.merge, '"auto" or "integration"'),
    category: section.pick("category", isName, fallback.category, "a non-empty category name"),
    timeout_minutes: section.pick("timeout_minutes", (item): item is number => isCount(item, 1), fallback.timeout_minutes, "a positive integer"),
    max_concurrent_runs: section.pick("max_concurrent_runs", (item): item is number => isCount(item, 1), fallback.max_concurrent_runs, "a positive integer"),
    sandbox: section.pick("sandbox", isSandbox, fallback.sandbox, '"auto", "required" or "off"'),
  }
}

/**
 * omo `OmoMemoryDreamSchema`(`schema/memory.ts:129-138`)와 `OmoMemoryDreamLayerSchema`(`:246-255`)와 같은 범위이다. `fallback`이
 * `undefined`인 키는 값이 있을 때만 넣는다(agent 덮어쓰기의 layer).
 */
function readDream<F extends Partial<MemoryDreamSettings>>(name: string, value: unknown, fallback: F, report: (problem: string) => void) {
  const section = readSection(name, value, DREAM_KEYS, report)
  return {
    enabled: section.pick("enabled", isBoolean, fallback.enabled, "true or false"),
    idle_minutes: section.pick("idle_minutes", (item): item is number => isCount(item, 0), fallback.idle_minutes, "an integer of 0 or more"),
    min_hours_between: section.pick("min_hours_between", (item): item is number => isCount(item, 1), fallback.min_hours_between, "a positive integer"),
    shutdown_launch: section.pick("shutdown_launch", isBoolean, fallback.shutdown_launch, "true or false"),
    auto_select_max: section.pick("auto_select_max", (item): item is number => isCount(item, 1) && item <= 10, fallback.auto_select_max, "an integer from 1 to 10"),
    auto_select_max_chars: section.pick("auto_select_max_chars", (item): item is number => isCount(item, 10000), fallback.auto_select_max_chars, "an integer of 10000 or more"),
  } as F extends MemoryDreamSettings ? MemoryDreamSettings : Partial<MemoryDreamSettings>
}

/** omo `OmoMemoryRuntimeSchema`(`schema/memory.ts:302-316`)와 `OmoMemoryRuntimeLayerSchema`(`:318-327`)와 같은 범위이다. */
function readRuntime<F extends Partial<MemoryRuntimeSettings>>(name: string, value: unknown, fallback: F, report: (problem: string) => void) {
  const section = readSection(name, value, RUNTIME_KEYS, report)
  const days = (key: "retention_days" | "abandoned_journal_days" | "completions_days" | "pass_budget_ms") =>
    section.pick(key, (item): item is number => isCount(item, 1), fallback[key], "a positive integer")
  return {
    retention_days: days("retention_days"),
    abandoned_journal_days: days("abandoned_journal_days"),
    completions_days: days("completions_days"),
    pass_budget_ms: days("pass_budget_ms"),
    discard_unreflected_journals: section.pick("discard_unreflected_journals", isBoolean, fallback.discard_unreflected_journals, "true or false"),
    max_bytes: section.pick("max_bytes", (item): item is number => isCount(item, 0), fallback.max_bytes, "an integer of 0 or more"),
  } as F extends MemoryRuntimeSettings ? MemoryRuntimeSettings : Partial<MemoryRuntimeSettings>
}

/** omo `OmoMemoryPeopleSchema`(`schema/memory.ts:144-150`)와 `OmoMemoryPeopleLayerSchema`(`:257-263`)와 같은 범위이다. */
function readPeople<F extends Partial<MemoryPeopleSettings>>(name: string, value: unknown, fallback: F, report: (problem: string) => void) {
  const section = readSection(name, value, PEOPLE_KEYS, report)
  return {
    enabled: section.pick("enabled", isBoolean, fallback.enabled, "true or false"),
    max_entries: section.pick("max_entries", (item): item is number => isCount(item, 1) && item <= 100, fallback.max_entries, "an integer from 1 to 100"),
    max_entry_chars: section.pick("max_entry_chars", (item): item is number => isCount(item, 50) && item <= 500, fallback.max_entry_chars, "an integer from 50 to 500"),
  } as F extends MemoryPeopleSettings ? MemoryPeopleSettings : Partial<MemoryPeopleSettings>
}

/**
 * omo `OmoMemoryRecallSchema`와 `OmoMemoryRecallLayerSchema`(`schema/memory.ts`)와 같은 범위이다. `fallback`이 `{}`이면 layer이다.
 * `event_caps`는 필드별로 읽으므로 한 필드만 틀려도 나머지 필드는 남는다.
 */
function readRecall<F extends MemoryRecallLayer>(name: string, value: unknown, fallback: F, report: (problem: string) => void) {
  const section = readSection(name, value, RECALL_KEYS, report)
  const caps = readSection(`${name}.event_caps`, isRecord(value) ? value.event_caps : undefined, EVENT_CAPS_KEYS, report)
  const cap = (key: keyof MemoryRecallSettings["event_caps"]) =>
    caps.pick(key, (item): item is number => isCount(item, 0), fallback.event_caps?.[key], "an integer of 0 or more")
  const eventCaps = { tool_args: cap("tool_args"), result_head: cap("result_head"), assistant: cap("assistant"), prompt: cap("prompt") }
  const positive = (item: unknown): item is number => isCount(item, 1)
  const fields = {
    enabled: section.pick("enabled", isBoolean, fallback.enabled, "true or false"),
    max_items: section.pick("max_items", (item): item is number => isCount(item, 1) && item <= 5, fallback.max_items, "an integer from 1 to 5"),
    category: section.pick("category", isName, fallback.category, "a non-empty category name"),
    sidecar_max_tokens: section.pick("sidecar_max_tokens", positive, fallback.sidecar_max_tokens, "a positive integer"),
    max_concurrent_wakes: section.pick("max_concurrent_wakes", positive, fallback.max_concurrent_wakes, "a positive integer"),
    tool_budget: section.pick("tool_budget", positive, fallback.tool_budget, "a positive integer"),
    query_expansion: section.pick("query_expansion", isBoolean, fallback.query_expansion, "true or false"),
  }
  return { ...fields, event_caps: eventCaps } as F extends MemoryRecallSettings ? MemoryRecallSettings : MemoryRecallLayer
}

/** omo `memory.agents.<id>`이다. 값이 있는 키만 남긴다. 이 플러그인이 읽지 않는 덮어쓰기 키는 보고하고 무시한다. */
function readAgents(value: unknown, report: (problem: string) => void): Record<string, MemoryAgentOverrides> {
  if (value === undefined) return {}
  if (!isRecord(value)) {
    report('option "memory.agents" must be an object like { "my-agent": { "reflection": { "enabled": false } } }')
    return {}
  }
  const result: Record<string, MemoryAgentOverrides> = {}
  for (const [id, entry] of Object.entries(value)) {
    const name = `memory.agents.${id}`
    readSection(name, entry, AGENT_KEYS, report)
    if (!isRecord(entry)) continue
    const reflection = readReflectionLayer(`${name}.reflection`, entry.reflection, report)
    const soul = readSection(`${name}.soul`, entry.soul, SOUL_KEYS, report).pick("edit_notice", isBoolean, undefined, "true or false")
    // omo `OmoMemoryNudgeLayerSchema`, `OmoMemoryFactsLayerSchema`(`schema/memory.ts:231-244`)와 같은 범위이다.
    const nudgeSection = readSection(`${name}.nudge`, entry.nudge, NUDGE_KEYS, report)
    const nudge = definedFields({
      enabled: nudgeSection.pick("enabled", isBoolean, undefined, "true or false"),
      every_user_turns: nudgeSection.pick("every_user_turns", (item): item is number => isCount(item, 1), undefined, "a positive integer"),
    })
    const factsSection = readSection(`${name}.facts`, entry.facts, FACTS_KEYS, report)
    const facts = definedFields({
      enabled: factsSection.pick("enabled", isBoolean, undefined, "true or false"),
      debounce_settles: factsSection.pick("debounce_settles", (item): item is number => isCount(item, 1), undefined, "a positive integer"),
      model: factsSection.pick("model", isName, undefined, 'a non-empty "provider/model" string'),
    })
    const dream = definedFields(readDream(`${name}.dream`, entry.dream, {}, report))
    const runtime = definedFields(readRuntime(`${name}.runtime`, entry.runtime, {}, report))
    const people = definedFields(readPeople(`${name}.people`, entry.people, {}, report))
    const recallLayer = readRecall(`${name}.recall`, entry.recall, {}, report)
    const recall = { ...definedFields({ ...recallLayer, event_caps: undefined }), ...(Object.keys(definedFields(recallLayer.event_caps ?? {})).length === 0 ? {} : { event_caps: definedFields(recallLayer.event_caps ?? {}) }) }
    const search = definedFields({ enabled: readSection(`${name}.search`, entry.search, SEARCH_KEYS, report).pick("enabled", isBoolean, undefined, "true or false") })
    const writeNotice = definedFields({ enabled: readSection(`${name}.write_notice`, entry.write_notice, WRITE_NOTICE_KEYS, report).pick("enabled", isBoolean, undefined, "true or false") })
    result[id] = {
      ...(entry.recall === undefined ? {} : { recall }),
      ...(entry.search === undefined ? {} : { search }),
      ...(entry.write_notice === undefined ? {} : { write_notice: writeNotice }),
      ...(entry.people === undefined ? {} : { people }),
      ...(entry.dream === undefined ? {} : { dream }),
      ...(entry.runtime === undefined ? {} : { runtime }),
      ...(reflection === undefined ? {} : { reflection }),
      ...(soul === undefined ? {} : { soul: { edit_notice: soul } }),
      ...(entry.nudge === undefined ? {} : { nudge }),
      ...(entry.facts === undefined ? {} : { facts }),
    }
  }
  return result
}

/** omo `OmoMemoryReflectionLayerSchema.omit({ max_concurrent_runs })`이다. */
function readReflectionLayer(name: string, value: unknown, report: (problem: string) => void): MemoryAgentOverrides["reflection"] {
  if (value === undefined) return undefined
  const keys = new Set([...REFLECTION_KEYS].filter((key) => key !== "max_concurrent_runs"))
  const section = readSection(name, value, keys, report)
  const trigger = readSection(`${name}.trigger`, isRecord(value) ? value.trigger : undefined, TRIGGER_KEYS, report)
  const fields = {
    enabled: section.pick("enabled", isBoolean, undefined, "true or false"),
    merge: section.pick("merge", isMerge, undefined, '"auto" or "integration"'),
    category: section.pick("category", isName, undefined, "a non-empty category name"),
    timeout_minutes: section.pick("timeout_minutes", (item): item is number => isCount(item, 1), undefined, "a positive integer"),
    sandbox: section.pick("sandbox", isSandbox, undefined, '"auto", "required" or "off"'),
  }
  const triggerFields = {
    step_count: trigger.pick("step_count", (item): item is number => isCount(item, 0), undefined, "an integer of 0 or more"),
    on_compaction: trigger.pick("on_compaction", isBoolean, undefined, "true or false"),
  }
  const triggerLayer = definedFields(triggerFields)
  return { ...definedFields(fields), ...(Object.keys(triggerLayer).length === 0 ? {} : { trigger: triggerLayer }) }
}

/** omo.json `agents`이다. 에이전트마다 `allowed_subagents`와 `max_depth`만 읽고, 다른 키는 보고하고 무시한다. */
function readAgentTaskSettings(value: unknown, report: (problem: string) => void): Record<string, AgentTaskSettings> {
  if (value === undefined) return {}
  if (!isRecord(value)) {
    report('option "agents" must be an object like { "explore": { "allowed_subagents": ["explore"], "max_depth": 2 } }')
    return {}
  }
  const result: Record<string, AgentTaskSettings> = {}
  for (const [name, entry] of Object.entries(value)) {
    const section = readSection(`agents.${name}`, entry, AGENT_TASK_KEYS, report)
    const settings = definedFields({
      allowedSubagents: section.pick("allowed_subagents", isStringList, undefined, "an array of agent names"),
      maxDepth: section.pick("max_depth", (item): item is number => isCount(item, 0), undefined, "an integer of 0 or more"),
    })
    if (Object.keys(settings).length > 0) result[name] = settings
  }
  return result
}
const AGENT_TASK_KEYS = new Set(["allowed_subagents", "max_depth"])

/** 값이 있는 키만 남긴다(agent 덮어쓰기의 layer). */
const definedFields = <T extends object>(object: T) => Object.fromEntries(Object.entries(object).filter(([, item]) => item !== undefined)) as T

function readSection(name: string, value: unknown, keys: ReadonlySet<string>, report: (problem: string) => void) {
  let object: Readonly<Record<string, unknown>> = {}
  if (value !== undefined) {
    if (isRecord(value)) object = value
    else report(`option "${name}" must be an object with the keys ${[...keys].join(", ")}`)
  }
  for (const key of Object.keys(object).filter((key) => !keys.has(key)))
    report(`option "${name}.${key}" is not supported and is ignored`)
  return {
    pick<T, F extends T | undefined>(key: string, valid: (item: unknown) => item is T, fallback: F, shape: string): T | F {
      const item = object[key]
      if (item === undefined) return fallback
      if (valid(item)) return item
      report(`option "${name}.${key}" must be ${shape}`)
      return fallback
    },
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
const CATEGORY_KEYS = new Set(["model", "variant", "prompt_append", "disable", "description", "tools", "models", "fallback_models"])
const MODEL_ENTRY_KEYS = ["variant", "reasoning", "reasoningEffort"] as const
const isModelEntry = (item: unknown): item is CategoryModelEntry =>
  typeof item === "string" ? MODEL.test(item)
    : isRecord(item) && typeof item.model === "string" && MODEL.test(item.model)
      && Object.keys(item).every((key) => key === "model" || (MODEL_ENTRY_KEYS as readonly string[]).includes(key))
      && MODEL_ENTRY_KEYS.every((key) => item[key] === undefined || typeof item[key] === "string")
/** omo `OmoFallbackModelsSchema`처럼 문자열 하나 또는 목록이다. 목록으로 맞춘다. */
const modelList = (value: unknown, single: boolean): CategoryModelEntry[] | undefined =>
  single && typeof value === "string" && MODEL.test(value) ? [value]
    : Array.isArray(value) && value.every(isModelEntry) ? value : undefined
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
      && (fields.models === undefined || modelList(fields.models, false) !== undefined)
      && (fields.fallback_models === undefined || modelList(fields.fallback_models, true) !== undefined)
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
      ...(fields.models === undefined ? {} : { models: modelList(fields.models, false) }),
      ...(fields.fallback_models === undefined ? {} : { fallbackModels: modelList(fields.fallback_models, true) }),
    }
  }
  return result
}

const DEFAULT_EVIDENCE_RETENTION_DAYS = 30

/**
 * omo `resolveEvidenceRetentionDays`(`omo-config-core/src/schema/evidence.ts`)처럼 값이 없으면 30일이다. 정리는 파일을 지우므로 잘못된
 * 값은 기본값으로 바꾸지 않는다. omo가 설정 읽기 실패 때 정리를 건너뛰듯이 보고하지 않고 정리를 끈다.
 */
function readEvidenceRetentionDays(value: unknown): number {
  if (value === undefined) return DEFAULT_EVIDENCE_RETENTION_DAYS
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value
  return 0
}

/** omo.json `exclude_models`이다. 모델 이름 목록이다. */
function readExcludeModels(value: unknown, report: (problem: string) => void): string[] {
  if (value === undefined) return []
  if (isStringList(value)) return value
  report('option "exclude_models" must be an array of model names like ["openai/gpt-6-luna"]')
  return []
}

/**
 * omo `collectDisabledSkills`·`collectEnabledSkills`(`omo-config-core/src/loader/disabled-skills.ts`)와 `readSkillAllowList`
 * (`omo-senpi/src/components/bundled-skills/contributed-skill.ts`)이다. 빈 이름은 무시하고 앞뒤 공백을 지운다. 허용 목록은
 * `enabled_skills`에서 `disabled_skills`를 뺀 목록이다. 플러그인 옵션은 객체 하나이므로 omo의 층 합집합·교집합은 없다.
 */
function readSkillFilter(options: PluginOptions | undefined, report: (problem: string) => void): SkillFilter {
  const names = (key: "disabled_skills" | "enabled_skills") => {
    const value = options?.[key]
    if (value === undefined) return undefined
    if (isStringList(value)) return value.map((name) => name.trim()).filter((name) => name !== "").map(resolveSkillAlias)
    report(`option "${key}" must be an array of skill names like ["review-work"]`)
    return undefined
  }
  const disabled = new Set(names("disabled_skills"))
  const enabled = names("enabled_skills")
  return {
    disabled,
    ...(enabled === undefined ? {} : { allowed: new Set(enabled.filter((name) => !disabled.has(name))) }),
  }
}

/**
 * `lsp.enabled`, `lsp.diagnostics`, `disabled_tools`, `disabled_skills`, `enabled_skills`, `keyword_detector`, `todo_fanout_reminder`, `ulw_loop`, `ulw_execute`, `skill_pointers`, `evidence_retention_days`, `categories`, `exclude_models`, `memory`, `task`, `agents`, `git_master`, `rules`를 읽는다. 잘못된 값은 보고하고 기본값을 쓴다.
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
  const ulwLoop = options?.ulw_loop
  if (ulwLoop !== undefined && typeof ulwLoop !== "boolean") report('option "ulw_loop" must be true or false')
  const ulwExecute = options?.ulw_execute
  if (ulwExecute !== undefined && typeof ulwExecute !== "boolean") report('option "ulw_execute" must be true or false')
  const skillPointers = options?.skill_pointers
  if (skillPointers !== undefined && typeof skillPointers !== "boolean") report('option "skill_pointers" must be true or false')
  return {
    lsp: { enabled, diagnostics },
    disabledTools: new Set(disabledTools),
    skills: readSkillFilter(options, report),
    ultrawork: readUltrawork(options?.keyword_detector, report),
    todoFanoutReminder: fanout !== false,
    ulwLoop: ulwLoop !== false,
    ulwExecute: ulwExecute !== false,
    skillPointers: skillPointers !== false,
    evidenceRetentionDays: readEvidenceRetentionDays(options?.evidence_retention_days),
    categories: readCategories(options?.categories, report),
    excludeModels: readExcludeModels(options?.exclude_models, report),
    memory: readMemory(options?.memory, report),
    task: readTask(options?.task, report),
    agents: readAgentTaskSettings(options?.agents, report),
    gitMaster: readGitMaster(options?.git_master, report),
    rules: readRules(options?.rules, report),
  }
}
