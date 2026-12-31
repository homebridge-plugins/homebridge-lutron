import { flushPromises, openPage } from '@bwp91/plugin-ui-kit/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ui from './main.js'

const inventory = vi.fn<(body: any) => any>()

function secret(bridgeid: string) {
  return {
    bridgeid,
    ca: 'ca',
    cert: 'cert',
    key: 'key',
  }
}
const pico = { name: 'Basement Pico', serial: '222', type: 'Pico3Button' }
const lamp = { name: 'Attic Lamp', serial: '111', type: 'WallDimmer' }

beforeEach(() => {
  inventory.mockReset()
  inventory.mockResolvedValue([pico, lamp])
})

afterEach(() => {
  document.body.innerHTML = ''
})

/** Opens the My Devices tab, with the bridges that are in the network. */
async function open(options?: Record<string, any>, { inNetwork = ['0AB1'], paired = ['0ab1'] } = {}) {
  const config = {
    name: 'Lutron',
    secrets: paired.map(secret),
    ...(options && { options }),
  }
  const opened = await openPage(ui, {
    config,
    requests: {
      '/connect': () => undefined,
      '/inventory': inventory,
      '/search': () => undefined,
    },
  }, 'LutronCasetaLeap')
  for (const [i, bridgeid] of inNetwork.entries()) {
    opened.host.dispatchEvent(new MessageEvent('discovered', {
      data: { bridgeid, ipAddr: `192.168.1.${i + 1}`, systype: 'SmartBridge' },
    }))
  }
  await flushPromises()
  await opened.click('My Devices')
  const rows = () => opened.page.findAll('li').filter(row => row.isVisible())
  return {
    ...opened,
    config,
    /** Each row as "[x] text". */
    list: () => rows().map(row => `[${(row.find('input').element as HTMLInputElement).checked
      ? 'x'
      : ' '}] ${row.text().replace(/\s+/g, ' ')}`),
    savedOptions: () => opened.host.save()[0].options,
    tick: async (name: string, isOn: boolean) => {
      await rows().find(row => row.text().includes(name))!.find('input').setValue(isOn)
      await flushPromises()
    },
  }
}

describe('the devices tab', () => {
  it('shows no list and changes nothing for a user who never chose devices', async () => {
    const { config, host, page, text } = await open()
    expect(text()).toContain('All devices that the plugin supports go to Apple Home')
    expect(page.findAll('button').some(button => button.text() === 'Find Devices')).toBe(false)
    expect(host.save()).toEqual([
      { platform: 'LutronCasetaLeap', ...config },
    ])
  })

  it('saves the ticked devices, and keeps the other options', async () => {
    const { click, list, savedOptions, tick } = await open({ filterPico: true })
    await click('Only selected')
    await click('Find Devices')
    expect(inventory.mock.calls).toEqual([
      [
        {
          bridgeid: '0AB1',
          ipAddr: '192.168.1.1',
          secrets: secret('0ab1'),
        },
      ],
    ])
    expect(list()).toEqual(['[ ] Attic Lamp WallDimmer · 111', '[ ] Basement Pico Pico3Button · 222'])
    await tick('Basement Pico', true)
    expect(savedOptions()).toEqual({
      filterPico: true,
      deviceExposureMode: 'include',
      deviceSerials: ['222'],
    })
    await tick('Attic Lamp', true)
    await tick('Basement Pico', false)
    expect(savedOptions().deviceSerials).toEqual(['111'])
  })

  it('warns when only selected devices are used and none is selected', async () => {
    const { click, text, tick } = await open()
    const warning = 'all your Lutron devices are removed from Apple Home'
    await click('Only selected')
    expect(text()).toContain(warning)
    await click('Find Devices')
    await tick('Attic Lamp', true)
    expect(text()).not.toContain(warning)
    expect(text()).toContain('1 selected. Only these devices go to Apple Home.')
    await tick('Attic Lamp', false)
    expect(text()).toContain(warning)
    await click('All except selected')
    expect(text()).not.toContain(warning)
  })

  it('knows saved serial numbers in each form that the plugin takes', async () => {
    const { click, list, savedOptions, tick } = await open({
      deviceExposureMode: 'exclude',
      deviceSerials: [' 00111 ', 222],
    })
    await click('Find Devices')
    expect(list().map(row => row.slice(0, 3))).toEqual(['[x]', '[x]'])
    await tick('Attic Lamp', false)
    expect(savedOptions().deviceSerials).toEqual([222])
  })

  it('keeps showing a selected device that is not found, until it is unticked', async () => {
    const { click, list, savedOptions, tick } = await open({
      deviceExposureMode: 'include',
      deviceSerials: ['999', 'abc'],
    })
    expect(list()).toEqual([
      '[x] 999 Selected before, and not found yet',
      '[x] abc Not a serial number. The plugin finds no devices until you untick this.',
    ])
    await click('Find Devices')
    expect(list()).toHaveLength(4)
    await tick('abc', false)
    expect(savedOptions().deviceSerials).toEqual(['999'])
  })

  it('keeps the selection when the user goes back to all devices', async () => {
    const { click, savedOptions } = await open({
      deviceExposureMode: 'include',
      deviceSerials: ['111'],
    })
    await click('All')
    expect(savedOptions()).toEqual({
      deviceExposureMode: 'all',
      deviceSerials: ['111'],
    })
  })

  it('says it when the type of a device is excluded in the settings', async () => {
    const { click, list } = await open({
      deviceExposureMode: 'include',
      excludedDeviceTypes: ['WallDimmer'],
    })
    await click('Find Devices')
    expect(list()[0]).toContain('This device type is excluded in the Settings tab.')
    expect(list()[1]).not.toContain('excluded')
  })
})

describe('finding devices', () => {
  it('shows the devices of the other bridges when one gives an error or is not in the network', async () => {
    inventory.mockImplementation(({ bridgeid }) => bridgeid === '0AB1'
      ? Promise.reject(new Error('Inventory timed out'))
      : [lamp])
    const { click, list, text } = await open({ deviceExposureMode: 'include' }, {
      inNetwork: ['0AB1', '0AB2'],
      paired: ['0AB1', '0AB2', '0AB3'],
    })
    await click('Find Devices')
    expect(list()).toEqual(['[ ] Attic Lamp WallDimmer · 111'])
    expect(text()).toContain('Bridge 0AB1 did not give its devices: Inventory timed out')
    expect(text()).toContain('Bridge 0AB3 is not found in your network yet.')
  })

  it('keeps the devices of the last search when a bridge does not answer any more', async () => {
    const { click, list, text } = await open({ deviceExposureMode: 'include' })
    await click('Find Devices')
    inventory.mockRejectedValue(new Error('no route'))
    await click('Find Devices')
    expect(list()).toHaveLength(2)
    expect(text()).toContain('did not give its devices: no route')
    inventory.mockResolvedValue([])
    await click('Find Devices')
    expect(text()).not.toContain('no route')
  })

  it('sends a user without a paired bridge to the bridges', async () => {
    const { click, text } = await open({ deviceExposureMode: 'include' }, { paired: [] })
    await click('Find Devices')
    expect(text()).toContain('No bridge is paired yet.')
    expect(inventory).not.toHaveBeenCalled()
  })
})
