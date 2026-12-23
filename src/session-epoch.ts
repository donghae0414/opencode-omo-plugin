// omo dev `317a82c6de`(`packages/omo-senpi/src/components/ulw-loop/index.ts`의 `epoch`, 이유 `stale-epoch`)의 세대 검사이다.
// ulw-loop 계속 진행과 ulw-execute 계속 진행이 같이 쓴다. idle 처리기는 `await` 사이에 사용자 입력이나 중단이 올 수 있다. 처리기를
// 시작할 때 세대를 잡고, 넣기 전에 세대가 바뀌었는지 본다. 바뀌었으면 그 판단은 낡았다.
// 세대를 올리는 때(omo와 비교):
// - 사용자 프롬프트(opencode `prompt` 훅). omo `input` 이벤트의 `state.epoch += 1`이다.
// - 실행 중단(`session.execution.interrupted`). omo는 `aborted: true`인 `agent_end`에서 올린다. opencode는 중단 뒤에 idle 훅을 부르지
//   않지만, 이미 돌던 idle 처리기는 계속 돈다. `session.synthetic`은 세션을 깨우므로 늦은 계속 진행은 중단 뒤에 새 턴을 연다.
// - omo `session_before_switch`·`session_shutdown`은 opencode 서버에 없다. 지운 세션(`session.deleted`)의 기록은 지운다.
// 상태 저장(AGENTS.md 규칙 3): omo는 세대를 메모리에 둔다. 여기서도 세션별 메모리 Map이다.
import type { Plugin } from "@opencode/plugin"
import { safeHook, type Warn } from "./hooks.ts"

type Context = Pick<Plugin.Context, "event"> & {
  readonly session: Pick<Plugin.Context["session"], "hook">
}

export async function registerSessionEpochs(ctx: Context, warn: Warn) {
  const epochs = new Map<string, number>()
  const current = (sessionID: string) => epochs.get(sessionID) ?? 0
  const advance = (sessionID: string) => {
    epochs.set(sessionID, current(sessionID) + 1)
  }

  await ctx.session.hook("prompt", safeHook(warn, ({ sessionID }) => advance(sessionID)))
  const events = ctx.event.subscribe({ types: ["session.execution.interrupted", "session.deleted"] })
  void safeHook(warn, async () => {
    for await (const event of events) {
      if (event.type === "session.deleted") epochs.delete(event.data.sessionID)
      else advance(event.data.sessionID)
    }
  })()

  return {
    /** 이 세션의 지금 세대를 잡는다. 돌려준 함수는 그 뒤에 세대가 바뀌었으면 참이다. */
    begin(sessionID: string) {
      const epoch = current(sessionID)
      return () => current(sessionID) !== epoch
    },
  }
}
