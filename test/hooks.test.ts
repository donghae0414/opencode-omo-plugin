import { describe, expect, it } from "bun:test"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { skipSessionHooks } from "../src/hooks.ts"
import { createFakeServerContext, type SessionHookInput } from "./helpers/fake-context.ts"

describe("skipSessionHooks", () => {
  it("runs no session or tool hook for a skipped session and every hook for other sessions", async () => {
    // given
    const host = createFakeServerContext()
    const ctx = skipSessionHooks(host.context, (sessionID) => sessionID === "extraction")
    const ran: string[] = []
    await ctx.session.hook("context", (event) => void ran.push(`context:${event.sessionID}`))
    await ctx.tool.hook("execute.after", (event) => void ran.push(`tool:${event.sessionID}`))

    // when
    for (const sessionID of ["extraction", "user"]) {
      await host.fire("context", { sessionID, system: [], messages: [], tools: {} } as unknown as SessionHookInput<"context">)
      await host.fireTool("execute.after", { sessionID, tool: "read", status: "completed", result: {} } as unknown as ToolHooks["execute.after"])
    }

    // then
    expect(ran).toEqual(["context:user", "tool:user"])
  })
})
