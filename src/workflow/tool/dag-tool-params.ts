// omo packages/omo-senpi/src/components/task/dag-tool-params.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
// allow: SIZE_OK - the dag tool's argument schema is one TypeBox data table; every line is a field
// declaration with the prose the model reads, and splitting it would scatter one contract.
type Schema = { readonly [key: string]: unknown }
type Field<S extends Schema = Schema, T = unknown, O = boolean> = { readonly schema: S; readonly optional: O; readonly value?: T }
type Value<F extends Field> = NonNullable<F["value"]>
type ObjectValue<P extends Record<string, Field>> =
  { [K in keyof P as P[K]["optional"] extends true ? never : K]: Value<P[K]> } &
  { [K in keyof P as P[K]["optional"] extends true ? K : never]?: Value<P[K]> }
const field = <T>() => <const S extends Schema>(schema: S): Field<S, T, false> => ({ schema, optional: false })
export type ParamsValue<F extends Field> = Value<F>
/** omo의 TypeBox 선언을 같은 모양으로 JSON Schema에 옮기는 도우미이다. `task` 도구들의 인자(`src/task/`)도 쓴다. */
export const Type = {
  String: (options?: Schema) => field<string>()({ type: "string", ...options }),
  Boolean: (options?: Schema) => field<boolean>()({ type: "boolean", ...options }),
  Integer: (options?: Schema) => field<number>()({ type: "integer", ...options }),
  Literal: <const T extends string>(value: T) => field<T>()({ type: "string", const: value }),
  Union: <const F extends readonly Field[]>(fields: F, options?: Schema) =>
    field<Value<F[number]>>()({ anyOf: fields.map((item) => item.schema), ...options }),
  Array: <F extends Field>(item: F, options?: Schema) => field<Value<F>[]>()({ type: "array", items: item.schema, ...options }),
  Object: <P extends Record<string, Field>>(fields: P, options?: Schema) => field<ObjectValue<P>>()({
    type: "object",
    properties: Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, item.schema])),
    required: Object.keys(fields).filter((key) => fields[key]?.optional === false),
    ...options,
  }),
  Optional: <S extends Schema, T>(item: Field<S, T, false>): Field<S, T, true> => ({ ...item, optional: true }),
}


const params = Type.Object({
  action: Type.Union(
    [
      Type.Literal("start"),
      Type.Literal("attach"),
      Type.Literal("snapshot"),
      Type.Literal("wait"),
      Type.Literal("cancel"),
      Type.Literal("retry"),
      Type.Literal("send"),
      Type.Literal("amend"),
      Type.Literal("resume"),
      Type.Literal("cancel_node"),
      Type.Literal("guide"),
    ],
    {
      description: [
        "start creates or reuses a run from a definition; attach re-binds to a live run; snapshot reads current state; wait detaches by default against a live run (the session is woken once when the run settles or pauses) and blocks only with detach=false; cancel stops it.",
        "retry gives failed, cancelled, or skipped nodes a FRESH attempt on the same run (completed nodes keep their results and are never re-run); it requires the run to have settled.",
        "send delivers a message to ONE node's child: a running child is steered in place, a finished resident child is revived with its context intact; a child that cannot be continued is refused with node_not_continuable, and retry is then the remedy.",
        "amend submits an edited definition for the SAME run: unchanged completed nodes are cache-reused, and only changed or added nodes plus their transitive dependents re-run.",
        "On a run the user stopped: guide adds, edits, or removes guidance its nodes receive when the user resumes it; cancel_node cancels one node and its child while the run stays paused; resume is refused, because only the user's Resume restarts a stopped run.",
      ].join(" "),
    },
  ),
  definition: Type.Optional(
    Type.Object(
      {
        key: Type.String({
          description:
            "Stable idempotency key for this run within the session; re-starting with the same key and definition reuses the existing run.",
        }),
        name: Type.String({ description: "Human-readable run name shown in status views." }),
        nodes: Type.Array(
          Type.Object({
            id: Type.String({ description: "Node id, unique within the definition; referenced by dependsOn." }),
            prompt: Type.String({
              description: "The instruction for this node's child task. MUST be written in English.",
            }),
            label: Type.Optional(Type.String({ description: "Short human label for this node." })),
            category: Type.Optional(
              Type.String({
                description:
                  "Category name routed to the category worker (a fresh worker session configured by the category's model and skills). Mutually exclusive with subagent_type; required unless subagent_type is given.",
              }),
            ),
            subagent_type: Type.Optional(
              Type.String({
                description:
                  "Agent name to invoke directly (e.g. plan-reviewer). Mutually exclusive with category; required unless category is given.",
              }),
            ),
            model: Type.Optional(
              Type.String({
                description:
                  "Explicit model override for a custom omo.json agent named by subagent_type; rejected alongside category or a builtin agent, which take their model from omo.json.",
              }),
            ),
            dependsOn: Type.Optional(
              Type.Array(Type.String(), {
                description:
                  "Ids of nodes that must finish before this one is scheduled. Ordering only: no output is substituted into this prompt.",
              }),
            ),
            task_summary: Type.Optional(
              Type.String({ description: "One-line summary of this node's work, shown in the run widget." }),
            ),
            description: Type.Optional(Type.String({ description: "Short human description of this node." })),
            load_skills: Type.Optional(
              Type.Array(Type.String(), {
                description: "Skill names whose SKILL.md content is prepended to this node's prompt.",
              }),
            ),
          }),
          { description: "The nodes of the graph. Each node targets EITHER a category OR a subagent_type." },
        ),
      },
      { description: "Graph to run. Required for action=start and action=amend, ignored otherwise." },
    ),
  ),
  run_id: Type.Optional(
    Type.String({
      description: "Run id returned by start. Required for attach, snapshot, wait, cancel, retry, send, and amend.",
    }),
  ),
  reason: Type.Optional(Type.String({ description: "Optional human-readable reason recorded when cancelling a run." })),
  detach: Type.Optional(
    Type.Boolean({
      description:
        "wait only. Defaults to true: against a live run, return immediately with the current snapshot instead of blocking - the session is woken once when the run settles or pauses. Pass false to block until settle and return the final result; a Code Mode program that needs the result passes false.",
    }),
  ),
  node_id: Type.Optional(
    Type.String({
      description:
        "Single node id. Required for send; on retry it selects exactly one node and is mutually exclusive with node_ids.",
    }),
  ),
  node_ids: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "Node ids to retry. retry only, mutually exclusive with node_id; omit both to retry every failed or cancelled node plus the dependents they skipped.",
    }),
  ),
  message: Type.Optional(
    Type.String({ description: "Message delivered to the node's child. Required for send, ignored otherwise." }),
  ),
  prompt: Type.Optional(
    Type.String({
      description: "Replacement prompt for a retried node. retry only, and only with exactly one node id.",
    }),
  ),
  guidance_id: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  remove: Type.Optional(Type.Boolean()),
})

export const DagToolParams = params.schema
export type DagToolInput = Value<typeof params>
export type DagToolDefinitionInput = NonNullable<DagToolInput["definition"]>
