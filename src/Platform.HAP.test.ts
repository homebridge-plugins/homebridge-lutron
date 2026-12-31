import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// lutron-leap opens real sockets and starts real mDNS discovery on import, so
// the whole module is replaced. The doubles below model only the behaviour the
// platform depends on, including the two library quirks this file exists to
// pin down: reconfigureBridge() sets bridgeReconfigInProgress with no
// try/finally, and it drains the old client (destroying every subscription)
// before it attempts to connect.
const { LeapClientMock, SmartBridgeMock, BridgeFinderMock } = vi.hoisted(() => {
  // Defined inline rather than extending node's EventEmitter: vi.hoisted runs
  // before this module's imports are initialised.
  class TinyEmitter {
    private handlers = new Map<string, Array<(...args: any[]) => void>>()
    on(event: string, cb: (...args: any[]) => void) {
      const list = this.handlers.get(event) ?? []
      list.push(cb)
      this.handlers.set(event, list)
      return this
    }

    removeListener(event: string, cb: (...args: any[]) => void) {
      const list = (this.handlers.get(event) ?? []).filter(h => h !== cb)
      this.handlers.set(event, list)
      return this
    }

    emit(event: string, ...args: any[]) {
      for (const cb of [
        ...(this.handlers.get(event) ?? []),
      ]) {
        cb(...args)
      }
      return true
    }

    setMaxListeners() {
      return this
    }
  }

  class LeapClientMock {
    public static instances: LeapClientMock[] = []
    // Static so a test can change connect behaviour for clients the platform
    // has not built yet. An instance field would be shadowed per instance.
    public static connectImpl: () => Promise<void> = async () => {}
    public closed = false
    constructor(public host: string) {
      LeapClientMock.instances.push(this)
    }

    connect() {
      return LeapClientMock.connectImpl()
    }

    close() {
      this.closed = true
    }
  }

  class SmartBridgeMock extends TinyEmitter {
    public bridgeReconfigInProgress = false
    public pingLooper: any = null
    public reconfigureImpl: () => Promise<void> = async () => {}
    public pingImpl: () => Promise<unknown> = async () => ({})
    public getDeviceInfoImpl: () => Promise<any[]> = async () => []
    public reconfigureCalls = 0
    constructor(public bridgeID: string, public client: any) {
      super()
    }

    async reconfigureBridge(newClient: any) {
      this.reconfigureCalls++
      // Mirrors the library: flag set on entry, old client drained, and only
      // then the connect attempt that may throw.
      this.bridgeReconfigInProgress = true
      this.client = newClient
      await this.reconfigureImpl()
      this.emit('disconnected')
      this.bridgeReconfigInProgress = false
    }

    ping() {
      return this.pingImpl()
    }

    getDeviceInfo() {
      return this.getDeviceInfoImpl()
    }
  }

  class BridgeFinderMock extends TinyEmitter {
    beginSearching() {}
  }

  return { LeapClientMock, SmartBridgeMock, BridgeFinderMock }
})

vi.mock('@homebridge-plugins/lutron-leap', () => ({
  BridgeFinder: BridgeFinderMock,
  LeapClient: LeapClientMock,
  SmartBridge: SmartBridgeMock,
  LEAP_PORT: 8081,
  ExceptionDetail: class ExceptionDetail {},
}))

const { DeviceWireResultType, LutronCasetaLeap } = await import('./Platform.HAP.js')
const { LutronCasetaLeapMatterPlatform } = await import('./Platform.Matter.js')
const { createPlatformProxy } = await import('./utils.js')

function makeLog(): any {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    success: vi.fn(),
    log: vi.fn(),
  }
}

function makeApi(): any {
  return {
    on: vi.fn(),
    hap: {
      uuid: {
        generate: (s: string) => `uuid-${s}`,
      },
    },
    platformAccessory: class {},
  }
}

const SECRET = {
  bridgeid: 'ABC123',
  ca: 'ca',
  key: 'key',
  cert: 'cert',
}

function makePlatform(options = {}) {
  const log = makeLog()
  const api = makeApi()
  const platform: any = new LutronCasetaLeap(log, {
    platform: 'LutronCasetaLeap',
    secrets: [SECRET],
    options,
  } as any, api)
  // Device scanning is exercised separately; stub it out so discovery tests do
  // not depend on the whole wiring pipeline.
  platform.processAllDevices = vi.fn()
  return { platform, log, api }
}

const announce = { bridgeid: 'ABC123', ipAddr: '192.168.1.50', systype: 'SmartBridge' } as any

// Each platform instance registers process-level 'warning' and 'SIGUSR2'
// handlers. Production creates one; this file creates a dozen, which trips
// node's default listener cap and prints a spurious leak warning in CI.
process.setMaxListeners(0)

beforeEach(() => {
  LeapClientMock.instances.length = 0
  LeapClientMock.connectImpl = async () => {}
})

// Restore real timers globally: a test that fails before its own cleanup would
// otherwise leave fake timers installed and hang every test after it.
afterEach(() => {
  vi.useRealTimers()
})

describe('a config without a paired bridge', () => {
  it.each([
    ['no secrets', {}],
    [
      'secrets that are not a list',
      { secrets: {} },
    ],
    [
      'an empty list',
      { secrets: [] },
    ],
  ])('does not stop homebridge with %s', (_name, extra) => {
    const log = makeLog()
    const api = makeApi()

    expect(() => new LutronCasetaLeap(log, { platform: 'LutronCasetaLeap', ...extra } as any, api)).not.toThrow()
    expect(log.error).toHaveBeenCalledWith('No bridge auth configured. Retiring.')
    expect(api.on).not.toHaveBeenCalled()
  })
})

describe('platform bridge discovery and watchdog wiring', () => {
  it('creates exactly one watchdog per bridge across repeated announces', async () => {
    const { platform } = makePlatform()
    await platform.handleBridgeDiscovery(announce)
    const first = platform.watchdogs.get('abc123')
    expect(first).toBeDefined()

    await platform.handleBridgeDiscovery(announce)
    expect(platform.watchdogs.size).toBe(1)
    expect(platform.watchdogs.get('abc123')).toBe(first)
    first.stop()
  })

  it('records a newly announced address even while a reconfigure is in flight', async () => {
    // Regression test. BridgeFinder only emits when a bridge appears or
    // its address changes, so a dropped announce is usually the only one
    // carrying a new DHCP address. Returning early without recording it left the watchdog
    // rebuilding clients for a dead address forever.
    const { platform } = makePlatform()
    await platform.handleBridgeDiscovery(announce)
    platform.watchdogs.get('abc123').stop()

    platform.bridgeMgr.get('abc123').bridgeReconfigInProgress = true
    await platform.handleBridgeDiscovery({ ...announce, ipAddr: '192.168.1.77' })

    expect(platform.bridgeAddrs.get('abc123')).toBe('192.168.1.77')
  })

  it('a failed reconfigure on the mDNS path clears the flag and does not reject', async () => {
    const { platform, log } = makePlatform()
    await platform.handleBridgeDiscovery(announce)
    platform.watchdogs.get('abc123').stop()

    const bridge = platform.bridgeMgr.get('abc123')
    bridge.reconfigureImpl = async () => {
      throw new Error('bridge unreachable')
    }

    // Must not reject: this runs as an mDNS event handler with no caller, and
    // an escaping rejection is the #236 crash.
    await expect(platform.handleBridgeDiscovery(announce)).resolves.toBeUndefined()
    expect(bridge.bridgeReconfigInProgress).toBe(false)
    expect(platform.bridgesNeedingResubscribe.has('abc123')).toBe(true)
    expect(log.error).toHaveBeenCalled()
  })
})

describe('reviveBridge', () => {
  beforeEach(() => {
    LeapClientMock.instances.length = 0
  })

  async function setup() {
    const ctx = makePlatform()
    await ctx.platform.handleBridgeDiscovery(announce)
    ctx.platform.watchdogs.get('abc123').stop()
    return {
      ...ctx,
      bridge: ctx.platform.bridgeMgr.get('abc123'),
    }
  }

  it('rebuilds a client for the last known address and reconfigures the bridge', async () => {
    const { platform, bridge } = await setup()
    platform.bridgeAddrs.set('abc123', '192.168.1.77')

    await platform.reviveBridge('abc123')

    expect(LeapClientMock.instances.at(-1)!.host).toBe('192.168.1.77')
    expect(bridge.reconfigureCalls).toBe(1)
    expect(bridge.bridgeReconfigInProgress).toBe(false)
  })

  it('gives up without touching the live connection when the bridge is unreachable', async () => {
    // The critical property: a repair that cannot connect must NOT call
    // reconfigureBridge, because that would drain the working client's
    // subscriptions and then block every recovery path while it retried.
    const { platform, bridge } = await setup()
    vi.useFakeTimers()
    LeapClientMock.connectImpl = () => new Promise(() => {})

    const attempt = platform.reviveBridge('abc123')
    const assertion = expect(attempt).rejects.toThrow(/cannot reach bridge/)
    await vi.advanceTimersByTimeAsync(10_000)
    await assertion

    expect(bridge.reconfigureCalls).toBe(0)
    expect(bridge.bridgeReconfigInProgress).toBe(false)
    expect(LeapClientMock.instances.at(-1)!.closed).toBe(true)
  })

  it('stands down when an mDNS reconfigure starts during the pre-connect window', async () => {
    // Regression test for the final-gate blocker. A bridge recovering from a
    // power cycle starts accepting TLS at the same moment it mDNS-announces,
    // so the announce path can enter reconfigureBridge() while the watchdog's
    // pre-connect is awaiting. Proceeding would run two reconfigures: two
    // 'disconnected' emissions, two subscriptions per button, every press
    // delivered twice, and the press/release tracker reset by Press,Press,
    // which reads as dead Picos, the exact symptom being fixed.
    const { platform, bridge } = await setup()
    LeapClientMock.connectImpl = async () => {
      // Simulates handleBridgeDiscovery entering reconfigureBridge() while
      // the watchdog's pre-connect is in flight.
      bridge.bridgeReconfigInProgress = true
    }

    await platform.reviveBridge('abc123')

    expect(bridge.reconfigureCalls).toBe(0)
    expect(LeapClientMock.instances.at(-1)!.closed).toBe(true)
  })

  it('marks the bridge for re-subscription when the reconfigure itself fails', async () => {
    const { platform, bridge } = await setup()
    bridge.reconfigureImpl = async () => {
      throw new Error('dropped mid-reconfigure')
    }

    await expect(platform.reviveBridge('abc123')).rejects.toThrow('dropped mid-reconfigure')
    // Flag reset by hand because the library leaves it stuck true.
    expect(bridge.bridgeReconfigInProgress).toBe(false)
    expect(platform.bridgesNeedingResubscribe.has('abc123')).toBe(true)
  })

  it('re-subscribes on the next healthy ping after an interrupted repair', async () => {
    const { platform, bridge } = await setup()
    platform.bridgesNeedingResubscribe.add('abc123')
    const onDisconnected = vi.fn()
    bridge.on('disconnected', onDisconnected)

    await platform.resubscribeIfNeeded('abc123')

    expect(onDisconnected).toHaveBeenCalledTimes(1)
    expect(platform.bridgesNeedingResubscribe.has('abc123')).toBe(false)
  })

  it('does nothing on a healthy ping when no repair is outstanding', async () => {
    const { platform, bridge } = await setup()
    const onDisconnected = vi.fn()
    bridge.on('disconnected', onDisconnected)

    await platform.resubscribeIfNeeded('abc123')

    expect(onDisconnected).not.toHaveBeenCalled()
  })

  it('does not re-subscribe twice when the socket already reconnected on its own', async () => {
    // Regression guard. PicoRemote re-subscribes every button on each
    // 'disconnected', so two emissions leave two subscriptions per button:
    // every press is delivered twice and the press/release state machine
    // desynchronises. A natural reconnect satisfies the outstanding repair.
    const { platform, bridge } = await setup()
    platform.bridgesNeedingResubscribe.add('abc123')

    // The library emits this by itself when a socket closes and reopens.
    bridge.emit('disconnected')
    expect(platform.bridgesNeedingResubscribe.has('abc123')).toBe(false)

    const afterNaturalReconnect = vi.fn()
    bridge.on('disconnected', afterNaturalReconnect)
    await platform.resubscribeIfNeeded('abc123')
    expect(afterNaturalReconnect).not.toHaveBeenCalled()
  })
})

describe('accessory identity across a repair', () => {
  // The #169 / #236 symptom was Picos reappearing as new HomeKit accessories
  // and losing their room assignments and automations. These pin down that a
  // watchdog repair cannot do that.
  const pico = {
    SerialNumber: 12345,
    DeviceType: 'Pico2Button',
    FullyQualifiedName: ['Kitchen', 'Pico'],
    ModelNumber: 'PJ2-2B',
  } as any

  async function setupWithCachedPico() {
    const ctx = makePlatform()
    // Simulate Homebridge restoring the accessory from its cache at startup.
    const cached: any = {
      UUID: 'uuid-12345',
      displayName: 'Kitchen Pico',
      context: {},
      services: [],
    }
    ctx.platform.configureAccessory(cached)
    // Real wiring needs HAP services; assert on registration bookkeeping only.
    ctx.platform.wireAccessory = vi.fn(async () => ({ kind: 0, name: 'Kitchen Pico' }))
    return { ...ctx, cached }
  }

  it('reuses the cached accessory instead of registering a new one', async () => {
    const { platform, api, cached } = await setupWithCachedPico()
    api.registerPlatformAccessories = vi.fn()
    api.unregisterPlatformAccessories = vi.fn()
    const bridge = new SmartBridgeMock('abc123', {})

    // Repeat the wiring the way repeated repairs would.
    await platform.processDevice(bridge, pico)
    await platform.processDevice(bridge, pico)

    expect(api.registerPlatformAccessories).not.toHaveBeenCalled()
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
    expect(platform.accessories.size).toBe(1)
    expect(platform.accessories.get('uuid-12345')).toBe(cached)
  })

  it('unregisters a cached pico that filterPico shows is associated in the lutron app (#299)', async () => {
    const { platform, api } = await setupWithCachedPico()
    api.unregisterPlatformAccessories = vi.fn()
    platform.wireAccessory = vi.fn(async () => ({
      kind: DeviceWireResultType.Excluded,
      reason: 'Associated with a device outside HomeKit (/buttongroup/6 has 1 zone(s) wired)',
    }))
    const bridge = new SmartBridgeMock('abc123', {})

    await expect(platform.processDevice(bridge, pico)).resolves.toMatch(/removed cached accessory/i)
    expect(api.unregisterPlatformAccessories).toHaveBeenCalledTimes(1)
    expect(platform.accessories.has('uuid-12345')).toBe(false)
  })

  it('keeps a cached pico on any other skip', async () => {
    const { platform, api } = await setupWithCachedPico()
    api.unregisterPlatformAccessories = vi.fn()
    platform.wireAccessory = vi.fn(async () => ({ kind: 1, reason: 'bridge response missing AffectedZones' }))
    const bridge = new SmartBridgeMock('abc123', {})

    await expect(platform.processDevice(bridge, pico)).resolves.toMatch(/leaving cached accessory registered/i)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
    expect(platform.accessories.has('uuid-12345')).toBe(true)
  })

  it.each([
    {
      deviceExposureMode: 'include',
      deviceSerials: ['98765'],
    },
    {
      deviceExposureMode: 'exclude',
      deviceSerials: [12345],
    },
  ])('removes only the excluded cached HAP accessory: %j', async (options) => {
    const { platform, api } = makePlatform(options)
    const cached = { UUID: 'uuid-12345', context: {} }
    const other = { UUID: 'uuid-98765', context: {} }
    platform.configureAccessory(cached)
    platform.configureAccessory(other)
    api.unregisterPlatformAccessories = vi.fn()
    await platform.processDevice(new SmartBridgeMock('abc123', {}), pico)
    expect(api.unregisterPlatformAccessories).toHaveBeenCalledExactlyOnceWith(
      'homebridge-lutron',
      'LutronCasetaLeap',
      [cached],
    )
    expect([
      ...platform.accessories.values(),
    ]).toEqual([other])
  })

  it.each([DeviceWireResultType.Error, DeviceWireResultType.Skipped])('preserves cached HAP accessories on refresh result %s', async (kind) => {
    const { platform, api, cached } = await setupWithCachedPico()
    platform.wireAccessory.mockResolvedValue({ kind, reason: 'Device type excluded by config: untrusted text' })
    api.unregisterPlatformAccessories = vi.fn()
    await platform.processDevice(new SmartBridgeMock('abc123', {}), pico)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
    expect(platform.accessories.get(cached.UUID)).toBe(cached)
  })

  it('skips already-wired devices on a repair rescan, so initialize never runs twice', async () => {
    const { platform, api } = await setupWithCachedPico()
    api.registerPlatformAccessories = vi.fn()
    const bridge = new SmartBridgeMock('abc123', {})
    bridge.getDeviceInfoImpl = async () => [pico]

    await platform.processDevice(bridge, pico)
    expect(platform.wiredDevices.has('uuid-12345')).toBe(true)

    // A repair calls processAllDevices(); the wired device must be filtered
    // out so its 'disconnected' and 'unsolicited' listeners cannot accumulate.
    // Use the real implementation, not the stub makePlatform() installs.
    platform.processAllDevices = Object.getPrototypeOf(platform).processAllDevices.bind(platform)
    ;(platform.wireAccessory as any).mockClear()
    platform.processAllDevices(bridge)
    await vi.waitFor(() => expect(platform.activeScanBridges.size).toBe(0))

    expect(platform.wireAccessory).not.toHaveBeenCalled()
    expect(api.registerPlatformAccessories).not.toHaveBeenCalled()
  })
})

describe('invalid manual device selections', () => {
  it.each([
    { value: '12345' },
    { value: null },
    {
      value: ['oops'],
    },
    {
      value: ['12345', ''],
    },
  ])('does not start discovery for malformed serials: %j', ({ value }) => {
    const { log, platform, api } = makePlatform({ deviceExposureMode: 'include', deviceSerials: value })
    const cached = { UUID: 'uuid-12345', context: {} }
    platform.configureAccessory(cached)
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Invalid options.deviceSerials'))
    expect(api.on).not.toHaveBeenCalled()
    expect(platform.accessories.get(cached.UUID)).toBe(cached)
  })
})

describe('getDeviceInfoWithRetry', () => {
  it('rejects rather than hanging when getDeviceInfo never settles', async () => {
    // lutron-leap arms its request timeout inside the socket.write callback,
    // so a request against a dead socket can hang forever. Unbounded, that
    // leaves the bridge in activeScanBridges and disables all later scans.
    vi.useFakeTimers()
    const { platform } = makePlatform()
    const bridge = new SmartBridgeMock('abc123', {})
    bridge.getDeviceInfoImpl = () => new Promise(() => {})

    const attempt = platform.getDeviceInfoWithRetry(bridge)
    const assertion = expect(attempt).rejects.toThrow(/timed out/)
    // 4 attempts each bounded at 60s, with 5s/15s/45s waits between them: 305s
    // in total, so advance comfortably past that.
    await vi.advanceTimersByTimeAsync(400_000)
    await assertion
    vi.useRealTimers()
  })

  it('tries again when the bridge returns an empty list, as it does while starting up', async () => {
    vi.useFakeTimers()
    const { platform, log } = makePlatform()
    const bridge = new SmartBridgeMock('abc123', {})
    const device = { SerialNumber: 12345 }
    bridge.getDeviceInfoImpl = vi.fn(async () => [])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([device] as any)

    const attempt = platform.getDeviceInfoWithRetry(bridge)
    await vi.advanceTimersByTimeAsync(20_000)

    await expect(attempt).resolves.toEqual([device])
    expect(bridge.getDeviceInfoImpl).toHaveBeenCalledTimes(3)
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('ends with one clear warning when the list stays empty', async () => {
    vi.useFakeTimers()
    const { platform, log } = makePlatform()
    const bridge = new SmartBridgeMock('abc123', {})
    bridge.getDeviceInfoImpl = vi.fn(async () => [])

    const attempt = platform.getDeviceInfoWithRetry(bridge)
    await vi.advanceTimersByTimeAsync(65_000)

    await expect(attempt).resolves.toEqual([])
    expect(bridge.getDeviceInfoImpl).toHaveBeenCalledTimes(4)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('returned no devices'))
    expect(log.error).not.toHaveBeenCalled()
  })
})

describe('matter platform cached-accessory preservation', () => {
  // The Matter override used to unregister cached accessories on Error and on
  // generic Skipped, the exact #207 bug the HAP path fixed. Watchdog repairs
  // rescan during flaky windows, when transient wire errors are most likely,
  // so the purge path must be closed before the watchdog ships.
  const pico = {
    SerialNumber: 12345,
    DeviceType: 'Pico2Button',
    FullyQualifiedName: ['Kitchen', 'Pico'],
    ModelNumber: 'PJ2-2B',
  } as any

  function makeMatterPlatform() {
    const log = makeLog()
    const api = makeApi()
    api.matter = {
      registerPlatformAccessories: vi.fn(),
      unregisterPlatformAccessories: vi.fn(),
      deviceTypes: { BridgedNode: {}, GenericSwitch: {} },
    }
    api.unregisterPlatformAccessories = vi.fn()
    const platform: any = new LutronCasetaLeapMatterPlatform(
      log,
      {
        platform: 'LutronCasetaLeap',
        secrets: [SECRET],
      } as any,
      api,
    )
    // context.device is normally stamped by wireAccessory; the stubbed wire
    // skips that, but getMatterClusters reads it when building Pico parts.
    const cached: any = {
      UUID: 'uuid-12345',
      displayName: 'Kitchen Pico',
      context: { device: pico },
      services: [],
    }
    platform.configureAccessory(cached)
    return { platform, api, cached }
  }

  it('leaves a cached accessory registered when wiring errors during a rescan', async () => {
    const { platform, api } = makeMatterPlatform()
    platform.wireAccessory = vi.fn(async () => ({ kind: 2, reason: 'transient bridge error' }))
    const bridge = new SmartBridgeMock('abc123', {})

    await expect(platform.processDevice(bridge, pico)).resolves.toMatch(/leaving cached matter accessory registered/i)
    expect(api.matter.unregisterPlatformAccessories).not.toHaveBeenCalled()
  })

  it('leaves a cached accessory registered on a transient skip', async () => {
    const { platform, api } = makeMatterPlatform()
    platform.wireAccessory = vi.fn(async () => ({ kind: 1, reason: 'bridge response missing AffectedZones' }))
    const bridge = new SmartBridgeMock('abc123', {})

    await expect(platform.processDevice(bridge, pico)).resolves.toMatch(/leaving cached matter accessory registered/i)
    expect(api.matter.unregisterPlatformAccessories).not.toHaveBeenCalled()
  })

  it('still unregisters a cached accessory for an explicitly excluded device type', async () => {
    const { platform, api } = makeMatterPlatform()
    platform.wireAccessory = vi.fn(async () => ({ kind: DeviceWireResultType.Excluded, reason: 'Device type excluded by config: Pico2Button' }))
    const bridge = new SmartBridgeMock('abc123', {})

    await platform.processDevice(bridge, pico)
    // Deliberate removals purge both registries.
    expect(api.matter.unregisterPlatformAccessories).toHaveBeenCalledTimes(1)
    expect(api.unregisterPlatformAccessories).toHaveBeenCalledTimes(1)
  })

  it('unregisters a cached pico that filterPico shows is associated in the lutron app (#299)', async () => {
    const { platform, api } = makeMatterPlatform()
    platform.wireAccessory = vi.fn(async () => ({
      kind: DeviceWireResultType.Excluded,
      reason: 'Associated with a device outside HomeKit (/button/12 preset /preset/34 has assignments)',
    }))
    const bridge = new SmartBridgeMock('abc123', {})

    await expect(platform.processDevice(bridge, pico)).resolves.toMatch(/removed cached matter accessory/i)
    expect(api.matter.unregisterPlatformAccessories).toHaveBeenCalledTimes(1)
    expect(api.unregisterPlatformAccessories).toHaveBeenCalledTimes(1)
  })
})

describe('serial selection with matter after a restart', () => {
  const pico = {
    SerialNumber: 12345,
    DeviceType: 'Pico2Button',
    FullyQualifiedName: ['Kitchen', 'Pico'],
    ModelNumber: 'PJ2-2B',
  } as any

  // Goes through the class Homebridge gets, with the real device wiring, as
  // that is where the selection is applied.
  function makeMatterPlatform(options = {}) {
    const api = makeApi()
    api.isMatterAvailable = api.isMatterEnabled = () => true
    api.platformAccessory = class {
      context = {}
      services = []
      constructor(public displayName: string, public UUID: string) {}
    }
    api.matter = {
      registerPlatformAccessories: vi.fn(async () => {}),
      unregisterPlatformAccessories: vi.fn(async () => {}),
      deviceTypes: { BridgedNode: {}, GenericSwitch: {} },
    }
    api.unregisterPlatformAccessories = vi.fn()
    const Proxy = createPlatformProxy(LutronCasetaLeap, LutronCasetaLeapMatterPlatform)
    const proxy: any = new Proxy(makeLog(), {
      platform: 'LutronCasetaLeap',
      secrets: [SECRET],
      options,
    }, api)
    return { platform: proxy.impl, proxy, api }
  }

  function matterRestore(serial = pico.SerialNumber) {
    return {
      UUID: `uuid-${serial}`,
      displayName: 'Pico',
      deviceType: { name: 'BridgedNode', code: 19 },
      parts: [
        { id: 'button-1' },
        { id: 'button-2' },
      ],
      context: {},
    }
  }

  const uuids = (mock: any) => mock.mock.calls.map((call: any[]) => call[2][0].UUID)

  it('keeps the selected Pico of nine on its original endpoints and removes the other eight', async () => {
    const { platform, proxy, api } = makeMatterPlatform({
      deviceExposureMode: 'include',
      deviceSerials: ['12345'],
    })
    const restored = Array.from({ length: 9 }, (_, i) => matterRestore(pico.SerialNumber + i))
    restored.forEach(device => proxy.configureMatterAccessory(device))
    const { PicoRemote } = await import('./PicoRemote.js')
    using initialize = vi.spyOn(PicoRemote.prototype, 'initialize').mockResolvedValue({
      kind: DeviceWireResultType.Success,
      name: 'Pico',
    })
    const bridge = new SmartBridgeMock('abc123', {})
    for (let i = 0; i < restored.length; i++) {
      await platform.processDevice(bridge, { ...pico, SerialNumber: pico.SerialNumber + i })
    }

    expect(initialize).toHaveBeenCalledOnce()
    expect(uuids(api.matter.unregisterPlatformAccessories)).toEqual(restored.slice(1).map(device => device.UUID))
    expect(uuids(api.matter.registerPlatformAccessories)).toEqual([restored[0].UUID])
    const [attached] = api.matter.registerPlatformAccessories.mock.calls[0][2]
    expect(attached.parts.map((part: any) => part.id)).toEqual(restored[0].parts.map(part => part.id))
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
  })

  it.each([
    [
      'the matter cache, by device type',
      { matter: true },
      {
        excludedDeviceTypes: ['Pico2Button'],
      },
    ],
    [
      'the matter cache, by serial',
      { matter: true },
      { deviceExposureMode: 'include', deviceSerials: [] },
    ],
    [
      'both caches, by serial',
      { homekit: true, matter: true },
      {
        deviceExposureMode: 'exclude',
        deviceSerials: ['12345'],
      },
    ],
  ])('removes an excluded device that is in %s', async (_name, caches: { homekit?: boolean, matter?: boolean }, options) => {
    const { platform, proxy, api } = makeMatterPlatform(options)
    if (caches.homekit) {
      proxy.configureAccessory(new api.platformAccessory('Pico', 'uuid-12345'))
    }
    proxy.configureMatterAccessory(matterRestore())
    const bridge = new SmartBridgeMock('abc123', {})

    await platform.processDevice(bridge, pico)
    await platform.processDevice(bridge, pico)

    expect(uuids(api.matter.unregisterPlatformAccessories)).toEqual(['uuid-12345'])
    expect(uuids(api.unregisterPlatformAccessories)).toEqual(caches.homekit
      ? ['uuid-12345']
      : [])
    expect(platform.accessories.has('uuid-12345')).toBe(false)
    expect(api.matter.registerPlatformAccessories).not.toHaveBeenCalled()
  })

  it('tries again to remove an excluded device when matter was not ready', async () => {
    vi.useFakeTimers()
    const { platform, proxy, api } = makeMatterPlatform({ deviceExposureMode: 'include', deviceSerials: [] })
    proxy.configureAccessory(new api.platformAccessory('Pico', 'uuid-12345'))
    proxy.configureMatterAccessory(matterRestore())
    api.matter.unregisterPlatformAccessories.mockRejectedValueOnce(new Error('server not started'))
    const bridge: any = new SmartBridgeMock('abc123', {})
    bridge.getDeviceInfoImpl = async () => [pico]

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(60_000)

    expect(api.matter.unregisterPlatformAccessories).toHaveBeenCalledTimes(2)
    expect(uuids(api.unregisterPlatformAccessories)).toEqual(['uuid-12345'])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('in-flight wiring guard', () => {
  it('does not wire the same device twice while a slow wire is still in flight', async () => {
    // The scan timeout bounds the SCAN, not the wiring: a processDevice that
    // outlives DEVICE_WIRE_TIMEOUT_MS is still running when the next scan
    // starts. Wiring it again would create two PicoRemote instances and
    // deliver every press twice.
    vi.useFakeTimers()
    const { platform } = makePlatform()
    const pico = {
      SerialNumber: 12345,
      DeviceType: 'Pico2Button',
      FullyQualifiedName: ['Kitchen', 'Pico'],
      ModelNumber: 'PJ2-2B',
    } as any
    const bridge = new SmartBridgeMock('abc123', {})
    bridge.getDeviceInfoImpl = async () => [pico]
    platform.processDevice = vi.fn(() => new Promise(() => { /* wiring never finishes */ }))
    platform.processAllDevices = Object.getPrototypeOf(platform).processAllDevices.bind(platform)

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(61_000)
    await vi.waitFor(() => expect(platform.activeScanBridges.size).toBe(0))
    expect(platform.processDevice).toHaveBeenCalledTimes(1)

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(61_000)
    await vi.waitFor(() => expect(platform.activeScanBridges.size).toBe(0))
    expect(platform.processDevice).toHaveBeenCalledTimes(1)

    // A claim held only by a promise that can never settle (e.g. a request
    // stranded by drain(), whose resolver was dropped) must not exclude the
    // device forever. After the TTL the device becomes retryable again.
    await vi.advanceTimersByTimeAsync(200_000)
    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(61_000)
    await vi.waitFor(() => expect(platform.activeScanBridges.size).toBe(0))
    expect(platform.processDevice).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
})

describe('retry of an unfinished device setup', () => {
  const pico = {
    SerialNumber: 12345,
    DeviceType: 'Pico2Button',
    FullyQualifiedName: ['Kitchen', 'Pico'],
    ModelNumber: 'PJ2-2B',
  } as any
  const remote = {
    SerialNumber: 678,
    DeviceType: 'FourGroupRemote',
    FullyQualifiedName: ['Hall', 'Remote'],
    ModelNumber: 'CS-4GRP',
  } as any
  const MINUTE = 60_000

  function setup(options: { matter?: boolean, cached?: boolean, devices?: any[] } = {}) {
    vi.useFakeTimers()
    const log = makeLog()
    const api = makeApi()
    api.registerPlatformAccessories = vi.fn()
    api.unregisterPlatformAccessories = vi.fn()
    api.matter = {
      registerPlatformAccessories: vi.fn(),
      unregisterPlatformAccessories: vi.fn(),
      deviceTypes: {
        BridgedNode: {},
        GenericSwitch: {
          with: () => ({}),
          requirements: {
            server: {
              mandatory: { Switch: {} },
            },
          },
        },
      },
    }
    const Platform = options.matter ? LutronCasetaLeapMatterPlatform : LutronCasetaLeap
    const platform: any = new Platform(log, {
      platform: 'LutronCasetaLeap',
      secrets: [SECRET],
    } as any, api)
    // Real wiring needs HAP services, so say per serial number how it ends.
    const outcomes: Record<number, any> = {
      12345: { kind: 2, reason: 'bridge did not answer' },
      678: { kind: 1, reason: 'Device type FourGroupRemote not yet supported' },
    }
    platform.wireAccessory = vi.fn(async (accessory: any, _bridge: any, device: any) => {
      accessory.context = { device }
      return outcomes[device.SerialNumber]
    })
    if (options.cached) {
      platform.configureAccessory({
        UUID: 'uuid-12345',
        displayName: 'Kitchen Pico',
        context: { device: pico },
        services: [],
      })
    }
    const bridge = new SmartBridgeMock('abc123', {})
    bridge.getDeviceInfoImpl = vi.fn(async () => options.devices ?? [pico])
    const wiredSerials = () => platform.wireAccessory.mock.calls.map((call: any[]) => call[2].SerialNumber)
    return {
      platform,
      log,
      api,
      bridge,
      outcomes,
      wiredSerials,
    }
  }

  it.each([
    [
      'a cached device',
      { cached: true },
    ],
    [
      'a new device',
      { cached: false },
    ],
    [
      'a cached matter device',
      { cached: true, matter: true },
    ],
    [
      'a new matter device',
      { cached: false, matter: true },
    ],
  ])('sets up %s on a later try, and then stops', async (_name, options) => {
    const { platform, log, bridge, outcomes } = setup(options)

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(0)
    expect(platform.wireAccessory).toHaveBeenCalledTimes(1)
    expect(platform.wiredDevices.size).toBe(0)

    outcomes[12345] = { kind: 0, name: 'Kitchen Pico' }
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(platform.wireAccessory).toHaveBeenCalledTimes(2)
    expect(platform.wiredDevices.has('uuid-12345')).toBe(true)
    expect(log.info).toHaveBeenCalledWith('Kitchen Pico is set up now')

    await vi.advanceTimersByTimeAsync(180 * MINUTE)
    expect(platform.wireAccessory).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tries again after a setup that threw', async () => {
    const { platform, bridge } = setup({ cached: true })
    platform.wireAccessory.mockRejectedValueOnce(new Error('no area')).mockResolvedValueOnce({ kind: 0, name: 'Kitchen Pico' })

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(MINUTE)

    expect(platform.wiredDevices.has('uuid-12345')).toBe(true)
  })

  it.each([
    [
      'fails',
      async () => {
        throw new Error('bridge down')
      },
      'error',
    ],
    [
      'stays empty',
      async () => [],
      'warn',
    ],
  ])('tries again later when the device list %s on every attempt', async (_name, impl, level) => {
    const { platform, log, bridge, outcomes } = setup({ cached: true })
    outcomes[12345] = { kind: 0, name: 'Kitchen Pico' }
    bridge.getDeviceInfoImpl = vi.fn(impl as any) as any

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(65_000)
    expect(bridge.getDeviceInfoImpl).toHaveBeenCalledTimes(4)
    expect(log[level]).toHaveBeenCalled()
    const loudLines = () => log.info.mock.calls.length + log.warn.mock.calls.length + log.error.mock.calls.length
    const before = loudLines()

    // Every attempt of the second scan fails too, now without filling the log.
    await vi.advanceTimersByTimeAsync(MINUTE + 65_000)
    expect(bridge.getDeviceInfoImpl).toHaveBeenCalledTimes(8)
    expect(loudLines()).toBe(before)

    bridge.getDeviceInfoImpl = vi.fn(async () => [pico])
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(platform.wiredDevices.has('uuid-12345')).toBe(true)
  })

  it.each([
    ['homekit', false],
    ['matter', true],
  ])('slows down and logs only once for a device that never works (%s)', async (_name, matter) => {
    const { platform, log, bridge } = setup({ cached: true, matter })

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(0)
    expect(log.warn.mock.calls.filter(([line]: [string]) => line.startsWith('Could not refresh'))).toHaveLength(1)
    const loudLines = () => log.info.mock.calls.length + log.warn.mock.calls.length + log.error.mock.calls.length
    const before = loudLines()

    // 1, 5, 15 and 60 minutes, and every 60 minutes from then on.
    for (const [index, minutes] of [1, 5, 15, 60, 60, 60].entries()) {
      await vi.advanceTimersByTimeAsync(minutes * MINUTE - 1)
      expect(platform.wireAccessory).toHaveBeenCalledTimes(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(platform.wireAccessory).toHaveBeenCalledTimes(index + 2)
    }
    expect(loudLines()).toBe(before)
  })

  it.each([
    ['homekit', false],
    ['matter', true],
  ])('does not retry a device that was left out on purpose (%s)', async (_name, matter) => {
    const { platform, bridge, wiredSerials } = setup({
      matter,
      devices: [remote],
    })

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(0)

    expect(wiredSerials()).toEqual([678])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves wired and left-out devices alone when it retries another one', async () => {
    const other = {
      ...pico,
      SerialNumber: 9,
      FullyQualifiedName: ['Hall', 'Pico'],
    }
    const { platform, bridge, outcomes, wiredSerials } = setup({
      cached: true,
      devices: [remote, pico, other],
    })
    outcomes[9] = { kind: 0, name: 'Hall Pico' }

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(MINUTE)

    expect(wiredSerials()).toEqual([678, 12345, 9, 12345])
  })

  it('does not start a retry while the bridge connection is being replaced', async () => {
    const { platform, bridge } = setup({ cached: true })
    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(0)

    bridge.bridgeReconfigInProgress = true
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(platform.wireAccessory).toHaveBeenCalledTimes(1)

    bridge.bridgeReconfigInProgress = false
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(platform.wireAccessory).toHaveBeenCalledTimes(2)
  })

  it('keeps one planned retry when another scan runs first', async () => {
    const { platform, bridge } = setup({ cached: true })
    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(30_000)

    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(0)
    expect(platform.wireAccessory).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(platform.wireAccessory).toHaveBeenCalledTimes(3)
  })

  it('stops retrying on shutdown', async () => {
    const { platform, api, bridge } = setup({ cached: true })
    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)

    const shutdown = api.on.mock.calls.find(([event]: [string]) => event === 'shutdown')![1]
    shutdown()
    expect(vi.getTimerCount()).toBe(0)

    // A scan that was still running must not plan a new one.
    platform.processAllDevices(bridge)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('matter command handlers after a restart', () => {
  const makeDevice = (DeviceType: string) => ({
    SerialNumber: 12345,
    DeviceType,
    FullyQualifiedName: ['Hall', 'Device'],
    ModelNumber: 'MODEL',
    LocalZones: [
      { href: '/zone/1' },
    ],
  }) as any

  // Goes through the class Homebridge gets, as that decides which cached
  // accessories reach the platform.
  function restart(DeviceType: string, caches: { homekit?: boolean, matter?: boolean }, context: any = {}, options: any = {}) {
    vi.useFakeTimers()
    const device = makeDevice(DeviceType)
    const log = makeLog()
    const api = makeApi()
    api.isMatterAvailable = () => true
    api.isMatterEnabled = () => true
    api.registerPlatformAccessories = vi.fn()
    api.unregisterPlatformAccessories = vi.fn()
    api.platformAccessory = class {
      context = {}
      constructor(public displayName: string, public UUID: string) {}
    }
    api.matter = {
      registerPlatformAccessories: vi.fn(async () => {}),
      unregisterPlatformAccessories: vi.fn(async () => {}),
      deviceTypes: {
        BridgedNode: {},
        DimmableLight: {},
        OnOffLight: {},
        WindowCovering: {},
        GenericSwitch: {
          with: () => ({}),
          requirements: {
            server: {
              mandatory: { Switch: {} },
            },
          },
        },
      },
    }
    const Proxy = createPlatformProxy(LutronCasetaLeap, LutronCasetaLeapMatterPlatform)
    const proxy = new Proxy(log, {
      platform: 'LutronCasetaLeap',
      secrets: [SECRET],
      options,
    }, api)
    if (caches.homekit) {
      proxy.configureAccessory({
        UUID: 'uuid-12345',
        displayName: 'Hall Device',
        context: { device, ...context },
        services: [],
      })
    }
    if (caches.matter) {
      proxy.configureMatterAccessory?.({ UUID: 'uuid-12345', displayName: 'Hall Device', context: {} })
    }
    const platform = proxy.impl
    platform.wireAccessory = vi.fn(async (accessory: any) => {
      accessory.context.device = device
      return { kind: 0, name: 'Hall Device' }
    })
    const request = vi.fn(async () => ({}))
    const bridge: any = new SmartBridgeMock('abc123', { request })
    bridge.setBlindsTilt = vi.fn(async () => {})
    bridge.getDeviceInfoImpl = async () => [device]
    // The device classes are imported on first use, which takes real time.
    const scanned = () => vi.waitFor(() => expect(platform.activeScanBridges.size).toBe(0))
    const scan = async () => {
      platform.processAllDevices(bridge)
      await scanned()
    }
    return {
      platform,
      log,
      matter: api.matter,
      bridge,
      request,
      scan,
      scanned,
    }
  }

  it.each([
    [
      'WallDimmer',
      (h: any) => h.levelControl.moveToLevel({ level: 127 }),
    ],
    [
      'WallSwitch',
      (h: any) => h.onOff.on(),
    ],
    [
      'SerenaTiltOnlyWoodBlind',
      (h: any) => h.windowCovering.goToTiltPercentage({ tiltPercent100thsValue: 5000 }),
    ],
  ])('registers a %s from both caches once, with handlers that reach the bridge', async (DeviceType, command) => {
    const { matter, bridge, request, scan } = restart(DeviceType, { homekit: true, matter: true })

    await scan()
    await scan()

    expect(matter.registerPlatformAccessories).toHaveBeenCalledTimes(1)
    expect(matter.unregisterPlatformAccessories).not.toHaveBeenCalled()
    await command(matter.registerPlatformAccessories.mock.calls[0][2][0].handlers)
    expect(request.mock.calls.length + bridge.setBlindsTilt.mock.calls.length).toBe(1)
  })

  it.each([
    [
      'only in the matter cache',
      { matter: true },
    ],
    ['new', {}],
  ])('registers a dimmer that is %s once, with its handlers', async (_name, caches) => {
    const { matter, scan } = restart('WallDimmer', caches)

    await scan()
    await scan()

    expect(matter.registerPlatformAccessories).toHaveBeenCalledTimes(1)
    expect(matter.registerPlatformAccessories.mock.calls[0][2][0].handlers.onOff).toBeDefined()
    expect(matter.unregisterPlatformAccessories).not.toHaveBeenCalled()
  })

  it('does not add a matter copy of a dimmer that is only in the homekit cache', async () => {
    const { matter, scan } = restart('WallDimmer', { homekit: true })

    await scan()

    expect(matter.registerPlatformAccessories).not.toHaveBeenCalled()
  })

  it('does not register a cached pico whose buttons are the same', async () => {
    const parts = [
      { id: 'button-1' },
      { id: 'button-2' },
    ]
    const { platform, matter, scan } = restart('Pico2Button', { homekit: true, matter: true }, { parts })

    await scan()

    expect(platform.wiredDevices.size).toBe(1)
    expect(matter.registerPlatformAccessories).not.toHaveBeenCalled()
    expect(matter.unregisterPlatformAccessories).not.toHaveBeenCalled()
  })

  it.each([
    [
      'from both caches',
      { homekit: true, matter: true },
    ],
    [
      'only in the matter cache',
      { matter: true },
    ],
    ['new', {}],
  ])('tries a failed registration of a dimmer that is %s again, without wiring it twice', async (_name, caches) => {
    const { platform, log, matter, scan, scanned } = restart('WallDimmer', caches)
    matter.registerPlatformAccessories.mockRejectedValueOnce(new Error('server not started'))

    await scan()
    expect(platform.wiredDevices.size).toBe(0)
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('server not started'))

    await vi.advanceTimersByTimeAsync(60_000)
    await scanned()
    expect(matter.registerPlatformAccessories).toHaveBeenCalledTimes(2)
    expect(platform.wireAccessory).toHaveBeenCalledTimes(1)
    expect(platform.wiredDevices.size).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
