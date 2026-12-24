# librarian 에이전트

플러그인은 원격 조사용 읽기 전용 `librarian` 서브에이전트를 추가합니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 요약

- librarian에는 senpi의 프롬프트가 있습니다.
- librarian에는 `gh`/`curl` 중개 도구가 있습니다. 이 도구는 셸을 쓰지 않습니다.

## librarian

`librarian` 서브에이전트는 다른 저장소, 라이브러리 내부, 공식 문서에 대한 질문에 답합니다. 이 에이전트에는 senpi의 librarian 프롬프트가 있습니다. 프롬프트는 다음을 지시합니다.

- 요청을 분류합니다.
- 커밋 SHA를 고정합니다.
- permalink를 인용합니다.

librarian에는 자기 모델이 없습니다. 따라서 librarian은 호출한 에이전트의 모델에서 실행합니다. librarian은 `read`, `glob`, `grep`, 등록된 `lsp_*` 도구로 로컬 파일을 읽을 수 있습니다. librarian에는 셸, `edit`, `write`, `patch`, Code Mode `execute`, 서브에이전트가 없습니다.

## 두 단계 제한

플러그인은 librarian과 [explore](../explore/README.md)에 이 제한을 두 단계로 적용합니다.

1. 권한 규칙. 플러그인은 에이전트에게 모든 것을 거부하는 규칙을 줍니다. 그다음 목록의 도구마다 허용 규칙을 하나씩 줍니다. opencode는 규칙이 완전히 거부하는 도구를 모두 제거합니다. 도구 목록과 Code Mode에서 모두 제거합니다. 따라서 기본 설정에서 에이전트는 다른 도구를 보지 않습니다.
2. `permission.evaluate` 훅. opencode는 사용자 설정의 규칙을 플러그인 규칙 뒤에 둡니다. 마지막으로 일치하는 규칙이 우선합니다. 따라서 전역 `"permission": "allow"`나 사용자 설정의 허용은 셸과 편집 도구를 다시 보이게 합니다. 이 훅은 모든 규칙 다음에 실행합니다. 훅은 에이전트 목록에 없는 동작(예: `shell`, `edit`, `write`)의 권한 검사를 모두 거부합니다. Code Mode `execute`와 `todo`처럼 권한을 묻지 않는 도구는 에이전트에게 보일 수 있습니다. 그러나 이 도구는 셸이나 편집 도구에 접근할 수 없습니다. Code Mode에서 온 호출도 같은 권한 검사를 거치기 때문입니다. 에이전트는 어떤 설정에서도 읽기 전용으로 남습니다.

## `remote_research` 중개 도구

원격 읽기는 `remote_research` 도구로 합니다. 이 도구는 `{ program: "gh" | "curl", args: [...] }`를 받습니다. 도구는 그 프로그램을 셸 없이 직접 실행합니다. 다음 읽기 전용 형식만 통과합니다.

- `gh repo view`, `gh search code|commits|issues|prs|repos`, `gh issue|pr view`, `gh release view|list`.
- GET만 쓰는 `gh api`. `--method`, 필드, `--input`, `graphql`은 쓸 수 없습니다.
- 무해한 플래그와 `https://` URL 하나를 쓰는 `curl`. 중개 도구는 `--disable`을 추가합니다. 따라서 curl은 `~/.curlrc`를 무시합니다.

중개 도구는 다른 모든 요청을 실행 전에 거부합니다. 예: 셸 문법, clone, 리디렉션, 출력 파일, 업로드, 요청 본문. 호출 하나는 최대 120초 걸릴 수 있습니다(기본값 30초). 도구는 출력의 처음 50 KB 또는 2,000줄만 유지합니다. `gh`는 사용자의 기존 로그인이나 `GH_TOKEN`을 씁니다.

explore, librarian, `plan-consultant`, `plan-reviewer`만 `remote_research`를 받습니다. 다른 모든 에이전트는 이 도구를 숨기는 거부 규칙을 받습니다. 도구도 다른 에이전트의 호출을 거부합니다. 따라서 나중의 허용 규칙은 다른 에이전트에게 이 도구를 줄 수 없습니다.

도구를 제거하려면 `disabled_tools`에 `remote_research`를 넣습니다. 그러면 librarian의 프롬프트는 원격 조회를 쓸 수 없다고 말합니다.

## 사용자 설정

explore와 같이, opencode는 사용자의 `agents.librarian` 설정을 플러그인 다음에 적용합니다. 따라서 사용자의 설정이 우선합니다.
