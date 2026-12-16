// senpi omo-senpi `components/memory/recall-store-runtime.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// 저장한 recall term과 컴파일한 memory 블록의 저장소 모듈이다. 첫 corpus 읽기에서 `recall-store-runtime-loader.ts`가 이 모듈을 읽는다.
// 바꾼 점(오너 결정 Q11):
// - omo는 이 모듈을 따로 빌드한 `extensions/omo-recall-store.js`로 내보내고 `#omo-recall-store-runtime`으로 읽는다. 이 플러그인은
//   한 패키지 안의 이 .ts 모듈을 늦게(dynamic import) 읽는다. 따로 빌드한 산출물은 없다.
// - omo는 `<external_projection>` renderer(`renderExternalProjection`, `renderExternalProjectionStats`)도 여기서 내보낸다. memory-core의
//   `#memory-external-projection`이 이 산출물을 가리키기 때문이다. 이 플러그인에는 그 매핑이 없으므로 내보내지 않는다.
export { CompiledBlockStore, RecallTermPersistence } from "./core/recall/bm25-persist"
