import { definePluginUi, settingsTab, supportTab } from '@bwp91/plugin-ui-kit'

import logo from '../branding/Homebridge_x_Lutron.svg'
import Bridges from './Bridges.vue'
import Devices from './Devices.vue'
import Intro from './Intro.vue'

export default definePluginUi({
  name: 'homebridge-lutron',
  logo: { src: logo, width: '60%' },
  firstConfig: { name: 'Lutron' },
  intro: Intro,
  introOpens: 'bridges',
  opens: 'bridges',
  tabs: [
    settingsTab(),
    {
      id: 'bridges',
      component: Bridges,
      // The search goes on, and a bridge can answer while another tab is open
      keep: true,
      label: 'My Bridges',
    },
    {
      id: 'devices',
      component: Devices,
      // The found devices stay in the list
      keep: true,
      label: 'My Devices',
    },
    supportTab(),
  ],
})
