import type { ConfigEntry } from '@bwp91/plugin-ui-kit'

import { ref } from 'vue'

export interface Bridge {
  bridgeid: string
  ipAddr: string
  systype: string
  state: 'connected' | 'connecting' | 'failed' | 'pairing' | 'unpaired'
  /** Goes up with each click, so an old answer cannot change what a newer click did. */
  attempt: number
}

/** The bridges that the My Bridges tab found in the network. The My Devices tab needs their addresses. */
export const bridges = ref<Bridge[]>([])

export const isSame = (id: string) => (entry: ConfigEntry) => String(entry?.bridgeid ?? '').toUpperCase() === id.toUpperCase()
