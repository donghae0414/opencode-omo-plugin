import { AsyncLocalStorage } from "node:async_hooks"
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Plugin } from "@opencode/plugin"
import { ulwLoopRpc } from "../../src/rpc.ts"
import plugin from "../../src/server.ts"

// QA 전용 플러그인이다(E207~E209). 실제 플러그인(`src/server.ts`)을 그대로 켠다. 다른 점은 하나이다. ulw-loop 계속 진행의 idle 처리기
// 안에서 부르는 첫 `ctx.session.get`을 QA 게이트가 열릴 때까지 멈춘다. 그러면 처리기의 `await` 사이에 사용자 입력이나 중단이 오는
// 경합을 실제 opencode serve에서 정해진 순서로 만든다. omo 테스트(`index.test.ts`)는 같은 창을 `readStatus`를 멈추어 만든다. 이
// 플러그인의 엔진 status 읽기는 동기이므로 처리기의 첫 `await`(세션 읽기)에서 멈춘다.
//
// 게이트는 세션 디렉터리의 파일이다. QA가 `GATE_ARMED`를 만들면 다음 ulw-loop idle 처리기가 `GATE_ENTERED`를 쓰고, QA가
// `GATE_ARMED`를 지울 때까지 기다린다. ulw-loop 처리기는 `ulwLoopRpc`를 등록한 바로 뒤에 등록하는 idle 처리기이다
// (`src/ulw-loop/continuation.ts`). 다른 idle 처리기(ulw-execute, goal)는 멈추지 않는다.
export const GATE_ARMED = ".qa-idle-gate-armed"
export const GATE_ENTERED = ".qa-idle-gate-entered"
const GATE_DEADLINE_MS = 120_000

const inUlwLoopIdle = new AsyncLocalStorage<{ gated: boolean }>()

type Context = Parameters<typeof plugin.setup>[0]
type Handler = (...args: unknown[]) => unknown

function gated(ctx: Context): Context {
  let lastRpc: string | undefined
  const session = new Proxy(ctx.session, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      if (key === "get") {
        return async (input: Parameters<typeof target.get>[0]) => {
          const info = await target.get(input)
          const scope = inUlwLoopIdle.getStore()
          if (scope === undefined || scope.gated) return info
          scope.gated = true
          const directory = info.location.directory
          if (!existsSync(join(directory, GATE_ARMED))) return info
          writeFileSync(join(directory, GATE_ENTERED), `${input.sessionID}\n`)
          const deadline = Date.now() + GATE_DEADLINE_MS
          while (existsSync(join(directory, GATE_ARMED)) && Date.now() < deadline) await delay(25)
          return info
        }
      }
      if (key === "hook") {
        return (name: string, handler: Handler, ...rest: unknown[]) => {
          const wrapped: Handler = name === "experimental.idle" && lastRpc === ulwLoopRpc.id
            ? (...args) => inUlwLoopIdle.run({ gated: false }, () => handler(...args))
            : handler
          return (value as Handler).call(target, name, wrapped, ...rest)
        }
      }
      return typeof value === "function" ? (value as Handler).bind(target) : value
    },
  })
  const rpc = new Proxy(ctx.rpc, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      if (key === "register") {
        return (definition: { readonly id: string }, ...rest: unknown[]) => {
          lastRpc = definition.id
          return (value as Handler).call(target, definition, ...rest)
        }
      }
      return typeof value === "function" ? (value as Handler).bind(target) : value
    },
  })
  return new Proxy(ctx, {
    get(target, key, receiver) {
      if (key === "session") return session
      if (key === "rpc") return rpc
      return Reflect.get(target, key, receiver)
    },
  })
}

export default Plugin.define({
  id: plugin.id,
  setup: (ctx) => plugin.setup(gated(ctx)),
})
