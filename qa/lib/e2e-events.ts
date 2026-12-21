import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client"

export class ScenarioError extends Error {}
export class TodoUnavailable extends ScenarioError {
  constructor(readonly loadError: string) { super("todo tool not registered") }
}

export class EventReceipt {
  // Mutable recording buffer, indexed by cursors taken immediately before actions.
  readonly events: OpenCodeEvent[] = []
  readonly #close = new AbortController()
  readonly #pump: Promise<void>
  #next = Promise.withResolvers<void>()
  #ended: Error | undefined

  constructor(client: OpenCodeClient, signal: AbortSignal) {
    const subscription = AbortSignal.any([signal, this.#close.signal])
    this.#pump = (async () => {
      try {
        for await (const event of client.event.subscribe({
          types: [
            "plugin.updated", "session.created", "session.deleted", "session.inbox.enqueued", "session.inbox.delivered", "session.inbox.cancelled", "session.step.started", "session.step.ended",
            "session.execution.started", "session.execution.succeeded", "session.execution.failed",
            "session.execution.interrupted", "session.revert.staged", "session.revert.committed",
            "session.compaction.started", "session.compaction.ended", "session.compaction.failed",
            "rpc.opencode-omo-plugin.changed", "rpc.opencode-omo-plugin.notice", "rpc.opencode.goal.changed",
            "rpc.opencode-omo-plugin-workflow.changed", "rpc.opencode-omo-plugin-task.changed", "rpc.opencode-omo-plugin-ulw-loop.changed",
            "form.created", "command.updated",
          ],
          signal: subscription,
        })) {
          this.events.push(event)
          const wake = this.#next.resolve
          this.#next = Promise.withResolvers()
          wake()
        }
        this.#ended = new ScenarioError(signal.aborted ? "scenario deadline exceeded" : "OpenCode event stream ended")
      } catch (error) {
        this.#ended = signal.aborted ? new ScenarioError("scenario deadline exceeded") :
          error instanceof Error ? error : new ScenarioError("OpenCode event stream failed")
      } finally {
        this.#next.resolve()
      }
    })()
  }

  /** `type`(하나 또는 여럿) 중 하나의 사건을 기다린다. */
  async wait<Type extends OpenCodeEvent["type"]>(type: Type | readonly Type[], options: {
    readonly after?: number
    readonly match?: (event: OpenCodeEvent) => boolean
  } = {}): Promise<OpenCodeEvent> {
    const types: readonly string[] = typeof type === "string" ? [type] : type
    let cursor = options.after ?? 0
    for (;;) {
      while (cursor < this.events.length) {
        const event = this.events[cursor++]
        if (event !== undefined && types.includes(event.type) && (!options.match || options.match(event))) return event
      }
      if (this.#ended) throw this.#ended
      await this.#next.promise
    }
  }

  async close() {
    this.#close.abort()
    await this.#pump
  }
}

export function sessionEvent(sessionID: string) {
  return (event: OpenCodeEvent): boolean => {
    const data: unknown = event.data
    return typeof data === "object" && data !== null && "sessionID" in data && data.sessionID === sessionID
  }
}
