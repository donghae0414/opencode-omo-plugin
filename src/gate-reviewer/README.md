# gate-reviewer

`gate-reviewer` 서브에이전트는 끝난 작업을 그 성공 기준과 비교하여 감사하고 보고서를 씁니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 검증 게이트

`gate-reviewer`는 [ultrawork](../ultrawork/README.md) 지시문의 검증 게이트가 시작하는 검토 에이전트입니다. 이 에이전트는 다음을 할 수 있습니다.

- 파일을 읽습니다. 세션 디렉터리 밖의 파일도 읽습니다(예: 임시 디렉터리의 노트패드).
- 명령을 실행합니다.
- `ulw_loop` 도구로 ulw-loop 상태를 읽습니다.
- 보고서를 `<attemptDir>/<goalId>-gate-review.md`에 씁니다. 시도 디렉터리는 `ulw_loop` `status`에서 얻습니다. ulw-loop 계획이 없으면 보고서를 `.opencode-omo/evidence/<goal>-gate-review.md`에 씁니다.

omo와 같이, `task` 자식 세션으로 시작한 검토 에이전트는 자기 세션의 계획을 읽습니다. 따라서 호출한 에이전트는 자기 계획의 시도 디렉터리를 검토 에이전트에게 줍니다. 검토 에이전트는 다른 도구를 쓸 수 없습니다. 사용자의 설정이 그 도구를 허용해도 쓸 수 없습니다.

## 모델

senpi와 같이, `gate-reviewer`는 `categories.deep`에서 모델을 가져옵니다. 그 카테고리를 쓸 수 없으면 `categories.unspecified-high`에서 가져옵니다. 켜져 있고 `model`이 있는 첫 카테고리를 씁니다. 그 모델은 variant `high`로 실행합니다. 그런 카테고리가 없으면 이 에이전트를 시작한 에이전트의 모델과 variant에서 실행합니다.

`gate-reviewer`는 플러그인의 `categories`만 읽습니다. opencode의 `agents.deep`이나 `agents.unspecified-high`는 읽지 않습니다. 모델을 바꾸려면 opencode 설정에서 `agents.gate-reviewer.model`을 설정합니다. 이 설정은 카테고리보다 우선합니다. 모델 선택 규칙 전체는 [카테고리 에이전트](../category/README.md)에 있습니다.
