export type PluginRow = {
  name: string
  scope: string
  /** 엔진이 불러온 상태 (설정 파일 기준) */
  state: 'enabled' | 'disabled' | 'failed'
  /** 이 세션에서 모드가 막고 있는지 (스킬·도구·명령 차단) */
  blocked?: boolean
  /** 토글로 켜고 끌 수 있는지 */
  canToggle?: boolean
  /** 플러그인이 하는 일, 한국어 한 문장 */
  description?: string
}

export type SessionRow = {
  id: string
  /** 세션 제목 (사이드바에 보이는 이름). 모르면 없음 */
  title?: string
  cwd: string
  plugins: PluginRow[]
  /** 마지막으로 살아있다고 알린 시각 (ms) */
  seen: number
}

/** 다른 세션에 보내는 켜기/끄기 요청 */
export type ToggleRequest = { plugin: string; blocked: boolean; at: number }

/** 저장소에 남겨 두는 한국어 설명 (모든 세션이 함께 씀) */
export type KoDescription = { source: string; text: string }

declare module 'claude-code' {
  interface PluginState {
    'session-plugins': {
      sessions: Shaped<SessionRow[]>
      showDisabled: boolean
      /** 이 세션에서 막아 둔 플러그인 이름들 */
      blocked: Shaped<string[]>
    }
  }
}
