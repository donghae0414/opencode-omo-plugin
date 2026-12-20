// omo packages/senpi-task/src/tools/task/validation.ts (oh-my-openagent 26b30fd7af)에서 배치 모양, run_in_background, 항목 해석을 옮겼다.
// 대상 판정(`validateTaskTarget`)은 workflow 노드와 같은 사본(`src/workflow/tool/dag-tool-target.ts`)을 쓴다. 오류 문장은 원문 그대로이다.
// 수정: 격리 실행 인자(`isolated`, `apply`, `merge`)는 도구 인자에 없으므로(오너 결정 Q6) 항목에 옮기지 않는다.
import { validateTaskTarget } from "../workflow/tool/dag-tool-target"
import type { TaskItemInput, TaskToolInput } from "./params"

export type ResolvedSpawnItem = {
  readonly prompt: string
  readonly load_skills: readonly string[]
  readonly task_summary?: string
  readonly description?: string
  readonly name?: string
  readonly model?: string
} & ({ readonly kind: "category"; readonly category: string } | { readonly kind: "subagent_type"; readonly subagentType: string })

export type BatchShapeErrorCode = "prompt_and_tasks" | "no_prompt_or_tasks" | "empty_tasks"

export type BatchShapeError = {
  readonly code: BatchShapeErrorCode
  readonly message: string
}

export type BatchShapeResult =
  { readonly kind: "single" } | { readonly kind: "batch" } | { readonly kind: "error"; readonly error: BatchShapeError }

export type SpawnItemTargetError = {
  readonly code: "item_target"
  readonly index: number
  readonly message: string
}

export type ResolveSpawnItemsResult =
  | { readonly kind: "ok"; readonly items: readonly ResolvedSpawnItem[] }
  | { readonly kind: "error"; readonly error: BatchShapeError | SpawnItemTargetError }

export type RunInBackgroundConflictError = {
  readonly code: "run_in_background_conflict"
  readonly message: string
}

export type RunInBackgroundResolution =
  | { readonly kind: "ok"; readonly runInBackground: boolean | undefined }
  | { readonly kind: "error"; readonly error: RunInBackgroundConflictError }

const PROMPT_AND_TASKS_MESSAGE = "Provide EITHER prompt OR tasks, not both. Remove one and retry."

const NO_PROMPT_OR_TASKS_MESSAGE = "Provide EITHER prompt OR tasks. One field is required."

const EMPTY_TASKS_MESSAGE = "tasks must contain at least one item."

const RUN_IN_BACKGROUND_CONFLICT_MESSAGE =
  "run_in_background is batch-wide: every value in one task call must agree. Set it once at the top level (true returns every task id immediately; false waits for every result) and drop the disagreeing item-level values."

export function validateBatchShape(params: TaskToolInput): BatchShapeResult {
  const hasPrompt = params.prompt !== undefined
  const hasTasks = params.tasks !== undefined
  if (hasPrompt && hasTasks) {
    return { kind: "error", error: { code: "prompt_and_tasks", message: PROMPT_AND_TASKS_MESSAGE } }
  }
  if (!hasPrompt && !hasTasks) {
    return { kind: "error", error: { code: "no_prompt_or_tasks", message: NO_PROMPT_OR_TASKS_MESSAGE } }
  }
  if (params.tasks !== undefined && params.tasks.length === 0) {
    return { kind: "error", error: { code: "empty_tasks", message: EMPTY_TASKS_MESSAGE } }
  }
  return hasTasks ? { kind: "batch" } : { kind: "single" }
}

// One task call runs either entirely in the background or entirely in the foreground: an item-level
// flag is a mirror of the batch setting, never a per-item override. Agreement is hoisted so a batch
// whose items all say true is honored; disagreement is a typed error instead of a silent drop.
export function resolveRunInBackground(params: TaskToolInput): RunInBackgroundResolution {
  const seen: string[] = []
  const values = new Set<boolean>()
  const note = (label: string, value: boolean | undefined): void => {
    if (value === undefined) return
    seen.push(`${label}=${value}`)
    values.add(value)
  }
  note("top-level", params.run_in_background)
  for (const [index, item] of (params.tasks ?? []).entries()) note(`tasks[${index}]`, item.run_in_background)
  if (values.size > 1) {
    return {
      kind: "error",
      error: {
        code: "run_in_background_conflict",
        message: `${RUN_IN_BACKGROUND_CONFLICT_MESSAGE} Seen: ${seen.join(", ")}.`,
      },
    }
  }
  const [runInBackground] = values
  return { kind: "ok", runInBackground }
}

export function resolveSpawnItems(params: TaskToolInput): ResolveSpawnItemsResult {
  const shape = validateBatchShape(params)
  if (shape.kind === "error") return shape

  const inputs: readonly TaskItemInput[] =
    params.tasks ??
    (params.prompt === undefined
      ? []
      : [
          {
            prompt: params.prompt,
            ...(params.task_summary === undefined ? {} : { task_summary: params.task_summary }),
            ...(params.description === undefined ? {} : { description: params.description }),
            ...(params.name === undefined ? {} : { name: params.name }),
          },
        ])
  const items: ResolvedSpawnItem[] = []

  for (const [index, input] of inputs.entries()) {
    const itemDefinesCategory = input.category !== undefined
    const itemDefinesSubagent = input.subagent_type !== undefined
    const category = itemDefinesCategory ? input.category : itemDefinesSubagent ? undefined : params.category
    const subagentType = itemDefinesSubagent
      ? input.subagent_type
      : itemDefinesCategory
        ? undefined
        : params.subagent_type
    const effectiveModel = input.model ?? params.model
    const target = validateTaskTarget({ category, subagent_type: subagentType, model: effectiveModel })
    if (target.kind === "error") {
      return {
        kind: "error",
        error: {
          code: "item_target",
          index,
          message: `Task item ${index}: ${target.error.message}`,
        },
      }
    }

    const model = effectiveModel
    const common = {
      prompt: input.prompt,
      load_skills: input.load_skills ?? params.load_skills ?? [],
      ...(input.task_summary === undefined ? {} : { task_summary: input.task_summary }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(model === undefined ? {} : { model }),
    }
    if (target.kind === "category") {
      items.push({ ...common, kind: "category", category: target.category })
    } else {
      items.push({ ...common, kind: "subagent_type", subagentType: target.subagentType })
    }
  }

  return { kind: "ok", items }
}
