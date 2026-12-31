import type { Sample } from '@bwp91/plugin-ui-kit/testing'

/** Made-up data for the tests and for `npm run ui:preview`. */
export default {
  config: {
    name: 'Lutron',
    enableMatter: false,
    options: {
      clickSpeedDouble: 'quick',
      clickSpeedLong: 'default',
      excludedDeviceTypes: ['WallSwitch'],
      filterPico: true,
    },
    secrets: [
      {
        bridgeid: '0123abcd',
        ca: 'ca text',
        cert: 'cert text',
        key: 'key text',
      },
    ],
  },
  requests: {
    '/associate': () => undefined,
    '/connect': () => undefined,
    '/search': () => {
      // The answers of a search come later, one for each bridge
      setTimeout(() => {
        for (const data of [
          { bridgeid: '0123ABCD', ipAddr: '192.168.1.10', systype: 'SmartBridge' },
          { bridgeid: '0456CDEF', ipAddr: '192.168.1.11', systype: 'RA2Select' },
        ]) {
          window.homebridge.dispatchEvent(new MessageEvent('discovered', { data }))
        }
      })
    },
  },
} satisfies Sample
