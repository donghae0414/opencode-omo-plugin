// senpi omo-senpi components/memory/kibitzer/task-runtime.test.ts(3be31222a0)를 이식했다.
// 바꾼 점: 호스트 입력 대신 정규화한 사건을 주입한다. 자식은 실행기 경계에서 대체한다.
import { describe, expect, test } from "bun:test"

import { createTaskRuntimeLoader } from "../../../src/memory/kibitzer/task-runtime"

describe("createTaskRuntimeLoader", () => {
  test("#given a resolving import #when the loader is called twice #then the module is imported once and both calls share it", async () => {
    // given
    let imports = 0
    const runtime = { createInProcessJudgeRunner: () => undefined }
    const load = createTaskRuntimeLoader(async () => {
      imports += 1
      return runtime
    })

    // when
    const [first, second] = await Promise.all([load(), load()])

    // then
    expect(imports).toBe(1)
    expect(first).toBe(runtime)
    expect(second).toBe(runtime)
  })

  test("#given a rejecting import #when the loader is called again #then the failure is not cached and the import is retried", async () => {
    // given: memory-core의 페르소나 캐시와 같다. 실패한 읽기는 남기지 않는다. 그래서 고친 트리는 복구된다.
    let imports = 0
    const load = createTaskRuntimeLoader(async () => {
      imports += 1
      if (imports === 1) throw new Error("Cannot find module './extensions/omo-task.js'")
      return { createInProcessJudgeRunner: () => undefined }
    })

    // when
    await expect(load()).rejects.toThrow("Cannot find module")
    const recovered = await load()

    // then
    expect(imports).toBe(2)
    expect(recovered).toBeDefined()
  })
})
