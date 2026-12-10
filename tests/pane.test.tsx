import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'session-plugins',
  component: 'Pane',
  requestId: 'session-plugins',
  props: {
    title: '세션별 플러그인',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

test('다른 세션이 남긴 기록과 이 세션의 플러그인을 모두 보여준다', async ($, on) => {
  const store: Record<string, unknown> = {
    's:other-session-0000': {
      id: 'other-session-0000',
      cwd: 'C:/work/api',
      plugins: [{ name: 'figma', scope: 'user', state: 'enabled' }],
      seen: Date.now(),
    },
  }
  on('command.register', () => ({ value: { command: 'session-plugins' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: 'this-session-1111' }))
  on('session.cwd', () => ({ value: 'C:/work/web' }))
  const state: Record<string, { value: unknown; version: number }> = {}
  on('state.get', (_, e) =>
    (e.plugin as string) === 'engine'
      ? {
          value: {
            value: [
              { name: 'superpowers', scope: 'user', state: 'enabled' },
              { name: 'design', scope: 'user', state: 'disabled' },
              { name: 'Figma', scope: 'user', state: 'enabled' },
              { name: 'context7', scope: 'user', state: 'enabled' },
            ],
            version: 1,
          },
        }
      : { value: state[e.key] ?? { value: undefined, version: 0 } },
  )
  on('state.set', (_, e) => {
    const version = (state[e.key]?.version ?? 0) + 1
    state[e.key] = { value: e.value, version }
    return { value: { isSet: true, version } }
  })
  on('settings.read', () => ({ value: { enabledPlugins: {} } }))
  on('clock.now', () => ({ value: Date.now() }))
  on('clock.every', () => ({ value: undefined }))
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('store.get', (_, e) => ({ value: store[e.key] }))
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // 대화 기록 끝부분에 사람이 붙인 세션 제목이 있다.
  const transcript =
    '{"type":"ai-title","aiTitle":"자동 제목","sessionId":"x"}\n' +
    '{"type":"custom-title","customTitle":"결제 \\"버그\\" 고치기","sessionId":"x"}\n'
  on('session.info', () => ({ value: { transcriptPath: 'C:/t/x.jsonl' } }))
  on('fs.stat', () => ({ value: { kind: 'file', size: transcript.length, mtimeMs: 0, isLink: false } }))
  on('fs.read', () => ({ value: transcript }))

  await $.session.start({ cwd: 'C:/work/web', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /superpowers/ }))?.text).toBe('superpowers')
    expect(await ui.find({ type: 'Text', text: /figma/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /이 세션/ })).toBeTruthy()
    // 세션 카드 제목은 세션 제목, 없으면 폴더 이름
    expect((await ui.find({ type: 'Text', text: /고치기/ }))?.text).toBe('결제 "버그" 고치기')
    expect((await ui.find({ type: 'Text', text: /^api$/ }))?.text).toBe('api')
    // 꺼진 플러그인은 기본으로 숨긴다
    expect(await ui.find({ type: 'Text', text: /design/ })).toBeFalsy()
    await ui.unmount()
  }

  // 꺼진 것도 보이게 하면: 켜진 것 ABC 순, 꺼진 것은 맨 아래
  {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'toggle-disabled' })
    await ui.unmount()
    const shown = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const names = (await shown.findAll({ type: 'Text', text: /^(superpowers|design|Figma|context7)$/ })).map(t => t.text)
    expect(names).toEqual(['context7', 'Figma', 'superpowers', 'design'])
    await shown.unmount()
  }
})

test('예비 세션과 오래 응답 없는 세션은 목록에서 지운다', async ($, on) => {
  const now = Date.now()
  const row = (id: string, cwd: string, seen: number) => ({
    id,
    cwd,
    plugins: [{ name: 'figma', scope: 'user', state: 'enabled' }],
    seen,
  })
  const store: Record<string, unknown> = {
    's:spare-aaaa': row('spare-aaaa', 'C:\\Users\\u\\.claude\\spares\\spare-DxiIgF', now),
    's:stale-bbbb': row('stale-bbbb', 'C:/work/old', now - 11 * 60_000),
    's:alive-cccc': row('alive-cccc', 'C:/work/api', now - 60_000),
  }
  on('command.register', () => ({ value: { command: 'session-plugins' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: 'this-session-1111' }))
  // 이 세션 자신도 예비 세션이면 기록하지 않는다.
  on('session.cwd', () => ({ value: 'C:\\Users\\u\\.claude\\spares\\spare-3kIsUS' }))
  on('state.get', () => ({ value: { value: undefined, version: 0 } }))
  on('state.set', () => ({ value: { isSet: true, version: 1 } }))
  on('settings.read', () => ({ value: { enabledPlugins: {} } }))
  on('clock.now', () => ({ value: now }))
  on('clock.every', () => ({ value: undefined }))
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('store.get', (_, e) => ({ value: store[e.key] }))
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    delete store[e.key]
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: 'C:/work/web', surface: 'desktop', isInteractive: true })

  expect(Object.keys(store).filter(k => k.startsWith('s:'))).toEqual(['s:alive-cccc'])
})
