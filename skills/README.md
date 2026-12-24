# 번들 스킬

플러그인은 스킬 18개를 함께 제공합니다. 에이전트는 opencode의 `skill` 도구로 스킬을 로드합니다. 전체 기능 목록과 설정은 [README](../README.md)에 있습니다.

## 스킬 목록

| 스킬 | 내용과 실행 방법 |
|------|------------------|
| [`ast-grep`](ast-grep/SKILL.md) | ast-grep 사용법입니다. [ast-grep 도구](../src/ast-grep/README.md)와 함께 씁니다. |
| [`ultrawork`](ultrawork/SKILL.md) | 본문이 ultrawork 지시문입니다. [ultrawork](../src/ultrawork/README.md)를 참고합니다. |
| [`ulw-plan`](ulw-plan/SKILL.md) | 계획을 작성합니다. `/ulw-plan` 명령으로 시작할 수 있습니다. |
| [`ulw-loop`](ulw-loop/SKILL.md) | omo의 텍스트와 참고 문서 두 개입니다. 모든 루프 단계를 `ulw_loop` 도구로 실행합니다. [ulw_loop](../src/ulw-loop/README.md)를 참고합니다. |
| [`mass-ulw`](mass-ulw/SKILL.md) | `workflow` 그래프를 계획하고 실행하고 복구하는 방법을 알려 줍니다. `.opencode-omo/dags`에 저장한 그래프를 이름으로 실행하는 방법도 알려 줍니다. [workflow](../src/workflow/README.md)를 참고합니다. |
| [`ulw-execute`](ulw-execute/SKILL.md) | omo의 텍스트입니다. 작성한 계획을 `.opencode-omo/boulder.json`의 Boulder 상태로 실행합니다. [ulw-execute 계속 진행](../src/ulw-execute/README.md)이 이 파일을 읽습니다. |
| [`review-work`](review-work/SKILL.md) | omo의 텍스트입니다. 에이전트가 실제 화면이나 실제 경로에서 수동 QA를 직접 실행합니다. 그 다음 `gate-reviewer` 자식 세션 하나를 시작해 작업을 감사합니다. [gate-reviewer](../src/gate-reviewer/README.md)를 참고합니다. |
| [`eval-integrity`](eval-integrity/SKILL.md) | omo의 텍스트입니다. |
| [`programming`](programming/SKILL.md) | omo의 텍스트입니다. 참고 문서와 스크립트를 함께 제공합니다. 모델은 스킬 디렉터리에서 그것을 읽습니다. |
| [`remove-ai-slops`](remove-ai-slops/SKILL.md) | omo의 텍스트입니다. |
| [`refactor`](refactor/SKILL.md) | omo의 텍스트입니다. |
| [`git`](git/SKILL.md) | omo의 텍스트입니다. eval 셀 대신 셸 줄을 씁니다. `git_master` 옵션이 텍스트에 설정을 더합니다. |
| [`debugging`](debugging/SKILL.md) | omo의 텍스트입니다. 참고 문서와 스크립트를 함께 제공합니다. 모델은 스킬 디렉터리에서 셸로 `bun` 또는 `uv`를 써서 스크립트를 실행합니다. |
| [`data-scientist`](data-scientist/SKILL.md) | omo의 텍스트입니다. 참고 문서와 스크립트를 함께 제공합니다. 모델은 스킬 디렉터리에서 셸로 `bun` 또는 `uv`를 써서 스크립트를 실행합니다. |
| [`lsp-setup`](lsp-setup/SKILL.md) | omo의 텍스트입니다. 참고 문서와 스크립트를 함께 제공합니다. 모델은 스킬 디렉터리에서 셸로 `bun` 또는 `uv`를 써서 스크립트를 실행합니다. OpenCode 설정 행은 opencode 설정 파일의 `lsp` 키와 플러그인의 `lsp_*` 도구를 가리킵니다. [LSP 도구](../src/lsp/README.md)를 참고합니다. |
| [`coding-agent-sessions`](coding-agent-sessions/SKILL.md) | omo의 텍스트입니다. 참고 문서와 스크립트를 함께 제공합니다. 모델은 스킬 디렉터리에서 셸로 `bun` 또는 `uv`를 써서 스크립트를 실행합니다. |
| [`frontend`](frontend/SKILL.md) | omo의 텍스트입니다. 참고 문서, 스크립트, 서드파티 디자인 참고 자료를 함께 제공합니다. 모델은 셸에서 `bun`으로 detect CLI를 실행합니다. 페이지는 브라우저 자동화로 캡처합니다. |
| [`visual-qa`](visual-qa/SKILL.md) | omo의 텍스트입니다. 참고 문서, 스크립트, 서드파티 디자인 참고 자료를 함께 제공합니다. 모델은 셸에서 `node`로 visual-qa 증거 CLI를 실행합니다. 페이지는 브라우저 자동화로 캡처합니다. |

## 스킬 명령

- `/ulw-plan <request>`는 인자를 텍스트로 보내고 `ulw-plan` 스킬을 첨부로 보냅니다.
- `/ulw-execute [plan-name]`는 인자를 텍스트로 보내고 `ulw-execute` 스킬을 첨부로 보냅니다.
- 두 명령 모두 같은 세션에서 실행합니다.

## 설정

| 키 | 기본값 | 효과 |
|----|--------|------|
| `disabled_skills` | `[]` | omo의 `disabled_skills`입니다. 숨길 번들 스킬의 이름 목록입니다(예: `review-work`). 숨긴 스킬은 목록에 나오지 않습니다. 그 명령(`/ulw-plan`, `/ulw-execute`)도 등록하지 않습니다. `task`와 `workflow`는 `load_skills`로 그 스킬을 여전히 로드할 수 있습니다. ultrawork 키워드도 그대로 동작합니다. `git-master`는 `git`으로 읽습니다. 번들 스킬이 아닌 스킬은 숨기지 않습니다. 그런 스킬에는 opencode의 `permission.skill`을 씁니다. |
| `enabled_skills` | 없음 | omo의 `enabled_skills`입니다. 이 키를 설정하면, 이 목록의 스킬(에서 `disabled_skills`를 뺀 것)만 목록에 나옵니다. 스킬의 출처(번들, 사용자, 프로젝트, MCP, opencode 자체)와 관계없습니다. `[]`는 스킬을 하나도 나열하지 않습니다. `load_skills`는 이 키가 숨긴 스킬을 여전히 로드할 수 있습니다. |
| `git_master` | `{}` | `git` 스킬을 위한 omo의 `git_master`입니다. 설정은 `skill` 도구나 `load_skills`가 `git`을 로드할 때, 또는 `read` 도구가 그 `SKILL.md`를 읽을 때 스킬 텍스트에 더해집니다. omo와 같습니다. `git-master`는 `git`을 로드합니다. |
| `git_master.git_env_prefix` | `"GIT_MASTER=1"` | 스킬이 모든 git 명령 앞에 넣는 환경 변수 할당입니다. 사용자의 git hook이 이것으로 스킬을 알아볼 수 있습니다. `""`는 이 기능을 끕니다. |
| `git_master.include_co_authored_by` | `false` | 각 커밋에 `Co-authored-by: sisyphus-dev-ai <...>` trailer 하나를 더합니다. omo의 기본값은 `true`입니다. |
| `git_master.commit_footer` | `false` | `true` 또는 문자열입니다. 각 커밋 본문에 footer 줄을 더합니다. |

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../README.md#전체-설정)에 있습니다.

## 한계

- opencode는 전역 설정과 프로젝트 설정의 플러그인 옵션을 합치지 않습니다. 프로젝트 항목이 전역 항목을 대신합니다. 그래서 omo와 달리, 설정 파일 사이에서 `disabled_skills`와 `enabled_skills`를 합치지 않습니다.
