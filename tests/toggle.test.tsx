import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'session-plugins',
  component: 'Pane',
  requestId: 'session-plugins',
  props: {
    title: '세션별 플러그인',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const ME = 'this-session-1111'
const OTHER = 'other-session-0000'

// 엔진 자리에 서는 훅들: 상태·저장소·설정·명령을 흉내 낸다.
function engine(on: On) {
  const store: Record<string, unknown> = {
    ['s:' + OTHER]: {
      id: OTHER,
      cwd: 'C:/work/api',
      plugins: [{ name: 'figma', scope: 'user', state: 'enabled', id: 'figma@market' }],
      seen: Date.now(),
    },
  }
  const state: Record<string, { value: unknown; version: number }> = {}
  const commands: string[] = []
  const versions: Record<string, number> = {}

  on('command.register', () => ({ value: { command: 'session-plugins' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.id', () => ({ value: ME }))
  on('session.cwd', () => ({ value: 'C:/work/web' }))
  on('clock.now', () => ({ value: Date.now() }))
  on('clock.every', () => ({ value: undefined }))
  on('settings.read', () => ({
    value: { enabledPlugins: { 'superpowers@market': true, 'session-plugins@market': true } },
  }))
  on('state.get', (_, e) =>
    (e.plugin as string) === 'engine'
      ? {
          value: {
            value: [
              { name: 'superpowers', scope: 'user', state: 'enabled' },
              { name: 'session-plugins', scope: 'user', state: 'enabled' },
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
  on('store.keys', () => ({ value: Object.keys(store) }))
  on('store.get', (_, e) => ({ value: store[e.key] }))
  on('store.set', (_, e) => {
    store[e.key] = e.value
    versions[e.key] = (versions[e.key] ?? 0) + 1
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    delete store[e.key]
    return { value: undefined }
  })
  on('command.run', (_, e) => {
    commands.push(e.command)
    return { text: '' }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  return { store, commands }
}

test('이 세션의 플러그인을 끄면 이 세션 설정에만 덮어쓰고 다시 불러온다', async ($, on) => {
  const { store, commands } = engine(on)
  await $.session.start({ cwd: 'C:/work/web', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // 모드 자신에게는 끄기 버튼이 없다
  expect(await ui.find({ key: `t:${ME}:session-plugins@market` })).toBeFalsy()
  await ui.press({ key: `t:${ME}:superpowers@market` })
  await ui.unmount()

  expect(commands).toContain('reload-plugins')
  const row = store['s:' + ME] as { plugins: { id?: string; overridden?: boolean }[] }
  expect(row.plugins.find(p => p.id === 'superpowers@market')?.overridden).toBe(true)
})

test('다른 세션의 플러그인을 끄면 그 세션 앞으로 요청을 남긴다', async ($, on) => {
  const { store, commands } = engine(on)
  await $.session.start({ cwd: 'C:/work/web', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: `t:${OTHER}:figma@market` })
  await ui.unmount()

  expect(commands).not.toContain('reload-plugins')
  const queue = store['req:' + OTHER] as { plugin: string; enabled: boolean }[]
  expect(queue[0]).toMatchObject({ plugin: 'figma@market', enabled: false })
})

test('토글 스위치와 마우스를 올리면 보이는 한 문장 설명을 모든 화면에서 그린다', async ($, on) => {
  engine(on)
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:/Users/me' : undefined }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('installed_plugins.json')) {
      return {
        value: JSON.stringify({
          plugins: { 'superpowers@market': [{ installPath: 'C:/plugins/superpowers' }] },
        }),
      }
    }
    if (e.path.replace(/\\/g, '/') === 'C:/plugins/superpowers/.claude-plugin/plugin.json') {
      return {
        value: JSON.stringify({
          description: 'Core skills for planning and debugging. Second sentence here.',
        }),
      }
    }
    throw new Error('missing ' + e.path)
  })
  await $.session.start({ cwd: 'C:/work/web', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: `t:${ME}:superpowers@market` })).toBeTruthy()
    const desc = await ui.find({ type: 'Text', text: /Core skills/ })
    expect(desc?.text).toBe('Core skills for planning and debugging.')
    await ui.unmount()
  }
})
