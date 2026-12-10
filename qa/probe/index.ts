import { Plugin, Rpc } from "@opencode/plugin"

// QA-only plugin: the server API has no tool list, so this reports the registered tool names over RPC.
export const toolProbeRpc = Rpc.define({
  id: "qa-tool-probe",
  methods: {
    tools: {
      input: { type: "object" },
      output: { type: "object", required: ["names"], properties: { names: { type: "array", items: { type: "string" } } } },
    },
  },
  events: {},
} as const)

export default Plugin.define({
  id: toolProbeRpc.id,
  async setup(ctx) {
    await ctx.rpc.register(toolProbeRpc, {
      async tools() {
        return { names: (await ctx.tool.list()).map((tool) => tool.id) }
      },
    })
  },
})
