import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { handlers, connect, close, getDeviceInfo, pushEvent } = vi.hoisted(() => ({
  handlers: new Map<string, (params: unknown) => Promise<unknown>>(),
  connect: vi.fn(),
  close: vi.fn(),
  getDeviceInfo: vi.fn(),
  pushEvent: vi.fn(),
}))

vi.mock('@homebridge/plugin-ui-utils', () => ({
  HomebridgePluginUiServer: class {
    pushEvent = pushEvent
    onRequest(path: string, handler: (params: unknown) => Promise<unknown>) {
      handlers.set(path, handler)
    }

    ready() {}
  },
}))

vi.mock('@homebridge-plugins/lutron-leap', () => ({
  LEAP_PORT: 8081,
  BridgeFinder: class { on() {} },
  LeapClient: class {
    connect() { return connect() }
    close() { close() }
  },
  SmartBridge: class {
    constructor(_id: string, private client: { close: () => void }) {}
    getDeviceInfo = getDeviceInfo
    close() { this.client.close() }
  },
  PairingClient: class {},
}))

await import('./server.js')

const params = {
  bridgeid: 'ABC',
  ipAddr: '192.0.2.1',
  secrets: { key: 'test-key', cert: 'test-cert', ca: 'test-ca' },
}
const readInventory = () => handlers.get('/inventory')!(params)

beforeEach(() => {
  vi.resetAllMocks()
  connect.mockResolvedValue(undefined)
})
afterEach(() => vi.useRealTimers())

describe('settings device inventory', () => {
  it('returns device labels and canonical serials and closes the bridge', async () => {
    getDeviceInfo.mockResolvedValue([
      { Name: 'Bridge', DeviceType: 'SmartBridge', SerialNumber: 1 },
      {
        FullyQualifiedName: ['Basement', 'Pico'],
        DeviceType: 'Pico2Button',
        SerialNumber: '00123',
        ButtonGroups: [],
      },
      { Name: 'Hall Pico', DeviceType: 'Pico3Button', SerialNumber: 456 },
      { Name: 'Missing serial', DeviceType: 'WallSwitch' },
    ])
    await expect(readInventory()).resolves.toEqual([
      { name: 'Basement Pico', type: 'Pico2Button', serial: '123' },
      { name: 'Hall Pico', type: 'Pico3Button', serial: '456' },
    ])
    expect(close).toHaveBeenCalledOnce()
    expect(pushEvent).not.toHaveBeenCalled()
  })

  it('closes the client if authentication fails before the inventory read', async () => {
    connect.mockRejectedValue(new Error('Connection refused'))
    await expect(readInventory()).rejects.toThrow()
    expect(getDeviceInfo).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
  })

  it('closes the bridge when a read fails', async () => {
    getDeviceInfo.mockRejectedValue(new Error('Bridge disconnected'))
    await expect(readInventory()).rejects.toThrow()
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['connect', 'read'])('closes the bridge when %s stalls', async (stage) => {
    vi.useFakeTimers()
    const stalled = stage === 'connect'
      ? connect
      : getDeviceInfo
    stalled.mockReturnValue(new Promise(() => {}))
    const assertion = expect(readInventory()).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(40_000)
    await assertion
    expect(close).toHaveBeenCalledOnce()
  })
})

/** Whoever has the key of a bridge can control the lights, so the server must not send it around. */
it('connects to a bridge without sending its keys back to the page', async () => {
  await handlers.get('/connect')!(params)

  expect(pushEvent).toHaveBeenLastCalledWith('connected', 'ABC')
  expect(JSON.stringify(pushEvent.mock.calls)).not.toMatch(/test-(?:ca|cert|key)/)
})
