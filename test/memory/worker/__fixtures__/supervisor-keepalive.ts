// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-keepalive.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
// 관련 없는 ref'ed 핸들을 최상위 supervisor 진입점을 import하기 전에 등록한다.
setInterval(() => {}, 60_000)
await import("../../../../src/memory/worker/memory-run-supervisor")

export {}
