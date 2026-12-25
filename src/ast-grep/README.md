# ast-grep 도구

플러그인은 구조적 코드 검색과 재작성을 위해 `ast_grep_search`, `ast_grep_rewrite`, `ast_grep_scan`을 제공합니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 도구

| 도구 | 하는 일 |
|---|---|
| `ast_grep_search` | AST 패턴에 맞는 코드를 찾습니다. 예: `console.log($$$ARGS)`. 사용자는 `language` 하나와 `paths`를 줍니다. |
| `ast_grep_rewrite` | 일치마다 재작성 미리보기를 보여 줍니다. 예: `rewrite: "logger.info($$$ARGS)"`. `apply: true`이면 재작성을 씁니다. |
| `ast_grep_scan` | YAML 규칙 소스 하나를 실행합니다: `ruleFile` 또는 `inlineRules`. `sgconfig.yml` 파일은 쓰지 않습니다. `apply: true`이면 수정을 씁니다. |

이 도구는 senpi의 ast-grep 도구입니다. 매개변수, 한도, JSON 결과가 senpi와 같습니다. 호출 하나는 최대 500개 일치를 돌려줍니다. 기본값은 50개입니다. 호출은 ast-grep 작업 300초 뒤에 멈춥니다. 권한 답을 기다린 시간은 세지 않습니다.

경로와 `workdir`는 세션 디렉터리에서 시작합니다.

## 쓰기와 권한

`ast_grep_rewrite`와 `ast_grep_scan`은 항상 미리보기를 먼저 만듭니다. 파일은 두 번째 ast-grep 실행에서만 씁니다. 두 번째 실행은 미리보기가 완전할 때만 합니다. 잘린 미리보기는 파일을 바꾸지 않습니다.

두 번째 실행 전에, 플러그인은 미리보기의 모든 파일에 대해 `edit` 권한을 확인합니다. opencode 자체의 쓰기 도구와 같습니다. 세션 디렉터리 밖의 파일은 먼저 `external_directory`로 확인합니다. 확인 하나라도 거부되면 어떤 파일도 바뀌지 않습니다.

두 번째 실행은 senpi처럼 원래 `paths`를 다시 검색합니다. 그래서 미리보기 뒤에 새로 일치하게 된 파일은 권한 확인 없이 바뀝니다. `ask` 규칙이 있으면, 이 틈은 사용자가 답하는 시간만큼 이어집니다.

## 바이너리

플러그인에는 바이너리가 들어 있습니다. `@ast-grep/cli` 의존성이 사용자의 플랫폼에 맞는 네이티브 `ast-grep` 바이너리를 설치합니다. 플러그인은 이 바이너리를 절대 경로로 실행합니다. 플러그인은 `PATH`의 `sg`를 실행하지 않습니다. Linux에서 `sg`는 보통 shadow-utils 명령입니다.

네이티브 패키지가 없으면, 호출마다 `BINARY_NOT_FOUND`와 그 이유를 돌려줍니다. 선택 의존성 없이 플러그인을 설치하면 이렇게 됩니다. Linux에서는 libc가 다른 머신에서 설치한 디렉터리(예: glibc 머신에서 설치하고 musl 머신에서 실행)도 이렇게 됩니다. 다른 플랫폼용 디렉터리를 만드는 방법은 [docs/comment-checker-closed-network.md](../../docs/comment-checker-closed-network.md)에 있습니다.

도구를 없애려면 그 이름을 `disabled_tools`에 넣습니다.
