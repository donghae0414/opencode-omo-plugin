// senpi omo-senpi components/memory/kibitzer/task-runtime.ts(3be31222a0)를 이식했다.
// 바꾼 점: senpi 실행기 대신 내부 세션을 연다. 모델이 다르면 입력을 넣기 전에 그 세션을 닫는다.
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { Error as ToolError } from "@opencode/plugin/promise/tool"
import { appendFile, mkdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { internalSessionMetadata } from "../../internal-session.ts"
import { createLockRecord, parseLockRecord } from "../core/locks/lock-record"
import { isLockOwnerProvenDead } from "../core/locks/stale-owner"
import { loadKibitzerPersona } from "../core/recall/assets/assets"
import type { RunnerOutcome } from "./child-port"
import { KIBITZER_WAKE_MAX_TOTAL_MS } from "./sidecar-contract"
import { textOf, describe, isRecord } from "./sidecar-core"
import { KibitzerReadParams } from "./tools/read"
import { KibitzerGrepParams } from "./tools/grep"
import { KibitzerSessionEntriesParams } from "./tools/session-read"
import { KibitzerMemoryExpansionParams } from "./tools/memory"
import { KibitzerNudgeParams } from "./nudge-tool"
import { steerAnchors } from "./delivery"
import type { KibitzerToolResult } from "./tools"
import type { SenpiModelPort } from "../worker/category"
import { parseAvailableModels } from "../worker/category/registry-models"
import type { ChildHandle } from "./child-port"
import type { ChildModelRegistry, ChildSpec } from "./sidecar-model"

export type CreateChildSession = (spec: ChildSpec) => Promise<{
  readonly model: SenpiModelPort | undefined
  readonly handle: ChildHandle
}>
export interface InProcessRunnerLike {
  start(spec: ChildSpec): Promise<ChildHandle>
}

class ModelRefused extends Error {}

export function findModelReference(registry: ChildModelRegistry, selector: string): SenpiModelPort | undefined {
  if (!parseAvailableModels(registry.getAvailable()).models.includes(selector)) return undefined
  const slash = selector.indexOf("/")
  const provider = selector.slice(0, slash)
  const id = selector.slice(slash + 1)
  const found = registry.find(provider, id)
  if (typeof found !== "object" || !found || !("id" in found) || !("provider" in found)) return undefined
  return found.id === id && found.provider === provider ? { provider, id } : undefined
}

export function isModelUnavailableStart(error: unknown): boolean {
  return error instanceof ModelRefused
}

export function createInProcessJudgeRunner(options: { readonly createSession?: CreateChildSession }): InProcessRunnerLike {
  return {
    async start(spec) {
      if (!spec.model) throw new ModelRefused(`model unavailable: ${spec.selectedModel}`)
      if (!options.createSession) throw new Error("missing kibitzer session factory")
      const child = await options.createSession(spec)
      if (child.model?.provider !== spec.model.provider || child.model.id !== spec.model.id) {
        await child.handle.dispose()
        throw new ModelRefused(`model changed for ${spec.selectedModel}; refusing the substitution`)
      }
      return child.handle
    },
  }
}

export function createTaskRuntimeLoader<T>(importer: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | undefined
  return () => {
    if (loading === undefined) {
      const pending: Promise<T> = importer().catch((error: unknown) => {
        if (loading === pending) loading = undefined
        throw error
      })
      loading = pending
    }
    return loading
  }
}

export const loadKibitzerTaskRuntime = createTaskRuntimeLoader(async () => ({
  createInProcessJudgeRunner, findModelReference, isModelUnavailableStart,
}))
export type KibitzerTaskRuntime = Awaited<ReturnType<typeof loadKibitzerTaskRuntime>>


/** 자식 대화 파일 `child.jsonl`의 크기 상한(바이트). 이 크기를 넘기는 줄은 쓰지 않는다. */
export const KIBITZER_CHILD_TRANSCRIPT_MAX_BYTES = 1_048_576

/** 자식이 새로 만든 assistant 메시지의 내용(글, 추론, 도구 호출과 결과)을 대화 순서대로 감사 기록 항목으로 바꾼다. */
function assistantAuditEntries(content: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(content)) return []
  const entries: Array<Record<string, unknown>> = []
  for (const part of content) {
    if (!isRecord(part)) continue
    if ((part.type === "text" || part.type === "reasoning") && typeof part.text === "string") {
      entries.push({ kind: part.type === "text" ? "assistant" : "reasoning", text: part.text })
    } else if (part.type === "tool" && isRecord(part.state)) {
      const state = part.state
      entries.push({ kind: "tool_call", id: part.id, name: part.name, input: JSON.stringify(state.input ?? null) })
      if (state.status === "completed" || state.status === "error") {
        const error = isRecord(state.error) ? state.error.message : undefined
        const text = textOf(state.content) || (typeof error === "string" ? error : "")
        entries.push({ kind: "tool_result", id: part.id, status: state.status, text })
      }
    }
  }
  return entries
}

export const KIBITZER_AGENT = "memory-kibitzer"
const OWNER = "opencode-omo-plugin.kibitzer-owner"
const schemas = {
  read: KibitzerReadParams,
  grep: KibitzerGrepParams,
  session_entries: KibitzerSessionEntriesParams,
  memory: KibitzerMemoryExpansionParams,
  nudge: KibitzerNudgeParams,
}
const scoped = (name: string) => "omo_kibitzer_" + name
const names = new Set(Object.keys(schemas).map(scoped))

type Placed = { readonly anchor: string | undefined; readonly text: string }

type Host = {
  readonly session: Pick<Plugin.Context["session"], "hook" | "get" | "list" | "create" | "prompt" | "context" | "interrupt" | "wait" | "remove">
  readonly tool: Pick<Plugin.Context["tool"], "transform">
  readonly agent: Pick<Plugin.Context["agent"], "transform">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
}

export async function registerKibitzerRuntime(ctx: Host, directory: string, warn: (error: unknown) => void, now: () => number) {
  const children = new Map<string, ReturnType<typeof resident>>()
  const work = new Set<Promise<void>>()
  function track(task: Promise<unknown>) {
    const done = task.then(() => {}, warn).finally(() => work.delete(done))
    work.add(done)
    return done
  }
  // 감사 파일은 부모 세션마다 하나이고 여러 자식 세대가 같이 쓴다. 크기 확인과 쓰기를 파일마다 한 줄로 세워
  // 상한을 넘기지 않고 줄 순서도 섞이지 않게 한다.
  const audits = new Map<string, Promise<void>>()
  function appendAudit(dir: string, line: string) {
    const file = join(dir, "child.jsonl")
    const next = (audits.get(file) ?? Promise.resolve()).then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const bytes = await stat(file).then((info) => info.size, (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
        return 0
      })
      if (bytes + Buffer.byteLength(line) <= KIBITZER_CHILD_TRANSCRIPT_MAX_BYTES) await appendFile(file, line, { mode: 0o600 })
    })
    const tail = track(next).finally(() => { if (audits.get(file) === tail) audits.delete(file) })
    audits.set(file, tail)
  }
  const persona = loadKibitzerPersona()
  await ctx.agent.transform((editor) => {
    editor.update(KIBITZER_AGENT, (agent) => {
      agent.mode = "subagent"
      agent.hidden = true
      agent.description = "Checks relevant memories for the current task."
      agent.system = persona
      agent.permissions = [
        { action: "*", resource: "*", effect: "deny" },
        ...[...names].map((action) => ({ action, resource: "*", effect: "allow" as const })),
      ]
    })
  })
  await ctx.permission.hook("evaluate", (event) => {
    if (event.agent !== KIBITZER_AGENT && !names.has(event.action)) return
    if (event.agent === KIBITZER_AGENT && names.has(event.action) && children.get(event.sessionID)?.active()) return
    event.effect = "deny"
    event.message = "The memory kibitzer can only use its own tools during a wake."
  })
  // 첫 자식을 만들 때 한 번만 등록한다. 기동 때 사용자 도구 목록에 넣지 않는다.
  let registration: Promise<unknown> | undefined
  const registerTools = () => ctx.tool.transform((editor) => {
    for (const [name, input] of Object.entries(schemas)) {
      editor.add({
        name: scoped(name), description: "Private memory kibitzer tool: " + name, input: input as never,
        options: { codemode: false },
        async execute(args, call) {
          const child = children.get(call.sessionID)
          if (!child?.active() || call.agent !== KIBITZER_AGENT) throw new ToolError({ message: "No active kibitzer wake" })
          const result = await child.execute(name, call.id, args, call.signal)
          const content = textOf(result.content)
          if (result.isError) throw new ToolError({ message: content })
          return { content }
        },
      })
    }
  })
  await ctx.session.hook("context", (event) => {
    const child = children.get(event.sessionID)
    if (child?.active()) return child.prepare(event)
    if (event.agent === KIBITZER_AGENT) {
      event.tools = {}
      event.system.splice(0, event.system.length, { type: "text", text: persona })
      return
    }
    for (const name of names) delete event.tools[name]
  })

  // 시작 시각까지 기록한 소유자 확인 규칙을 잠금 파일과 공유한다. 다른 서버에서 대기 중인 자식은 지우지 않는다.
  async function sweep(info: Awaited<ReturnType<Host["session"]["list"]>>["data"][number]) {
    const mark = internalSessionMetadata(KIBITZER_AGENT)
    if (!Object.entries(mark).every(([key, value]) => info.metadata?.[key] === value)) return
    const owner = parseLockRecord(String(info.metadata?.[OWNER]))
    const stale = owner ? await isLockOwnerProvenDead(owner) : info.time.updated < now() - KIBITZER_WAKE_MAX_TOTAL_MS
    if (stale && !children.has(info.id)) await ctx.session.remove({ sessionID: info.id }).catch(warn)
  }

  function resident(sessionID: string, spec: ChildSpec) {
    let listener: ((event: unknown) => void) | undefined
    let prompt = spec.prompt
    let promptKind = "seed"
    let active = false
    let disposed = false
    let aborted = false
    let last: string | undefined
    let lastAssistant: string | undefined
    let steers: string[] = []
    let submitted: string[] = []
    // senpi는 소비한 steer를 자식 세션 기록에 남긴다(agent-session.ts:5121-5132). 여기서는 steer가 opencode 기록에 없으므로
    // 넣은 위치(기준 메시지 ID)와 함께 둔다. 소비를 확인한 steer(`kept`)는 이 자식의 뒤 요청마다 같은 위치에 한 번 넣는다.
    // 이번 실행에서 아직 확인하지 못한 steer(`provisional`)는 실행이 끝나면 버린다. sidecar가 그 봉투를 follow-up으로 다시 보낸다.
    let kept: Placed[] = []
    let provisional: Placed[] = []
    // assistant 차례 뒤에 들어간 steer의 감사 줄이다. 그 assistant 줄을 쓴 뒤에 쓴다.
    let unaudited: Placed[] = []
    const calls = new Set<string>()
    // omo처럼 자식 대화 전체(입력, assistant 차례, 도구 호출과 결과)를 비공개 sidecar 디렉터리의 child.jsonl에
    // 가리거나 자르지 않고 쓴다. 보존은 상위 디렉터리를 정리하는 observe 보존 규칙이 맡는다.
    const record = (kind: string, fields: Record<string, unknown> = {}) =>
      appendAudit(spec.sessionDir, JSON.stringify({ at: now(), kind, ...fields }) + "\n")
    const recordSteers = (anchor: string | undefined) => {
      const due = unaudited.filter((placed) => anchor === undefined || placed.anchor === anchor)
      unaudited = unaudited.filter((placed) => !due.includes(placed))
      for (const placed of due) record("input", { source: "steer", text: placed.text })
    }
    const consumed = () => {
      for (const content of submitted) listener?.({ type: "message_end", message: { role: "user", content } })
      for (const placed of provisional) listener?.({ type: "message_end", message: { role: "user", content: placed.text } })
      submitted = []
      kept.push(...provisional)
      provisional = []
    }
    function prepare(event: SessionContext) {
      const definitions = event.tools
      event.tools = {}
      event.system.splice(0, event.system.length, { type: "text", text: spec.systemPrompt })
      if (event.agent !== KIBITZER_AGENT || event.model.providerID + "/" + event.model.id !== spec.selectedModel) {
        void handle.abort().catch(warn)
        throw new Error("kibitzer request route changed")
      }
      // 정의 객체 자체를 옮겨야 opencode가 실행 이름을 복원한다(model-request.ts:454-491).
      for (const tool of spec.memberScopedTools) {
        const def = definitions[scoped(tool.name)]
        if (!def) continue
        def.description = tool.description
        def.input = tool.parameters as typeof def.input
        event.tools[tool.name] = def
      }
      if (prompt) {
        submitted.push(prompt)
        prompt = ""
      }
      // steer로 새 실행을 만들지 않는다. 이 경계를 놓친 봉투만 settle에서 followUp으로 보낸다.
      const anchors = steerAnchors(event.messages)
      const last = [...anchors.keys()].at(-1)
      // 기준이 이번 실행의 assistant이면 그 차례의 감사 줄 뒤에 쓴다. 사용자 입력이면 지금 쓴다.
      const afterAssistant = event.messages.some((message) => message.id === last && message.role === "assistant")
      for (const text of steers) {
        const placed = { anchor: last, text }
        provisional.push(placed)
        if (afterAssistant) unaudited.push(placed)
        else record("input", { source: "steer", text })
      }
      steers = []
      // 기준 메시지가 요청 문맥에서 사라진(자식 세션 압축) steer는 senpi에서도 그 기록과 함께 압축된다. 다시 넣지 않는다.
      kept = kept.filter((placed) => placed.anchor === undefined || anchors.has(placed.anchor))
      const placedAt = new Map<SessionContext["messages"][number], string[]>()
      for (const placed of [...kept, ...provisional]) {
        const message = placed.anchor === undefined ? event.messages.at(-1) : anchors.get(placed.anchor)
        if (message === undefined) continue
        placedAt.set(message, [...placedAt.get(message) ?? [], placed.text])
      }
      for (let index = 0; index < event.messages.length; index++) {
        for (const text of placedAt.get(event.messages[index]!) ?? []) event.messages.splice(++index, 0, { role: "user", content: [{ type: "text", text }] })
      }
    }
    async function execute(name: string, id: string, args: unknown, signal: AbortSignal): Promise<KibitzerToolResult> {
      const tool = spec.memberScopedTools.find((entry) => entry.name === name)
      if (!tool || calls.has(id) || aborted || disposed) throw new ToolError({ message: "Unknown or repeated kibitzer tool call" })
      calls.add(id)
      consumed()
      listener?.({ type: "tool_execution_start" })
      let terminate = false
      try {
        // 공용 등록 스키마는 확장 필드도 허용한다. 이 세션에서 끈 필드는 받지 않는다.
        if (typeof args === "object" && args && Object.keys(args).some((key) => !Object.hasOwn(tool.parameters.properties as object, key)))
          throw new ToolError({ message: "Unexpected kibitzer tool argument" })
        const result = await tool.execute(id, args as never, signal)
        terminate = result.terminate === true
        return result
      } finally {
        listener?.({ type: "tool_execution_end", terminate })
      }
    }
    async function run(): Promise<RunnerOutcome> {
      active = true
      aborted = false
      last = undefined
      steers = []
      submitted = []
      provisional = []
      unaudited = []
      calls.clear()
      record("start")
      record("input", { source: promptKind, text: prompt })
      try {
        await ctx.session.prompt({ sessionID, text: prompt })
        if (aborted) await ctx.session.interrupt({ sessionID })
        await ctx.session.wait({ sessionID })
        const info = await ctx.session.get({ sessionID })
        const messages = await ctx.session.context({ sessionID })
        const start = messages.findIndex((m) => m.id === lastAssistant)
        for (const message of messages.slice(start + 1)) {
          if (message.type !== "assistant") continue
          lastAssistant = message.id
          last = textOf(message.content)
          for (const { kind, ...fields } of assistantAuditEntries(message.content)) record(String(kind), fields)
          recordSteers(message.id)
          const tokens = message.tokens
          const usage = tokens && { input: tokens.input, output: tokens.output, cacheRead: tokens.cache.read, cacheWrite: tokens.cache.write }
          listener?.({ type: "message_end", message: { role: "assistant", provider: message.model.providerID, model: message.model.id, usage } })
        }
        recordSteers(undefined)
        record("end", { outcome: info.outcome })
        if (aborted || info.outcome === "interrupted") return { status: "cancelled" }
        if (info.outcome !== "succeeded") return { status: "error", failure: { message: "kibitzer execution failed" } }
        consumed()
        return { status: "completed", finalResponse: last ?? "", model: spec.selectedModel }
      } catch (error) {
        return { status: "error", failure: { message: describe(error) } }
      } finally {
        active = false
      }
    }
    const handle: ChildHandle = {
      sessionId: sessionID,
      async steer(text) { if (active) steers.push(text) },
      async followUp(text) { prompt = text; promptKind = "follow_up" },
      async abort() {
        aborted = true
        if (active) await ctx.session.interrupt({ sessionID })
      },
      subscribe(callback) { listener = callback; return () => { listener = undefined } },
      waitForIdle: run,
      lastAssistantText: () => last,
      dispose() {
        disposed = true
        return track(ctx.session.remove({ sessionID }).finally(() => children.delete(sessionID)))
      },
    }
    return { handle, prepare, execute, active: () => active && !disposed && !aborted }
  }

  const createSession: CreateChildSession = async (spec) => {
    if (!spec.model) throw new ModelRefused(spec.selectedModel)
    await (registration ??= registerTools().catch((error) => { registration = undefined; throw error }))
    const child = await ctx.session.create({
      agent: KIBITZER_AGENT, title: "memory kibitzer", location: { directory },
      model: { providerID: spec.model.provider, id: spec.model.id, ...(spec.thinkingLevel ? { variant: spec.thinkingLevel } : {}) },
      metadata: { ...internalSessionMetadata(KIBITZER_AGENT), [OWNER]: JSON.stringify(await createLockRecord(KIBITZER_AGENT)) },
    })
    const run = resident(child.id, spec)
    children.set(child.id, run)
    return { handle: run.handle, model: child.model && { provider: child.model.providerID, id: child.model.id } }
  }
  return {
    createSession, sweep,
    isKibitzer: (id: string) => children.has(id),
    async settled() { while (work.size) await Promise.allSettled([...work]) },
  }
}
