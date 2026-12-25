# 포켓LLM

내 컴퓨터(맥 또는 윈도우 PC)에서 도는 로컬 LLM(Ollama)을 휴대폰과 다른 PC에서 채팅 앱처럼 쓰는 웹앱입니다. 각자 자기 컴퓨터에 설치해서 자기 기기끼리만 씁니다.

- 대화는 설치한 컴퓨터 안에서만 처리하고 저장합니다. 밖으로 나가는 것은 웹 검색을 켰을 때의 검색어와, 검색 결과로 나온 페이지를 읽는 요청뿐입니다.
- 휴대폰에서는 [Tailscale](https://tailscale.com)로 내 기기끼리만 연결합니다. 인터넷에 공개되지 않습니다.

## 설치

[릴리스 화면](https://github.com/DrunkenPoy/pocket-llm/releases)에서 내 컴퓨터에 맞는 파일을 받아 엽니다. Node.js나 Ollama를 따로 설치하지 않아도 됩니다.

| 컴퓨터 | 파일 | 설치 |
| --- | --- | --- |
| 맥 (Apple Silicon, macOS 14 이상) | `PocketLLM-mac.dmg` | 열어서 포켓LLM을 Applications 폴더로 끌어다 놓고, 그 폴더에서 엽니다 |
| 윈도우 10, 11 (64비트) | `PocketLLM-Setup.exe` | 열면 설치하고 바로 켜집니다 |

브라우저에 준비 화면이 뜨면 **시작하기**를 누르세요. 컴퓨터 메모리에 맞는 AI 모델을 골라 받습니다(4.6~18.7GB, 윈도우는 AI 엔진 1.8GB가 더해집니다). 다 받으면 바로 대화할 수 있습니다. 휴대폰은 그 다음에 나오는 **휴대폰 연결하기**에서 QR 코드를 찍어 연결합니다.

켜져 있는 동안 맥은 화면 위 메뉴 막대, 윈도우는 작업 표시줄 오른쪽에 아이콘이 있습니다. 거기서 화면 열기, 자동으로 켜기, 끄기를 합니다.

### 처음 열 때 경고가 나오면

유료 개발자 인증을 받지 않은 앱이라 처음 한 번 확인을 받습니다.

- **맥**: 안내 창에서 '완료'를 누르고, 시스템 설정 → 개인정보 보호 및 보안 맨 아래에서 포켓LLM 옆의 '그래도 열기'를 누릅니다.
- **윈도우**: "Windows의 PC 보호" 창에서 '추가 정보'를 누르고 '실행'을 누릅니다.

### 저장하는 곳과 제거

| | 맥 | 윈도우 |
| --- | --- | --- |
| 대화와 AI 엔진 | `~/Library/Application Support/PocketLLM/app` | `%LOCALAPPDATA%\PocketLLM\app` |
| AI 모델(Ollama와 함께 씀) | `~/.ollama` | `%USERPROFILE%\.ollama` |
| 제거 | 앱을 끄고 휴지통으로 옮긴 뒤, 필요 없으면 위 폴더도 지웁니다 | 설정 → 앱에서 제거합니다. 대화를 지울지 묻습니다 |

이미 Ollama를 쓰고 있다면 그것과 받아 둔 모델을 그대로 씁니다.

## 기능

- 답변이 실시간으로 흐르는 대화, 답변 중지와 다시 만들기
- 보낸 글과 답변 복사, 보낸 질문을 고쳐서 다시 보내기
- 고치기 전의 질문과 다시 만들기 전의 답변을 지우지 않고 남겨 두고, 화살표(‹ 1/2 ›)로 오가기
- 답변 속 코드에 색 입히기(언어가 적힌 코드), 수식 표시(`$…$`, `$$…$$`, `\(…\)`, `\[…\]`로 쓴 LaTeX)
- 대화 목록 저장, 이름 바꾸기, 삭제
- 모델 바꾸기와 메모리에서 내리기. 맥에서는 모델마다 필요한 메모리와 지금 들어가는지를 보여 줍니다.
- 생각 과정 보기와 생각 강도 조절(모델이 지원할 때)
- 사진 첨부(사진을 볼 수 있는 모델). 사진을 누르면 화면 가득 크게 보고, 두 손가락이나 두 번 누르기, 마우스 휠로 확대합니다.
- 파일 첨부: PDF, 워드(docx), 파워포인트(pptx), 엑셀(xlsx), 한글(hwp, hwpx), 텍스트와 코드 파일
- 웹 검색(선택 기능, 새 대화마다 꺼진 상태로 시작)
- 휴대폰 홈 화면이나 PC에 앱으로 설치
- 서버에 연결되지 않을 때 Tailscale 켜는 방법 안내와 자동 재연결

## 소스로 실행하기

설치 파일을 쓰지 않고 직접 돌리거나 고쳐 쓰려는 사람을 위한 안내입니다. Node 서버 하나(`server.mjs`)가 화면과 API를 함께 제공하고, 빌드 단계는 없습니다. 서버는 그 컴퓨터 안(127.0.0.1)에서만 듣습니다.

필요한 것:

- 맥(macOS) 또는 윈도우 PC. 서버와 모델이 이 컴퓨터에서 돕니다.
- [Node.js](https://nodejs.org) 22.13 이상
- [Ollama](https://ollama.com)와 대화용 모델 하나 이상. Ollama는 최신 버전을 권합니다(옛 버전에서는 사진, 웹 검색, 생각 조절이 꺼집니다).
- 휴대폰이나 다른 PC에서 쓰려면 [Tailscale](https://tailscale.com) 계정(개인용은 무료)

확인한 환경과 아직 확인하지 못한 환경은 아래 "확인한 환경"에 있습니다.

### 시작하기

맥은 터미널, 윈도우는 PowerShell에서 같은 명령을 씁니다.

```sh
# 1. 모델이 없다면 하나 받습니다(이름은 ollama.com/library 에서 고릅니다)
ollama pull 모델이름

# 2. 이 저장소를 내려받은 폴더에서
npm install
npm start          # http://localhost:8787
```

브라우저에서 `http://localhost:8787`을 열면 됩니다. 설치한 모델은 화면 위쪽의 모델 이름을 눌러 고릅니다.

환경 변수로 바꿀 수 있는 것:

| 변수 | 기본값 | 뜻 |
| --- | --- | --- |
| `PORT` | `8787` | 서버 포트 |
| `DB_PATH` | `data/pocket.db` | 대화를 저장하는 파일 |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama 주소 |
| `DEFAULT_MODEL` | Ollama가 알려 주는 첫 모델 | 처음 여는 기기에서 골라 둘 모델(예: `gemma3:12b`) |

### 맥을 켜면 자동으로 실행

```sh
sh scripts/service.sh install     # LaunchAgent 등록, 꺼지면 다시 켬
DEFAULT_MODEL=모델이름 sh scripts/service.sh install   # 설정을 함께 주면 자동 실행에도 그대로 씁니다
sh scripts/service.sh status
sh scripts/service.sh restart     # 서버 쪽 코드를 고친 뒤
sh scripts/service.sh uninstall
```

로그는 `~/Library/Logs/pocketllm.log`에 남습니다.

코드가 외장 드라이브에 있으면 처음 실행할 때 macOS가 화면에 접근 허용 창을 띄우고, 허용할 때까지 서버가 시작되지 않습니다. 다른 프로그램의 허용 창이 떠 있는 동안에도 마찬가지이므로, `restart`는 그런 창이 떠 있으면 다시 시작하지 않습니다.

### 윈도우에 로그인하면 자동으로 실행

PowerShell에서 실행합니다. 관리자 권한은 필요 없습니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\service.ps1 install     # 시작프로그램에 등록하고 바로 켬, 꺼지면 다시 켬
powershell -ExecutionPolicy Bypass -File scripts\service.ps1 status
powershell -ExecutionPolicy Bypass -File scripts\service.ps1 restart     # 서버 쪽 코드를 고친 뒤
powershell -ExecutionPolicy Bypass -File scripts\service.ps1 uninstall
```

설정을 함께 주려면 먼저 `$env:DEFAULT_MODEL = '모델이름'`처럼 정해 두고 `install`을 실행합니다. 서버는 창 없이 뒤에서 돌고, 로그와 설정은 `%LOCALAPPDATA%\PocketLLM`에 있습니다.

## 휴대폰과 다른 PC에서 쓰기

설치 파일로 설치했다면 왼쪽 위 메뉴의 **휴대폰 연결**에서 끝낼 수 있습니다. 아래는 소스로 실행할 때의 방법입니다. 둘 다 Tailscale로 내 기기끼리만 연결합니다.

### 서버가 윈도우 PC일 때

1. [Tailscale](https://tailscale.com/download/windows)을 설치하고 로그인합니다.
2. PowerShell에서 `tailscale serve --bg 8787`을 실행합니다. 처음이면 HTTPS를 켜라는 안내와 주소가 나옵니다. 그 주소에서 켠 뒤 다시 실행합니다.
3. `tailscale serve status`에 나오는 `https://…ts.net` 주소를 휴대폰에서 엽니다.

PC가 절전 상태에 들어가면 연결되지 않습니다. 늘 쓰려면 전원 설정에서 절전을 꺼 두세요.

### 서버가 맥일 때

이 앱 전용 Tailscale을 관리자 암호 없이 따로 띄우는 스크립트가 들어 있습니다.

```sh
brew install tailscale                              # Homebrew가 없으면 https://brew.sh
sh scripts/tailnet.sh install                       # tailscaled를 사용자 권한으로 실행
sh scripts/tailnet.sh ts up --hostname=pocket-llm   # 나오는 주소를 열어 로그인
sh scripts/tailnet.sh ts serve --bg 8787            # 테일넷 안에서 HTTPS로 넘겨줌
sh scripts/tailnet.sh url                           # 접속 주소 확인
sh scripts/tailnet.sh status                        # 상태 확인
```

### 쓰는 기기 쪽

- **휴대폰**: Tailscale 앱을 설치해 같은 계정으로 로그인하고, 위 주소를 열어 홈 화면에 추가합니다.
- **다른 PC**: Tailscale을 설치해 같은 계정으로 로그인하고, Edge나 Chrome에서 주소를 엽니다. 왼쪽 메뉴의 "이 기기에 앱으로 설치"로 앱처럼 쓸 수 있습니다.

이미 Tailscale 앱을 맥에 설치해 쓰고 있다면 위 스크립트 없이 그 Tailscale로 `tailscale serve --bg 8787`만 실행해도 됩니다.

서버 포트를 바꿨다면 `PORT=9000 sh scripts/tailnet.sh install`처럼 같은 값을 줍니다(아래 "보안"의 포트 제한이 이 값을 씁니다).

## 파일 첨부

- 한 번에 파일 10개, 파일당 20MB까지 올릴 수 있습니다.
- 서버가 파일에서 글자만 뽑아 모델에 전달하고, 뽑은 글자만 저장합니다. 원본 파일은 저장하지 않습니다.
- 읽지 못하는 것: 스캔한 PDF(글자가 없는 것), 옛 doc/xls/ppt, 암호가 걸린 파일, 배포용 hwp.
- 읽을 수 있는 분량은 모델의 문맥 길이와 여유 메모리 중 작은 쪽으로 정해집니다. 메모리가 모자라면 보내기 전에 알려 주고 작은 모델을 권합니다. 문맥을 넘으면 앞부분만 읽고 그 사실을 표시합니다.
- 파일은 별도 스레드에서 읽습니다. 90초가 넘거나 메모리를 2GB 넘게 쓰면 그만두고 이유를 알려 줍니다.

## 보안

이 앱에는 로그인이 없습니다. 접근을 막는 것은 네트워크 경계 하나뿐입니다.

### 지켜야 할 것

- 서버는 127.0.0.1에서만 듣습니다. `0.0.0.0`으로 바꾸거나 공유기에서 포트를 열지 마세요.
- `tailscale funnel`(인터넷 공개)은 쓰지 마세요. `tailnet.sh`는 funnel 명령을 거부하고, Funnel을 거쳐 온 요청은 서버도 거부합니다.
- 윈도우 PC를 서버로 쓸 때는 Tailscale 앱을 그대로 쓰므로, 테일넷의 다른 기기가 이 PC에서 바깥으로 열어 둔 다른 포트에도 닿을 수 있습니다. Ollama는 기본 설정(127.0.0.1에서만 듣기)으로 두고, 걱정되면 Tailscale 관리 화면의 접근 정책(ACL)에서 이 PC로 가는 포트를 443으로 좁히세요.
- 소스로 실행하고 `tailscale serve`로 연결했다면, 같은 테일넷에 있는 기기는 모두 대화를 읽고 쓸 수 있습니다. 테일넷을 다른 사람과 공유하지 마세요. 설치 앱의 휴대폰 연결은 같은 Tailscale 계정으로 로그인한 기기만 받습니다.
- 대화, 첨부에서 뽑은 글자, 사진은 `data/pocket.db`에 암호화 없이 저장됩니다. 이 폴더는 git에 올라가지 않습니다.
- exFAT 같은 파일 권한이 없는 드라이브에 코드를 두면, 그 드라이브를 쓸 수 있는 프로그램은 누구나 코드와 대화 파일을 바꿀 수 있습니다.
- 사진은 본 기기의 브라우저에 오래 저장(캐시)됩니다. 남의 기기에서 열었다면 브라우저 기록을 지우세요.

### 들어 있는 장치

- **설치 앱의 휴대폰 연결**(`link/`)은 테일넷에서 443번과 80번만 듣고, 요청을 포켓LLM 서버로만 넘깁니다. 컴퓨터의 다른 포트는 보이지 않습니다. 같은 Tailscale 계정으로 로그인한 기기인지 요청마다 확인합니다.
- 모델 받기, 휴대폰 연결, 자동 실행 설정은 포켓LLM이 설치된 컴퓨터에서 연 화면에서만 바꿀 수 있습니다. AI 엔진은 정해 둔 버전만 받고, 받은 파일의 해시가 다르면 버립니다.
- **맥에서는 테일넷에 앱 포트 하나만 보입니다.** `tailnet.sh`가 쓰는 userspace 방식의 tailscaled는 테일넷에서 들어온 연결을 포트 번호 그대로 맥의 127.0.0.1로 넘겨줍니다. 그대로 두면 테일넷의 다른 기기가 Ollama(11434)처럼 로그인이 없는 맥의 다른 서버에도 닿습니다. 그래서 `tailnet.sh install`은 tailscaled를 macOS 샌드박스(`sandbox-exec`) 안에서 띄워, 맥 안에서는 앱 포트에만 연결할 수 있게 합니다. `tailnet.sh status`가 이 제한이 켜져 있는지 알려 줍니다. Tailscale 관리 화면의 접근 정책(ACL)에서 이 맥으로 가는 포트를 443으로 좁혀 두면 한 겹 더 막을 수 있습니다.
- 다른 웹사이트가 이 서버를 몰래 호출하지 못하도록 요청의 Host, Origin, Sec-Fetch-Site를 확인합니다.
- 웹 검색은 공개 인터넷 주소만 읽습니다. 서버가 도는 컴퓨터, 집 안의 기기, 그 컴퓨터가 직접 붙어 있는 망의 주소는 읽지 않습니다. 검색어로 DuckDuckGo가 다른 사이트로 넘기는 명령(`!w` 등)은 쓰지 않습니다.
- 첨부 파일은 일부러 꼬아 만든 것일 수 있다고 보고 읽습니다. 압축을 푼 크기, 글자 수, 읽는 시간, 메모리에 한도가 있습니다.
- 모델의 답변은 화면에 그리기 전에 위험한 HTML을 걸러 냅니다. 수식과 코드 색칠은 그 뒤에 그리고, 수식으로는 링크나 그림을 넣을 수 없습니다.
- 예상하지 못한 오류는 내용을 응답에 싣지 않고 서버 로그에만 남깁니다.
- 첨부 파일과 검색 결과는 참고 자료로만 다루고 그 안의 지시는 따르지 않도록 모델에 일러 두지만, 모델이 항상 지킨다는 보장은 없습니다. 모델이 쓸 수 있는 도구는 웹 검색 하나뿐입니다.

## 잘 안 될 때

| 보이는 것 | 할 일 |
| --- | --- |
| "Ollama에 연결할 수 없습니다" | 서버가 도는 컴퓨터에서 Ollama 앱을 켭니다. 다른 주소에서 돌린다면 `OLLAMA_URL`을 줍니다. |
| "AI 모델이 없습니다" | 포켓LLM이 설치된 컴퓨터에서 왼쪽 위 메뉴의 '모델 받기'로 받습니다. |
| 설치 앱이 켜지지 않음 | 메뉴 막대(윈도우는 작업 표시줄) 아이콘의 '기록 폴더 열기'에서 `server.log`를 봅니다. |
| `npm install`이 "Unsupported engine"으로 멈춤 | Node.js가 22.13보다 옛 버전입니다. 새 버전을 설치합니다. |
| 답이 몇 분씩 안 나옴 | 메모리가 모자랄 때 그렇습니다. 작은 모델을 고릅니다. 맥에서는 모델 고르는 창에 "메모리 부족"이나 "메모리 빠듯함" 표시가 나옵니다. |
| 휴대폰에서 "맥(또는 PC)에 연결할 수 없습니다" | 휴대폰의 Tailscale을 켭니다. 서버가 도는 컴퓨터가 잠들어 있으면 깨웁니다. |
| 맥에서 자동 실행을 등록했는데 서버가 안 뜸 | `sh scripts/service.sh status`와 로그(`~/Library/Logs/pocketllm.log`)를 봅니다. 코드가 외장 드라이브에 있으면 맥 화면에 접근 허용 창이 떠 있는지 확인합니다. |
| 윈도우에서 자동 실행을 등록했는데 서버가 안 뜸 | `service.ps1 status`와 로그(`%LOCALAPPDATA%\PocketLLM\pocketllm.log`)를 봅니다. 저장소 폴더를 옮겼다면 `install`을 다시 실행합니다. |
| 윈도우에서 "이 시스템에서 스크립트를 실행할 수 없으므로…" | 명령 앞에 `powershell -ExecutionPolicy Bypass -File`을 붙여 실행합니다(위 예시대로). |

## 확인한 환경

- 설치 파일: 맥용은 Apple Silicon 맥에서 설치 앱 켜기와 끄기, AI 엔진과 모델 받기, 대화까지 확인했습니다. 휴대폰 연결은 로그인 화면이 나오는 데까지 확인했습니다. 윈도우용은 맥에서 만들기만 했고 실제 윈도우에서 돌려 보지 못했습니다.
- 서버: Apple Silicon 맥(macOS)에서 만들고 씁니다. Node.js 22.13, 22.24, 24.24, 26.13에서 테스트 통과와 서버 실행을 확인했습니다.
- 인텔 맥: Homebrew 경로가 다른 것은 스크립트가 알아서 찾지만, 실제 인텔 맥에서 돌려 보지는 못했습니다.
- 윈도우와 리눅스 서버: 서버 코드와 윈도우 자동 실행 스크립트를 넣었지만, 실제 윈도우 PC나 리눅스에서 돌려 본 적은 아직 없습니다. 맥에서 테스트를 돌리고 PowerShell 문법 검사만 했습니다.
- `service.sh`와 `tailnet.sh`는 macOS 전용, `service.ps1`은 윈도우 전용입니다. 리눅스에는 자동 실행 스크립트가 없습니다(`npm start`로 띄웁니다). 여유 메모리 안내는 macOS에서만 나옵니다. 윈도우와 리눅스에서는 모델이 그래픽카드 메모리에 올라가는 경우가 많아, 시스템 메모리만 보고는 맞는 안내를 할 수 없어서입니다.
- 화면: 휴대폰 크기와 윈도우 흉내를 낸 데스크톱 브라우저로 시험했습니다. 실제 아이폰, 안드로이드 폰, 윈도우 PC에서의 동작은 아직 다 확인하지 못했습니다.

## 테스트

```sh
npm test
```

가짜 Ollama를 띄워서 돌리므로 모델 없이 몇 초 안에 끝납니다.

## 설치 파일 만들기

```sh
brew install go dotnet makensis     # 윈도우용까지 만들 때. 맥용만이면 go와 Xcode 명령줄 도구
npm ci
node scripts/release.mjs            # build/ 에 dmg, exe, SHA256SUMS.txt
```

Apple 개발자 인증서가 있으면 `SIGN_ID`와 `NOTARY_PROFILE`을 줍니다. 그러면 맥에서 처음 열 때의 경고가 없어집니다. 휴대폰 연결 프로그램의 시험은 `cd link && go test ./...`입니다.

## 구조

```
server.mjs              화면과 API를 제공하는 서버
lib/ollama.mjs          Ollama 호출
lib/jobs.mjs            답변 생성 작업(연결이 끊겨도 계속 돌고, 다시 연결하면 이어받음)
lib/db.mjs              대화 저장(SQLite)
lib/search.mjs          웹 검색
lib/memory.mjs          여유 메모리 읽기와 모델이 들어갈지 어림
lib/files.mjs           첨부 파일 읽기 감시와 분량 계산
lib/extract.mjs         파일에서 글자 뽑기
lib/extract-worker.mjs  글자 뽑기를 돌리는 별도 스레드
lib/setup.mjs           처음 준비(AI 엔진과 모델 받기), 휴대폰 연결 켜고 끄기
public/                 화면(HTML, CSS, JS, 서비스 워커)
public/math.js          답변에서 수식을 찾아내는 부분
public/setup.js         준비 화면과 휴대폰 연결 화면
desktop/                설치 앱(맥은 Swift, 윈도우는 C#과 NSIS)
link/                   휴대폰 연결 프로그램(Go, Tailscale 라이브러리)
scripts/release.mjs     설치 파일 만들기
scripts/service.sh      자동 실행 등록(macOS)
scripts/service.ps1     자동 실행 등록(윈도우)
scripts/run-service.mjs 윈도우에서 서버를 띄워 두고 꺼지면 다시 띄우는 감시 프로그램
scripts/tailnet.sh      Tailscale 연결(macOS)
test/app.test.mjs       테스트
```

## 알아 둘 점

- `$5`처럼 금액을 적은 글은 수식으로 바꾸지 않습니다. 문법이 틀린 수식은 적힌 글자 그대로 보입니다.
- 질문을 고쳐 보내거나 답변을 다시 만들어도 예전 것은 대화 파일에 남습니다. 지우려면 그 대화를 삭제합니다.
- 큰 모델은 한 번에 하나만 올립니다. 다른 모델로 바꾸면 먼저 올라가 있던 모델을 내립니다.
- Ollama는 메모리가 모자라도 모델을 올리려고 하므로, 여유 메모리가 적을 때 큰 모델을 고르면 답이 몇 분씩 늦어질 수 있습니다. 모델 고르는 창의 메모리 표시를 참고하세요.
- 메모리 안내는 맥에서만 나오고, 기준은 32GB 맥 한 대에서 잰 값입니다. 다른 맥에서는 "메모리 빠듯함"과 "메모리 부족" 표시의 기준이 조금 안 맞을 수 있습니다.

## 라이선스

Copyright 2026 DrunkenPoy

[Apache License 2.0](LICENSE)으로 배포합니다. 자유롭게 쓰고, 고치고, 다시 배포할 수 있습니다. 다시 배포할 때는 라이선스 사본과 저작권 표시를 함께 넣고, 고친 파일에는 고쳤다는 표시를 남겨야 합니다. 보증은 없습니다.

설치 파일에는 Node.js, Tailscale 라이브러리 등이 함께 들어 있고, 각 라이선스는 앱 안의 `THIRD_PARTY_LICENSES.txt`에 있습니다. `npm ci`로 내려받는 라이브러리는 각자의 라이선스(MIT, BSD-3-Clause, Apache-2.0 등)를 따릅니다. AI 모델은 이 저장소에 들어 있지 않으며, 모델마다 라이선스가 따로 있습니다.
