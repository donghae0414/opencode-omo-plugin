// omo packages/senpi-task/src/tools/task/params.ts (oh-my-openagent 26b30fd7af)에서 옮겼다. 설명 문장은 원문 그대로이다.
// 수정: 격리 실행 인자 `isolated`, `apply`, `merge`는 뺐다(오너 결정 Q6). eval JS 커널의 도구를 넘기는 `tools`도 뺐다. opencode에는 그 커널이 없다.
import { Type, type ParamsValue } from "../workflow/tool/dag-tool-params"

export const TASK_SUMMARY_MAX_LENGTH = 80

const params = Type.Object({
  prompt: Type.Optional(
    Type.String({
      description:
        "The instruction for the child task. MUST be written in English. Mutually exclusive with tasks; provide exactly one of prompt or tasks.",
    }),
  ),
  task_summary: Type.Optional(
    Type.String({
      maxLength: TASK_SUMMARY_MAX_LENGTH,
      description:
        "One-line summary of the delegated work, shown to the user in the task footer/widget UI instead of the raw prompt. Keep it within 80 chars; longer values are force-truncated.",
    }),
  ),
  description: Type.Optional(Type.String({ description: "Short human label for this task, shown in status views." })),
  category: Type.Optional(
    Type.String({
      description:
        "Category name routed to the category worker (a fresh worker session configured by the category's model and skills). Mutually exclusive with subagent_type; required unless category is given.",
    }),
  ),
  subagent_type: Type.Optional(
    Type.String({
      description:
        'Agent name to invoke directly (e.g. plan-reviewer). Mutually exclusive with category; required unless category is given. A category name is NOT accepted here: it fails with unknown_target instead of being routed to that category, so pass category="<name>" for a category.',
    }),
  ),
  run_in_background: Type.Optional(
    Type.Boolean({
      description:
        "true (the standard spawn) returns the task id now and delivers the child's result later as a message; false blocks this turn until the child finishes. Omitted counts as false.",
    }),
  ),
  name: Type.Optional(
    Type.String({
      description: "Optional stable name for this task within the current session; must be unique within the session.",
    }),
  ),
  model: Type.Optional(
    Type.String({
      description:
        "Explicit model override, e.g. anthropic/claude-opus-4, for a custom omo.json agent named by subagent_type. Refused with category (categories.<name>.models routes it) and with a builtin agent such as explore, librarian, plan-consultant or plan-reviewer, which runs on its designated chain (agents.<name>.models routes it).",
    }),
  ),
  load_skills: Type.Optional(
    Type.Array(Type.String(), {
      description: "Skill names whose SKILL.md content is prepended to the child prompt. Defaults to [].",
    }),
  ),
  tasks: Type.Optional(
    Type.Array(
      Type.Object({
        prompt: Type.String({ description: "The instruction for this child task. MUST be written in English." }),
        task_summary: Type.Optional(
          Type.String({
            maxLength: TASK_SUMMARY_MAX_LENGTH,
            description:
              "One-line summary of this task's delegated work, shown in the task footer/widget UI. Longer values are force-truncated to 80 chars.",
          }),
        ),
        description: Type.Optional(Type.String({ description: "Short human label for this task." })),
        category: Type.Optional(Type.String({ description: "Category name for this task." })),
        subagent_type: Type.Optional(
          Type.String({ description: "Direct agent name for this task. Must name an agent, never a category." }),
        ),
        name: Type.Optional(Type.String({ description: "Optional stable name for this task." })),
        model: Type.Optional(
          Type.String({
            description:
              "Model override for this task. Only valid when the item's effective target is a custom agent named by subagent_type; rejected with a category target or a builtin agent.",
          }),
        ),
        load_skills: Type.Optional(Type.Array(Type.String(), { description: "Skills loaded for this task." })),
        run_in_background: Type.Optional(
          Type.Boolean({
            description:
              "Mirror of the batch-wide run_in_background flag. Every item that sets it must agree with the top-level value and with each other; prefer setting run_in_background once at the top level.",
          }),
        ),
      }),
      {
        description:
          "Batch of child tasks to spawn in one call. Empty provider padding is normalized before validation. Mutually exclusive with prompt; top-level category/subagent_type/model/load_skills are inherited by items that omit them. An item whose effective target is a category must not carry a model (own or inherited). run_in_background is batch-wide: set it once at the top level; item-level copies must agree.",
      },
    ),
  ),
})

export const TaskToolParams = params.schema
export type TaskToolInput = ParamsValue<typeof params>
export type TaskItemInput = NonNullable<TaskToolInput["tasks"]>[number]
