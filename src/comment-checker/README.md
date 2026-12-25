# comment checker

편집한 파일에 필요 없는 주석이 있으면, 플러그인이 도구 결과에 경고를 붙입니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 동작

opencode의 `write`, `edit`, `patch` 도구가 성공하면, 플러그인은 omo처럼 편집한 각 파일을 [comment-checker](https://github.com/code-yeongyu/go-claude-code-comment-checker) 바이너리로 검사합니다. 검사기가 필요 없는 주석을 찾으면, 플러그인은 파일마다 경고를 별도 텍스트 블록으로 도구 결과에 붙입니다. 이 블록은 `comment-checker found issues in <file>:`로 시작합니다. Code Mode에서는 문자열 결과 뒤에 빈 줄을 두고 각 경고를 붙입니다. 편집 자체는 막지 않습니다. 모델은 쓰지 않습니다. 한 파일은 어시스턴트 메시지 하나에서 최대 한 번 보고합니다. patch에서는 추가, 갱신, 이동한 각 파일을 검사합니다. 삭제한 파일은 검사하지 않습니다.

## 바이너리 찾기

플러그인은 다음 두 곳에서만 바이너리를 찾습니다.

1. `OMO_COMMENT_CHECKER_BIN`. 있는 파일의 절대 경로일 때만 씁니다.
2. `@code-yeongyu/comment-checker` 의존성(버전 0.8.2). 그 플랫폼 패키지(`@code-yeongyu/comment-checker-<os>-<cpu>`)는 네이티브 바이너리가 든 선택적 의존성입니다. 플랫폼 패키지는 darwin-arm64, darwin-x64, linux-arm64, linux-x64, win32-x64의 다섯 개입니다.

플러그인은 `PATH`의 `comment-checker`와 omo의 공유 캐시(`~/.cache/oh-my-opencode/bin`)를 쓰지 않습니다. 그래서 같은 머신에 omo가 있어도 플러그인은 자기 의존성의 바이너리를 씁니다. 다섯 플랫폼 밖의 머신에서는 `OMO_COMMENT_CHECKER_BIN`을 씁니다.

플러그인은 바이너리를 내려받지 않습니다. 바이너리를 찾지 못하거나 바이너리가 시작하지 못하면, 플러그인은 opencode 로그에 한 줄을 쓰고 플러그인이 다시 로드될 때까지 검사를 멈춥니다. 편집은 정상으로 계속됩니다.

닫힌 네트워크에서는 [docs/comment-checker-closed-network.md](../../docs/comment-checker-closed-network.md)를 봅니다.

## 한계

- 편집 뒤 검사는 opencode의 `write`, `edit`, `patch` 도구만 따릅니다. 셸 명령이 바꾼 파일은 검사하지 않습니다.
