# senpi parity

이 문서는 이 플러그인의 todo와 goal을 senpi 커밋 `fd94da8ccd`(`packages/coding-agent/src/core/extensions/builtin/todotools`와 `.../goal`)와 비교한다. 기준 버전은 opencode 2.5.1이다.

- **match**: 텍스트 또는 규칙이 같다.
- **adapted**: 의도는 같다. opencode v2 플러그인에 맞게 형태를 바꾸었다. 바꾼 내용은 이유 열에 있다.
- **skipped**: 가져오지 않았다. 그 이유는 이유 열에 있다.

## Todo

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `prompt.ts` `TODO_TOOL_DESCRIPTION` | `src/todo/prompt.ts` | match | 원문 그대로이다. `test/fixtures/senpi-prompts.json`에 배포본 사본이 있다. |
| `prompt.ts` `TASK_MANAGEMENT_SECTION`(기본 "diet" 섹션) | `src/todo/prompt.ts`, `src/todo/system.ts` | match | 도구 목록에 `todo`가 있는 모든 요청의 시스템 프롬프트에 추가한다. |
| `prompt.ts` `FULL_TASK_MANAGEMENT_SECTION`, `presetOwnsTodoRules` | 없음 | skipped | 둘 다 senpi 프롬프트 프리셋에 의존한다. opencode에는 프리셋이 없다. 그래서 기본 섹션을 적용한다. |
| `prompt-preset/contract.ts` `presetFirstTurnPlanDefault`(`PLAN_AFTER_READING_PRESETS`: gpt-6.2, gpt-6-astra, gpt-5.6, gpt-5.5, gpt-5.4, gpt-5.3-codex, gpt-5.2, gpt-5, deepseek-v4-1-flash에서 첫 턴 리마인더를 기본으로 끔) | 없음 | skipped | senpi 프롬프트 프리셋에 의존한다. opencode에는 프리셋이 없다. 그래서 모든 모델에서 첫 턴 리마인더를 켠다. |
| `tools/todo.ts` 매개변수 스키마와 필드 설명 | `src/todo/prompt.ts` | match | JSON Schema의 필드와 문구가 같다. `op`는 선택 필드로 둔다. 그래서 `op`가 없는 호출도 추론할 수 있다. |
| `tools/todo.ts` 프롬프트 스니펫과 가이드라인 | `src/todo/prompt.ts`, `src/todo/system.ts` | adapted | opencode에는 도구별 가이드라인 슬롯이 없다. 그래서 가이드라인은 `## todo` 아래의 섹션 뒤에 둔다. |
| `normalize.ts` `prepareTodoArguments`(스키마 검증 전) | `src/todo/tool.ts`, `src/todo/normalize.ts` | adapted | 도구 `execute.before` 훅에서 실행한다. opencode는 입력을 검증하기 전에 이 훅을 실행한다. |
| `normalize.ts` `normalizeTodoParams`(op 추론, 별칭, 빈 패딩) | `src/todo/normalize.ts` | match | 바꾸지 않고 가져왔다. |
| `fuzzy-match.ts`, `todo-resolution.ts`(`[auto-matched]`, "Did you mean") | `src/todo/fuzzy.ts`, `src/todo/operations.ts` | match | 모호성 힌트는 `/todo edit` 대신 `/todo`를 안내한다. `/todo edit`는 가져오지 않았다. |
| `todo-operations.ts`(init의 중복 병합, 단계 없는 append) | `src/todo/operations.ts` | match | 바꾸지 않고 가져왔다. |
| `todo-query.ts` | `src/todo/operations.ts`, `src/todo/state.ts` | match | 바꾸지 않고 가져왔다. |
| `todo-format.ts` `formatSummary`(`Ask:` / `Now:` / `Next:`) | `src/todo/rendering.ts` | match | 모든 결과와 오류는 이 세 줄로 시작한다. |
| `todo-format.ts` 핸드오프 신호 | 없음 | skipped | 이 신호는 senpi 프롬프트의 Ask / For you 핸드오프 블록을 가리킨다. opencode 프롬프트에는 이 블록이 없다. senpi도 이 블록이 없는 프롬프트에는 신호를 보내지 않는다. |
| `todo-ask.ts` `captureListAsk` | `src/todo/ask.ts` | adapted | opencode 사용자 메시지를 읽는다. 첫 목록은 첫 요청에 연결한다. 이후 목록은 가장 새 요청에 연결한다. 목록은 플러그인 저장소에 있다. 그래서 압축 후 복원 요청은 필요 없다. |
| `todo-storage.ts`(브랜치 엔트리) | `src/todo/reader.ts` | adapted | 목록은 assistant 메시지마다 플러그인 저장소에 저장한다. 그래서 되돌리기, 포크, 압축 후에도 목록이 일관된다. |
| `first-turn.ts` `FIRST_TURN_REMINDER` | `src/todo/first-turn.ts` | match | 원문 그대로이다. |
| `first-turn.ts` 게이트(첫 입력 요청, 질문·감탄문이 아님, 합성 입력 뒤가 아님) | `src/todo/first-turn.ts` | adapted | `context` 훅이 세션의 모든 요청에서 첫 요청 바로 뒤에 리마인더를 둔다. 이것은 senpi에서 저장된 리마인더가 기록에 남는 방식과 같다. 무장 결정은 `ctx.storage`의 `first-turn:<sessionID>`에 둔다. 그래서 senpi처럼 서버를 다시 시작해도 리마인더가 남는다(E2E E28). 세션을 지우면 키도 지운다. |
| `first-turn.ts` 강제 `tool_choice` | 없음 | skipped | opencode 2.5.1 요청 옵션에는 tool choice가 없다. 그래서 리마인더만 모델을 유도한다. |
| `todo.firstTurnPlan` 설정, print/json 모드 게이트 | 없음 | skipped | opencode에는 이것을 위한 플러그인 설정과 실행 모드 신호가 없다. |
| `commands.ts` `/todo` view, append, start, done, drop, rm, help | `src/todo/command.ts` | adapted | 출력은 TUI 토스트이다. 사용자가 목록을 편집하면 senpi의 숨은 모델 안내를 합성 메시지로 남긴다. 이 메시지는 다음 턴까지 기다린다. |
| `commands.ts` `/todo edit`, `copy`, `export`, `import` | 없음 | skipped | 서버 플러그인에는 에디터 오버레이와 클립보드가 없다. 또 서버 플러그인은 여러 디렉터리를 처리한다. 그래서 `TODO.md`의 기준 경로를 하나로 정할 수 없다. |
| `markdown.ts` | `src/todo/markdown.ts` | adapted | `/todo`가 사용하는 `phasesToMarkdown`만 가져왔다. 파서는 가져오지 않은 동사에만 사용되었다. |
| `todo-widget.ts`, `todo-widget-component.ts` | `src/tui/sidebar.tsx`, `src/tui/rows.ts` | adapted | opencode 사이드바의 Todo 블록이 활성 단계와 그 작업을 보여 준다. |
| `session-working.ts`(일시정지 제목) | 없음 | skipped | senpi의 세션 활성 감시기가 필요하다. |
| `native-todo-mirror.ts`(Cursor `todos`) | 없음 | skipped | Cursor 공급자 전용이다. |
| 다른 프로세스("hands")에서 실행한 todo 결과 채택 | 없음 | skipped | opencode에는 원격 도구 실행이 없다. |

## Goal

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `transitions.ts` | `src/goal/transitions.ts` | match | 출처별 허용 전환과 오류가 같다. |
| `todo-gate.ts` 완료 오류, `todoResultAddsOpenTasks` | `src/goal/gate.ts` | match | 텍스트가 같다. `test/fixtures/senpi-todo-gate.json`에 그 텍스트가 있다. |
| `todo-gate.ts` 오래된 goal 리마인더 | `src/goal/gate.ts` | adapted | 새 goal이 완료된 goal을 "대체한다"고 안내한다. 이 플러그인은 goal을 보관하지 않는다. |
| `validation.ts` 4,000 코드 포인트 상한, 가장 가까운 공백에서 자름 | `src/goal/validation.ts` | match | 상한과 되돌아보기 범위가 같다. |
| `validation.ts` 전체 목표를 담은 사이드 파일 | `src/goal/validation.ts`, `src/goal/tools.ts` | adapted | 표시와 안내는 전체 텍스트를 보관하지 않는다고 알린다. 모델은 플러그인 저장소를 읽을 수 없다. |
| `tool-registration.ts` `update_goal`, `get_goal` 설명과 검사 | `src/goal/tools.ts` | match | 텍스트와 이유 규칙이 같다. |
| `tool-registration.ts` `create_goal` 설명 | `src/goal/tools.ts` | adapted | 사이드 파일과 보관 문구를 뺀다. |
| `prompt.ts` 계속 진행 프롬프트 | `src/goal/prompt.ts` | adapted | 텍스트가 같고 권한 제외 조항을 포함한다. `stop_session` 항목은 뺀다(그 도구가 없다). opencode의 `question` 도구를 안내한다. |
| `prompt.ts` GPT-6 Astra 프롬프트 | `src/goal/prompt.ts` | match | 세션의 모델 id로 고른다. 이때 senpi의 매처를 사용한다. |
| `prompt.ts` 일반 정체 안내 | `src/goal/prompt.ts` | match | 텍스트가 같다. |
| `prompt.ts` 활성 채널용 정체 안내 | 없음 | skipped | 이 안내는 senpi 도구(`bash_output`, `task_output`, `eval`)를 안내한다. |
| `prompt.ts` 출력 길이 복구 프롬프트 | 없음 | skipped | 길이 때문에 잘린 응답을 보는 플러그인 훅이 없다. |
| `todo-owed-backstop.ts` 리마인더 텍스트, 리마인더 2회 상한, 작업 종료 시 초기화 | `src/goal/backstop.ts` | match | 텍스트, 상한, 초기화 규칙이 같다. 중지 안내는 `/todo done`과 `/todo drop`을 안내한다. |
| `todo-owed-backstop.ts` 억제 조건 | `src/goal/continuation.ts`, `src/goal/backstop.ts` | adapted | 자식 세션, 백그라운드 작업, `backstop: false` 옵션, question 도구 호출, 질문으로 끝나는 응답을 따른다. opencode의 idle 훅은 중단이나 실패 뒤에 실행되지 않는다. 실행 모드 검사와 길이 잘림 검사에는 opencode 신호가 없다. |
| `continuation.ts`, `agent-end-continuation.ts` | `src/goal/continuation.ts` | adapted | opencode의 `experimental.idle` 훅에서 계속 진행한다. 변화 없는 라운드가 8회이거나 진전 없는 라운드가 60회이면 goal을 blocked로 바꾼다. |
| `command.ts`, `command-registration.ts` `/goal` | `src/goal/command.ts` | adapted | opencode 내장 `/goal` 문법(`pause`, `resume`, `clear`)을 따른다. 새 목표는 확인 대화상자 없이 goal을 대체한다. 서버 플러그인은 확인 대화상자를 표시할 수 없다. |
| `store.ts`, `persistence.ts`, `goal-file-lock.ts` | `src/goal/store.ts` | adapted | 잠금 파일 대신 서버 프로세스 하나의 플러그인 저장소를 사용한다. 보관 기능은 없다. |
| `stop-pause.ts`, `direct-input-lifecycle.ts` | `src/goal/continuation.ts` | adapted | 사용자 중단이나 세션 실패는 goal을 일시정지한다. 라운드 상한 때문에 blocked가 된 goal은 새 메시지로 재개한다. |
| `session-start-continuation.ts`, `reload-reengagement.ts`, `continuation-recovery.ts` | `src/goal/continuation.ts` | adapted | 서버 재시작 후 활성 goal이 있으면 다시 진행하지 않는다. 그 goal을 이유와 함께 일시정지한다. |
| `ui.ts`, `renderers.ts`, `format.ts` | `src/tui/sidebar.tsx`, `src/goal/compat-rpc.ts` | adapted | 사이드바의 Goal 블록과 opencode의 goal 표시기가 goal을 보여 준다. |
| `cache-warm*`, `monitor-continuation*`, `provider-retry.ts`, `rpc-wait-surface.ts`, `wait-*`, `elapsed-ticker.ts`, `turn-end-liveness*`, `parked-wait.ts` | 없음 | skipped | senpi 내부 구조에 의존하고 opencode v2에 대응하는 것이 없다. 범위 밖이다. |

## Explore

oh-my-openagent 커밋 `3979885dd1`의 senpi `packages/senpi-task/src/agents/builtin/explore.ts`와 비교한다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `EXPLORE_AGENT.description` | `src/explore/prompt.ts` | match | 원문 그대로이다. |
| `EXPLORE_AGENT.prompt` | `src/explore/prompt.ts` | adapted | 도구 이름만 다르고 원문 그대로이다. `find`는 opencode의 `glob`이다. 읽기 전용 bash 브로커 줄은 `remote_research`를 안내한다. `remote_research`가 꺼져 있으면 그 줄을 뺀다. LSP 두 줄은 등록된 `lsp_*` 도구만 나열한다. 등록된 도구가 없으면 LSP 문구를 뺀다. 플러그인이 `ast_grep_search`를 등록하면 구조 패턴 줄에 그 도구 이름이 있다. senpi 프롬프트에는 ast-grep 줄이 없다. senpi에서 모델은 도구 검색으로만 ast-grep 도구를 찾는다. |
| 별도의 `explore` 에이전트 | `src/explore/agent.ts` | adapted | opencode에는 이미 `explore` 서브에이전트가 있다. 플러그인은 두 번째 에이전트를 추가하지 않는다. 기존 에이전트의 설명과 프롬프트를 대체한다. |
| `tools` 허용 목록(`read`, `find`, `grep`, `ls`, `bash`, `lsp_*`) | `src/explore/agent.ts`, `src/agents/curated.ts` | adapted | librarian과 같은 공통 헬퍼 `registerCuratedAgent`가 규칙을 만든다. 먼저 모든 도구를 거부한다. 그 뒤에 `grep`, `glob`, `read`, 등록된 `lsp_*` 도구, `ast_grep_search`, `remote_research`를 허용한다. 그 뒤에 opencode explore의 `.env` 확인 규칙을 두고, 서브에이전트를 거부하고, `external_directory`를 허용한다. opencode 내장 explore의 셸, `webfetch`, `websearch` 허용은 없앤다. senpi explore에도 이 도구들이 없다. `ast_grep_rewrite`와 `ast_grep_scan`은 파일을 쓸 수 있다. 전체 거부 규칙이 explore에서 이 두 도구를 막는다. |
| 큐레이션된 읽기 전용 `bash` 브로커(`child-options.ts`가 큐레이션 에이전트의 `bash`를 브로커로 바꾼다) | `src/explore/agent.ts`, `src/agents/remote-research.ts` | adapted | explore는 셸이 없다. 원격 읽기는 librarian과 같은 `remote_research` 도구를 사용한다. 이 도구는 구조화된 `gh`/`curl` 요청만 셸 없이 실행한다. 그래서 로컬 `git`, `sort`, 셸의 `rg` 같은 명령은 explore에서 사용할 수 없다. 로컬 검색은 `grep`, `glob`, `read`, LSP, `ast_grep_search`를 사용한다. opencode는 사용자 설정의 전역 `permission`을 플러그인 규칙 뒤에 붙인다. 그래서 `permission.evaluate` 훅이 목록 밖의 동작(`shell`, `edit`, `write`, ...)의 권한 확인을 항상 거부한다. 권한을 확인하지 않는 도구(Code Mode `execute`, `todo`)는 전역 allow에서 explore에 보인다. 그러나 Code Mode 안의 호출도 같은 권한 확인을 거친다. senpi에서도 큐레이션 에이전트의 도구 세트는 설정으로 넓힐 수 없다. E2E 시나리오 E15는 전역 `"permission": "allow"`에서 explore가 `remote_research`로 실제 커밋 SHA를 읽는지 확인한다. 또 직접 셸 호출과 Code Mode 안의 셸 호출이 실행되지 않는지, 쓰기 프로브 파일이 생기지 않는지 확인한다. |
| `x_search` 거부, `executionMode: "in-process"` | 없음 | skipped | opencode에는 그 도구와 실행 모드가 없다. |
| 사용자의 에이전트 재정의 | `src/explore/agent.ts` | adapted | opencode는 외부 플러그인 뒤에 사용자 설정의 `agents.explore`를 적용한다. 그래서 사용자의 `system`과 `description`이 우선한다. 사용자의 `permissions`는 목록 밖의 도구를 허용하지 못한다(`permission.evaluate` 훅). E2E 시나리오 E13으로 확인한다. |

## Librarian

oh-my-openagent 커밋 `3979885dd1`의 senpi `packages/senpi-task/src/agents/builtin/librarian.ts`, `src/runners/in-process/curated-readonly-bash.ts`와 비교한다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `LIBRARIAN_AGENT.description` | `src/librarian/prompt.ts` | match | 원문 그대로이다. |
| `LIBRARIAN_AGENT.prompt` | `src/librarian/prompt.ts` | adapted | 도구 이름만 다르고 원문 그대로이다. `find`는 opencode의 `glob`이다. `ls`는 뺀다(opencode에는 목록 도구가 없다). `bash`는 `remote_research`이다. LSP 줄은 등록된 `lsp_*` 도구만 나열한다. `x_search` 줄은 뺀다. `remote_research`가 꺼져 있으면 브로커 줄들을 한 줄로 대체한다. 그 줄은 원격 조회를 사용할 수 없다고 알린다. |
| `librarian` 서브에이전트(`mode: "subagent"`, 모델 없음) | `src/librarian/agent.ts` | adapted | 플러그인의 agent transform으로 추가한다. 이 에이전트는 호출한 에이전트의 모델로 실행한다. 사용자 설정의 `agents.librarian`이 여전히 우선한다. |
| `tools` 허용 목록(`read`, `find`, `grep`, `ls`, `bash`, `lsp_*`) | `src/librarian/agent.ts`, `src/agents/curated.ts` | adapted | 공통 헬퍼 `registerCuratedAgent`가 규칙을 만든다. 먼저 모든 도구를 거부한다. 그 뒤에 `grep`, `glob`, `read`, 등록된 `lsp_*` 도구, `remote_research`를 허용한다. 그 뒤에 opencode explore의 `.env` 확인 규칙을 두고, 서브에이전트를 거부하고, `external_directory`를 허용한다. 셸, `edit`, `write`, `patch`, `webfetch`, `websearch`, Code Mode `execute`는 허용하지 않는다. opencode는 전부 거부된 도구를 직접 도구 목록과 Code Mode에서 모두 뺀다. 그래서 librarian은 이 도구들을 보지 못한다. 목록 밖의 동작은 `permission.evaluate` 훅이 거부한다. 그래서 사용자 설정의 전역 `"permission": "allow"`나 도구별 allow도 제한을 넓히지 못한다(explore와 같다). |
| `x_search`, `executionMode: "in-process"` | 없음 | skipped | opencode에는 그 도구와 실행 모드가 없다. |
| 큐레이션된 읽기 전용 `bash` 브로커(허용 목록, curl의 `--disable`, 인자 64개, 시간 제한 1-120초와 기본 30초, 버퍼 512 KiB, 앞부분 50 KB / 2,000줄과 잘림 안내) | `src/agents/remote-research.ts` | match | 같은 허용 목록과 한도를 직접 구현한다. 이것을 `remote_research` 도구로 등록한다. 명령은 플러그인 디렉터리에서 `execFile`로 실행한다(셸 없음). 알려진 제한(senpi와 같다): `gh api`의 endpoint에 전체 URL을 주거나 `--hostname`을 주면, gh는 `GH_ENTERPRISE_TOKEN`을 GitHub이 아닌 호스트로 보낼 수 있다. |
| 큐레이션 에이전트의 도구 세트에만 있는 브로커 | `src/agents/remote-research.ts` | adapted | opencode 도구는 모든 에이전트에 공통이다. 그래서 explore와 librarian을 뺀 모든 에이전트에 `remote_research` 거부 규칙을 추가한다(전부 거부된 도구는 숨겨진다). 또 도구는 `explore`나 `librarian`이 아닌 에이전트의 호출을 거부한다. |
| omo-opencode `disabled_tools` | `src/server.ts` | adapted | `disabled_tools`에 `remote_research`가 있으면 도구, 그 허용 규칙, 그 프롬프트 줄을 건너뛴다. |
| 실제 실행 | `qa/scenarios/e17.ts`, `qa/scenarios/e18.ts` | adapted | E2E 시나리오 E17로 확인한다. 부모 에이전트가 `librarian`에 작업을 맡긴다. librarian은 `remote_research`로 실제 커밋 SHA를 읽는다. POST, clone, 셸 문법 요청은 거부된다. E18은 기본 권한 설정(전역 규칙 없음)에서 같은 조회를 확인한다. 서버에 셸과 `automation.create` 도구가 있는지 확인한다. 그리고 librarian이 셸, `automation.create`, Code Mode `execute`를 완료하지 못하는지, 셸 결과 값이 없는지, automation이 생기지 않는지 확인한다. |

## LSP 도구

senpi는 oh-my-openagent의 lsp 데몬에서 LSP 도구를 가져온다. 이 플러그인은 그 대신 MIT 라이선스의 [lsp-tools-mcp](https://github.com/code-yeongyu/lsp-tools-mcp) 커밋 `9cc6f75`를 가져왔다. 이름과 스위치는 senpi의 `components/lsp/index.ts`를 따른다.

| senpi / lsp-tools-mcp 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `lsp_diagnostics`, `lsp_goto_definition`, `lsp_find_references`, `lsp_symbols` | `src/lsp/tools.ts`, `src/lsp/register.ts` | adapted | lsp-tools-mcp의 실행기와 설명을 MCP 도구 대신 opencode 네이티브 도구로 등록한다. 상대 경로는 세션 디렉터리에서 시작한다. |
| `lsp_prepare_rename`, `lsp_rename`, `status` | 없음 | skipped | 요청되지 않았다. rename은 파일을 쓴다. 이것은 읽기 전용 explore 에이전트와 맞지 않는다. |
| LSP 클라이언트, JSON-RPC 전송, 서버 관리자, 서버 정의 | `src/lsp/` | match | 가져왔다. 플러그인 인스턴스마다 관리자 하나를 소유한다. 정리 단계에서 그 서버들을 중지한다. |
| lsp-core 진단 최신성 | `src/lsp/client.ts`, `src/lsp/diagnostic-freshness.ts`, `src/lsp/directory-diagnostics.ts`, `src/lsp/post-edit.ts` | adapted | 동작을 참고해 새로 구현했다. 서버 알림에 버전이 있으면 현재 문서 버전과 같아야 한다. 버전이 없으면 문서 버전을 올린 뒤에 받은 알림만 쓴다. 마지막 알림 뒤 250ms 또는 3초 기한 중 먼저 도달한 시점에 반환한다. 직접 진단 요청은 응답 또는 기한까지 기다린다. 기한에 현재 진단이 없으면 도구와 편집 결과에 알린다. 서버가 직접 요청을 지원하지 않고 그 문서에 알림을 한 번도 보내지 않았으면 빈 진단을 반환한다. 디렉터리에서는 동시에 최대 4개 파일을 검사한다. |
| 프로세스 시그널 정리 핸들러 | 없음 | skipped | 플러그인은 opencode 호스트에 SIGINT/SIGTERM 핸들러를 설치하면 안 된다. 플러그인 정리 단계가 서버를 중지한다. |
| Cargo 작업 공간 루트 감지 | `src/lsp/workspace-root.ts` | skipped | `cargo metadata` 실행과 TOML 파서가 필요하다. 일반적인 경우에는 마커 탐색(`Cargo.toml`, `package.json`, `.git`, ...)으로 Rust 루트를 찾는다. |
| `.codex/lsp-client.json` 서버 설정 | `src/lsp/config-loader.ts` | adapted | 그 대신 opencode 설정 파일의 `lsp` 키를 읽는다. 엔트리 형태는 opencode의 `ConfigLSP` 스키마와 같다. |
| lsp-core 프로젝트 엔트리는 내장 명령을 사용함, omo-senpi는 프로젝트 로컬 명령에 경고함 | `src/lsp/config-loader.ts`, `src/lsp/tools.ts` | match | 프로젝트에서 위로 올라가며 찾은 `opencode.json` 또는 `.opencode/opencode.json`은 내장 서버만 조정할 수 있다(`extensions`, `priority`, `initialization`, `disabled`). 그 파일의 `command`와 `env`는 무시한다. 내장이 아닌 서버의 엔트리는 건너뛴다. 이런 엔트리마다 경고를 하나 기록한다. 경고는 사용자 정의 명령을 전역 설정으로 옮기라고 안내한다. 전역 설정 디렉터리, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`만 이 값들을 설정할 수 있다. 저장소는 이 값들을 선택할 수 없기 때문이다. |
| `omo-senpi-lsp-tools-enabled` 플래그 | `src/options.ts` | adapted | 플러그인 옵션 `lsp.enabled`이다. |
| `omo-senpi-lsp-post-edit-diagnostics-enabled` 플래그 | `src/options.ts`, `src/lsp/register.ts` | adapted | 플러그인 옵션 `lsp.diagnostics`(기본 `true`)이다. `lsp.enabled: false`이거나 `disabled_tools`에 `lsp_diagnostics`가 있어도 꺼진다. |
| 편집 후 진단(`post-edit-diagnostics.ts`, lsp-core `post-edit`) | `src/lsp/post-edit.ts` | adapted | opencode 도구 `execute.after` 훅에서 직접 구현한다. `write`, `edit`, `patch`가 성공하면 편집한 각 파일(patch: 추가, 수정, 이동 대상 파일)에 `severity: "error"`로 `lsp_diagnostics`를 실행한다. 오류는 `LSP errors detected in <file>, please fix:` 형태로 결과에 덧붙인다. Code Mode에서는 스크립트가 받는 문자열 출력에도 이 안내를 넣는다. 서버가 설정되지 않은 파일 형식은 세션마다 캐시한다. 설치되지 않은 서버는 한 번만 안내한다. 압축은 이 캐시를 지운다. senpi의 위젯, 설치 결정 안내, 프로젝트 / 임시 / 에이전트 디렉터리 파일 분류는 가져오지 않았다. 그래서 서버 없음 안내는 파일 위치와 관계없이 표시한다. E2E 시나리오 E14로 확인한다. |
| 도구 검색 노출(`exposure: "search"`) | `src/lsp/register.ts` | adapted | 이 도구들은 opencode의 기본 Code Mode 설정을 유지한다. Code Mode가 켜져 있으면 도구는 Code Mode 카탈로그에 있다. 모델은 `search`로 도구를 찾고 `execute`로 호출한다. 이것은 senpi의 search 노출과 같다. |
| omo-opencode `disabled_tools` | `src/options.ts`, `src/lsp/register.ts` | adapted | 지정한 도구를 도구 목록에서 제거한다. explore 프롬프트는 없는 `lsp_*` 도구를 뺀다. |

## ast-grep 도구

senpi는 oh-my-openagent의 stdio MCP 서버 `packages/ast-grep-mcp`를 `_ast_grep`으로 등록한다(`packages/omo-senpi/src/components/ast-grep`). senpi는 MCP 도구 이름을 `mcp_<서버>_<도구>`로 만든다. 그래서 senpi에서 모델은 그 도구를 `mcp__ast_grep_search`, `mcp__ast_grep_rewrite`, `mcp__ast_grep_scan`으로 본다. 이 플러그인의 도구 이름은 원본 omo 네이티브 도구와 같은 `ast_grep_*`이다. 이 플러그인은 oh-my-openagent 커밋 `3979885dd1`의 그 서버를 네이티브 도구로 가져왔다. 가져온 파일은 Sustainable Use License 1.0을 유지한다.

| senpi / ast-grep-mcp 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `search` / `rewrite` / `scan` 입력 스키마, 설명, 상한, 오류 코드(`mcp.ts`) | `src/ast-grep/tools.ts` | match | 매개변수와 상한이 같다. pattern 16 KiB, rewrite와 inlineRules 64 KiB, paths 1-64개, maxMatches 1-500(기본 50), timeoutMs 최대 300000이다. `timeoutMs` 설명은 다르다. 이 플러그인은 권한 응답을 기다린 시간을 기한에 넣지 않으므로, 설명에 그 내용을 적는다. 도구의 텍스트 결과는 같은 JSON 페이로드이다. |
| 도구 실행기(`tools/search.ts`, `tools/rewrite.ts`, `tools/scan.ts`) | `src/ast-grep/search.ts`, `rewrite.ts`, `scan.ts` | match | 기본 동작은 미리보기이다. apply는 크기를 제한한 JSON 미리보기를 만든다. 그 뒤에 별도의 `--update-all` 실행을 한다. 이 실행은 원래 `paths`를 다시 검색한다. 잘린 미리보기는 파일을 바꾸지 않는다. scan은 `ruleFile`과 `inlineRules` 중 정확히 하나를 받는다. scan은 `sgconfig.yml`을 찾지 않는다. |
| `sg-runner.ts`, `normalize.ts`, `pattern-hints.ts` | `src/ast-grep/` | match | 바꾸지 않고 가져왔다. 이 파일들에 출력 상한, 시간 초과와 중단, 경로 정규화, 패턴 힌트, 메타변수 사전 검사가 있다. |
| stdio MCP 서버, 유휴 시간 초과, 부모 프로세스 감시 | `src/ast-grep/register.ts` | adapted | 플러그인은 opencode 네이티브 도구를 등록한다. 별도의 서버 프로세스는 없다. 도구 호출의 중단 신호가 ast-grep을 중지한다. |
| 5단계 `sg` 탐색기(`@oh-my-opencode/utils`: 환경 변수, omo 런타임 디렉터리, 스킬 캐시, `PATH`, Homebrew) | `src/ast-grep/binary.ts` | adapted | 바이너리는 `@ast-grep/cli` 의존성의 네이티브 패키지에서 온다. 그 패키지의 탐색기가 바이너리를 찾는다. 플러그인은 `--version`으로 바이너리를 확인한다. 플러그인은 `PATH`에서 `sg`를 찾지 않는다. Linux에서 `sg`는 보통 shadow-utils 명령이다. 바이너리가 없으면 `BINARY_NOT_FOUND`를 돌려준다. |
| `rewrite`의 미리보기 훅 지점(`hooks.onPreviewComplete`) | `src/ast-grep/rewrite.ts`, `scan.ts`, `register.ts` | adapted | senpi에는 opencode 같은 권한 규칙이 없다. 이 플러그인은 upstream의 훅 지점을 두고, scan에도 같은 지점을 둔다. 훅은 미리보기 결과를 받는다. `apply: true`이면 파일을 바꾸기 전에 opencode 쓰기 도구와 같이 권한을 검사한다. location 디렉터리 밖의 파일은 먼저 `external_directory`를 검사하고, 그 다음 `edit`를 검사한다. 거부되면 파일을 바꾸지 않는다. apply 단계는 senpi와 같이 원래 `paths`를 다시 검색한다. 권한 검사는 미리보기 결과만 본다. 그래서 두 단계 사이에 일치하는 파일이 새로 생기면(권한 요청이 열려 있는 동안도 포함한다), 그 파일은 권한 검사 없이 바뀐다. 결과의 개수(`counts`)는 미리보기를 기준으로 한다. 훅에서 기다린 시간(예: `ask` 응답)은 `timeoutMs`에 넣지 않는다. E2E 시나리오 E19로 확인한다. |
| `OMO_AST_GREP_PROJECT_CWD` 작업 디렉터리 기본값 | `src/ast-grep/tools.ts` | adapted | 기본 작업 디렉터리는 세션 디렉터리이다. 상대 경로 `workdir`은 세션 디렉터리에서 시작한다. |
| 검색 노출(`exposure: "search"`) | `src/ast-grep/register.ts` | adapted | LSP 도구와 같이, 이 도구들은 opencode의 기본 Code Mode 설정을 유지한다. Code Mode가 켜져 있으면 모델은 `search`로 도구를 찾는다. 모델은 `execute`로 도구를 호출한다. |
| explore의 읽기 전용 도구 접근 | `src/explore/agent.ts`, `src/explore/prompt.ts` | adapted | explore는 `ast_grep_search`만 호출할 수 있다. E2E 시나리오 E16으로 확인한다. |
| omo-opencode `disabled_tools` | `src/ast-grep/register.ts` | adapted | `disabled_tools`에 있는 `ast_grep_*` 도구는 등록하지 않는다. `ast_grep_search`가 없으면 explore에는 그 도구의 허용 규칙과 프롬프트 줄이 없다. |

## Ultrawork

oh-my-openagent 커밋 `3979885dd1`의 senpi `packages/omo-senpi/skills/ultrawork/SKILL.md`(지시문), `packages/omo-senpi/src/components/ultrawork/`와 비교한다. 지시문은 senpi처럼 번들 스킬 `ultrawork`의 본문(`skills/ultrawork/SKILL.md`)이고, 아래 표의 줄을 빼고 원문 그대로이다. 바꾼 줄과 뺀 줄은 모두 원문과 함께 아래 표에 있다. 그래서 나중에 원문을 되돌릴 수 있다. 표의 adapted·skipped 행은 모두 오너 결정이다.

> **team 위임 방식은 아직 정하지 않았다.** 이 이식에서는 senpi의 `task`·`team_*` 도구를 opencode `subagent` 하나로 바꾸었다. category 라우팅은 category 서브에이전트로 옮겼다(아래 [Category 라우팅](#category-라우팅) 절). team 문단은 뺐다. 아래 "team 도구" 행의 원문은 team을 정할 때 다시 본다.

### 지시문 줄

| 항목 | senpi 원문 | 이 플러그인 | 상태 | 이유 / 되돌릴 조건 |
|---|---|---|---|---|
| memory | `MEMORY: ALWAYS ACTIVELY RECORD AND REFERENCE MEMORY. CONSULT MEMORY BEFORE ASKING THE USER, AND SAVE DURABLE FACTS, DECISIONS, CORRECTIONS, EVERY REGRESSION A CHECK CAUGHT (WHAT BROKE, WHICH CHECK), AND EACH QA SCENARIO WITH ITS INVOCATION AS THEY EMERGE.` | 원문 그대로 | match | memory 도구([memory](#memory) 절)가 생겨서 원문을 senpi와 같은 위치에 되돌렸다. senpi 지시문처럼 memory 설정과 상관없이 항상 들어간다. |
| memory (컨텍스트 출처 목록의 한 단어) | `paths to touch, memory, prior session evidence` | 원문 그대로 | match | 출처 목록의 한 단어이고 도구 이름이 아니다. |
| 브라우저 채널 (3번) | `Browser use — drive the REAL page from the eval js kernel with omowright (staged in the `browser` skill; load it through that skill's `scripts/omowright.mjs`): the owned engine (`connectPipe` on a task-owned profile, `connectCloakProfile` for bot-scored targets) for unauthenticated pages, and the attached engine (`connectBrowserSkill()` in the user's own signed-in browser, then `bskSnapshot` / `session.observe` / `session.click`) when the page needs their login. ... never launch a headless browser because the attached one is missing — run the browser skill's onboarding script and relay its one human step.` | `Browser use — drive the REAL page with browser automation, e.g. Playwright MCP: a task-owned browser profile for unauthenticated pages, and the user's own signed-in browser when the page needs their login. ... never launch a headless browser because the user's signed-in browser is not connected — relay the one human step that connects it.` | adapted | omowright와 `browser` 스킬이 없다. 규칙(실제 브라우저, 쿠키 삭제 금지, 프로필 복제 금지, 화면 너비별 확인)은 그대로 둔다. bot 점수 대상용 `connectCloakProfile` 구분은 도구 이름과 함께 뺐다. `browser` 스킬을 옮기면 되돌린다. 오너 결정이다. |
| TUI 스크립트 줄 | `In this repo:` + `` `bun script/qa/web-terminal-visual-qa.mjs --title "<surface>" --command "<cmd>" --input "{Enter}" --evidence-dir <dir>` `` + `(live pty + xterm.js in Chrome; `--from-file <capture>` replays a raw stream). Outside this repo, capture equivalent browser-rendered terminal evidence: screenshot + plain transcript + cleanup receipt.` | `Capture browser-rendered terminal evidence: screenshot + plain transcript + cleanup receipt.` | adapted | 이 스크립트는 senpi 저장소에만 있다. xterm.js 렌더링과 `tmux capture-pane` 금지 규칙은 그대로 둔다. 같은 스크립트를 이 저장소에 두면 되돌린다. 오너 결정이다. |
| HTTP 채널 | `(or an HTTP client from js eval)` | `(or an HTTP client from Code Mode `execute`)` | adapted | senpi `eval`은 opencode Code Mode `execute`이다. 오너 결정이다. |
| 첫 조사 묶음 | `one eval cell, with parallel lookups` / `execution` below - one js eval cell; a result` | `one Code Mode `execute` call, with parallel lookups` / `execution` below - one Code Mode `execute` call; a result` | adapted | `eval` -> Code Mode `execute`. 오너 결정이다. |
| 병렬 실행 문단 | `**`eval` with `language: "js"` is the default surface for the independent part of a step - reads, searches, symbol lookups, git/`lsp_*`/web queries, `task(...)` spawns - not `bash`, not a parade of one-off calls, not `python3 -c`.** If the eval tool reports a Bun kernel (the `bun` skill is listed), read that skill before your first cell; use its builtins (`Bun.$` for a command that finishes inside the cell, `Bun.Glob`, `fetch`) over shelling out; a command that can outlive one reply starts through `tool.monitor` (Waiting discipline). Sort the step before you write the cell: every independent lookup fires AT ONCE via `Promise.all` / `parallel(thunks)` with real control flow` | `**Code Mode `execute` is the default surface for the independent part of a step - reads, searches, symbol lookups, git/`lsp_*`/web queries, `subagent` spawns - not `shell`, not a parade of one-off calls, not `python3 -c`.** A command that can outlive one reply starts as a background shell (Waiting discipline). When Code Mode is off, make independent tool calls in parallel within one reply. Sort the step before you write the `execute` call: every independent lookup fires AT ONCE via `Promise.all` with real control flow` | adapted | `eval` -> Code Mode `execute`, `parallel(thunks)` -> `Promise.all`, `task(...)` -> `subagent`, `bash` -> `shell`. Bun 커널과 `bun` 스킬 문장은 뺐다(opencode Code Mode에는 그 커널이 없다). Code Mode가 꺼진 경우의 줄 하나를 더했다. 오너 결정이다. |
| 병렬 실행 문단의 셀 표현 | `be sequenced inside the same cell.` / `Before a cell runs, name the state it should produce; ... and check a mutating cell for changes beyond it. Reduce in the kernel to the facts` | `be sequenced inside the same `execute` call.` / `Before an `execute` call runs, name the state it should produce; ... and check a mutating call for changes beyond it. Reduce in the code to the facts` | adapted | eval 셀 -> `execute` 호출. 규칙은 같다. 오너 결정이다. |
| py 커널 전환과 자식 생성 | `Kernel busy with a detached cell? HOP to `py` - never bash + `python3 -c`. Spawn independent `task(...)` children in the same wave (`run_in_background: true`, each routed to its fitting `category`); fan-out is SAFE only with disjoint write scopes - no two children edit the same files; overlapping units go to a team with per-member worktrees or run in sequence. Keep for yourself what needs your judgment, and step outside eval for one tiny call,` | `Spawn independent `subagent` children in the same wave (they always run in the background, and the result arrives automatically; each routed to its fitting `category`); fan-out is SAFE only with disjoint write scopes - no two children edit the same files; overlapping units run in sequence. Keep for yourself what needs your judgment, and step outside Code Mode for one tiny call,` | adapted | py 전환 문장은 뺐다(Code Mode에는 py 커널이 없다). `category`는 같은 이름의 category 서브에이전트이다(Category 라우팅 절). team 부분은 위의 노트를 따른다. 오너 결정이다. |
| 대기 규칙 | `**EVERY CONDITION YOU WOULD OTHERWISE CHECK ON GETS A SUBSCRIPTION, REGISTERED IN THE SAME EVAL CELL THAT STARTS THE WORK: `tool.monitor({ description, command, filter })` for a command or a gate (`until <cond>; do sleep 5; done; printf 'READY\n'`), `tool.monitor({ description, path, event })` for a file.** `monitor` and `bash` are not in your direct tool list while `eval` exists; `tool.monitor` inside a cell is the only form there is.` | `**EVERY CONDITION YOU WOULD OTHERWISE CHECK ON GETS A SUBSCRIPTION, STARTED WITH THE WORK: run a shell command with `background: true` that exits once its condition holds - a gate (`until <cond>; do sleep 5; done; printf 'READY\n'`) for a command or a state, and the same form (`until [ -e <path> ]; do sleep 5; done; printf 'READY\n'`) for a file.**` | adapted | opencode에는 `monitor`가 없다. 백그라운드 셸이 조건이 맞으면 끝나고, 그 결과가 자동으로 온다. 구독 규칙, "ARM MONITORS FROM THE USER'S INTENT", 중간 판단에만 엿보기 규칙은 그대로 둔다. opencode에 없는 기능: 줄 필터로 흘러오는 이벤트, 다른 세션 감시, 재시작 뒤에도 남는 감시(persistent). `monitor`를 구현하면 되돌린다. 오너 결정이다. |
| 대기 규칙의 완료 전달 | `— its matching line arrives as an injected event while you keep working, and a background command, child task, team member, or detached eval cell completes the same way (tail + exit code, child result, cell output).` | `— its background command exits and the result arrives automatically while you keep working, and a background command, subagent, or background Code Mode job completes the same way (output + exit code, child result, job output).` | adapted | 줄 이벤트가 없다. team member는 team 도구와 함께 뺐다. `detached eval cell`은 Code Mode 백그라운드 작업이다(오너 결정). |
| 대기 규칙의 금지 목록 | `a cell that awaits a `--watch` or a spawned process, ... or holds the js kernel until the cell limit kills it.` | `an `execute` call that awaits a `--watch` or a spawned process, ... or holds the call until its time limit kills it.` | adapted | eval 셀 -> `execute` 호출. 오너 결정이다. |
| 엿보기 | `Peek (`bash_output`, `task_output({ mode: "tail" })`) ONLY for a midpoint decision, never to wait.` | `Peek (read the output file the background shell result names) ONLY for a midpoint decision, never to wait.` | adapted | `bash_output` -> 백그라운드 셸 결과가 알려 주는 출력 파일. `task_output`은 opencode에 없다. 오너 결정이다. |
| task 도구 (절 제목과 첫 문단) | 제목 `# omo-senpi task + team tools`. `Delegate through the `task` tool: `prompt` plus exactly ONE of `category` (routed through the omo category router) or `subagent_type` (a direct agent — the curated read-only agents `explore`, `librarian`, `plan-consultant`, `plan-reviewer` work with zero configuration); `run_in_background: true` for parallel waves, `load_skills` to arm a child with skills, `name` to track it. Read a child back with `task_output`, steer it with `task_send`, end it with `task_cancel`; `/tasks` lists what this session spawned. Curated agents are read-only and in-process — they cannot write files and are REJECTED as team members; route them through `task`, never `team_create`.` | 제목 `# Subagent delegation`. `Delegate through the `subagent` tool: `agent`, `description`, and `prompt`, where `agent` names exactly ONE of a `category` (a category agent in the subagent list, routed to the model configured for that category) or a direct agent (the curated read-only agents `explore` and `librarian` work with zero configuration); `description` tracks it. A subagent always runs in the background, and the result arrives automatically as a `<background-result kind="subagent">` message. To arm a child with a skill, tell it in its prompt which skill to load with the `skill` tool. Steer a child by calling `subagent` again with its `sessionID`, and end it with `cancel` and its `sessionID`. Curated agents are read-only — they cannot write files.` | adapted | opencode `subagent`는 항상 백그라운드에서 실행한다. `task_send` -> 같은 `sessionID`로 `subagent` 다시 호출, `task_cancel` -> `cancel`, `load_skills` -> 자식 프롬프트에서 `skill` 도구 안내, `name` -> `description`. 큐레이션 에이전트는 explore와 librarian뿐이다. `category` 또는 `subagent_type` 중 하나 -> `agent`에 category 이름 또는 에이전트 이름(Category 라우팅 절). `task_output`, `/tasks` 문장은 뺐다. 자식 실행 규칙 절은 그대로이다. 오너 결정이다. |
| team 도구 | `For cooperating parallel work, `team_create` with an inline spec (`{ name, members: [{ name, category \| subagent_type, prompt? }] }`) makes you the lead of background member children: send work to a member with `task_send` (`to: "<member>"`, `team_run_id`), track shared work through the team tasklist (`task_create`, `task_list`, `task_update`, `task_get`), and tear down with `team_delete`. Member replies arrive as injected notifications — end your turn or keep doing root work instead of waiting on them. Members are injection-driven: your mail reaches them as injected follow-ups, and they reply with `task_send({ to: "lead", ... })`.` | 없음 | skipped | team 도구가 없다. 위의 위임 재결정 노트를 따른다. 오너 결정이다. |
| 계획 위임 구성 | `spawn a planning child via `task` only when` / `delegation topology with a one-line reason per part: a cooperating team (`team_create`) for interdependent lanes, parallel background `task` subagents for independent parts, per-part `category` routing, and what you keep for yourself.` | `spawn a planning child via `subagent` only when` / `delegation topology with a one-line reason per part: background `subagent` children for independent parts, per-part `category` routing, and what you keep for yourself; parts with overlapping write scopes run in sequence.` | adapted | team이 없다. 위의 노트를 따른다. per-part `category` routing은 원문 그대로이다. 오너 결정이다. |
| 검토 게이트의 ulw-plan 조건 | `so they are earned by a written plan or an explicit request` / `- A `ulw-plan` run produced a plan file for THIS work and the tier is HEAVY.` | `so they are earned by an explicit request` / 없음 | skipped | ulw-plan이 없다. ulw-plan을 옮기면 되돌린다. 오너 결정이다. |
| plan 에이전트 문장 | `` `plan-reviewer` and `plan-consultant` are plan-gated reviewers, not general helpers — never summon either to sanity-check work that no plan file covers. `` | 없음 | skipped | plan-reviewer와 plan-consultant가 없다. ulw-plan을 옮기면 되돌린다. 오너 결정이다. |
| 검토자 시작 (1단계) | `Spawn a reviewer child via `task` with `subagent_type: "omo-native-gate-reviewer"` (the builtin gate reviewer: it reads, runs commands, and writes its report) and a self-contained reviewer assignment in `prompt`; never `plan-reviewer`, which only reviews a plan file. Pass:` | `Spawn a reviewer child via `subagent` with agent `gate-reviewer` (the gate reviewer: it reads, runs commands, and writes its report) and a self-contained reviewer assignment in `prompt`. Pass:` | adapted | gate-reviewer는 이 PR에서 옮겼다. `plan-reviewer` 문장은 ulw-plan을 옮기면 되돌린다. 오너 결정이다. |
| 질문 도구 (5단계) | `ask the user through the question tool (ask_user_question, or tool.request_user_input() inside eval when that is the only question tool) with the outstanding` | `ask the user through the `question` tool with the outstanding` | adapted | opencode의 질문 도구는 `question`이다. 다른 곳의 일반 표현 "question tool"은 그대로이다. 오너 결정이다. |
| todo 도구 | `The todo tool is senpi `todo` — your live, user-visible checklist.` | `The todo tool is the plugin's `todo` — your live, user-visible checklist.` | adapted | 이 플러그인의 `todo` 도구이다. 오너 결정이다. |
| ast-grep 도구 | `` or the `ast_grep` MCP server (`search`, `rewrite`, `scan`). `` | `` or the plugin tools `ast_grep_search`, `ast_grep_rewrite`, `ast_grep_scan`. `` | adapted | 이 플러그인은 MCP 서버가 아니고 도구 세 개를 등록한다. 앞의 "bundled `ast-grep` skill" 문구는 그대로이다(스킬을 함께 싣는다). 오너 결정이다. |
| `bash` 이름 | `not `bash`` | `not `shell`` | adapted | opencode 셸 도구의 이름이다(오너 결정). 규칙은 같다. |

### 동작

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `classify-input.ts` 키워드 패턴, `strip-quoted-regions.ts`(따옴표, 코드, 인용, URL, 전달 머리말, 부정, 금지 목록 가리기) | `src/ultrawork/classify.ts` | match | 패턴과 가리기 규칙이 같다. |
| 지시문 블록 쌍(`<ultrawork-mode>`...`</ultrawork-mode>`)을 붙여 넣은 입력 | `src/ultrawork/classify.ts`, `src/ultrawork/inject.ts` | match | 지시문을 넣지 않고, 이 세션은 지시문을 받은 것으로 센다. |
| `/skill:ultrawork` 경로(`skill_expansion`): 스킬 본문이 이미 지시문이므로 넣지 않고 지시문을 받은 것으로 셈 | `src/ultrawork/inject.ts` | adapted | opencode에는 `/skill:` 입력 문법이 없다. skill 도구 결과와 사용자가 첨부한 스킬은 스킬 본문을 그대로 담는다. 그래서 아래 행의 전체 본문 검사가 이 경우를 처리한다. 그 메시지 자체의 키워드에는 아무것도 넣지 않고, 뒤의 키워드는 리마인더를 받는다. E2E E23으로 확인한다. |
| `context` 훅 `selectDirectiveText`: 기록의 텍스트에 전체 지시문 본문이 있으면 무장(`markArmed`) | `src/ultrawork/inject.ts` | match | 메시지 텍스트나 도구 결과에 전체 본문(`ULTRAWORK_DIRECTIVE.trim()`)이 있을 때만 지시문을 받은 것으로 센다. `<skill_content name="ultrawork">` 태그를 언급만 한 텍스트는 세지 않는다. 키워드 없이 붙여 넣은 전체 본문도 센다. 그래서 뒤의 키워드는 리마인더만 받는다. senpi는 모든 context 메시지(assistant 메시지와 `toolResult` 메시지 포함)의 text 블록만 본다. 이 플러그인도 모든 요청 메시지의 text 파트와 `tool-result` 파트의 text 블록(`text`·`error` 결과의 문자열, `content` 결과의 text 블록)만 본다. 도구 호출 인자, reasoning, `json` 결과(구조화한 값)는 보지 않는다. |
| `/skill:<다른 스킬> ulw`(`skill_args`) | `src/ultrawork/inject.ts` | adapted | opencode에는 `/skill:` 입력 문법이 없다. 다른 스킬을 첨부한 프롬프트의 키워드는 일반 키워드와 같이 지시문을 받는다. |
| 입력 출처 `extension`, 귀속 `agent` 억제 | `src/ultrawork/inject.ts` | adapted | opencode의 `prompt` 훅은 사용자 프롬프트와 서브에이전트 프롬프트에서 실행되고 합성 메시지(goal 계속 진행, 백그라운드 결과)에서는 실행되지 않는다. 서브에이전트 프롬프트는 자식 세션(`parentID`가 있는 세션)이어서 표시하지 않는다. E2E E21로 확인한다. |
| 숨은 custom 메시지(`sendMessage`, `display: false`) | `src/ultrawork/inject.ts` | adapted | `prompt` 훅이 사용자 메시지 메타데이터에 표시를 남긴다. opencode는 그 메타데이터를 저장한다. `context` 훅이 요청마다 표시된 메시지 바로 앞에 숨은 사용자 메시지를 넣는다. senpi의 유휴 프롬프트 경로처럼 지시문은 사용자 메시지 앞에 온다. 지시문은 세션 기록에 저장되지 않는다. |
| 대기열 입력에서 지시문을 메시지 텍스트 뒤에 붙임 | 없음 | skipped | 숨은 메시지를 요청마다 넣는다. 그래서 대기열 메시지도 같은 방법으로 지시문을 받는다. |
| `session-arming.ts` 세션별 기록(전역 slot, 다시 로드 뒤에도 유지) | `src/ultrawork/inject.ts` | adapted | 기록을 메모리에 두지 않는다. 요청의 활성 기록에서 처음 표시된 메시지가 전체 지시문을 받고, 뒤의 표시는 리마인더(`<omo-ultrawork-reminder>`, 원문 그대로)를 받는다. 그래서 서버를 다시 시작해도 결과가 같다. |
| `session_compact`로 다시 무장 | `src/ultrawork/inject.ts` | adapted | 압축이 처음 표시된 메시지를 요약으로 바꾸면, 다음 표시가 활성 기록의 처음이 되어 전체 지시문을 받는다. 압축이 그 메시지를 남기면 그 메시지 앞에 지시문이 계속 있다. E2E E20으로 확인한다. |
| `references/gpt.md`(gpt 지시문), `directive-variants.ts` 모델별 종류(gpt, DeepSeek V4.1 Flash -> gpt) | 없음 | skipped | 오너 결정으로 gpt 지시문을 옮기지 않았다. 모든 모델이 `skills/ultrawork/SKILL.md`의 지시문을 받는다. 되돌리려면 원본 `packages/omo-senpi/skills/ultrawork/references/gpt.md`와 `packages/omo-senpi/src/components/ultrawork/directive-variants.ts`(`isGptModel`, `isDeepseekV41FlashModel` 판정)를 옮긴다. |
| `context` 훅에서 지시문 본문을 현재 모델의 종류로 바꿈 | 없음 | skipped | 지시문이 하나이다. 그래서 바꿀 것이 없다. |
| `embed-directive.mjs` 빌드 시 검사(`<ultrawork-mode>` 블록 하나, 금지 토큰, `--check` 표류 검사) | `src/ultrawork/directive.ts`, `test/ultrawork/ultrawork.test.ts`, `package.json` | adapted | 빌드 시 검사 -> 단위 테스트 + `prepublishOnly`. 이 플러그인에는 빌드 단계가 없다. 그래서 실행 시 `skills/ultrawork/SKILL.md`를 읽고, 생성 파일이 없으므로 `--check`도 없다. 단위 테스트가 블록 하나와 같은 금지 토큰 목록(`multi_agent`, `spawn_agent`, `update_plan`, `wait_agent`, `fork_context`, `fork_turns`, `codex`, `wait_for`)을 확인한다. `prepublishOnly`가 배포 전에 typecheck와 테스트를 실행한다. 그래서 검사에 실패한 지시문은 배포되지 않는다. |
| `omo-senpi-ultrawork-disabled` 플래그, omo.jsonc `keyword_detector` | `src/options.ts`, `src/server.ts` | adapted | 플러그인 옵션 `keyword_detector`가 같은 키(`disabled_keywords`, `enabled_expansions`)를 읽는다. 꺼져 있으면 훅을 등록하지 않는다. |
| 실제 실행 | `qa/scenarios/e20.ts`, `qa/scenarios/e21.ts`, `qa/scenarios/e23.ts`, `qa/probe/index.ts` | adapted | E20: 첫 키워드 바로 앞의 지시문(gpt 모델도 같은 지시문), `ULTRAWORK MODE ENABLED!`로 시작하는 응답, 따옴표·부정 언급 무시, 두 번째 키워드의 리마인더, 압축 뒤 전체 지시문. E21: 자식 세션 무시. E23: skill 도구로 ultrawork 스킬을 불러온 뒤의 키워드는 리마인더만 받고, 스킬을 첨부한 키워드 메시지는 아무것도 받지 않음. 프로브 플러그인이 모든 플러그인 뒤의 요청 메시지를 기록한다. |

## Todo fan-out 리마인더

oh-my-openagent 커밋 `3979885dd1`의 senpi `packages/omo-senpi/src/components/todo-fanout-reminder/`(`index.ts`, `reminder.ts`)와 비교한다.

### 리마인더 줄

텍스트는 `src/ultrawork/directive.ts`의 `TODO_FANOUT_REMINDER`이고 원문 그대로이다.

| 줄 | 원문 | 이 플러그인 | 상태 | 이유 |
|---|---|---|---|---|
| 3번 항목 | `3. TELL the user the decision either way: which parts route to which categories and why fan-out pays off, or why you are working directly.` | 원문 그대로 | match | category는 같은 이름의 category 서브에이전트이다(Category 라우팅 절). 예전에는 `subagent` agents로 바꾸었다. |

### 동작

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `tool_result` 훅이 todo 결과의 content 끝에 별도 text 블록을 붙임 | `src/todo/fanout-reminder.ts`, `src/server.ts` | match | tool `execute.after` 훅이 성공한 todo 결과의 content를 "원래 블록 + 별도 `text` 블록 하나"로 바꾼다. 문자열 결과는 opencode가 저장할 때와 같이(`normalizeContent`) text 블록 하나로 바꾼다. 그래서 원래 텍스트는 바이트 단위로 같다. content가 없는 결과는 opencode처럼 `output`을 문자열로 바꾼 블록을 쓴다. opencode는 바꾼 결과를 세션에 저장하고 TUI에 보여 준다. 블록이 두 개 이상이므로 모델 요청에서는 `content` 형식의 결과가 되고, 리마인더는 별도 블록으로 간다. E2E E24로 두 곳을 확인한다. |
| `TASK_ADDING_OPS`(`init`, `append`) | `src/todo/fanout-reminder.ts` | match | `prepareTodoArguments`로 고친 입력의 `op`를 본다. senpi도 `prepareArguments` 뒤의 입력을 본다. |
| `isError`인 결과는 제외 | `src/todo/fanout-reminder.ts` | match | `execute.after`의 `status`가 `error`인 todo 호출은 세지 않는다. |
| `sharedSessionArming().isArmed(sessionId)` | `src/ultrawork/inject.ts`, `src/todo/fanout-reminder.ts` | adapted | 무장 원장을 두지 않는다. `session.context`로 읽은 저장 메시지에서 지시문 주입과 같은 규칙(`storedUltraworkArming`: 키워드 표시 또는 전체 지시문 본문)로 도출한다. 지시문 본문은 사용자·합성·시스템·skill 메시지의 텍스트, assistant의 text 파트, 도구 결과 content의 text 블록에서만 찾는다. 도구 호출 입력, reasoning, 메타데이터는 보지 않는다. 이것은 senpi의 context 훅(`selectDirectiveText`)이 assistant 메시지를 포함한 모든 context 메시지의 text 블록만 보는 것과 같고, 요청 쪽 지시문 주입(`ultraworkArming`)도 같은 범위를 본다. 다른 점: 저장 쪽은 압축 요약(`compaction`의 summary), 셸 명령 출력(`shell`의 output), 사용자가 첨부한 텍스트 파일을 보지 않는다. senpi는 이것들이 context의 text 블록이면 본다. 전체 지시문 본문이 여기에만 있는 경우는 거의 없어서 오너 결정으로 그대로 둔다. 두 키워드 사이의 무장 전 todo 결과는 senpi에서도 리마인더를 받지 않는다. 압축이 무장한 메시지를 요약으로 바꾸면 다음 키워드까지 무장하지 않은 것으로 본다(지시문 주입과 같다). senpi도 압축(`session_compact`)에서 무장을 지운다(`rearmOnCompact`). 그 뒤에 senpi는 context 훅이 메시지에서 지시문 텍스트를 찾거나 새 키워드가 오면 다시 무장한다. 그래서 압축 뒤의 무장은 senpi와 같다. |
| `remindedSessionIds`(세션마다 한 번) | `src/todo/fanout-reminder.ts` | match | senpi처럼 메모리의 `Set`에 sessionID를 둔다. 서버를 다시 시작하면 `Set`이 비므로, 다시 시작한 뒤의 첫 `init`·`append`가 리마인더를 다시 받는다(senpi 재시작과 같다). 같은 세션의 동시 todo 호출은 무장을 읽은 뒤 `Set`을 다시 본다. |
| `session_compact`에서 기록 초기화(`accepted === false`이면 제외) | `src/todo/fanout-reminder.ts` | adapted | `session.compaction.ended` 이벤트(압축 결과를 실제로 쓴 경우)에서 그 세션의 기록을 지운다. `session.compaction.failed`에서는 지우지 않는다. senpi의 거부된 압축 제외와 같다. `compaction` 세션 훅은 요약 요청 전에 실행되어 성공 여부를 모르므로 쓰지 않는다. 압축이 리마인더를 받은 결과를 꼬리(`keep`)에 남겨도 다음 `init`·`append`는 리마인더를 다시 받는다(senpi와 같다). |
| `session_shutdown`에서 기록 초기화(세션 전환·재개 때 다시 등록) | `src/todo/fanout-reminder.ts` | adapted | opencode는 서버 하나가 여러 세션을 맡는다. 플러그인에는 세션 전환·재개 이벤트가 없다. 그래서 서버를 다시 시작하지 않고 세션을 바꾸거나 다시 열면 리마인더를 다시 주지 않는다. 이것은 opencode 구조 때문에 생기는 차이이다. 서버를 끝내면 기록이 없어진다. 세션을 지우면(`session.deleted`) 그 세션의 기록도 지운다. |
| goal 확장의 stale-goal 리마인더와의 순서 | `src/todo/fanout-reminder.ts`, `src/todo/tool.ts` | match | senpi의 todo 결과는 todo 텍스트, stale-goal 리마인더 블록, fan-out 리마인더 블록 순서이다. 이 플러그인의 todo 도구도 stale-goal 리마인더를 todo 텍스트 뒤의 별도 text 블록으로 넣는다(`afterApply`). `execute.after`는 도구 실행 뒤에 실행되므로 fan-out 블록은 항상 마지막에 온다. 블록 모양과 순서가 senpi와 같다. |
| `omo-senpi-todo-fanout-reminder-disabled` 플래그 | `src/options.ts`, `src/server.ts` | adapted | opencode에는 senpi 플래그가 없다. 그래서 플러그인 옵션 `todo_fanout_reminder: false`가 같은 일을 한다. 이 옵션은 fan-out 리마인더만 끄고 ultrawork 키워드는 그대로 둔다. `keyword_detector`로 ultrawork를 끄면 이 훅도 등록하지 않는다. |
| `ctx.logger.info` 주입 기록 | `src/todo/fanout-reminder.ts`, `src/server.ts` | adapted | opencode 플러그인에는 로거 API가 없다. 그래서 경고(`console.warn`)와 같은 방법으로 서버 로그에 한 줄을 쓴다(`console.info`). 줄은 `opencode-omo-plugin: todo-fanout-reminder injected {"sessionID":...,"op":...}`이고, senpi와 같이 sessionID와 op를 담는다. |
| 실제 실행 | `qa/scenarios/e24.ts`, `qa/scenarios/e25.ts`, `qa/scenarios/e29.ts`, `qa/probe/index.ts` | adapted | E24: ulw 세션에서 todo `init` 뒤 `append`를 부르면, 세션에 저장한 todo 결과와 마지막 모델 요청의 todo 결과 모두에서 첫 결과 하나만 리마인더를 마지막 별도 블록으로 가진다. E25: ulw가 아닌 세션의 todo 결과는 리마인더를 가지지 않는다. E29: `todo_fanout_reminder: false`이면 ulw 세션(지시문을 받음)의 todo 결과도 리마인더를 가지지 않는다. 프로브는 도구 결과마다 도구 이름, 결과 형식, 블록마다의 끝부분을 기록한다. |

## Gate reviewer

oh-my-openagent 커밋 `3979885dd1`의 senpi `packages/senpi-task/src/agents/builtin/gate-reviewer.ts`와 비교한다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `description` | `src/gate-reviewer/prompt.ts` | match | 원문 그대로이다. |
| `prompt` 명령 실행 줄 | `src/gate-reviewer/prompt.ts` | adapted | 원문 `When the session routes bash through eval, run commands inside a JS eval cell with `await tool.bash({ command: "..." })`; otherwise use the direct bash tool.` -> `When Code Mode is on, run commands inside a Code Mode `execute` call; otherwise use the direct `shell` tool.` |
| `prompt` 보고서 경로 줄 | `src/gate-reviewer/prompt.ts` | adapted | 원문 ``Write your report artifact to `<attemptDir>/<goalId>-gate-review.md`, where you read `currentAttemptDir` inside a JS eval cell: ``const { agentToolkit } = await import(`${env("OMO_AGENT_TOOLKIT_SDK_ROOT")}/sdk.js`); const s = await agentToolkit.status(); print(s.result?.currentAttemptDir)`` (`.omo/evidence/ulw/<session>/<goalId>/a<attempt>`); when no ulw-loop plan exists, fall back to `.omo/evidence/<goal>-gate-review.md`.`` -> ``Write your report artifact to `.omo/evidence/<goal>-gate-review.md`.`` ulw-loop SDK가 없어서 senpi의 대체 경로만 둔다. ulw-loop를 옮기면 되돌린다. |
| `prompt`의 나머지 | `src/gate-reviewer/prompt.ts` | match | 원문 그대로이다. `remove-ai-slops`, `programming` 스킬은 "when available"이므로 없으면 프롬프트의 기준을 직접 적용한다. |
| 이름 `omo-native-gate-reviewer` | `src/gate-reviewer/agent.ts` | adapted | 이 플러그인의 에이전트 id는 `gate-reviewer`이다. senpi처럼 표시 이름을 따로 두지 않는다. |
| `tools`(`eval`, `read`, `find`, `grep`, `ls`, `bash`, `write`, `lsp_*`) | `src/gate-reviewer/agent.ts`, `src/agents/curated.ts` | adapted | `read`, `glob`, `grep`, `shell`, `write`, Code Mode `execute`, 등록된 `lsp_*`를 허용한다. opencode는 `write`의 파일 쓰기를 `edit` 권한으로 확인한다. 그래서 `edit`도 허용하고, 그 결과 `edit` 도구도 보인다. `ls` 도구는 opencode에 없다. explore·librarian과 같은 헬퍼로 등록한다. 그래서 전역 `allow`도 목록 밖의 동작을 허용하지 못한다. 거부 메시지는 "read-only"라고 말하지 않는다. `edit` 도구가 보이는 것은 오너 결정이다. 쓰기 범위는 senpi의 `write`와 같다(경로 제한 없음). senpi gate-reviewer에는 경로 규칙이 없다. 그래서 `external_directory`를 허용한다. gate-reviewer는 작업 디렉터리 밖의 notepad(`mktemp -t`)와 증거(`$RUN_TMP`)를 읽을 수 있다. explore·librarian의 나머지 읽기 규칙(`.env` 읽기 `ask`, `subagent` `deny`)은 붙이지 않는다(`readOnly: false`). 그 결과 `subagent`는 전체 거부 규칙과 권한 훅이 거부한다. |
| `mode: "subagent"`, `executionMode: "in-process"`, `categories: ["deep", "unspecified-high"]`, `variant: "high"` | `src/gate-reviewer/agent.ts` | adapted | senpi처럼 category에서 모델만 가져온다. `deep`, `unspecified-high` 순서로 보고, 꺼지지 않았고 `categories.<이름>.model`이 있는 첫 category의 모델을 쓴다. 플러그인의 `categories`만 본다. opencode 설정의 `agents.deep`, `agents.unspecified-high`는 보지 않는다. senpi처럼 에이전트의 variant `high`가 category의 `variant`보다 우선한다. opencode는 variant를 모델 안에 두므로 고른 모델에 `high`를 넣는다. 그런 category가 없으면 모델이 없고, 호출한 에이전트의 모델과 variant로 실행한다(Category 라우팅 절의 모델 순서). 이때만 senpi와 다르다. senpi는 호출한 모델에도 `high`를 적용하지만, opencode에는 모델 없이 variant만 정하는 에이전트 설정이 없다. opencode 설정의 `agents.gate-reviewer.model`이 이보다 우선한다(README). 실행 모드는 opencode에 없다. 실행 중 다음 category 모델로 넘어가는 fallback은 없다. E2E E33으로 확인한다. |
| 실제 실행 | `qa/scenarios/e22.ts` | adapted | E2E E22: 부모가 `subagent`로 gate-reviewer를 시작한다. gate-reviewer가 명령을 실행하고 `.omo/evidence/*gate-review.md`에 APPROVE 보고서를 쓴다. |

## Category 라우팅

oh-my-openagent 커밋 `ceec5ecc4b`의 `packages/senpi-task/src/category/`(`google-`, `openai-`, `anthropic-`, `kimi-categories.ts`, `builtins.ts`, `resolver.ts`), `packages/senpi-task/src/tools/task/description.ts`, `packages/senpi-task/src/manager/manager-helpers.ts`, `packages/omo-config-core/src/schema/category.ts`, `legacy-category-names.ts`와 비교한다. senpi는 `task` 도구의 `category` 인자로 자식을 시작한다. opencode에는 그 인자가 없다. 그래서 category마다 같은 이름의 opencode 서브에이전트를 등록한다. 모델은 `subagent` 도구의 `agent` 인자로 category를 고른다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| builtin category 9개(`visual-engineering`, `artistry`, `ultrabrain`, `deep`, `architect`, `quick`, `unspecified-low`, `unspecified-high`, `writing`)와 `description`, `callerGuidance` | `src/category/definitions.ts`, `src/category/register.ts` | match | 텍스트는 원문 그대로이다. category마다 `mode: "subagent"` 에이전트 하나를 등록한다. 권한은 opencode 기본값(모든 도구)이다. senpi category 자식도 모든 도구를 쓴다. |
| `task` 도구 설명의 category 목록(`- <이름>: <설명>` 뒤 줄에 callerGuidance를 한 단계 들여 씀) | `src/category/register.ts` | adapted | 메인 에이전트는 opencode `subagent` 도구 설명의 서브에이전트 목록(`- <id>: <설명>`)에서 category를 본다. 에이전트 설명을 `<설명>\n  <callerGuidance>`로 두어서 같은 모양이 된다. 목록은 다른 서브에이전트(explore, librarian 등)와 함께 이름순이다. senpi는 category를 `Available categories` 아래에 따로 둔다. E2E E33으로 확인한다. |
| 모델 선택: `categories.<이름>.model`/`models`, builtin 기본 모델(예: quick은 `gpt-6-luna-fast`), fallback 체인, 실행 중 다음 모델로 재시도 | `src/category/register.ts`, `src/options.ts` | adapted | 오너 결정이다. 모델은 플러그인 설정의 `categories.<이름>.model`(`variant` 포함)이다. 없으면 에이전트에 모델을 두지 않는다. 그러면 opencode는 호출의 `model` > 에이전트 모델 > 부모 세션 모델 순서로 고른다(`opencode:packages/core/src/tool/plugin/subagent.ts`). 예전 opencode용 omo처럼 메인 세션 모델이 기본값이다. builtin 기본 모델, fallback 체인, 재시도는 없다. senpi는 category에 call-site `model`을 거부하지만 opencode `subagent`는 받는다. E2E E33: 설정한 quick은 `gpt-6-luna-fast`, 설정하지 않은 writing은 메인 세션의 `gpt-6-luna`로 실행한다. |
| 모델 게이트(`requiresModel`: ultrabrain·deep은 `gpt-6.2-astra`, architect는 `claude-fable-5-2`·`claude-fable-5-1`)와 죽은 체인 게이트(`isCategoryChainViable`) | 없음 | skipped | 오너 결정이다. 모델이 메인 세션에서 오므로 게이트가 없다. category 9개를 항상 등록한다. 그래서 senpi 목록의 `(requires ...)` 표시도 없다. |
| `promptAppend`(category별 일반 문구) | `src/category/definitions.ts`, `src/category/register.ts` | match | 원문 그대로이다. senpi `promptAppendForCategory`와 같이 설정의 `prompt_append`를 빈 줄 하나 뒤에 붙인다. senpi(`manager-helpers.ts`)와 같이 자식 프롬프트 뒤에 `\n\n`으로 붙인다. opencode `prompt` 훅이 새 자식 세션의 첫 프롬프트(opencode가 붙이는 `You are a subagent spawned by another session.` 줄로 시작)에만 붙인다. 같은 세션에 다시 보내는 프롬프트에는 붙이지 않는다(senpi `task_send`와 같다). `sessionID`와 다른 category를 주어 자식을 다른 category로 바꾼 후속 프롬프트도 새 category의 문구를 받지 않는다. senpi `task_send`는 category를 바꿀 수 없으므로 대응하는 경우가 없다. 에이전트의 `system`은 opencode 기본 시스템 프롬프트를 바꾸므로 쓰지 않았다. E2E E33으로 확인한다. |
| `resolvePromptAppend`(모델에 따른 GPT 문구: ultrabrain·unspecified-high의 GPT-6 Astra 문구, deep의 GPT-5.5/5.6/6 문구) | 없음 | skipped | 오너 결정이다. 모델에 관계없이 일반 문구 하나를 쓴다. 되돌리려면 `openai-categories.ts`의 `ULTRABRAIN_CATEGORY_PROMPT_APPEND_GPT_6_ASTRA`, `DEEP_CATEGORY_PROMPT_APPEND_GPT`, `UNSPECIFIED_HIGH_CATEGORY_PROMPT_APPEND_GPT_6_ASTRA`와 `resolve*CategoryPromptAppend`를 옮긴다. |
| omo.json `categories.<이름>`의 `disable`, `description`, `tools`, `prompt_append`, `variant` | `src/options.ts`, `src/category/register.ts` | adapted | 오너 결정이다. opencode 에이전트 설정에 바로 대응하는 키만 플러그인 옵션 `categories`로 받는다. `disable`은 에이전트를 등록하지 않는다(옛 이름 포함). `description`은 senpi 설명을 바꾸고 callerGuidance는 그대로 둔다(senpi와 같다). `tools`(도구 이름: true/false)는 에이전트의 허용·거부 규칙이다. 이름은 opencode 도구 이름이다(예: `shell`). opencode는 사용자의 전역 `permission`을 이 규칙 뒤에 붙이므로 거부는 `permission.evaluate` 훅으로도 지킨다. |
| omo.json `categories.<이름>`의 `temperature`, `top_p`, `max_tokens`/`maxTokens`, `reasoning`/`reasoningEffort`, `thinking`, `textVerbosity`, `provider_options`, `models`, `fallback_models`, `models_distribution`, `max_prompt_tokens`, `is_unstable_agent`, `warn_unavailable` | `src/options.ts` | skipped | 오너 결정이다. opencode 에이전트 설정에 대응하는 필드가 없다. 추론 강도는 모델의 `variant`로 정한다. 이 키는 서버 로그에 보고하고 무시한다. |
| 사용자가 만든 category(builtin에 없는 이름) | `src/options.ts` | skipped | builtin 9개만 등록한다. 다른 이름은 서버 로그에 보고하고 무시한다. 다른 서브에이전트는 opencode 설정의 `agents`로 만든다. |
| 플러그인 설정과 opencode `agents.<category>` 설정의 우선순위 | `src/category/register.ts` | adapted | senpi에는 opencode 에이전트 설정이 없다. opencode는 사용자의 `agents.<id>`를 플러그인 뒤에 적용한다. 그래서 같은 값은 `agents.<category>`가 이긴다. E2E E33: `categories.artistry.model`이 `gpt-6-luna-fast`이고 `agents.artistry.model`이 `openai/gpt-6-sol`이면 artistry의 모델은 `openai/gpt-6-sol`이다. |
| 옛 이름 `deep-low`, `deep-high` -> `deep`(`canonicalCategoryName`) | `src/category/definitions.ts`, `src/category/register.ts` | adapted | 목록에 보이지 않는(`hidden`) 같은 에이전트로 등록한다. opencode는 숨은 에이전트도 이름으로 시작할 수 있다. 설정 키의 옛 이름은 읽지 않는다. |
| 실제 실행 | `qa/scenarios/e33.ts`, `qa/probe/index.ts` | adapted | E33(`openai/gpt-6-luna`): 부모 요청의 `subagent` 설명에 category와 설명·callerGuidance가 있고, 끈 ultrabrain과 옛 이름은 없다. quick·writing 자식의 모델과 첫 프롬프트 끝(일반 문구, `prompt_append`), 다시 보낸 프롬프트에 문구가 없음, `agents.artistry` 우선, gate-reviewer 모델과 variant `high`(category의 `low` 대신), writing의 `shell` 거부 규칙을 확인한다. 프로브는 요청마다 `subagent` 도구 설명과 메시지의 끝부분을 기록한다. |

## 번들 스킬

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `shared-skills/skills/ast-grep/` | `skills/ast-grep/`, `src/skills/register.ts` | match | 모든 파일을 바꾸지 않고 실었다(upstream `code-yeongyu/ast-grep-skill` `3148c69`). opencode `skill.transform`으로 등록한다. |
| `omo-senpi/skills/ulw-loop/`(SKILL.md, `references/`) | `skills/ulw-loop/SKILL.md` | adapted | 초안이다. 이식이 진행 중이어서 초안을 싣는다. frontmatter(`name`, `description`, `argument-hint`, `metadata`)는 원문 그대로이다. 본문은 opencode 도구(`create_goal`, `todo`, `subagent`, `gate-reviewer`)로 쓴 짧은 절차이다. loop SDK, 상태 파일, `references/`는 없다. **원문을 되돌리거나 구현해야 한다.** |
| `shared-skills/skills/ulw-execute/` | `skills/ulw-execute/SKILL.md` | adapted | 초안이다. 이식이 진행 중이어서 초안을 싣는다. frontmatter(`name`, `description`, `argument-hint`)는 원문 그대로이다. 원문에는 `metadata`가 없다. 본문은 오케스트레이터 규칙과 짧은 절차이다. `argument-hint`의 옵션은 초안이 아직 처리하지 않는다. Boulder 상태, 계속 진행 훅, 단계별 게이트, `--make-pr`·`--ship`·`--light` 옵션은 없다. **원문을 되돌리거나 구현해야 한다.** |
| 지시문의 ulw-loop·ulw-execute 조건 문단 | `skills/ultrawork/SKILL.md` | match | 원문 그대로이다. |
| `omo-senpi/skills/ultrawork/SKILL.md` | `skills/ultrawork/SKILL.md`, `src/skills/register.ts`, `src/ultrawork/directive.ts` | adapted | senpi처럼 스킬로 싣는다. frontmatter(`name`, `description`, `metadata`)는 원문 그대로이다. 본문은 위 Ultrawork 절의 지시문 줄 표대로 바꾼 지시문이다. 키워드 훅은 이 본문을 지시문으로 넣는다. 스킬을 불러온 기록에는 다시 넣지 않는다(Ultrawork 동작 표). `references/gpt.md`는 싣지 않는다. |

## Comment checker

oh-my-openagent 커밋 `3979885dd1`의 senpi `packages/omo-senpi/src/components/comment-checker/`와 `packages/comment-checker-core/src/`와 비교한다. comment-checker-core는 npm에 없는 내부 패키지이다. 그래서 필요한 코드를 `src/comment-checker/`로 가져왔다. 가져온 파일은 Sustainable Use License 1.0을 유지한다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| 경고 텍스트(바이너리 기본 메시지, `--prompt` 없음)와 머리말 `comment-checker found issues in <path>:` | `src/comment-checker/hook.ts` | match | 바이너리가 stderr에 쓴 텍스트를 줄이지 않고 붙인다. 오너 결정이다. |
| `component.ts` `tool_result` 이벤트 | `src/comment-checker/hook.ts`, `src/server.ts` | adapted | opencode 도구 `execute.after` 훅을 쓴다. 성공한 결과에만 실행한다. senpi와 같이 파일마다 경고를 별도 text 블록으로 결과 content의 끝에 붙인다. 블록은 `comment-checker found issues in <path>:`로 시작한다. Code Mode에서 스크립트가 받는 문자열 출력에는 블록이 없다. 그래서 각 경고 앞에 빈 줄(`\n\n`)을 넣어 붙인다. 편집을 막지 않고, 모델을 쓰지 않는다. |
| 대상 도구 `write`, `edit`, `apply_patch` | `src/comment-checker/hook.ts` | adapted | opencode의 `write`(`path`, `content`), `edit`(`path`, `oldString`, `newString`), `patch`(`patchText`)이다. 상대 경로는 플러그인 디렉터리에서 시작한다. |
| `apply_patch` 훅 입력(`toApplyPatchHookInputs`) | `src/comment-checker/hook.ts`, `src/comment-checker/runner.ts` | adapted | senpi는 파일마다 `file_path`만 보낸다. 바이너리 0.8.2는 이 입력에 `Skipping: No content to check`로 답하고 검사하지 않는다. 이 플러그인은 패치 텍스트에서 파일마다 이전·이후 줄을 읽는다. 추가한 파일은 `write`(`content`)로, 수정·이동한 파일은 `edit`(`old_string`, `new_string`)로 보낸다. 삭제한 파일은 검사하지 않는다. opencode `patch` 결과에는 파일 메타데이터가 없어서 메타데이터 경로는 가져오지 않았다. |
| `turn_start`마다 보고한 파일 목록 초기화 | `src/comment-checker/hook.ts` | adapted | opencode 훅에는 턴 시작 이벤트가 없다. 턴은 assistant 메시지(`messageID`)이다. 세션마다 마지막 메시지의 목록만 둔다. 세션이 멈추면(`experimental.idle`) 그 세션의 목록을 지운다. 경고가 있었던 파일만 목록에 넣는다(senpi와 같다). |
| `resolver.ts` 탐색 순서: `OMO_COMMENT_CHECKER_BIN`(절대 경로), `@code-yeongyu/comment-checker` 패키지, `PATH`, 공유 캐시 `oh-my-opencode/bin` | `src/comment-checker/resolver.ts` | match | 순서와 캐시 경로(Windows `%LOCALAPPDATA%`, 다른 OS `$XDG_CACHE_HOME` 또는 `~/.cache`)가 같다. |
| 캐시의 버전 마커(`comment-checker.version`) 검사 | `src/comment-checker/resolver.ts` | match | 마커가 omo의 고정 버전 `0.8.0`일 때만 캐시의 바이너리를 쓴다. 예전 omo가 남긴 바이너리는 쓰지 않는다. 폐쇄망에서 캐시에 직접 둔 바이너리는 마커도 있어야 한다([comment-checker-closed-network.md](comment-checker-closed-network.md)). |
| 패키지 로드 오류(`isMissingModuleValue`) | `src/comment-checker/resolver.ts`, `src/comment-checker/hook.ts` | match | `Error` 객체, `MODULE_NOT_FOUND` 코드, `ResolveMessage` 이름은 모듈 없음이다. 다음 위치에서 찾는다. 다른 값을 던지면 `comment-checker binary resolution failed` 로그를 남기고 훅을 끈다. senpi와 같이 `getBinaryPath()` 호출도 같은 규칙을 따른다. |
| agentDirOnly 에이전트 디렉터리 캐시(#15471) | 없음 | skipped | omo 에이전트 디렉터리 설정에 의존한다. opencode에는 그 설정이 없다. |
| `downloader.ts`(실행 중 GitHub 릴리스 다운로드) | 없음 | skipped | 오너 결정이다. 플러그인을 폐쇄망에 번들로 가져가므로 실행 중 네트워크를 쓰지 않는다. 바이너리는 npm 의존성의 플랫폼별 선택 의존성에서 온다. |
| `COMMENT_CHECKER_RELEASE_VERSION` `0.8.0` | `package.json` | adapted | 의존성은 `@code-yeongyu/comment-checker` `0.8.2`이다. npm의 `0.8.0`에는 플랫폼별 `optionalDependencies`가 없고 모든 플랫폼 바이너리가 패키지 하나에 있다(267 MB). `0.8.2`는 설치하는 플랫폼의 패키지만 받는 가장 가까운 버전이다. |
| 훅 입력 `transcript_path`, `tool_response`, `tool_name`(`hook-input.ts`) | `src/comment-checker/hook.ts` | adapted | opencode 훅 이벤트에는 세션 파일 경로가 없어서 `transcript_path`는 빈 문자열이다. `tool_response`는 보내지 않는다. 바이너리 0.8.2는 이 값이 있어도 없어도 같은 출력을 낸다. patch의 `tool_name`은 `apply_patch`가 아니다. 추가한 파일은 `write`, 수정·이동한 파일은 `edit`이다. 각 입력의 내용이 그 도구의 형식이기 때문이다. |
| 바이너리 없음: 로그 한 번, 세션 동안 비활성 | `src/comment-checker/hook.ts` | adapted | 동작은 같다. 범위는 플러그인 인스턴스이다(다시 로드할 때까지). opencode 서버 플러그인 하나가 여러 세션을 처리하고, 바이너리 상태는 세션과 관계없기 때문이다. E2E E27로 확인한다. |
| `failure-notice.ts` 시작 실패 로그와 UI 알림(`ui.notify`) | `src/comment-checker/hook.ts` | adapted | 다른 훅과 같은 서버 `warn`으로 로그 한 줄(바이너리 경로, 종료 코드, stderr를 JSON으로)을 남기고 훅을 끈다. senpi와 같이 그 도구 호출에서 이미 모은 앞 파일의 경고는 결과에 붙인다. 서버 플러그인에는 도구 결과 이벤트의 UI 알림이 없어서 알림은 뺐다. |
| `reportToolHookStatus` "(OmO) Checking Comments" | 없음 | skipped | opencode에는 도구 훅 상태 표시 API가 없다. |
| comment-checker-core `runner.ts`, `stdin-delivery.ts`(종료 코드 0/2, 시간 초과 30초와 종료 유예 1초, stdin 오류 처리, `failure`) | `src/comment-checker/runner.ts` | match | 프로토콜과 한도가 같다. 실행 전에 바이너리가 있는지 본다. 없어졌으면 빈 결과이고 훅은 켜진 채로 있다. `--prompt` 인자와 Bun FileSink stdin 경로는 쓰지 않아서 뺐다. 출력은 Node 스트림에서 직접 읽는다. |
| 실제 실행 | `qa/scenarios/e26.ts`, `qa/scenarios/e27.ts` | adapted | E26: 모델이 불필요한 주석이 있는 파일을 `write`로 쓰면 그 결과에 경고가 있고 파일 내용은 그대로이다. E27: comment-checker 패키지가 없는 플러그인 사본에서 두 번의 `write`가 성공하고, 결과에 경고가 없고, 서버 로그에 비활성 로그가 한 줄만 있다. |

## Loop guard

senpi 커밋 `fd94da8ccd`의 `packages/coding-agent/src/core/extensions/builtin/loop-guard/`와 비교한다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `policy.ts` 기준값(창 64, 같은 호출 3회, 리마인더 2번 뒤 차단, 차단 3번에 턴 끊기, 거의 같은 호출 5회와 유사도 0.85, 주기 2~6과 반복 3회, 두 배마다 다시 알림) | `src/loop-guard/policy.ts` | match | 값이 같다. |
| `tracker.ts`, `similarity.ts`, `detectors.ts`(정규화한 인자 서명, bigram Dice, 대상 필드 표, 감지 순서 identical·cycle·similar, NoticeGate) | `src/loop-guard/tracker.ts`, `src/loop-guard/similarity.ts`, `src/loop-guard/detectors.ts` | match | 규칙이 같다. 대상 필드 표는 senpi 도구 이름을 그대로 둔다. opencode `read`는 senpi와 같이 `path`를 쓴다. |
| `notice.ts` 리마인더, 차단 이유, 턴 끊기 경고, 회복 메시지 텍스트 | `src/loop-guard/notice.ts` | match | 모델이 받는 텍스트가 원문과 같다. |
| `escalation.ts` 단계(리마인더 2번 뒤 다음 같은 호출은 실행, 그 뒤 차단, 차단 3번째에 턴 끊기, 같은 반복의 다음 턴 끊기는 알리지 않음, 다른 호출이면 처음부터) | `src/loop-guard/escalation.ts` | adapted | 규칙은 같다. senpi는 `tool_execution_start`에서 호출을 기록하고 `tool_call`에서 호출 ID로 결정을 찾는다. opencode는 두 단계가 같은 `execute.before` 훅에 있다. 그래서 호출 ID 표와 `turn_end` 정리 없이 기록을 바로 넘긴다. opencode는 한 응답의 병렬 호출마다 `execute.before`를 동시에 실행한다. 그래서 기록, 감지, 결정을 첫 `await`(리마인더 전송) 전에 한다. 그러면 병렬 응답에서도 호출 순서대로 결정한다(같은 호출 10개이면 6개 실행, 차단 1~2, 9번째에서 턴 끊기, 9·10번째는 중단). |
| `index.ts` `tool_execution_start`·`tool_call` 이벤트 | `src/loop-guard/hook.ts`, `src/server.ts` | adapted | opencode tool `execute.before` 훅 하나를 쓴다. 차단은 훅이 던진 오류이다. opencode는 그 호출만 실패시키고 오류 메시지(차단 이유)를 도구 결과로 보인다. senpi의 `block` 결과와 같다. |
| 리마인더·escalation 메시지(`sendMessage` steer, `triggerTurn: false`, 표시함) | `src/loop-guard/hook.ts` | adapted | `session.synthetic`(`delivery` 기본값 steer, `resume: false`)이다. 모델은 다음 모델 호출 전에 받는다. senpi 렌더러는 알림 상자에 제목, 이유, 펼친 줄을 그린다. opencode TUI는 synthetic 메시지의 `description` 한 줄만 `◈` 아이콘 뒤에 보인다(`◈ ⚠ Loop guard · identical calls ×3 (read)`). 그래서 렌더러 제목만 `description`으로 쓴다. |
| 턴 끊기 `ctx.abort("system")`, `agent_settled`의 회복 메시지(`triggerTurn: true`, 표시 안 함) | `src/loop-guard/hook.ts` | adapted | `session.interrupt` 뒤 `session.wait`가 끝나면 회복 메시지를 `session.synthetic`(새 턴을 시작함)으로 보낸다. senpi처럼 escalation 메시지 전송이 실패해도 턴은 끊는다. `wait`가 끝나기 전에 사용자 프롬프트가 세션 상태를 지웠으면 회복 메시지를 보내지 않는다. senpi는 사용자 입력에서 `pendingRecoveryToolName`을 지운다. 회복 메시지에는 `description`이 없다. opencode TUI는 `description`이 없는 synthetic 메시지에 줄을 만들지 않는다. 그래서 senpi처럼 회복 메시지는 TUI에 보이지 않는다. 새 턴은 턴 끊기 알림 줄 바로 밑에서 시작한다. senpi는 `ctx.abort` 뒤 같은 응답의 남은 호출을 준비하지 않는다(`batch_abort`, `tool_execution_start` 없음). opencode는 그 호출의 `execute.before`도 실행한다. 그래서 턴 끊기를 결정하면 첫 `await` 전에 세션에 표시한다. 끊긴 턴이 끝날 때(`session.wait` 뒤, 회복 메시지 전)나 사용자 프롬프트까지 그 세션의 다른 호출은 도구와 상관없이(Code Mode 안의 호출도) 기록하지 않고 `Operation aborted` 오류로 막는다. senpi의 eval 셀도 끊긴 턴과 같은 abort signal을 쓴다. 이 텍스트는 senpi가 중단된 호출에 주는 결과와 같다. senpi는 배치의 모든 호출을 준비한 뒤 실행한다. 그래서 같은 응답의 앞 호출도 실행하지 않고 `Operation aborted`로 끝낸다. opencode는 `execute.before`를 통과한 호출을 바로 실행한다. 그래서 턴 끊기 전에 허용한 호출은 실행되고, 차단한 호출은 차단 이유를 보인다. senpi는 abort를 차단 결과보다 먼저 본다. 그래서 senpi처럼 턴을 끊는 호출(차단 3번째와 같은 반복의 다음 턴 끊기) 자신도 차단 이유 대신 `Operation aborted`를 보인다. |
| 턴 끊기 UI 토스트(`ctx.ui.notify`) | 없음 | skipped | 서버 플러그인에는 토스트 API가 없다. escalation 메시지의 알림 줄(`! Loop guard · turn interrupted (<tool>)`)이 같은 정보를 보인다. |
| wake source·continuation hold 이벤트(`WAKE_SOURCE_STATE_EVENT`, `CONTINUATION_HOLD_STATE_EVENT`) | 없음 | skipped | senpi 세션 활성 감시기와 goal 계속 진행이 읽는 내부 이벤트이다. opencode에서는 끊긴 실행 뒤 `experimental.idle`이 실행되지 않는다. 그래서 이 플러그인의 goal 계속 진행은 끊긴 턴 뒤에 시작하지 않는다. |
| 상태 초기화(`session_start`, `session_shutdown`, 확장이 아닌 사용자 입력) | `src/loop-guard/hook.ts` | adapted | 상태는 메모리의 세션별 Map이다(상태 저장 규칙 3). 사용자 프롬프트(`prompt` 훅)와 세션 삭제(`session.deleted`)에서 그 세션의 상태를 지운다. synthetic 메시지는 `prompt` 훅을 실행하지 않는다. 그래서 senpi처럼 확장 메시지는 상태를 지우지 않는다. |
| 추적 대상 호출 | `src/loop-guard/hook.ts` | adapted | 최상위 호출만 센다(Code Mode `execute` 호출 포함). senpi eval 안의 호출은 `tool_execution_start`를 내지 않는다. 그래서 Code Mode 안의 호출(`codemode: true`)은 세지 않는다. 그러나 턴 끊기 표시가 있는 동안에는 Code Mode 안의 호출도 `Operation aborted`로 막는다. |
| 실제 실행 | `qa/scenarios/e30.ts` | adapted | E30: 모델이 한 응답에서 같은 `read` 호출 10개를 병렬로 하면, identical 리마인더 두 개(×3, ×6), 차단 오류(`Loop guard blocked repeated call 1`~`2`), 턴을 끊는 호출과 같은 응답의 남은 호출의 `Operation aborted` 오류, escalation 메시지, 턴 끊기, 회복 메시지와 새 턴이 순서대로 생긴다. 차례로 호출하는 모델은 첫 리마인더에서 멈춘다. |
| TUI 화면 | `qa/tui-loop-guard.ts`, `docs/images/loop-guard-*.png` | adapted | 실제 opencode TUI에서 E30 프롬프트를 실행하고 화면을 PNG로 찍는다. 기본 verbosity(`low`)에서는 병렬 호출이 `+ 10 reads, 1 tool` 한 줄로 접힌다. `verbosity: high`, `grouping: none`에서는 호출마다 `→ Read` 줄이 있고, 실패한 줄은 빨간색이다. 그 줄을 누르면 차단 이유가 보인다. senpi 알림 상자의 이유와 펼친 줄은 없다. |

## Nested AGENTS.md

senpi 커밋 `fd94da8ccd`의 `packages/coding-agent/src/core/extensions/builtin/nested-agents-md/`(oh-my-openagent `packages/agents-md-core/`)와 비교한다. 오너 결정으로 옮기지 않았다. opencode 2.5.1 `read` 도구(`packages/core/src/tool/plugin/read.ts`, `packages/core/src/session/instructions.ts`)가 같은 일을 한다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `read` 뒤 하위 디렉터리 AGENTS.md 주입(`index.ts`, `core/`) | 없음 | skipped | opencode `read`가 읽은 파일의 디렉터리부터 위로 AGENTS.md를 찾아 세션마다 한 번 넣는다. 플러그인을 더하면 같은 파일이 두 번 들어간다. 오너 결정이다. 아래 행은 opencode 동작과 omo의 차이이다. E2E E31로 opencode 동작을 확인한다. |
| 주입 위치: `read` 결과 뒤에 `[Directory Context: <경로>]` 블록 | 없음 | skipped | opencode는 `read` 결과를 바꾸지 않고 별도 synthetic 메시지(`Instructions from: <경로>`)로 넣는다. |
| 자르기: 파일당 32KB, 읽기당 128KB, 자른 파일에 안내문 | 없음 | skipped | opencode는 자르지 않는다. 512KB보다 큰 파일은 넣지 않는다. |
| 파일 이름: AGENTS.md만 | 없음 | skipped | opencode는 AGENTS.md가 없는 디렉터리에서 CLAUDE.md를 읽는다. |
| 범위: 세션 디렉터리(루트)는 빼고, 루트 밖 파일은 넣지 않음 | 없음 | skipped | opencode는 세션의 현재 디렉터리와 프로젝트 위치와 그 위를 뺀다(이미 시작 지시문에 있다). 로컬 프로젝트 밖의 파일은 넣지 않는다. |
| 압축 뒤 캐시 지움, `--no-nested-agents` 플래그, `/nested-agents` 명령과 상태 표시 | 없음 | skipped | opencode는 세션 기록에서 이미 넣은 파일을 찾는다. 압축으로 기록에서 빠진 파일은 다시 넣는다. 끄는 플래그와 명령은 없다. |
| 실제 실행 | `qa/scenarios/e31.ts` | adapted | E31: 하위 디렉터리 `nested/AGENTS.md`가 있고 모델이 그 디렉터리의 파일 두 개를 `read`하면, 그 AGENTS.md가 `Instructions from: <경로>`로 시작하는 synthetic 메시지로 한 번만 들어간다. |

## 포매터

oh-my-openagent 커밋 `3979885dd1`의 `packages/omo-senpi/src/components/formatter/formatter.ts`, `components/lsp/index.ts`와 비교한다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| 편집 뒤 포매터 실행(biome, prettier, rustfmt, gofmt, ruff 등) | 없음 | skipped | opencode가 파일을 쓴 뒤 포매터를 실행한다(`opencode:packages/core/src/formatter.ts`, `opencode:packages/core/src/formatter/builtins.ts`, `opencode:packages/core/src/file-write.ts`). |

## Plan 게이트

oh-my-openagent 커밋 `428ec99350`의 `packages/senpi-task/src/agents/invocation-guard.ts`, `packages/senpi-task/src/tools/task/invocation-gate.ts`, `packages/omo-senpi/src/components/task/skill-invocation-tracker.ts`, `skill-invocation-handoff.ts`와 비교한다. plan-consultant와 plan-reviewer는 아직 이 플러그인에 없다(harness-status 예정). 게이트는 에이전트 이름으로만 정하므로 두 에이전트를 등록하면 바로 적용된다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| `AGENT_INVOCATION_CONDITIONS`(plan-consultant, plan-reviewer: ulw-plan 사용자 요청, 계획 파일, ulw-execute 금지), `evaluateInvocationGuard`의 판정 순서(금지가 먼저) | `src/plan-gate/guard.ts` | match | 원문 그대로이다. |
| 거부 메시지 세 가지 | `src/plan-gate/guard.ts` | adapted | 원문 그대로이다. 한 곳만 바꾸었다. 사용자 요청이 없을 때의 메시지에서 `running /skill:ulw-plan` -> `attaching the ulw-plan skill to their prompt (/skills)`. opencode에는 `/skill:` 명령이 없고 사용자는 TUI `/skills`로 스킬을 프롬프트에 첨부한다. ulw-plan 스킬은 plan 에이전트와 함께 등록한다. 오너 결정(질문 3)이다. |
| `invocation-gate.ts`: task 도구가 `manager.start` 전에 게이트를 봄 | `src/plan-gate/register.ts` | adapted | opencode에는 senpi task 도구가 없다. subagent 도구와 Code Mode 에이전트는 자식을 만들기 전에 `permission.assert({ action: "subagent", resources: [agent.id] })`를 부른다. `permission.evaluate` 훅이 그 확인을 `deny`로 바꾸고 거부 메시지를 넣는다. 모델은 도구 오류(`permission.rejected`)로 메시지를 원문 그대로 받는다(E2E E32). |
| invoked 경로: `skills/<이름>/SKILL.md` `read` 결과, `/skill:<이름>`, 펼친 `<skill name="...">` 블록 | `src/plan-gate/tracker.ts`, `src/plan-gate/register.ts` | adapted | SKILL.md `read`는 같다. opencode 모델은 스킬을 `skill` 도구(`id`)로 로드한다. 그래서 성공한 `skill` 호출도 센다. `/skill:`과 펼친 블록 대신 사용자가 프롬프트에 첨부한 스킬(`prompt.skills`, TUI `/skills`)을 호출이자 요청으로 센다. |
| user-requested 경로: `input` 이벤트, `source`가 `extension`이면 무시 | `src/plan-gate/register.ts` | adapted | opencode에는 입력 출처가 없다. 최상위 세션(부모 없음)의 `prompt` 훅만 사용자 입력으로 센다. `metadata.automation`(모델이 만든 automation도 보냄)과 `metadata.source: "goal"`(goal 시작 템플릿)이 있는 프롬프트는 세지 않는다. synthetic 메시지는 `prompt` 훅을 실행하지 않는다. **차이: 슬래시 명령은 템플릿 본문과 사용자 인자를 합친 텍스트로 `prompt` 훅에 온다. 두 부분을 나눌 수 없어서 템플릿 본문도 사용자 입력으로 센다.** 오너 결정(질문 1)이다. |
| 텍스트 규칙: 주입 블록(`<ultrawork-mode>`, `<system-reminder>`) 제거, `ulw-plan` 단어, 자기 말로 한 계획 요청(영어, 한국어) | `src/plan-gate/tracker.ts` | match | 패턴이 같다. 펼친 스킬 블록 본문 제거는 opencode 프롬프트 텍스트에 스킬 본문이 없어서 뺐다. |
| plan artifact 경로: 성공한 `read`·`write`·`edit`의 `path`, `apply_patch` 본문 | `src/plan-gate/tracker.ts`, `src/plan-gate/register.ts` | adapted | opencode `execute.after` 훅의 `completed` 결과를 본다. `apply_patch`의 `input`은 opencode `patch`의 `patchText`이다. 경로 규칙, 경로별 횟수와 순번, 정렬(횟수, 최근 순)은 같다. 셸로 쓴 파일은 senpi처럼 세지 않는다. Code Mode 안의 호출도 센다. |
| `load_skills`는 자식만 무장 | 없음 | skipped | opencode에는 `load_skills`가 없다. |
| 상태 유지: 메모리, `session_start` 기록 재생(`inputSource` `interactive`·`rpc`만 신뢰), reload handoff, `quit`에서 지움 | `src/plan-gate/tracker.ts`, `src/plan-gate/register.ts` | adapted | 상태를 `ctx.storage`의 `plan-gate:<sessionID>` 키에 둔다(상태 저장 규칙 2, 오너 결정). opencode 플러그인이 읽을 수 있는 세션 기록(`session.context`)은 마지막 압축 뒤의 메시지뿐이고 입력 출처도 없다. 그래서 기록 재생 대신 저장소를 쓴다. senpi와 같이 서버 재시작, 플러그인 다시 로드(opencode는 로컬 플러그인 소스가 바뀌면 다시 로드한다), 압축 뒤에도 상태가 남는다. 세션을 지우면(`session.deleted`) 키를 지운다. 키 하나를 지우지 못하면 경고만 남기고 다음 세션의 키는 계속 지운다. 지운 세션은 메모리에 기록해서, 삭제 전에 시작한 도구의 결과가 늦게 와도 키를 다시 만들지 않는다. 서버가 꺼져 있을 때 지운 세션의 키는 플러그인이 시작할 때 백그라운드에서 지운다(`session.get`이 core 오류 `Session.NotFoundError`를 내는 세션만). senpi의 `quit` 구분은 없다. 한 세션의 읽기와 갱신은 세션별 대기열에서 차례로 실행한다. 그래서 동시에 들어온 도구 결과도 빠지지 않는다. 계획 파일 접촉 순번은 senpi의 tracker 전체 순번 대신 세션별 순번이다(정렬은 세션 안에서만 쓴다). |
| `planArtifactReferences` 노출 | `src/server.ts` | adapted | `setupPlugin`이 `planGate.stateFor(sessionID)`를 돌려준다. ulw-execute가 가장 많이 쓴 계획을 고를 때 쓴다. |
| 실제 실행 | `qa/scenarios/e32.ts` | adapted | E32: opencode.json `agents`의 임시 `plan-reviewer` 서브에이전트로 확인한다. 사용자 요청 없음이면 거부, 사용자의 `ulw-plan` 요청과 `.omo/plans/e32.md` 쓰기 뒤에는 허용(자식 세션 생성), 서버를 다시 시작한 뒤에도 허용, `ulw-execute` 스킬 로드 뒤에는 금지 메시지로 거부. |

## memory

oh-my-openagent 커밋 `ceec5ecc4b`의 `packages/memory-core/src/`, `packages/omo-senpi/src/components/memory/`, `packages/omo-config-core/src/schema/memory.ts`와 비교한다. memory-core는 필요한 파일만 `src/memory/core/`로 옮겼고 파일 배치와 코드는 원본과 같다. 아래 표는 원본과 다른 곳만 적는다. 표에 없는 동작(id 규칙, repo 레이아웃과 시드, git 설정, writer lock, 7개 명령과 오류 문구, frontmatter, 경로 규칙, 비밀 검사, provenance 규칙과 트레일러, 컴파일과 골든 출력, external 목록 한도)은 match이다.

테스트 범위: upstream `packages/memory-core/src/`의 테스트 파일 420개 중 옮긴 core 파일에 해당하는 156개를 `test/memory/core/`로 옮겼다(agreements 원장 채우기에서 facts·journal·people·personas·agreements 테스트를 더함). 옮긴 파일의 테스트 이름과 기대값은 같고, import 경로와 fixture의 자식 프로세스·checker 경로만 다르다. 다음은 옮기지 않았거나 달리 옮겼다.

- 옮긴 파일에서 지운 테스트 정의 11개: post-commit mirror push 5개, 루트 재정의(`OMO_MEMORY_HOME`) 5개, facts persona 1개. 기능을 옮기지 않기로 한 오너 결정에 따른다.
- Q10에서 제외한 lease 모듈(`counting-lease`, `recall-wake-domain`, `reflection-run-domain`)의 테스트: `locks/recall-wake-domain.test.ts` 전체와 `locks/lock-wait-backoff.test.ts`의 recall-wake 사례 1개.
- `memfs/hooks-provenance.test.ts`의 sync adapter 사례와 `concurrency/two-process.test.ts`의 reflection 예약 경합 사례: 옮기지 않은 sync·reflection 모듈이 필요하다.
- `seeds/seeds.test.ts`의 통합 사례 6개는 upstream의 `describe(async ...)`가 bun에서 테스트로 세어지지 않아서 `it`으로 등록했다. 이름과 본문은 같다.
- 옮기지 않은 264개는 위의 `recall-wake-domain`과, 옮기지 않은 core 파일(recall, reflection, dream, sync, palace 등)의 테스트이다.
- Windows 전용 테스트(`git/exec.windows-console.test.ts`, `concurrency/windows-process-tree.test.ts`)는 fixture로 win32 분기를 확인한다. 실제 Windows에서는 실행하지 않았다.

주석: `src/memory/` 연결 코드와 core에서 이 포트가 새로 쓴 주석은 AGENTS.md에 따라 한국어이다. upstream 그대로인 core 파일의 영어 주석은 원본과 비교하기 쉽게 원문을 둔다(이 규칙의 예외).

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| memory 루트 `~/.omo/memory`와 `OMO_MEMORY_HOME` 재정의(`identity/layout.ts`) | `src/memory/core/identity/layout.ts`, `src/memory/core/identity/resolve.ts` | adapted | 루트는 `~/.opencode-omo/memory`이고 환경 변수 재정의가 없다. 두 하네스가 같은 repo를 쓰지 않게 한다(오너 결정). 루트는 함수 인자이고 테스트는 임시 루트를 넘긴다. |
| 옛 ASCII slug 디렉터리 유지(`resolve.ts` `chooseDirectory`) | 없음 | skipped | 새 루트에는 옛 디렉터리가 없다(오너 결정). |
| 세션 cwd 기준 identity(`session-binding.ts`) | `src/memory/binding.ts`, `src/memory/sessions.ts` | adapted | opencode는 세션 디렉터리마다 플러그인 인스턴스를 따로 만든다(실측: 하위 디렉터리 세션은 그 디렉터리의 인스턴스). 그래서 `ctx.location.directory`가 세션 cwd이다. 바인딩 기록은 세션 기록 대신 `ctx.storage`의 `memory-binding:<sessionID>`이다. 충돌하면 senpi처럼 그 세션은 memory를 쓰지 않고, UI 알림 대신 서버 로그에 한 줄을 남긴다. |
| 일회성 실행 경로(`transient-identity.ts`, `transient-sweep.ts`) | 없음 | skipped | headless·자식 실행의 임시 repo이다. 다음 작업으로 미룬다(harness-status). |
| 커밋 전 hook 갱신(`wiring.ts` `useMemoryHookMigration`) | `src/memory/register.ts` | match | senpi와 같이 `migrateMemoryHooks`를 이 패키지의 checker로 등록한다. 옛 omo hook은 다음 쓰기 전에 현재 checker로 바뀌고, 없는 hook은 만들지 않고, omo가 설치하지 않은 hook은 그대로 둔다(오너 결정). senpi의 "checker 없음" 경고 분기는 없다. 이 패키지의 checker는 항상 있다. |
| hook 검사기(`worker/spawn-supervisor-support.ts` `memoryHookChecker`) | `src/memory/engine.ts`, `src/memory/core/memfs/memory-hook-cli.ts` | adapted | 검사기 스크립트는 omo-ai의 memory-run-supervisor 대신 이 패키지의 `memory-hook-cli.ts`이다. 런타임은 senpi처럼 서버 실행 파일(`process.execPath`)과 `BUN_BE_BUN=1`이다. |
| post-commit mirror push(`memfs/hooks-scripts.ts`, `sync/mirror.ts` `getPostCommitHookScript`) | 없음 | skipped | 이식하지 않는다(오너 결정, 다음 작업으로도 하지 않음). pre-commit과 commit-msg hook만 설치한다. 원격 백업은 `/memory-repository set|push`와 `/memfs sync`로 사람이 올릴 때만 된다. `src/memory/core/sync/mirror.ts`에서는 hook 스크립트와 그 상수를 뺐다. |
| projection 블록 표지 `<!-- senpi-memory:<id>:begin -->`(`compile/render.ts`) | `src/memory/core/compile/render.ts` | adapted | 표지 이름은 `opencode-omo-memory`이다(오너 결정). 교체 동작은 같다. |
| projection을 system prompt 문자열 끝에 붙임(`prompt.ts`) | `src/memory/projection.ts` | adapted | opencode `context` 훅의 system part 하나로 넣는다. 같은 identity의 표지가 있는 part가 있으면 그 블록을 바꾼다. 실패하면 senpi처럼 블록 없이 요청을 보낸다. |
| pin 기록(`projection-pin.ts`, 세션 기록 `omo-memory:projection-pin`) | `src/memory/projection.ts` | adapted | `ctx.storage`의 `memory-pin:<sessionID>`이다. 기록 필드(`revision`, `noticedThrough`, `compactionId`, `pinnedAtMs`, `expiryNoticedThroughMs`)는 같다. 압축 id는 `session.context`의 가장 새 `compaction` 항목이다. 다시 고정하는 때(첫 요청, 압축, `/recompile`, 고정한 커밋이 없어짐)는 같다. `noticedThrough`가 없는 #17·#19의 기록은 고정한 revision까지 알린 것으로 읽는다. |
| pin 뒤 변경·만료·nudge `<memory_notice>` 줄(`prompt-notice.ts`, `projection-pin.ts`, `projection-expiry.ts`, `nudge-wiring.ts`) | `src/memory/notice.ts`, `src/memory/projection.ts`, `src/memory/nudge.ts` | adapted | 줄 문구와 순서(nudge, pin 뒤 변경, 만료, agreements)는 원문과 같다(오너 결정). 아래 [memory 명령과 notice 줄](#memory-명령과-notice-줄) 절에 다른 점이 있다. 압축된 메시지 수 줄(recall)과 soul 줄(reflection)은 기능이 없어서 없다. |
| compile 결과 디스크 캐시(`compile/block-persist.ts` 저장소) | 없음 | skipped | 메모리 캐시만 쓴다. 출력은 같다. |
| 도구 매개변수 스키마(typebox) | `src/memory/tool.ts` | adapted | 같은 필드와 설명의 JSON Schema이다. `command`와 `source`는 `enum`이다. |
| 도구 설명, promptSnippet, promptGuidelines | `src/memory/tool.ts`, `src/memory/projection.ts` | adapted | 텍스트는 원문 그대로이다. 설명의 "the harness will sync after the turn" 문장도 그대로 둔다(오너 결정). opencode에는 도구마다 snippet 슬롯이 없어서 `src/todo/system.ts`처럼 `## memory`, snippet, 지침 두 줄을 system text part 하나로 넣는다. 이미 넣었는지는 `## memory\n`로 시작하는 part만 본다. memory 파일에 snippet과 같은 줄이 있어도 섹션은 들어간다. senpi는 eval 안에 숨긴 도구의 지침도 넣는다(`agent-session.ts` `_rebuildSystemPrompt`, senpi#5335). 그래서 요청의 도구에 memory가 있거나 opencode Code Mode의 `execute`가 있으면 섹션을 넣는다(실측: Code Mode에서는 `context` 이벤트의 도구에 memory가 없고 `execute`가 있으며, memory는 `execute` 안에서 불린다). 플러그인은 요청별 Code Mode 목록을 볼 수 없어서 `execute`가 있으면 memory도 그 안에 있다고 본다. 둘 다 없는 요청에는 넣지 않는다. |
| `executionMode: "sequential"` | `src/memory/sessions.ts` | adapted | 세션별 Promise 체인으로 같은 세션의 호출을 차례대로 실행한다. 프로세스 사이는 같은 writer lock이다. |
| 도구 결과(`okResult`, `details`, `label`, `renderShell`, render 콜백) | `src/memory/tool.ts` | adapted | `{ content }`만 돌려준다. opencode 도구 결과에는 이 슬롯들이 없다. |
| 잘못된 인수의 오류 문구(typebox 검사) | 없음 | adapted | opencode가 execute 전에 JSON Schema를 검사하고 오류 문구를 만든다. |
| `memory.enabled: false`(`wiring-static.ts` 도구 등록, `tools.ts` unbound 오류) | `src/memory/register.ts`, `src/server.ts` | match | senpi와 같이 도구는 항상 등록한다. 꺼져 있으면 세션이 바인딩되지 않아서 호출은 senpi의 unbound 오류 문구를 준다(오너 결정). senpi는 등록한 도구의 지침을 system prompt에 넣고(`agent-session.ts`의 도구 지침 수집) projection 블록은 넣지 않는다. 그래서 여기도 `## memory` 도구 섹션만 넣는다. 바인딩된 세션만 쓰는 훅(turn 수, 읽은 버전, 자기 repo 읽기 권한, hook 갱신)은 등록하지 않는다. |
| 오류 결과(`errorResult`, `isError`, `errorCode: "stale_read"`) | `src/memory/tool.ts` | adapted | opencode 도구 오류(`Tool.Error`)로 던진다. 메시지는 같다. stale-read는 `metadata.errorCode`가 `"stale_read"`이다(실측: `Tool.Error`에 `metadata` 필드가 있음). |
| provenance 주입(`nudge-wiring.ts` `tool_call`, `memory-tool-provenance.ts`) | `src/memory/tool.ts` | adapted | 실행할 때 호스트가 넣는다. 모델이 보낸 `provenance`는 버린다. 세션 조회, turn 수, 대화 읽기는 senpi의 호출 제한(`boundMemoryCall`, 180초와 취소) 안에서 한다. 대화는 `source`가 `user`일 때만 읽고, 읽지 못하면 경고를 남기고 claim을 `agent`로 낮춘다. `Omo-Turn`은 `ctx.storage`의 `memory-turns:<sessionID>`이고 synthetic이 아닌 사용자 프롬프트마다 1 오른다. 같은 세션의 셈은 차례대로 하고, 마지막으로 센 메시지 id는 다시 세지 않는다. automation과 goal 프롬프트는 세지 않는다(senpi는 extension 입력을 세지 않음). **차이: senpi는 받아들인 입력만 센다. opencode에는 입력을 받아들인 뒤의 세션 훅이 없고 `prompt` 훅은 첨부·스킬을 풀기 전에 실행되므로, 그 단계에서 실패한 입력도 센다.** |
| 동의 교환(`consent-exchange.ts`) | `src/memory/consent.ts` | adapted | 규칙은 같다. senpi 세션 가지 대신 opencode `session.context`의 `user`·`assistant` 항목을 읽는다. 이 호출의 assistant 메시지는 호출 id 또는 메시지 id로 찾는다(Code Mode 안의 호출은 메시지에 `execute` 호출 id만 남음). |
| 읽은 버전 기록(`read-versions.ts`) | `src/memory/read-versions.ts` | adapted | opencode `read` 결과 텍스트에는 줄 번호가 붙어 파일 내용과 다르다(실측). 그래서 항상 읽기 앞뒤 stamp가 같을 때 디스크 바이트의 sha256을 기록한다(senpi의 범위 읽기 방법). Code Mode 안의 `read`도 같은 훅을 지난다(실측). |
| write notice와 렌더러(`memory-write-render.ts`) | 없음 | skipped | 사람에게 보이는 알림 줄이다. 다음 작업이다. |
| 자기 repo 읽기 권한 | `src/memory/permission.ts` | adapted | senpi에는 권한 묻기가 없어서 자기 repo 읽기(파일과 디렉터리 목록)가 막히지 않는다. opencode는 작업 디렉터리 밖 읽기를 사용자 권한 설정에 따라 묻는다. 그래서 바인딩된 자기 repo를 `read`로 읽을 때만 `external_directory`·`read`의 ask를 allow로 바꾼다(오너 결정). repo 안의 디렉터리를 `read`로 읽는 목록도 포함한다(오너 결정). 경로 판단은 senpi `project-memory-grants.ts`의 규칙을 따른다: 처음 본 정규 루트를 고정하고, 대상(없으면 존재하는 가장 가까운 부모)의 실제 경로가 그 안일 때만 허용한다. 끊긴 링크, 풀 수 없는 경로, 다른 곳으로 바뀐 루트, `.git`(senpi처럼 모든 플랫폼에서 대소문자 무시)은 허용하지 않는다. 호출의 세션이 평가의 세션과 같아야 하고, Code Mode는 같은 메시지의 `execute`가 하나이고 하위 호출이 모두 `read`일 때만이다. 출처가 분명하지 않으면 ask를 둔다. deny, 쓰기, 다른 도구, 다른 경로는 그대로이다. |
| 영수증 읽기 알림(`receipt-read-guard.ts`, `unverifiedReceiptNotice`) | 없음 | skipped | memory 파일의 provenance 영수증을 읽을 때 붙는 알림이다. 다음 작업이다(harness-status). |
| memory 읽기 표시(`read-classifier-wiring.ts`의 UI 쪽) | 없음 | skipped | `read` 결과를 memory 읽기로 표시하는 TUI 부분이다. 분류 함수(`memoryReadLocation`)는 읽은 버전 기록에만 쓴다. 다음 작업이다(harness-status). |
| 다른 identity 접근 guard(`guard.ts`), 프로젝트 범위 grant(`project-memory-grants.ts`) | 없음 | skipped | 다음 작업이다. |
| recall, reflection, dream, desktop sync, people, palace, usage ledger와 그 명령(`/sleeptime`, `/reflect`, `/dream`, `/search`, `/people`) | 없음 | skipped | 이 범위 밖이다. facts 추출기와 `/agreements`는 아래 [agreements 원장 채우기](#agreements-원장-채우기) 절, 다른 사람용 명령과 notice 줄은 [memory 명령과 notice 줄](#memory-명령과-notice-줄) 절이다. 기능이 없어서 틀린 문구(REMINDER의 recall 문장, 시드의 reflection 문장, memory pressure 줄의 `/dream`)는 원문 그대로 둔다(오너 결정). |
| 설정(`schema/memory.ts`, `schema/memory-agreements.ts`) | `src/options.ts` | adapted | `enabled`, `agent`, `auto_identity`, `projection`, `compile_warn_tokens`, `facts`(`enabled`, `debounce_settles`, `model`), `agreements`(`enabled`, `needs_human_threshold`, `max_items`), `nudge`(`enabled`, `every_user_turns`)만 읽는다. identity별 덮어쓰기(`agents`)는 읽지 않는다. 기본값은 같다. 다른 키는 경고하고 무시한다. 정수는 zod `int()`처럼 safe integer만 받는다. 잘못된 값은 그 값만 보고하고 기본값을 쓴다. senpi도 잘못된 값만 진단과 함께 빼고 기본값을 쓰므로(`omo-config-core` `loader/layer-validation.ts`, `loader.ts`) 동작은 같다. |
| import 경로(`#memory-external-projection`, `../soul`, `@oh-my-opencode/utils/home-directory`) | `src/memory/core/` | adapted | 이 패키지에는 workspace import map이 없다. `./external-projection`, `../soul/paths`, `identity/home-directory.ts`(utils 파일과 바이트 같음)를 쓴다. 빠진 soul 파일을 끌어오지 않기 위함이다. |
| 테스트 배치(소스 옆 `*.test.ts`) | `test/memory/core/` | adapted | 테스트는 `test/memory/core/`에 같은 배치로 둔다. fixture의 자식 프로세스와 checker 경로만 바꾼다. |
| `tools/memory-apply-patch.ts` wrapper(`runMemoryApplyPatch`), `seeds/index.ts` barrel | `src/memory/core/tools/memory-apply-patch.ts`, `src/memory/core/seeds/index.ts` | match | upstream과 같게 둔다. 제품 코드는 쓰지 않고 이식한 upstream 테스트만 wrapper를 쓴다. 실제 `apply_patch` 명령은 `tools/memory.ts` 경로이다. seeds barrel은 아무 곳에서도 import하지 않는다. |
| lease 모듈(`locks/counting-lease.ts`, `recall-wake-domain.ts`, `reflection-run-domain.ts`) | 없음 | skipped | recall과 reflection이 없어서 옮기지 않는다(오너 결정). locks barrel은 writer lock과 sweep이 쓰는 export만 둔다. |
| 실제 실행 | `qa/scenarios/e34.ts`, `qa/scenarios/e35.ts`, `qa/lib/qa-env.ts`, `qa/e2e.ts` | adapted | 모든 QA 시나리오에서 서버 HOME은 실행 루트 아래이고, `qa/e2e.ts`는 실행 뒤 실제 사용자 홈에 `~/.opencode-omo`가 새로 생기면 실패로 보고한다. E35: `memory.enabled: false`에서 도구는 등록되고 호출은 unbound 오류이며, projection 블록과 memory 디렉터리는 없고, `## memory` 도구 섹션은 하나 있다. QA 설정은 Code Mode이므로 E34와 E35는 memory가 `execute` 안에 있을 때 도구 섹션이 들어가는 것도 확인한다(프로브가 요청의 도구 이름을 기록한다). E34는 끝에 repo 안의 링크를 지나 repo 밖을 읽는 경우가 허용되지 않는지도 확인한다. E34: opencode 기본 권한에서 첫 쓰기의 repo 생성, git 설정과 시드, 트레일러, projection, pin, 자기 repo 읽기, stale-read, user_quote 낮춤, `Omo-Turn`, 새 세션 projection, 디렉터리별 identity를 확인한다. |

### memory 명령과 notice 줄

oh-my-openagent 커밋 `ceec5ecc4b`의 `packages/omo-senpi/src/components/memory/commands/`(`memory.ts`, `memory-unlock.ts`, `memfs*.ts`, `backup.ts`, `remember.ts`, `init.ts`, `recompile.ts`, `memory-repository.ts`, `facts*.ts`, `doctor*.ts`, `skill-frontmatter.ts`, `tokens.ts`, `args.ts`, `types.ts`, `repo.ts`, `metadata.ts`), `worker/failure-detail.ts`, `prompt-notice.ts`, `projection-pin.ts`, `projection-expiry.ts`, `nudge-wiring.ts`, memory-core `sync/mirror.ts`, `tools/adopt-external.ts`, `audit/`, `compile/changes.ts`와 비교한다. 하위 명령, 인자 검사, 출력 형식, 오류 문구, 줄 문구는 원문과 같다. 아래 표는 다른 곳만 적는다.

테스트 범위: memory-core의 `audit/audit.test.ts`, `compile/changes.test.ts`, `sync/mirror.test.ts`, `tools/adopt-external.test.ts`를 import 경로만 바꾸어 옮겼다. `mirror.test.ts`의 post-commit hook 사례(hook 스크립트 검사, commit hook으로 push, unset 뒤 log 줄, 실패한 hook push의 log)는 hook이 없어서 `pushNow`로 push하는 사례로 바꾸거나 뺐고, `mirror-hook-pipes.test.ts`, `mirror-push-log-cap.test.ts`는 옮기지 않았다. 명령과 notice 줄은 `test/memory/commands.test.ts`에서 opencode 명령·훅 입력으로 확인한다.

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| 명령 결과(`respond`: `ctx.ui.notify` + 반환 텍스트) | `src/memory/commands/shared.ts` | adapted | `/agreements`(#19)처럼 info·warning 결과는 TUI 알림(제목 `/<명령>`)이고, senpi가 error 수준으로 알리는 결과는 명령 오류로 던진다. 두 경우 모두 senpi처럼 비밀처럼 보이는 값을 가린다. `/doctor`의 fail 보고도 error 수준이므로 명령 오류이다. |
| 확인·선택 UI(`ctx.ui.confirm`, `ctx.ui.select`) | `src/memory/commands/memfs.ts`, `src/memory/commands/memory.ts` | adapted | opencode 플러그인 명령에는 이 UI가 없어서 senpi의 noninteractive 경로만 있다(오너 결정 B1-Q3). `/memfs reset`은 `--force`가 필요하고, `/memfs restore`는 백업 이름이 필요하며 없으면 있는 백업 목록을 보인다. `/memory unlock`은 `--force` 없이 찾은 내용과 `--force` 안내를 보인다. |
| `/init`(`init.ts`) | `src/memory/commands/turns.ts` | adapted | `/memory-init`으로 등록한다(오너 결정 B1-Q1). opencode에 AGENTS.md를 만드는 기본 `/init`이 있다. 동작은 같다(repo가 없으면 만들고 `[MEMORY INITIALIZATION]` turn을 보냄, repo가 있으면 거부). 그래서 다른 문구의 `/init` 안내(`/memory`의 "run /memfs init or /init", "run /init", `/doctor` persona 줄, 초기화 지시문의 "The user invoked /init.")도 `/memory-init`이다. |
| 명령의 사용자 turn(`ctx.waitForIdle()` + `pi.sendUserMessage`, `/remember`·`/init`) | `src/memory/commands/turns.ts`, `src/memory/register.ts` | adapted | opencode 기본 `/init`(`core/src/plugin/command.ts`)처럼 `session.prompt`로 보낸다. `delivery: "queue"`이므로 지금 실행이 끝난 뒤에 들어간다(waitForIdle 뒤 전송과 같음). senpi처럼 이 turn은 Omo-Turn과 nudge의 user turn 수에 세지 않는다(senpi는 extension 입력을 세지 않음). 사용자 메시지이므로 `prompt` 훅의 notice는 senpi `before_agent_start`처럼 이 turn에도 붙는다. |
| `argumentHint` | `src/memory/commands/register.ts`, `src/memory/agreements-command.ts` | adapted | opencode 명령에는 힌트 칸이 없다. opencode 기본 명령(`/goal`, `/review`)처럼 senpi 힌트를 설명 끝에 붙인다(오너 결정). `/agreements`도 같다. |
| `/doctor` 검사(`doctor-runtime.ts`, `doctor-checks.ts`) | `src/memory/commands/doctor.ts` | adapted | 이 플러그인에 있는 기능의 검사만 한다(오너 결정 B1-Q4): repository, repository-integrity, frontmatter, persona, soul-seed, locks, tokens, projection, audit, facts, skill frontmatter 수리. `checkWorktrees`, `checkAbandonedRuns`, `checkQuarantinedRuns`, `checkReflectionHealth`, `checkGhostReservation`, `checkReceipts`, `checkRuntimeSize`와 `--fix`(`--dry-run`)는 reflection·dream과 같이 넣는다(harness-status 다음 작업). `--json`의 `receipts`, `quarantinedRuns`, `runtimeSize`는 senpi가 계산하지 않을 때의 값(`null`, `[]`, `null`)이다. usage는 `/doctor [--json]`이다. |
| `/memfs status`의 "Skills usage" 블록(`runtime/skills-usage.json`) | 없음 | skipped | skills usage 기록 기능이 이 플러그인에 없어서 그 파일이 없다. senpi도 파일이 없으면 블록을 넣지 않으므로 출력은 같다. |
| `/memory-repository set`의 첫 push 실패 문구 | `src/memory/commands/repository.ts` | match | "... every future commit retries the push."를 원문 그대로 둔다(오너 결정 B1-Q2b). 이 플러그인에는 그 push를 하는 post-commit hook이 없다(위 표). |
| `/memfs restore`의 recall term store 배제(`withRecallTermSavesExcluded`) | `src/memory/commands/memfs.ts` | match | 같은 gate로 감싼다. |
| `/facts retry`의 `factsSink.reconcile` | `src/memory/commands/facts.ts`, `src/memory/extractor.ts` | match | senpi `wiring-static.ts`처럼 현재 세션 identity의 facts wiring `launchExtractor()`를 한 번 부른다. |
| `/recompile`(`bustPromptCache`, `projection-pin.ts` `requestRefresh`) | `src/memory/commands/turns.ts`, `src/memory/projection.ts` | match | 컴파일 캐시를 비우고 refresh epoch과 요청 시각을 올린다. 이 프로세스의 세션은 epoch으로, 저장소에서 다시 읽은 세션은 `pinnedAtMs`가 요청 시각보다 이른지로 다시 고정한다(senpi와 같음). |
| pin 진행(`projection-pin.ts` `advance`)과 notice를 붙이는 자리(`prompt.ts` `before_agent_start`) | `src/memory/notice.ts`, `src/memory/projection.ts` | adapted | senpi는 실행마다 `advance`하고 notice를 숨은 custom 메시지로 남긴다. 여기는 #19의 notice 경로(오너 결정 B1-Q5)대로 사용자 메시지의 `prompt` 훅이 `advance`하고 notice를 그 메시지의 메타데이터에 남기며, `context` 훅이 그 메시지 바로 뒤에 넣는다. 사용자 메시지가 없는 실행(goal의 합성 메시지)의 `context` 훅은 다시 고정만 하고 알리지 않는다. 그동안의 변경과 만료는 다음 사용자 메시지의 notice에 나온다. |
| pin 뒤 변경 줄의 sync 출처(`synced from <device>`) | `src/memory/projection.ts` | skipped | sync가 없어서 출처 목록은 늘 비어 있다. |
| nudge의 user turn 수(`omo-memory:accepted-turns`, `input`·`input_disposition` 이벤트) | `src/memory/nudge.ts`, `src/memory/sessions.ts` | adapted | 세션 항목 대신 `ctx.storage`의 `memory-turns:<sessionID>`(Omo-Turn과 같은 수)이다. senpi의 기준값 `sessionBaselineTurns`는 새 세션에서 늘 0이라 따로 두지 않는다. turn 수를 세는 훅이 notice 훅보다 먼저 이번 메시지를 세므로 senpi의 `pendingTurn`은 없다. 마지막 저장 turn은 senpi처럼 이 세션의 `Omo-Writer: memory-tool` 커밋의 `Omo-Turn`이고, 읽은 HEAD를 메모리에 두어 다음 검사는 그 뒤 커밋만 읽는다. 첫 검사의 `since`(세션 시작 시각)는 읽는 커밋 수만 줄이므로 쓰지 않는다. |
| 설정 `memory.nudge` | `src/options.ts` | match | `enabled`(기본 true), `every_user_turns`(기본 10, 1 이상)는 senpi `OmoMemoryNudgeSchema`와 같다. identity별 덮어쓰기는 읽지 않는다. |
| 실제 실행 | `qa/scenarios/e37.ts`, `qa/scenarios/e38.ts`, `qa/scenarios/e39.ts`, `qa/e2e.ts` | adapted | E37은 모델 turn 없는 명령(`/memory`, `adopt`, `doctor`, `/memfs` 하위 명령 전부, 실행 루트 안 bare repo로 `/memory-repository set|status|push|unset`, `/facts`, `/doctor`, `--json`)을, E38은 `/memory-init`과 `/remember`의 turn과 모델의 memory 저장을, E39는 nudge·pin 뒤 변경·만료 줄과 `/recompile`을 실제 서버와 모델로 확인한다. |

### agreements 원장 채우기

oh-my-openagent 커밋 `ceec5ecc4b`의 `packages/omo-senpi/src/components/memory/`의 facts·agreements 파일(`facts-wiring.ts`, `facts-runner.ts`, `facts-run-*.ts`, `facts-terminal-writes.ts`, `facts-batch-apply.ts`, `facts-record-tool.ts`, `facts-agreement-tool.ts`, `facts-agreements.ts`, `facts-model.ts`, `facts-in-process-launch.ts`, `prompt-notice.ts`, `wiring-notice-inputs.ts`, `agreement-notice.ts`, `commands/agreements.ts`)과 memory-core `facts/`, `agreements/`, `journal/`와 비교한다. 큐·실패 기록·backoff·park·묶음 한도·run 디렉터리·영수증·복구 envelope의 형식과 한도, record 도구의 이름·설명·매개변수·거부 문구·한도, facts persona와 프롬프트, 원장 변경 규칙과 커밋 트레일러, `/agreements`의 검증·목록 형식·오류 문구, `<memory_notice>`의 agreements 줄은 match이다. 아래 표는 다른 곳만 적는다.

테스트 범위: omo-senpi facts 테스트 28개 파일 중 25개를 `test/memory/facts/`로 옮겼다. senpi 세션·모델 레지스트리·onboarding apply·apply RPC·people 경로에만 해당하는 사례는 옮기지 않았다(`facts-apply-rpc`, `facts-provider`, `facts-engine-boundary`의 세션 생애 사례, 대체 모델 사례, 한도를 넘는 단독 실행 사례 등).

| senpi 파일 / 동작 | 플러그인 파일 | 상태 | 이유 |
|---|---|---|---|
| 프로세스 안 자식 에이전트로 추출(`facts-in-process-launch.ts` `buildStart`) | `src/memory/extractor.ts`, `src/memory/facts/facts-launch.ts` | adapted | opencode에는 같은 자식이 없다. 숨은 에이전트 `memory-facts`(system prompt는 facts persona 원문, 권한은 두 record 도구만)로 settle된 세션의 자식 세션을 만들어 한 턴 돌리고, 끝나면 그 세션을 지운다(오너 결정 D1). record 도구는 Code Mode 밖의 플러그인 도구이고, 실행 중인 추출 세션에서만 요청에 보이고 실행된다. 결과는 자식 세션의 `outcome`이다. 대체 모델 사슬은 없다. |
| persona만 받는 bare 자식 | `src/server.ts`, `src/hooks.ts`, `src/memory/register.ts`, `src/memory/extractor.ts` | match | senpi의 facts 자식은 persona와 두 record 도구만 받는다. 추출 세션에서는 이 플러그인의 다른 세션 훅과 도구 훅(todo 작업 절, 첫 턴 리마인더, plan-gate, category, goal 계속 진행, comment-checker, loop-guard, memory projection·notice·turn 수 등)을 실행하지 않는다. 권한 훅은 추출 에이전트의 제한을 지키므로 실행한다. opencode는 모든 세션 요청에 자신의 system 부분(모델 이름, Code Mode 도구 목록 등)과 모든 도구를 넣는다(실측). 그래서 추출기의 `context` 훅이 추출 요청을 persona 부분과 두 record 도구로 줄인다. E36으로 확인한다. |
| settle 이벤트(`agent_settled`)와 journal(`journal-wiring.ts`) | `src/memory/extractor.ts`, `src/memory/transcript.ts` | adapted | settle은 `experimental.idle` 훅(정상 종료 때만)이다. 대화는 senpi journal 대신 `session.context`의 메시지를 같은 journal 줄 형식으로 바꾸어 읽는다. opencode는 압축하면 앞의 메시지를 읽기에서 빼므로 `compaction` 훅에서도 압축 전의 새 부분을 큐에 넣는다. 그래서 큐에 들어가는 내용은 같다. 압축으로 앞 메시지가 읽기에서 빠지면 첫 큐 항목의 `lead`(바로 앞 줄)가 없어지므로, 플러그인은 큐에 넣을 때마다 마지막 줄을 `ctx.storage`의 `facts-lead:<sessionID>`에 덮어써 두고 그 줄을 앞에 붙인다. 그래서 압축 뒤 첫 사용자 답도 senpi처럼 바로 앞 제안과 동의로 묶인다(오너 결정 D38). 키는 세션을 지울 때 지운다. |
| 세션 종료 drain(`shutdown-drain.ts` `enqueueFinalDelta`) | `src/server.ts` | adapted | opencode에는 세션 종료 이벤트가 없다. 다음 idle에 같은 부분이 큐에 들어간다. 플러그인 종료 때 실행 중인 추출을 멈추고 기다린다(`cancelActive`와 같음). |
| RPC task 자식에서 추출하지 않음 | `src/memory/extractor.ts` | adapted | 부모가 있는 세션(opencode 서브에이전트 세션)과 추출 세션에서는 추출하지 않는다. |
| 모델 선택(`facts-model.ts`) | `src/memory/extractor.ts` | adapted | 순서는 같다: `memory.facts.model`, 선언된 `categories.quick` 모델, 세션 모델. 설정의 기본 모델을 쓰는 opencode 세션에는 `model`이 없으므로(실측) 그때는 마지막 assistant 메시지의 모델이 세션 모델이다. senpi 레지스트리 대신 `model.list`에 있고 켜진 모델이어야 한다. `exclude_models`는 이 플러그인에 없다. |
| people 경로(`facts-people-payload.ts`, `person-routing.ts`) | `src/memory/facts/` | adapted | people 기록은 다음 작업이다. people 경로는 꺼진 것으로 고정되어 모든 fact가 `notes/facts/<YYYY-MM>.md`로 간다(senpi의 `people.enabled: false`와 같음). persona의 person 문장은 원문 그대로 둔다. |
| 묶음 한도를 넘는 한 항목의 단독 실행(`facts-oversized-child.ts`) | 없음 | skipped | senpi 세션의 스트림·압축·잘림 감시가 필요하다. 그런 항목은 senpi가 허용하지 않을 때와 같은 실패·park 경로로 간다(오너 결정 D5). |
| `<memory_notice>` 숨은 custom 메시지(`prompt.ts`) | `src/memory/notice.ts` | adapted | `prompt` 훅이 watermark를 읽고 notice 텍스트를 그 사용자 메시지의 메타데이터에 남긴다. `context` 훅이 그 메시지 바로 뒤에 숨은 사용자 메시지로 넣는다. 모델이 보는 자리와 생애(압축 때 빠짐)는 같다. nudge, pin 뒤 변경, 만료 줄은 [memory 명령과 notice 줄](#memory-명령과-notice-줄) 절이다. 압축 수 줄과 soul 줄은 기능이 없어서 없다. |
| needs-human 사람용 세션 항목(`agreement-notice.ts`) | `src/memory/notice.ts` | adapted | 사람 전용 세션 항목이 없어서 같은 제목과 줄을 TUI 경고 알림으로 한 번 보인다(오너 결정 D3). 저장되지 않아 나중에 연 TUI에는 보이지 않는다. |
| `/agreements` 결과(`respond`) | `src/memory/agreements-command.ts` | adapted | `/todo`처럼 TUI info 알림이고, 오류는 명령 오류로 던진다(오너 결정 D3). 설명 뒤에 senpi `argumentHint`를 붙인다(오너 결정, 아래 절). |
| repo가 없을 때의 `/agreements`(`run /memfs init first`) | `src/memory/agreements-command.ts` | match | 원문 문구 그대로 거부한다(오너 결정 D4). 이제 `/memfs init`이 있어서 이 안내가 사실이다. repo는 `/memfs init`, `/memory-init`, 첫 memory 쓰기(memory 도구 또는 facts 추출기) 때 만들어진다. |
| `bustPromptCache` | `src/memory/projection.ts` | match | `/recompile`이 부른다. senpi `wiring-static.ts`처럼 컴파일 캐시를 비우고 projection pin에 refresh를 요청한다. 모든 세션이 다음 요청에서 HEAD로 다시 고정한다. 아래 절 참고. |
| 실제 실행 | `qa/scenarios/e36.ts`, `qa/probe/index.ts` | adapted | E36은 `/agreements`(repo 없음 거부, add의 human-command 커밋, 바뀐 것이 없는 ack 거부, drop, 지운 id 거부)와 실제 대화의 교정이 추출기 커밋으로 원장에 들어가 다음 세션 projection에 보이는지, 추출 세션의 요청(persona, 도구는 두 record 도구뿐, persona 밖의 플러그인 system 텍스트와 더해진 메시지 없음), 사용자 세션에 record 도구가 없는지, 추출 세션이 지워지는지 확인한다. |
