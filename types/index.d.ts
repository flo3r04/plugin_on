export type PluginRow = {
  name: string
  scope: string
  state: 'enabled' | 'disabled' | 'failed'
  /** enabledPlugins 의 키 (`이름@마켓플레이스`). 없으면 이 방식으로 켜고 끌 수 없음 */
  id?: string
  /** 이 세션에서만 켜거나 끈 상태인지 */
  overridden?: boolean
  /** 플러그인이 하는 일, 한 문장 */
  description?: string
}

export type SessionRow = {
  id: string
  cwd: string
  plugins: PluginRow[]
  /** 마지막으로 살아있다고 알린 시각 (ms) */
  seen: number
}

/** 다른 세션에 보내는 켜기/끄기 요청 */
export type ToggleRequest = { plugin: string; enabled: boolean; at: number }

declare module 'claude-code' {
  interface PluginState {
    'session-plugins': {
      sessions: Shaped<SessionRow[]>
      showDisabled: boolean
      /** 이 세션에만 적용하는 enabledPlugins 덮어쓰기 */
      overrides: Shaped<Record<string, boolean>>
    }
  }
}
