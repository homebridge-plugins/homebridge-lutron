import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

const { schema } = JSON.parse(readFileSync(new URL('../config.schema.json', import.meta.url), 'utf8'))

// The settings form throws away every setting that the schema does not name
it('names every option that the plugin reads, so that the form keeps it', () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
  const [, options] = read('./Platform.HAP.ts').match(/export interface GlobalOptions extends DeviceSelection \{(.*?)\n\}/s)!
  const [, selection] = read('./settings.ts').match(/export interface DeviceSelection \{(.*?)\n\}/s)!
  const names = [
    ...`${options}${selection}`.matchAll(/^ {2}(\w+)\??:/gm),
  ].map(([, name]) => name).filter(name => name !== 'invalidDeviceSelection')
  expect(names).toEqual(expect.arrayContaining(['logSSLKeyDangerous', 'deviceExposureMode', 'deviceSerials']))
  expect(Object.keys(schema.properties.options.properties)).toEqual(expect.arrayContaining(names))
})
