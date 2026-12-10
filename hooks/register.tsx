import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { PluginRow, SessionRow } from '../types'

const PANE = 'session-plugins'
const TITLE = '세션별 플러그인'
const PREFIX = 's:'
/** 이 시간 동안 소식이 없으면 '꺼짐'으로 표시 */
const ALIVE_MS = 3 * 60_000
/** 이 시간이 지나면 목록에서 지움 (비정상 종료된 세션 정리) */
const FORGET_MS = 24 * 60 * 60_000
const HEARTBEAT_MS = 60_000
const REFRESH_MS = 5_000

// 필드 모양을 바꾸면 태그를 바꿔서 예전 값을 버린다.
const sessions = atom({ plugin: 'session-plugins', key: 'sessions' } as const, [], {
  shape: 'sessions-1',
})
const showDisabled = atom({ plugin: 'session-plugins', key: 'showDisabled' } as const, false)

const shortId = (id: string) => id.slice(0, 8)
const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd

// 이 세션의 플러그인 목록을 세션들이 함께 쓰는 저장소에 기록한다.
async function publish($: EngineInterface) {
  const id = await $.session.id()
  const cwd = await $.session.cwd()
  const { value } = await $.state.get({ plugin: 'engine', key: 'plugins' })
  const plugins: PluginRow[] = (value ?? []).map(p => ({
    name: p.name,
    scope: p.scope,
    state: p.state,
  }))
  const row: SessionRow = { id, cwd, plugins, seen: await $.clock.now() }
  await $.store.set(PREFIX + id, row)
}

// 저장소에서 모든 세션을 읽어 패널이 그리는 값으로 옮긴다.
async function refresh($: EngineInterface) {
  const now = await $.clock.now()
  const rows: SessionRow[] = []
  for (const key of await $.store.keys()) {
    if (!key.startsWith(PREFIX)) continue
    const row = (await $.store.get(key)) as SessionRow | undefined
    if (!row || typeof row.seen !== 'number') continue
    if (now - row.seen > FORGET_MS) {
      await $.store.delete(key)
      continue
    }
    rows.push(row)
  }
  rows.sort((a, b) => b.seen - a.seen)
  await update($, sessions, () => rows)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'session-plugins',
      description: '세션별로 켜진 플러그인을 패널로 보여줍니다',
    })
    await publish($).catch(() => undefined)
    await refresh($).catch(() => undefined)
    $.clock.every(HEARTBEAT_MS, () => void publish($).catch(() => undefined))
    $.clock.every(REFRESH_MS, () => void refresh($).catch(() => undefined))
    void $.ui.open({ id: PANE, title: TITLE })

    return started
  })

  // 플러그인을 켜거나 끄면 바로 다시 기록한다.
  on('state.set', { plugin: 'engine', key: 'plugins' }, async ($, e, next) => {
    const done = await next(e)
    await publish($).catch(() => undefined)
    await refresh($).catch(() => undefined)

    return done
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    await $.store.delete(PREFIX + (await $.session.id())).catch(() => undefined)

    return next(e)
  })

  on('command.run', { command: 'session-plugins' }, async $ => {
    await refresh($)
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: '세션별 플러그인 패널을 열었어요.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, sessions)
    const withDisabled = await read($, showDisabled)
    const me = await $.session.id()
    const now = await $.clock.now()

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          <Button
            key="toggle-disabled"
            label={withDisabled ? '꺼진 플러그인 숨기기' : '꺼진 플러그인도 보기'}
            onPress={() => update($, showDisabled, v => !v)}
          />
          <Button key="refresh" label="새로고침" onPress={() => refresh($)} />
        </Box>
        {list.length === 0 && <Text dimColor>기록된 세션이 아직 없어요.</Text>}
        {list.map(s => {
          const alive = now - s.seen < ALIVE_MS
          const shown = s.plugins.filter(p => withDisabled || p.state !== 'disabled')
          const onCount = s.plugins.filter(p => p.state === 'enabled').length

          return (
            <Box flexDirection="column">
              <Text bold>
                {s.id === me ? '▶ ' : ''}
                {folderName(s.cwd)} · {shortId(s.id)}
                {s.id === me ? ' (이 세션)' : ''}
              </Text>
              <Text dimColor>
                {alive ? '실행 중' : '응답 없음'} · 켜짐 {onCount}개 / 전체 {s.plugins.length}개
              </Text>
              {shown.length === 0 && <Text dimColor>  (켜진 플러그인 없음)</Text>}
              {shown.map(p => (
                <Text
                  dimColor={p.state === 'disabled'}
                  color={p.state === 'failed' ? 'red' : undefined}
                >
                  {'  '}
                  {p.state === 'enabled' ? '●' : p.state === 'failed' ? '✕' : '○'} {p.name}
                  {'  '}[{p.scope}]
                </Text>
              ))}
            </Box>
          )
        })}
      </Box>
    )
  })
}
