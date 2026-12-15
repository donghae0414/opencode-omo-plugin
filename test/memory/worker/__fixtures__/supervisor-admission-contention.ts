// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-admission-contention.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { mock } from "bun:test"
import * as memoryFs from "../../../../src/memory/core/fs/resilient"
import { renameWithContentionRetry } from "../../../../src/memory/core/fs/rename-contention"

const original = { ...memoryFs }

// 기존 재시도 단에서 786 ms 동안 유지되는 Windows 핸들을 시뮬레이션한다. 가상 경과 시간은 잠자지 않고 전체 기본 일정을 실행한다.
mock.module("../../../../src/memory/core/fs/resilient", () => ({
  ...original,
  rename: async (from: Parameters<typeof memoryFs.rename>[0], to: Parameters<typeof memoryFs.rename>[1]) => {
    if (!String(to).endsWith("/launch.json") && !String(to).endsWith("\\launch.json")) {
      return original.rename(from, to)
    }
    let elapsed = 0
    let attempts = 0
    return renameWithContentionRetry(from, to, {
      platform: "win32",
      rename: async () => {
        attempts += 1
        if (elapsed >= 786) return original.rename(from, to)
        throw Object.assign(new Error(`EPERM: admission rename held; attempts=${attempts} elapsed=${elapsed}ms`), {
          code: "EPERM",
        })
      },
      sleep: async (ms) => {
        elapsed += ms
      },
    })
  },
}))
