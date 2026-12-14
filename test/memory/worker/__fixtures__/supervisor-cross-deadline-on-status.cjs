// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-cross-deadline-on-status.cjs`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
// 자식 부트스트랩에 사전 로드됨: fd 3에서 모델 최종 상태를 보고한 직후에 주입된 시계가 하드 데드라인에 도달하므로, 데드라인은 종료 게시 중에 교차한다.
const fs = require("node:fs")
const { join } = require("node:path")

const clockDir = process.env.OMO_MEMORY_SUPERVISOR_CLOCK_PATH
const deadline = process.env.OMO_MEMORY_SUPERVISOR_TEST_CROSS_DEADLINE_AT
if (process.argv.includes("--child-bootstrap") && clockDir !== undefined && deadline !== undefined) {
  const writeSync = fs.writeSync
  fs.writeSync = function crossDeadlineAfterFinalStatus(fd, data, ...rest) {
    try {
      return writeSync.call(this, fd, data, ...rest)
    } finally {
      // supervisor가 없으면 write가 EPIPE로 실패하고, 부트스트랩은 이를 허용한다: 어느쪽이든 교차한다.
      if (fd === 3 && typeof data === "string" && !data.includes('"MODEL_PID"')) {
        const sequence = String(fs.readdirSync(clockDir).length).padStart(6, "0")
        fs.writeFileSync(join(clockDir, `${sequence}-${deadline}`), "")
      }
    }
  }
}
