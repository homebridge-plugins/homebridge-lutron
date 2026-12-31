import { expect, it, vi } from 'vitest'

/** Whoever has the key of a bridge can control the lights, so the server must not send it around. */

const requests = vi.hoisted(() => new Map<string, (body: any) => Promise<any>>())
const pushEvent = vi.hoisted(() => vi.fn())

vi.mock('@homebridge/plugin-ui-utils', () => ({
  HomebridgePluginUiServer: class {
    pushEvent = pushEvent
    onRequest(path: string, handler: (body: any) => Promise<any>) {
      requests.set(path, handler)
    }

    ready() {}
  },
}))

vi.mock('@homebridge-plugins/lutron-leap', () => ({
  BridgeFinder: class {
    on() {}
  },
  LeapClient: class {
    async connect() {}
  },
  PairingClient: class {},
}))

it('connects to a bridge without sending its keys back to the page', async () => {
  await import('./server.js')
  await requests.get('/connect')!({
    bridgeid: '0123ABCD',
    ipAddr: '192.168.1.10',
    secrets: { ca: 'ca text', cert: 'cert text', key: 'key text' },
  })

  expect(pushEvent).toHaveBeenLastCalledWith('connected', '0123ABCD')
  expect(JSON.stringify(pushEvent.mock.calls)).not.toMatch(/(?:ca|cert|key) text/)
})
