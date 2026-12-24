# 계획 에이전트와 계획 게이트

플러그인은 senpi의 프롬프트를 쓰는 읽기 전용 `plan-consultant`와 `plan-reviewer` 서브에이전트를 추가합니다. 계획 게이트는 이 두 에이전트가 시작할 수 있는 시점을 정합니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 계획 에이전트

- `plan-consultant`는 계획 전 상담 에이전트입니다. 숨은 의도, 모호한 점, AI 실패 지점을 찾습니다.
- `plan-reviewer`는 검토 에이전트입니다. `.opencode-omo/plans/*.md` 계획이 실행 가능한지, 그 참조가 유효한지 검사합니다.

각 에이전트에는 senpi의 설명과 프롬프트가 있습니다. 상담 에이전트의 프롬프트는 opencode 도구 이름 `glob`과 `remote_research`를 씁니다.

두 에이전트는 선별된 읽기 전용 에이전트입니다. 두 에이전트에는 [librarian](../librarian/README.md)과 같은 두 단계 제한이 있습니다. 두 에이전트는 `read`, `glob`, `grep`, 등록된 `lsp_*` 도구, `remote_research`를 호출할 수 있습니다. 두 에이전트에는 셸, `edit`, `write`, `patch`, Code Mode `execute`, 서브에이전트가 없습니다. `disabled_tools`에 `remote_research`가 있으면, 상담 에이전트의 프롬프트에서 원격 조사 줄이 빠집니다.

senpi와 같이, 두 에이전트는 `task` 도구의 일반 에이전트 목록에 없습니다. 대신 그 도구의 설명이 senpi의 두 줄로 두 에이전트를 말합니다.

- 어떤 에이전트가 계획 게이트를 거치는지, 언제 시작할 수 있는지.
- `plan-reviewer`는 한 번만 실행한다는 것.

두 에이전트의 모델은 [카테고리 에이전트](../category/README.md)에 설명이 있습니다.

## 계획 게이트

계획 게이트는 호출이 두 에이전트를 시작할 수 있는 시점을 정합니다. 게이트의 코드는 `src/plan-gate/`에 있습니다.

`plan-consultant`와 `plan-reviewer`는 다음 조건을 모두 만족할 때만 시작할 수 있습니다.

- 사용자가 직접 `ulw-plan` 워크플로를 요청했습니다(`/ulw-plan`으로, 또는 `/skills`로).
- 세션이 `.opencode-omo/plans/*.md` 파일을 다루었습니다.
- `ulw-execute` 스킬을 불러온 적이 없습니다.

`plan-reviewer`는 계획 파일 하나를 지정하는 표준 요청 하나만 받습니다. `plan-reviewer`에 대한 `task_send`는 항상 거부합니다.
