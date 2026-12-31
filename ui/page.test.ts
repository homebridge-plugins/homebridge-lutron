import { flushPromises, openPage } from '@bwp91/plugin-ui-kit/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ui from './main.js'
import sample from './sample.js'

const associate = vi.fn<(body: any) => any>()
const connect = vi.fn<(body: any) => any>()
const never = () => new Promise(() => {})

const [known] = sample.config.secrets
const secrets = {
  bridgeid: '0456CDEF',
  ca: 'new ca',
  cert: 'new cert',
  key: 'new key',
}

beforeEach(() => {
  associate.mockReset()
  connect.mockReset()
  vi.useFakeTimers({
    toFake: ['clearTimeout', 'setTimeout'],
  })
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

async function open(config: any = sample.config) {
  const opened = await openPage(ui, {
    config,
    requests: {
      '/associate': associate,
      '/connect': connect,
      '/search': () => undefined,
    },
  }, 'LutronCasetaLeap')
  const push = async (name: string, data: any) => {
    opened.host.dispatchEvent(new MessageEvent(name, { data }))
    await flushPromises()
  }
  return {
    ...opened,
    push,
    discover: (bridgeid: string, ipAddr = '192.168.1.10') => push('discovered', { bridgeid, ipAddr, systype: 'SmartBridge' }),
    cards: () => opened.page.findAll('section').map(card => card.text()),
    wait: async (ms: number) => {
      vi.advanceTimersByTime(ms)
      await flushPromises()
    },
  }
}

describe('the settings page', () => {
  it('keeps all settings as they were when a user looks around and saves', async () => {
    const { click, discover, host } = await open()
    await discover('0123ABCD')
    for (const { label } of [...ui.tabs, ui.tabs[1]]) {
      await click(label)
    }
    expect(host.save()).toEqual([
      { platform: 'LutronCasetaLeap', ...sample.config },
    ])
  })

  it('brings a new user to the bridges', async () => {
    const { click, host, text } = await open(undefined as any).then(() => openPage(ui, {
      requests: {
        '/search': () => undefined,
      },
    }, 'LutronCasetaLeap'))
    expect(text()).toContain('press the button on the back of the bridge')
    await click('Continue →')
    expect(text()).toContain('Searching for bridges...')
    expect(host.save()).toEqual([
      { platform: 'LutronCasetaLeap', name: 'Lutron' },
    ])
  })
})

describe('a bridge that was paired before', () => {
  it('is connected with its keys, also when the id is written in small letters', async () => {
    const { cards, discover } = await open()
    await discover('0123ABCD')
    expect(connect.mock.calls).toEqual([
      [
        { bridgeid: '0123ABCD', ipAddr: '192.168.1.10', secrets: known },
      ],
    ])
    expect(cards()).toHaveLength(1)
    expect(cards()[0]).toContain('SmartBridge 0123ABCD')
    expect(cards()[0]).toContain('Connected')
  })

  it('is shown once, with its new address, and is connected there', async () => {
    connect.mockImplementationOnce(never)
    const { cards, discover } = await open()
    await discover('0123ABCD', '192.168.1.10')
    await discover('0123ABCD', '192.168.1.20')
    expect(cards()).toHaveLength(1)
    expect(cards()[0]).toContain('192.168.1.20')
    expect(cards()[0]).not.toContain('192.168.1.10')
    expect(connect).toHaveBeenLastCalledWith({ bridgeid: '0123ABCD', ipAddr: '192.168.1.20', secrets: known })
  })

  it('can be tried again after an error', async () => {
    connect.mockRejectedValueOnce(new Error('no route'))
    const { cards, click, discover, host } = await open()
    await discover('0123ABCD')
    expect(cards()[0]).toContain('Connection failed')
    expect(host.toasts).toEqual([
      { type: 'error', message: 'Connection failed: no route', title: undefined },
    ])
    await click('Retry')
    expect(cards()[0]).toContain('Connected')
  })

  it('says after 5 seconds that there is no answer, and still takes a late one', async () => {
    let answer: (value?: unknown) => void = () => {}
    connect.mockImplementation(() => new Promise(resolve => answer = resolve))
    const { cards, discover, host, wait } = await open()
    await discover('0123ABCD')
    await wait(4900)
    expect(cards()[0]).toContain('Connecting...')
    await wait(200)
    expect(cards()[0]).toContain('Connection failed')
    expect(host.toasts.at(-1)!.message).toBe('Connection failed: Connection timed out')
    answer()
    await flushPromises()
    expect(cards()[0]).toContain('Connected')
  })

  it.each([
    [
      'when it is connected',
      () => undefined,
    ],
    [
      'when the connection failed',
      () => Promise.reject(new Error('no route')),
    ],
  ])('loses its keys with Reset, and nothing else, %s', async (_name, answer) => {
    connect.mockImplementation(answer)
    const other = { ...secrets, bridgeid: '0999' }
    const { cards, click, discover, host } = await open({
      ...sample.config,
      secrets: [known, other],
    })
    await discover('0123ABCD')
    await click('Reset')
    expect(cards()[0]).toContain('Not paired')
    expect(host.save()).toEqual([
      {
        platform: 'LutronCasetaLeap',
        ...sample.config,
        secrets: [other],
      },
    ])
  })
})

describe('a new bridge', () => {
  it('is paired after the button was pressed, and keeps all other settings', async () => {
    associate.mockImplementation(never)
    const { cards, click, discover, host, push } = await open()
    await discover('0456CDEF', '192.168.1.11')
    expect(cards()[0]).toContain('Not paired')
    expect(connect).not.toHaveBeenCalled()
    await click('Associate')
    expect(associate.mock.calls).toEqual([
      [
        { bridgeid: '0456CDEF', ipAddr: '192.168.1.11' },
      ],
    ])
    expect(cards()[0]).toContain('Press the button on the back of the bridge within 30 seconds...')
    host.typeInForm(config => config.options.filterPico = false)

    await push('associated', { bridgeid: '0456CDEF', ipAddr: '192.168.1.11', secrets })
    expect(connect).toHaveBeenLastCalledWith({ bridgeid: '0456CDEF', ipAddr: '192.168.1.11', secrets })
    expect(cards()[0]).toContain('Connected')
    expect(host.save()).toEqual([
      {
        platform: 'LutronCasetaLeap',
        ...sample.config,
        options: { ...sample.config.options, filterPico: false },
        secrets: [known, secrets],
      },
    ])
  })

  it('works for a user without any settings yet', async () => {
    const { discover, host, push } = await open({ name: 'Lutron' })
    await discover('0456CDEF')
    await push('associated', { bridgeid: '0456CDEF', ipAddr: '192.168.1.11', secrets })
    expect(host.save()).toEqual([
      {
        platform: 'LutronCasetaLeap',
        name: 'Lutron',
        secrets: [secrets],
      },
    ])
  })

  it('replaces old keys of the same bridge', async () => {
    const { discover, host, push } = await open()
    await discover('0123ABCD')
    await push('associated', {
      bridgeid: '0123ABCD',
      ipAddr: '192.168.1.10',
      secrets: { ...secrets, bridgeid: '0123ABCD' },
    })
    expect(host.save()[0].secrets).toEqual([
      { ...secrets, bridgeid: '0123ABCD' },
    ])
  })

  it('can be tried again when nobody pressed the button, with one message', async () => {
    let refuse: (error: Error) => void = () => {}
    associate.mockImplementation(() => new Promise((_, reject) => refuse = reject))
    const { cards, click, discover, host, wait } = await open()
    await discover('0456CDEF')
    await click('Associate')
    await wait(30000)
    refuse(new Error('timed out'))
    await flushPromises()
    expect(cards()[0]).toContain('Not paired')
    expect(host.toasts).toEqual([
      { type: 'error', message: 'Association with bridge 0456CDEF timed out.', title: undefined },
    ])
    await click('Associate')
    expect(associate).toHaveBeenCalledTimes(2)
  })

  it('says why it could not be paired', async () => {
    associate.mockRejectedValue(new Error('Initial associate failed!'))
    const { cards, click, discover, host } = await open()
    await discover('0456CDEF')
    await click('Associate')
    expect(cards()[0]).toContain('Not paired')
    expect(host.toasts).toEqual([
      { type: 'error', message: 'Initial associate failed!', title: 'Error' },
    ])
  })
})
