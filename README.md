# A Cappella Studio

아카펠라 합창과 기악합주(오케스트라) 연습을 위한 브라우저 악보 편집기입니다.

## 주요 기능

- NWC 스타일 키보드 입력으로 성부(파트)별 악보 작성, 가사, 붙임줄, 이음줄
- 아카펠라 / 기악합주 모드 (현악, 목관, 금관, 관현악 편성, 악기별 음자리표와 음역)
- 성부별 가이드 재생 (내장 GeneralUser GS 사운드폰트), 메트로놈, 오버더빙 녹음
- MP3에서 멜로디 초안 추출, 자동 화음(2~4성부), 녹음 음정/박자 보정
- WAV 스템, MIDI, MusicXML 내보내기와 가져오기, 프로젝트 번들 공유
- 악보 인쇄 / PDF 저장 (A4, 여백 1.5cm, 일반 악보 형태)
- 팀 폴더 (Google Apps Script 브리지를 통한 곡 폴더 공유)

## 실행

```
npm install
npm run dev      # http://localhost:5173
npm run build    # 타입 검사 + 배포용 빌드 (dist/)
```

설계와 진행 상황은 [SESSION_HANDOVER.md](SESSION_HANDOVER.md)에 있습니다.

## 사용한 외부 자료

- `public/soundfonts/GeneralUser-GS.sf2`: GeneralUser GS v2.0.3, S. Christian Collins 제작.
  라이선스는 같은 폴더의 `GeneralUser-GS-LICENSE.txt`를 따릅니다.
