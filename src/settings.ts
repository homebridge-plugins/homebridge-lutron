import type { PlatformConfig } from 'homebridge'

export const PLUGIN_NAME = 'homebridge-lutron'
export const PLATFORM_NAME = 'LutronCasetaLeap'

export interface DeviceSelection {
  /** Which eligible accessories to expose after restart. Defaults to all. */
  deviceExposureMode: 'all' | 'include' | 'exclude'
  /** Decimal Lutron serial numbers shared by all configured bridges. */
  deviceSerials: string[]
}

export function normalizeDeviceSerial(value: unknown): string {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) {
    return ''
  }
  const serial = String(value).trim()
  return /^\d+$/.test(serial)
    ? serial.replace(/^0+(?=\d)/, '')
    : ''
}

export interface LutronCasetaLeapPluginConfig extends PlatformConfig {
  options?: Partial<DeviceSelection> & Record<string, unknown>
  enableMatter?: boolean
}
