<script setup lang="ts">
/** Finds the bridges in the network, and pairs with them. The plugin's own server.ts does the talking with a bridge. */
import type { ConfigEntry } from '@bwp91/plugin-ui-kit'

import { changeConfig, errorText, getHost, readConfig, request, showError, StatusDot } from '@bwp91/plugin-ui-kit'
import { onBeforeUnmount, onMounted, ref } from 'vue'

type State = 'connected' | 'connecting' | 'failed' | 'pairing' | 'unpaired'

interface Bridge {
  bridgeid: string
  ipAddr: string
  systype: string
  state: State
  /** Goes up with each click, so an old answer cannot change what a newer click did. */
  attempt: number
}

const CONNECT_MS = 5000
const PAIR_MS = 30000

const bridges = ref<Bridge[]>([])
const host = getHost()
const timers = new Map<string, ReturnType<typeof setTimeout>>()

const isSame = (id: string) => (entry: ConfigEntry) => String(entry?.bridgeid ?? '').toUpperCase() === id.toUpperCase()

async function readSecrets(bridge: Bridge): Promise<ConfigEntry | undefined> {
  const secrets = (await readConfig())?.secrets
  return Array.isArray(secrets)
    ? secrets.find(isSame(bridge.bridgeid))
    : undefined
}

/** Starts something with a bridge that ends by itself when there is no answer. */
function start(bridge: Bridge, state: State, wait: number, onTimeout: () => void): number {
  bridge.attempt += 1
  bridge.state = state
  clearTimeout(timers.get(bridge.bridgeid))
  timers.set(bridge.bridgeid, setTimeout(onTimeout, wait))
  return bridge.attempt
}

function finish(bridge: Bridge, state: State): void {
  clearTimeout(timers.get(bridge.bridgeid))
  bridge.state = state
}

function fail(bridge: Bridge, reason: string): void {
  finish(bridge, 'failed')
  host.toast.error(`Connection failed: ${reason}`)
}

async function connect(bridge: Bridge): Promise<void> {
  const attempt = start(bridge, 'connecting', CONNECT_MS, () => fail(bridge, 'Connection timed out'))
  const { bridgeid, ipAddr } = bridge
  try {
    await request('/connect', { bridgeid, ipAddr, secrets: await readSecrets(bridge) })
    // Also when it took longer than we waited
    if (attempt === bridge.attempt) {
      finish(bridge, 'connected')
    }
  } catch (error) {
    if (attempt === bridge.attempt && bridge.state === 'connecting') {
      fail(bridge, errorText(error))
    }
  }
}

async function pair(bridge: Bridge): Promise<void> {
  const attempt = start(bridge, 'pairing', PAIR_MS, () => {
    finish(bridge, 'unpaired')
    host.toast.error(`Association with bridge ${bridge.bridgeid} timed out.`)
  })
  const { bridgeid, ipAddr } = bridge
  try {
    await request('/associate', { bridgeid, ipAddr })
  } catch (error) {
    if (attempt === bridge.attempt && bridge.state === 'pairing') {
      finish(bridge, 'unpaired')
      showError(error)
    }
  }
}

async function forget(bridge: Bridge): Promise<void> {
  try {
    await changeConfig((config) => {
      config.secrets = (config.secrets ?? []).filter((entry: ConfigEntry) => !isSame(bridge.bridgeid)(entry))
    })
    bridge.attempt += 1
    finish(bridge, 'unpaired')
    host.toast.success(`The pairing of bridge ${bridge.bridgeid} is removed - press Save to apply.`)
  } catch (error) {
    showError(error)
  }
}

async function onDiscovered(event: Event): Promise<void> {
  const { bridgeid, ipAddr, systype } = (event as MessageEvent).data
  let bridge = bridges.value.find(isSame(bridgeid))
  if (bridge) {
    // The same bridge again, because it has a new address
    Object.assign(bridge, { ipAddr, systype })
  } else {
    bridges.value.push({
      attempt: 0,
      bridgeid,
      ipAddr,
      state: 'unpaired',
      systype,
    })
    bridge = bridges.value.at(-1)!
  }
  try {
    if (await readSecrets(bridge)) {
      await connect(bridge)
    } else {
      bridge.attempt += 1
      finish(bridge, 'unpaired')
    }
  } catch (error) {
    showError(error)
  }
}

/** The user pressed the button on the bridge, and it gave us the keys. */
async function onAssociated(event: Event): Promise<void> {
  const { bridgeid, ipAddr, secrets } = (event as MessageEvent).data
  try {
    await changeConfig((config) => {
      config.secrets = [
        ...(config.secrets ?? []).filter((entry: ConfigEntry) => !isSame(bridgeid)(entry)),
        secrets,
      ]
    })
    host.toast.success(`Paired with bridge ${bridgeid} - press Save to apply.`)
    const bridge = bridges.value.find(isSame(bridgeid))
    if (bridge) {
      bridge.ipAddr = ipAddr
      await connect(bridge)
    }
  } catch (error) {
    showError(error)
  }
}

onMounted(async () => {
  host.addEventListener('discovered', onDiscovered)
  host.addEventListener('associated', onAssociated)
  try {
    await request('/search')
  } catch (error) {
    showError(error)
  }
})

onBeforeUnmount(() => {
  host.removeEventListener('discovered', onDiscovered)
  host.removeEventListener('associated', onAssociated)
  timers.forEach(clearTimeout)
})
</script>

<template>
  <p v-if="!bridges.length" class="text-center text-muted">
    Searching for bridges...
  </p>
  <section v-for="bridge in bridges" :key="bridge.bridgeid" class="uk-card" :aria-label="`${bridge.systype} ${bridge.bridgeid}`">
    <div class="d-flex justify-content-between align-items-center">
      <div class="pe-2">
        <h6>{{ bridge.systype }} {{ bridge.bridgeid }}</h6>
        <div class="text-muted uk-small">
          {{ bridge.ipAddr }}
        </div>
        <div aria-live="polite">
          <StatusDot v-if="bridge.state === 'connected'" good>
            Connected
          </StatusDot>
          <StatusDot v-else-if="bridge.state === 'failed'" :good="false">
            Connection failed
          </StatusDot>
          <template v-else-if="bridge.state === 'connecting'">
            Connecting...
          </template>
          <template v-else-if="bridge.state === 'pairing'">
            Press the button on the back of the bridge within 30 seconds...
          </template>
          <template v-else>
            Not paired
          </template>
        </div>
      </div>
      <div class="text-nowrap">
        <button v-if="bridge.state === 'unpaired'" type="button" class="btn btn-primary" @click="pair(bridge)">
          Associate
        </button>
        <button v-if="bridge.state === 'failed'" type="button" class="btn btn-primary" @click="connect(bridge)">
          Retry
        </button>
        <button v-if="bridge.state === 'connected' || bridge.state === 'failed'" type="button" class="btn btn-danger ms-2" @click="forget(bridge)">
          Reset
        </button>
      </div>
    </div>
  </section>
</template>
