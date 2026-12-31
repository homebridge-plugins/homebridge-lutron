import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

const { schema } = JSON.parse(readFileSync(new URL('../config.schema.json', import.meta.url), 'utf8'))

// The settings form throws away every setting that the schema does not name
it('names every option that the plugin reads, so that the form keeps it', () => {
  const source = readFileSync(new URL('./Platform.HAP.ts', import.meta.url), 'utf8')
  const [, options] = source.match(/export interface GlobalOptions \{(.*?)\n\}/s)!
  const names = [
    ...options.matchAll(/^ {2}(\w+)\??:/gm),
  ].map(([, name]) => name)
  expect(names).toContain('logSSLKeyDangerous')
  expect(Object.keys(schema.properties.options.properties)).toEqual(expect.arrayContaining(names))
})
