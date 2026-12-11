import type { Plugin } from "@opencode/plugin"
import { captureListAsk } from "./ask.ts"
import { normalizeTodoParams, prepareTodoArguments, splitPreparedCorrections } from "./normalize.ts"
import { applyParams, getCompletionTransitions } from "./operations.ts"
import { TODO_PARAMS_JSON_SCHEMA, TODO_TOOL_DESCRIPTION } from "./prompt.ts"
import type { TodoReader } from "./reader.ts"
import { formatSummary } from "./rendering.ts"
import { clonePhases } from "./state.ts"
import type { TodoOpEntry, TodoPhase } from "./state.ts"

type SessionID = Parameters<TodoReader["read"]>[0]
type Change = {
  readonly sessionID: SessionID
  readonly phases: TodoPhase[]
  readonly rev: number
}
type ToolDeps = {
  readonly reader: TodoReader
  readonly session: Pick<Plugin.Context["session"], "context">
  readonly now: () => number
  readonly changed: (change: Change) => Promise<void>
  /** A separate text block after a successful result (the stale-goal reminder); runs under the session queue before saving. */
  readonly afterApply?: (sessionID: SessionID, result: { readonly op: TodoOpEntry["op"]; readonly phases: TodoPhase[] }) =>
    Promise<string | undefined>
}

export async function registerTodoTool(tool: Plugin.Context["tool"], { reader, session, now, changed, afterApply }: ToolDeps) {
  // The host validates input against the schema after this hook, so near-canonical shapes are rewritten here, as
  // senpi's prepareArguments does; the notices ride along under a reserved key that execute strips.
  await tool.hook("execute.before", (event) => {
    if (event.tool === "todo") event.input = prepareTodoArguments(event.input)
  })
  await tool.transform((editor) => editor.add({
    name: "todo",
    description: TODO_TOOL_DESCRIPTION,
    input: TODO_PARAMS_JSON_SCHEMA,
    options: { codemode: false },
    async execute(input, { sessionID, messageID }) {
      // OpenCode validates JSON Schema before execute; its Promise binding types the decoded input as unknown.
      const prepared = splitPreparedCorrections(input as Record<string, unknown>)
      const readOnly = prepared.args.op === "view"
      return reader.withSnapshot({ sessionID, ...(readOnly ? {} : { messageID, settled: true }) }, async (previous, save) => {
        const normalized = normalizeTodoParams(prepared.args, previous.phases)
        if (normalized.error !== undefined || normalized.entry === undefined) {
          const error = normalized.error ?? 'Missing "op". Example: {"op":"init","list":[{"phase":"Setup","items":["..."]}]}'
          throw new Error(`${error}\n\n${formatSummary(previous.phases, [], true, previous.ask)}`)
        }
        const entry = normalized.entry
        const corrections = [...prepared.corrections, ...normalized.corrections]
        const { phases, errors } = applyParams(clonePhases(previous.phases), entry, corrections)
        if (errors.length) throw new Error(formatSummary(previous.phases, errors, readOnly, previous.ask))
        const completedTasks = getCompletionTransitions(previous.phases, phases)
        // Only a list-creating call re-anchors the ask; every other op keeps it.
        const createsList = entry.op === "init" ||
          (entry.op === "append" && previous.phases.every((phase) => phase.tasks.length === 0))
        const ask = createsList
          ? captureListAsk(await session.context({ sessionID }), previous.rev === 0, now()) ?? previous.ask
          : previous.ask
        const reminder = await afterApply?.(sessionID, { op: entry.op, phases })
        const rev = readOnly ? previous.rev : await save(phases, ask)
        if (!readOnly) await changed({ sessionID, phases, rev })
        const summary = formatSummary(phases, [], readOnly, ask)
        const text = corrections.length ? `${corrections.join("\n")}\n\n${summary}` : summary
        return {
          content: reminder ? [{ type: "text", text }, { type: "text", text: reminder }] : text,
          metadata: {
            op: entry.op, phases, storage: "session", rev, truncated: false,
            ...(ask ? { ask } : {}),
            ...(corrections.length ? { corrections } : {}),
            ...(completedTasks.length ? { completedTasks } : {}),
          },
        }
      })
    },
  }))
}
