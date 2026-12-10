# session-plugins

Claude Code 세션마다 어떤 플러그인이 켜져 있는지 한 패널에서 보여주는 모드입니다.

- 모드가 켜진 세션은 시작할 때와 1분마다, 그리고 플러그인을 켜거나 끌 때 자기 플러그인 목록을 이 컴퓨터의 공용 저장소에 기록합니다.
- **세션별 플러그인** 패널이 5초마다 모든 세션의 기록을 읽어 보여줍니다.
  - `●` 켜짐 · `✕` 로드 실패 · `○` 꺼짐 (꺼진 플러그인은 버튼으로 보이거나 숨길 수 있어요)
  - 3분 동안 소식이 없는 세션은 "응답 없음", 하루가 지나면 목록에서 지워집니다.
- 패널을 닫았다면 `/session-plugins`로 다시 엽니다.

기록은 각 컴퓨터의 `~/.claude` 안에 저장되므로, 패널에는 그 컴퓨터의 세션만 나옵니다.

## 설치

터미널 세션의 프롬프트에서:

```
/plugin install session-plugins --marketplace flo3r04/plugin_on
```

마켓플레이스를 추가할지 물으면 `y`를 누르고, 설치 범위(scope)를 고르세요.

셸에서:

```
claude plugin install session-plugins --marketplace flo3r04/plugin_on
```
