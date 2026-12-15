// senpi `test-support/environment-integrity.ts`(oh-my-openagent ceec5ecc4b)의 환경 복원을 이식했다.
// 바꾼 점: 각 테스트가 부르는 복원 함수만 옮겼다.
export function restoreEnvironment(snapshot: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) {
    if (!Object.hasOwn(snapshot, key)) delete process.env[key]
  }
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}
