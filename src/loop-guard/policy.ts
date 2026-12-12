// senpi builtin/loop-guard/policy.ts(fd94da8ccd)에서 옮겼다. 값은 원본과 같다. 주석을 한국어로 옮겼다.
//
// 근거(senpi changes.md 요약):
// - gemini-cli LoopDetectionService: sha256(이름+인자) 서명, 주기 1..5, 5회 반복에서 실행을 멈춘다.
//   loop-guard는 먼저 리마인더만 보내므로 더 일찍 반응한다.
// - OpenHands stuck detector: 같은 행동·관찰 4회 이상, 오류 주기 3회 이상, 왕복 6회 이상에서 멈춘다.
// - senpi 실제 세션 400개: 생산적인 같은 도구 연속 호출의 인접 인자 bigram-Dice 평균은 약 0.52~0.55(p90 0.72 이하)이고,
//   반복 호출(read 페이지 넘기기, bash_output/task_output 폴링)은 0.84~0.93이다. 0.85가 두 무리를 나눈다.

/** 프롬프트 구간마다 남기는 최대 호출 기록 수. 높아진 횟수의 주기 6 패턴도 덮는다. */
export const TRACK_WINDOW = 64

/** 강한 리마인더를 보내기 전까지 바이트 단위로 같은(도구 + 정규화한 인자) 연속 호출 수. */
export const IDENTICAL_RUN_THRESHOLD = 3

/** 같은 호출을 막기 전에 무시된 identical 리마인더 수. */
export const IDENTICAL_BLOCK_NOTICE_THRESHOLD = 2

/** 진행 중인 턴을 끊기 전에 loop-guard가 막은 호출 수. */
export const IDENTICAL_HARD_STOP_BLOCK_THRESHOLD = 3

/** 주의 리마인더를 보내기 전까지 인자가 거의 같은 같은 도구 연속 호출 수. */
export const SIMILAR_RUN_THRESHOLD = 5

/** "거의 같음"으로 보는 인접 인자 bigram-Dice 유사도 평균. */
export const SIMILARITY_THRESHOLD = 0.85

/** 주기 범위. 주기 1은 identical 감지기가 맡는다. */
export const CYCLE_MIN_PERIOD = 2
export const CYCLE_MAX_PERIOD = 6

/** 패턴 리마인더를 보내기 전까지 전체 주기 반복 수. */
export const CYCLE_REPETITION_THRESHOLD = 3

/** 계속 커지는 패턴은 횟수가 마지막 리마인더 때의 이 배수에 닿을 때만 다시 알린다. */
export const ESCALATION_FACTOR = 2
