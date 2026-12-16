// senpi omo-senpi `components/memory/recall-store-runtime-loader.test.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 바꾼 점: 따로 빌드한 산출물 이름(`RECALL_STORE_RUNTIME_ARTIFACT`) 대신 같은 패키지의 모듈 이름(`RECALL_STORE_RUNTIME_MODULE`)을 본다.
// 추가: 진짜 늦은 import가 저장소 모듈을 주는지 본다(오너 결정 Q11).
import { describe, expect, it } from "bun:test"

import type { RecallTermStoreModule } from "../../src/memory/core/recall/provider"
import {
  createRecallStoreRuntimeLoader,
  loadRecallStoreRuntime,
  RECALL_STORE_RUNTIME_MODULE,
} from "../../src/memory/recall-store-runtime-loader"
import { RecallTermPersistence } from "../../src/memory/core/recall/bm25-persist"

const runtime = { RecallTermPersistence: class {} } as unknown as RecallTermStoreModule

describe("recall store runtime loader", () => {
  it("#given a store import that fails once #when the next corpus load asks again #then it retries and then shares the loaded module", async () => {
    // given
    let imports = 0
    const load = createRecallStoreRuntimeLoader(async () => {
      imports += 1
      if (imports === 1) throw new Error("Cannot find module './recall-store-runtime'")
      return runtime
    })

    // when
    const failure = await load().catch((error: unknown) => error)
    const first = await load()
    const second = await load()

    // then
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).toContain(RECALL_STORE_RUNTIME_MODULE)
    expect(String(failure)).toContain("Recall still works by tokenizing")
    expect(first).toBe(runtime)
    expect(second).toBe(runtime)
    expect(imports).toBe(2)
  })

  it("#given the bundled store module #when it is loaded lazily #then it is the plugin's own persistence class", async () => {
    // when
    const loaded = await loadRecallStoreRuntime()

    // then
    expect(loaded.RecallTermPersistence).toBe(RecallTermPersistence)
    expect(await loadRecallStoreRuntime()).toBe(loaded)
  })
})
