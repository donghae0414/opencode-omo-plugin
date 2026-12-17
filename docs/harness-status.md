# 하네스 진행 현황

이 문서는 이 플러그인이 senpi 하네스에서 가져온 항목을 정리한다. 한 행은 항목 하나(훅, 서브에이전트, 도구, 명령, 옵션, TUI 조각, 스킬 중 하나)이다. 다음 작업을 고를 때는 상태가 `예정` 또는 `미정`인 행을 본다. senpi와 텍스트·규칙이 같은지, 무엇을 바꾸었는지는 [senpi-parity.md](senpi-parity.md)에 항목별로 있다. 이 문서는 그 내용을 반복하지 않는다.

**PR마다 그 PR이 다루는 행을 이 문서에서 갱신한다** (상태, PR 번호, 구현 파일).

## 범례

| 열 | 뜻 |
|---|---|
| 종류 | `훅`(opencode 훅 또는 이벤트 구독), `서브에이전트`, `도구`(모델이 호출하는 tool), `명령`(사용자 슬래시 명령), `옵션`(플러그인 옵션과 설정), `TUI`(터미널 UI 조각), `스킬`(SKILL.md 지침 문서) |
| senpi 원본 위치 | 가져온 senpi 파일. `senpi:`는 senpi 저장소 `fd94da8ccd`이다. `builtin/`은 그 저장소의 `packages/coding-agent/src/core/extensions/builtin/`이다. `omoa:`는 oh-my-openagent 저장소 `3979885dd1`이다. `—`는 senpi에 대응 항목이 없는 opencode 전용 항목이다. |
| 상태 | `완료`: main에 머지됨 / `진행 중`: 작업 브랜치에서 개발 중 / `예정`: 하기로 결정함, 시작하지 않음 / `미정`: 할지 결정하지 않음 / `제외`: [senpi-parity.md](senpi-parity.md)에서 가져오지 않기로 결정함(이유는 그 문서에 있음) |
| PR | 이 저장소의 PR 번호. 진행 중이고 PR이 없으면 `작업 중` |
| 구현 파일 | 이 저장소에서 그 항목을 구현한 파일(`src/` 기준) |
| opencode 대체 | ulw 세션 표에만 있다. opencode 2.5.1 기본 기능이 이 항목을 대신하는지 나타낸다. `대체됨`: 같은 일을 함 / `일부만`: 일부만 함 / `없음`: 하지 않음. `opencode:`는 opencode 저장소 `ac163f8a07`(`packages/core` 2.5.1)이다. |
| 추천 | ulw 세션 표에만 있다. `이식` / `보류` / `제외` 중 하나와 이유 한 줄. 결정이 아니고 추천이다. 결정하면 상태 열을 바꾼다. |

## 요약

| 상태 | 개수 |
|---|---|
| 완료 | 142 |
| 진행 중 | 5 |
| 예정 | 0 |
| 미정 | 46 |
| 제외 | 22 |

## todo

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 도구 | `todo` | `builtin/todotools/tools/todo.ts`, `builtin/todotools/todo-operations.ts` | 완료 | #1 | `src/todo/tool.ts`, `src/todo/operations.ts`, `src/todo/rendering.ts` | 단계별 목록, `Ask:`/`Now:`/`Next:` 머리말 |
| 훅 | `tool.execute.before`: todo 인자 정규화 | `builtin/todotools/normalize.ts` | 완료 | #1 | `src/todo/tool.ts`, `src/todo/normalize.ts`, `src/todo/fuzzy.ts` | op 추론, 별칭, 근사 일치 |
| 훅 | `session.context`·`generate`·`compaction`: 작업 관리 섹션 주입 | `builtin/todotools/prompt.ts` | 완료 | #1 | `src/todo/system.ts`, `src/todo/prompt.ts` | 도구 목록에 `todo`가 있는 요청마다 |
| 훅 | `session.context`: 첫 턴 계획 리마인더 | `builtin/todotools/first-turn.ts` | 완료 | #1 | `src/todo/first-turn.ts` | 질문·감탄문에는 붙지 않음. 무장 결정은 `ctx.storage`에 두어 서버 재시작 뒤에도 유지함(#12) |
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
| 도구 | `create_goal` | `builtin/goal/tool-registration.ts` | 완료 | #1, #25 | `src/goal/tools.ts`, `src/goal/validation.ts` | 사용자 최상위 세션에서만(자식 세션과 플러그인의 내부 작업 세션은 거부, `src/internal-session.ts`) |
| 도구 | `update_goal` | `builtin/goal/tool-registration.ts`, `builtin/goal/transitions.ts` | 완료 | #1 | `src/goal/tools.ts`, `src/goal/transitions.ts` | `complete`/`blocked` |
| 도구 | `get_goal` | `builtin/goal/tool-registration.ts` | 완료 | #1 | `src/goal/tools.ts` | |
| 명령 | `/goal` (목표 설정, pause, resume, clear) | `builtin/goal/command-registration.ts` | 완료 | #1, #25 | `src/goal/command.ts` | opencode 내장 `/goal` 문법을 따름. 설정·재개는 사용자 최상위 세션에서만(#25: 내부 작업 세션도 거부) |
| 훅 | `session.experimental.idle`: goal 계속 진행 | `builtin/goal/continuation.ts` | 완료 | #1, #25 | `src/goal/continuation.ts`, `src/goal/prompt.ts` | 변화 없음 8회 또는 진전 없음 60회에서 blocked. 자식 세션과 플러그인의 내부 작업 세션에서는 이어가지 않음(backstop도 같음, #25) |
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
| 훅 | `permission.evaluate`: 큐레이션 에이전트의 목록 밖 동작 거부 | `omoa:packages/senpi-task/src/runners/in-process/child-options.ts` | 완료 | #8 | `src/agents/curated.ts` | explore·librarian·gate-reviewer; 전역 `"permission": "allow"`에서도 `shell`·`edit`·`write` 등 목록 밖 동작의 권한 확인을 거부 |
| 도구 | `remote_research` (explore·librarian 읽기 전용 `gh`/`curl` 브로커) | `omoa:packages/senpi-task/src/runners/in-process/curated-readonly-bash.ts` | 완료 | #4, #8 | `src/agents/remote-research.ts`, `src/server.ts` | 셸 없이 `execFile`로 실행; explore·librarian 외 에이전트는 거부 |
| 옵션 | `disabled_tools`의 `remote_research` | — | 완료 | #4 | `src/server.ts` | 도구, 허용 규칙, 프롬프트 줄을 뺀다 |

## ultrawork

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 훅 | `session.prompt`: ultrawork 키워드 감지 | `omoa:packages/omo-senpi/src/components/ultrawork/classify-input.ts`, `omoa:packages/omo-senpi/src/components/skill-pointers/strip-quoted-regions.ts` | 완료 | #11 | `src/ultrawork/classify.ts`, `src/ultrawork/inject.ts` | 단독 단어 `ulw`·`ultrawork`만. 따옴표·코드·인용·URL·이름·경로·부정 언급은 무시. 사용자 메시지 메타데이터에 표시를 남김 |
| 훅 | `session.context`: ultrawork 지시문 주입 | `omoa:packages/omo-senpi/src/components/ultrawork/index.ts`, `omoa:packages/omo-senpi/skills/ultrawork/SKILL.md` | 완료 | #11 | `src/ultrawork/inject.ts`, `src/ultrawork/directive.ts`, `skills/ultrawork/SKILL.md` | 표시된 메시지 바로 앞에 숨은 메시지로 넣음(senpi와 같음). 지시문의 senpi 도구 이름은 opencode 도구로 바꿈. 바꾼 줄과 뺀 줄은 모두 오너 결정이고(출처 목록의 `memory`는 유지), senpi-parity Ultrawork 표에 원문·되돌릴 조건과 함께 있음. senpi의 빌드 시 지시문 검사(블록 하나, 금지 토큰)는 단위 테스트와 `prepublishOnly`가 대신함. MEMORY 줄은 memory 도구와 함께 원문 그대로 되돌림(#17) |
| 훅 | ultrawork 재언급 리마인더 | `omoa:packages/omo-senpi/src/components/ultrawork/index.ts` | 완료 | #11 | `src/ultrawork/inject.ts`, `src/ultrawork/directive.ts` | 같은 기록의 두 번째 키워드부터 `<omo-ultrawork-reminder>`만 넣음 |
| 훅 | ultrawork 압축 뒤 다시 주입 | `omoa:packages/omo-senpi/src/components/ultrawork/session-arming.ts` | 완료 | #11 | `src/ultrawork/inject.ts` | 압축으로 첫 키워드 메시지가 없어지면 다음 키워드가 전체 지시문을 받음 |
| 훅 | ultrawork 스킬 로드 뒤 중복 주입 방지(`skill_expansion`) | `omoa:packages/omo-senpi/src/components/ultrawork/classify-input.ts`, `omoa:packages/omo-senpi/src/components/ultrawork/index.ts` | 완료 | #11 | `src/ultrawork/inject.ts` | 기록에 전체 지시문 본문(skill 도구 결과, 첨부 스킬, 붙여 넣은 본문)이 있을 때만 지시문을 받은 것으로 셈. 태그 언급만으로는 세지 않음. 뒤의 키워드는 리마인더만 받음 |
| 훅 | ultrawork 모델별 지시문(gpt, default) | `omoa:packages/omo-senpi/src/components/ultrawork/directive-variants.ts`, `omoa:packages/omo-senpi/skills/ultrawork/references/gpt.md` | 제외 | #11 | — | 모든 모델이 같은 지시문을 받음. senpi-parity Ultrawork 참고 |
| 훅 | ultrawork 자식 세션 억제 | `omoa:packages/omo-senpi/src/components/ultrawork/classify-input.ts` | 완료 | #11, #25 | `src/ultrawork/inject.ts`, `src/internal-session.ts` | `parentID`가 있는 세션과 플러그인의 내부 작업 세션(facts 추출)은 표시하지 않음 |
| 옵션 | `keyword_detector` | `omoa:packages/omo-senpi/src/components/ultrawork/keyword-detector-settings.ts` | 완료 | #11 | `src/options.ts`, `src/server.ts` | `disabled_keywords`에 `ultrawork`, 또는 `ultrawork`가 없는 `enabled_expansions`이면 끔 |
| TUI | 입력창 ultrawork 키워드 색 표시 | `senpi:packages/coding-agent/src/core/reserved-keywords.ts`, `senpi:packages/coding-agent/src/modes/interactive/theme/reserved-keyword-rainbow.ts` | 미정 | — | — | senpi는 키워드가 무장하는 위치의 `ulw`·`ultrawork`에 입력창에서 색을 칠함. opencode 플러그인은 입력 텍스트에 스타일을 줄 수 없음. opencode TUI, 웹, 데스크톱 앱에는 다른 표시 방법을 개발해야 함 |

## memory

senpi memory core를 옮겼다. 원본 위치의 커밋은 oh-my-openagent `ceec5ecc4b`이다. 빠진 기능은 아래 `예정`·`미정` 행이다.

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 도구 | `memory` | `omoa:packages/omo-senpi/src/components/memory/tools.ts`, `omoa:packages/omo-senpi/src/components/memory/tool-metadata.ts`, `omoa:packages/memory-core/src/tools/memory.ts` | 완료 | #17 | `src/memory/tool.ts`, `src/memory/tool-call-bound.ts`, `src/memory/engine.ts`, `src/memory/core/` | 명령 7개, 이름·설명·매개변수 설명 원문. 쓰기마다 자동 커밋. 세션별 큐와 프로세스 간 writer lock. 루트는 `~/.opencode-omo/memory`. senpi-parity memory 참고 |
| 훅 | `session.context`: memory projection | `omoa:packages/omo-senpi/src/components/memory/prompt.ts`, `omoa:packages/memory-core/src/compile/compile.ts` | 완료 | #17 | `src/memory/projection.ts`, `src/memory/core/compile/` | `opencode-omo-memory` 표지가 붙은 system part 하나. memory pressure 줄, 도구 snippet·지침 두 줄 포함. 도구 섹션은 Code Mode(memory가 `execute` 안에 있음)에서도 넣음(senpi와 같음) |
| 훅 | projection 세션 고정(압축 때 다시 고정) | `omoa:packages/omo-senpi/src/components/memory/projection-pin.ts` | 완료 | #17 | `src/memory/projection.ts` | `ctx.storage`의 `memory-pin:<sessionID>`. 첫 요청, 압축, 고정한 커밋이 없어졌을 때만 다시 고정. `/recompile`의 다시 고정은 아래 `/recompile` 행 |
| 훅 | 세션 바인딩(identity 기록, 충돌 시 닫힘) | `omoa:packages/omo-senpi/src/components/memory/session-binding.ts`, `omoa:packages/omo-senpi/src/components/memory/identity-adoption.ts` | 완료 | #17 | `src/memory/binding.ts`, `src/memory/sessions.ts` | identity는 세션 디렉터리에서 정함. `ctx.storage`의 `memory-binding:<sessionID>` |
| 훅 | `tool.execute.before/after`: memory 읽기 버전 기록(stale-read) | `omoa:packages/omo-senpi/src/components/memory/read-versions.ts` | 완료 | #17 | `src/memory/read-versions.ts`, `src/memory/read-path.ts` | Code Mode 안의 `read` 포함. 읽은 뒤 바뀐 블록에 쓰면 `stale_read` 도구 오류 |
| 훅 | `permission.evaluate`: 자기 memory repo 읽기 허용 | — | 완료 | #17 | `src/memory/permission.ts` | 바인딩된 자기 repo를 `read`로 읽을 때만 ask를 allow로 바꿈(디렉터리 목록 포함). 경로는 senpi project grant 규칙(고정한 정규 루트, 존재하는 부모의 실제 경로, 끊긴 링크 거부). senpi는 권한 묻기가 없어서 막히지 않음 |
| 훅 | `session.prompt`: user turn 수(`Omo-Turn`) | `omoa:packages/omo-senpi/src/components/memory/nudge-wiring.ts` | 완료 | #17 | `src/memory/sessions.ts`, `src/memory/register.ts` | `ctx.storage`의 `memory-turns:<sessionID>`. 세션별로 차례대로 세고 같은 메시지는 한 번만 셈. 입력 수락 전에 셈(senpi-parity) |
| 훅 | memory repo git hook(pre-commit, commit-msg) | `omoa:packages/memory-core/src/memfs/hooks.ts`, `omoa:packages/memory-core/src/memfs/memory-hook.ts` | 완료 | #17 | `src/memory/core/memfs/`, `src/memory/engine.ts`, `src/memory/register.ts` | 검사기는 opencode 실행 파일을 `BUN_BE_BUN=1`로 써서 `memory-hook-cli.ts`를 실행. 커밋 전에 옛 omo hook을 현재 checker로 바꿈(senpi와 같음). post-commit(sync)는 없음 |
| 옵션 | `memory.enabled`, `memory.agent`, `memory.auto_identity`, `memory.projection`, `memory.compile_warn_tokens` | `omoa:packages/omo-config-core/src/schema/memory.ts` | 완료 | #17 | `src/options.ts`, `src/server.ts`, `src/memory/register.ts` | 기본값은 senpi와 같음. `enabled: false`여도 도구는 등록하고 호출은 unbound 오류(senpi와 같음) |
| 훅 | agreements 원장 채우기(facts 추출기: settle 때 큐에 넣고 추출) | `omoa:packages/omo-senpi/src/components/memory/facts-wiring.ts`, `omoa:packages/omo-senpi/src/components/memory/facts-runner.ts`, `omoa:packages/memory-core/src/facts/` | 완료 | #19, #25 | `src/memory/extractor.ts`, `src/memory/transcript.ts`, `src/memory/facts/`, `src/memory/core/facts/`, `src/memory/core/agreements/` | `experimental.idle`(정상 종료)과 `compaction` 훅에서 `session.context`를 큐에 넣고, `memory.facts.debounce_settles`마다 숨은 에이전트의 내부 작업 세션(parentID 없음, `src/internal-session.ts`)에서 추출한 뒤 그 세션을 지운다. 자식 세션이면 opencode가 사용자 대화에 결과 메시지를 넣고 깨워 추출이 반복됐다(E53, 오너 결정). 그 세션의 turn 끝 푸시 알림은 세션의 내부 작업 표시로 판단해 보내지 않는다(서버를 다시 시작해도 같다, #25). 추출 도중 서버가 죽어 남은 추출 세션은 플러그인이 등록될 때 마지막 갱신이 추출 기한(15분)보다 오래된 것만 지운다. 같은 DB를 쓰는 다른 opencode 프로세스의 실행 중인 추출 세션은 남긴다(오너 결정 R25-Q1: 부팅 때 기한이 지난 추출 세션 삭제, omo에는 없는 opencode 전용 처리, E54 실측). 큐 항목은 omo처럼 세션 journal에서 읽음(#23). people 경로는 꺼짐(fact는 `notes/facts/`), 한도를 넘는 한 항목의 단독 실행은 없음(오너 결정). senpi-parity agreements 절 참고 |
| 서브에이전트 | `memory-facts`(facts 추출, 숨김) | `omoa:packages/omo-senpi/src/components/memory/facts-in-process-launch.ts`, `omoa:packages/memory-core/src/facts/assets/facts-persona.md` | 완료 | #19 | `src/memory/extractor.ts` | system prompt는 facts persona 원문. 두 record 도구만 허용. 서브에이전트 목록에 보이지 않음 |
| 도구 | `record_fact`(추출 세션 전용) | `omoa:packages/omo-senpi/src/components/memory/facts-record-tool.ts` | 완료 | #19, #24, #25 | `src/memory/facts/facts-record-tool.ts`, `src/memory/extractor.ts` | 이름·설명·매개변수·거부 문구·한도 원문. 다른 세션의 요청에는 보이지 않음. Code Mode 밖. 키 순서만 다른 재전송은 같은 호출(#24, omo #10929). 두 번째 같은 거부의 terminate는 추출 세션을 멈추고 run을 completed로 끝낸다(omo #16615 실제 runner 테스트, E53 실측 fixture) |
| 도구 | `record_agreement`(추출 세션 전용) | `omoa:packages/omo-senpi/src/components/memory/facts-agreement-tool.ts` | 완료 | #19 | `src/memory/facts/facts-agreement-tool.ts`, `src/memory/extractor.ts` | 위와 같음 |
| 명령 | `/agreements` (list, add, ack, drop) | `omoa:packages/omo-senpi/src/components/memory/commands/agreements.ts` | 완료 | #19 | `src/memory/agreements-command.ts` | 결과는 TUI info 알림이라 저장되지 않고 나중에 연 TUI에는 보이지 않음(오너 결정). human-command 커밋. repo가 없으면 senpi 원문(`run /memfs init first`)으로 거부(오너 결정). 설명 뒤에 senpi 인자 힌트를 붙임(오너 결정, #21). memory가 꺼져도 등록 |
| 옵션 | `memory.facts`(`enabled`, `debounce_settles`, `model`), `memory.agreements`(`enabled`, `needs_human_threshold`, `max_items`) | `omoa:packages/omo-config-core/src/schema/memory.ts`, `omoa:packages/omo-config-core/src/schema/memory-agreements.ts` | 완료 | #19 | `src/options.ts` | 기본값과 범위는 senpi와 같음 |
| 훅 | `session.prompt`·`session.context`: needs-human 약속 `<memory_notice>` 줄 | `omoa:packages/omo-senpi/src/components/memory/prompt-notice.ts`, `omoa:packages/omo-senpi/src/components/memory/wiring-notice-inputs.ts` | 완료 | #19 | `src/memory/notice.ts` | 새로 표시된 항목을 watermark로 한 번만 읽어 그 사용자 메시지 뒤의 숨은 메시지로 넣음 |
| TUI | needs-human 약속 알림("Agreement · keeps being broken") | `omoa:packages/omo-senpi/src/components/memory/agreement-notice.ts` | 완료 | #19 | `src/memory/notice.ts` | senpi는 사람 전용 세션 항목으로 남긴다. 여기서는 TUI 경고 알림이라 저장되지 않고 나중에 연 TUI에는 보이지 않음(오너 결정 D3) |
| 훅 | memory recall(`<recalled-memory>`, kibitzer) | `omoa:packages/omo-senpi/src/components/memory/kibitzer/`, `omoa:packages/omo-senpi/src/components/memory/recall-wiring.ts`, `omoa:packages/memory-core/src/recall/`, `omoa:packages/memory-core/src/locks/recall-wake-domain.ts` | 완료 | #28 | `src/memory/core/recall/`, `src/memory/core/locks/recall-wake-domain.ts`, `src/memory/kibitzer/`, `src/memory/recall-*.ts`, `src/memory/project-recall-*.ts`, `src/memory/project-memory-nudge.ts`, `src/memory/notice.ts`, `src/memory/register.ts`, `src/memory/extractor.ts`, `src/server.ts` | 기준 omo 3be31222a0(recall 코드는 a101eccd89와 같음). BM25 코퍼스와 term store(첫 로드 때 동적 import, 실패하면 토큰화), 주 세션마다 parentID 없는 내부 kibitzer 세션 하나, identity마다 wake 슬롯 2개·15초. 힌트는 디스크 pending에 두고 다음 primary 요청 또는 도구 경계에서 숨은 user 문맥으로 넣음(세션을 깨우지 않음). 넣은 블록은 senpi custom 메시지처럼 뒤의 primary 요청마다 같은 자리에 다시 들어감(입력 블록은 메시지 metadata, 도구 경계 블록은 `recall-steer:<sessionID>`). 재시작 뒤에는 둘 다 남고, fork에는 입력 블록만 넘어감(E58 실측). 압축이 끝나면 부모 힌트를 지움. 진단은 토스트뿐. project 입력은 bundle 6까지 꺼짐 |
| 훅 | memory reflection(step·압축 trigger, 예약, 분리된 자식 실행, worktree 커밋, 완료 전달) | `omoa:packages/omo-senpi/src/components/memory/trigger-wiring.ts`, `omoa:packages/omo-senpi/src/components/memory/reflection-wiring.ts`, `omoa:packages/omo-senpi/src/components/memory/worker/`, `omoa:packages/memory-core/src/reflection/` | 완료 | #23, #24, #25 | `src/memory/reflection-wiring.ts`, `src/memory/reflection-live.ts`, `src/memory/reflection-child.ts`, `src/memory/worker/`, `src/memory/core/reflection/` | 자식은 분리된 `opencode run`(fork는 `-s <부모> --fork`, quick은 숨은 `memory-reflection` 에이전트). 경로는 실행마다 fork 비용으로 고름. 모델은 omo 사다리와 `fallback_models`(facts 추출기는 omo `facts-model.ts` 규칙). launch는 그 run의 부모 세션 사실만 읽음(omo `launch-facts.ts`). fork는 가격이 있는 모델로 실측(E45). 값을 모르는 가격은 0. sandbox는 `auto`·`required`·`off`(Linux bwrap, macOS sandbox-exec는 이 PC에서 측정하지 못함). 완료 알림은 TUI 알림이고 전달 규칙은 omo와 같음(오너 결정). settle은 `experimental.idle` 훅. senpi-parity memory reflection. #24에서 omo 4cda6c98f2까지의 3a 수정(stale queue #15917, Windows unlink #12089, 증분 reconcile·turn 옆 복구 #12355, 모두 버린 reflection 알림)을 옮김 |
| 훅 | memory dream(idle·shutdown·pressure·manual trigger, 자동 선택, 분리된 자식 실행) | `omoa:packages/omo-senpi/src/components/memory/dream-trigger.ts`, `omoa:packages/omo-senpi/src/components/memory/dream-trigger-gates.ts`, `omoa:packages/omo-senpi/src/components/memory/dream-trigger-fire.ts`, `omoa:packages/omo-senpi/src/components/memory/dream-selector.ts`, `omoa:packages/omo-senpi/src/components/memory/dream-scoring.ts`, `omoa:packages/omo-senpi/src/components/memory/pressure-dream-admission.ts`, `omoa:packages/omo-senpi/src/components/memory/shutdown-drain.ts`, `omoa:packages/memory-core/src/reflection/assets/dream-persona.md` | 완료 | #24 | `src/memory/dream-*.ts`, `src/memory/pressure-dream-admission.ts`, `src/memory/shutdown-drain.ts`, `src/memory/memory-shutdown.ts`, `src/memory/reflection-wiring.ts`, `src/memory/session-input-watch.ts`, `src/memory/core/search/`, `src/memory/core/reflection/assets/dream-persona.md` | 기준 omo 원본 4cda6c98f2. idle은 `experimental.idle`에서 걸고 프롬프트, 실행 시작·중단 이벤트, 압축, 세션 삭제, 플러그인 정지에서 지움. fire 때 inbox 이벤트로 센 대기 입력이 없고 `session.get`의 `time.busy`·`time.idle`이 idle일 때만 시작함. 구독이 끊기거나 읽지 못하면 시작하지 않음(오너 결정 B3b-Q2, 플러그인 API에 inbox 읽기가 없음). shutdown dream은 서버가 플러그인을 끌 때의 1500 ms drain에서만(B3b-Q3). pressure는 omo와 같음. senpi-parity memory dream |
| 훅 | memory runtime retention과 repo maintenance(bind 뒤 배경 패스, host sweep) | `omoa:packages/omo-senpi/src/components/memory/memory-maintenance.ts`, `omoa:packages/omo-senpi/src/components/memory/memory-retention-pass.ts`, `omoa:packages/omo-senpi/src/components/memory/memory-runtime-retention.ts`, `omoa:packages/memory-core/src/retention/` | 완료 | #24 | `src/memory/memory-maintenance.ts`, `src/memory/memory-retention-pass.ts`, `src/memory/memory-runtime-retention.ts`, `src/memory/core/retention/`, `src/memory/reflection-wiring.ts` | 첫 사용자 입력(bind) 뒤 30초에 identity마다 12시간에 한 번 repo pack, retention, host sweep 한 조각. 플러그인 정지 drain 처음에 멈춤. host sweep은 CI에서 끔. 실행 코드는 omo와 같고 주석은 바뀜. omo와 같은 안전 위험은 senpi-parity 알려진 위험 |
| 명령 | `/dream` | `omoa:packages/omo-senpi/src/components/memory/commands/dream.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/dream-staging.ts` | 완료 | #24 | `src/memory/commands/dream.ts`, `src/memory/commands/dream-staging.ts`, `src/memory/senpi-session-projection.ts` | 결과는 TUI 알림. `--from transcript:<path>`는 senpi 세션 JSONL만 받음(오너 결정). opencode 세션은 `--conversation <세션 id>` |
| 훅 | transcript journal(세션별 `transcript.jsonl`) | `omoa:packages/omo-senpi/src/components/memory/journal-wiring.ts`, `omoa:packages/memory-core/src/journal/` | 완료 | #23 | `src/memory/journal-wiring.ts`, `src/memory/transcript.ts`, `src/memory/core/journal/` | settle(`experimental.idle`)과 압축 때 `session.context`의 메시지를 journal에 맞춤. facts 추출기와 reflection이 journal을 읽음 |
| 명령 | `/reflect` | `omoa:packages/omo-senpi/src/components/memory/commands/reflect.ts` | 완료 | #23 | `src/memory/commands/reflect.ts` | 결과는 TUI 알림 |
| 명령 | `/sleeptime` | `omoa:packages/omo-senpi/src/components/memory/commands/sleeptime.ts` | 완료 | #23, #24, #27 | `src/memory/commands/sleeptime.ts` | 결과는 TUI 알림. dream 줄과 `Dream now` 안내는 #24. people 줄(`People`, `People entries`, `People chars`)은 #27 |
| 옵션 | `memory.reflection`, `memory.soul`, `memory.dream`, `memory.runtime`, `memory.agents`, category `models`·`fallback_models`, `exclude_models` | `omoa:packages/omo-config-core/src/schema/memory.ts` | 완료 | #23, #24, #25, #28 | `src/options.ts`, `src/memory/worker/config.ts`, `src/memory/reflection-settings.ts` | 기본값과 범위는 omo 원본과 같음(`memory.dream`, `memory.runtime`은 4cda6c98f2). `memory.agents.<id>`는 reflection(max_concurrent_runs 없음), soul, nudge, facts, dream, runtime, people, recall, search, write_notice를 읽는다(people은 #27, recall·search는 #28, write_notice는 #31). `memory.write_notice.enabled`(기본 true)도 읽음. sync 등 없는 기능의 키는 보고하고 무시함 |
| 옵션 | `memory.recall`, `memory.project_scope`, `memory.search` | `omoa:packages/omo-config-core/src/schema/memory.ts` | 완료 | #28 | `src/options.ts`, `src/memory/kibitzer/settings.ts` | `memory.recall`의 키, 기본값, 범위, agent 병합은 omo와 같음(오너 결정 Q11). `project_scope`(설정 키 `projectScope`)의 `nudge`·`recall`은 bundle 6(#29)부터 프로젝트 nudge와 프로젝트 recall 입력을 켬. 둘 다 꺼지면 프로젝트 노트 읽기 grant도 없음. `search.enabled`는 omo처럼 효과 없음 |
| 훅 | memory desktop sync | `omoa:packages/omo-senpi/src/components/memory/memory-rpc-sync.ts`, `omoa:packages/omo-senpi/src/components/memory/desktop-sync/` | 제외 | — | — | 이식하지 않음(오너 결정). sync 엔진, 계정, device service, desktop 채널, 상태 RPC, sync 상태줄과 notice가 모두 없음. `memory.sync`는 보고하고 무시함. 도구 설명의 sync 문장은 원문 그대로 둠. senpi-parity memory |
| 훅 | memory post-commit mirror push(커밋마다 mirror로 push) | `omoa:packages/memory-core/src/sync/mirror.ts`, `omoa:packages/memory-core/src/memfs/hooks-scripts.ts` | 제외 | — | — | 이식하지 않음(오너 결정). 원격 백업은 `/memory-repository push`와 `/memfs sync`로만 함. senpi-parity memory |
| 훅 | people 기록(facts 사람 라우팅, 사람 카드 목록 payload) | `omoa:packages/memory-core/src/people/`, `omoa:packages/omo-senpi/src/components/memory/facts-people-payload.ts`, `omoa:packages/omo-senpi/src/components/memory/facts-batch-apply.ts` | 완료 | #27 | `src/memory/facts/facts-people-payload.ts`, `src/memory/facts/facts-batch-selection.ts`, `src/memory/facts/facts-batch-apply.ts`, `src/memory/facts/facts-run-finalize.ts`, `src/memory/facts/facts-applied-reconcile.ts`, `src/memory/core/people/`, `src/memory/core/facts/person-routing.ts` | 사람에 대한 fact는 `people/<slug>/observations.md`와 카드로 간다(omo와 같음). `memory.people.enabled: false`이면 `notes/facts`로 간다. dream 자식의 people 정책도 같은 설정을 읽는다 |
| 훅 | palace | `omoa:packages/omo-senpi/src/components/memory/palace/` | 완료 | #27, #29 | `src/memory/palace/` | people collector(`palace/people.ts`)는 #27. 나머지(generator, entry·history·reflection collector, template, styles, client-script)는 bundle 6. HTML은 `<identity>/runtime/viewers/palace-<시각>.html`(0600). sidecar 번들은 없음 |
| 명령 | `/palace` | `omoa:packages/omo-senpi/src/components/memory/palace/command.ts`, `omoa:packages/omo-senpi/src/components/memory/palace/command-runtime.ts` | 완료 | #29 | `src/memory/commands/palace.ts`, `src/memory/palace/command-runtime.ts`, `src/memory/palace/report.ts`, `src/memory/register.ts` | 명령을 실행한 세션의 identity로 뷰어를 만듦. 경로는 서버 로그에 늘 한 줄. 서버 환경이 원격(TMUX, SSH_*)이 아니면 서버에서 opener 실행, 원격이거나 실패하면 경로 info toast(오너 결정 Q5, d49) |
| 명령 | `/people` (roster·관계 그래프, `<이름>`, `--all`, `--ask`) | `omoa:packages/omo-senpi/src/components/memory/commands/people.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/people-runtime.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/people-query.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/people-render.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/people-ask.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/people-search.ts`, `omoa:packages/omo-senpi/src/components/memory/palace/people.ts` | 완료 | #27 | `src/memory/commands/people*.ts`, `src/memory/palace/people.ts`, `src/memory/palace/entry-collector.ts`, `src/memory/register.ts` | 결과는 TUI 알림, error 수준 결과는 명령 오류. `--ask`는 숨은 에이전트 `memory-people-ask`의 내부 작업 세션(persona 하나, 도구 없음, 질문 메시지 하나)에서 답한다. 대화 검색은 아래 transcript provider |
| 훅 | opencode transcript provider(대화 검색의 세션 읽기) | `omoa:packages/memory-core/src/search/senpi-session-provider.ts` | 완료 | #27, #28 | `src/memory/core/search/opencode-session-provider.ts` | #28: 내부 작업 세션(kibitzer 포함)은 hidden이 아니라 목록에서 먼저 빼고 대화도 읽지 않아서 `--include-hidden`에도 나오지 않음(오너 결정 Q10). 오너 결정 B4-Q2. `session.list`의 모든 세션과 `session.context`를 읽기만 한다. `session.context`는 8개씩 같이 부르고 목록 순서를 지킨다(오너 결정, omo는 하나씩). `session.context`는 마지막 압축 뒤의 메시지만 준다. 압축 앞의 대화는 검색하지 않는다(오너 결정 B4-Q3, senpi-parity 참고). bundle 5의 `/search`가 같은 provider를 쓴다 |
| 명령 | `/search <query> [--include-hidden]` | `omoa:packages/omo-senpi/src/components/memory/commands/search.ts` | 완료 | #28 | `src/memory/commands/search.ts`, `src/memory/commands/register.ts`, `src/memory/commands/shared.ts`, `src/tui/search.ts`, `src/tui/search-dialog.tsx`, `src/tui/feed.ts` | 인자, 순위, 스니펫, 텍스트는 omo와 같음. 50건 토스트가 12,902자·201줄이라 읽을 수 없어서 TUI는 결과 목록을 스크롤 패널로 보임(오너 결정 Q10). 결과 없음은 토스트, 오류는 명령 오류. 내부 세션과 감사 기록은 나오지 않음. omo처럼 `memory.enabled: false`에서도 동작 |
| 서브에이전트 | `memory-kibitzer`(recall 상주 내부 세션, 숨김) | `omoa:packages/omo-senpi/src/components/memory/kibitzer/sidecar-model.ts`, `omoa:packages/memory-core/src/recall/assets/kibitzer-persona.md` | 완료 | #28 | `src/memory/kibitzer/task-runtime.ts`, `src/memory/kibitzer/sidecar*.ts`, `src/memory/core/recall/assets/kibitzer-persona.md`, `src/memory/extractor.ts`, `src/server.ts` | system은 persona 원문만. 모델은 `memory.recall.category`, 시작 전에만 같은 category 후보로 넘어감(오너 결정 Q3). 주 세션 삭제·서버 stop에서 지움. 부팅 때 죽은 소유자의 세션만 지움. 자식 세대와 steer 큐는 재시작을 견디지 않음 |
| 도구 | kibitzer 자식 도구(`read`, `grep`, `session_entries`, `memory`, `nudge`, 등록 이름 `omo_kibitzer_*`) | `omoa:packages/omo-senpi/src/components/memory/kibitzer/tools/` | 완료 | #28 | `src/memory/kibitzer/tools/`, `src/memory/kibitzer/task-runtime.ts` | 자식 요청에서만 보이고 사용자 `memory`·`read`·`grep`을 덮어쓰지 않음(오너 결정 Q5). `session_entries`는 최근 512행의 정규화 커서(senpi 전체 분기 아님, Q6). 정상 한도 끝 `max_items_reached`는 `tool_budget_exceeded`와 다름 |
| 훅 | 압축된 메시지 수 `<memory_notice>` 줄 | `omoa:packages/omo-senpi/src/components/memory/prompt.ts`, `omoa:packages/omo-senpi/src/components/memory/prompt-notice.ts` | 완료 | #28 | `src/memory/recall-compacted.ts`, `src/memory/notice.ts`, `src/memory/register.ts` | 압축 전·후 문맥의 메시지 ID로 수를 쌓아 `ctx.storage`의 `recall-compacted:<sessionID>`에 둠. user·assistant 메시지와 결과가 있는 도구 part(completed, error)를 하나씩 셈(오너 결정 d47). 0이거나 수를 확정할 수 없으면 줄을 뺌. omo처럼 recall 설정과 상관없이 셈. 압축 확인부터 힌트 삭제까지를 세션마다 한 줄로 돌리고 주 요청은 그 줄을 기다린 뒤에 힌트를 꺼냄. 그래서 압축 끝 사건과 다음 주 요청 중 어느 쪽이 먼저 와도(끝 사건 경로가 아직 지우는 중이어도) 압축 전 힌트를 먼저 지움 |
| TUI | recall 진단 알림(kibitzer nudged·gate·unavailable) | `omoa:packages/omo-senpi/src/components/memory/kibitzer/notice.ts`, `omoa:packages/omo-senpi/src/components/memory/recall-notice.ts` | 완료 | #28 | `src/memory/kibitzer/notice.ts`, `src/memory/kibitzer/observe.ts`, `src/memory/recall-notice.ts` | 제목·수준·중복 제거는 omo와 같고 TUI 토스트(오너 결정 Q9). 세션 타임라인에 남지 않음. 감사 기록은 `wakes.ndjson`과 자식 대화 전체의 `child.jsonl`(비공개 권한, 파일 1 MiB 상한, omo처럼 마스킹과 항목 자르기 없는 원문, 대화 순서, 7일 retention) |
| 옵션 | `memory.people`(`enabled`, `max_entries`, `max_entry_chars`), `memory.agents.<id>.people` | `omoa:packages/omo-config-core/src/schema/memory.ts` | 완료 | #27 | `src/options.ts` | 기본값과 범위는 omo 원본과 같음(true, 40(1~100), 200(50~500)) |
| 훅 | memory·skill usage ledger | `omoa:packages/omo-senpi/src/components/memory/memory-usage-ledger.ts`, `omoa:packages/omo-senpi/src/components/memory/skills-usage-ledger.ts` | 완료 | #23 | `src/memory/memory-usage-ledger.ts`, `src/memory/skills-usage-ledger.ts`, `src/memory/register.ts` | tool `execute.before`의 memory 파일·스킬 파일 읽기를 셈(omo `tool_call`처럼 실행 전, Code Mode 안 호출 포함) |
| 훅 | `session.prompt`: memory nudge `<memory_notice>` 줄(N user turn마다 저장 리마인더) | `omoa:packages/omo-senpi/src/components/memory/nudge-wiring.ts`, `omoa:packages/omo-senpi/src/components/memory/prompt-notice.ts` | 완료 | #21 | `src/memory/nudge.ts`, `src/memory/notice.ts`, `src/memory/register.ts` | 이 세션의 마지막 memory-tool 커밋 뒤 user turn 수(`memory-turns:<sessionID>`)가 `every_user_turns` 이상이면 줄을 넣음. repo가 아직 없어도 넣음(senpi와 같음). 첫 검사는 세션 생성 시각 1시간 전부터의 커밋만 읽음(생성 시각을 읽지 못하면 제한 없이 읽음). 명령이 보낸 turn은 세지 않음 |
| 명령 | `/memory` (보기, adopt, doctor, unlock) | `omoa:packages/omo-senpi/src/components/memory/commands/memory.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/memory-unlock.ts`, `omoa:packages/memory-core/src/tools/adopt-external.ts` | 완료 | #21 | `src/memory/commands/memory.ts`, `src/memory/core/tools/adopt-external.ts` | 결과는 TUI 알림, error 수준 결과는 명령 오류(`/agreements`와 같음). `unlock`은 확인 UI가 없어 `--force`가 필요(오너 결정) |
| 명령 | `/remember` | `omoa:packages/omo-senpi/src/components/memory/commands/remember.ts` | 완료 | #21 | `src/memory/commands/turns.ts` | `session.prompt`(queue)로 `[MEMORY REQUEST]` turn을 보냄. user turn 수에 세지 않음 |
| 명령 | `/memory-init`(senpi `/init`) | `omoa:packages/omo-senpi/src/components/memory/commands/init.ts` | 완료 | #21 | `src/memory/commands/turns.ts` | opencode 기본 `/init`(AGENTS.md)과 겹쳐서 `/memory-init`으로 등록(오너 결정). 다른 안내 문구의 `/init`도 `/memory-init` |
| 명령 | `/recompile` | `omoa:packages/omo-senpi/src/components/memory/commands/recompile.ts`, `omoa:packages/omo-senpi/src/components/memory/projection-pin.ts` | 완료 | #21 | `src/memory/commands/turns.ts`, `src/memory/projection.ts` | 컴파일 캐시를 비우고 모든 세션이 다음 요청에서 HEAD로 다시 고정(refresh) |
| 명령 | `/memory-repository` (set, unset, status, push) | `omoa:packages/omo-senpi/src/components/memory/commands/memory-repository.ts`, `omoa:packages/memory-core/src/sync/mirror.ts` | 완료 | #21 | `src/memory/commands/repository.ts`, `src/memory/core/sync/mirror.ts` | push 전용 mirror. 커밋마다 push하는 hook은 없음(오너 결정). `set`의 첫 push 실패 문구는 원문 그대로(오너 결정). `status`의 push log 블록은 원문 코드 그대로이고, log를 쓰는 hook이 없어서 이 플러그인만 쓰는 repo에서는 비어 있음(오너 결정, senpi-parity) |
| 명령 | `/facts` (보기, retry) | `omoa:packages/omo-senpi/src/components/memory/commands/facts.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/facts-status.ts` | 완료 | #21 | `src/memory/commands/facts.ts`, `src/memory/commands/facts-status.ts`, `src/memory/commands/facts-failure-cause.ts`, `src/memory/commands/failure-detail.ts` | `retry`는 실패 기록을 지우고 추출을 한 번 시작 |
| 명령 | `/doctor` (`--json`, `--fix [--dry-run]`) | `omoa:packages/omo-senpi/src/components/memory/commands/doctor-runtime.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/doctor-checks.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/doctor-reservation.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/doctor-receipts.ts`, `omoa:packages/memory-core/src/audit/` | 완료 | #21, #24 | `src/memory/commands/doctor.ts`, `src/memory/commands/doctor-*.ts`, `src/memory/commands/skill-frontmatter.ts`, `src/memory/commands/tokens.ts`, `src/memory/core/audit/` | #24에서 worktrees, abandoned-runs, quarantined-runs, receipts, reservation(ghost), reflection-health, runtime-size 검사와 세션 안 `--fix [--dry-run]`을 더함. `--dry-run`은 omo처럼 reflection 잠금 복구만 미리 보임(skill frontmatter 수리는 씀) |
| 명령 | 터미널 CLI `omo doctor --fix`(reflection 잠금 복구) | `omoa:packages/omo-native/bin/lib/doctor-reflection-lock.js` | 제외 | #24 | — | 이식하지 않음(오너 결정 B3b-Q4). 같은 복구는 세션 안 `/doctor --fix`로 함. senpi-parity memory dream |
| 옵션 | `memory.nudge`(`enabled`, `every_user_turns`) | `omoa:packages/omo-config-core/src/schema/memory.ts` | 완료 | #21 | `src/options.ts` | 기본값과 범위는 senpi와 같음 |
| 명령 | `/memfs` (status, init, sync, repair, reset, backup, restore, diff, tokens) | `omoa:packages/omo-senpi/src/components/memory/commands/memfs-runtime.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/memfs-extra.ts`, `omoa:packages/omo-senpi/src/components/memory/commands/backup.ts` | 완료 | #21 | `src/memory/commands/memfs.ts` | `reset`은 `--force`, `restore`는 백업 이름 필요(확인 UI 없음, 오너 결정). `init`의 identity는 세션 바인딩으로만 정하고 바인딩이 충돌한 세션은 거부(senpi와 같음, 오너 결정). `sync`는 mirror로 push |
| 훅 | `session.prompt`: pin 뒤 변경·만료 `<memory_notice>` 줄 | `omoa:packages/omo-senpi/src/components/memory/prompt-notice.ts`, `omoa:packages/omo-senpi/src/components/memory/projection-pin.ts`, `omoa:packages/omo-senpi/src/components/memory/projection-expiry.ts` | 완료 | #21 | `src/memory/notice.ts`, `src/memory/projection.ts`, `src/memory/core/compile/changes.ts` | 사용자 메시지마다 pin을 진행하고 이 세션 밖의 변경과 pin 뒤에 지난 만료를 한 번씩 알림. pin 기록에 `noticedThrough`, `expiryNoticedThroughMs`. 알린 지점은 입력 수락 전의 `prompt` 훅에서 앞으로 감(오너 결정, senpi-parity). pin 읽기·쓰기는 memory 도구 호출과 따로 둔 세션별 pin 직렬화 안에서 함 |
| 훅 | soul 갱신 `<memory_notice>` 줄과 soul 알림 | `omoa:packages/omo-senpi/src/components/memory/soul-notice.ts`, `omoa:packages/omo-senpi/src/components/memory/prompt-notice.ts` | 완료 | #23 | `src/memory/notice.ts`, `src/memory/core/soul/watermark.ts`, `src/memory/tool.ts` | 사람에게 보이는 soul 알림은 TUI 알림(오너 결정) |
| TUI | memory 쓰기 알림 줄(write notice 렌더러) | `omoa:packages/omo-senpi/src/components/memory/memory-write-render.ts`, `omoa:packages/omo-senpi/src/components/memory/memory-notice-spec.ts` | 완료 | #31 | `src/memory/memory-notice-spec.ts`, `src/memory/write-notice.ts`, `src/memory/memory-snapshot.ts`, `src/memory/tool.ts`, `src/memory/register.ts` | 커밋한 쓰기와 거부된 쓰기마다 omo notice의 제목·why·숫자 줄을 info toast 하나로 보임(오너 결정 B3-Q6). 모델이 받는 결과는 같음. 실행 중의 `◌ Remembering` 줄은 없음(오너 결정). `memory.write_notice.enabled`와 `agents.<id>.write_notice`로 끌 수 있음 |
| 훅 | 다른 identity의 memory 파일 접근 guard | `omoa:packages/omo-senpi/src/components/memory/guard.ts`, `omoa:packages/omo-senpi/src/components/memory/guard-foreign-roots.ts`, `omoa:packages/omo-senpi/src/components/memory/policy-guard.ts` | 완료 | #22, #24, #25 | `src/memory/guard.ts`, `src/memory/guard-foreign-roots.ts`, `src/memory/guard-target.ts`, `src/memory/guard-path-resolution.ts`, `src/memory/raw-path-segments.ts`, `src/memory/register.ts` | tool `execute.before`에서 다른 identity의 memory 영역 읽기·쓰기를 omo 문구의 도구 오류로 막음(Code Mode 안 호출 포함). 자기 repo 읽기는 그대로 됨. opencode에 걷기 가지치기가 없어서 다른 identity가 있는 memory 영역을 조상 경로에서 걷는 grep·glob은 막음(오너 결정). 대상 경로는 opencode 파일 도구와 같은 규칙(`~`, `~/`, win32 드라이브 표기)으로 품. win32 장치 표기(`\\?\C:\`, `\\.\C:\`, `\\?\UNC\`)는 보통 표기로 바꿔 비교함. 후속: 관리 공유(`\\localhost\C$\…`)와 볼륨 GUID(`\\?\Volume{…}\`) 표기는 사전식으로 판정할 수 없고, 실제 Windows에서 막히는지 확인하지 않음. 파일 도구가 아니면 바인딩하지 않음. 바인딩이 없거나 실패한 세션은 두 memory 영역을 모두 막음(policy-guard). opencode `machines` 실험 플래그가 켜지면 세션 cwd와 `local:` 경로를 따르지 않으므로 플래그를 끄고 씀(플래그가 켜진 경우의 처리는 미룸). senpi-parity 참고. #24에서 omo 4cda6c98f2까지의 경로 판정 수정(symlink, 풀 수 없는 `..`, raw 경로 접두, Windows 대상)을 옮김 |
| 훅 | 프로젝트 memory 범위(project scope, 읽기 grant) | `omoa:packages/memory-core/src/identity/project-scope.ts`, `omoa:packages/memory-core/src/identity/project-scope-fs.ts`, `omoa:packages/omo-senpi/src/components/memory/project-memory-grants.ts` | 완료 | #29 | `src/memory/core/identity/project-scope.ts`, `src/memory/core/identity/project-scope-fs.ts`, `src/memory/project-memory-grants.ts`, `src/memory/guard.ts`, `src/memory/context.ts`, `src/memory/sessions.ts` | 세션 디렉터리(`ctx.location.directory`) 안의 자식 프로젝트와 링크한 프로젝트 중 memory repo가 있는 identity를 찾음(오너 결정 Q1). 손댄 프로젝트의 노트 읽기만 guard가 허용(루트, `.git`, `system/`, 디렉터리 `read`(목록)를 포함한 열거, 쓰기는 거부). 없는 노트의 `read`도 거부(opencode `read`가 비슷한 이름을 제안하기 때문, omo는 허용하고 senpi `read`가 "없음"을 돌려줌, senpi-parity). grant는 세션 삭제와 서버 중지까지 |
| 훅 | `tool.execute.after`: 프로젝트 memory nudge와 손댐 기록 | `omoa:packages/omo-senpi/src/components/memory/project-memory-nudge.ts` | 완료 | #29 | `src/memory/project-memory-nudge.ts`, `src/memory/register.ts`, `src/memory/kibitzer/index.ts` | 성공한 read/edit/write(Code Mode 안쪽 포함)가 프로젝트를 손대면 grant와 recall 입력을 만듦. 바깥 결과에 프로젝트마다 한 번 nudge text 블록(TUI에도 보임). 안쪽에서 생긴 nudge는 그 호출을 담은 바깥 `execute` 결과(`metadata.toolCalls`로 확인)에만 붙음. 병렬 execute는 각자 자기 몫을 받고, 도구 오류로 끝난 execute의 몫은 버리고 다음 손댐에서 nudge(d50). `metadata.toolCalls`에서 찾지 못하는 안쪽 손댐(배경으로 옮겨진 execute의 `toolCalls: []`과 `jobID`, 행 입력 예산을 넘어 잘린 경로)도 그 결과에는 nudge가 없고 그 프로젝트의 다음 손댐에서 nudge. 성공한 압축 뒤 다시 nudge(오너 결정 Q2, Q3) |
| 훅 | `permission.evaluate`: grant된 프로젝트 노트 읽기 허용 | — | 완료 | #29 | `src/memory/permission.ts` | grant된 프로젝트 노트를 `read`로 읽을 때 `read`·`external_directory`의 ask를 allow로 바꿈. 디렉터리 허용은 읽는 노트 파일의 디렉터리뿐. 디렉터리를 가리키는 `read`(목록)와 없는 노트의 `read`는 ask로 남음. 사용자 deny는 그대로(오너 결정 Q4) |
| 훅 | 일회성 실행 identity(transient run) | `omoa:packages/omo-senpi/src/components/memory/transient-identity.ts`, `omoa:packages/omo-senpi/src/components/memory/transient-sweep.ts`, `omoa:packages/omo-senpi/src/components/memory/transient-sweep-once.ts`, `omoa:packages/omo-senpi/src/components/memory/transient-age.ts`, `omoa:packages/omo-senpi/src/components/memory/transient-stranded.ts` | 완료 | #22 | `src/memory/transient-identity.ts`, `src/memory/transient-sweep.ts`, `src/memory/transient-sweep-once.ts`, `src/memory/transient-age.ts`, `src/memory/transient-stranded.ts`, `src/memory/sessions.ts`, `src/memory/register.ts`, `src/server.ts` | 부모가 있는 세션(서브에이전트)을 일회성 실행으로 보고 headless `opencode run`은 durable(오너 결정, omo는 headless·senpi-task 자식). memory 없는 실행 루트는 세션을 지울 때와 플러그인을 끌 때 지우고(오너 결정), 나머지는 서버마다 하루 한 번 sweep이 omo 규칙으로 정리·승격 |
| TUI | memory 읽기 표시(read classifier) | `omoa:packages/omo-senpi/src/components/memory/read-classifier-wiring.ts` | 완료 | #31 | `src/memory/read-loaded.ts`, `src/memory/read-path.ts`, `src/memory/register.ts` | `tool.execute.after`에서 memory repo 안 파일의 성공한 `read`에 `metadata.loaded`(repo 기준 경로)를 더함. opencode가 read 행 아래에 `↳ Loaded <경로>`를 그림(오너 결정). opener는 없음. Code Mode 안 read는 웹·데스크톱에만 보임 |
| 훅 | memory 영수증 읽기 알림(receipt-read guard) | `omoa:packages/omo-senpi/src/components/memory/receipt-read-guard.ts` | 완료 | #22 | `src/memory/receipt-read-guard.ts`, `src/memory/guard.ts` | provenance 영수증을 읽으면 완료된 read 결과 끝에 omo 원문 UNVERIFIED 알림을 더함(tool `execute.after`). Code Mode 호출은 스크립트가 받는 `output`의 `content` 끝에도 더함 |
| 훅 | compile 결과 디스크 캐시 | `omoa:packages/memory-core/src/compile/block-persist.ts` | 완료 | #28 | `src/memory/core/compile/block-persist.ts`, `src/memory/projection.ts`, `src/memory/memory-block-build.ts` | omo처럼 memory repo의 `.git/omo-memory-block-<sha256>.json`에 둔다. 빌드 ID는 패키지 버전과 `core/**/*.ts` 내용 해시. 서버를 다시 시작한 뒤 처음 요청에서 다시 컴파일하지 않음(실측) |

## compaction

omo 원본(senpi `c9c559e711`의 `builtin/compaction/`와 `packages/coding-agent/src/core/compaction/`)의 압축 정책이다. 이 표의 `builtin/`은 senpi `c9c559e711`이다. opencode 자체 자동 압축은 뒤의 안전망으로 남는다. 각 항목의 차이와 오너 결정은 [senpi-parity.md](senpi-parity.md#compaction)에 있다.

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 훅 | `compaction`: senpi 프롬프트로 요약 작성 | `builtin/compaction/index.ts`, `builtin/compaction/prompts.ts`, `builtin/compaction/speculative-summary.ts` | 완료 | #30 | `src/compaction/summary.ts`, `src/compaction/prompts.ts` | `session.generate`로 만들어 `result`로 준다. 요청 모양은 `generate` 훅이 senpi처럼 맞춘다(도구 정의는 Anthropic Messages 모델에서 요약할 메시지가 호출한 도구만). 턴 중간에서 자르면 senpi 코어처럼 앞 기록과 턴 앞부분을 따로 요약해 합친다. `<summary>` 블록이 없는 응답은 senpi처럼 그대로 요약으로 저장한다 |
| 훅 | task-intent 추출과 상속 | `builtin/compaction/task-intent.ts` | 완료 | #30 | `src/compaction/task-intent.ts` | `result.metadata.taskIntent`에 두고 다음 압축의 갱신 프롬프트에 넣는다 |
| 훅 | 요약 모델(compaction 에이전트 모델, 못 쓰면 세션 모델) | `builtin/compaction/speculative.ts` | 완료 | #30 | `src/compaction/summary.ts` | `experimental.model.resolve`. 대체할 때 경고 한 번 |
| 훅 | 남길 꼬리(`keepID`) | `core/compaction/compaction.ts`(`findCutPoint`), `builtin/compaction/policy.ts` | 완료 | #30 | `src/compaction/cut-point.ts`, `src/compaction/policy.ts` | 20,000 토큰, 큰 창은 5%(최대 60,000). 마지막 턴 나누기는 자동 압축만 |
| 훅 | 자동 시점(입력 때 적응형 임계, 한계 직전 밸브) | `builtin/compaction/policy.ts`, `builtin/compaction/index.ts` | 완료 | #30 | `src/compaction/register.ts`, `src/compaction/policy.ts` | `prompt` 훅에서 `session.compact`. 그 입력의 모델 호출보다 먼저 돈다. 사용량은 senpi처럼 직전 응답의 output과 reasoning을 포함한다. 큐의 플러그인 압축을 취소하면 다음 시점에 다시 요청한다 |
| 훅 | idle 압축 | `builtin/compaction/idle.ts` | 완료 | #30 | `src/compaction/register.ts` | `experimental.idle` |
| 명령 | `/compact <지시문>` | `builtin/compaction/prompts.ts`, `core/slash-commands.ts` | 완료 | #30 | `src/compaction/register.ts` | 지시문은 그 요청이 부른 수동 압축 하나에만 붙는다(inbox ID로 맞춤). opencode 자체 압축은 지시문을 가져가지 않는다. 큐의 항목을 취소하면 요청도 없어진다. TUI 자동완성의 내장 항목은 지시문 없이 압축한다 |
| 훅 | 요약 재시도와 회로 차단 | `builtin/compaction/summarization-retry.ts`, `builtin/compaction/circuit-breaker.ts` | 완료 | #30 | `src/compaction/retry.ts`, `src/compaction/breaker.ts` | 실패하거나 차단 중이면 opencode가 요약한다. 60초는 플러그인 시계로 잰다 |
| 훅 | 결정적 대체 요약 | `builtin/compaction/deterministic-fallback.ts` | 제외 | #30 | — | opencode 요약이 대신한다(오너 결정 Q6) |
| 훅 | 도구 결과 입구 상한 | `builtin/compaction/tool-admission.ts` | 완료 | #30 | `src/compaction/admission.ts` | 도구 `execute.after`. Code Mode 안쪽 호출은 바꾸지 않는다 |
| 훅 | 결정적 문맥 축소 | `builtin/compaction/context-reduction.ts`, `builtin/compaction/context-reduction-frontier.ts` | 완료 | #30 | `src/compaction/reduction.ts`, `src/compaction/frontier.ts`, `src/compaction/register.ts` | 매 주 요청의 `context` 훅. 상태는 `ctx.storage`의 `compaction-reduction:<sessionID>` |
| 훅 | 비상 가지치기 | `builtin/compaction/emergency-prune.ts`, `builtin/compaction/tool-truncation.ts` | 완료 | #30 | `src/compaction/prune.ts`, `src/compaction/register.ts` | 창의 95%. 넘치면 다음 모델 호출 전에 압축한다 |
| 훅 | 압축 뒤 파일·skill 복원 | `builtin/compaction/restoration-tracker.ts` | 완료 | #30 | `src/compaction/restoration.ts`, `src/compaction/register.ts` | 다음 입력 하나에 숨은 메시지로 |
| 훅 | 미리 요약(speculative, idle warm) | `builtin/compaction/speculative.ts`, `builtin/compaction/speculation-lead.ts` | 제외 | #30 | — | opencode background 압축이 대신하고, 그 요약도 이 플러그인의 `compaction` 훅이 만든다 |
| 훅 | 공급자 원격 압축(OpenAI) | `builtin/compaction/openai-remote.ts` | 제외 | #30 | — | opencode 공급자 기본 압축(`compaction.type: native`)이 대신한다 |
| 훅 | 에이전트 설정 복원 | `builtin/compaction/checkpoint-state.ts` | 제외 | #30 | — | opencode는 압축이 세션의 에이전트·모델 선택을 바꾸지 않는다 |
| 훅 | Claude SDK lane 정책 | `builtin/compaction/lane-policy.ts` | 제외 | #30 | — | opencode에 그 lane이 없다 |
| TUI | 압축 표시(`[compaction]`, 실패 문구) | `modes/interactive/components/compaction-summary-message.ts` | 제외 | #30 | — | opencode TUI가 압축 메시지와 실패를 그린다 |
| 훅 | todo 스냅샷 복원 | `builtin/compaction/todo-bridge.ts` | 제외 | #30 | — | 이 플러그인의 todo는 플러그인 저장소에 있어 압축으로 사라지지 않는다 |

## 리뷰어·플랜 에이전트

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 서브에이전트 | `gate-reviewer` | `omoa:packages/senpi-task/src/agents/builtin/gate-reviewer.ts` | 완료 | #11 | `src/gate-reviewer/agent.ts`, `src/gate-reviewer/prompt.ts`, `src/agents/curated.ts` | ultrawork 검토 게이트의 검토자. 읽기(작업 디렉터리 밖 포함), 명령 실행, 보고서 쓰기만 허용; `.env` 확인 규칙과 표시 이름은 없음(senpi와 같음); 프롬프트는 SUL-1.0 |
| 훅 | plan 게이트(plan-consultant·plan-reviewer 호출 조건) | `omoa:packages/senpi-task/src/agents/invocation-guard.ts`, `omoa:packages/omo-senpi/src/components/task/skill-invocation-tracker.ts` | 완료 | #15 | `src/plan-gate/guard.ts`, `src/plan-gate/tracker.ts`, `src/plan-gate/register.ts`, `src/server.ts` | `permission.evaluate`의 `subagent` 확인에서 에이전트 이름으로 판정. 사용자의 ulw-plan 요청과 `.omo/plans/*.md` 접촉이 있어야 하고, ulw-execute 뒤에는 거부. 상태는 `ctx.storage`의 `plan-gate:<sessionID>`(재시작·다시 로드·압축 뒤에도 유지)이고, 지운 세션의 키(plan-reviewer 계약의 `plan-review:<sessionID>` 포함)는 삭제 이벤트와 시작할 때의 정리(`session.get`의 core 오류 `Session.NotFoundError`로 판정)로 지움(E2E E88). 상태는 `setupPlugin`의 `planGate.stateFor`로 읽음. senpi-parity Plan 게이트 참고 |
| 서브에이전트 | `plan-consultant` | `omoa:packages/senpi-task/src/agents/builtin/plan-consultant.ts` | 완료 | #32 | `src/plan-agents/plan-consultant.ts`, `src/plan-agents/register.ts`, `src/agents/curated.ts`, `src/agents/remote-research.ts`, `src/server.ts` | omo 프롬프트(도구 이름만 `glob`, `remote_research`)와 설명. 도구 `grep`, `glob`, `read`, `lsp_*`, `remote_research`(큐레이션 읽기 전용). 모델 없음(opencode `agents.plan-consultant.model`, 없으면 호출자 모델), 호출의 `model` 허용. 숨김이고 `subagent` 설명 목록 뒤에 omo의 plan-gated 줄과 one-shot 줄을 붙임. 두 줄은 호출자가 부를 수 있는 숨긴 plan 에이전트만 따름(꺼짐, `hidden: false`, 호출자 거부는 빼고, 없으면 두 줄 없음). E2E E83, E84 |
| 서브에이전트 | `plan-reviewer` | `omoa:packages/senpi-task/src/agents/builtin/plan-reviewer.ts` | 완료 | #32 | `src/plan-agents/plan-reviewer.ts`, `src/plan-agents/register.ts` | omo 프롬프트와 설명 원문 그대로. 도구, 모델, 숨김, 목록 줄은 plan-consultant와 같음. plan-reviewer가 목록에서 빠지면 one-shot 줄도 뺀다. 프롬프트 계약과 one-shot 강제는 아래 두 행. E2E E83, E84 |
| 훅 | plan-reviewer 프롬프트 계약 | `omoa:packages/senpi-task/src/tools/task/plan-review-contract.ts`, `omoa:packages/senpi-task/src/tools/task/spawn-policy.ts` | 완료 | #33 | `src/plan-gate/review-contract.ts`, `src/plan-gate/register.ts` | `subagent`의 `execute.before`에서 게이트를 먼저 판정하고 다음에 계약을 본다. 호출자 프롬프트를 `Review the work plan at <path> for contradictions and blocking issues.` 하나로 바꾸고, 경로 둘 이상과 프로젝트 `.omo/plans` 밖의 경로는 거부하고, 경로가 없으면 세션에서 가장 많이 건드린 계획을 쓴다. 자식의 첫 프롬프트는 opencode의 첫 줄을 빼고 표준 문장만 남긴다. Code Mode 자식의 frame 프롬프트(첫 프롬프트, 재시도, frame으로 오는 `ask()`)는 모델 요청에서 frame 줄을 두고 `Task:` 뒤 본문만 같은 계약으로 바꾼다. 계약은 첫 frame에서 한 번 정해 `ctx.storage`의 `plan-review:<sessionID>`에 두고(삭제 이벤트와 시작할 때의 정리에서 지움), 부모가 나중에 다른 계획을 건드려도 바꾸지 않는다. 저장 기록은 두어서 opencode의 시도 횟수(`retries + 1`)가 그대로이다. E2E E85, E86, E87, E88 |
| 훅 | plan-reviewer one-shot | `omoa:packages/senpi-task/src/agents/interaction-policy.ts`, `omoa:packages/senpi-task/src/steering/engine-policy.ts` | 완료 | #33 | `src/plan-gate/review-contract.ts`, `src/plan-gate/register.ts` | `execute.before`에서 `sessionID`를 준 `subagent` 호출의 자식이 plan-reviewer이면(또는 자식을 plan-reviewer로 바꾸면) omo 리마인더로 거부한다. 호출자의 자식이 아닌 세션은 넘겨서 opencode가 `is not a child`로 거부한다. 다른 자식의 후속 호출은 그대로 된다. Code Mode `agent.start()` + `ask()`는 막지 않는다. E2E E85, E86 |

## workflow

omo 원본 `26b30fd7af`의 workflow 도구이다. 이 표의 `omoa:`는 그 커밋이다. 엔진과 바꾼 내용은 [senpi-parity.md](senpi-parity.md#workflow-엔진)에 있다.

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 도구 | `workflow` | `omoa:packages/senpi-task/src/dag/`, `omoa:packages/senpi-task/src/manager/`, `omoa:packages/omo-senpi/src/components/task/dag-*.ts` | 진행 중 | #35, #36 | `src/workflow/engine/`, `src/workflow/adapter/`, `src/workflow/runtime/`, `src/workflow/tool/`, `src/workflow/register.ts` | 엔진은 바꾸지 않고 복사함(#35). TaskManager는 opencode 세션 어댑터(노드 = parentID 없는 세션, 모델별 slot 기본 5). 동작 11개, 직접 호출과 Code Mode. `load_skills` 스냅샷과 `missing_skill` 진단. E2E E92~E101. `/dag`와 footer 줄은 다음 PR |
| 옵션 | `task.dag.*`, `task.default_concurrency`, `task.state_dir` | `omoa:packages/omo-config-core/src/schema/task.ts` | 진행 중 | #36 | `src/options.ts`, `src/workflow/engine/store/state-dir.ts` | 이름과 기본값이 omo와 같음(run 64노드, 세션 16 run, 7일 보존, 모델별 5). `default_concurrency: 0`은 omo처럼 제한 없음. `task.dag.history_max_limit`, `max_prompt_bytes`도 읽음. 상태 위치는 omo 규칙(`~/.omo/agent/projects/<key>/senpi-task`). `heartbeat_ms`는 읽지만 쓰는 곳이 없음 |
| 훅 | workflow 재시작 복구와 run 완료 깨우기 | `omoa:packages/omo-senpi/src/components/task/dag-runtime-recovery.ts`, `dag-runtime-shutdown.ts`, `dag-wake.ts` | 진행 중 | #36 | `src/workflow/register.ts`, `src/workflow/adapter/recovery.ts`, `src/workflow/runtime/dag-runtime-recovery.ts`, `src/workflow/runtime/dag-wake.ts` | 플러그인 시작 때 끊긴 노드를 같은 세션에 다시 프롬프트하고 run을 pid lease 규칙으로 잇는다(E97). 종료 때 run을 멈춤. run이 끝나거나 멈출 때 부모 세션에 synthetic 메시지 하나(E98). 전송이 실패하면 한 번 다시 보내고, 부모 모델을 읽지 못하면 기본 지시문을 씀. workflow 등록이 실패하면 이미 켬 기능을 끔 |
| 훅 | workflow 사용자 Stop/Resume(`user_stop` 일시정지) | `omoa:packages/omo-senpi/src/components/task/dag-run-pause-source.ts`, `dag-runtime-pause-wiring.ts` | 미정 | — | — | 아직 parity에 고려되지 않음, 고려해야 할 사항(오너 결정). opencode에는 Stop/Resume 짝이 없음. `/dag`(PR 3) 뒤 별도 PR에서 실측과 함께 진행 |

## 미정

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | 비고 |
|---|---|---|---|---|---|---|
| 도구 | `monitor` | `builtin/terminal/` | 미정 | — | — | 명령·파일·세션 변화 구독. #11의 ultrawork 지시문은 대신 셸 `background: true`의 until 게이트를 안내함. 없는 기능(줄 필터 이벤트, 다른 세션 감시, persistent)은 senpi-parity Ultrawork 참고 |
| 훅 | notepad(작업 메모 파일 규약) | `omoa:packages/omo-senpi/src/components/ultrawork/` | 완료 | #11 | `skills/ultrawork/SKILL.md` | 지시문의 규칙으로만 있음. 전용 도구는 없음 |
| 도구 | team (`team_create` 등) | `omoa:packages/senpi-task/src/tools/team/` | 미정 | — | — | #11의 ultrawork 지시문에서 team 문단을 뺌. 다른 에이전트가 필요한 기능을 만들 때 위임 방식을 다시 정함 |
| 옵션 | category 라우팅(category 서브에이전트 9개, `categories` 옵션) | `omoa:packages/senpi-task/src/category/`, `omoa:packages/senpi-task/src/tools/task/description.ts` | 완료 | #16, #25 | `src/category/definitions.ts`, `src/category/register.ts`, `src/options.ts`, `src/server.ts`, `skills/ultrawork/SKILL.md`, `src/ultrawork/directive.ts` | senpi category마다 opencode 서브에이전트 하나(설명 + callerGuidance). 모델은 `categories.<이름>.model`, 없으면 메인 세션 모델. 모델 게이트와 fallback 체인은 없음. 새 자식의 첫 프롬프트에 senpi의 일반 category 문구와 `prompt_append`를 붙임. `disable`, `description`, `tools`도 받음. ultrawork 지시문과 fan-out 리마인더의 category 문장을 되돌림. senpi-parity Category 라우팅 참고 |
| 도구 | `eval` | `senpi:packages/senpi-codemode/src/` | 미정 | — | — | opencode에는 자체 Code Mode가 있음. README의 Install 절은 opencode 실험 플래그 `full_codemode`·`codemode_repl`을 켜도록 권장함 |

## ulw 세션: omo 훅·도구

omo ulw 개발 세션에서 동작하는 omo-senpi 컴포넌트 중 위 표에 행이 없는 항목이다. 컴포넌트 목록은 `omoa:packages/omo-senpi/src/extension/component-list.ts`에 있다. 아래 원본 위치의 `components/`는 `omoa:packages/omo-senpi/src/components/`이다.

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | opencode 대체 | 추천 | 비고 |
|---|---|---|---|---|---|---|---|---|
| 훅 | todo fan-out 리마인더 | `components/todo-fanout-reminder/` | 완료 | #12 | `src/todo/fanout-reminder.ts`, `src/ultrawork/directive.ts`, `src/ultrawork/inject.ts` | 없음: `opencode:packages/core/src/tool/plugin/todo.ts`는 목록만 관리함 | 이식: 작은 리마인더 하나이고 이미 있는 todo 훅과 ultrawork 훅에 붙음 | ultrawork가 켜진 세션에서 처음 작업을 추가한 todo 결과(`init`·`append`)에 위임 판단 리마인더를 별도 text 블록으로 붙임. tool `execute.after` 훅이 저장하는 결과를 바꿈. "이미 줬음" 기록은 메모리 Set이고 압축이 끝나거나 세션을 지우면 지움. 붙일 때 서버 로그에 한 줄을 남김. senpi-parity 참고 |
| 옵션 | `omo-senpi-todo-fanout-reminder-disabled` | `components/todo-fanout-reminder/` | 완료 | #12 | `src/options.ts`, `src/server.ts` | 없음: opencode에는 senpi 플래그가 없음 | 이식: 리마인더만 끄는 스위치 | 플러그인 옵션 `todo_fanout_reminder: false`. ultrawork 키워드는 그대로 둠. README 옵션 표 참고 |
| 훅 | 스킬 포인터(입력 키워드로 스킬 안내) | `components/skill-pointers/` | 미정 | — | — | 없음: `opencode:packages/core/src/tool/plugin/skill.ts`는 모델이 설명을 보고 부름. 입력 키워드 감지는 없음 | 보류: 가리킬 번들 스킬을 먼저 정해야 함 | `mass ulw`, `ulw-research` 등 |
| 명령 | `/<스킬>`을 `/skill:<스킬>`로 바꿈 | `components/skill-commands/` | 완료 | #34 | `src/skills/command.ts`, `src/server.ts` | 일부만: `opencode:packages/tui/src/component/dialog-skill.tsx`(스킬 선택 창), `opencode:packages/core/src/session/command.ts`(프롬프트 `skills` 입력) | 이식: 스킬 문구가 쓰는 명령임 | `/ulw-plan`, `/ulw-execute` 두 명령만(오너 결정). 인자를 텍스트로, 그 스킬을 첨부로 담은 프롬프트를 같은 세션에 보냄. plan 게이트는 이것을 사용자 요청으로 셈. 같은 이름의 사용자 명령이 이김(omo와 같음, E2E E91). 자동 완성의 argument-hint는 제외(opencode 명령 정보에 자리 없음). E2E E89 |
| 옵션 | 번들 스킬 제공과 `disabled_skills` | `components/bundled-skills/` | 미정 | — | — | 일부만: `opencode:packages/core/src/skill/discovery.ts`가 스킬 디렉터리를 찾음. 끄기 목록은 없음 | 이식: 번들 스킬을 하나라도 옮기면 이 경로가 필요함 | `resources_discover`로 스킬 경로를 추가함. #11은 `skill.transform`으로 스킬 3개를 실음(`src/skills/register.ts`). `disabled_skills`는 아직 없음 |
| 훅 | ulw-loop 계속 진행·상태 표시 | `components/ulw-loop/` | 미정 | — | — | 일부만: `opencode:packages/core/src/plugin/goal.ts`(내장 `/goal` 계속 진행) | 보류: 이 플러그인의 goal이 계속 진행을 이미 함. ulw-loop 스킬을 옮긴 뒤 차이를 다시 봄 | `agent_end`·`tool_result`에서 다음 단계를 넣음 |
| 훅 | ulw-execute 계속 진행 | `components/ulw-execute-continuation/` | 미정 | — | — | 없음: `opencode:packages/core/src/plugin/goal.ts`는 goal만 보고 계획(Boulder) 상태는 읽지 않음 | 보류: ulw-execute 스킬과 함께 정함 | 계획 실행 중에 턴이 끝나면 다음 작업을 넣음 |
| 훅 | 승인 질문을 필수로 함(question-gates) | `components/question-gates/` | 제외 | #34 | — | 대체됨: `opencode:packages/core/src/tool/plugin/question.ts`, `opencode:packages/core/src/form.ts`. 질문에 시간 제한이 없고, 사용자가 닫으면 도구가 실패함 | 제외: opencode 질문은 답이 없으면 진행하지 않음 | 머리말이 `Approval`·`승인` 등이면 `required: true`를 넣음. ulw-plan 문구에서 `required`와 대기 플래그를 뺐고 취소 결과는 바꾸지 않음(오너 결정). E2E E90 |
| 훅 | 근거 없는 완료 주장 기록(claim-receipt) | `components/claim-receipt/` | 미정 | — | — | 없음 | 보류: 기본값은 기록만 하는 shadow 모드임. 모델에 보이는 안내는 플래그로만 켬 | 검사 없이 "통과"를 말한 문장을 찾음. 이식할 때 압축에서 nudge epoch를 초기화하는 반응(`omoa:packages/omo-senpi/src/components/claim-receipt/index.ts:182-185`)도 같이 넣는다 |
| 훅 | 편집 뒤 주석 검사(comment-checker) | `components/comment-checker/` | 완료 | #13 | `src/comment-checker/hook.ts`, `src/comment-checker/runner.ts`, `src/comment-checker/resolver.ts`, `src/server.ts` | 없음 | 이식: 편집 결과 훅 하나이고 외부 바이너리를 그대로 씀 | `write`·`edit`·`patch` 뒤 경고를 결과에 붙임. 바이너리는 `@code-yeongyu/comment-checker` 0.8.2 의존성에서 옴. 실행 중 다운로드는 없음. 폐쇄망 준비는 `docs/comment-checker-closed-network.md`. senpi-parity Comment checker 참고 |
| 훅 | 편집 뒤 포매터 실행 | `components/formatter/formatter.ts`, `components/lsp/index.ts` | 제외 | — | — | 대체됨: `opencode:packages/core/src/formatter.ts`, `opencode:packages/core/src/formatter/builtins.ts`, `opencode:packages/core/src/file-write.ts` | 제외: opencode가 파일을 쓴 뒤 포매터를 실행함 | biome, prettier, rustfmt, gofmt, ruff 등 |
| 훅 | git 스킬에 커밋 꼬리말 지시 붙임(git-master) | `components/git-master/` | 미정 | — | — | 없음 | 보류: git 스킬을 옮긴 뒤 정함. 기본 꼬리말은 omo 링크임 | git 스킬 `read` 결과에 붙음 |
| 훅 | `gh` 실행 뒤 github 스킬 리마인더 | `components/github-cli-reminder/` | 미정 | — | — | 없음 | 보류: github 스킬을 옮기는지에 따름 | 에이전트 실행마다 최대 한 번 |
| 훅 | 모델 거부 뒤 architect 위임 지시(fallback-architect) | `components/fallback-architect/` | 미정 | — | — | 없음: `opencode:packages/core/src/model-retry.ts`는 같은 모델로 재시도만 함 | 보류: category 라우팅(#16)에는 모델 fallback이 없음. 모델 fallback이 먼저 필요함 | 숨은 메시지로 넣음 |
| 도구 | 내장 MCP 서버(`context7`, `grep_app`) | `components/builtin-mcps/` | 미정 | — | — | 일부만: `opencode:packages/core/src/mcp/`는 설정한 원격 MCP를 연결함. 기본 서버는 없음 | 이식: 플러그인 설정 훅에서 서버 두 개를 추가하면 됨 | 처음 호출할 때 연결함 |
| 훅 | init-deep 실행 제안(init-deep-advisor) | `components/init-deep-advisor/` | 미정 | — | — | 일부만: `opencode:packages/core/src/plugin/command.ts`의 `/init`(AGENTS.md 설정 안내) | 보류: init-deep 스킬을 정한 뒤 | 첫 프롬프트에서 AGENTS.md와 코드의 차이를 보고 제안함 |
| 도구 | JS 커널 `process.exit` 보호(js-kernel-guard) | `components/js-kernel-guard/` | 미정 | — | — | 없음 | 제외: senpi `eval` JS 커널 전용이고 opencode Code Mode에는 이 커널이 없음 | eval 전용 도구의 prelude |

## ulw 세션: senpi 내장 기능

senpi가 모든 세션에서 켜는 builtin 확장 중 ulw 세션의 동작을 바꾸는 항목이다.

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | opencode 대체 | 추천 | 비고 |
|---|---|---|---|---|---|---|---|---|
| 훅 | 규칙 파일 정적 주입(rules, static) | `builtin/rules/` | 미정 | — | — | 일부만: `opencode:packages/core/src/instruction-discovery.ts`, `opencode:packages/core/src/config/plugin/instruction.ts`(AGENTS.md, CLAUDE.md, 설정의 `instructions`) | 보류: opencode 지시문으로 대부분 됨. senpi 규칙 파일 형식이 필요한지 먼저 정함 | `pi-rules-mode` 기본값 `both` |
| 훅 | 규칙 파일 동적 주입(rules, dynamic) | `builtin/rules/`, `builtin/rule-activation/` | 미정 | — | — | 없음: opencode 지시문은 세션 단위이고 도구가 다룬 경로로 고르지 않음 | 보류: 정적 주입을 정한 뒤 | 도구가 다룬 경로에 맞는 규칙을 live context에 넣음 |
| 훅 | 하위 디렉터리 AGENTS.md 주입(nested-agents-md) | `builtin/nested-agents-md/` | 제외 | — | — | 대체됨: `opencode:packages/core/src/tool/plugin/read.ts`가 `read` 뒤에 `opencode:packages/core/src/session/instructions.ts`로 파일 디렉터리부터 위로 AGENTS.md(없으면 CLAUDE.md)를 찾아 synthetic 메시지로 세션마다 한 번 넣음 | 제외: opencode 기본 기능이 같은 일을 함(오너 결정) | 주입 위치·자르기·CLAUDE.md 대체가 omo와 다름. senpi-parity Nested AGENTS.md 참고. E31로 확인 |
| 훅 | 같은 도구 호출 반복 감지(loop-guard) | `builtin/loop-guard/` | 완료 | #14 | `src/loop-guard/hook.ts`, `src/loop-guard/detectors.ts`, `src/loop-guard/escalation.ts`, `src/loop-guard/notice.ts`, `src/loop-guard/policy.ts`, `src/loop-guard/similarity.ts`, `src/loop-guard/tracker.ts`, `src/server.ts` | 없음: `doom_loop` 권한 키는 `opencode:packages/core/src/v1/config/permission.ts`(v1 설정)에만 있음. v2 core에는 감지기가 없음 | 이식: 반복 호출을 리마인더와 차단으로 끊음 | tool `execute.before`에서 리마인더(steer synthetic), 차단(훅 오류), 턴 끊기(`session.interrupt`)와 회복 메시지. 기준과 텍스트는 senpi와 같음. senpi-parity Loop guard 참고 |
| 훅 | 스트림 규칙 감지와 재시도(ttsr) | `builtin/ttsr/` | 미정 | — | — | 없음 | 보류: opencode 플러그인 훅에 스트림을 끊는 지점이 있는지 먼저 확인함 | 출력 붕괴, 제어 토큰 누출 |
| 옵션 | 설정 기반 명령 훅(hooks, PreToolUse 등) | `builtin/hooks/` | 미정 | — | — | 일부만: opencode에는 플러그인 훅 API(`opencode:packages/plugin/src/`)만 있음. 설정 파일의 명령 훅은 없음 | 제외: opencode 사용자는 플러그인으로 같은 일을 함 | 프로젝트 훅은 신뢰 해시로 확인함 |
| 도구 | `look_at`(비전 모델에 위임) | `builtin/look-at/` | 미정 | — | — | 없음 | 보류: 이미지 입력을 받지 않는 모델에서만 필요함 | |
| 도구 | `tool_search`(지연 도구 검색) | `builtin/tool-search/` | 미정 | — | — | 없음 | 보류: opencode 도구 노출 방식과 함께 봄 | MCP 도구도 같은 목록에 들어감 |

## ulw 세션: 번들 스킬

omo-senpi가 싣는 스킬이다. `omoa:packages/omo-senpi/skills/`의 스킬과, `omoa:packages/omo-senpi/plugin/scripts/sync-skills.mjs`가 복사하는 `omoa:packages/shared-skills/skills/`의 스킬이 있다. 아래 원본 위치의 `senpi-skills/`는 앞의 경로, `shared-skills/`는 뒤의 경로이다. 두 곳에 같은 이름이 있으면 `senpi-skills/`를 적는다. opencode `skill` 도구(`opencode:packages/core/src/tool/plugin/skill.ts`)는 스킬을 불러올 수 있다. 이 표의 `없음`은 opencode에 같은 내용의 스킬이 없다는 뜻이다.

| 종류 | 이름 | senpi 원본 위치 | 상태 | PR | 구현 파일 | opencode 대체 | 추천 | 비고 |
|---|---|---|---|---|---|---|---|---|
| 스킬 | `ultrawork` | `senpi-skills/ultrawork/` | 완료 | #11 | `skills/ultrawork/SKILL.md`, `src/skills/register.ts` | 없음 | 이식: senpi처럼 스킬 본문이 지시문이고 키워드 훅도 같은 본문을 넣음 | 스킬을 불러온 기록에는 키워드 훅이 다시 넣지 않음. senpi-parity 참고 |
| 스킬 | `ulw-plan` | `senpi-skills/ulw-plan/` | 완료 | #34 | `skills/ulw-plan/`(SKILL.md, references 4개, scripts 2개), `src/skills/register.ts` | 없음 | 이식: plan-consultant·plan-reviewer(#32)와 한 묶음임 | omo 원문에서 senpi 도구 이름만 opencode 도구로 바꿈. `Senpi Harness Tool Compatibility` 절을 뺌. 승인 질문의 `required`·대기 플래그를 뺌. 계획 템플릿의 증거 경로는 `.omo/evidence/task-<N>-<slug>.<ext>`. ultrawork 지시문의 ulw-plan 문장을 되돌림. E2E E89, E90 |
| 스킬 | `ulw-execute` | `shared-skills/ulw-execute/` | 진행 중 | #11 | `skills/ulw-execute/SKILL.md`, `src/skills/register.ts` | 없음 | 이식: ulw-plan 계획을 실행하는 짝임 | 이식 중이어서 #11은 초안을 실음. frontmatter는 원문 그대로. **원문 복원 또는 구현 필요** |
| 스킬 | `ulw-loop` | `senpi-skills/ulw-loop/` | 진행 중 | #11 | `skills/ulw-loop/SKILL.md`, `src/skills/register.ts` | 일부만: `opencode:packages/core/src/plugin/goal.ts`(내장 `/goal`) | 이식: gate-reviewer(#11)와 한 묶음임 | 이식 중이어서 #11은 초안을 실음. frontmatter는 원문 그대로. **원문 복원 또는 구현 필요** |
| 스킬 | `review-work` | `shared-skills/review-work/` | 미정 | — | — | 없음 | 이식: gate-reviewer(예정)를 쓰는 검토 절차임 | |
| 스킬 | `mass-ulw` | `senpi-skills/mass-ulw/` | 미정 | — | — | 없음 | 보류: 의존하는 workflow 도구가 없음 | |
| 스킬 | `ulw-research` | `senpi-skills/ulw-research/` | 미정 | — | — | 없음 | 보류: team 도구(미정)가 필요함 | |
| 스킬 | `hyperplan` | `senpi-skills/hyperplan/` | 미정 | — | — | 없음 | 보류: team 도구(미정)가 필요함 | |
| 스킬 | `init-deep` | `senpi-skills/init-deep/` | 미정 | — | — | 일부만: `opencode:packages/core/src/plugin/command.ts`의 `/init` | 보류: `/init`과의 차이를 먼저 봄 | |
| 스킬 | `ast-grep` | `shared-skills/ast-grep/` | 완료 | #11 | `skills/ast-grep/`, `src/skills/register.ts` | 없음 | 이식: 이미 있는 `ast_grep_*` 도구의 사용 지침임 | 모든 파일을 바꾸지 않고 실음(MIT) |
| 스킬 | `git` | `shared-skills/git/` | 미정 | — | — | 없음 | 이식: 커밋·worktree 지침이고 전용 도구가 필요 없음 | |
| 스킬 | `github` | `shared-skills/github/` | 미정 | — | — | 없음 | 보류: 전용 Bun SDK에 의존함 | |
| 스킬 | `debugging` | `shared-skills/debugging/` | 미정 | — | — | 없음 | 이식: 절차 문서이고 `eval`이 필요 없음 | |
| 스킬 | `programming` | `shared-skills/programming/` | 미정 | — | — | 없음 | 이식: 언어별 규칙 문서이고 도구 의존이 없음 | |
| 스킬 | `refactor` | `shared-skills/refactor/` | 미정 | — | — | 없음 | 이식: 절차 문서이고 서브에이전트 도구만 씀 | |
| 스킬 | `remove-ai-slops` | `shared-skills/remove-ai-slops/` | 미정 | — | — | 없음 | 이식: 절차 문서이고 서브에이전트 도구만 씀 | |
| 스킬 | `eval-integrity` | `shared-skills/eval-integrity/` | 미정 | — | — | 없음 | 이식: 판단 기준 문서이고 도구 의존이 없음 | |
| 스킬 | `frontend` | `shared-skills/frontend/` | 미정 | — | — | 없음 | 보류: 브라우저 캡처 도구에 의존함 | |
| 스킬 | `visual-qa` | `shared-skills/visual-qa/` | 미정 | — | — | 없음 | 보류: 브라우저·터미널 캡처 도구에 의존함 | |
| 스킬 | `browser` | `shared-skills/browser/` | 미정 | — | — | 없음 | 보류: omowright와 `eval` JS 커널에 의존함 | |
| 스킬 | `ultimate-browsing` | `shared-skills/ultimate-browsing/` | 미정 | — | — | 없음 | 제외: senpi 브라우저 스택 전용임 | |
| 스킬 | `lsp-setup` | `shared-skills/lsp-setup/` | 미정 | — | — | 없음 | 보류: opencode LSP 설정 방식과 맞는지 먼저 봄 | |
| 스킬 | `coding-agent-sessions` | `shared-skills/coding-agent-sessions/` | 미정 | — | — | 없음 | 보류: 전용 SDK에 의존함 | |
| 스킬 | `data-scientist` | `shared-skills/data-scientist/` | 미정 | — | — | 없음 | 보류: 상주 커널(DuckDB, Polars)에 의존함 | |
| 스킬 | `give-me-tips` | `senpi-skills/give-me-tips/` | 미정 | — | — | 없음 | 제외: senpi TUI 팁 전용임 | |
| 스킬 | `onboarding` | `senpi-skills/onboarding/` | 미정 | — | — | 없음 | 제외: omo 첫 설정 안내 전용임 | |
| 스킬 | `omo-relay` | `senpi-skills/omo-relay/` | 미정 | — | — | 없음 | 제외: omo 계정의 relay 전용임 | |
| 스킬 | `visualize` | `senpi-skills/visualize/` | 미정 | — | — | 없음 | 제외: omo 스레드의 HTML 미리보기 전용임 | |
| 스킬 | `x-search` | `omoa:packages/omo-senpi/src/components/x-search/skill/` | 미정 | — | — | 없음 | 제외: xAI 연결과 `x_search` 도구 전용임 | |
