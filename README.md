# School Score Studio (SSS)

학교 합창(아카펠라), 기악합주(오케스트라), 사물놀이 연습을 위한 브라우저 악보 편집기입니다. Chrome/Edge에서 데스크톱 앱으로 설치할 수 있습니다.

## 주요 기능

- NWC 스타일 키보드 입력으로 성부(파트)별 악보 작성, 가사, 붙임줄, 이음줄
- 아카펠라 / 기악합주 모드 (현악, 목관, 금관, 관현악 편성, 악기별 음자리표와 음역)
- 성부별 가이드 재생 (내장 GeneralUser GS 사운드폰트), 메트로놈, 오버더빙 녹음 (성부마다 여러 번 녹음해 두고 골라 쓰기)
- MP3에서 멜로디 초안 추출, 자동 화음(2~4성부), 녹음 음정/박자 보정
- 녹음을 모두 섞은 완성본 WAV, WAV 스템, MIDI, MusicXML 내보내기와 가져오기, 프로젝트 번들 공유
- 악보 인쇄 / PDF 저장 (A4, 여백 1.5cm, 일반 악보 형태)
- 팀 기능: 팀장이 팀을 만들고 초대 링크를 보내면 팀원은 이름만 적고 참여, 곡·파트 배부, 연습 시간, 녹음 제출 (팀장의 Google Drive + Apps Script 연결 스크립트)

## 실행

```
npm install
npm run dev      # http://localhost:5173
npm run build    # 타입 검사 + 배포용 빌드 (dist/)
npm run preview  # 배포용 빌드를 http://localhost:4173 에서 실행
```

## 데스크톱에 설치

Chrome 또는 Edge에서 앱 주소를 연 뒤 주소창 오른쪽의 설치 아이콘(또는 메뉴 > 앱 > 설치)을 누르면
바탕화면과 시작 메뉴에 School Score Studio가 별도 창 앱으로 설치됩니다.
배포용 빌드(`npm run build`)로 연 경우 한 번 열고 나면 인터넷 없이도 열립니다.
설치한 앱으로 `.acs.json`, MIDI, MusicXML 파일을 열 수 있습니다.
여러 사람이 설치하려면 https 주소(예: GitHub Pages)에 `dist/`를 올려야 합니다.

설계와 진행 상황은 [SESSION_HANDOVER.md](SESSION_HANDOVER.md)에 있습니다.

## 사용한 외부 자료

- `public/soundfonts/GeneralUser-GS.sf2`: GeneralUser GS v2.0.3, S. Christian Collins 제작.
  라이선스는 같은 폴더의 `GeneralUser-GS-LICENSE.txt`를 따릅니다.
