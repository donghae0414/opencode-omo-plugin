import { Plugin, Rpc } from "@opencode/plugin"

// QA-only plugin: the server API has no tool list and no view of a model request, so this reports the registered tool
// names and, per session, the messages of each primary request after every plugin's context hook, over RPC.
export const toolProbeRpc = Rpc.define({
  id: "qa-tool-probe",
  methods: {
    tools: {
      input: { type: "object" },
      output: { type: "object", required: ["names"], properties: { names: { type: "array", items: { type: "string" } } } },
    },
    contexts: {
      input: { type: "object", required: ["sessionID"], properties: { sessionID: { type: "string" } } },
      output: { type: "object", required: ["requests"], properties: { requests: { type: "array", items: { type: "object" } } } },
    },
  },
  events: {},
} as const)

type Seen = { readonly role: string; readonly head: string; readonly length: number }

export default Plugin.define({
  id: toolProbeRpc.id,
  async setup(ctx) {
    const requests = new Map<string, Array<{ readonly model: string; readonly messages: readonly Seen[] }>>()
    // 이 플러그인은 검사 대상 플러그인 뒤에 로드한다. 그래서 이 훅은 대상 플러그인이 바꾼 요청을 본다.
    // 기록이 작도록 각 메시지의 앞부분과 길이만 남긴다.
    await ctx.session.hook("context", (event) => {
      const messages = event.messages.map((message) => {
        const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
        return { role: message.role, head: text.slice(0, 80), length: text.length }
      })
      requests.set(event.sessionID, [...requests.get(event.sessionID) ?? [], { model: event.model.id, messages }])
    })
    await ctx.rpc.register(toolProbeRpc, {
      async tools() {
        return { names: (await ctx.tool.list()).map((tool) => tool.id) }
      },
      async contexts(input) {
        const { sessionID } = input as { readonly sessionID: string }
        return { requests: requests.get(sessionID) ?? [] }
      },
    })
  },
})
