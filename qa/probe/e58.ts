import type { SessionContext } from "@opencode/plugin/promise/session"

function gate() {
  const opened = Promise.withResolvers<void>()
  return {
    seen: false,
    open: opened.resolve,
    async hold() {
      this.seen = true
      await Promise.race([opened.promise, Bun.sleep(60_000)])
    },
  }
}

// E58과 E59는 이 문을 설정한다. 모델과 실제 nudge 도구는 교체하지 않는다.
export function setupE58() {
  let fixture: {
    sessionID: string; path: string; hint: string; child: ReturnType<typeof gate>; tool?: ReturnType<typeof gate>
  } | undefined
  return {
    control({ action, sessionID, path, hint }: { action: string; sessionID?: string; path?: string; hint?: string }) {
      if ((action === "arm-idle" || action === "arm-tool") && sessionID && path && hint) {
        fixture = { sessionID, path, hint, child: gate(), ...(action === "arm-tool" ? { tool: gate() } : {}) }
      } else if (action === "child") {
        fixture?.child.open()
      } else if (action === "tool") {
        fixture?.tool?.open()
      }
      return { childHeld: fixture?.child.seen ?? false, toolHeld: fixture?.tool?.seen ?? false }
    },
    async child(event: SessionContext) {
      const active = fixture
      if (!active || active.child.seen || event.agent !== "memory-kibitzer") return
      event.system.push({
        type: "text",
        text: `QA fixture: call nudge once with path ${JSON.stringify(active.path)} and hint ${JSON.stringify(active.hint)}. ` +
          "Then end the turn without any more tools. Do not call any other tool.",
      })
      await active.child.hold()
    },
    async tool(event: { readonly sessionID: string; readonly tool: string }) {
      const active = fixture
      if (event.sessionID === active?.sessionID && event.tool === "read" && !active.tool?.seen) await active.tool?.hold()
    },
  }
}
