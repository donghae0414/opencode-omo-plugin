# explore 에이전트

opencode의 내장 `explore` 서브에이전트는 senpi의 explore 프롬프트와 senpi의 읽기 전용 도구 세트를 받습니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 요약

- explore에는 셸이 없습니다.
- 원격 읽기에는 `gh`/`curl` 중개 도구를 씁니다.

## 프롬프트

opencode의 내장 `explore` 서브에이전트는 이름을 유지합니다. 이 에이전트는 senpi의 설명과 시스템 프롬프트를 받습니다. 프롬프트는 다음을 지시합니다.

- 먼저 의도를 말합니다.
- 여러 검색을 한 번에 시작합니다.
- 끝에 `<results>` 블록을 둡니다. 이 블록에는 절대 경로, 답, 다음 단계가 있습니다.

프롬프트는 opencode 도구 이름을 씁니다. 그 이름은 `glob`, `grep`, LSP 도구, `ast_grep_search`, `remote_research`입니다.

explore 프롬프트는 등록된 LSP 도구만 말합니다. 따라서 `lsp.enabled: false`이거나 `disabled_tools`에 `lsp_*` 이름이 있으면, 프롬프트는 모델에게 없는 도구를 호출하라고 말하지 않습니다. LSP 도구는 [LSP 도구](../lsp/README.md)에 설명이 있습니다.

## 도구

senpi와 같이, explore는 선별된 읽기 전용 에이전트입니다. 규칙은 librarian과 같습니다([librarian](../librarian/README.md) 참조). explore가 호출할 수 있는 도구는 `read`, `glob`, `grep`, 등록된 `lsp_*` 도구, `ast_grep_search`, `remote_research`입니다.

explore에는 다음이 없습니다.

- 셸
- `webfetch`, `websearch`
- `edit`, `write`, `patch`
- Code Mode `execute`
- 서브에이전트

explore는 `ast_grep_rewrite`와 `ast_grep_scan`을 호출할 수 없습니다. 이 도구는 파일을 쓸 수 있기 때문입니다. GitHub pull request나 문서 페이지 같은 원격 읽기는 `remote_research` 중개 도구로 합니다.

## 사용자 설정

opencode는 `opencode.json`의 `agents.explore`(또는 `.opencode/agents/explore.md`)를 이 플러그인 다음에 적용합니다. 따라서 사용자가 그곳에 설정한 `system`이나 `description`은 플러그인의 값을 바꿉니다. 사용자가 설정하지 않은 필드는 플러그인의 값을 유지합니다. 사용자의 `permissions`는 explore에게 목록 밖의 도구를 줄 수 없습니다. 이유는 [librarian](../librarian/README.md)에 있습니다.

## 한계

- `disabled_tools`가 바꾸는 explore 프롬프트는 `lsp_*` 이름과 `ast_grep_search`에 대한 부분뿐입니다.
