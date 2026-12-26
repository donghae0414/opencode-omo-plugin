import { OpenCode } from "@opencode/client"
import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client"
import { deepStrictEqual } from "node:assert/strict"
import type { createQaEnv } from "./qa-env.ts"
import { EventReceipt, ScenarioError, TodoUnavailable } from "./e2e-events.ts"

type Env = Awaited<ReturnType<typeof createQaEnv>>
type PluginList = Awaited<ReturnType<OpenCodeClient["plugin"]["list"]>>
type Goal = {
  readonly id: string
  readonly objective: string
  readonly status: "active" | "blocked" | "complete" | "paused"
  readonly reason?: string
}
type Task = {
  readonly content: string
  readonly status: "pending" | "in_progress" | "completed" | "abandoned"
}
type Phase = { readonly name: string; readonly tasks: readonly Task[] }
type Snapshot = {
  readonly rev: number
  readonly phases: readonly Phase[]
  readonly goal: Goal | null
  readonly builtinGoalEnabled: boolean
}

export function check(value: unknown, reason: string): asserts value {
  if (!value) throw new ScenarioError(reason)
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isTask(value: unknown): value is Task {
  return isRecord(value) && typeof value.content === "string" &&
    (value.status === "pending" || value.status === "in_progress" || value.status === "completed" || value.status === "abandoned")
}

function isPhase(value: unknown): value is Phase {
  return isRecord(value) && typeof value.name === "string" && Array.isArray(value.tasks) && value.tasks.every(isTask)
}

function isGoal(value: unknown): value is Goal | null {
  return value === null || isRecord(value) && typeof value.id === "string" && typeof value.objective === "string" &&
    (value.status === "active" || value.status === "blocked" || value.status === "complete" || value.status === "paused") &&
    (value.reason === undefined || typeof value.reason === "string")
}

export function isSnapshot(value: unknown): value is Snapshot {
  return isRecord(value) && typeof value.rev === "number" && typeof value.builtinGoalEnabled === "boolean" &&
    Array.isArray(value.phases) && value.phases.every(isPhase) && isGoal(value.goal)
}

export function openTasks(phases: readonly Phase[]) {
  return phases.flatMap(phase => phase.tasks.filter(task => task.status === "pending" || task.status === "in_progress"))
}

export function expectPhases(actual: readonly Phase[], expected: readonly Phase[]) {
  deepStrictEqual(actual, expected, "todo phases differ")
}

export function tools(messages: readonly SessionMessageInfo[], name: string) {
  return messages.flatMap(message => message.type === "assistant" ?
    message.content.filter(part => part.type === "tool" && part.name === name).flatMap(part =>
      part.type === "tool" ? [part] : []) : [])
}

export class QaHost {
  // Mutable receipt records are kept separately from the SDK responses returned to scenarios.
  readonly observations: Record<string, unknown> = {}
  readonly transcripts: Record<string, readonly SessionMessageInfo[]> = {}
  readonly pluginSources: Record<string, PluginList["data"][number]["source"] | null> = {}
  readonly streams: EventReceipt[] = []
  readonly options: { readonly signal: AbortSignal }
  #stream: EventReceipt | undefined
  client: OpenCodeClient

  constructor(readonly env: Env, signal: AbortSignal) {
    this.options = { signal }
    this.client = this.#connect()
  }

  #connect() {
    return OpenCode.make({
      baseUrl: this.env.url,
      headers: { authorization: `Basic ${Buffer.from(`opencode:${this.env.password}`).toString("base64")}` },
    })
  }

  async events() {
    if (this.#stream) return this.#stream
    const feed = new EventReceipt(this.client, this.options.signal)
    this.#stream = feed
    this.streams.push(feed)
    await feed.wait("server.connected")
    return feed
  }

  async close() {
    await Promise.all(this.streams.map(stream => stream.close()))
  }

  async plugin(directory = this.env.work, id = "opencode-omo-plugin") {
    const feed = await this.events()
    let cursor = feed.events.length
    if (id === "opencode-omo-plugin") this.pluginSources[directory] = null
    for (;;) {
      const { data } = await this.client.plugin.list({ location: { directory } }, this.options)
      this.observations[`inventory:${directory}`] = data.filter(item => item.state.status === "failed")
      const plugin = data.find(item => item.id === id && item.state.status === "active")
      if (plugin) {
        if (id === "opencode-omo-plugin") this.pluginSources[directory] = plugin.source
        return
      }
      // A load failure can lack an ID because the package's entrypoint was never loaded.
      const failure = data.find(item => item.state.status === "failed" && (
        item.id === "opencode-omo-plugin" ||
        (item.source.type === "package" && item.source.target === this.env.pluginTarget) ||
        (item.source.type === "local" && item.source.path === this.env.pluginTarget)
      ))
      if (failure?.state.status === "failed") throw new TodoUnavailable(failure.state.error)
      // Built-ins can publish their own update before any remote package has been resolved.
      const update = await feed.wait("plugin.updated", {
        after: cursor,
        match: event => event.location?.directory === directory,
      })
      cursor = feed.events.indexOf(update) + 1
    }
  }

  async createSession(directory = this.env.work) {
    const result = await this.env.createSession({ directory })
    check(isRecord(result) && isRecord(result.data) && typeof result.data.id === "string", "invalid created session")
    return { sessionID: result.data.id, directory }
  }

  /** 옛 서버 프로세스가 끝난 시각을 돌려준다. `graceful: false`는 서버를 SIGKILL로 죽인다(도중 종료 재현). */
  async restart({ graceful = true, afterStop }: { readonly graceful?: boolean; readonly afterStop?: () => void } = {}): Promise<{ readonly stoppedAt: number }> {
    await this.close()
    this.#stream = undefined
    const stopped = await this.env.restart({ graceful, ...(afterStop ? { afterStop } : {}) })
    this.client = this.#connect()
    return stopped
  }

  async todo({ sessionID, directory }: Session, label: string) {
    const result = await this.client.rpc.call({
      rpcID: "opencode-omo-plugin", method: "get", location: { directory }, input: { sessionID },
    }, this.options)
    const value: unknown = result.output
    check(isSnapshot(value), "invalid todo RPC response")
    this.observations[label] = value
    return value
  }

  async compat({ sessionID, directory }: Session, label: string) {
    const result = await this.client.rpc.call({
      rpcID: "opencode.goal", method: "get", location: { directory }, input: { sessionID },
    }, this.options)
    const value: unknown = result.output
    check(isGoal(value), "invalid compat goal RPC response")
    this.observations[label] = value
    return value
  }

  async agent(agentID: string, label: string, directory = this.env.work) {
    const { data } = await this.client.agent.get({ agentID, location: { directory } }, this.options)
    this.observations[label] = data
    return data
  }

  /** Tool names as the QA tool probe plugin (qa/probe) sees them after every plugin's transform. */
  async toolNames(label: string, directory = this.env.work) {
    const result = await this.client.rpc.call({
      rpcID: "qa-tool-probe", method: "tools", location: { directory }, input: {},
    }, this.options)
    const value: unknown = result.output
    check(isRecord(value) && Array.isArray(value.names) && value.names.every(name => typeof name === "string"),
      "invalid tool probe response")
    const names = value.names as string[]
    this.observations[label] = names
    return names
  }

  /** 프로브가 대상 플러그인의 훅 뒤에서 본 요청이다. 기본값은 주 요청이다. */
  async contexts({ sessionID }: Pick<Session, "sessionID">, label: string, directory = this.env.work, kind = "primary") {
    const result = await this.client.rpc.call({
      rpcID: "qa-tool-probe", method: "contexts", location: { directory }, input: { sessionID, kind },
    }, this.options)
    const value: unknown = result.output
    check(isRecord(value) && Array.isArray(value.requests), "invalid context probe response")
    const requests = value.requests as ProbedRequest[]
    this.observations[label] = requests
    return requests
  }

  /** 프로브 플러그인이 본 도구 훅 입력(`execute.before`, `execute.after`)이다. */
  async toolEvents({ sessionID }: Pick<Session, "sessionID">, label: string, directory = this.env.work) {
    const result = await this.client.rpc.call({
      rpcID: "qa-tool-probe", method: "toolEvents", location: { directory }, input: { sessionID },
    }, this.options)
    const value: unknown = result.output
    check(isRecord(value) && Array.isArray(value.events), "invalid tool event probe response")
    const events = value.events as ProbedToolEvent[]
    this.observations[label] = events
    return events
  }

  async permissions({ sessionID }: Pick<Session, "sessionID">, label: string, directory = this.env.work) {
    const result = await this.client.rpc.call({
      rpcID: "qa-tool-probe", method: "permissions", location: { directory }, input: { sessionID },
    }, this.options)
    const value: unknown = result.output
    check(isRecord(value) && Array.isArray(value.evaluations), "invalid permission probe response")
    const evaluations = value.evaluations as Array<{ readonly action: string; readonly resources: readonly string[]; readonly effect: string }>
    this.observations[label] = evaluations
    return evaluations
  }

  async transcript({ sessionID }: Pick<Session, "sessionID">, label: string) {
    const messages = await this.client.session.context({ sessionID }, this.options)
    this.transcripts[label] = messages
    return messages
  }

  async prompt({ sessionID }: Session, text: string) {
    const prompt = await this.client.session.prompt({ sessionID, text }, this.options)
    await this.idle({ sessionID })
    return prompt
  }

  idle(input: { readonly sessionID: string }) {
    return this.client.experimental.session.wait(input, this.options)
  }

  command({ sessionID }: Session, text: string, name = "goal") {
    return this.client.session.command({ sessionID, name, text }, this.options)
  }
}

export type Session = { readonly sessionID: string; readonly directory: string }
export type ProbedMessage = {
  readonly role: string
  readonly head: string
  readonly tail: string
  readonly length: number
  readonly sha256: string
  readonly results: readonly { readonly name: string; readonly type: string; readonly blocks: readonly string[] }[]
}
export type ProbedToolEvent = {
  readonly hook: "before" | "after"; readonly tool: string; readonly id: string; readonly messageID?: string; readonly codemode: boolean; readonly info: boolean
  readonly input?: unknown; readonly status?: string; readonly content?: unknown; readonly output?: unknown; readonly error?: string
  readonly toolCalls?: unknown; readonly metadataError?: boolean
}
export type ProbedSystemPart = {
  readonly type: string; readonly head: string; readonly tail: string; readonly length: number; readonly sha256: string; readonly instructions: readonly string[]
}
export type ProbedRequest = {
  readonly at: number
  readonly model: string; readonly task?: string; readonly tools: readonly string[]; readonly system: readonly ProbedSystemPart[]; readonly messages: readonly ProbedMessage[]
}
