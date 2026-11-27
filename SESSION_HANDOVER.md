# SESSION HANDOVER - School Score Studio (SSS, 옛 이름 A Cappella Studio)

마지막 갱신: 2026-11-27 (사물놀이, 셈여림, 도돌이표 그리기, 화음 검사 포함 / 1단계 코어 + 저장/실행 취소/빔 + 2단계 재생/오버더빙/합창 그리드 + 3단계 MP3 멜로디/자동 화음/녹음 보정 + 4단계 내보내기/공유 + 한국어/영어 UI + 팀 폴더 협업 저장소)

## 1. 현재 상태 요약

| 항목 | 상태 |
| --- | --- |
| 1단계: 상태 스키마 / 3단 레이아웃 / VexFlow 성부별 렌더링 / NWC 입력 | 완료 |
| 2단계: 성부별 믹서 / 가이드 재생 / 오버더빙 녹음 / 싱크 / 합창 그리드 | 완료 (`src/audio`, `src/store/mixerStore.ts`) |
| 3단계: MP3 멜로디 초안 / 자동 화음 / 자동 음량 / 음정·박자 보정 | 완료 (`src/dsp`, `src/harmony`, `src/arrange`, `src/store/toolsStore.ts`) |
| 4단계: WAV 스템 / MIDI / MusicXML / 프로젝트 번들 | 완료 (`src/interop`, `src/components/export`) |
| 저장/불러오기 | 브라우저 자동 저장 + `.acs.json` 파일 저장/열기 완료 |
| 실행 취소/다시 실행 | 완료 (최대 200단계) |
| 재생 / 녹음 | 헤더 트랜스포트 (Play, Stop, Record, All/Solo/Practice, 메트로놈, Audio/Video) |
| 녹음 테이크 저장 | 런타임 전용. 팀 공유/보관은 프로젝트 번들(`.acsbundle.zip`)로 |
| 3단계 도구 위치 | 중앙 탭 바 오른쪽 `Arrange tools` 버튼 -> 우측 패널 (MP3 Melody / Harmony / Correction) |
| 4단계 도구 위치 | 헤더 파일 버튼 옆 `내보내기` 버튼 -> 내보내기 및 공유 대화상자 (첫 사용 시 지연 로드) |
| 열기 버튼 | `.acs.json` 프로젝트 + `.mid/.midi/.musicxml/.xml/.mxl` 악보 파일 모두 열기 (Ctrl+O) |
| UI 언어 | 기본 한국어, 헤더 오른쪽 끝 선택 상자에서 English 전환 (브라우저별 저장) |
| 팀 폴더 (곡 폴더 협업 저장소) | 헤더 `팀 폴더` 버튼 -> 대화상자 (첫 사용 시 지연 로드). Drive 폴더 + Apps Script 브리지, 파일 폴백. 13절 참고 |

실행: `npm install` 후 `npm run dev` (http://localhost:5173). 검증: `npm run build` (tsc + vite build).

## 2. 기술 스택

- React 18.3 + TypeScript 5.7 + Vite 6
- Tailwind CSS 4.1 (`@tailwindcss/vite`, 설정 파일 없음, `src/index.css`의 `@theme`)
- VexFlow 4.2.5 (SVG 백엔드)
- Zustand 5 (셀렉터 구독으로 부분 리렌더링)
- Tone.js 15.0.4 (가이드 신스/타악기). Web Audio 네이티브 노드로 믹서, 자체 SF2/SF3 파서

## 3. 핵심 데이터 타입 (변경 시 사전 승인 필요)

정의 위치: `src/types/score.ts`

- `ScoreProject` - `mode?`(`'acappella'`|`'orchestra'`|`'samulnori'`, 없으면 아카펠라), 제목, 작곡자, `arranger?`(편곡자), 템포, 박자(`TimeSignature`), 조표(`KeySignature`, 장조 이름), `measureCount`, `tracks`, `sections?`(사물놀이 가락: 시작 줄, 장단 이름 `jangdan?`, 제목, 템포 표기, 머리 표시, 박 묶음)
- `VoiceTrack` - `id`, `name`, `preset`, `clef`(`treble`/`treble_8vb`/`alto`/`bass`/`bass_8vb`/`percussion`; `alto`=가온음자리표(비올라), `bass_8vb`=적힌 음보다 한 옥타브 낮게 소리남(콘트라베이스)), `range`(MIDI low/high 또는 null), `measures`
- `Measure` - `id`, `events`, `marks?`(사물놀이만: 대/중/소 배지와 칸 위치, 줄 반복 ×N, 줄 끝 메모)
- `NoteEvent` - `kind`(note/rest), `pitch`, `duration`(w/h/q/8/16/32), `dots`(0-2), `tieToNext`, `slurStart` / `slurEnd`(슬러 시작/끝 표시, 선택 항목), `lyric`, 사물놀이만 `grace?`(앞 꾸밈음 타법 코드, 시간 없음), `shade?`(궁채 음영, 쉼표에도), `accent?`(`'up'` ▲ / `'down'` ▼)

규칙:
1. 음높이는 항상 **실음(sounding pitch)** 으로 저장. `treble_8vb`/`bass_8vb` 표시 시 렌더러가 +1옥타브 처리.
2. 모든 트랙은 정확히 `measureCount` 개의 마디를 가짐. 같은 인덱스 = 같은 마디.
3. 상태는 불변(immutable) 갱신. 수정된 트랙/마디만 새 객체가 되며, 렌더러는 객체 동일성으로 재렌더링 여부를 판단함.
4. 위 타입 구조를 바꿀 경우 영향 범위(렌더러, 입력 엔진, 2-4단계 어댑터)를 먼저 설명하고 승인 후 수정.

## 4. 디렉터리 구조

```
src/
  types/score.ts              핵심 데이터 타입
  lib/music.ts                음높이/조표/길이(틱) 계산, 음자리표 옵션, 음역 판정
  lib/factory.ts              id 생성, 성부 프리셋(권장 음역), 데모 프로젝트
  lib/dynamics.ts             셈여림: 단계별 dB(mf = 0), 쐐기 조각, 재생 음량 곡선, MIDI 세기
  lib/repeats.ts              도돌이표/이동 기호: 마디 표시 정리, 1·2번 괄호 모양, D.C./D.S. 문구, 재생 순서(playOrder)
  audio/unroll.ts             재생 순서대로 타임라인 펼치기(반복 마디 복사, 셈여림 곡선 이동)
  harmony/check.ts            손으로 쓴 악보의 화음 검사(병행 5도/8도, 불협화음, 성부 교차)와 가장 작은 수정 제안
  store/projectStore.ts       Zustand 스토어: 커서, 입력 명령, 성부/프로젝트 액션
  store/fileActions.ts        새 프로젝트 / 파일 열기 / 파일 저장 (헤더 버튼과 단축키 공용)
  lib/persistence.ts          직렬화, 파일 검증/정규화, localStorage 자동 저장, 파일 다운로드/선택
  adapters/index.ts           초기 어댑터 인터페이스 (현재 사용처 없음, 4단계 구현은 src/interop)
  interop/zip.ts              ZIP 작성(STORE, CRC32, UTF-8 이름, Blob 조각 결합) / 읽기(STORE + DEFLATE)
  interop/wav.ts              PCM WAV 인코더 (16-bit TPDF 디더, 24-bit) + 헤더 판독
  interop/exportWorker.ts     WAV 인코딩 + CRC 계산 워커 (메인 스레드 비차단)
  interop/download.ts         saveBlob(URL 지연 해제), safeName, encodeWavInWorker, pickFile
  interop/stems.ts            성부별 스템 렌더링(OfflineAudioContext, 0초 정렬, Raw/Processed), 단일/ZIP 다운로드
  interop/scoreBuild.ts       가져온 노트 -> ScoreProject 변환(양자화, 단선율화, 성부 추정), 프로젝트 -> 절대 틱 노트
  interop/midi.ts             SMF 내보내기(format 1, 96 PPQ) / 가져오기
  interop/musicxml.ts         MusicXML 3.1 partwise 내보내기 / 가져오기(.musicxml, .xml, .mxl)
  interop/scoreFiles.ts       MIDI/MusicXML 파일 액션 (다운로드, 파일 판별, 악보 교체 = 실행 취소 가능)
  interop/bundle.ts           프로젝트 번들 내보내기 / 검증 후 미리보기 / 적용
  components/export/ExportDialog.tsx 4단계 대화상자 (악보 인쇄, 스템, 악보 파일, 번들)
  components/export/PrintScorePanel.tsx 악보 인쇄 칸: 작곡/편곡 입력, 인쇄(PDF 저장) 버튼
  components/layout/NewProjectDialog.tsx 새 프로젝트: 아카펠라 / 기악합주(편성 선택)
  print/printLayout.ts        인쇄 악보 배치(A4, 여백 15mm, 시스템 나누기, 쪽 나누기, 겹침 방지)와 그리기
  print/printScore.ts         인쇄용 쪽을 문서에 만들고 window.print() 호출, 끝나면 제거 (사물놀이는 samulnori/printSamul.ts)
  samulnori/strokes.ts        사물놀이 타법표: 코드(음높이로 저장), 구음, 키, GM 드럼 번호, 세기, 합성 소리
  samulnori/grid.ts           칸 모델(한 칸 = 8분음표, 반 칸 = 16분음표), 줄 읽기/쓰기, 표시(배지, 반복, 메모), 가락
  samulnori/render.ts         칸 악보 배치(악기별/장단별)와 SVG 그리기, 편집 화면과 인쇄가 같이 씀
  samulnori/printSamul.ts     사물놀이 A4 쪽 나누기
  samulnori/samulStore.ts     칸 커서와 편집 동작(본 편집 상태에 새 프로젝트를 써서 되돌리기 유지)
  samulnori/keys.ts           사물놀이 키 입력
  components/samulnori/       SamulScoreView(칸 악보 편집 화면), SamulToolbar(타법 버튼, 표시, 가락 설정)
  audio/samulVoice.ts         꽹과리/징/장구/북 합성 소리(연습용 근사)
  i18n/index.ts               UI 언어 스토어(useLang), t()/useT(), 언어 목록
  i18n/ko.ts                  한국어 사전 (키 = 코드 안의 영어 문구)
  types/dsp.ts                3단계 타입: VoiceCorrectionSettings, LevelSettings, TakeLevel, GridNote, HarmonyRequest/Result
  store/toolsStore.ts         3단계 전용 Zustand 스토어 useTools (보정 설정, 음량 측정값, 작업 진행 상태)
  dsp/worker.ts               DSP Web Worker 진입점 (작업마다 새 워커, terminate로 취소)
  dsp/protocol.ts, client.ts  워커 메시지 형식, runJob(진행률 콜백, 취소), monoOf
  dsp/math.ts                 FFT, Hann, 데시메이션, YIN 피치 추적
  dsp/vocal.ts                보컬 강조: 스테레오 가운데 소리만 남김 (STFT 좌우 유사도 마스크 + 저음 차단)
  dsp/melody.ts               MP3 멜로디 추출 (하모닉 합산 + Viterbi, 스펙트럴 플럭스, DP 비트 추적, 양자화, 조 추정)
  dsp/level.ts                활성 구간 RMS / 피크 측정
  dsp/correct.ts              음정·박자 보정 렌더러 (노트별 피치 이동 + 시간 맵 + SOLA 그레인)
  dsp/processedCache.ts       보정된 테이크 오디오 캐시 (원본 불변)
  dsp/takeProcessor.ts        테이크 변경/설정 변경 감지 -> 워커로 음량 측정·보정 실행
  harmony/chords.ts           코드 기호 파싱/표기, 다이어토닉 후보
  harmony/generate.ts         코드 추천(Viterbi) + 성부 배치(보이싱 탐색 + 성부 진행 Viterbi)
  harmony/providers.ts        화음 엔진 인터페이스: 내장 규칙 엔진 + 외부 AI 확장 슬롯(미연결)
  arrange/ensemble.ts         2/3/4성부 편성: 멜로디 아래 가까운 성부 고르기, 모자란 성부 프리셋 추천
  arrange/scoreIO.ts          GridNote <-> 악보 변환 (조성 철자, 박 기준 음가 분할, 붙임줄), 단일 실행 취소 쓰기
  types/playback.ts           2단계 타입: AudioSourceMode, PlaybackMode, TrackMix, VoiceRecording, GuideSound
  store/mixerStore.ts         2단계 전용 Zustand 스토어 useMixer (믹스, 테이크, 모드, 트랜스포트 상태)
  audio/context.ts            공용 AudioContext (Tone.js와 공유), 출력 지연 조회
  audio/timeline.ts           악보 -> 초 단위 타임라인 (붙임줄 병합, 마디 시작 시각)
  audio/engine.ts             재생/녹음 타이밍 엔진 싱글턴 (React 밖), 믹서 그래프, 비디오 동기화
  audio/recorder.ts           getUserMedia + MediaRecorder 오버더빙 녹음기
  audio/soundfont.ts          SF2/SF3 파서 + 샘플 재생기
  audio/guideInstruments.ts   성부별 가이드 음원 (신스 / 타악기 / 사운드폰트), 메트로놈 클릭
  lib/instruments.ts          성부별 가이드 악기: 자동 배정표(프리셋별 GM 번호), 자주 쓰는 악기 목록, 내장 신스 음색 계열
  input/KeyboardController.tsx 전역 NWC 키보드 입력 (스토어 비구독)
  components/
    layout/HeaderBar.tsx      상단 h-14: 제목, 파일, 실행 취소, 트랜스포트, 템포/박자/조표/마디 수
    layout/TransportControls.tsx 재생/정지/녹음, 재생 모드, 메트로놈, 테이크 종류, 상태 표시
    layout/VoiceMixer.tsx     성부별 S/M/볼륨/MIDI-TAKE 전환/싱크 오프셋 + 가이드 음원(SoundFont) 패널
    tools/ToolsPanel.tsx      3단계 우측 패널 (탭은 첫 방문 후 마운트 유지, 닫아도 작업 유지)
    tools/MelodyTool.tsx      MP3 선택, 구간/템포/그리드, 추출, 대상 성부/시작 마디/옥타브, 악보 배치
    tools/HarmonyTool.tsx     멜로디 성부, 마디 범위, 코드 입력/추천, 리듬, 성부 선택, Skip/Overwrite, 엔진 선택
    tools/CorrectionTool.tsx  음량 맞춤(목표 dBFS, 리미터), 성부별 Original/Corrected, 음정/박자 강도
    layout/VoiceSidebar.tsx   좌측 성부 인스펙터: 이름, 음자리표, 음역, 순서(버튼/드래그), 삭제, 추가
    layout/MainStage.tsx      중앙 탭: Score Editor | Part Focus | Choir Grid
    layout/InputToolbar.tsx   하단 h-12: 길이, 쉼표 모드, 임시표, 점, 이음줄, 가사, 상태 표시
    score/ScoreView.tsx       행 배치 + 뷰포트 기반 렌더링
    score/scoreGeometry.ts    붙임줄/이음줄 계산(편집 화면과 인쇄 악보가 같이 씀)
    score/drawDynamics.ts     셈여림 띠(단계, 크레셴도/디미누엔도 쐐기, 음표 강세) 그리기, 편집 화면과 인쇄 공용
    score/drawRepeats.ts      도돌이표 세로줄(|: :|)과 표시 띠(1.·2. 괄호, 세뇨, 코다, Fine, To Coda, D.C./D.S., ×N) 그리기, 편집 화면과 인쇄 공용
    score/MeasureColumn.tsx   마디 열(모든 성부의 같은 마디) 단위 메모 컴포넌트 + 가사 입력창
    score/renderColumn.ts     VexFlow 렌더링 (음표, 임시표, 점, 빔, 붙임줄, 가사, 경고, 커서)
    score/layout.ts           레이아웃 상수, 줄바꿈 알고리즘
    score/columnRegistry.ts   렌더된 마디 열의 틱 -> x 좌표 표 (재생 커서용)
    score/Playhead.tsx        rAF 기반 재생 커서 (React 재렌더링 없이 DOM transform)
    stage/PartFocusView.tsx   선택 성부 확대 보기 (scale 1.3)
    stage/ChoirGridView.tsx   비디오 테이크 멀티뷰 그리드 (스포트라이트, 타일 S/M)
    team/TeamFolderDialog.tsx 팀 폴더 대화상자 (폴더 연결, 성부 현황, 3단계 녹음/올리기, 파일 폴백)
  storage/types.ts            팀 폴더 모델: DriveFolderConfig, SharedPartSlot, FolderManifest, StorageAdapter, StorageError
  storage/folderLink.ts       링크/폴더 키/초대 코드 파싱, 초대 코드·초대 링크 만들기
  storage/bridgeAdapter.ts    Apps Script 브리지 어댑터 (XHR 진행률, base64 JSON, 매니페스트 검증)
  storage/bridgeScript.ts     사용자가 배포하는 Apps Script 원본 (복사 버튼으로 제공)
  storage/localAdapter.ts     로컬 폴백: 팀원 번들(.acsbundle.zip)을 읽기 전용 폴더로 읽음
  storage/folderStore.ts      useFolder 스토어: 연결, 바뀐 성부만 동기화, 올리기, 재시도, 곡별 연결 저장
  storage/autostart.ts        시작 시 이 곡이 폴더에 연결돼 있으면 폴더 코드를 불러와 조용히 동기화
```

## 5. NWC 스타일 키보드 단축키

커서는 이벤트 사이의 **삽입 지점**이며, 커서 바로 앞 이벤트가 "현재 이벤트"로 수정 명령의 대상입니다.

| 키 | 동작 |
| --- | --- |
| `1`-`6` | 온/2분/4분/8분/16분/32분 음표 삽입 (쉼표 모드에서는 쉼표) |
| `Alt+1`-`6` | 현재 이벤트의 길이 변경 |
| `R` | 쉼표 모드 토글 |
| `Up` / `Down` | 현재 음표(없으면 커서 음높이)를 한 음계 위/아래 |
| `Ctrl+Up` / `Ctrl+Down` | 옥타브 이동 |
| `#` 또는 `+` / `b` 또는 `-` / `n` 또는 `=` | 올림 / 내림 / 제자리 (같은 키 재입력 시 원복) |
| `.` | 점 0 -> 1 -> 2 -> 0 |
| `T` 또는 `/` | 다음 음표로 붙임줄(tie) 토글. 드래그로 음표를 골라 두었으면 고른 범위의 같은 높이 이웃 음끼리 잇기(모두 이어져 있으면 해제) |
| `S` | 드래그로 고른 음표들을 슬러로 묶기 (첫 음 ~ 끝 음, 높이 무관). 정확히 그 슬러를 다시 고르고 누르면 해제. 범위 안의 기존 슬러 표시는 지움 |
| `L` | 가사 입력 (Space/Tab: 다음 음표, Shift+Tab: 이전, `-`: 하이픈 후 다음, Enter: 확정, Esc: 취소) |
| `Left` / `Right` | 커서 이동 (`Ctrl`: 마디 단위) |
| `Home` / `End` | 마디 처음 / 끝 |
| `Alt+Up` / `Alt+Down`, `PageUp` / `PageDown` | 이전 / 다음 성부 |
| `Backspace` / `Delete` | 커서 앞 / 뒤 이벤트 삭제 |
| 마우스 클릭 / 더블클릭 | 커서 배치 / 해당 음표 가사 편집 |
| 마우스 드래그 | 한 성부 안에서 음표 범위 선택(마디를 넘어도 됨, 파란 배경). 다른 편집/커서 이동/성부 전환 시 해제, `Esc`로 해제 |
| `Ctrl+Z` / `Ctrl+Y` 또는 `Ctrl+Shift+Z` | 실행 취소 / 다시 실행 (입력창 안에서는 브라우저 기본 텍스트 실행 취소) |
| `Ctrl+S` / `Ctrl+O` | 프로젝트 파일 저장(다운로드) / 열기 |
| `Space` | 일시정지 / 멈춘 곳부터 이어서 재생 (멈춘 위치가 없으면 커서 마디부터). 녹음 중에는 정지 |
| `Enter` | 커서 마디부터 처음부터 다시 재생 (재생 중이어도 다시 시작) |

- Space/Enter는 모든 탭에서 동작하고 가사 입력 중에는 동작하지 않음. 일시정지 위치는 `useMixer.pausedSec`(초)에 있고 재생선이 그 위치에 남음. 정지 버튼, 녹음, 파일 열기는 일시정지 위치를 지움.

- 꽉 찬 마디 끝에서 입력하면 다음 마디로 자동 진행 (마지막 마디면 마디 추가).
- 마디 길이 초과 시 오선 위 빨간 선으로 표시 (입력은 허용).
- 권장 음역 이탈 음표: 빨간 음표 + 위쪽 빨간 삼각 표시 + 사이드바 경고 배지 + 툴바 상태 메시지.

## 6. 저장 / 실행 취소 설계

- **기록 방식**: 스토어의 `useEditor.subscribe`가 `project` 객체가 바뀔 때마다 이전 상태(`project`, `activeTrackId`, `cursor`)를 `past`에 쌓음. 개별 액션은 히스토리를 몰라도 되며, 새 액션도 `project`를 불변 갱신하기만 하면 자동으로 실행 취소 대상이 됨.
- 불변 상태라 스냅샷은 참조만 저장하므로 메모리 부담이 작음.
- **입력 묶기**: 제목/성부 이름 입력은 `coalesceKey`로 1초 이내 연속 입력을 한 단계로 합침. 비슷한 액션을 추가하면 해당 액션에서 `coalesceKey`를 설정.
- 커서 이동, 탭 전환, 입력 길이/쉼표 모드 변경은 기록하지 않음.
- 새 프로젝트/파일 열기도 실행 취소 가능 (`loadProject`).
- **자동 저장**: 변경 후 500ms 디바운스로 localStorage `acs.autosave.v1`에 저장, 탭 닫힘(`pagehide`) 시 즉시 저장. 시작 시 자동 저장본을 검증 후 불러오고, 없거나 손상되면 데모 프로젝트로 시작. 저장 실패 시 헤더에 `Autosave off` 표시.
- **파일 형식**: `{ format: "acappella-studio-project", savedAt, project }` JSON, 확장자 `.acs.json`. `parseProject`가 형식/스키마 버전을 확인하고 누락 필드는 기본값으로 채우며, 구조가 깨진 파일은 경로가 포함된 오류(`tracks[0].measures[0].events[0]: pitch missing`)로 거부. 더 높은 `schemaVersion`은 거부. 스키마 변경 시 `parseProject`에 마이그레이션 단계를 추가.
- 상태 메시지는 `statusTone`(`warning` 빨강 / `info` 초록)으로 구분.

## 7. 성능 설계

- **마디 열 단위 메모화**: `MeasureColumn`은 해당 마디 객체, 음자리표/음역, 폭, 커서(그 마디에 있을 때만 전달)가 바뀔 때만 VexFlow를 다시 그림. 음표 하나를 입력하면 보통 1개 열만 재렌더링.
- **긴 한 줄 편집 화면**: 오선 악보 편집기(아카펠라/합주, 파트 집중 포함)는 줄바꿈 없이 모든 마디를 자연 폭으로 한 줄에 이어 그리고 가로 스크롤한다(`layoutLine`). 성부 이름은 왼쪽에 고정, 모든 마디에 번호. 마디는 `IntersectionObserver`(rootMargin 600px 1200px)로 가시 영역 근처일 때만 그리고, 커서가 있는 마디는 항상 그린다. 재생 중에는 재생 마디가 화면 밖으로 나가면 왼쪽 끝으로 스크롤. 사물놀이 편집기도 악기마다 한 줄, 칸 폭 40px 고정, 마디 사이 틈과 끝 칸 없이 이어 그린다(반복 수와 줄 메모는 마디 끝 위쪽). 인쇄는 각자 A4 줄바꿈 레이아웃(printLayout.ts, printSamul.ts)을 그대로 쓴다.
- **폭 계산 캐시**: VexFlow `preCalculateMinTotalWidth`로 측정한 마디 최소 폭을 `WeakMap`(마디 객체 키)에 캐시.
- **입력 핸들러 분리**: `KeyboardController`와 툴바 액션은 `useEditor.getState()`로 호출하여 스토어를 구독하지 않음. 각 패널은 필요한 조각만 `useShallow` 셀렉터로 구독.
- 음역 이탈 개수는 트랙 객체 키 `WeakMap` 캐시.

## 8. 2단계 설계 (재생 / 오버더빙 / 합창 그리드)

**데이터 경계**: `VoiceTrack`, `Measure`, `NoteEvent`와 편집 스토어(`useEditor`)는 변경하지 않음. 2단계 상태는 별도 스토어 `useMixer`(`src/store/mixerStore.ts`)에 있고, `trackId`로만 성부를 참조함. 성부가 삭제되면 구독이 해당 테이크의 object URL을 해제하고 믹스를 제거함.

**엔진 분리**: `src/audio/engine.ts`의 싱글턴 `engine`이 모든 타이밍을 담당. React는 `useMixer` 상태만 렌더링하고, 엔진은 스토어를 구독해 게인을 반영함. 재생 커서와 비디오 동기화는 `requestAnimationFrame`에서 엔진의 마스터 시계(`AudioContext.currentTime`)를 읽어 처리.

**타이밍 규칙**
- 템포 = 분당 4분음표 수. 틱 = 4분음표당 96. 메트로놈은 박자표 분모 단위로 클릭(첫 박 강세).
- 녹음은 항상 1마디 카운트인(클릭) 후 시작. 메트로놈 토글은 카운트인 이후 클릭 여부.
- 스케줄러: 25ms 간격 `setInterval`, 0.25초 선행 예약.
- 테이크 정렬 = `startSongSec - latencyMs/1000 + offsetMs/1000` (`recordingAlignSec`). `latencyMs`는 녹음 시점의 출력+입력 지연 추정값, `offsetMs`는 사용자 싱크 슬라이더(-500~+500ms, 양수 = 테이크를 늦게 재생).
- 재생 중 오프셋을 바꾸면 해당 테이크만 즉시 재시작. 악보 편집은 다음 재생부터 반영.

**믹서**: 성부마다 `midiIn`/`recIn` -> `out` -> bus -> master. MIDI/TAKE 전환은 두 입력 게인만 바꾸므로 즉시 전환. 모드: All(S/M 규칙), Solo(선택 성부만), Practice(선택 성부 제외). 녹음 중인 성부는 항상 무음. 들리지 않거나 TAKE로 설정된 성부는 MIDI 음표를 예약하지 않음.

**녹음**: 오디오와 비디오를 별도 `MediaRecorder`로 기록(오디오는 디코딩 후 Web Audio로 재생, 비디오는 음소거 화면만). 에코 제거/노이즈 억제/자동 게인은 끔. 0.3초 미만 테이크는 버림. 재녹음/삭제 시 이전 `videoUrl` 즉시 `revokeObjectURL`.

**합창 그리드**: 비디오 테이크가 있는 성부 + 녹음 중 라이브 화면. 1/2/2x2/3x2/3x3 배치, 타일 클릭 = 스포트라이트, 타일의 S/M = 성부 솔로/뮤트. 들리지 않는 성부의 비디오는 일시정지 + 흐리게 표시. 0.12초 이상 어긋나면 재탐색.

**SoundFont**: `.sf2`/`.sf3` 파일을 불러오면 이름에 choir/aah/ooh/voice가 들어간 프리셋을 우선 선택. 지원: 루트 키, 튜닝, 감쇠, 팬, 볼륨 엔벨로프, 루프. 미지원: 모듈레이터, 필터, 코러스/리버브. 타악기 음자리표 성부는 항상 Tone.js 타악기 사용.

**검증 기록**: 모드별 게인, 재생 커서 속도, 합성 SF2 음높이, 합성 마이크/카메라 스트림으로 오디오/비디오 오버더빙, 오프셋 적용 후 비디오 드리프트(약 10-15ms) 확인. 실제 마이크/카메라와 실제 `.sf3`(Vorbis) 파일은 아직 미검증.

## 9. 3단계 설계 (MP3 멜로디 / 자동 화음 / 녹음 보정)

**데이터 경계**: `VoiceTrack`, `Measure`, `NoteEvent`, `VoiceRecording`, 편집 스토어와 믹서 스토어의 구조는 변경하지 않음. 3단계 상태는 별도 스토어 `useTools`에 있고, 보정된 오디오는 `dsp/processedCache`에만 있음. 추출/생성된 음표는 `arrange/scoreIO.applyTrackWrites`가 `useEditor.setState({ project })` 한 번으로 기록하므로 일반 편집과 같이 실행 취소 1단계가 되고, 바뀐 마디만 다시 렌더링됨. 코드 입력과 3단계 설정은 런타임 전용(파일 저장 안 됨).

**작업 실행**: 무거운 연산은 모두 `dsp/worker.ts`에서 실행(작업마다 새 워커, 취소 = terminate). PCM은 transfer로 넘기므로 호출 측은 복사본(`monoOf`)을 보냄. 진행률은 80ms 간격으로 전달되어 패널에 표시됨. MP3 디코딩은 브라우저 `decodeAudioData`(비동기).

**MP3 멜로디 추출 (API 키 불필요)**
1. 모노 다운믹스 -> 약 11kHz로 데시메이션(FIR 저역통과).
2. 10ms마다 FFT(1024) 크기 스펙트럼에서 1/3 반음 간격 후보(E2-C6)의 하모닉 합산(8배음, 0.8 감쇠) 샐리언스 -> 프레임당 상위 4개 후보.
3. Viterbi로 매끄러운 주선율 경로 선택(도약 비용, 무성 상태 포함). 반주 화음/드럼이 섞여도 경로가 튀지 않음.
4. 스펙트럴 플럭스 -> DP 비트 추적(Ellis 방식). 템포는 검출(110 BPM 근처 가중) 또는 프로젝트 템포 고정. 추적된 비트 간 선형 보간으로 시간 -> 틱 변환하므로 템포가 약간 흔들려도 누적 오차가 없음.
5. 음 분할: 피치 0.7반음 이상 이동 3프레임 지속, 무성 구간, 같은 음 재발음(주선율 샐리언스가 0.72배 아래로 떨어졌다 회복). 드럼 타격은 주선율 샐리언스를 떨어뜨리지 않으므로 지속음을 자르지 않음.
6. 1/8 또는 1/16 그리드 양자화, 한 그리드 이하의 숨 간격은 앞 음에 흡수. 첫 음 직전 비트를 1마디 시작으로 사용.
7. 조 추정: Krumhansl-Schmuckler(장/단조 프로필, 단조는 관계 장조 조표로 표시).
- 배치: 대상 성부 음역 중심으로 옥타브 자동 맞춤(또는 수동), 시작 마디 지정, 템포/조표 적용 선택. 마디 수가 부족하면 모든 성부에 빈 마디 추가.
- 음가 분할 규칙(`splitSpan`): 값은 자기 길이(박 이상은 박) 단위 위치에서만 시작, 점음표는 박 위에서만 시작, 마디선/분할 지점은 붙임줄. 조성 철자는 조표 음 우선, 그 외는 샵 조 = #, 플랫 조 = b.

**자동 화음 (API 키 불필요 + AI 확장 슬롯)**
- 코드: 슬롯(마디당 1 또는 2)마다 사용자 입력 코드를 고정하고 빈 슬롯은 Viterbi로 채움. 후보 = 다이어토닉 3화음 7개 + V7. 점수 = 멜로디 적합도(겹친 길이 x 박 위치 가중, 근음 가산, 비화성음 감점) + 화음 선호도 + 진행 보너스(V-I, ii-V, IV-V, IV-I, 위종지 등) + 시작/끝 I 보너스. 지원 코드 표기: 장/단/dim/aug/7/maj7/m7/m7b5/dim7/sus2/sus4/6/m6/add9, 슬래시 베이스.
- 보이싱: 성부 수/순서/음역에 무관하게 동작. 음역 중심이 가장 낮은 성부가 베이스 역할(근음 또는 슬래시 베이스). 슬라이스마다 음역 안 코드 톤 조합을 열거해 비용(근음/3음 누락, 3음/이끈음 중복, 성부 간격, 음역 편안함, 멜로디와 교차/동음) 상위 30개를 남기고, 2차 Viterbi로 성부 진행 비용(이동 거리, 큰 도약, 병행 5도/8도, 공통음 유지)을 최소화.
- 리듬: Sustain(코드당 지속음, 음절 지정), Beats(박마다 재발음), Melody(멜로디 리듬 따라 호모포닉, 가사 복사 선택).
- 기존 자료 정책: Skip = 선택 범위에 음표가 있거나 테이크가 있는 성부는 제외(남은 성부로 화음 분배), Overwrite = 범위 내 음표 교체(테이크는 유지). 성부별 체크박스로 제외 가능. 타악기 성부는 항상 제외.
- 확장 슬롯: `harmony/providers.ts`의 `HarmonyProvider` 인터페이스. 외부 AI 엔진은 같은 `HarmonyRequest`를 받아 `HarmonyResult`를 돌려주면 패널/정책/악보 기록이 그대로 동작. 키는 `configureExternalAi`로 메모리에만 보관하도록 설계(저장 안 함). 현재 외부 엔진은 미연결 상태로 선택 불가이며 네트워크 호출 없음.

**녹음 보정 (원본 보존, 비파괴)**
- 음량: 50ms RMS 프레임 중 최대값 -30dB 이상(최소 -55dBFS) 구간만 평균한 활성 RMS를 테이크마다 1회 측정. 게인 = 목표(기본 -16 dBFS) - 활성 RMS, +-18dB 제한. 엔진의 `recIn` 게인(소스 스위치 x 음량 게인)으로 실시간 적용. 마스터 출력에 리미터(DynamicsCompressor: -1.5dB, 20:1, 2ms) 선택 적용.
- 음정·박자: 성부의 악보 노트(테이크 정렬 = `recordingAlignSec`, 싱크 오프셋 반영)를 기준으로 YIN 피치 추적.
  - 음정: 노트 본체의 중앙값 피치 오차(옥타브 접기)를 강도만큼 노트 단위 상수로 이동(25ms 램프). 비브라토/표현 유지. 1.5반음 초과 오차는 다른 음으로 보고 보정하지 않음.
  - 박자: 기록 시작점 +-150ms 안에서 실제 발성 시작(피치 안착, 같은 음 반복은 에너지 상승)을 찾아 강도만큼 이동하는 단조 시간 맵. 구간 압축/신장은 0.5-2배로 제한.
  - 렌더링: 시간 맵을 따라 읽은 리샘플 Hann 그레인(2048, 75% 겹침) 중첩 합성. 피치/속도가 바뀌는 구간은 SOLA 상호상관 정렬로 위상 어긋남 방지.
- 비파괴: 원본 `audioBlob`은 그대로이고, 보정본은 `processedCache`(테이크 id + 설정/오프셋/악보 노트 해시 키)에만 있음. Original 선택 또는 강도 0% = 즉시 원본. 설정·싱크 오프셋·악보가 바뀌면 원본에서 다시 렌더링(디바운스). 재생 중이면 해당 테이크만 새 버퍼로 즉시 교체.
- 기본값: 보정 꺼짐(Original), 켜면 음정/박자 강도 30%(슬라이더 더블클릭 = 30%), 자동 음량 켜짐, 리미터 켜짐.

**검증 기록 (합성 신호)**: 반주(화음 + 킥)가 섞인 100 BPM 곡과 87 BPM 레가토 곡에서 음높이/리듬(점8분+16분, 같은 음 반복 포함)/BPM 모두 정확히 추출. 40 cents 높고 약 60ms 늦은 테이크: 30% 강도 -> 약 28 cents / 40ms, 100% -> 0-2 cents / +-7ms. 음량 차 15.6dB 두 테이크의 게인 +11.7 / -3.8dB(목표 -16) 확인. 실제 MP3 곡, 실제 사람 목소리는 미검증.

## 10. 4단계 설계 (내보내기 / 공유)

- 기존 저장 스키마(`.acs.json`), 핵심 타입, `VoiceRecording`, 기존 스토어 구조는 변경하지 않음. 모든 4단계 코드는 `src/interop`과 `components/export`에 격리되고 기존 액션(`loadProject`, `putRecording`, `removeRecording`, `setState`)만 사용.
- 스템(WAV):
  - 시간 0 = 마디 1 시작. 테이크 위치 = `recordingAlignSec(rec)` (`startSongSec - latencyMs/1000 + offsetMs/1000`). 마디 1 이전 소리는 잘라내고, 늦게 시작한 테이크는 앞에 무음을 채움. 모든 파일을 DAW의 같은 위치에 놓으면 정렬됨.
  - `OfflineAudioContext(1, len, rate)`로 리샘플 + 배치(48k/44.1k). 피크가 0.999를 넘으면 클리핑 방지로 감쇄(메모에 기록).
  - Raw = 원본 테이크. Processed = 보정 완료까지 대기한 `processedCache` 버퍼 + 자동 음량 게인. 믹서 볼륨/뮤트는 반영하지 않음(DAW에서 믹스).
  - 인코딩은 `exportWorker`에서(16-bit TPDF 디더 / 24-bit). ZIP은 성부를 하나씩 순차 처리하고 끝난 버퍼는 바로 해제. 압축 없음(STORE: WAV는 압축 이득이 적고 CRC는 워커에서 계산). README.txt에 템포/박자/조/정렬 정보 포함.
  - 파일명: `NN_성부명_raw|processed_48k_24bit.wav` (NN = 성부 순서).
- MIDI: format 1, 96 PPQ(편집기 틱과 동일하므로 반올림 없음). 컨덕터 트랙(제목, 템포, 박자, 조) + 성부별 트랙(이름, GM 52 Choir Aahs, 가사 = FF 05). 타악기 성부는 채널 10. 가져오기: running status, 다중 트랙/채널 분리(채널 10 = 타악기), 첫 템포/박자/조만 사용.
- MusicXML: 3.1 partwise, `divisions = 96`, 테너 음자리표 = G2 + `clef-octave-change -1`, 음높이는 실음. 가사 `-` 접미사 <-> syllabic begin/middle. 가져오기: backup/forward, 화음(최상단 음 유지 + 경고), 붙임줄 병합, 꾸밈음/큐 제외, 첫 성부(voice)만, 못갖춘마디(첫 마디가 짧으면 전체를 이동), `.mxl`(container.xml) 지원.
- 가져온 악보: 12틱 그리드로 양자화, 겹치는 음은 최상단 선율로 단선율화, 이름으로 성부 프리셋 추정, 원래 철자(#/b) 유지. `parseProject(serializeProject())`로 검증 후 `loadProject`(실행 취소 가능). 미리보기에서 성부/마디/템포/경고를 보여 준 뒤 사용자가 교체를 확정.
- 번들 `.acsbundle.zip`:
  - `bundle.json`(형식 이름, 버전 1, 테이크 목록: trackId, 오디오/비디오 경로와 MIME, 길이, startSongSec, latencyMs, offsetMs, createdAt; 믹서 설정, 재생 모드/메트로놈, 성부별 보정 설정, 음량 설정), `project.acs.json`(변경 없는 프로젝트 파일, 일반 Open으로도 열림), `media/`(원본 테이크 바이트 그대로).
  - 보정본은 저장하지 않고 불러온 뒤 원본 + 설정으로 다시 렌더링(무손실 유지).
  - 불러오기: 먼저 검증만 하고 미리보기 -> 적용 시 엔진 정지 -> 기존 테이크 전부 `removeRecording`(비디오 Blob URL 해제) -> `loadProject` -> 새 id/새 Blob URL로 `putRecording` -> 믹서/보정/음량 설정을 범위 검사 후 복원.
- 대화상자는 keydown 전파를 막아 Space 등 악보 단축키가 동작하지 않음. Esc로 닫힘(작업 중 제외). 다운로드 URL은 1.5초 후 해제.

**검증 기록**: 임펄스 테스트(테이크 시작 -1.0s, 지연 50ms, 오프셋 +100ms / 늦은 시작 0.25s) -> 48k/24-bit, 44.1k/16-bit, Processed 모두 0.500s 위치 확인. ZIP CRC 및 README 확인. 데모 5성부 프로젝트 MIDI, MusicXML 왕복 시 모든 노트/가사/템포/조 동일. 못갖춘마디 + 화음 + 붙임줄 MusicXML 정상. 번들 -> 페이지 새로고침 -> 불러오기: 악보, 테이크(바이트 크기), startSongSec/지연/오프셋, 믹서, 메트로놈, 보정, 음량 설정 모두 유지. 비디오 테이크 복원 및 기존 Blob URL 해제 확인. 실제 DAW(Reaper/Logic 등), MuseScore/Finale 파일 상호 호환은 미검증.

## 11. UI 언어 (i18n)

- 영어 문구 자체가 키이고 `src/i18n/ko.ts`가 한국어 번역. 사전에 없는 키는 영어로 표시되고 개발 모드에서 콘솔에 `[i18n] missing ko:` 경고가 남음 (`window.__i18nMissing`로 목록 확인).
- 자리표시자는 `{name}` 형식: `t('Saved {file}', { file })`. 문장 조립은 사전 안에서 하므로 한국어 어순을 자유롭게 바꿀 수 있음.
- 컴포넌트는 `useT()`(언어 변경 시 재렌더링), 스토어/서비스는 `t()`(호출 시점 언어). 상태 메시지는 만들어질 때 언어로 고정됨.
- `tools/ui.tsx`의 Section/Row/Segment/Progress는 넘겨받은 제목/라벨을 자동 번역하므로 호출부에서는 영어 키를 그대로 넘김.
- 이미 한글 등 비ASCII가 들어 있는 문자열(성부 이름, 번역된 메시지)은 번역하지 않고 그대로 통과.
- 웹 워커(`dsp/worker.ts`, `interop/exportWorker.ts`)와 그 의존 모듈(`dsp/melody|correct|level|math`, `harmony/generate|chords`, `interop/wav|zip`)은 i18n을 import하면 안 됨(document 접근으로 워커가 깨짐). 여기서 나오는 영어 메시지/진행 단계 이름은 화면에서 `t()`로 번역.
- 언어 설정은 localStorage `acs.lang`(프로젝트 파일과 무관). 기본값 `ko`.
- 새 프로젝트/추가 성부의 기본 이름은 현재 언어로 만들어짐(예: 소프라노). 이미 저장된 이름은 바뀌지 않음.
- 악보 가져오기 성부 추정: 영어 이름, 한글 이름(소프라노/메조/알토/테너/바리톤/베이스/퍼커션 등), 한두 글자 약칭(S, M/Mz, A, T, Bar, B)을 프리셋 음역으로 매핑.

## 12a. 팀 폴더 (곡 폴더 협업 저장소) 설계

**연동 방식**: Apps Script 웹앱 브리지 + 로컬 파일 폴백 (사용자 선택: A안, 2026-11-23). 팀에서 한 명이 `storage/bridgeScript.ts`의 스크립트를 script.google.com에 붙여 넣고 "웹 앱, 실행: 나, 액세스: 모든 사용자"로 배포한 뒤 `/exec` 주소를 대화상자의 "팀 연결"에 저장. 나머지 팀원은 Google 로그인 없이 초대 코드(`ACS1-` + base64url `{f: 폴더 id, b: 주소, k: 팀 키}`) 또는 초대 링크(`앱주소#team=초대코드`)만 붙여 넣음. Drive API + OAuth 방식은 넣지 않았음(다른 사람이 올린 파일을 읽으려면 제한 범위 `drive`가 필요해 Google 앱 심사 대상). `StorageAdapter` 인터페이스라 나중에 OAuth 어댑터를 추가해도 스토어/화면은 그대로.

**데이터 경계**: `VoiceTrack`, `VoiceRecording`, `Measure`, `NoteEvent`, `.acs.json` 저장 스키마, 번들 형식, 기존 스토어 구조는 바꾸지 않음. 새 코드는 `src/storage`와 `components/team`에 격리. 세션에는 공개 액션(`loadProject`, `putRecording`, `removeRecording`, `setMode`, `setActiveTrack`, `engine.record/play/halt`)만 사용. 재생·녹음 타이밍 루프(`audio/engine.ts`)는 수정하지 않음. 기존 파일 변경은 `HeaderBar.tsx`(버튼, 지연 로드, 시작 훅), `icons.tsx`(`CloudIcon` 추가), `i18n/ko.ts`(문구 추가)뿐.

**폴더 내용**: `acappella-folder.json`(매니페스트: 형식, 버전 1, `project` 파일 참조 + projectId/제목, `slots[trackId]` = 파일 참조(audio, video), 닉네임, 성부 이름, durationSec/startSongSec/latencyMs/offsetMs, `revision`, `updatedAt`), `project.acs.json`(일반 프로젝트 파일), `part_<trackId>_audio|video.<ext>`(원본 테이크 바이트). 성부는 trackId로 연결되므로 팀원은 폴더의 악보를 열어 같은 id를 씀.

**브리지 규약**: GET `?a=ping|manifest|file`, POST(text/plain JSON, 사전 요청 없는 단순 CORS) `project|part`. 응답 `{ok:true,...}` 또는 `{ok:false, code, message}`. 스크립트는 요청의 폴더만 다루고, 파일 읽기는 그 폴더 안 파일만 허용, 쓰기는 `LockService`로 직렬화(동시에 올리면 `busy`), 교체된 이전 파일은 소유자 휴지통으로 이동(복구 가능). 선택 `TEAM_KEY`를 정하면 키가 맞는 요청만 처리. 파일은 base64로 전송(요청 하나 32MB 제한: 넘으면 비디오를 빼고 소리만 올림, 소리만으로도 넘으면 `too_large`).

**동기화**: 연결/새로고침 시 매니페스트만 읽고, 이 브라우저가 마지막으로 적용한 `{revision, fileId, takeId}`와 다른 슬롯만 순서대로 내려받아 `putRecording`(이전 비디오 URL 해제는 기존 액션이 처리). 이 기기에서 녹음하고 아직 올리지 않은 테이크는 폴더 내용으로 덮어쓰지 않음("이 기기에 더 새 녹음 있음" 표시). 폴더를 바꾸면 이전 폴더에서 받은 테이크(아직 그대로인 것)는 `removeRecording`으로 즉시 해제. 연결 끊기는 테이크를 남기고, 같은 폴더에 다시 연결하면 적용 기록을 되살려 다시 받지 않음. 대화상자가 열려 있고 재생 중이 아닐 때 30초마다 새로고침. 곡(ScoreProject.id)별 연결, 내 성부, 닉네임, 연결 주소/팀 키는 localStorage `acs.teamFolder.v1`(프로젝트 파일과 무관). 시작 시 이 곡이 연결돼 있으면 `storage/autostart.ts`가 폴더 코드를 지연 로드해 조용히 동기화.

**악보 상태**: 폴더가 비어 있으면 "이 곡을 폴더에 넣기"(첫 올리기 때도 자동). 폴더의 projectId가 지금 곡과 다르면 "폴더의 악보 열기"(`loadProject`, Ctrl+Z 가능)를 해야 슬롯을 받음. 다른 곡을 열면 연결을 내려놓고 그 곡에 저장된 폴더로 다시 연결.

**3단계 화면**: 1) 닉네임 + 내 성부, 2) 녹음(1마디 예비 박, 다른 성부는 테이크 또는 가이드 음, 녹음 성부는 무음, Solo 모드면 All로 바꿈, 1마디부터), 전체 듣기, 정지, 3) 올리기 / 올려서 교체(누구의 녹음을 교체하는지 표시). 진행률은 XHR upload/download progress(브리지 응답에 길이가 없으면 슬롯 크기로 추정). 오류는 코드별 쉬운 안내 + 확인할 것 목록, 네트워크/바쁨은 "다시 시도", 성부별 실패는 그 줄의 "다시 시도".

**로컬 폴백**: "내 모음을 파일로 저장" = 기존 번들 내보내기. "팀원 파일 추가" = 번들을 읽기 전용 폴더로 열어 성부별로 합침(trackId가 없으면 성부 이름으로 맞춤, 내 테이크가 더 최근이면 유지, 맞는 성부가 없는 녹음 수 표시). 기존 "번들 열기"(전체 교체)와 별개.

**검증 기록** (5174 포트 별도 미리보기, 가짜 브리지로 XHR 대체, 사용자 악보 미사용): 링크 형식 10종 파싱(폴더 링크 3종, 키, 파일/문서 링크 거부, 잘못된 텍스트, 연결 주소, 초대 코드, 초대 링크). 주소 없이 폴더 링크 -> 안내 후 주소 저장 시 자동 연결. 빈 폴더 -> 첫 올리기에서 악보 + 성부 업로드(진행률 0/25/50/75%), 매니페스트 revision 1. 다른 기기 업로드 후 새로고침 -> 바뀐 성부 파일만 요청, 변경 없으면 매니페스트만. 다른 기기가 교체 -> 교체 반영, 이전 비디오 URL `revokeObjectURL` 확인. 올리지 않은 내 테이크 보존. 다운로드/업로드 네트워크 실패 -> 다시 시도로 성공. 없는 폴더(`not_found`), 쓰기 금지(`no_access`), HTML 응답(`bad_bridge`, 새로고침 후 자동 재연결에서 확인) 안내. 33MB 비디오 -> 소리만 올림. 다른 곡 폴더 -> "폴더의 악보 열기" 안내, 이전 폴더 테이크 해제. 연결 끊고 같은 폴더 재연결 -> 다시 받지 않음. 번들 파일로 성부별 합치기. 콘솔 오류 없음, i18n 누락 없음.

## 12. 알려진 제한 / 다음 작업 후보

1. 자동 저장은 한 개 프로젝트만 보관(마지막 작업). 여러 프로젝트 목록은 미지원. 실행 취소 기록은 새로고침 시 사라짐.
2. 빔은 박 단위 자동 묶음(`Beam.getDefaultBeamGroups`: 4/4는 4분, 6/8은 점4분)이며 쉼표에서 끊김. 가사 음절 단위로 빔을 끊는 전통 성악 표기, 수동 빔 편집, 마디를 넘는 빔은 미지원.
3. 마디 경계 붙임줄: 같은 줄 안에서는 두 열이 각자 반쪽을 그리되 마디선에서 같은 높이/방향으로 만나 한 곡선으로 보임(`renderColumn.ts` `drawTieHalf`, 방향은 음 위치로 결정: 가운데 줄 이상이면 위). 줄이 바뀌는 곳은 표준 표기대로 양쪽 열린 붙임줄. 다음 마디 첫 이벤트가 음표가 아니면 그리지 않음.
4. 슬러(slur), 셋잇단음표, 화음(한 성부 내 다중 음), 조표 단조 표기, 마디 중간 박자/조 변경 미지원.
5. 가사 입력창 안에서 `Ctrl+S`를 누르면 브라우저 저장 대화상자가 열림(입력창이 키 이벤트를 소비).
6. 녹음 테이크와 믹서 설정은 새로고침 시 사라짐(런타임 전용). 프로젝트 파일에 포함하려면 저장 형식 확장 필요(사전 승인 대상).
7. 성부 삭제를 실행 취소해도 삭제 시 해제된 테이크는 복원되지 않음.
8. Chrome에서 입력이 없는 노드의 `AudioParam.value` 읽기 값이 갱신되지 않을 수 있음. 게인 검증은 실제 출력이나 예약된 음표 수로 확인할 것.
9. MP3 멜로디는 "초안". 음 나누기(`dsp/melody.ts` `segmentNotes`)는 2단계: 음높이가 움직이거나 다시 발음(re-attack)되는 곳마다 잘게 자른 뒤, 비브라토를 한 주기(약 0.19초) 평균으로 지운 중심 음높이가 0.6반음 미만으로 같은 조각끼리 다시 합침(다시 발음된 곳에서는 합치지 않음). 두 음 사이를 지나가는 0.1초 미만 조각(미끄러짐)은 가까운 음에 붙임. 스펙트럼은 2배 zero-padding + 배음 크기 선형 보간 + 후보 꼭짓점 포물선 보간으로 읽음(낮은 음/배음 적은 음의 반음 오차 개선). 다시 발음 판정은 성분 세기가 평소의 62% 아래로 떨어졌다 회복될 때. 합성 시험(`비브라토 0.4~1반음, 미끄러짐, 반복음, +35센트 음정, 반주, 8분/16분 음표 진행, 꾸밈음`)에서 여분 음 39 -> 2개, 음높이 오류 2 -> 0개. 남은 한계: 1반음 넘는 비브라토가 다음 음으로 미끄러질 때 짧은 경유 음이 남을 수 있고, 노래가 끝난 뒤 반주만 남으면 반주 음을 멜로디로 잡음. "보컬 강조" 선택(기본 꺼짐, 스테레오 파일만): 워커 멜로디 작업에 오른쪽 채널(`right`)을 함께 보내면 `dsp/vocal.ts`가 선택 구간을 약 11kHz로 줄인 뒤 주파수 칸마다 좌우가 같은(가운데) 성분만 남기고(유사도^4), 가장 낮은 성부 음 아래를 잘라낸 다음 추출함. 업로드 없음. 합성 스테레오 시험(좌우로 패닝된 큰 반주 + 가운데 베이스)에서 음높이 오류 7/9 -> 0/9, 2/7 -> 0/7, 반주 없는 곡은 그대로. 실제 음원으로는 아직 시험 안 함. 가운데에 있는 킥/스네어/베이스/코러스는 남고, 리버브가 큰 보컬은 약해질 수 있음. AI 음원 분리는 아직 없음. 기존 한계: 보컬보다 큰 리드 악기, 강한 화음 반주, 빠른 멜리스마에서는 옥타브/음 오류가 생길 수 있음. 마디 1의 시작은 첫 음 직전 비트이며 실제 강박 검출은 하지 않음(시작 마디로 조정). 박자표 분모가 8인 곡은 검출 박을 4분음표로 간주.
10. 자동 화음은 다이어토닉 + V7 범위에서만 코드를 추천(차용화음/전조는 직접 입력). Skip된 성부의 기존 음표는 보이싱 계산에 반영되지 않음.
11. 음정 보정은 노트 단위 상수 이동(오토튠식 프레임 단위 보정 아님)이며 단선율 테이크 전제. 보정본은 모노로 렌더링됨. 긴 테이크(수 분)는 렌더링에 수 초 걸림(워커에서 실행, 진행률 표시).
12. 코드 입력, 보정 설정, 음량 측정값은 새로고침 시 사라짐(`.acs.json` 대상 아님). 보정/음량 설정과 테이크는 프로젝트 번들로 보관 가능.
13. 빌드 청크: vexflow 약 990KB, tone 약 245KB, 앱 약 275KB, ExportDialog 약 35KB(지연 로드), DSP 워커 약 21KB, 내보내기 워커 약 1KB. 필요 시 `vexflow/core` + 단일 폰트 엔트리로 축소 검토.
14. 개발 모드에서는 디버깅용으로 `window.__editor`, `window.__mixer`, `window.__engine`, `window.__tools`가 노출됨 (프로덕션 빌드 제외).
15. 내보내기/가져오기: 첫 템포/박자/조만 사용(중간 변경 무시, 경고 표시). 성부 내 화음/다중 voice는 최상단 선율 또는 첫 voice만. 셋잇단음표 등은 12틱 그리드로 근사. 스템은 모노, 마디 1 이전 소리는 잘림.
16. ZIP64 미지원(아카이브 4GB 한도). ZIP은 메모리에서 조립되므로 매우 긴 비디오 테이크가 많으면 메모리 사용이 큼.
17. 번들에는 사용자 SoundFont 파일이 포함되지 않음(가이드 음원은 받은 쪽 설정 사용). 번들을 불러온 뒤 Ctrl+Z는 악보만 되돌리고 테이크/설정은 되돌리지 않음.
18. 브라우저가 녹음한 형식(WebM/Opus 등)을 다른 브라우저(Safari 등)가 디코딩하지 못하면 그 테이크는 번들에 들어 있어도 재생/스템 생성이 실패할 수 있음.
19. 언어를 바꿔도 이미 표시된 상태 메시지, 기존 성부 이름, 내보낸 README 언어는 바뀌지 않음. 워커/스토어 밖에서 새로 추가하는 문구는 `ko.ts`에 함께 추가할 것.
20. 가져온 악보의 성부는 프리셋 권장 음역을 쓰므로 편곡자가 의도한 음역 밖 음표가 경고로 표시될 수 있음(성부 패널에서 음역 조정 또는 끄기).
21. 드럼 표기(`lib/drums.ts`): 타악기 보표에서 음높이는 보표 위치. F4 킥, A4 플로어 탐, C5 스네어, D5/E5 탐, F5 라이드, G5 하이햇, A5 크래시(F5 이상은 X 음표, 조표/임시표 없음). MIDI 가져오기에서 10번 채널은 GM 드럼 번호를 이 위치로 바꾸고, 이름이 Staff/Track/Channel 같은 일반 이름이면 "Drums"(드럼)로 바꿈. 내보내기는 위치를 GM 번호(36/43/38/47/48/51/42/49)로 되돌림. 보컬 퍼커션 가이드 음도 같은 규칙(킥/스네어/탐/하이햇).
22. 한 성부는 한 번에 한 음이라 동시에 치는 드럼은 스네어 > 킥 > 탐 > 심벌 순으로 하나만 남김(크래시+킥이면 킥만). 경고 메시지 표시.
23. 붙임줄은 같은 높이 음끼리만 이음(드래그 후 T). 높이가 다른 음은 슬러(S)로 묶음.
24. 일시정지 후 이어서 재생하면 멈춘 순간 울리고 있던 긴 음은 다시 울리지 않고 다음 음부터 나옴.
25. 슬러: 저장 형식은 `slurStart`/`slurEnd` 표시(선택 항목이라 스키마 버전 1 유지, 예전 앱은 슬러만 무시). 시작 표시부터 다음 끝 표시까지가 한 슬러이며 겹치는(중첩) 슬러는 지원하지 않음. 그리기는 `ScoreView.slurPiecesFor`가 슬러마다 방향(음표 평균 위치가 가운데 줄 이상이면 위)과 바깥 높이(가장 바깥 음 +- 3칸)를 정하고, 마디별 조각을 `renderColumn.drawSlurPiece`가 그림. 마디선에서는 같은 높이로 평평하게 만나 한 곡선처럼 보이고, 줄이 바뀌면 줄 끝/줄 처음까지 이어 그림. 재생 소리와 MIDI에는 영향 없음. MusicXML은 `<slur>` 내보내기/가져오기(가져올 때 붙임줄로 묶인 음의 중간에 걸린 슬러 표시는 묶음의 첫 조각(시작) / 마지막 조각(끝)으로 옮겨짐). 합창 그리드는 영상 보기 화면이라 악보를 바꾸지 않음. 편곡 도구(MP3 멜로디 쓰기, 자동 화음 쓰기)가 마디를 새 음표로 다시 쓰면 `arrange/scoreIO.applyTrackWrites`가 그 마디에 끝이 있는 슬러를 위치 기준으로 다시 걸음: 원래 끝 음이 시작하던 박 위치에서 울리는 새 음표(없으면 슬러 범위 안의 가장 가까운 음표)로 옮김. 걸 음표가 없거나 시작/끝 순서가 뒤집히면 그 슬러는 바깥쪽 표시까지 함께 지움.
26. 2성부/3성부(멜로디 + 화음 1~2성부, `harmony/generate.ts`의 `small`): 루트만 부르는 베이스 역할 없음. 멜로디와 3도/6도 -1.2, 같은 음 +3, 옥타브 +1.5, 5도 +0.8, 4도 +0.6, 2도/7도 +3(7화음 구성음끼리는 +1), 화음 성부끼리는 그 0.7배. 화음에 없는 멜로디 경과음 아래에서는 3도/6도 음계음 허용(+0.4, 그 밖의 비화성음 +4). 화음 구성음 누락 비용은 2성부 0.3배, 3성부 0.6배. 모든 성부 간격 한 옥타브 이내 선호, 멜로디 위로 올라가면 +6. 마지막 멜로디 음이 1박 이상이면 그 아래 화음은 가장 낮은 음이 근음(+5). 4성부 이상은 예전 규칙 그대로(시험 결과 동일). 합성 시험: 3도/6도 비율 29~71% -> 61~82%, 병행 5도/8도 0, 3성부 완전 3화음 25/26, 14/17, 13/17. 화음 화면의 "성부 수"(직접 선택/2성부/3성부/4성부)는 `arrange/ensemble.ts`로 멜로디 음역 중심 아래 가까운 성부부터 체크(4성부의 마지막은 가장 낮은 성부)하고, 성부가 모자라면 "추가" 버튼이 프리셋 성부를 만듦(소프라노 멜로디 2성부=알토, 3성부=소프라노2+알토, 4성부=알토+테너+베이스). 체크 상자를 직접 바꾸면 "직접 선택"으로 돌아감. 추가 버튼은 브라우저에서 아직 눌러 보지 않음(사용자 악보에 성부가 생기므로).
27. 시험 주의: 워커 쪽 모듈(`harmony/generate.ts`, `dsp/*`)을 고치면 Vite가 페이지를 전체 새로고침해 실행 취소 기록이 사라짐(악보는 자동 저장본으로 돌아옴). 브라우저에서 악보에 쓰는 시험은 되돌리기를 끝낸 뒤 코드를 고칠 것.
28. 성부별 가이드 악기(2026-11-25, 승인 후 `VoiceTrack.instrument?: number` 추가, 스키마 버전 1 유지): 값은 General MIDI 프로그램 번호 0~127, 없으면 "자동"(소프라노 플루트 73, 소프라노2 오보에 68, 리드 알토 색소폰 65, 알토 클라리넷 71, 테너 호른 60, 바리톤 첼로 42, 바리톤2 트롬본 57, 베이스 바순 70, 그 밖 합창 52). `lib/persistence.ts`가 읽고 0~127로 고침(예전 파일은 모두 자동, 예전 앱은 이 값을 무시하고 다시 저장하면 사라짐). 사이드바 활성 성부의 "소리" 줄과 가이드 음원 패널의 "모든 성부"에서 고름(실행 취소 가능, 타악기 성부 제외). 사운드폰트를 불러오면 성부마다 bank 0(없으면 드럼 아닌 bank)의 같은 프로그램 프리셋을 쓰고, 없으면 패널에서 고른 프리셋(대체 소리)을 쓰며 화면에 안내. 쓰는 프리셋의 샘플은 음역 +-12반음만 미리 디코딩. 사운드폰트 없이도 내장 신스가 악기 계열(건반/현/금관/목관/클라리넷/플루트/신스)별로 배음과 엔벨로프를 바꿈. MIDI 내보내기는 성부별 프로그램 체인지(예전엔 모두 52), 가져오기는 채널별 첫 프로그램 체인지를 성부 악기로 넣음(없으면 자동). MusicXML은 `score-instrument`/`midi-instrument`(midi-program은 1부터)로 내보내고 가져옴. 번들과 팀 폴더는 project.json에 그대로 포함. 시험: 저장/불러오기, MIDI/MusicXML 왕복, 화면 선택과 실행 취소, 합성 3프리셋 SF2로 프리셋 배정과 대체 안내 확인. 실제 GM 사운드폰트 파일로는 아직 시험 안 함.
29. 기본 사운드폰트(2026-11-25): `public/soundfonts/GeneralUser-GS.sf2`(GeneralUser GS v2.0.3, 32,319,396바이트, 제작자 S. Christian Collins, 공식 GitHub mrbumpy409/GeneralUser-GS에서 받음)와 라이선스 사본 `GeneralUser-GS-LICENSE.txt`. 라이선스는 소프트웨어 포함/수정/재배포 허용, 출처 표기 의무 없음, 다운로드 파일 직접 링크 금지(자체 사본 제공은 허용), 일부 샘플 출처 불명 주의. 배포 결과물이 약 31MB 커짐. 시작 1.5초 뒤 `engine.autoLoadGuide()`가 백그라운드로 불러오고(브라우저 Cache Storage `accacord-soundfonts-v1`에 보관), 그 전에는 내장 신스. 가이드 음원 패널: "기본 악기 소리" 버튼, "신스"를 고르면 그 브라우저는 다음부터 자동으로 불러오지 않음(localStorage `accacord.guideSound`). 실제 소리 시험(오프라인 렌더링): 11개 악기 음높이 +-8센트 이내(Concert Choir는 녹음 자체의 비브라토/합창 퍼짐으로 구간마다 +-50센트 흔들림). 고친 버그: hold 생성자 0(=1초)인 프리셋(Clarinet 등)은 음이 끝난 뒤 decay 예약이 release를 덮어써 계속 울렸음 -> hold가 음 길이보다 길면 decay를 예약하지 않음(`soundfont.ts`). 음량 맞춤: GM 뱅크는 악기마다 음량 차가 큼(플루트 -23dB, 호른 -36dB, 합창 -40dB). 사운드폰트를 준비할 때 성부별 프리셋을 음역 중심음으로 0.8초 오프라인 렌더링해 음량을 재고(`SoundFontPlayer.measureLevel`, 4~10ms), `SoundFontVoice`가 첫 음에서 목표 0.06 RMS로 +-12dB 안에서 보정 -> 자동 5성부 음량 차 12.6dB -> 3.6dB. 실제 재생에서 테너(호른) +12dB, 알토 +4.4dB 확인.
28. 팀 폴더는 실제 Google Apps Script/Drive로는 아직 시험하지 않음(가짜 브리지로만 검증). 실제 배포 후 확인할 것: 리디렉션(script.googleusercontent.com) 뒤 CORS 응답, 큰 파일 base64 응답 시간, Drive 오류 문구가 `not_found`/`no_access`로 분류되는지, 권한 허용 화면 문구.
29. 브리지는 배포한 사람의 Drive 권한으로 동작하므로 초대(주소)를 가진 사람은 그 사람에게 공유된 폴더에 쓸 수 있음. 팀 키(`TEAM_KEY`)로 제한 가능하지만 초대 코드 안에 들어가므로 비밀번호 수준의 보호는 아님. 실제 마이크로 녹음 -> 올리기 흐름은 브라우저 시험에서 마이크 대신 합성 테이크를 사용함.
30. 요청 하나 32MB 제한(Apps Script 약 50MB, base64 증가분). 긴 비디오 테이크는 소리만 올라감. 청크 업로드 미지원. 전송 중 취소 버튼 없음(폴더 전환/연결 끊기 시 읽기만 중단).
31. 성부 슬롯은 trackId 기준이라 폴더의 악보를 연 기기끼리만 맞음. 내가 성부를 추가하면 그 성부를 올릴 때 폴더 악보는 자동으로 갱신되지 않음(폴더가 비어 있을 때만 자동으로 넣음). 폴더 악보 다시 올리기/새 버전 받기 버튼은 없음. 슬롯 삭제 기능 없음.
32. "폴더의 악보 열기"는 브라우저에서 누르지 않음(사용자 악보 보호). 로직은 `loadProject` 후 슬롯 동기화.
33. 매니페스트를 읽는 동안 다른 사람이 올리면 다음 새로고침(30초 또는 버튼)에 반영됨. 실시간 알림 없음.
34. 기악합주(오케스트라) 모드(2026-11-25, 승인 후 `ScoreProject.mode?`, `arranger?`, `VoicePreset` 악기 14종, `ClefType` `alto`/`bass_8vb` 추가, 스키마 1 그대로): 새 프로젝트 대화상자에서 아카펠라 또는 기악합주(현악 합주, 현악 4중주, 목관 5중주, 금관 5중주, 실내 관현악, 2관 편성) 선택. 헤더의 모드 선택으로 기존 곡도 전환(데이터는 그대로, 용어/파트 목록/인쇄 배치만 바뀜). 악기 프리셋(`lib/factory.ts` `VOICE_PRESETS`): 음역은 실음 기준 실용 음역, 음자리표(비올라 가온음, 콘트라베이스 `bass_8vb`), 자동 가이드 소리(GM 번호, `lib/instruments.ts`). 파트를 더하면 총보 순서(목관, 금관, 타악, 현악, `ORCHESTRA_ORDER`)대로 끼워 넣음. 기악합주 모드에서는 입력 도구줄의 가사 버튼을 숨김(L 키는 그대로). MusicXML/MIDI 가져오기는 악기 이름(영어/한국어/약어)을 프리셋으로 읽고, 파트 대부분이 악기면 기악합주 모드로 엶. MusicXML 내보내기/가져오기에서 가온음자리표와 F 8vb 처리. 제한: 실음(C) 악보만 지원. 클라리넷/호른/트럼펫의 이조 악보(적힌 음)는 아직 없음(파트별 이조 값과 조표 이조가 필요해 핵심 타입을 다시 바꿔야 함). 피아노 2단 보표, 타악기 세트 없음.
35. 악보 인쇄/PDF(2026-11-25): 내보내기 대화상자 "악보 인쇄 (PDF)" -> 브라우저 인쇄 창에서 "PDF로 저장". 새 라이브러리 없음(한글 글꼴을 PDF에 넣을 필요가 없도록 브라우저 인쇄 사용). `@page { size: A4; margin: 0 }`이고 각 쪽이 15mm 안쪽 여백을 직접 가지므로 브라우저 머리글/바닥글이 붙지 않음. 첫 쪽에만 제목(가운데), 작곡(왼쪽), 편곡(오른쪽), 템포(첫 보표 위). 첫 시스템에만 파트 이름(기악합주는 다음부터 약어 Fl., Vln. I 등), 둘째 시스템부터 시작 마디 번호를 상자에, 2쪽부터 오른쪽 위에 쪽 번호. 합창은 전체 괄호와 보표별 세로줄, 기악합주는 악기군별 괄호와 악기군을 관통하는 세로줄. 마디 폭: VexFlow 최소 폭(덜 비례적인 간격 `softmaxFactor: 4`)에서 시작해 같은 보표의 가사 음절끼리 5단위 이상 떨어질 때까지 넓힘(가사 폭은 pt 기준으로 측정, VexFlow `setFont`의 숫자 크기는 pt). 보표 사이 간격은 그 시스템의 가장 낮은 음/기둥/이음줄과 가사 줄, 다음 보표의 가장 높은 음으로 정함. 시스템이 한 쪽에 안 들어가면 배율을 0.75에서 0.42까지 줄임(2관 편성 20파트는 0.47, 한 쪽에 한 시스템). 쪽마다 시스템을 고르게 벌림(간격당 최대 48px). 시험(헤드리스 Edge `--print-to-pdf`): 합창 5성부 40마디 -> A4 7쪽, 2관 편성 40마디 -> 10쪽, 배치 계산 쪽 수와 PDF 쪽 수 일치(넘침 없음), 가사 겹침 없음. 가사 붙임표(-)와 멜리스마 연장선은 아직 그리지 않음.
36. 사물놀이 모드(2026-11-27, 승인 후 `ProjectMode` `'samulnori'`, `VoicePreset` `kkwaenggwari`/`jing`/`janggu`/`buk`, `NoteEvent.grace?`/`shade?`/`accent?`, `Measure.marks?`, `ScoreProject.sections?` 추가, 모두 선택 항목이라 스키마 1 그대로): 새 프로젝트 대화상자의 세 번째 선택. 오선 대신 교재식 칸 악보: 한 줄 = 한 장단(마디), 박은 실선 상자, 분박은 점선 칸, 줄 끝 짧은 마침 칸. 한 칸 = 8분음표라 3분박은 x/8(12/8 = 3분박 4박), 2분박은 x/4. 장단 틀 7가지(`SAMUL_FRAMES`), 헤더에서 박 템포(상자 하나 기준, 내부 템포는 4분음표)와 장단 틀을 바꿈. 타법은 드럼처럼 음높이 코드로 저장(`samulnori/strokes.ts`, 60-67 꽹과리, 70 징, 72-80 장구, 84-87 북). 사물놀이 마디는 늘 칸마다 8분음표 하나 또는 16분음표 둘로 채워 둠(`grid.ts` `readRow`가 다른 길이를 칸에 맞춤). 입력: 칸 클릭(타법 고르기 창, 같은 칸 다시 누르면 닫힘), 숫자 1-9 = 그 악기의 타법(도구줄 순서, 꽹과리 갱1 갠2 갯3 개4 작은개5 듭6 웃7 지8; 숫자패드도 됨), Shift+숫자 = 앞 꾸밈음, 0 빈 칸, / 반 칸 모드, 위/아래 화살표 ▲▼, - 음영, Alt+위/아래(또는 PageUp/PageDown) = 악기, Ctrl+좌우 = 줄. 표기: 푸터의 구음/부호 전환(화면과 인쇄, 브라우저에 기억). 가사(구호): L 키, 도구줄이나 고르기 창의 가사 버튼으로 커서 칸 밑 입력 칸을 엶(Space/Tab 다음 칸, Shift+Tab 앞 칸, Enter 마침, Esc 취소, 여러 낱말 붙여넣기는 칸마다 하나씩). 칸의 `NoteEvent.lyric`(반 칸이면 앞 반 칸)에 저장, 타법을 바꿔도 가사는 칸에 남음. 빈 칸 밑 가사를 위해 2026-11-27 승인 후 `persistence.ts`가 쉼표의 lyric도 읽음(스키마 1 그대로). 가사가 있는 악기 줄만 화면/인쇄에서 가사 줄만큼 높아짐. ▲▼와 꾸밈음은 커서 칸의 타법, 없으면 방금 친 타법에 붙음. 도구줄에서 대/중/소 배지(커서 칸 위), 줄 반복 ×N, 줄 끝 메모, 가락 시작(제목, 템포 표기, 표시와 × 반 ◁ ▷ ↗ ↘ 버튼, 박 묶음 예: 3 3 2 2 2). 배치: 악기별(교재처럼 가락마다 악기별로 모아 쓰고 이어지는 줄을 0/1/2단 들여씀) 또는 장단별(줄마다 네 악기를 위아래로). 편집 화면과 인쇄가 같은 그리기 코드. 인쇄: 가락 머리와 악기 이름은 다음 줄과 함께 넘기고, 장단별에서는 한 장단의 악기 줄들을 한 쪽에 둠. 재생: 내장 합성 소리(`audio/samulVoice.ts`), 세기 = 타법 x 배지(대 1, 중 0.8, 소 0.6, 다음 배지까지 유지) x ▲1.2/▼0.8, 꾸밈음은 45ms 앞. MIDI 내보내기는 10번 채널 GM 드럼 번호(덩은 64+37 두 음), 웃(막음)은 소리 없음. 사물놀이 모드에서는 파트 집중/합창 그리드 탭, 편곡 도구, 오선 입력 도구줄, MusicXML 내보내기를 숨기거나 막음. 모드 전환은 막음(사물놀이는 새 프로젝트로만; 음높이 데이터의 뜻이 달라서). 제한(2단계): 한 프로젝트의 장단 길이는 하나(줄마다 길이가 다른 길군악은 재생/녹음/MIDI 시간 계산을 바꿔야 함), ×N 반복은 표시만(재생은 한 번), 구호(글자 줄) 없음, MusicXML/MIDI 가져오기는 사물놀이로 읽지 않음, 교재 가락을 예제로 넣지 않음. 시험: 편집 화면 키 입력(반 칸, 꾸밈음, ▲, 음영, 배지, 반복, 가락) 데이터 확인, 저장/읽기 왕복 동일, MIDI 드럼 노트 생성, 재생 오류 없음, 헤드리스 Edge 인쇄 두 배치 각 A4 3쪽(git 제외 `_print-test/samul.html`). 소리는 귀로 확인하지 않음.
37. 사물놀이 장단 이름(2026-11-27, `SamulSection.jangdan?` 선택 항목 추가, 스키마 1 그대로): 도구줄 '가락·장단 시작'을 켜면 첫 칸에 장단 이름 입력(휘모리, 자진모리, 동살풀이, 별달거리, 굿거리 등 제안 목록 + 자유 입력). 가락 머리 맨 앞에 테두리 상자로 굵게 적고, 그 뒤에 <가락 이름>, 템포 상자는 글자 뒤로 밀려 겹치지 않음. 장단이 바뀌는 줄마다 그 줄에서 가락을 시작하고 장단 이름을 적으면 됨. 편집 화면과 인쇄가 같은 `sectionSvg`를 씀. 표시 전용(재생 템포/박자는 바뀌지 않음). 시험: 1줄 휘모리 + 3줄 자진모리 표시, 새로고침 후 유지.
38. 셈여림(이전 세션 작업, 2026-11-27, 문서 보충): `Measure.dyn?`(단계 ppp~fff, 크레셴도/디미누엔도), `NoteEvent.stress?`(악센트, sf, sfz, fp), 모두 선택 항목이라 스키마 1 그대로. 입력 도구줄의 셈여림/기타 기호 메뉴(`DynamicsMenu.tsx`). 재생 음량은 mf 기준 dB 곡선(`lib/dynamics.ts`), MIDI는 세기로. 합창은 보표 위, 기악합주는 보표 아래에 그림(편집 화면과 인쇄 공용 `drawDynamics.ts`). 브라우저 시험 기록은 이전 세션에 남지 않았음.
39. 도돌이표와 이동 기호(2026-11-27, `ScoreProject.repeats?: Record<마디 번호, BarRepeat>` 선택 항목, 스키마 1 그대로, 사물놀이 제외): 입력 도구줄 Repeats 메뉴(`RepeatMenu.tsx`)에서 |:, :|(×N), 1·2번 괄호, 세뇨, 코다, Fine, To Coda, D.C./D.S. 재생은 `lib/repeats.ts` `playOrder` -> `audio/unroll.ts`로 펼침(D.C./D.S. 뒤에는 단순 반복 무시, 괄호는 마지막 번호, Fine에서 끝, To Coda는 코다로). 그리기(`drawRepeats.ts`, 편집 화면과 인쇄 공용): 세로줄은 VexFlow `REPEAT_BEGIN`/`REPEAT_END`(다음 마디가 |:이면 앞 마디 끝 세로줄을 지워 겹치지 않게, 여러 보표의 |: 위치는 `Stave.formatBegModifiers`로 맞춤), 첫 보표 위 표시 띠에 괄호(시작 갈고리, 다음 괄호가 이어지면 닫는 갈고리, 마지막 괄호는 열림), 세뇨/코다(마디 처음), 마디 끝 오른쪽 정렬 글자(Fine, To Coda + 코다 기호, D.S. al Coda / al Fine, :| 위 ×N). 편집 화면은 이를 위해 `COLUMN_TOP_PAD`를 16 -> 30으로 늘림(표시가 없어도 같은 높이). 인쇄는 표시가 있는 시스템만 첫 보표 위에 22단위를 더 두고, 악보 첫 마디의 세뇨/코다는 템포 표시 뒤로 비킴. 마디 끝 글자 폭만큼 마디를 넓힘(`repeatExtraWidth`). 시험(5174 미리보기, 시험 후 표시 지움): 8마디에 세뇨, |:, 1·2번 괄호, To Coda, Fine, ×3, 코다, D.S. al Coda를 넣어 편집 화면과 인쇄 배치(페이지에 직접 그려 확인) 모두 겹침 없음, 콘솔 오류 없음. 실제 PDF 인쇄, 기악합주 악기군 세로줄과 |:가 만나는 모양은 확인하지 않음. MusicXML 내보내기에는 도돌이표 기호를 넣지 않음. MIDI 내보내기는 재생과 같은 순서로 펼쳐서 씀(`interop/midi.ts` `playSlots`: 마디마다 재생 위치로 옮긴 복사본, 붙임줄로 마디선을 넘는 음은 재생 순서가 적힌 순서와 어긋나는 곳에서 자름, 세기와 가사는 적힌 위치 기준). 그래서 반복이 있는 곡의 MIDI를 다시 가져오면 펼친 악보가 됨(도돌이표 기호 없음). 고친 버그(`playOrder`): 1번 괄호의 :|에서 되돌아간 뒤 두 번째 지나갈 때 '괄호 구간 안' 상태가 남아 있어 돌아간 마디에서 새 구간이 시작된 것으로 처리 -> 1번 괄호를 다시 연주하던 것을 되돌아갈 때 상태를 지우도록 고침(앱 재생에도 적용). 시험: 괄호/단순 반복/×3/1·2·3번 괄호/두 구간/D.S. al Coda 재생 순서, 괄호+Fine+D.C. 곡의 MIDI 왕복 음 목록이 예상과 동일, 반복 마디선을 넘는 붙임줄 음이 첫 번째는 잘리고 두 번째는 이어짐.
40. 화음 검사(이전 세션 작업, 문서 보충): 편곡 도구 패널의 검사 탭(`CheckTool.tsx`, `harmony/check.ts`). 병행 5도/8도(동음 포함), 해결되지 않은 불협화음(경과음/보조음/계류음/전타음 등은 제외), 이웃 성부 교차를 찾고 새 문제를 만들지 않는 가장 작은 음 이동을 제안. 불협화음 수정은 묻고 고침. 브라우저 시험 기록은 이전 세션에 남지 않았음.
41. 앱 이름과 데스크톱 설치(2026-11-27): 화면에 보이는 이름을 School Score Studio(약칭 SSS)로 바꿈(탭 제목, 헤더 아이콘, 오류 문구, MusicXML `software`, 스템 README, 브리지 스크립트 주석, README, package 이름 `school-score-studio`). 호환을 위해 저장 형식 이름(`acappella-studio-project`/`-bundle`/`-folder`/`-bridge`), localStorage 키(`acs.*`, `accacord.*`), 캐시 이름은 그대로 둠(바꾸면 예전 파일/자동 저장본/팀 폴더를 못 읽음). GitHub 저장소 이름도 그대로. 아이콘: 사용자가 준 이미지에서 둥근 사각형만 잘라(흰 배경, 그림자, 오른쪽 아래 반짝이 표시 제외) `public/icons/`(16/32/48/192/512 둥근 투명 배경, maskable 192/512와 apple-touch-icon은 모서리 없이 꽉 채움), `public/favicon.ico`. 설치 방식은 사용자 선택으로 웹앱 설치(PWA)를 먼저, 앱이 완성되면 설치 파일(.exe, Electron 등)을 따로 만들기로 함. `public/manifest.webmanifest`(standalone, 색 #0F172A, `file_handlers`로 .acs.json/MIDI/MusicXML 열기), `src/pwa.ts`(배포 빌드에서만 `sw.js` 등록; 설치 앱으로 연 파일은 `launchQueue` -> `fileActions.openFile`), `vite.config.ts`의 `serviceWorker` 플러그인이 빌드 때 `dist/sw.js`를 만듦(빌드 파일 전부 + `PUBLIC_FILES` 미리 저장, 페이지는 네트워크 우선/오프라인이면 저장본, 해시 파일은 캐시 우선, 사운드폰트는 엔진 자체 캐시라 제외). public에 파일을 더하면 `PUBLIC_FILES`에도 넣을 것. 개발 서버에서는 서비스 워커를 쓰지 않음. `.claude/launch.json`에 `preview`(4173) 추가. 시험: 빌드 통과, 생성된 sw.js 문법 검사, 개발 서버에서 manifest 읽기와 아이콘 4종 크기, favicon, 헤더 아이콘, 탭 제목 확인. 다른 대화의 서버가 한도를 채워 배포 빌드 미리보기를 띄우지 못해서 실제 설치 버튼, 오프라인 열기, 파일 연결은 아직 확인 못 함. 학생들이 설치하려면 https 배포(예: GitHub Pages, 하위 경로면 `base` 설정 필요)가 필요함.
