import { expect, test } from "bun:test"
import { createNotifier } from "../../src/goal/notice.ts"
import { todoRpc } from "../../src/rpc.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"

test("publishes a notice to clients with its session and its kind", async () => {
  // given
  const host = createFakeServerContext()
  const rpc = await host.context.rpc.register(todoRpc, {
    get: async () => ({ phases: [], rev: 0, goal: null, builtinGoalEnabled: false }),
  })
  const notify = createNotifier(rpc, () => {})

  // when
  await notify("s", { variant: "info", title: "/search", message: "1. session a", kind: "search" })

  // then
  expect(host.rpcEmits.map(({ args }) => args)).toEqual([
    ["notice", { sessionID: "s", variant: "info", title: "/search", message: "1. session a", kind: "search" }],
  ])
})
