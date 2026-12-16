// senpi omo-senpi `components/memory/project-memory-nudge.test.ts`(oh-my-openagent 3be31222a0) 중 이 묶음에서 옮긴 부분의 사례이다.
// 바꾼 점(오너 결정 Q6): 그 파일의 다른 사례(tool_result nudge, 읽기 허가, compaction과 shutdown 정리, resolver 캐시)는 묶음 6의
// 범위이다. 여기서는 "tool-result 길의 모듈은 동기 파일 API를 부르지 않는다" 사례를 옮긴 recall corpus 모듈에 적용한다. omo의 다른 두
// 대상(`identity/project-scope.ts`, `project-scope-fs.ts`)은 아직 이 플러그인에 없다.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

describe("project memory nudge (#10044)", () => {
  test("#given the tool-result path modules #when their sources are read #then none calls a synchronous filesystem API", () => {
    // given - architecture contract (#10044 review): the per-tool tool_result handler never blocks the event loop on fs.
    const sources = [join(import.meta.dir, "../../src/memory/project-memory-nudge.ts")]

    // when
    const syncCalls = sources.flatMap((source) => readFileSync(source, "utf8").match(/\b\w+Sync\b/g) ?? [])

    // then
    expect(syncCalls).toEqual([])
  })
})
