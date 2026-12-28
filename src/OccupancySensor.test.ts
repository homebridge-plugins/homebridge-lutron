import * as hap from '@homebridge/hap-nodejs'
import { expect, it } from 'vitest'

import { OccupancySensor } from './OccupancySensor.js'

it('answers homekit from the newest sensor when setup ran twice for one accessory', async () => {
  const accessory: any = new hap.Accessory('Hall', hap.uuid.generate('hall'))
  accessory.context = {
    device: {
      FullyQualifiedName: ['Hall', 'Sensor'],
      ModelNumber: 'LRF2',
      SerialNumber: 1,
    },
  }
  const platform: any = {
    api: { hap },
  }

  // A first setup that failed later on, and the retry.
  void new OccupancySensor(platform, accessory, {} as any)
  const sensor: any = new OccupancySensor(platform, accessory, {} as any)
  sensor.update('Occupied')

  const service = accessory.getService(hap.Service.OccupancySensor)
  await expect(service.getCharacteristic(hap.Characteristic.OccupancyDetected).handleGetRequest()).resolves.toBe(1)
  await expect(service.getCharacteristic(hap.Characteristic.StatusActive).handleGetRequest()).resolves.toBe(true)
})
