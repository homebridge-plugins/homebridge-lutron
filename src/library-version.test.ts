import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const NAME = '@homebridge-plugins/lutron-leap'

/**
 * The original lutron-leap needs old versions of ip-address and uuid, with
 * known security problems. Overrides in our package.json only work here, and
 * not for users who install the plugin. So the plugin uses our own copy, which
 * needs newer versions.
 */
describe('library dependency', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

  it('is our own copy, and not the original', () => {
    expect(Object.keys(pkg.dependencies)).toContain(NAME)
    expect(Object.keys(pkg.dependencies)).not.toContain('lutron-leap')
  })

  it('is pinned to an exact version, not a range', () => {
    expect(pkg.dependencies[NAME]).toMatch(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/)
  })

  it('matches the version that is installed', () => {
    expect(require(`${NAME}/package.json`).version).toBe(pkg.dependencies[NAME])
  })

  it('does not need overrides, because users do not get those', () => {
    expect(pkg.overrides).toBeUndefined()
  })
})
