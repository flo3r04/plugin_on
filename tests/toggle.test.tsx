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

// 엔진 자리에 서는 훅들: 상태·저장소·설정·명령·모델을 흉내 낸다.
function engine(on: On) {
  const store: Record<string, unknown> = {
    ['s:' + OTHER]: {
      id: OTHER,
      cwd: 'C:/work/api',
      plugins: [{ name: 'figma', scope: 'user', state: 'enabled', canToggle: true }],
      seen: Date.now(),
    },
    'ko:superpowers': { source: 'Core skills.', text: '계획과 디버깅을 돕는 핵심 스킬을 제공합니다.' },
  }
  const state: Record<string, { value: unknown; version: number }> = {}
  const commands: string[] = []
  const prompts: string[] = []

  on('command.register', () => ({ value: { command: 'session-plugins' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.id', () => ({ value: ME }))
  on('session.cwd', () => ({ value: 'C:/work/web' }))
  on('clock.now', () => ({ value: Date.now() }))
  on('clock.every', () => ({ value: undefined }))
  on('env.get', () => ({ value: undefined }))
  on('command.list', () => ({ value: [] }))
  on('tool.list', () => ({ value: [] }))
  on('model.complete', (_, e) => {
    prompts.push(typeof e.prompt === 'string' ? e.prompt : '')
    return {
      value: {
        isAnswered: true,
        text: '"슬롭 패턴을 찾아 고칩니다."',
        usage: { input_tokens: 1, output_tokens: 1 },
        model: 'haiku',
      },
    } as never
  })
  on('settings.read', () => ({
    value: { enabledPlugins: { 'superpowers@market': true, 'session-plugins@market': true } },
  }))
  on('state.get', (_, e) =>
    (e.plugin as string) === 'engine'
      ? {
          value: {
            value: [
              { name: 'superpowers', scope: 'user', state: 'enabled' },
              { name: 'slop-patterns', scope: 'user', state: 'enabled' },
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
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    delete store[e.key]
    return { value: undefined }
  })
  on('command.run', (_, e) => {
    commands.push(e.command)
    return { text: 'ran' }
  })
  on('tool.call', () => ({ result: {} }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  return { store, commands, prompts }
}

// 백그라운드 설명 만들기가 끝날 때까지 기다린다.
const settle = () => new Promise(resolve => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(() => resolve(undefined), 50))

test('이 세션에서 끄면 다시 불러오지 않고 그 플러그인의 스킬·명령을 막는다', async ($, on) => {
  const { store, commands } = engine(on)
  await $.session.start({ cwd: 'C:/work/web', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // 모드 자신에게는 스위치가 없다
  expect(await ui.find({ key: `t:${ME}:session-plugins` })).toBeFalsy()
  await ui.press({ key: `t:${ME}:superpowers` })
  await ui.unmount()

  expect(commands).not.toContain('reload-plugins')
  const row = store['s:' + ME] as { plugins: { name: string; blocked?: boolean }[] }
  expect(row.plugins.find(p => p.name === 'superpowers')?.blocked).toBe(true)

  const skill = await $.tool.call({ tool: 'Skill', skill: 'superpowers:brainstorming' } as never)
  expect((skill as { deny?: string }).deny).toContain('superpowers')
  const other = await $.tool.call({ tool: 'Skill', skill: 'slop-patterns:check-ui' } as never)
  expect((other as { deny?: string }).deny).toBeUndefined()

  const cmd = await $.command.run({ command: 'superpowers:brainstorm' } as never)
  expect((cmd as { text?: string }).text).toContain('꺼져 있어요')
  expect(commands).not.toContain('superpowers:brainstorm')

  // 다시 켜면 풀린다
  const ui2 = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui2.press({ key: `t:${ME}:superpowers` })
  await ui2.unmount()
  const again = await $.tool.call({ tool: 'Skill', skill: 'superpowers:brainstorming' } as never)
  expect((again as { deny?: string }).deny).toBeUndefined()
})

test('다른 세션의 플러그인을 끄면 그 세션 앞으로 요청을 남기고 패널에 바로 보인다', async ($, on) => {
  const { store } = engine(on)
  await $.session.start({ cwd: 'C:/work/web', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: `t:${OTHER}:figma` })
  const queue = store['req:' + OTHER] as { plugin: string; blocked: boolean }[]
  expect(queue[0]).toMatchObject({ plugin: 'figma', blocked: true })
  await ui.unmount()
  const after = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await after.find({ type: 'Text', text: /이 세션에서 꺼짐/ }))?.text).toContain('이 세션에서 꺼짐')
  await after.unmount()
})

test('한국어 설명: 저장된 것은 그대로, 없는 것은 모델로 한 번 만들어 남긴다', async ($, on) => {
  const { store, prompts } = engine(on)
  await $.session.start({ cwd: 'C:/work/web', surface: 'desktop', isInteractive: true })
  await settle()

  // 설명이 없던 두 플러그인만 한 번씩 만든다 (이미 있는 superpowers 는 건너뜀)
  expect(prompts.length).toBe(2)
  expect(prompts.some(p => p.includes('slop-patterns'))).toBe(true)
  expect(store['ko:slop-patterns']).toMatchObject({ text: '슬롭 패턴을 찾아 고칩니다.' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: `t:${ME}:superpowers` })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /계획과 디버깅/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /슬롭 패턴을 찾아/ })).toBeTruthy()
    await ui.unmount()
  }
})
