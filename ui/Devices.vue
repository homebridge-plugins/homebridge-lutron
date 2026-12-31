<script setup lang="ts">
/** Chooses which devices of the bridges go to Apple Home, by their serial number. */
import type { ConfigEntry } from '@bwp91/plugin-ui-kit'

import { ButtonChoice, ButtonRow, changeConfig, CheckBox, EmptyText, errorText, NoticeBox, request, showError, useConfig, withSpinner } from '@bwp91/plugin-ui-kit'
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
  <div>
    <p class="text-center">
      Which devices should be in Apple Home?
    </p>
    <ButtonRow>
      <ButtonChoice label="Devices in Apple Home" :options="MODES" :model-value="mode" @update:model-value="setMode" />
    </ButtonRow>
    <p v-if="mode === 'all'" class="uk-hint uk-empty">
      All devices that the plugin supports go to Apple Home, except for the device types that are excluded in the Settings tab.
    </p>
    <template v-else>
      <NoticeBox v-if="mode === 'include' && !selected.size" kind="warning">
        No device is selected. After a restart, <strong>all your Lutron devices are removed from Apple Home</strong>.
      </NoticeBox>
      <p v-else class="uk-hint uk-empty" aria-live="polite">
        {{ selected.size }} selected.
        {{ mode === 'include' ? 'Only these devices go to Apple Home.' : 'These devices do not go to Apple Home.' }}
      </p>
      <ButtonRow>
        <button type="button" class="btn btn-primary" @click="findDevices">
          Find Devices
        </button>
      </ButtonRow>
      <NoticeBox v-for="problem in problems" :key="problem" kind="warning">
        {{ problem }}
      </NoticeBox>
      <EmptyText v-if="hasSearched && !problems.length && !found.length">
        The bridge has no devices with a serial number.
      </EmptyText>
      <ul v-if="found.length || lost.length" class="list-group">
        <li v-for="device in found" :key="device.serial" class="list-group-item">
          <CheckBox
            :label="device.name"
            :text="`${device.type} · ${device.serial}`"
            :model-value="selected.has(device.serial)"
            @update:model-value="toggle(device.serial, !!$event)"
          >
            <span v-if="isTypeOff(device)" class="d-block uk-hint">This device type is excluded in the Settings tab.</span>
          </CheckBox>
        </li>
        <li v-for="serial in lost" :key="serial" class="list-group-item">
          <CheckBox
            :label="serial || '(empty)'"
            :text="/^\d+$/.test(serial) ? 'Selected before, and not found yet' : 'Not a serial number. The plugin finds no devices until you untick this.'"
            :model-value="true"
            @update:model-value="toggle(serial, false)"
          />
        </li>
      </ul>
      <p class="uk-hint uk-empty">
        A device that is removed from Apple Home loses its room and its automations, also when you add it again later.
      </p>
    </template>
  </div>
</template>
