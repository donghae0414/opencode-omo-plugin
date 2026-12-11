# 하네스 진행 현황

이 문서는 이 플러그인이 senpi 하네스에서 가져온 항목을 정리한다. 한 행은 항목 하나(훅, 서브에이전트, 도구, 명령, 옵션, TUI 조각 중 하나)이다. 다음 작업을 고를 때는 상태가 `예정` 또는 `미정`인 행을 본다. senpi와 텍스트·규칙이 같은지, 무엇을 바꾸었는지는 [senpi-parity.md](senpi-parity.md)에 항목별로 있다. 이 문서는 그 내용을 반복하지 않는다.

**PR마다 그 PR이 다루는 행을 이 문서에서 갱신한다** (상태, PR 번호, 구현 파일).

## 범례

| 열 | 뜻 |
|---|---|
| 종류 | `훅`(opencode 훅 또는 이벤트 구독), `서브에이전트`, `도구`(모델이 호출하는 tool), `명령`(사용자 슬래시 명령), `옵션`(플러그인 옵션과 설정), `TUI`(터미널 UI 조각) |
| senpi 원본 위치 | 가져온 senpi 파일. `senpi:`는 senpi 저장소 `fd94da8ccd`이다. `builtin/`은 그 저장소의 `packages/coding-agent/src/core/extensions/builtin/`이다. `omoa:`는 oh-my-openagent 저장소 `3979885dd1`이다. `—`는 senpi에 대응 항목이 없는 opencode 전용 항목이다. |
| 상태 | `완료`: main에 머지됨 / `진행 중`: 작업 브랜치에서 개발 중 / `예정`: 하기로 결정함, 시작하지 않음 / `미정`: 할지 결정하지 않음 / `제외`: [senpi-parity.md](senpi-parity.md)에서 가져오지 않기로 결정함(이유는 그 문서에 있음) |
| PR | 이 저장소의 PR 번호. 진행 중이고 PR이 없으면 `작업 중` |
| 구현 파일 | 이 저장소에서 그 항목을 구현한 파일(`src/` 기준) |

## 요약

| 상태 | 개수 |
|---|---|
| 완료 | 47 |
| 진행 중 | 0 |
| 예정 | 5 |
| 미정 | 6 |
| 제외 | 8 |

## todo

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 도구 | `todo` | `builtin/todotools/tools/todo.ts`, `builtin/todotools/todo-operations.ts` | 완료 | #1 | `src/todo/tool.ts`, `src/todo/operations.ts`, `src/todo/rendering.ts` | 단계별 목록, `Ask:`/`Now:`/`Next:` 머리말 |
| 훅 | `tool.execute.before`: todo 인자 정규화 | `builtin/todotools/normalize.ts` | 완료 | #1 | `src/todo/tool.ts`, `src/todo/normalize.ts`, `src/todo/fuzzy.ts` | op 추론, 별칭, 근사 일치 |
| 훅 | `session.context`·`generate`·`compaction`: 작업 관리 섹션 주입 | `builtin/todotools/prompt.ts` | 완료 | #1 | `src/todo/system.ts`, `src/todo/prompt.ts` | 도구 목록에 `todo`가 있는 요청마다 |
| 훅 | `session.context`: 첫 턴 계획 리마인더 | `builtin/todotools/first-turn.ts` | 완료 | #1 | `src/todo/first-turn.ts` | 질문·감탄문에는 붙지 않음 |
| 훅 | `session.fork`: 포크 시 목록 복사 | `builtin/todotools/todo-storage.ts` | 완료 | #1 | `src/todo/reader.ts` | 되돌리기·압축도 같은 저장 방식으로 처리 |
| 명령 | `/todo` (view, append, start, done, drop, rm) | `builtin/todotools/commands.ts` | 완료 | #1 | `src/todo/command.ts`, `src/todo/markdown.ts` | 결과는 TUI 토스트 |
| TUI | 사이드바 Todo 블록 | `builtin/todotools/todo-widget.ts` | 완료 | #1 | `src/tui/sidebar.tsx`, `src/tui/rows.ts` | 활성 단계와 그 작업 |
| TUI | 서버 피드(RPC 구독, 알림 토스트) | — | 완료 | #1 | `src/tui/feed.ts`, `src/rpc.ts`, `src/tui.tsx` | 서버 쪽 목록·goal 변경을 TUI로 전달 |
| 명령 | `/todo edit`, `copy`, `export`, `import` | `builtin/todotools/commands.ts` | 제외 | — | — | senpi-parity 참고 |
| 훅 | 첫 턴 `tool_choice` 강제 | `builtin/todotools/first-turn.ts` | 제외 | — | — | senpi-parity 참고 |
| 옵션 | `todo.firstTurnPlan` | `builtin/todotools/first-turn.ts` | 제외 | — | — | senpi-parity 참고 |
| TUI | 작업 중 세션 제목(`session-working.ts`) | `builtin/todotools/session-working.ts` | 제외 | — | — | senpi-parity 참고 |

## goal

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 도구 | `create_goal` | `builtin/goal/tool-registration.ts` | 완료 | #1 | `src/goal/tools.ts`, `src/goal/validation.ts` | 최상위 세션에서만 |
| 도구 | `update_goal` | `builtin/goal/tool-registration.ts`, `builtin/goal/transitions.ts` | 완료 | #1 | `src/goal/tools.ts`, `src/goal/transitions.ts` | `complete`/`blocked` |
| 도구 | `get_goal` | `builtin/goal/tool-registration.ts` | 완료 | #1 | `src/goal/tools.ts` | |
| 명령 | `/goal` (목표 설정, pause, resume, clear) | `builtin/goal/command-registration.ts` | 완료 | #1 | `src/goal/command.ts` | opencode 내장 `/goal` 문법을 따름 |
| 훅 | `session.experimental.idle`: goal 계속 진행 | `builtin/goal/continuation.ts` | 완료 | #1 | `src/goal/continuation.ts`, `src/goal/prompt.ts` | 변화 없음 8회 또는 진전 없음 60회에서 blocked |
| 훅 | `session.experimental.idle`: goal 없을 때 미완 todo 리마인더(backstop) | `builtin/goal/todo-owed-backstop.ts` | 완료 | #1 | `src/goal/backstop.ts` | 연속 2회까지 |
| 훅 | `session.prompt`: 사용자 메시지로 재개·backstop 초기화 | `builtin/goal/direct-input-lifecycle.ts` | 완료 | #1 | `src/goal/continuation.ts` | |
| 훅 | `tool.execute.after`: Code Mode 셸 결과 기록 | `builtin/goal/continuation.ts` | 완료 | #1 | `src/goal/continuation.ts` | 라운드의 도구 진전 판정용 |
| 훅 | 세션 이벤트(중단, 실패, 삭제)로 goal 일시정지·정리 | `builtin/goal/stop-pause.ts` | 완료 | #1 | `src/goal/continuation.ts` | |
| 훅 | 서버 재시작 후 활성 goal 일시정지 | `builtin/goal/session-start-continuation.ts` | 완료 | #1 | `src/goal/continuation.ts`, `src/goal/store.ts` | |
| 훅 | todo 게이트(미완 todo 있으면 완료 거부, 새 goal 리마인더) | `builtin/goal/todo-gate.ts` | 완료 | #1 | `src/goal/gate.ts` | |
| 옵션 | `backstop` | `builtin/goal/todo-owed-backstop.ts` | 완료 | #1 | `src/goal/continuation.ts` | 기본 `true` |
| TUI | 사이드바 Goal 블록 | `builtin/goal/ui.ts` | 완료 | #1 | `src/tui/sidebar.tsx` | 상태, 목표, 멈춘 이유 |
| TUI | opencode goal 표시기 호환 RPC | `builtin/goal/ui.ts` | 완료 | #1 | `src/goal/compat-rpc.ts` | 프롬프트 아래 opencode 표시기가 이 goal을 보여 줌 |
| TUI | 내장 goal 켜짐 경고 토스트 | — | 완료 | #1 | `src/goal/builtin.ts`, `src/tui/feed.ts` | `-opencode.goal` 누락 시 실행당 한 번 |
| 훅 | 출력 길이 초과 복구 프롬프트 | `builtin/goal/prompt.ts` | 제외 | — | — | senpi-parity 참고 |
| 훅 | 캐시 워밍, 모니터 연계 continuation, 대기 표면 등 | `builtin/goal/cache-warm.ts`, `builtin/goal/monitor-continuation.ts` | 제외 | — | — | senpi-parity 참고 |

## explore

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 서브에이전트 | `explore` (설명, 시스템 프롬프트) | `omoa:packages/senpi-task/src/agents/builtin/explore.ts` | 완료 | #2 | `src/explore/agent.ts`, `src/explore/prompt.ts` | opencode 내장 explore를 덮어씀; 프롬프트는 SUL-1.0 |
| 서브에이전트 | `explore` 큐레이션 읽기 전용 도구 세트(셸 없음) | `omoa:packages/senpi-task/src/agents/builtin/explore.ts`, `omoa:packages/senpi-task/src/runners/in-process/child-options.ts` | 완료 | #2, #6, #8 | `src/explore/agent.ts`, `src/agents/curated.ts` | `read`·`glob`·`grep`, 등록된 `lsp_*`, `ast_grep_search`, `remote_research`만 허용; 셸·`webfetch`·`websearch`·편집·Code Mode·서브에이전트 거부; #6의 셸 허용·차단 목록은 #8에서 삭제 |
| 서브에이전트 | `explore`의 `remote_research` 사용 | `omoa:packages/senpi-task/src/runners/in-process/child-options.ts` | 완료 | #8 | `src/explore/agent.ts`, `src/explore/prompt.ts`, `src/agents/remote-research.ts` | 원격 읽기는 구조화된 `gh`/`curl` 브로커만 사용; `disabled_tools`로 끄면 허용 규칙과 프롬프트 줄도 뺀다 |
| 서브에이전트 | `explore`의 `lsp_*` 도구 허용 | `omoa:packages/senpi-task/src/agents/builtin/explore.ts` | 완료 | #2 | `src/explore/agent.ts` | 등록된 `lsp_*`만 프롬프트에 노출 |
| 서브에이전트 | `explore`의 `ast_grep_search` 허용 | `omoa:packages/senpi-task/src/agents/builtin/explore.ts` | 완료 | #5 | `src/explore/agent.ts`, `src/explore/prompt.ts` | 파일을 쓸 수 있는 `ast_grep_rewrite`·`ast_grep_scan`은 거부 |

## LSP

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 도구 | `lsp_diagnostics` | `omoa:packages/omo-senpi/src/components/lsp/index.ts` | 완료 | #2, #7 | `src/lsp/tools.ts`, `src/lsp/register.ts`, `src/lsp/client.ts`, `src/lsp/diagnostic-freshness.ts`, `src/lsp/directory-diagnostics.ts` | 현재 문서 버전의 진단만 반환함. 디렉터리에서는 동시에 최대 4개 파일을 검사함 |
| 도구 | `lsp_goto_definition` | `omoa:packages/omo-senpi/src/components/lsp/index.ts` | 완료 | #2 | `src/lsp/tools.ts`, `src/lsp/register.ts` | |
| 도구 | `lsp_find_references` | `omoa:packages/omo-senpi/src/components/lsp/index.ts` | 완료 | #2 | `src/lsp/tools.ts`, `src/lsp/register.ts` | |
| 도구 | `lsp_symbols` | `omoa:packages/omo-senpi/src/components/lsp/index.ts` | 완료 | #2 | `src/lsp/tools.ts`, `src/lsp/register.ts` | |
| 훅 | `tool.execute.after`: 편집 후 진단 | `omoa:packages/omo-senpi/src/components/lsp/post-edit-diagnostics.ts` | 완료 | #2, #7 | `src/lsp/post-edit.ts`, `src/lsp/register.ts`, `src/lsp/diagnostic-freshness.ts` | `write`·`edit`·`patch` 뒤 현재 오류를 붙임. 3초 안에 새 진단이 없으면 그 사실을 알림 |
| 훅 | `session.compaction`: 편집 후 진단 캐시 초기화 | `omoa:packages/omo-senpi/src/components/lsp/post-edit-diagnostics.ts` | 완료 | #2 | `src/lsp/register.ts` | |
| 옵션 | `lsp.enabled` | `omoa:packages/omo-senpi/src/components/lsp/index.ts` | 완료 | #2 | `src/options.ts`, `src/lsp/register.ts` | 기본 `true` |
| 옵션 | `lsp.diagnostics` | `omoa:packages/omo-senpi/src/components/lsp/index.ts` | 완료 | #2 | `src/options.ts`, `src/lsp/register.ts` | 기본 `true` |
| 옵션 | `disabled_tools` | — | 완료 | #2 | `src/options.ts`, `src/lsp/register.ts` | omo-opencode의 같은 이름 옵션을 따름 |
| 옵션 | 프로젝트 LSP 명령 정책(opencode 설정의 `lsp` 키) | `omoa:packages/omo-senpi/src/components/lsp/config-paths.ts` | 완료 | #2 | `src/lsp/config-loader.ts` | 프로젝트 설정은 내장 서버 조정만, `command`·`env`는 전역 설정만 |
| 도구 | `lsp_prepare_rename`, `lsp_rename`, `status` | `omoa:packages/omo-senpi/src/components/lsp/index.ts` | 제외 | — | — | senpi-parity 참고 |
| 훅 | 프로세스 시그널 정리 핸들러 | — | 제외 | — | — | senpi-parity 참고 |

## ast-grep

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 도구 | `ast_grep_search` | `omoa:packages/omo-senpi/src/components/ast-grep/index.ts` | 완료 | #5 | `src/ast-grep/search.ts`, `src/ast-grep/tools.ts`, `src/ast-grep/register.ts` | 공통 파일: `src/ast-grep/sg-runner.ts`, `src/ast-grep/normalize.ts`, `src/ast-grep/pattern-hints.ts`, `src/ast-grep/binary.ts` |
| 도구 | `ast_grep_rewrite` | `omoa:packages/omo-senpi/src/components/ast-grep/index.ts` | 완료 | #5 | `src/ast-grep/rewrite.ts`, `src/ast-grep/tools.ts`, `src/ast-grep/register.ts` | 기본은 미리보기, `apply: true`일 때만 파일을 씀. 쓰기 전에 미리보기 파일의 `edit`·`external_directory` 권한을 검사. apply는 원래 `paths`를 다시 검색하므로 두 단계 사이에 새로 일치한 파일은 검사 없이 씀 |
| 도구 | `ast_grep_scan` | `omoa:packages/omo-senpi/src/components/ast-grep/index.ts` | 완료 | #5 | `src/ast-grep/scan.ts`, `src/ast-grep/tools.ts`, `src/ast-grep/register.ts` | `ruleFile` 또는 `inlineRules` 하나만, `sgconfig.yml`은 찾지 않음. 쓰기 전에 미리보기 파일의 `edit`·`external_directory` 권한을 검사. apply는 원래 `paths`를 다시 검색하므로 두 단계 사이에 새로 일치한 파일은 검사 없이 씀 |
| 옵션 | `disabled_tools`의 `ast_grep_*` | — | 완료 | #5 | `src/ast-grep/register.ts` | 지정한 도구는 등록하지 않음 |

## librarian

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 서브에이전트 | `librarian` (설명, 시스템 프롬프트) | `omoa:packages/senpi-task/src/agents/builtin/librarian.ts` | 완료 | #4 | `src/librarian/agent.ts`, `src/librarian/prompt.ts` | 외부 라이브러리·문서 조사; 모델 없음(호출한 에이전트의 모델); 프롬프트는 SUL-1.0 |
| 서브에이전트 | `librarian` 읽기 전용 권한(`lsp_*` 허용 포함) | `omoa:packages/senpi-task/src/agents/builtin/librarian.ts` | 완료 | #4, #8 | `src/librarian/agent.ts`, `src/agents/curated.ts` | `read`·`glob`·`grep`, 등록된 `lsp_*`, `remote_research`만 허용; 셸·편집·Code Mode·서브에이전트 거부; #8부터 사용자 설정의 전역 `allow`도 제한을 덮어쓰지 못함 |
| 훅 | `permission.evaluate`: 큐레이션 에이전트의 목록 밖 동작 거부 | `omoa:packages/senpi-task/src/runners/in-process/child-options.ts` | 완료 | #8 | `src/agents/curated.ts` | explore·librarian; 전역 `"permission": "allow"`에서도 `shell`·`edit`·`write` 등 목록 밖 동작의 권한 확인을 거부 |
| 도구 | `remote_research` (explore·librarian 읽기 전용 `gh`/`curl` 브로커) | `omoa:packages/senpi-task/src/runners/in-process/curated-readonly-bash.ts` | 완료 | #4, #8 | `src/agents/remote-research.ts`, `src/server.ts` | 셸 없이 `execFile`로 실행; explore·librarian 외 에이전트는 거부 |
| 옵션 | `disabled_tools`의 `remote_research` | — | 완료 | #4 | `src/server.ts` | 도구, 허용 규칙, 프롬프트 줄을 뺀다 |

## ultrawork

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 훅 | ultrawork 키워드 감지 | `omoa:packages/omo-senpi/src/components/ultrawork/classify-input.ts` | 예정 | — | — | `ulw` 등 입력 키워드 |
| 훅 | ultrawork 지시문 주입 | `omoa:packages/omo-senpi/src/components/ultrawork/generated-directive.ts` | 예정 | — | — | |

## 리뷰어·플랜 에이전트

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 서브에이전트 | `gate-reviewer` | `omoa:packages/senpi-task/src/agents/builtin/gate-reviewer.ts` | 예정 | — | — | ulw-loop(`omoa:packages/omo-senpi/src/components/ulw-loop/`)와 함께 |
| 서브에이전트 | `plan-consultant` | `omoa:packages/senpi-task/src/agents/builtin/plan-consultant.ts` | 예정 | — | — | ulw-plan(`omoa:packages/omo-senpi/skills/ulw-plan/`)과 함께 |
| 서브에이전트 | `plan-reviewer` | `omoa:packages/senpi-task/src/agents/builtin/plan-reviewer.ts` | 예정 | — | — | ulw-plan과 함께 |

## 미정

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 도구 | `monitor` | `builtin/terminal/` | 미정 | — | — | 명령·파일·세션 변화 구독 |
| 도구 | `memory` | `omoa:packages/omo-senpi/src/components/memory/tools.ts` | 미정 | — | — | |
| 훅 | notepad(작업 메모 파일 규약) | `omoa:packages/omo-senpi/src/components/ultrawork/` | 미정 | — | — | ultrawork 지시문의 일부 |
| 도구 | team (`team_create` 등) | `omoa:packages/senpi-task/src/tools/team/` | 미정 | — | — | |
| 옵션 | category 라우팅 | `omoa:packages/senpi-task/src/tools/task/` | 미정 | — | — | 작업 종류별 모델 선택 |
| 도구 | `eval` | `senpi:packages/senpi-codemode/src/` | 미정 | — | — | opencode에는 자체 Code Mode가 있음. README의 Install 절은 opencode 실험 플래그 `full_codemode`·`codemode_repl`을 켜도록 권장함 |
