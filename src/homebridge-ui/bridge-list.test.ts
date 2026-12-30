import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Runs the script of the settings page with a page that is only as real as the
 * script needs.
 */
const html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8')
const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'))

function makeElement(): any {
  return {
    style: {},
    options: [],
    selectedOptions: [],
    children: [] as any[],
    innerHTML: '',
    addEventListener: vi.fn(),
    append(child: any) { this.children.push(child) },
    appendChild(child: any) { this.children.push(child) },
  }
}

describe('the list of bridges on the settings page', () => {
  let elements: Map<string, any>
  let listeners: Map<string, (event: any) => void>
  let request: ReturnType<typeof vi.fn>

  async function openPage(secrets: any[]) {
    elements = new Map()
    listeners = new Map()
    request = vi.fn(async () => undefined)
    const getElement = (id: string) => {
      if (!elements.has(id)) {
        elements.set(id, makeElement())
      }
      return elements.get(id)
    }
    runInNewContext(script, {
      console: {
        log() {},
        error() {},
        dir() {},
      },
      setTimeout: () => 0,
      clearTimeout() {},
      document: {
        createElement: makeElement,
        getElementById: getElement,
        querySelector: (selector: string) => getElement(selector.replace('#', '')),
      },
      homebridge: {
        getPluginConfig: async () => [
          { platform: 'LutronCasetaLeap', secrets, options: {} },
        ],
        updatePluginConfig: async () => undefined,
        addEventListener: (name: string, listener: (event: any) => void) => listeners.set(name, listener),
        request,
        showSpinner() {},
        hideSpinner() {},
        toast: {
          error: (...text: any[]) => { throw new Error(text.join(' ')) },
        },
      },
    })
    await vi.waitFor(() => expect(listeners.has('associated')).toBe(true))
  }

  const discover = (ipAddr: string) => listeners.get('discovered')!({
    data: { systype: 'SmartBridge', bridgeid: '0123ABCD', ipAddr },
  })
  const cards = () => elements.get('bridges').children

  describe('when a bridge gets a new address', () => {
    beforeEach(async () => {
      await openPage([
        {
          bridgeid: '0123ABCD',
          ca: '',
          key: '',
          cert: '',
        },
      ])
      discover('192.168.1.10')
      discover('192.168.1.20')
    })

    it('shows it once, with the new address', () => {
      expect(cards()).toHaveLength(1)
      expect(cards()[0].innerHTML).toContain('192.168.1.20')
    })

    it('connects to the new address', () => {
      expect(request).toHaveBeenLastCalledWith('/connect', expect.objectContaining({ ipAddr: '192.168.1.20' }))
    })
  })
})
