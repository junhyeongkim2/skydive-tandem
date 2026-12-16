# X 스레드 (한국어) — 초안, 게시 안 함

**1/** (첨부: 폰 퍼징 영상 20–30초)
Claude Code랑 이번 주 나온 OpenAI Skydive를 한 팀으로 묶었습니다.

Claude Code가 두뇌, Skydive가 손.

제 iOS 앱을 알아서 퍼징하고, 버그 {N}개 찾아서 고치고, 다 통과할 때까지 다시 테스트했어요. 저는 마우스 한 번도 안 만졌습니다 🪂

**2/**
Skydive는 진짜 Mac 화면을 조작합니다. 분당 최대 300클릭.
근데 채팅 패널이라 API가 없어요. 코딩 에이전트가 못 씁니다.

반대로 코딩 에이전트는 코드랑 로그는 읽는데 시뮬레이터는 못 누르죠.

그래서 둘을 이었습니다.

**3/**
루프는 이렇습니다:
🧠 Claude Code가 앱 빌드하고 공격 계획
🖐 Skydive가 화면에서 실행 ("이름 칸에 이모지 300자 붙여넣고 가입 두 번 탭")
📸 Claude Code가 검증된 결과 + 스크린샷 받음
🧠 크래시 로그 읽고 코드 수정
🖐 같은 공격 다시 → ✅

**4/** (첨부: 피그마 클립)
앱만 바꾸면 똑같이 됩니다:
• 피그마: 스펙 쓰면 Skydive가 프레임 그리고, Claude가 단계마다 확인
• 그림: 레이어 계획 → Skydive가 Freeform에 그림
• 영상: 정확한 컷은 ffmpeg, 타임라인은 Skydive

**5/**
쓰는 AI 뭐든 붙습니다:
Claude Code, Codex (동시에 써도 화면 잠금으로 번갈아 일함), Claude Desktop, Cursor, Claude Duet, Muse, ChatGPT Actions, Pickle 미니앱, curl까지.

**6/**
제가 제일 신경 쓴 지루한 부분:
• 작업 큐, Skydive 끝난 거 감지, 시간 초과 땐 진짜로 Stop
• 결과가 화면에 진짜 있는지 확인
• 보내기·삭제·결제 전엔 먼저 물어봄
• 비밀번호·카드번호는 아예 거부

**7/**
설치 한 줄:
npx -y github:junhyeongkim2/skydive-tandem setup

Mac 없으면 10초 만에 루프 구경:
npx -y github:junhyeongkim2/skydive-tandem demo --mock

MIT 오픈소스입니다. ⭐ 하나가 큰 힘이 됩니다 🙏
github.com/junhyeongkim2/skydive-tandem

(비공식, OpenAI·Anthropic과 무관)
