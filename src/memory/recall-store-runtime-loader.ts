// senpi omo-senpi `components/memory/recall-store-runtime-loader.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// The persisted recall terms (store codec, persistence, save gate) are read on the first corpus load, not
// at extension load.
// 바꾼 점(오너 결정 Q11):
// - omo는 따로 빌드한 산출물(`extensions/omo-recall-store.js`)을 읽고, 읽지 못하면 다시 설치하라고 안내한다. 이 플러그인은 같은
//   패키지의 `recall-store-runtime.ts`를 늦게 읽는다. 없어질 산출물이 없으므로 다시 설치 안내도 없다. 실패하면 omo처럼 recall은
//   토큰화로 계속한다(`core/recall/provider.ts`가 `onTermStoreError`로 알리고 저장소 없이 진행).
// - 상수 이름 `RECALL_STORE_RUNTIME_ARTIFACT`를 `RECALL_STORE_RUNTIME_MODULE`로 바꾸었다. 산출물이 아니라 모듈이다.
import type { RecallTermStoreModule } from "./core/recall/provider"

export const RECALL_STORE_RUNTIME_MODULE = "memory/recall-store-runtime.ts"

/** One shared import per process; a failed import is not cached, so the next corpus load retries. */
export function createRecallStoreRuntimeLoader(
  importRuntime: () => Promise<RecallTermStoreModule>,
): () => Promise<RecallTermStoreModule> {
  let pending: Promise<RecallTermStoreModule> | undefined
  return () => {
    pending ??= importRuntime().catch((error: unknown) => {
      pending = undefined
      const cause = error instanceof Error ? error.message : String(error)
      throw new Error(
        `The persisted recall terms are unavailable: ${RECALL_STORE_RUNTIME_MODULE} failed to load: ${cause}. Recall still works by tokenizing.`,
        { cause: error },
      )
    })
    return pending
  }
}

export const loadRecallStoreRuntime = createRecallStoreRuntimeLoader(() => import("./recall-store-runtime"))
