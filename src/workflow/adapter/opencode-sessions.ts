import type { Plugin } from "@opencode/plugin"
import { safeHook, type Warn } from "../../hooks"
import type { WorkflowSessionPort } from "./types"

type Context = Pick<Plugin.Context, "event"> & {
  readonly session: Pick<Plugin.Context["session"], "create" | "prompt" | "interrupt" | "wait" | "get" | "context">
}

export function createWorkflowSessionPort(ctx: Context, warn: Warn): WorkflowSessionPort {
  return {
    create: (input) => ctx.session.create(input),
    async prompt(input) { await ctx.session.prompt(input) },
    async interrupt(sessionID) { return (await ctx.session.interrupt({ sessionID })).interrupted },
    wait: (sessionID) => ctx.session.wait({ sessionID }),
    async get(sessionID) {
      try {
        return await ctx.session.get({ sessionID })
      } catch (error) {
        if (error instanceof Error && "_tag" in error && error._tag === "Session.NotFoundError") return undefined
        throw error
      }
    },
    async lastAssistantText(sessionID) {
      // `context`는 요청에 들어가는 순서이다. HTTP `/message`의 최신순과 다르다.
      const messages = await ctx.session.context({ sessionID })
      return messages.findLast((message) => message.type === "assistant")?.content
        .flatMap((part) => part.type === "text" ? [part.text] : []).join("\n")
    },
    subscribe(listener) {
      const controller = new AbortController()
      const events = ctx.event.subscribe({ signal: controller.signal, types: [
        "session.execution.started", "session.execution.succeeded", "session.execution.failed",
        "session.execution.interrupted", "session.deleted",
      ] })
      void safeHook(warn, async () => {
        for await (const { type, data } of events) {
          if (controller.signal.aborted) break
          listener({ type, sessionID: data.sessionID })
        }
      })()
      return () => controller.abort()
    },
  }
}
