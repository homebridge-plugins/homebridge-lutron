<script setup lang="ts">
/** Chooses which devices of the bridges go to Apple Home, by their serial number. */
import type { ConfigEntry } from '@bwp91/plugin-ui-kit'

import { ButtonChoice, changeConfig, errorText, request, showError, useConfig, withSpinner } from '@bwp91/plugin-ui-kit'
import { computed, ref } from 'vue'

import { bridges, isSame } from './bridges.js'

type Mode = 'all' | 'exclude' | 'include'

interface Device {
  name: string
  serial: string
  type: string
}

const MODES: { text: string, value: Mode }[] = [
  { text: 'All', value: 'all' },
  { text: 'Only selected', value: 'include' },
  { text: 'All except selected', value: 'exclude' },
]

const config = useConfig()
const found = ref<Device[]>([])
const problems = ref<string[]>([])
const hasSearched = ref(false)

const options = computed<Record<string, any>>(() => config.value?.options ?? {})
const mode = computed<Mode>(() => ['exclude', 'include'].includes(options.value.deviceExposureMode)
  ? options.value.deviceExposureMode
  : 'all')

/** The plugin reads " 0012" and 12 as the same device, so this does too. */
const clean = (serial: unknown) => String(serial ?? '').trim().replace(/^0+(?=\d)/, '')
function savedIn(from: Record<string, any> | undefined): unknown[] {
  return Array.isArray(from?.deviceSerials)
    ? from.deviceSerials
    : []
}
const selected = computed(() => new Set(savedIn(options.value).map(clean)))
const lost = computed(() => [...selected.value].filter(serial => !found.value.some(device => device.serial === serial)))
const isTypeOff = (device: Device) => Array.isArray(options.value.excludedDeviceTypes) && options.value.excludedDeviceTypes.includes(device.type)

async function changeOptions(change: (newOptions: Record<string, any>) => void): Promise<void> {
  try {
    await changeConfig((newConfig) => {
      newConfig.options ??= {}
      change(newConfig.options)
    })
  } catch (error) {
    showError(error)
  }
}

const setMode = (value: Mode) => changeOptions(newOptions => newOptions.deviceExposureMode = value)

function toggle(serial: string, isOn: boolean): Promise<void> {
  return changeOptions((newOptions) => {
    const others = savedIn(newOptions).filter(entry => clean(entry) !== serial)
    newOptions.deviceSerials = isOn
      ? [...others, serial]
      : others
  })
}

/** Asks all paired bridges at the same time. One that does not answer does not stop the others. */
async function findDevices(): Promise<void> {
  const secrets: ConfigEntry[] = Array.isArray(config.value?.secrets)
    ? config.value.secrets.filter((entry: ConfigEntry) => entry?.bridgeid)
    : []
  problems.value = secrets.length
    ? []
    : ['No bridge is paired yet. Pair one in the My Bridges tab first.']
  const lists = await withSpinner(() => Promise.all(secrets.map(async (entry) => {
    const bridge = bridges.value.find(isSame(String(entry.bridgeid)))
    if (!bridge) {
      problems.value.push(`Bridge ${entry.bridgeid} is not found in your network yet. Try again in a moment.`)
      return []
    }
    try {
      return await request<Device[]>('/inventory', { bridgeid: bridge.bridgeid, ipAddr: bridge.ipAddr, secrets: entry })
    } catch (error) {
      problems.value.push(`Bridge ${bridge.bridgeid} did not give its devices: ${errorText(error)}`)
      return []
    }
  })))
  // Devices of a bridge that does not answer this time stay in the list
  const all = new Map([
    ...found.value,
    ...lists.flat(),
  ].map(device => [device.serial, device]))
  found.value = [
    ...all.values(),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.serial.localeCompare(b.serial))
  hasSearched.value = true
}
</script>

<template>
  <p>Which devices should be in Apple Home?</p>
  <div class="text-center">
    <ButtonChoice label="Devices in Apple Home" :options="MODES" :model-value="mode" @update:model-value="setMode" />
  </div>
  <p v-if="mode === 'all'" class="text-muted mt-3">
    All devices that the plugin supports go to Apple Home, except for the device types that are excluded in the Settings tab.
  </p>
  <template v-else>
    <div v-if="mode === 'include' && !selected.size" class="alert alert-warning mt-3" role="alert">
      No device is selected. After a restart, <strong>all your Lutron devices are removed from Apple Home</strong>.
    </div>
    <p v-else class="text-muted mt-3" aria-live="polite">
      {{ selected.size }} selected.
      {{ mode === 'include' ? 'Only these devices go to Apple Home.' : 'These devices do not go to Apple Home.' }}
    </p>
    <div class="text-center my-3">
      <button type="button" class="btn btn-primary" @click="findDevices">
        Find Devices
      </button>
    </div>
    <div v-for="problem in problems" :key="problem" class="alert alert-secondary" role="alert">
      {{ problem }}
    </div>
    <p v-if="hasSearched && !problems.length && !found.length" class="text-center text-muted">
      The bridge has no devices with a serial number.
    </p>
    <ul v-if="found.length || lost.length" class="list-group">
      <li v-for="device in found" :key="device.serial" class="list-group-item">
        <label class="d-flex mb-0">
          <input type="checkbox" class="me-3" :checked="selected.has(device.serial)" @change="toggle(device.serial, ($event.target as HTMLInputElement).checked)">
          <span>
            {{ device.name }}
            <span class="d-block text-muted uk-small">{{ device.type }} &middot; {{ device.serial }}</span>
            <span v-if="isTypeOff(device)" class="d-block text-muted uk-small">This device type is excluded in the Settings tab.</span>
          </span>
        </label>
      </li>
      <li v-for="serial in lost" :key="serial" class="list-group-item">
        <label class="d-flex mb-0">
          <input type="checkbox" class="me-3" checked @change="toggle(serial, false)">
          <span>
            {{ serial || '(empty)' }}
            <span class="d-block text-muted uk-small">{{ /^\d+$/.test(serial) ? 'Selected before, and not found yet' : 'Not a serial number. The plugin finds no devices until you untick this.' }}</span>
          </span>
        </label>
      </li>
    </ul>
    <p class="text-muted uk-small mt-3">
      A device that is removed from Apple Home loses its room and its automations, also when you add it again later.
    </p>
  </template>
</template>
