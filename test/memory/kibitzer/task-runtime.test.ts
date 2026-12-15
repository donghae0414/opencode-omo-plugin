// senpi omo-senpi components/memory/kibitzer/task-runtime.test.ts(3be31222a0)를 이식했다.
// 바꾼 점: 호스트 입력 대신 정규화한 사건을 주입한다. 자식은 실행기 경계에서 대체한다.
import { describe, expect, test } from "bun:test"

import { createTaskRuntimeLoader } from "../../../src/memory/kibitzer/task-runtime"

describe("createTaskRuntimeLoader", () => {
  test("#given a resolving import #when the loader is called twice #then the module is imported once and both calls share it", async () => {

    let imports = 0
    const runtime = { createInProcessJudgeRunner: () => undefined }
    const load = createTaskRuntimeLoader(async () => {
      imports += 1
      return runtime
    })

    const [first, second] = await Promise.all([load(), load()])

    expect(imports).toBe(1)
    expect(first).toBe(runtime)
    expect(second).toBe(runtime)
  })

  test("#given a rejecting import #when the loader is called again #then the failure is not cached and the import is retried", async () => {

    let imports = 0
    const load = createTaskRuntimeLoader(async () => {
      imports += 1
      if (imports === 1) throw new Error("Cannot find module './extensions/omo-task.js'")
      return { createInProcessJudgeRunner: () => undefined }
    })

    await expect(load()).rejects.toThrow("Cannot find module")
    const recovered = await load()

    expect(imports).toBe(2)
    expect(recovered).toBeDefined()
  })
})
