// omo `test-setup.ts` preload의 일부이다.
// - 테스트마다 test deadline을 다시 시작한다(omo `beforeEach(resetTestDeadline)`). 지원 모듈 안의 `beforeEach`는 그 모듈을 처음 가져온
//   파일에만 붙으므로 preload에 둔다.
// - 테스트 프로세스마다 임시 HOME을 쓴다(omo `test-hermetic-home.ts` `installHermeticHome`과 같은 목적).
// `memoryRoot`를 넘기지 않는 테스트(`setupPlugin` 전체를 올리는 테스트)는 `userHomeDir()` 아래의 memory 루트를 쓴다. 실제 HOME이면
// 실제 `~/.opencode-omo/memory`에 쓰고, 앞 실행이 남긴 reflection 기록이 다음 실행의 알림에 섞인다.
import { afterAll, beforeEach } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { resetTestDeadline } from "./memory/facts/test-deadline.test-support"

const home = mkdtempSync(join(tmpdir(), "opencode-omo-test-home-"))
process.env.HOME = home
process.env.USERPROFILE = home
// workflow 상태 위치(`resolveProjectStateDirectory`)는 이 변수가 있으면 HOME보다 먼저 쓴다. omo·senpi 안에서 테스트를 돌리면 실제
// `~/.omo/agent`를 가리키므로 지운다. 그러면 테스트의 workflow 상태는 임시 HOME 아래에 생긴다.
for (const name of ["OMO_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR", "PI_CODING_AGENT_DIR"]) delete process.env[name]

beforeEach(resetTestDeadline)
afterAll(() => rmSync(home, { recursive: true, force: true }))
