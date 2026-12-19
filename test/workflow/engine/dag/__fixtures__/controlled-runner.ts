// omo packages/senpi-task/src/dag/__fixtures__/controlled-runner.ts (oh-my-openagent 26b30fd7af)의 제어 방식을 세션 포트에 맞췄다.
// 세션 동작은 qa/workflow-observe.ts의 실제 opencode serve 관찰 목록(workflow/opencode-session-observed.md)을 따른다.
import type { WorkflowSessionEvent, WorkflowSessionInfo, WorkflowSessionPort } from "../../../../../src/workflow/adapter/types"

export type ScriptedOutcome =
  | { readonly status: "completed"; readonly finalResponse: string }
  | {
      readonly status: "error"
      readonly killed: boolean
      readonly failure: { readonly kind: "child-prompt-failed" | "child-unresponsive"; readonly message: string }
    }

export function completed(name: string): ScriptedOutcome {
  return { status: "completed", finalResponse: `output:${name}` }
}

export function failed(name: string): ScriptedOutcome {
  return {
    status: "error",
    killed: false,
    failure: { kind: "child-prompt-failed", message: `failure:${name}` },
  }
}

export function infrastructureFailed(name: string): ScriptedOutcome {
  return {
    status: "error",
    killed: false,
    failure: { kind: "child-unresponsive", message: `unresponsive:${name}` },
  }
}

type Creation = Parameters<WorkflowSessionPort["create"]>[0]
type Prompt = Parameters<WorkflowSessionPort["prompt"]>[0]

class ControlledSession {
  readonly stops = { aborted: 0 }
  readonly steered: string[] = []
  readonly prompts: Prompt[] = []
  info: WorkflowSessionInfo
  text?: string
  idle?: PromiseWithResolvers<void>
  stopGate?: { readonly reached: PromiseWithResolvers<void>; readonly released: PromiseWithResolvers<void> }
  stop = Promise.withResolvers<"aborted">()

  constructor(readonly id: string, readonly creation: Creation, readonly emit: (event: WorkflowSessionEvent) => void) {
    this.info = { id, metadata: creation.metadata, time: {}, ...(creation.parentID === undefined ? {} : { parentID: creation.parentID }) }
  }

  async selfResume() { this.begin() }

  begin() {
    if (this.idle) return
    this.idle = Promise.withResolvers<void>()
    this.info = { ...this.info, outcome: undefined, time: { busy: (this.info.time.idle ?? 0) + 1 } }
    this.emit({ type: "session.execution.started", sessionID: this.id })
  }

  settle(value: ScriptedOutcome | { readonly status: "interrupted" }) {
    if (!this.idle) throw new Error("Session is idle: " + this.id)
    const outcome = value.status === "completed" ? "succeeded" : value.status === "error" ? "failed" : "interrupted"
    this.text = value.status === "completed" ? value.finalResponse : undefined
    this.info = { ...this.info, outcome, time: { ...this.info.time, idle: (this.info.time.busy ?? 0) + 1 } }
    this.emit({ type: `session.execution.${outcome}`, sessionID: this.id })
    this.idle.resolve()
    this.idle = undefined
  }

  holdStops() {
    const reached = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    this.stopGate = { reached, released }
    return { reached: reached.promise, release: released.resolve }
  }

  nextStop() { return this.stop.promise }

  async interrupt() {
    if (!this.idle) return false
    this.stops.aborted++
    const gate = this.stopGate
    this.stopGate = undefined
    if (gate) {
      gate.reached.resolve()
      await gate.released.promise
    }
    if (this.idle) this.settle({ status: "interrupted" })
    this.stop.resolve("aborted")
    this.stop = Promise.withResolvers<"aborted">()
    return true
  }
}

export class ControlledRunner implements WorkflowSessionPort {
  readonly sessions = new Map<string, ControlledSession>()
  readonly handles = new Map<string, ControlledSession>()
  readonly startedSpecs: { taskId: string; prompt: string; model?: string; agentType?: string }[] = []
  readonly listeners = new Set<(event: WorkflowSessionEvent) => void>()
  readonly startWaiters = new Map<() => void, number>()
  readonly byName = new Map<string, ControlledSession>()
  onInfrastructureFailure?: (id: string) => void
  onStart?: (session: ControlledSession, prompt: string) => void

  constructor(readonly onSettle?: () => void) {}

  subscribe(listener: (event: WorkflowSessionEvent) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit = (event: WorkflowSessionEvent) => {
    for (const listener of [...this.listeners]) listener(event)
  }

  async create(input: Creation) {
    const id = "child-" + input.metadata.taskId
    const session = new ControlledSession(id, input, this.emit)
    this.sessions.set(id, session)
    this.handles.set(input.metadata.taskId, session)
    return { id }
  }

  async prompt(input: Prompt) {
    const session = this.sessions.get(input.sessionID)
    if (!session) throw new Error("404")
    const first = session.prompts.length === 0
    session.prompts.push(input)
    if (session.idle) session.steered.push(input.text)
    session.begin()
    if (first) {
      const { metadata, model, agent } = session.creation
      this.byName.set(input.text.replace(/^do /, ""), session)
      this.startedSpecs.push({ taskId: metadata.taskId, prompt: input.text, model: model && model.providerID + "/" + model.id, agentType: agent === "default" ? undefined : agent })
      for (const [notify, count] of this.startWaiters) {
        if (this.startedSpecs.length >= count) { this.startWaiters.delete(notify); notify() }
      }
    }
    this.onStart?.(session, input.text)
  }

  whenStarted(count: number): Promise<void> {
    if (this.startedSpecs.length >= count) return Promise.resolve()
    return new Promise((resolve) => this.startWaiters.set(resolve, count))
  }

  child(name: string) {
    const session = this.byName.get(name)
    if (!session) throw new Error("missing controlled child " + name)
    return session
  }

  settle(name: string, outcome: ScriptedOutcome) {
    if (outcome.status === "error" && outcome.failure.kind === "child-unresponsive") {
      this.onInfrastructureFailure?.(this.child(name).creation.metadata.taskId)
    }
    this.onSettle?.()
    this.child(name).settle(outcome)
  }

  async selfResume(name: string) { this.child(name).begin() }
  onInterrupt?: (taskId: string) => Promise<void>
  ownInterrupt: (sessionID: string) => boolean = () => false
  async interrupt(id: string) {
    const session = this.sessions.get(id)
    if (!session) return false
    const interrupted = await session.interrupt()
    if (interrupted) await this.onInterrupt?.(session.creation.metadata.taskId)
    return interrupted
  }
  async wait(id: string) { await this.sessions.get(id)?.idle?.promise }
  async get(id: string) { return this.sessions.get(id)?.info }
  async lastAssistantText(id: string) { return this.sessions.get(id)?.text }

  remove(id: string) {
    this.sessions.delete(id)
    this.emit({ type: "session.deleted", sessionID: id })
  }

  restart() {
    for (const session of this.sessions.values()) session.idle = undefined
    this.listeners.clear()
  }
}

export class ImmediateRunner extends ControlledRunner {
  override onStart = (session: ControlledSession, prompt: string) => session.settle(completed(prompt.replace(/^do /, "")))
}
