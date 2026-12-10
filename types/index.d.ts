export type PluginRow = { name: string; scope: string; state: 'enabled' | 'disabled' | 'failed' }

export type SessionRow = {
  id: string
  cwd: string
  plugins: PluginRow[]
  /** 마지막으로 살아있다고 알린 시각 (ms) */
  seen: number
}

declare module 'claude-code' {
  interface PluginState {
    'session-plugins': {
      sessions: Shaped<SessionRow[]>
      showDisabled: boolean
    }
  }
}
