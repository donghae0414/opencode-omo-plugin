import { Plugin, Rpc } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"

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

type Result = { readonly name: string; readonly type: string; readonly blocks: readonly string[] }
type Seen = {
  readonly role: string; readonly head: string; readonly tail: string; readonly length: number; readonly results: readonly Result[]
}

type ResultValue = Extract<SessionContext["messages"][number]["content"][number], { readonly type: "tool-result" }>["result"]

function blocks(result: ResultValue) {
  if (result.type === "text" && typeof result.value === "string") return [result.value.slice(-2000)]
  if (result.type === "content") return result.value.map((block) => (block.type === "text" ? block.text.slice(-2000) : `[${block.type}]`))
  return []
}

export default Plugin.define({
  id: toolProbeRpc.id,
  async setup(ctx) {
    const requests = new Map<string, Array<{ readonly model: string; readonly subagent?: string; readonly messages: readonly Seen[] }>>()
    // 이 플러그인은 검사 대상 플러그인 뒤에 로드한다. 그래서 이 훅은 대상 플러그인이 바꾼 요청을 본다.
    // 기록이 작도록 각 메시지의 앞부분, 끝부분, 길이를 남긴다. 도구 결과마다 도구 이름, 결과 형식, 텍스트 블록마다의 끝부분을 남긴다.
    // `subagent` 도구의 설명(서브에이전트 목록 포함)도 남긴다.
    await ctx.session.hook("context", (event) => {
      const messages = event.messages.map((message) => {
        const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
        const results = message.content.flatMap((part) =>
          part.type === "tool-result" ? [{ name: part.name, type: part.result.type, blocks: blocks(part.result) }] : [])
        return { role: message.role, head: text.slice(0, 80), tail: text.slice(-6000), length: text.length, results }
      })
      const subagent = event.tools.subagent?.description
      requests.set(event.sessionID, [...requests.get(event.sessionID) ?? [], { model: event.model.id, ...(subagent ? { subagent } : {}), messages }])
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
