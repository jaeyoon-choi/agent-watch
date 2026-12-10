# agent-watch

agent-watch는 Claude Code의 agent 목록에서 subagent 행을 한 줄 요약으로 바꾸고, 백그라운드에서 도는 명령의 진행 상황을 입력창 위에 한 줄씩 보이는 mod다. mod는 Claude Code가 이벤트마다 부르는 함수(hook)를 등록해 화면과 동작을 바꾸는 플러그인이고, subagent는 메인 대화가 일을 맡겨 따로 돌리는 agent다. subagent 행에는 진행 막대, 맡은 작업, 그 agent가 쓰는 모델과 effort, 지금 하는 일을 요약한 문구, 경과 시간, tool 호출 수가 나온다.

![입력창 아래 agent 목록에 나온 subagent 행](docs/screenshot.png)

```
◯ 🤖 ███▎     ~40%  find fields  Haiku 5.5 low  statusline 필드를 찾는 중  1m05s · 7 tools
◯ 🤖 ██▋      1/3   fix parser  Opus 5.5 xhigh  tests/parse.test.ts 실패 원인 확인 중  42s · 12 tools
```

목록에서 agent를 골라 열거나 멈추는 키는 그대로 쓸 수 있다. `main` 행과 workflow(여러 agent를 스크립트로 묶어 돌리는 Claude Code 기능)가 띄운 agent의 행은 Claude Code 기본 모양으로 남는다.

## 동작 방식

mod는 `agent.spawn`, `tool.call`, `turn.complete` 이벤트에 hook을 걸어 subagent마다 맡은 작업, 최근 tool 호출, 끝난 시각을 기록한다. `ui.render`는 Claude Code가 화면의 한 부분을 그리기 전에 그 내용을 hook에 묻는 이벤트이고, `AgentRow`는 agent 목록의 한 행이다. mod는 `AgentRow`의 `ui.render`에 hook을 걸어 각 행의 내용을 기록으로 만든 한 줄로 바꾼다. mod의 기록이 바뀌면 Claude Code가 그 행을 다시 그린다. Claude Code는 5초마다 행을 다시 요청하기도 하므로 경과 시간이 계속 갱신된다.

요약 문구는 Anthropic의 작은 모델인 Haiku가 만든다. mod는 agent 하나에 대해 Haiku를 20초에 한 번까지만 부르고, 그 사이에 새 tool 호출이 없었으면 호출을 건너뛰므로 기다리기만 하는 agent에는 비용이 들지 않는다. Haiku는 진행률 추정치와 45자 이내의 한국어 문구를 `<퍼센트>|<문구>` 형식으로 답한다. 다른 언어로 받으려면 `hooks/register.ts`의 `SYSTEM`과 `REPLY_FORM`을 고치고, 백그라운드 작업 줄의 문구는 `TASK_SYSTEM`과 `TASK_REPLY_FORM`을 고친다.

행에 나오는 모델과 effort는 agent의 마지막 요청에 실제로 실린 값이고, 첫 요청 전에는 agent를 띄울 때 정한 값이다. effort가 없으면 모델 이름만 나온다. 이는 agent가 세션의 effort를 그대로 쓰거나 그 모델이 effort를 받지 않는 경우다. 모델 이름의 색(Opus 보라, Sonnet 파랑, Haiku 초록, Fable 주황)은 모델 계열을 나타낸다.

agent가 자기 작업 목록(TaskCreate와 TaskUpdate, 또는 TodoWrite)을 쓰면 진행 막대는 전체 작업 가운데 끝난 작업 수를 `1/3`처럼 보인다. 작업 목록이 없으면 Haiku의 추정치를 `~40%`처럼 `~`를 붙여 보인다.

행이 좁아 한 줄이 다 들어가지 않으면 mod는 요약 문구부터 줄여서 경과 시간과 tool 호출 수가 보이게 한다. 요약 문구에 남은 칸이 8칸보다 적으면 문구를 아예 뺀다.

## 백그라운드 작업 줄

Bash tool로 백그라운드에서 돌린 명령과 Monitor tool이 띄운 감시 명령은 입력창 바로 위의 band에 한 줄씩 나온다. 백그라운드 명령은 `run_in_background`로 시작했거나 실행 중에 ctrl+b로 백그라운드로 보낸 명령이고, Monitor는 명령이 출력하는 줄마다 대화에 알림을 보내는 tool이다. band는 Claude Code가 입력창 위에 두는 영역이며, mod는 이 영역을 그리는 `AbovePrompt`의 `ui.render`에 hook을 건다. 셸 명령에는 💻가, Monitor에는 👀가 붙고, 줄들 위에는 `백그라운드 작업 2개`처럼 작업 수를 적은 머리줄이 붙는다.

```
백그라운드 작업 2개
💻 ███▎     ~40%  fake build  모듈 6/15 컴파일 중  38s
👀 ████████ 100%  watch the queue  queue depth 0, worker 6 ready  36s · 6 events ✓
```

Bash tool은 백그라운드 명령의 출력을 파일에 쓰고, tool 결과로 작업 id와 그 파일의 경로를 돌려준다. mod는 이 둘을 기록해 두고 5초마다 파일의 끝 16 KiB를 읽어 마지막 40줄을 남긴다. 이때 색상 코드는 지우고, 진행 막대처럼 `\r`로 같은 줄을 고쳐 쓴 출력은 마지막 상태만 남긴다. Monitor의 출력은 작업 알림(task notification)으로 그 Monitor를 시작한 대화에 들어온다. `session.append`는 메인 대화나 subagent의 대화에 행이 추가될 때마다 오는 이벤트이며, mod는 이 이벤트에서 알림을 읽어 한 줄을 이벤트 하나로 센다.

요약 문구는 subagent 행과 마찬가지로 Haiku가 만든다. mod는 명령과 그 설명, 실행 시간, 출력의 마지막 줄들을 Haiku에 보내고, Haiku는 `<퍼센트>|<문구>` 형식으로 답한다. 개발 서버나 로그 감시처럼 끝이 정해지지 않은 명령이면 Haiku는 퍼센트 대신 `?`를 답하고, 그 줄의 막대는 빈 채로 남는다. 요약 문구가 오기 전에는 출력의 마지막 줄이 그 자리에 나온다.

mod는 새 출력이 없으면 Haiku를 부르지 않고, 명령이 오래 돌수록 호출 간격을 늘린다. 간격은 실행 시간이 5분 미만이면 20초, 30분 미만이면 1분, 그 뒤로는 3분이다. 예를 들어 출력을 계속 찍는 개발 서버를 한 시간 띄워 두면 mod는 첫 5분에 15번, 다음 25분에 25번, 마지막 30분에 10번으로 Haiku를 많아야 50번 부른다.

작업이 끝나면 Claude Code가 작업 알림을 보내고, 셸 명령이면 출력 파일 끝에 `[exited with code 0]`이나 `[killed]` 줄도 덧붙인다. mod는 둘 중 먼저 확인한 것으로 줄을 종료 상태로 바꾼다. 작업 목록에서 직접 멈춘 명령이나 중단된 subagent와 함께 종료된 명령은 알림을 보내지 않으므로 파일의 마지막 줄로만 종료를 알 수 있다. Monitor는 그 Monitor를 시작한 subagent가 중단되거나 시간 제한이 지나면 알림이 없어도 종료 상태로 바꾼다.

정상 종료한 작업은 막대를 채우고 ✓를 붙이며, TaskStop으로 멈춘 작업이나 실패한 작업은 ✗와 상태 값을 붙인다. 끝난 줄에는 Haiku 문구 대신 출력의 마지막 줄이 나오고, Claude Code가 덧붙인 종료 줄은 출력으로 치지 않는다. 끝난 줄은 60초 뒤에 사라진다.

줄은 작업을 시작한 순서로 5개까지 나오고, 작업이 그보다 많으면 `+3개 더`처럼 남은 작업 수를 적은 줄이 붙는다. Claude Code의 설문이 band를 쓰는 동안에는 mod가 줄을 그리지 않는다.

## 요구 사항

- Claude Code 2.1.326 이상이 필요하다. `AgentRow` 컴포넌트가 이 버전에 처음 들어왔고, subagent 행은 2.1.327에서, 백그라운드 작업 줄은 2.1.339에서 확인했다.
- 아래 상태 줄 대체 방식을 쓰려면 Linux나 macOS가 필요하다.

## 설치

터미널 세션의 입력창에서 마켓플레이스를 추가하고 플러그인을 설치한다. `jaeyoon-choi/claude-plugins` 저장소는 이 mod와 statusline, maintain-remote-control 플러그인을 함께 싣는 마켓플레이스이고, 마켓플레이스 이름은 `jaeyoon-choi`다.

```
/plugin marketplace add jaeyoon-choi/claude-plugins
/plugin install agent-watch@jaeyoon-choi
```

설치 범위(scope)를 물으면 user를 고른다. user 범위로 설치하면 그 뒤에 시작하는 모든 세션에서 mod가 로드된다.

셸에서는 다음 명령으로 설치한다.

```
claude plugin marketplace add jaeyoon-choi/claude-plugins
claude plugin install agent-watch@jaeyoon-choi
```

`/plugin`이 동작하지 않는 데스크톱 앱에서는 입력창 옆의 +를 누르고 Plugins를 연 뒤, Add marketplace에 `jaeyoon-choi/claude-plugins`를 넣고 agent-watch를 골라 Add plugin을 누른다.

새 버전은 `/plugin marketplace update jaeyoon-choi` 다음에 `/plugin update agent-watch@jaeyoon-choi`로 받는다.

이전에 `jaeyoon-choi/agent-watch` 마켓플레이스에서 설치했다면 그 설치를 그대로 써도 된다. 두 마켓플레이스에서 모두 설치하면 mod가 두 번 로드되므로 하나만 남긴다.

## 상태 줄 대체 방식

mod는 행에 보이는 데이터를 5초마다 `/tmp/claude-<uid>/agent-watch/<세션 id>.json` 파일에도 기록한다. `AgentRow`가 없는 버전에서는 `statusline/agent-rows.sh` 스크립트가 이 파일을 읽어 같은 행을 상태 줄 아래에 출력한다. 이 스크립트를 쓰려면 `jq`와 bash 3.2 이상이 필요하다.

```
curl -fsSL -o ~/.claude/agent-rows.sh https://raw.githubusercontent.com/jaeyoon-choi/agent-watch/main/statusline/agent-rows.sh
```

따로 쓰는 상태 줄이 없다면 `~/.claude/settings.json`에서 이 스크립트를 상태 줄 전체로 지정한다.

```json
"statusLine": {
  "type": "command",
  "command": "bash ~/.claude/agent-rows.sh",
  "refreshInterval": 5
}
```

이미 쓰는 상태 줄 스크립트가 있다면, 그 스크립트가 stdin으로 받은 JSON에서 세션 id를 꺼내 마지막에 행 스크립트를 부르게 한다.

```bash
session_id=$(jq -r '.session_id' <<< "$input")
bash ~/.claude/agent-rows.sh "$session_id"
```

agent가 일하는 동안 행이 갱신되도록 `refreshInterval`은 5초 이하로 둔다.

## 제약

- mod가 실행 중인 agent 목록을 얻는 `$.agent.list()`는 workflow가 띄운 agent를 돌려주지 않는다. mod는 그런 agent의 턴(응답 하나를 마칠 때까지의 실행)이 끝날 때 agent를 종료 상태로 바꾼다. 턴 종료 이벤트가 오지 않으면 마지막 tool 호출 뒤 10분이 지났을 때 종료 상태로 바꾼다.
- mod는 작업을 시작하는 tool 호출의 결과에서 작업을 기록하므로, mod가 로드되기 전에 시작한 백그라운드 작업은 줄에 나오지 않는다.
- 상태 줄 대체 방식의 파일과 스크립트는 subagent 행만 다룬다. 백그라운드 작업 줄은 `AbovePrompt`가 있는 버전에서만 나온다.
- 세션마다 `/tmp/claude-<uid>/agent-watch/`에 작은 파일이 하나씩 남는다. 이 파일은 `/tmp`가 비워질 때까지 지워지지 않는다.

## 개발

```
claude plugin validate .
claude plugin test .
claude --plugin-dir .
```

마지막 명령은 이 폴더의 mod를 로드한 세션을 시작한다.
