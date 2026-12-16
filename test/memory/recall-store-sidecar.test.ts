// senpi omo-senpi `components/memory/recall-store-sidecar.test.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 바꾼 점(오너 결정 Q11): omo는 따로 빌드한 `omo-recall-store.js`를 읽어, 그 안의 저장 게이트 사본이 `/memfs restore`의 게이트와
// 상태를 나누는지 본다. 이 플러그인은 같은 패키지의 모듈을 늦게 읽는다(`loadRecallStoreRuntime`). 그 길로 읽은 저장소가 restore가
// 쓰는 게이트(`core/recall/bm25-persist-gate.ts`)를 지키는지 본다.
import { afterEach, describe, expect, it } from "bun:test"
import { realpathSync } from "node:fs"
import { mkdtemp, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { GitMemoryRepo } from "../../src/memory/core/git/repo"
import { withRecallTermSavesExcluded } from "../../src/memory/core/recall/bm25-persist-gate"
import { RecallCorpusCache } from "../../src/memory/core/recall/provider"
import { selectRecallCandidates } from "../../src/memory/core/recall/select"
import { loadRecallStoreRuntime } from "../../src/memory/recall-store-runtime-loader"
import { rmEfaultTolerant } from "./teardown.test-support"

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rmEfaultTolerant(root, { recursive: true, force: true })
})

describe("recall store sidecar", () => {
  it("#given the store loaded through the lazy runtime import #when a ranking saves while the repository is excluded #then nothing is written into .git", async () => {
    // given
    const dir = realpathSync.native(await mkdtemp(join(tmpdir(), "omo-recall-store-sidecar-")))
    roots.push(dir)
    const repo = new GitMemoryRepo({ dir, agentId: "sidecar-agent" })
    await repo.init({
      seedFiles: Array.from({ length: 12 }, (_, note) => ({
        relativePath: `reference/n${note}.md`,
        content: `---\ndescription: deploy note ${note}\n---\nrollback checklist heap retainer ${note}\n`,
      })),
    })
    const cache = new RecallCorpusCache({ termStore: loadRecallStoreRuntime })
    const documents = (await cache.load(repo)).documents

    // when
    await withRecallTermSavesExcluded(dir, async () => {
      selectRecallCandidates(documents, ["rollback"], { maxItems: 3, surfaced: new Set(), strategy: "bm25" })
      await cache.settled()
    })
    await cache.settled()

    // then
    const written = (await readdir(join(dir, ".git"))).filter((name) => name.startsWith("omo-recall-bm25-terms"))
    expect(written).toEqual([])
  })
})
