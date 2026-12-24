---
name: pr-screenshot-inclusion
description: >-
  GitHub PR을 열거나 갱신할 작업에서 UI 변경이 있거나 화면에 미치는 영향이 불분명하면
  push 전에 이 스킬을 로드한다. UI에 영향이 없는 커밋·PR은 건너뛴다.
  리뷰어가 애플리케이션을 직접 실행하지 않고도 GitHub PR의 스크린샷으로
  화면이 어떻게 바뀌었는지 눈으로 확인하고 판단할 수 있게 한다.
  기존 PR은 push 직전 원격 HEAD를 기록한다. PR 생성이나 push 직후 diff를 확인하고,
  프로젝트에서 지원하는 웹·모바일·기타 환경 중 PR이 바꾼 UI가 실행되는 환경만 선택한다.
  PR 전체 diff에서 시나리오를 도출하고 합성 데이터로 앱을 실행한다(run).
  선택한 환경에서 실제 UI를 조작하고 검증한다(interact, verify).
  오류를 점검하고, 스크린샷을 캡처·검토한다(capture, inspect).
  검증 SHA, 결과, 스크린샷을 GitHub Comment Review에 게시하고(publish),
  이전 자동화 리뷰를 접고(collapse), 실행 자원을 정리한다(clean up).
---

# PR UI 스크린샷 검증

UI 변경이 있는 PR에는 별도 설정 없이 적용한다. 저장소의 기존 문서, 매니페스트, 실행 스크립트와 UI 테스트에서 지원 환경과 실제 실행 절차를 찾는다. [환경 선택 지침](references/targets.md)을 따른다.

## push 전후 실행 범위

1. push 전에 대상 저장소와 브랜치를 확인한다. 예를 들어 `gh api --method GET "repos/$repo/pulls" -f state=open -f "head=$head_owner:$branch" --paginate`로 열린 PR을 찾고, 응답의 `head.repo.full_name`과 `head.ref`를 실제 push 목적지와 대조한다. 조회 실패는 해결한 뒤 계속한다. 기존 PR이 있으면 번호를 보관하고, push 직전에 `git ls-remote --exit-code "$remote" "refs/heads/$branch"`에서 전체 원격 HEAD SHA를 `before`로 기록한다. fetch URL과 push URL이 다르면 실제 push URL을 조회한다.
2. `git push --porcelain -u origin <작업 브랜치>`처럼 목적지 브랜치를 명시해 push한다. 기존 PR에서는 push 출력의 이전 커밋이 `before`와 일치하는지 확인한다. 출력에 다른 이전 커밋이 있으면 해당 SHA를 로컬에서 유일하게 확인할 수 있을 때 그 SHA로 정정한다. 이전 SHA를 확정할 수 없으면 범위 확인이 차단되었음을 보고한다. 이미 최신인 경우 이번 push에 새 변경은 없다. 기존 PR이 없었으면 새 PR을 연다.
3. `gh api "repos/$repo/pulls/$pr"`에서 열린 PR의 `base.sha`와 `head.sha`를 읽어 `base`, `head`에 기록한다. `head`가 방금 push한 로컬 SHA와 일치하는지 확인한다. 필요한 커밋이나 공통 조상이 로컬에 없으면 해당 브랜치와 히스토리를 fetch한다. 포크 PR이면 base 저장소에서 base를, 실제 작업 브랜치의 원격에서 head 쪽 히스토리를 가져온다.
4. 아래 명령 중 이번 작업에 해당하는 명령을 하나 실행한다. `scope`의 `triggerPaths`는 새 PR이면 base와 HEAD의 공통 조상부터, 기존 PR이면 push 직전 원격 SHA부터 HEAD까지 바뀐 경로다. `prPaths`와 `mergeBase`는 항상 PR 전체 비교 범위를 나타낸다. 이동 전후 경로와 삭제된 경로도 포함된다.

   ```bash
   node .agent/skills/pr-screenshot-inclusion/scripts/review.mjs scope "$base" "$head"
   node .agent/skills/pr-screenshot-inclusion/scripts/review.mjs scope "$base" "$head" "$before"
   ```

5. `git diff <triggerBase> <head>`와 프로젝트 구조를 확인해 이번 변경이 실제 사용자 화면이나 조작에 영향을 주는지 판단한다. 영향이 없으면 검증을 종료한다. 영향이 있으면 `mergeBase`를 `merge_base`에 보관하고 PR 전체 범위를 분석한다. 계산이나 조회 오류를 만나면 복구를 시도하고, 해결할 수 없으면 원인을 보고한다.

## 시나리오 작성

- 매번 `git diff "$merge_base" "$head"` 전체를 읽는다. 변경된 화면이나 사용자 흐름마다 해당 코드와 리소스를 실제로 사용하는 환경을 확인한다. 전체 PR에서 UI가 바뀐 환경을 모두 선택한다.
- 변경 기능별로 시나리오 ID, 환경, 화면이나 URL, 합성 데이터, 조작 순서, 기대 결과, 캡처할 상태와 관련 경로를 적는다. 선택된 환경의 기존 테스트와 제품 문서에서 주요 회귀 흐름을 찾는다. 변경된 UI를 실제로 거치는 회귀 흐름은 해당 상태를 캡처하고, 나머지 회귀 결과는 텍스트로 기록한다.
- `node .agent/skills/pr-screenshot-inclusion/scripts/review.mjs history "$repo" "$pr"`로 같은 작성 계정과 자동화 표식이 확인된 리뷰를 읽는다. 최신 리뷰의 시나리오 ID와 검증 SHA를 확인한다. 그 SHA부터 현재 HEAD까지의 diff와 이전 시나리오를 대조해 추가되거나 영향받은 시나리오에 **직전 리뷰 이후 변경**을 표시하고 삭제된 시나리오는 별도로 기록한다. 기준 리뷰나 이전 커밋을 확보하지 못했다면 그 이유를 쓴다. 새 UI 변경이 생겨 검증을 실행하는 경우 현재 HEAD에서 PR 전체를 확인한다. 이미지 브랜치가 삭제되어 기존 리뷰 링크가 끊긴 경우, 그 리뷰의 이미지를 다시 캡처하거나 업로드하지 않는다.
- UI 변경을 되돌려 PR 전체에 UI 변경이 남지 않았으면 캡처를 종료한다. 이전 자동화 리뷰에 제거된 UI 변경의 이미지가 있으면 현재 범위를 설명하는 새 리뷰를 이미지 없이 게시한 뒤 이전 리뷰를 접는다.

## 대상 환경에서 검증

선택된 환경의 [캡처 지침](references/targets.md#환경별-캡처-지침)을 열고, 프로젝트에서 찾은 실행 방법과 검증 도구를 사용한다. 여러 환경에 영향을 주면 해당 환경마다 확인하고 결과와 이미지에 환경을 표시한다.

1. 검증 SHA의 깨끗한 체크아웃을 사용한다. 프로젝트 설정에 따라 포트와 데이터 저장소를 격리하고 합성 데이터를 준비한다. 대상 환경과 앱을 시작해 준비 상태를 확인한다. 이번 실행에서 만든 프로세스, 컨테이너, 브라우저 세션, 에뮬레이터·시뮬레이터 등 임시 자원의 식별자를 기록한다.
2. 선택한 지침에 따라 진단 수집을 시작하고, 시나리오를 실제로 조작해 기대 상태를 확인한 시점에 캡처한다. 재현 가능한 실패 상태도 캡처한다. 시나리오 ID와 환경을 담은 PNG 파일명에 영문자, 숫자, 하이픈, 밑줄을 사용한다. 업로드 전까지 이번 실행의 임시 디렉터리에 둔다.
3. 시나리오와 환경별로 **통과**, **실패**, **미확인** 중 하나와 관찰 결과 또는 사유를 기록한다. 기대 결과와 다르거나 확인된 오류가 기능에 영향을 주면 실패로 적는다. 환경이나 도구 문제로 완료하지 못하면 미확인으로 적는다. 앱·브라우저 및 네트워크 진단 결과를 남긴다. 진단을 수집할 수 없으면 이유를 적고, 의도한 오류와 실제 결함이 있으면 각각 설명한다.
4. 캡처마다 파일을 직접 열어 개인정보, 토큰 및 민감한 화면이나 주소가 보이는지 확인한다. 게시할 리뷰의 로그와 URL도 검토한다. 민감한 내용이 나오면 합성 데이터와 환경을 바로잡고 다시 캡처한다. 안전한 증거를 얻지 못한 경우 이미지 누락 사유를 기록한다.
5. 성공·실패·중단 시 모두 지침에 따라 이번 실행의 세션을 닫고, 설정된 명령으로 앱과 합성 데이터를 정리한다. 환경 준비가 중간에 실패했어도 이번 실행에서 생성한 자원을 정리한다. 종료 여부를 확인하고 남은 문제가 있으면 기록한다.

## 이미지와 리뷰 게시

1. 검토를 마친 PNG만 PR base 저장소의 고정 브랜치 `pr-screenshots`에 저장한다. 브랜치가 이미 있으면 기존 이력에 추가하고, 없으면 이번 검증의 이미지로 새로 만든다. 포크 PR에서도 base 저장소를 사용한다. 보관 위치는 브랜치의 `pr-<번호>/<전체 HEAD SHA>/`이고, 파일명에 이미지 내용의 Git blob ID를 붙여 이전 파일을 덮어쓰지 않는다. 기존 브랜치가 보호되었거나 쓰기 권한이 없으면 이미지 누락 사유를 기록한다.

   ```bash
   node .agent/skills/pr-screenshot-inclusion/scripts/review.mjs store "$repo" "$pr" "$base" "$head" "$capture_path"
   ```

   여러 PNG를 게시하려면 파일 경로를 모두 인자로 넘긴다. 캡처할 이미지가 없으면 `store`를 생략한다. 브랜치 삭제는 검증 트리거가 아니다. 새 UI 변경으로 검증을 실행할 때만 새 브랜치에 현재 HEAD의 캡처를 저장한다. 과거 SHA의 이미지를 백필하거나 기존 리뷰의 이미지 URL을 고치지 않는다.
2. `store`가 반환한 저장소 상대 URL을 리뷰 본문의 이미지에 사용한다. 포크 여부와 관계없이 PR base 저장소의 공개 범위를 따르며, 리뷰어 권한으로 이미지 URL과 인라인 표시를 확인한다. 비공개·내부 저장소는 권한 없는 세션에서도 접근 제한을 확인한다. 게시나 접근 확인이 차단되면 해당 이미지와 사유를 기록한다. 이번 실행의 임시 캡처 파일은 게시 확인 후 정리한다. [GitHub PR의 저장소 이미지 링크](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#images)
3. [리뷰 본문 예시](references/review.md)를 사용해 이번 PR 전체 검증 내용을 Markdown 파일로 작성한다. 검증할 환경과 선택 근거를 짧게 적고, PR이 바꾼 UI의 이미지만 포함한다. 변경 시나리오 스크린샷은 본문에 펼쳐 두고 회귀 스크린샷만 `<details>`에 넣는다. 예시의 자리표시자는 실제 관찰 결과와 URL로 교체한다.
4. 동일 PR의 게시 절차는 한 번에 한 실행으로 진행한다. 다음 명령은 현재 base와 HEAD를 확인하고 검증 SHA에 GitHub Comment Review를 생성한 뒤 다시 조회한다. 재시도 시 같은 SHA와 같은 본문으로 성공한 리뷰를 재사용한다. 같은 프로젝트에서 동일한 리뷰 작성 계정을 사용한다.

   ```bash
   node .agent/skills/pr-screenshot-inclusion/scripts/review.mjs publish "$repo" "$pr" "$base" "$head" "$body_file"
   ```

5. 반환된 리뷰 URL을 열어 SHA, 시나리오 결과, 펼친 변경 이미지와 접힌 회귀 이미지를 확인한다. 게시 중 base·HEAD가 바뀌었으면 최신 PR 상태로 다시 검증한다. 리뷰 확인을 마친 뒤에만 반환된 ID로 이전 리뷰를 정리한다. 도구는 현재 PR에서 같은 계정이 작성한 표식 있는 이전 Comment Review에 최신 리뷰 링크를 붙이고 기존 본문을 접는다. 재시도해도 접힌 본문은 한 겹으로 유지된다.

   ```bash
   node .agent/skills/pr-screenshot-inclusion/scripts/review.mjs supersede "$repo" "$pr" "$base" "$head" "$review_id"
   ```

6. 최신 리뷰 URL과 미확인, 이미지 누락, 정리 실패 등 남은 사항을 보고한다. 리뷰 게시나 이전 리뷰 갱신이 실패하면 이미 게시된 리뷰를 조회해 복구하고, 해결되지 않은 작업과 이유를 보고한다.
