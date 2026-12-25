# opencode-omo-plugin

[opencode](https://github.com/anomalyco/opencode) v2 플러그인입니다. omo 방식의 에이전트 작업 기능을 opencode에 가져옵니다.

> **비공식 프로젝트입니다. oh-my-openagent/senpi와 관계가 없습니다. 두 프로젝트에서 아이디어를 얻었습니다.**
>
> 이 프로젝트는 개인 학습 프로젝트입니다. omo, oh-my-openagent, senpi의 공식 제품이 아닙니다. 그 저자들이 보증하지 않습니다.

## 상태

이 플러그인은 opencode 2.5.1용입니다. 모든 기능은 senpi를 따릅니다. 기능 목록은 [기능](#기능) 표에 있습니다.

todo와 goal 코드는 [opencode-todo-goal](https://github.com/donghae0414/opencode-todo-goal) v0.2.0에서 시작했습니다. 그 뒤에 senpi의 최신 동작에 맞추었습니다. [docs/senpi-parity.md](docs/senpi-parity.md)에는 항목마다 senpi와 같은 점, opencode에 맞추어 바꾼 점, 뺀 점과 그 이유가 있습니다. [docs/harness-status.md](docs/harness-status.md)는 모든 훅, 서브에이전트, 도구, 명령, 옵션, TUI 조각의 상태(완료, 진행 중, 계획, 미정)를 기록합니다.

<img src="docs/images/sidebar.png" alt="opencode 사이드바. Goal 블록(Goal active와 목표 문장)이 Todo 블록(활성 단계와 그 작업) 위에 있습니다" width="404">

## 설치

`opencode.json`에 항목 하나를 더합니다. 이 항목은 서버 부분과 TUI 부분을 모두 로드합니다.

```json
{
  "plugins": ["-opencode.goal", "github:donghae0414/opencode-omo-plugin#main"]
}
```

`"-opencode.goal"`은 opencode의 내장 goal을 끕니다. 그러면 `/goal`이 하나만 있습니다. 내장 goal이 켜져 있으면 TUI는 실행할 때마다 경고 토스트를 한 번 보여 줍니다.

opencode는 한 spec에 대해 설치한 커밋을 계속 씁니다. 버전을 고정하거나 올리려면 `#` 뒤에 커밋 SHA나 태그를 씁니다.

폐쇄망 PC에서는 인터넷에 연결된 머신에서 `bun install`까지 마친 플러그인 디렉터리를 옮기고, `plugins`에 그 디렉터리의 절대 경로를 넣습니다. 절차는 [docs/comment-checker-closed-network.md](docs/comment-checker-closed-network.md)에 있습니다.

다음 세 설정도 권장합니다.

- `~/.config/opencode/cli.json`의 `plugins`에 `"-opencode.sidebar.todo"`를 더합니다. 이 파일은 `opencode.json`과 같은 설정 디렉터리에 있습니다.

  ```json
  {
    "plugins": ["-opencode.sidebar.todo"]
  }
  ```

  opencode의 내장 todo 사이드바는 내장 `todowrite`의 마지막 목록만 보여 줍니다. 이 사이드바는 `todo`를 보지 않습니다.
- opencode의 `todo` 실험 플래그(`OPENCODE_FLAGS=todo` 또는 `experimental.todo`)를 끈 채로 둡니다. 이 플래그를 켜면 내장 `todowrite`가 `todo` 옆에 나타납니다.
- `opencode.json`에서 opencode 실험 플래그 `full_codemode`와 `codemode_repl`을 켭니다.

  ```json
  {
    "experimental": { "full_codemode": true, "codemode_repl": true }
  }
  ```

  환경 변수로도 켤 수 있습니다: `OPENCODE_FLAGS=full_codemode,codemode_repl`. `OPENCODE_FLAGS`는 설정 파일보다 우선합니다. 이름 앞의 `-`는 그 플래그를 끕니다(`OPENCODE_FLAGS=-codemode_repl`). opencode 릴리스 빌드에서는 두 플래그가 기본으로 꺼져 있습니다. 플러그인은 이 플래그를 켤 수 없습니다. opencode 플러그인은 설정을 바꿀 수 없기 때문입니다.

  - `full_codemode`는 opencode의 전체 Code Mode를 켭니다. 이 기능은 아직 개발 중입니다. 에이전트는 `execute` 도구로 작업합니다. 에이전트가 스크립트를 실행하고, 스크립트가 다른 도구를 부릅니다.
  - `codemode_repl`은 `execute` 스크립트의 최상위 선언을 같은 세션의 다음 `execute` 호출에 남깁니다. 한 호출이 정한 값은 다음 호출에서도 있습니다. 이 플래그에는 `full_codemode`가 필요합니다.

  senpi 에이전트도 호출 사이에 상태를 남기는 코드 커널에서 작업합니다. 그래서 이 플래그를 켜면 opencode가 senpi와 더 비슷하게 동작합니다.

## 기능

| 기능 | 하는 일 | 설정 키 | 문서 |
|---|---|---|---|
| todo | 에이전트용 단계별 `todo` 도구와 사용자용 `/todo` 명령을 줍니다. | 없음 | [src/todo](src/todo/README.md) |
| goal | 에이전트가 정말 끝날 때까지 목표를 계속 진행합니다. 사용자는 `/goal`을 씁니다. | `backstop` | [src/goal](src/goal/README.md) |
| 카테고리 에이전트 | senpi의 카테고리 9개를 서브에이전트로 더합니다. | `categories` | [src/category](src/category/README.md) |
| explore | opencode 내장 `explore` 서브에이전트에 senpi의 프롬프트와 읽기 전용 도구 세트를 줍니다. | 없음 | [src/explore](src/explore/README.md) |
| librarian | 원격 조사를 하는 읽기 전용 `librarian` 서브에이전트와 `remote_research` 도구를 더합니다. | 없음 | [src/librarian](src/librarian/README.md) |
| plan 에이전트와 plan 게이트 | 읽기 전용 `plan-consultant`와 `plan-reviewer` 서브에이전트, 그리고 두 에이전트의 시작 조건을 더합니다. | 없음 | [src/plan-agents](src/plan-agents/README.md) |
| gate-reviewer | 끝난 작업을 성공 기준과 비교해서 검사하고 보고서를 쓰는 서브에이전트를 더합니다. | `categories.deep`, `categories.unspecified-high` | [src/gate-reviewer](src/gate-reviewer/README.md) |
| LSP 도구 | `lsp_diagnostics`, `lsp_goto_definition`, `lsp_find_references`, `lsp_symbols` 도구와 편집 뒤 진단을 줍니다. | `lsp.enabled`, `lsp.diagnostics` | [src/lsp](src/lsp/README.md) |
| ast-grep 도구 | 구조 검색과 재작성을 하는 `ast_grep_search`, `ast_grep_rewrite`, `ast_grep_scan` 도구를 줍니다. | 없음 | [src/ast-grep](src/ast-grep/README.md) |
| ultrawork | 프롬프트의 `ulw`나 `ultrawork`에 senpi의 ultrawork 지시문을 숨은 메시지로 넣습니다. | `keyword_detector`, `todo_fanout_reminder` | [src/ultrawork](src/ultrawork/README.md) |
| 스킬 포인터 | 프롬프트에 `mass-ulw`, `ulw-plan`, `ulw-loop`가 있으면 그 번들 스킬을 가리키는 숨은 포인터를 넣습니다. | `skill_pointers` | [src/skill-pointers](src/skill-pointers/README.md) |
| ulw_loop | omo의 ulw-loop 엔진을 `ulw_loop` 도구 하나로 주고, 남은 목표를 계속 진행합니다. | `ulw_loop`, `evidence_retention_days` | [src/ulw-loop](src/ulw-loop/README.md) |
| ulw-execute 계속 진행 | `.opencode-omo/boulder.json`의 남은 계획 작업을 계속 진행합니다. | `ulw_execute` | [src/ulw-execute](src/ulw-execute/README.md) |
| 번들 스킬과 스킬 명령 | 번들 스킬 18개와 `/ulw-plan`, `/ulw-execute` 명령을 줍니다. | `disabled_skills`, `enabled_skills`, `git_master` | [skills](skills/README.md) |
| workflow | 노드의 의존 그래프를 실행하는 `workflow` 도구와 `/dag` 명령을 줍니다. | `task.default_concurrency`, `task.state_dir`, `task.dag` | [src/workflow](src/workflow/README.md) |
| task | omo의 `task`, `task_send`, `task_output`, `task_cancel` 도구와 `/tasks` 명령을 줍니다. | `task.max_depth`, `task.resume_children`, `agents` | [src/task](src/task/README.md) |
| 주석 검사기 | 편집한 파일에서 필요 없는 주석을 찾고 도구 결과에 경고를 더합니다. | 없음 | [src/comment-checker](src/comment-checker/README.md) |
| 규칙 주입 | 규칙 폴더(`.opencode-omo/rules`, `.omo/rules`, `.claude/rules` 등)의 규칙을 시스템 프롬프트에 넣고, `read`·`edit`·`write`·`patch`한 파일에 맞는 규칙을 도구 결과 뒤에 넣습니다. | `rules` | [src/rules](src/rules/README.md) |
| 루프 가드 | 에이전트가 같은 도구 호출을 되풀이하면 리마인더를 주고, 계속하면 호출과 턴을 멈춥니다. | 없음 | [src/loop-guard](src/loop-guard/README.md) |
| 압축 | senpi의 압축 정책(요약 프롬프트, 남기는 꼬리, 자동 압축 기준, `/compact`, 도구 결과 줄이기)을 적용합니다. | 없음 | [src/compaction](src/compaction/README.md) |
| memory | senpi의 영구 memory(메모 저장소, `memory` 도구, 프롬프트 투영, recall)를 줍니다. | `memory`, `exclude_models` | [src/memory](src/memory/README.md) |

도구를 지우려면 `disabled_tools`를 씁니다([공통 옵션](#공통-옵션) 참고).

## 설정

옵션은 `opencode.json`의 플러그인 항목을 객체 형태로 써서 줍니다. 키마다 설명은 위 표의 기능 문서에 있습니다. 잘못된 옵션 값은 서버 로그에 보고되고, 그 키는 기본값을 씁니다.

### 최소 권장 설정

`opencode.json`:

```json
{
  "plugins": ["-opencode.goal", "github:donghae0414/opencode-omo-plugin#main"],
  "experimental": { "full_codemode": true, "codemode_repl": true }
}
```

`~/.config/opencode/cli.json`:

```json
{
  "plugins": ["-opencode.sidebar.todo"]
}
```

### 전체 설정

다음 `opencode.json`은 플러그인이 읽는 모든 옵션 키를 기본값으로 보여 줍니다. 이 설정은 옵션이 없는 설정과 똑같이 동작합니다. 필요한 키만 바꾸어 씁니다.

```json
{
  "plugins": [
    "-opencode.goal",
    {
      "package": "github:donghae0414/opencode-omo-plugin#main",
      "options": {
        "backstop": true,
        "lsp": { "enabled": true, "diagnostics": true },
        "disabled_tools": [],
        "disabled_skills": [],
        "git_master": { "git_env_prefix": "GIT_MASTER=1", "include_co_authored_by": false, "commit_footer": false },
        "keyword_detector": { "disabled_keywords": [] },
        "todo_fanout_reminder": true,
        "ulw_loop": true,
        "ulw_execute": true,
        "skill_pointers": true,
        "rules": { "mode": "both", "max_rule_chars": 12000, "max_result_chars": 40000 },
        "evidence_retention_days": 30,
        "categories": {},
        "exclude_models": [],
        "task": {
          "default_concurrency": 5,
          "max_depth": 1,
          "resume_children": true,
          "dag": {
            "max_nodes_per_run": 64,
            "max_runs_per_session": 16,
            "retention_days": 7,
            "subscriber_ring": 1000,
            "heartbeat_ms": 15000,
            "history_default_limit": 256,
            "history_max_limit": 1000,
            "max_prompt_bytes": 262144
          }
        },
        "agents": {},
        "memory": {
          "enabled": true,
          "agent": "auto",
          "auto_identity": "path",
          "projection": { "max_entries_per_directory": 0, "max_bytes": 40960 },
          "compile_warn_tokens": 30000,
          "facts": { "enabled": true, "debounce_settles": 4 },
          "agreements": { "enabled": true, "needs_human_threshold": 3, "max_items": 64 },
          "nudge": { "enabled": true, "every_user_turns": 10 },
          "reflection": {
            "enabled": true,
            "trigger": { "step_count": 25, "on_compaction": true },
            "merge": "auto",
            "category": "quick",
            "timeout_minutes": 15,
            "max_concurrent_runs": 1,
            "sandbox": "auto"
          },
          "soul": { "edit_notice": true },
          "write_notice": { "enabled": true },
          "dream": {
            "enabled": true,
            "idle_minutes": 30,
            "min_hours_between": 24,
            "shutdown_launch": true,
            "auto_select_max": 5,
            "auto_select_max_chars": 150000
          },
          "runtime": {
            "retention_days": 7,
            "abandoned_journal_days": 14,
            "completions_days": 30,
            "pass_budget_ms": 60000,
            "discard_unreflected_journals": false,
            "max_bytes": 2147483648
          },
          "people": { "enabled": true, "max_entries": 40, "max_entry_chars": 200 },
          "recall": {
            "enabled": true,
            "max_items": 2,
            "category": "quick",
            "event_caps": { "tool_args": 400, "result_head": 600, "assistant": 1500, "prompt": 4000 },
            "sidecar_max_tokens": 48000,
            "max_concurrent_wakes": 2,
            "tool_budget": 8,
            "query_expansion": false
          },
          "project_scope": { "nudge": true, "recall": true },
          "search": { "enabled": true },
          "agents": {}
        }
      }
    }
  ]
}
```

다음 키에는 기본값이 없습니다. 그래서 위 블록에 없습니다. 값을 주면 그 기능이 켜집니다.

| 키 | 값을 주면 | 문서 |
|---|---|---|
| `enabled_skills` | 목록에 있는 스킬만 보입니다. | [skills](skills/README.md) |
| `keyword_detector.enabled_expansions` | 목록에 `"ultrawork"`가 없으면 ultrawork 키워드가 꺼집니다. | [src/ultrawork](src/ultrawork/README.md) |
| `task.state_dir` | workflow 실행을 이 디렉터리에 저장합니다. | [src/workflow](src/workflow/README.md) |
| `memory.facts.model` | facts 추출기가 이 모델을 씁니다. | [src/memory](src/memory/README.md) |

`categories`, `agents`, `memory.agents`는 이름별 항목의 맵입니다. 기본값은 빈 맵입니다. 항목의 키는 각 기능 문서에 있습니다.

### 공통 옵션

| 옵션 | 기본값 | 효과 |
|---|---|---|
| `disabled_tools` | `[]` | 지울 도구 이름입니다. 예: `lsp_symbols`, `todo`. opencode 내장 도구의 이름도 쓸 수 있습니다. |

## 한계

- 일반 사용만 지원합니다. 위의 방법으로 플러그인을 설치하고 세션 전체에서 로드해야 합니다.
- 데스크톱이나 웹 GUI 패널은 없습니다. 데스크톱, 웹, headless 사용자도 계속 진행 메시지와 리마인더를 받습니다. 그러나 토스트는 받지 않습니다. `/todo` 출력도 토스트이므로 받지 않습니다.
- opencode는 전역 설정과 프로젝트 설정의 플러그인 옵션을 합치지 않습니다. 프로젝트 항목이 전역 항목을 대신합니다.
- `disabled_tools`는 이 플러그인의 변환이 실행되기 전에 등록된 도구만 지웁니다. 그 도구는 opencode 내장 도구와 이 플러그인의 도구입니다. 나중에 더해지는 도구(예: MCP 도구)는 지우지 않습니다.

기능에만 해당하는 한계는 그 기능 문서에 있습니다.

## 개발

```sh
bun install
bun test             # 단위 테스트
bun run typecheck    # tsc --noEmit
bun run qa:e2e       # 실제 opencode 2.5.1 종단 간 테스트 모음(opencode 자격 증명이 필요합니다)
bun run qa:tui       # TUI 스크린숏
```

플러그인은 각 상태를 omo가 그 상태를 두는 기간과 같은 기간 동안 둡니다.

1. 에이전트가 읽거나 고치는 작업 상태(계획, 기록, loop 상태)는 `.opencode-omo/` 아래의 파일에 둡니다. omo는 같은 상태를 `.omo/`에 둡니다. 플러그인은 프로젝트의 `.omo/`를 읽거나 쓰지 않습니다. 그래서 같은 프로젝트에서 omo와 충돌하지 않습니다.
2. 서버 재시작 뒤에도 남아야 하는 플러그인 상태는 `ctx.storage`의 `"<feature>:<sessionID>"` 키에 둡니다. 예: `src/goal/store.ts`의 `goal:<sessionID>`, `src/todo/first-turn.ts`의 `first-turn:<sessionID>`. senpi는 첫 턴 리마인더를 세션 기록에 두기 때문에 이 키를 씁니다.
3. omo가 메모리에 두는 상태(재시작하면 없어지는 상태)는 세션 ID를 키로 하는 메모리의 Map이나 Set에 둡니다. 플러그인은 omo와 같은 시점(예: 압축)에 이 상태를 지웁니다. 예: `src/todo/fanout-reminder.ts`에 있는 todo fan-out 리마인더의 "이미 알림" 기록.
4. 플러그인이 대화에서 바로 찾을 수 있는 값은 저장하지 않습니다. 플러그인은 요청마다 메시지 기록에서 그 값을 다시 찾습니다. 예: `src/ultrawork/inject.ts`의 ultrawork 무장 여부.

처리 순서나 캐시만 유지하고 omo에 대응하는 상태가 없는 메모리 상태(예: `src/goal/store.ts`의 `tails` Map)는 규칙 1~4에 해당하지 않습니다.

## 라이선스

MIT입니다. 다만 `SPDX-License-Identifier: LicenseRef-SUL-1.0`으로 시작하는 파일은 Sustainable Use License 1.0([LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md))을 따릅니다. 이 라이선스는 무료 비상업 사용과 내부 사용을 허용합니다. 해당 파일은 다음과 같습니다.

- `src/explore/prompt.ts`와 `src/librarian/prompt.ts`(senpi의 explore와 librarian 프롬프트)
- `src/ast-grep/`의 이식한 ast-grep 도구(`binary.ts`와 `register.ts`는 제외)
- ultrawork 파일 `src/ultrawork/classify.ts`, `src/ultrawork/directive.ts`와 `ultrawork` 스킬 `skills/ultrawork/`
- 스킬 포인터 표와 문구 `src/skill-pointers/pointers.ts`
- gate-reviewer 프롬프트 `src/gate-reviewer/prompt.ts`
- 주석 검사기 `src/comment-checker/`
- plan 게이트 규칙 `src/plan-gate/guard.ts`, `src/plan-gate/tracker.ts`, `src/plan-gate/review-contract.ts`
- `ulw-plan` 스킬 `skills/ulw-plan/`와 스킬 명령 `src/skills/command.ts`
- `mass-ulw` 스킬 `skills/mass-ulw/`, `ulw-loop` 스킬 `skills/ulw-loop/`, `ulw-execute` 스킬 `skills/ulw-execute/`, `review-work` 스킬 `skills/review-work/`
- `skills/`의 `eval-integrity`, `programming`, `remove-ai-slops`, `refactor` 스킬(`skills/programming/scripts/typescript/oxc/lint/oxlint-plugin/`은 제외합니다. 이 디렉터리는 MIT입니다. 그 `LICENSE`를 참고합니다)
- `git` 스킬 `skills/git/`와 그 설정 코드 `src/git-master/`, `test/git-master/`
- `skills/`의 `debugging`, `data-scientist`, `lsp-setup`, `coding-agent-sessions` 스킬
- `skills/`의 `frontend`와 `visual-qa` 스킬(`skills/frontend/ATTRIBUTION.md`에 있는 제3자 콘텐츠는 제외합니다. 그 콘텐츠는 Apache-2.0이나 MIT입니다)

`src/workflow/`의 workflow 코드와 `test/workflow/`의 omo에서 이식한 테스트도 Sustainable Use License 1.0을 따릅니다. 다만 `src/workflow/adapter/types.ts`, `src/workflow/adapter/opencode-sessions.ts`, `src/workflow/runtime/opencode-route.ts`, `src/workflow/runtime/logger.ts`, `src/workflow/register.ts`는 제외합니다. 이 파일들은 SPDX 줄 없이 upstream 문구를 그대로 둡니다. 각 파일의 머리말은 upstream 파일의 이름을 적습니다. 제3자 저작자 표시는 [LICENSE](LICENSE)와 [NOTICE.md](NOTICE.md)에 있습니다.
