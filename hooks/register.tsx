import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { PluginRow, SessionRow, ToggleRequest } from '../types'

const SELF = 'session-plugins'
const PANE = 'session-plugins'
const TITLE = '세션별 플러그인'
const PREFIX = 's:'
const REQ = 'req:'
/** 이 시간 동안 소식이 없으면 '응답 없음'으로 표시 */
const ALIVE_MS = 3 * 60_000
/** 이 시간이 지나면 목록에서 지움 (비정상 종료된 세션 정리) */
const FORGET_MS = 24 * 60 * 60_000
/** 이보다 오래된 켜기/끄기 요청은 버림 */
const REQUEST_TTL_MS = 10 * 60_000
const HEARTBEAT_MS = 60_000
const REFRESH_MS = 5_000

// 필드 모양을 바꾸면 태그를 바꿔서 예전 값을 버린다.
const sessions = atom({ plugin: 'session-plugins', key: 'sessions' } as const, [], {
  shape: 'sessions-3',
})
const showDisabled = atom({ plugin: 'session-plugins', key: 'showDisabled' } as const, false)
const overrides = atom({ plugin: 'session-plugins', key: 'overrides' } as const, {}, {
  shape: 'overrides-1',
})

// 토글 스위치 그림 (켜짐: 초록, 손잡이 오른쪽 / 꺼짐: 회색, 손잡이 왼쪽)
const SWITCH_ON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="20" viewBox="0 0 36 20">' +
  '<rect width="36" height="20" rx="10" fill="#34C759"/>' +
  '<circle cx="26" cy="10" r="8" fill="#FFFFFF"/></svg>'
const SWITCH_OFF =
  '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="20" viewBox="0 0 36 20">' +
  '<rect width="36" height="20" rx="10" fill="#B8B8BD"/>' +
  '<circle cx="10" cy="10" r="8" fill="#FFFFFF"/></svg>'

const shortId = (id: string) => id.slice(0, 8)
const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd

/** 세션에 보이는 플러그인 이름을 enabledPlugins 의 키(`이름@마켓플레이스`)로 바꾼다. */
function pluginId(name: string, keys: readonly string[]): string | undefined {
  if (keys.includes(name)) return name
  return keys.find(k => k.split('@')[0] === name)
}

// 플러그인 설명: 설치된 플러그인의 plugin.json 에서 첫 문장만 가져온다. 읽은 것은 기억한다.
const descriptions = new Map<string, string>()

function firstSentence(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const m = clean.match(/^.+?[.!?。](?=\s|$)/)
  const one = m ? m[0] : clean
  return one.length > 160 ? one.slice(0, 157) + '…' : one
}

async function loadDescriptions($: EngineInterface, ids: readonly string[]) {
  const missing = ids.filter(id => !descriptions.has(id))
  if (missing.length === 0) return
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? (home ? `${home}/.claude` : undefined)
  let installed: Record<string, { installPath?: string }[]> = {}
  if (dir) {
    try {
      const text = await $.fs.read(`${dir}/plugins/installed_plugins.json`)
      installed = (JSON.parse(text) as { plugins?: typeof installed }).plugins ?? {}
    } catch {
      installed = {}
    }
  }
  for (const id of missing) {
    const path = installed[id]?.[0]?.installPath
    if (path) {
      try {
        const manifest = JSON.parse(await $.fs.read(`${path}/.claude-plugin/plugin.json`)) as {
          description?: unknown
        }
        if (typeof manifest.description === 'string' && manifest.description.trim()) {
          descriptions.set(id, firstSentence(manifest.description))
        }
      } catch {
        // 읽지 못하면 기억하지 않고 다음 기록 때 다시 시도한다.
      }
    }
  }
}

// 이 세션의 플러그인 목록을 세션들이 함께 쓰는 저장소에 기록한다.
async function publish($: EngineInterface) {
  const id = await $.session.id()
  const cwd = await $.session.cwd()
  const { value } = await $.state.get({ plugin: 'engine', key: 'plugins' })
  const enabled = ((await $.settings.read({ key: 'enabledPlugins' })) ?? {}) as Record<string, unknown>
  const keys = Object.keys(enabled)
  const mine = await read($, overrides)
  const list = value ?? []
  const ids = list.map(p => pluginId(p.name, keys)).filter((x): x is string => x !== undefined)
  await loadDescriptions($, ids).catch(() => undefined)
  const plugins: PluginRow[] = list.map(p => {
    const known = pluginId(p.name, keys)
    const pid = p.name === SELF ? undefined : known
    const description = known ? descriptions.get(known) : undefined
    return {
      name: p.name,
      scope: p.scope,
      state: p.state,
      ...(pid ? { id: pid, overridden: pid in mine } : {}),
      ...(description ? { description } : {}),
    }
  })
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
      await $.store.delete(REQ + row.id)
      continue
    }
    rows.push(row)
  }
  rows.sort((a, b) => b.seen - a.seen)
  await update($, sessions, () => rows)
}

// 이 세션에만 플러그인을 켜거나 끄고, 플러그인을 다시 불러온다.
async function applyHere($: EngineInterface, changes: ToggleRequest[]) {
  if (changes.length === 0) return
  await update($, overrides, cur => {
    const next = { ...cur }
    for (const c of changes) next[c.plugin] = c.enabled
    return next
  })
  await $.command.run({ command: 'reload-plugins' })
  await publish($)
  await refresh($)
  const names = changes.map(c => `${c.plugin.split('@')[0]} ${c.enabled ? '켬' : '끔'}`)
  await $.ui.toast(`이 세션에서만: ${names.join(', ')}`)
}

// 원래 설정대로 되돌린다 (이 세션의 덮어쓰기를 모두 지움).
async function resetHere($: EngineInterface) {
  await update($, overrides, () => ({}))
  await $.command.run({ command: 'reload-plugins' })
  await publish($)
  await refresh($)
  await $.ui.toast('이 세션의 플러그인을 설정 파일대로 되돌렸어요')
}

// 켜기/끄기 버튼: 이 세션이면 바로, 다른 세션이면 저장소에 요청을 남긴다.
async function toggle($: EngineInterface, sessionId: string, plugin: string, enabled: boolean) {
  const at = await $.clock.now()
  if (sessionId === (await $.session.id())) {
    await applyHere($, [{ plugin, enabled, at }])
    return
  }
  const key = REQ + sessionId
  const queue = ((await $.store.get(key)) as ToggleRequest[] | undefined) ?? []
  await $.store.set(key, [...queue.filter(r => r.plugin !== plugin), { plugin, enabled, at }])
  await $.ui.toast(`${shortId(sessionId)} 세션에 요청을 보냈어요. 몇 초 안에 적용돼요.`)
}

// 다른 세션이 이 세션에 남긴 요청을 가져와 적용한다.
async function takeRequests($: EngineInterface) {
  const key = REQ + (await $.session.id())
  const held = await $.store.get(key, { isVersioned: true })
  const queue = (held.value as ToggleRequest[] | undefined) ?? []
  if (queue.length === 0) return
  const { isDeleted } = await $.store.delete(key, { ifVersion: held.version })
  if (!isDeleted) return
  const now = await $.clock.now()
  await applyHere($, queue.filter(r => now - r.at < REQUEST_TTL_MS))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'session-plugins',
      description: '세션별로 켜진 플러그인을 패널로 보여주고 켜고 끕니다',
    })
    await publish($).catch(() => undefined)
    await refresh($).catch(() => undefined)
    $.clock.every(HEARTBEAT_MS, () => void publish($).catch(() => undefined))
    $.clock.every(REFRESH_MS, () => {
      void takeRequests($).catch(() => undefined)
      void refresh($).catch(() => undefined)
    })
    void $.ui.open({ id: PANE, title: TITLE })

    return started
  })

  // 이 세션이 읽는 설정에만 덮어쓰기를 얹는다. 설정 파일은 건드리지 않는다.
  on('settings.read', async ($, e, next) => {
    const res = await next(e)
    if (e.source || res.deny !== undefined) return res
    const mine = await read($, overrides)
    if (Object.keys(mine).length === 0) return res
    const base = (res.value.enabledPlugins ?? {}) as Record<string, unknown>

    return { value: { ...res.value, enabledPlugins: { ...base, ...mine } } }
  }).catch(($, e, next) => next(e))

  // 플러그인이 켜지거나 꺼지면 바로 다시 기록한다.
  on('state.set', { plugin: 'engine', key: 'plugins' }, async ($, e, next) => {
    const done = await next(e)
    await publish($).catch(() => undefined)
    await refresh($).catch(() => undefined)

    return done
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    const id = await $.session.id()
    await $.store.delete(PREFIX + id).catch(() => undefined)
    await $.store.delete(REQ + id).catch(() => undefined)

    return next(e)
  })

  on('command.run', { command: 'session-plugins' }, async $ => {
    await refresh($)
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: '세션별 플러그인 패널을 열었어요.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    // 그림을 그릴 수 있는 화면은 스위치 그림, 아니면 글자 스위치로 그린다.
    const Svg = 'Svg' in els ? els.Svg : undefined
    const list = await read($, sessions)
    const withDisabled = await read($, showDisabled)
    const mine = await read($, overrides)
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
          {Object.keys(mine).length > 0 && (
            <Button key="reset" label="이 세션 설정대로 되돌리기" onPress={() => resetHere($)} />
          )}
        </Box>
        {list.length === 0 && <Text dimColor>기록된 세션이 아직 없어요.</Text>}
        {list.map((s, i) => {
          const alive = now - s.seen < ALIVE_MS
          const shown = s.plugins.filter(
            p => withDisabled || p.state !== 'disabled' || p.overridden,
          )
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
              {shown.map((p, j) => {
                const isOn = p.state !== 'disabled'
                const pid = p.id
                const tip = `d${i}-${j}`

                return (
                  <Box flexDirection="column">
                    <Box flexDirection="row" gap={1} alignItems="center">
                      <Text
                        dimColor={p.state === 'disabled'}
                        color={p.state === 'failed' ? 'red' : undefined}
                        hover={{ scope: tip, underline: true }}
                      >
                        {'  '}
                        {p.state === 'enabled' ? '●' : p.state === 'failed' ? '✕' : '○'} {p.name}
                      </Text>
                      <Text dimColor>
                        [{p.scope}]{p.overridden ? ' · 이 세션만' : ''}
                      </Text>
                      {pid !== undefined && alive && (
                        Svg ? (
                          <Button
                            key={`t:${s.id}:${pid}`}
                            plain
                            label={isOn ? `${p.name} 켜짐 (누르면 끄기)` : `${p.name} 꺼짐 (누르면 켜기)`}
                            onPress={() => toggle($, s.id, pid, !isOn)}
                          >
                            <Svg
                              source={isOn ? SWITCH_ON : SWITCH_OFF}
                              alt={isOn ? '켜짐' : '꺼짐'}
                              width={36}
                              height={20}
                            />
                          </Button>
                        ) : (
                          <Button
                            key={`t:${s.id}:${pid}`}
                            plain
                            label={isOn ? '━━● ON' : '●━━ OFF'}
                            dimColor={!isOn}
                            onPress={() => toggle($, s.id, pid, !isOn)}
                          />
                        )
                      )}
                    </Box>
                    <Box display="none" hover={{ scope: tip, display: 'flex' }} paddingLeft={6}>
                      <Text dimColor italic>
                        {p.description ?? '설명이 없는 플러그인이에요.'}
                      </Text>
                    </Box>
                  </Box>
                )
              })}
            </Box>
          )
        })}
      </Box>
    )
  })
}
