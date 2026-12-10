// /todo slash command, ported and adapted from senpi's todotools commands.ts (MIT License), itself adapted from
// oh-my-pi's todo-command-controller.ts. opencode adaptations: output is a TUI notice instead of a UI notify, a user
// edit is recorded against the session's newest message so an undo past it drops it, and the hidden note to the model
// is a synthetic message that waits for the next turn. edit/copy/export/import are not ported: a server plugin has no
// editor overlay or clipboard, and serves many directories, so a TODO.md path has no single base.
import type { Plugin } from "@opencode/plugin"
import type { Notice } from "../goal/notice.ts"
import { phasesToMarkdown } from "./markdown.ts"
import { applyOpsToPhases } from "./operations.ts"
import type { TodoReader } from "./reader.ts"
import { formatAskNowNextHeader } from "./rendering.ts"
import { clonePhases, DEFAULT_INIT_PHASE } from "./state.ts"
import type { TodoItem, TodoOpEntry, TodoPhase } from "./state.ts"

type SessionID = Parameters<TodoReader["read"]>[0]
type Deps = {
  readonly reader: TodoReader
  readonly session: Pick<Plugin.Context["session"], "synthetic">
  readonly notify: (sessionID: SessionID, notice: Notice) => Promise<void>
  readonly changed: (change: { readonly sessionID: SessionID; readonly phases: TodoPhase[]; readonly rev: number }) => Promise<void>
}
type Edit = { readonly phases: TodoPhase[]; readonly action: string; readonly message: string; readonly removed?: boolean }

export const TODO_USAGE = [
  "Usage: /todo <verb> [args]",
  "  /todo                              Show current todos",
  "  /todo append [<phase>] <task...>   Append a task; phase fuzzy-matched or created",
  "  /todo start  <task>                Mark task in_progress (fuzzy match)",
  "  /todo done   [<task|phase>]        Mark task/phase/all completed",
  "  /todo drop   [<task|phase>]        Mark task/phase/all abandoned",
  "  /todo rm     [<task|phase>]        Remove task/phase/all",
].join("\n")

export function registerTodoCommand(command: Pick<Plugin.Context["command"], "transform">, deps: Deps) {
  return command.transform((editor) => editor.add({
    name: "todo",
    description: "Show or edit the todo list (append/start/done/drop/rm)",
    async execute({ sessionID, prompt }) {
      const text = prompt.text.trim()
      const space = text.search(/\s/)
      const verb = (space === -1 ? text : text.slice(0, space)).toLowerCase()
      const rest = space === -1 ? "" : text.slice(space + 1).trim()
      if (verb === "") return show(deps, sessionID)
      if (verb === "help" || verb === "?") return deps.notify(sessionID, { variant: "info", title: "/todo", message: TODO_USAGE })
      const edit = EDITS[verb]
      if (edit === undefined) throw new Error(`Unknown /todo verb "${verb}".\n${TODO_USAGE}`)
      const messageID = await deps.reader.latestMessage(sessionID)
      if (messageID === undefined) throw new Error("This session has no messages yet; send a prompt before editing its todos.")
      const result = await deps.reader.withSnapshot({ sessionID, messageID, settled: true }, async (previous, save) => {
        const change = edit(clonePhases(previous.phases), rest)
        return { ...change, rev: await save(change.phases, previous.ask) }
      })
      await deps.changed({ sessionID, phases: result.phases, rev: result.rev })
      await deps.session.synthetic({
        sessionID, text: userEditReminder(result.action, result.phases, result.removed ?? false), resume: false,
        description: `Todo list edited: ${result.action}`, metadata: { source: "opencode-omo-plugin" },
      })
      await deps.notify(sessionID, { variant: "info", title: "Todo", message: result.message })
    },
  }))
}

async function show({ reader, notify }: Deps, sessionID: SessionID) {
  const { phases, ask } = await reader.withSnapshot({ sessionID }, async (state) => state)
  const header = formatAskNowNextHeader(phases, ask)
  const body = phases.length === 0 ? "No todos. Use /todo append <task> to start one." : phasesToMarkdown(phases).trimEnd()
  await notify(sessionID, { variant: "info", title: "Todo", message: `${header}${body}` })
}

const EDITS: Record<string, (phases: TodoPhase[], rest: string) => Edit> = {
  append,
  start(phases, rest) {
    if (!rest) throw new Error("Usage: /todo start <task>")
    const hit = findTaskFuzzy(phases, rest)
    if (!hit) throw new Error(`No task matched "${rest}". Use /todo to list current tasks.`)
    const next = apply(phases, { op: "start", task: hit.task.content })
    return { phases: next, action: `/todo start ${hit.task.content}`, message: `Started: ${hit.task.content}` }
  },
  done: (phases, rest) => mark(phases, rest, "done"),
  drop: (phases, rest) => mark(phases, rest, "drop"),
  rm(phases, rest) {
    if (!rest) return { phases: [], action: "/todo rm (all)", message: "Cleared all todos.", removed: true }
    const task = findTaskFuzzy(phases, rest)
    if (task) {
      const next = apply(phases, { op: "rm", task: task.task.content })
      return { phases: next, action: `/todo rm ${task.task.content}`, message: `Removed: ${task.task.content}`, removed: true }
    }
    const phase = findPhaseFuzzy(phases, rest)
    if (!phase) throw new Error(`No task or phase matched "${rest}".`)
    const next = apply(phases, { op: "rm", phase: phase.name })
    return { phases: next, action: `/todo rm ${phase.name}`, message: `Removed phase: ${phase.name}`, removed: true }
  },
}

function append(phases: TodoPhase[], rest: string): Edit {
  const tokens = tokenizeTodoArgs(rest)
  if (tokens.length === 0) throw new Error("Usage: /todo append [<phase>] <task...>")
  const phaseName = tokens.length === 1 ? undefined : tokens[0]
  const content = titleCaseSentence(tokens.length === 1 ? tokens[0] ?? "" : tokens.slice(1).join(" "))
  const existing = phaseName === undefined ? phases.at(-1) : findPhaseFuzzy(phases, phaseName)
  const target = existing ?? { name: phaseName === undefined ? DEFAULT_INIT_PHASE : titleCaseWords(phaseName), tasks: [] }
  if (!existing) phases.push(target)
  target.tasks.push({ content, status: "pending" })
  return { phases, action: `/todo append → ${target.name}`, message: `Appended to ${target.name}: ${content}` }
}

function mark(phases: TodoPhase[], rest: string, op: "done" | "drop"): Edit {
  const status = op === "done" ? "completed" : "abandoned"
  if (!rest) return { phases: apply(phases, { op }), action: `/todo ${op} (all)`, message: `Marked all tasks ${status}.` }
  const task = findTaskFuzzy(phases, rest)
  if (task) {
    const next = apply(phases, { op, task: task.task.content })
    return { phases: next, action: `/todo ${op} ${task.task.content}`, message: `Marked ${status}: ${task.task.content}` }
  }
  const phase = findPhaseFuzzy(phases, rest)
  if (!phase) throw new Error(`No task or phase matched "${rest}".`)
  const next = apply(phases, { op, phase: phase.name })
  return { phases: next, action: `/todo ${op} ${phase.name}`, message: `Marked phase ${phase.name} ${status}.` }
}

function apply(phases: TodoPhase[], op: TodoOpEntry) {
  const { phases: next, errors } = applyOpsToPhases(phases, [op])
  if (errors.length > 0) throw new Error(errors.join("; "))
  return next
}

function userEditReminder(action: string, phases: readonly TodoPhase[], removed: boolean): string {
  const markdown = phases.length === 0 ? "(empty)" : phasesToMarkdown(phases).trimEnd()
  const lines = ["<system-reminder>", `The user manually modified the todo list (${action}).`]
  if (removed) {
    lines.push(
      phases.length === 0
        ? "The user intentionally cleared the todo list. Do NOT recreate or re-populate it unless the user explicitly asks; continue the current request without a todo list."
        : "The user intentionally removed the entries no longer shown below. Do NOT re-add them unless the user explicitly asks.",
    )
  }
  lines.push("Current todo list:", "", markdown, "</system-reminder>")
  return lines.join("\n")
}

/** Tokenizer honoring double-quoted strings and backslash escapes. */
export function tokenizeTodoArgs(input: string): string[] {
  const tokens: string[] = []
  let current = ""
  let inQuote = false
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index] ?? ""
    if (char === "\\" && index + 1 < input.length) {
      current += input[index + 1]
      index += 1
      continue
    }
    if (char === '"') {
      inQuote = !inQuote
      continue
    }
    if (!inQuote && /\s/.test(char)) {
      if (current) tokens.push(current)
      current = ""
      continue
    }
    current += char
  }
  if (current) tokens.push(current)
  return tokens
}

/** Exact name first, then unique prefix, then unique substring (case-insensitive). */
export function findPhaseFuzzy(phases: TodoPhase[], query: string): TodoPhase | undefined {
  const q = query.trim().toLowerCase()
  if (!q) return undefined
  const byName = phases.find((phase) => phase.name.toLowerCase() === q)
  if (byName) return byName
  const prefixMatches = phases.filter((phase) => phase.name.toLowerCase().startsWith(q))
  if (prefixMatches.length === 1) return prefixMatches[0]
  const substringMatches = phases.filter((phase) => phase.name.toLowerCase().includes(q))
  return substringMatches.length === 1 ? substringMatches[0] : undefined
}

/** Exact content first, then unique substring; ambiguity resolved toward open work. */
export function findTaskFuzzy(phases: TodoPhase[], query: string): { task: TodoItem; phase: TodoPhase } | undefined {
  const q = query.trim().toLowerCase()
  if (!q) return undefined
  const all = phases.flatMap((phase) => phase.tasks.map((task) => ({ task, phase })))
  const exact = all.find((hit) => hit.task.content.toLowerCase() === q)
  if (exact) return exact
  const matches = all.filter((hit) => hit.task.content.toLowerCase().includes(q))
  if (matches.length === 1) return matches[0]
  const open = matches.filter((hit) => hit.task.status === "in_progress" || hit.task.status === "pending")
  return open.length === 1 ? open[0] : undefined
}

function titleCaseWords(text: string): string {
  return text.split(/\s+/).filter(Boolean).map((word) => (word[0] ?? "").toUpperCase() + word.slice(1)).join(" ")
}

function titleCaseSentence(text: string): string {
  const trimmed = text.trim()
  return trimmed ? (trimmed[0] ?? "").toUpperCase() + trimmed.slice(1) : trimmed
}
