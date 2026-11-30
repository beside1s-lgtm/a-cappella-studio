# 연결 스크립트 템플릿 만들기 (앱 관리자가 한 번)

팀장이 코드를 복사해 붙여 넣지 않고 "사본 만들기"만 하도록, 앱 관리자가 템플릿 스크립트 프로젝트를 하나 만들어 공유해 둡니다.
템플릿이 없으면(`src/team/config.ts`의 `SCRIPT_TEMPLATE_URL`이 비어 있으면) 앱은 예전처럼 "코드 복사" 안내를 보여 줍니다.

## 만들기

1. https://script.google.com 에서 **새 프로젝트**를 만들고 이름을 `SSS 연결 스크립트`로 바꿉니다.
2. `Code.gs`의 내용을 모두 지우고 `src/team/bridge.gs` 내용을 그대로 붙여 넣습니다.
3. 왼쪽 **프로젝트 설정**(톱니바퀴)에서 **"appsscript.json" 매니페스트 파일을 편집기에 표시**를 켭니다.
4. 편집기의 `appsscript.json` 내용을 `src/team/appsscript.json`으로 바꿉니다.
   - 이 설정이 웹 앱 배포 기본값(실행: 나, 액세스: 모든 사용자)과 Drive 권한 하나만 쓰도록 정합니다.
5. 저장합니다. 이 템플릿은 **배포하지 않습니다**. 배포는 사본을 만든 팀장이 각자 합니다.
6. 오른쪽 위 **공유**에서 일반 액세스를 **링크가 있는 모든 사용자, 뷰어**로 바꿉니다.
   - 학교 계정에서 외부 공유가 막혀 있으면 개인 Google 계정으로 만드세요.
7. 왼쪽 **개요**(ⓘ)를 열고 주소창의 주소(`https://script.google.com/home/projects/<id>`)를 복사합니다.
8. `src/team/config.ts`의 `SCRIPT_TEMPLATE_URL`에 넣고 배포합니다(main에 push하면 Pages에 반영).

## 지금 템플릿

- 프로젝트: `SSS 연결 스크립트` (https://script.google.com/home/projects/1uy3BJhq0PVjZOh4K7aF7Fz8660NyK45Q4cSivdiMaQIwrAczn-0-OkBU), 링크가 있는 모든 사용자 뷰어.
- `Code.gs`와 `appsscript.json`은 저장소 파일과 sha1이 같아야 합니다(편집기 새로고침 뒤 확인).

## 스크립트를 고쳤을 때

- `src/team/bridge.gs`를 고치면 템플릿의 `Code.gs`도 같은 내용으로 바꿉니다.
- 동작이 바뀌는 수정이면 `bridge.gs`의 ping 응답 `version`과 `config.ts`의 `BRIDGE_VERSION`을 함께 올립니다.
- 이미 사본을 만든 팀장은 자기 사본의 코드를 바꾸고 **배포 > 배포 관리 > 수정(연필) > 버전: 새 버전 > 배포**를 해야 합니다. 이렇게 하면 주소가 그대로라 팀원은 아무것도 하지 않아도 됩니다.

## 공유해도 되는 이유

- 템플릿에는 코드만 있고 데이터나 비밀 값은 없습니다. 이 코드는 공개 저장소에도 그대로 있습니다.
- 사본은 사본을 만든 팀장 계정에서, 그 팀장의 Drive 안에서만 동작합니다.
