import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { KoDescription, PluginRow, SessionRow, ToggleRequest } from '../types'

const SELF = 'session-plugins'
const PANE = 'session-plugins'
const TITLE = '세션별 플러그인'
const PREFIX = 's:'
const REQ = 'req:'
const KO = 'ko:'
/** 이 시간 동안 소식이 없으면 '응답 없음'으로 표시 */
const ALIVE_MS = 3 * 60_000
/** 이 시간이 지나면 목록에서 지움 (비정상 종료된 세션 정리). 살아 있는 세션은 1분마다 다시 기록한다. */
const FORGET_MS = 10 * 60_000
/** 이보다 오래된 켜기/끄기 요청은 버림 */
const REQUEST_TTL_MS = 10 * 60_000
const HEARTBEAT_MS = 60_000
const REFRESH_MS = 5_000

// 필드 모양을 바꾸면 태그를 바꿔서 예전 값을 버린다.
const sessions = atom({ plugin: 'session-plugins', key: 'sessions' } as const, [], {
  shape: 'sessions-5',
})
const showDisabled = atom({ plugin: 'session-plugins', key: 'showDisabled' } as const, false)
const blocked = atom({ plugin: 'session-plugins', key: 'blocked' } as const, [], {
  shape: 'blocked-1',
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
/** 데스크톱 앱이 미리 띄워 두는 예비 세션(`~/.claude/spares/spare-*`). 사람이 쓰는 세션이 아니다. */
const isSpare = (cwd: string) => /[\\/]\.claude[\\/]spares[\\/]/i.test(cwd)

/** 세션에 보이는 플러그인 이름을 enabledPlugins 의 키(`이름@마켓플레이스`)로 바꾼다. */
function pluginId(name: string, keys: readonly string[]): string | undefined {
  if (keys.includes(name)) return name
  return keys.find(k => k.split('@')[0] === name)
}

/** 이 도구 호출이 어느 플러그인 것인지: MCP 도구(`mcp__plugin_<이름>_…`)나 스킬(`<이름>:…`). */
function ownerOf(tool: string, input: Record<string, unknown>, names: readonly string[]) {
  const skill = typeof input.skill === 'string' ? input.skill : undefined
  return names.find(
    n =>
      tool.startsWith(`mcp__plugin_${n}_`) ||
      (tool === 'Skill' && skill !== undefined && skill.startsWith(`${n}:`)),
  )
}

// ── 한국어 설명 ────────────────────────────────────────────────

/** 설치된 플러그인의 plugin.json 에 적힌 원래 설명. */
async function manifestDescriptions($: EngineInterface, ids: Record<string, string>) {
  const out: Record<string, string> = {}
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? (home ? `${home}/.claude` : undefined)
  if (!dir) return out
  let installed: Record<string, { installPath?: string }[]> = {}
  try {
    const text = await $.fs.read(`${dir}/plugins/installed_plugins.json`)
    installed = (JSON.parse(text) as { plugins?: typeof installed }).plugins ?? {}
  } catch {
    return out
  }
  for (const [name, id] of Object.entries(ids)) {
    const path = installed[id]?.[0]?.installPath
    if (!path) continue
    try {
      const manifest = JSON.parse(await $.fs.read(`${path}/.claude-plugin/plugin.json`)) as {
        description?: unknown
      }
      if (typeof manifest.description === 'string' && manifest.description.trim()) {
        out[name] = manifest.description.trim()
      }
    } catch {
      // 읽지 못하면 명령·도구 목록으로 설명을 만든다.
    }
  }
  return out
}

let describing = false

/** 아직 한국어 설명이 없는 플러그인마다 한 번씩 모델에게 한 문장을 받아 저장소에 남긴다. */
async function describeMissing($: EngineInterface, names: readonly string[], ids: Record<string, string>) {
  if (describing) return
  describing = true
  try {
    const todo: string[] = []
    for (const n of names) if ((await $.store.get(KO + n)) === undefined) todo.push(n)
    if (todo.length === 0) return
    const original = await manifestDescriptions($, ids).catch(() => ({}) as Record<string, string>)
    const commands = await $.command.list().catch(() => [])
    const tools = await $.tool.list().catch(() => [])
    for (const n of todo) {
      const source = original[n] ?? ''
      const cmds = commands
        .filter(c => c.plugin === n || c.name.startsWith(`${n}:`))
        .slice(0, 12)
        .map(c => `- /${c.name}: ${c.description}`)
      const mcp = tools
        .filter(t => t.name.startsWith(`mcp__plugin_${n}_`))
        .slice(0, 8)
        .map(t => `- ${t.name}: ${t.description.slice(0, 120)}`)
      const prompt = [
        'Claude Code 플러그인이 하는 일을 한국어 한 문장으로 설명해 줘.',
        '50자 안팎, 존댓말 없이 "~합니다"체 한 문장. 문장만 답하고 따옴표나 머리말은 붙이지 마.',
        `플러그인 이름: ${n}`,
        source ? `원래 설명: ${source}` : '원래 설명: (없음)',
        cmds.length ? `명령·스킬:\n${cmds.join('\n')}` : '',
        mcp.length ? `도구:\n${mcp.join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n')
      const r = await $.model.complete({ model: 'haiku', prompt })
      if (!r.isAnswered) continue
      const text = r.text.replace(/\s+/g, ' ').trim().replace(/^["'“]|["'”]$/g, '')
      if (!text) continue
      const entry: KoDescription = { source, text: text.length > 120 ? text.slice(0, 117) + '…' : text }
      await $.store.set(KO + n, entry)
    }
  } finally {
    describing = false
  }
  await publish($)
  await refresh($)
}

// ── 세션 제목 ───────────────────────────────────────────────────

const TITLE_RE = /"type":"(custom-title|ai-title)","(?:customTitle|aiTitle)":("(?:[^"\\]|\\.)*")/g
const TAIL_BYTES = 256 * 1024
let knownTitle: string | undefined

/** 대화 기록에서 마지막 제목을 찾는다. 사람이 붙인 제목이 자동 제목보다 먼저다. */
function findTitle(text: string): string | undefined {
  let custom: string | undefined
  let ai: string | undefined
  for (const m of text.matchAll(TITLE_RE)) {
    try {
      const value = JSON.parse(m[2] ?? '""') as string
      if (m[1] === 'custom-title') custom = value
      else ai = value
    } catch {
      // 잘린 줄은 건너뛴다.
    }
  }
  return (custom ?? ai)?.trim() || undefined
}

/** 이 세션의 제목: 기록 파일 끝부분을 먼저 보고, 없으면 앞부분을 본다. */
async function sessionTitle($: EngineInterface): Promise<string | undefined> {
  try {
    const { transcriptPath } = await $.session.info()
    if (!transcriptPath) return knownTitle
    const { size } = await $.fs.stat(transcriptPath)
    const offset = Math.max(0, size - TAIL_BYTES)
    const tail = await $.fs.read(transcriptPath, { offset, length: size - offset })
    const found = findTitle(tail)
    if (found) knownTitle = found
    else if (knownTitle === undefined && offset > 0) {
      knownTitle = findTitle(await $.fs.read(transcriptPath, { length: Math.min(size, 4 * 1024 * 1024) }))
    }
  } catch {
    // 읽지 못하면 아는 제목을 그대로 쓴다.
  }
  return knownTitle
}

// ── 기록과 불러오기 ─────────────────────────────────────────────

// 이 세션의 플러그인 목록을 세션들이 함께 쓰는 저장소에 기록한다.
async function publish($: EngineInterface) {
  const id = await $.session.id()
  const cwd = await $.session.cwd()
  if (isSpare(cwd)) {
    await $.store.delete(PREFIX + id)
    return
  }
  const { value } = await $.state.get({ plugin: 'engine', key: 'plugins' })
  const enabled = ((await $.settings.read({ key: 'enabledPlugins' })) ?? {}) as Record<string, unknown>
  const keys = Object.keys(enabled)
  const off = await read($, blocked)
  const list = value ?? []
  const ids: Record<string, string> = {}
  for (const p of list) {
    const pid = pluginId(p.name, keys)
    if (pid) ids[p.name] = pid
  }
  const plugins: PluginRow[] = []
  for (const p of list) {
    const ko = (await $.store.get(KO + p.name)) as KoDescription | undefined
    plugins.push({
      name: p.name,
      scope: p.scope,
      state: p.state,
      blocked: off.includes(p.name),
      canToggle: p.name !== SELF && p.state === 'enabled',
      ...(ko?.text ? { description: ko.text } : {}),
    })
  }
  const title = await sessionTitle($)
  const row: SessionRow = { id, ...(title ? { title } : {}), cwd, plugins, seen: await $.clock.now() }
  await $.store.set(PREFIX + id, row)
  const missing = plugins.filter(p => p.description === undefined).map(p => p.name)
  if (missing.length > 0) void describeMissing($, missing, ids).catch(() => undefined)
}

// 저장소에서 모든 세션을 읽어 패널이 그리는 값으로 옮긴다.
async function refresh($: EngineInterface) {
  const now = await $.clock.now()
  const rows: SessionRow[] = []
  for (const key of await $.store.keys()) {
    if (!key.startsWith(PREFIX)) continue
    const row = (await $.store.get(key)) as SessionRow | undefined
    if (!row || typeof row.seen !== 'number') continue
    if (now - row.seen > FORGET_MS || isSpare(row.cwd)) {
      await $.store.delete(key)
      await $.store.delete(REQ + row.id)
      continue
    }
    // 아직 그 세션이 처리하지 않은 요청이 있으면 미리 반영해서 보여준다.
    const pending = ((await $.store.get(REQ + row.id)) as ToggleRequest[] | undefined) ?? []
    rows.push(
      pending.length === 0
        ? row
        : {
            ...row,
            plugins: row.plugins.map(p => {
              const req = pending.find(r => r.plugin === p.name)
              return req ? { ...p, blocked: req.blocked } : p
            }),
          },
    )
  }
  rows.sort((a, b) => b.seen - a.seen)
  await update($, sessions, () => rows)
}

// ── 켜기 / 끄기 ─────────────────────────────────────────────────

// 이 세션에서 플러그인을 막거나 풀어 준다. 다시 불러오지 않아도 바로 적용된다.
async function applyHere($: EngineInterface, changes: ToggleRequest[]) {
  if (changes.length === 0) return
  await update($, blocked, cur => {
    const next = new Set(cur)
    for (const c of changes) {
      if (c.blocked) next.add(c.plugin)
      else next.delete(c.plugin)
    }
    return [...next].sort()
  })
  await publish($)
  await refresh($)
  const names = changes.map(c => `${c.plugin} ${c.blocked ? '끔' : '켬'}`)
  await $.ui.toast(`이 세션에서: ${names.join(', ')}`)
}

// 막아 둔 플러그인을 모두 풀어 준다.
async function resetHere($: EngineInterface) {
  await update($, blocked, () => [])
  await publish($)
  await refresh($)
  await $.ui.toast('이 세션에서 막아 둔 플러그인을 모두 다시 켰어요')
}

// 토글: 이 세션이면 바로, 다른 세션이면 저장소에 요청을 남긴다.
async function toggle($: EngineInterface, sessionId: string, plugin: string, block: boolean) {
  const at = await $.clock.now()
  if (sessionId === (await $.session.id())) {
    await applyHere($, [{ plugin, blocked: block, at }])
    return
  }
  const key = REQ + sessionId
  const queue = ((await $.store.get(key)) as ToggleRequest[] | undefined) ?? []
  await $.store.set(key, [...queue.filter(r => r.plugin !== plugin), { plugin, blocked: block, at }])
  await refresh($)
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
  await applyHere(
    $,
    queue.filter(r => now - r.at < REQUEST_TTL_MS && typeof r.blocked === 'boolean'),
  )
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

  // 꺼 둔 플러그인의 스킬과 MCP 도구는 이 세션에서 쓰지 못하게 막는다.
  on('tool.call', async ($, e, next) => {
    const off = await read($, blocked)
    if (off.length === 0) return next(e)
    const owner = ownerOf(e.tool, e as unknown as Record<string, unknown>, off)
    if (owner === undefined) return next(e)

    return {
      deny: `${owner} 플러그인은 이 세션에서 꺼져 있어요 (session-plugins). The person turned off the "${owner}" plugin for this session; do not use its skills or tools.`,
    }
  }).catch(($, e, next) => next(e))

  // 꺼 둔 플러그인의 슬래시 명령도 막는다.
  on('command.run', async ($, e, next) => {
    const off = await read($, blocked)
    const owner = off.find(n => e.command.startsWith(`${n}:`))
    if (owner === undefined) return next(e)

    return { text: `/${e.command}: ${owner} 플러그인은 이 세션에서 꺼져 있어요. 패널에서 다시 켜 주세요.` }
  }).catch(($, e, next) => next(e))

  // 모델에게도 어떤 플러그인이 꺼져 있는지 알린다.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const off = await read($, blocked)
    if (off.length === 0) return composed

    return {
      sections: [
        ...composed.sections,
        {
          id: 'session-plugins:off',
          text: `In this session the person turned off these plugins: ${off.join(', ')}. Do not use their skills, tools or commands; calls to them are refused.`,
          scope: 'session' as const,
        },
      ],
    }
  }).catch(($, e, next) => next(e))

  // 플러그인 구성이 바뀌면 바로 다시 기록한다.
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
    const off = await read($, blocked)
    const me = await $.session.id()
    const now = await $.clock.now()
    const width = Math.max(30, (e.props as { bodyColumns?: number }).bodyColumns ?? 60)
    const totalOn = list.reduce(
      (n, s) => n + s.plugins.filter(p => p.state === 'enabled' && !p.blocked).length,
      0,
    )

    const meter = (lit: number, all: number) => {
      const cells = 12
      const filled = all === 0 ? 0 : Math.round((lit / all) * cells)
      return '▰'.repeat(filled) + '▱'.repeat(cells - filled)
    }

    return (
      <Box flexDirection="column" gap={1}>
        {/* 머리말 */}
        <Box flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Text bold color="claude">
              ◆ 세션별 플러그인
            </Text>
            <Text dimColor>
              세션 {list.length} · 켜짐 {totalOn}
            </Text>
          </Box>
          <Text dimColor>스위치로 그 세션에서만 끄고 켜요 · 이름에 마우스를 올리면 설명</Text>
        </Box>

        <Box flexDirection="row" gap={1}>
          <Button
            key="toggle-disabled"
            dimColor
            label={withDisabled ? '◐ 꺼진 것 숨기기' : '◑ 꺼진 것도 보기'}
            onPress={() => update($, showDisabled, v => !v)}
          />
          <Button key="refresh" dimColor label="↻ 새로고침" onPress={() => refresh($)} />
          {off.length > 0 && (
            <Button key="reset" variant="primary" label="⏻ 이 세션 모두 다시 켜기" onPress={() => resetHere($)} />
          )}
        </Box>

        {list.length === 0 && <Text dimColor>기록된 세션이 아직 없어요.</Text>}

        {/* 세션 카드 */}
        {list.map((s, i) => {
          const alive = now - s.seen < ALIVE_MS
          const isMe = s.id === me
          // 켜진 것을 먼저, 꺼진 것(설정·이 세션·실패)은 아래로. 각각 이름 ABC 순.
          const shown = s.plugins
            .filter(p => withDisabled || p.state !== 'disabled')
            .sort(
              (a, b) =>
                Number(a.state !== 'enabled' || a.blocked) - Number(b.state !== 'enabled' || b.blocked) ||
                a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }),
            )
          const onCount = s.plugins.filter(p => p.state === 'enabled' && !p.blocked).length
          const name = s.title ?? folderName(s.cwd)

          return (
            <Box
              flexDirection="column"
              borderStyle="round"
              borderColor={isMe ? 'claude' : 'subtle'}
              paddingX={1}
            >
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text bold wrap="truncate-end">
                  {name}
                </Text>
                <Text color={alive ? 'success' : 'inactive'}>{alive ? '● 실행 중' : '○ 응답 없음'}</Text>
              </Box>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text dimColor wrap="truncate-end">
                  {isMe ? '이 세션 · ' : ''}#{shortId(s.id)} · {folderName(s.cwd)}
                </Text>
                <Text dimColor>
                  <Text color={isMe ? 'claude' : 'suggestion'}>{meter(onCount, s.plugins.length)}</Text> {onCount}/
                  {s.plugins.length}
                </Text>
              </Box>
              <Text color="subtle">{'─'.repeat(Math.max(10, width - 6))}</Text>

              {shown.length === 0 && <Text dimColor>켜진 플러그인이 없어요.</Text>}
              {shown.map((p, j) => {
                const isOn = p.state === 'enabled' && !p.blocked
                const tip = `d${i}-${j}`
                const dot =
                  p.state === 'failed' ? '✕' : p.state === 'disabled' ? '○' : p.blocked ? '◌' : '●'
                const dotColor =
                  p.state === 'failed'
                    ? 'error'
                    : p.state === 'disabled'
                      ? 'inactive'
                      : p.blocked
                        ? 'warning'
                        : 'success'
                const note =
                  p.state === 'failed'
                    ? '불러오기 실패'
                    : p.state === 'disabled'
                      ? '설정에서 꺼짐'
                      : p.blocked
                        ? '이 세션에서 꺼짐'
                        : undefined

                return (
                  <Box flexDirection="column">
                    <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                      <Box flexDirection="row" gap={1} flexShrink={1}>
                        <Text color={dotColor}>{dot}</Text>
                        <Text
                          dimColor={!isOn}
                          wrap="truncate-end"
                          hover={{ scope: tip, underline: true, color: 'claude' }}
                        >
                          {p.name}
                        </Text>
                        <Text color="subtle">{p.scope}</Text>
                        {note !== undefined && <Text color={dotColor}>· {note}</Text>}
                      </Box>
                      {p.canToggle && alive && (
                        Svg ? (
                          <Button
                            key={`t:${s.id}:${p.name}`}
                            plain
                            label={isOn ? `${p.name} 켜짐 (누르면 끄기)` : `${p.name} 꺼짐 (누르면 켜기)`}
                            onPress={() => toggle($, s.id, p.name, isOn)}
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
                            key={`t:${s.id}:${p.name}`}
                            plain
                            label={isOn ? '━━● ON ' : '●━━ OFF'}
                            dimColor={!isOn}
                            onPress={() => toggle($, s.id, p.name, isOn)}
                          />
                        )
                      )}
                    </Box>
                    <Box display="none" hover={{ scope: tip, display: 'flex' }} paddingLeft={2}>
                      <Text color="suggestion" italic>
                        ↳ {p.description ?? '설명을 만드는 중이에요…'}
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
