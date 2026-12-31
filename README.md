<p align="center">
   <a href="https://github.com/homebridge-plugins/homebridge-lutron"><img alt="homebridge-lutron" src="https://raw.githubusercontent.com/homebridge-plugins/homebridge-lutron/latest/branding/Homebridge_x_Lutron.png" width="600px"></a>
</p>
<span align="center">

## homebridge-lutron

Homebridge plugin to integrate Lutron Caséta devices into HomeKit

[![npm](https://img.shields.io/npm/v/@homebridge-plugins/homebridge-lutron/latest?label=latest)](https://www.npmjs.com/package/@homebridge-plugins/homebridge-lutron)
[![npm](https://img.shields.io/npm/v/@homebridge-plugins/homebridge-lutron/beta?label=beta)](https://github.com/homebridge/homebridge/wiki/How-to-Install-Alternate-Plugin-Versions)<br>
[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/@homebridge-plugins/homebridge-lutron.json&style=flat)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)<br>
[![npm](https://img.shields.io/npm/dt/@homebridge-plugins/homebridge-lutron)](https://www.npmjs.com/package/@homebridge-plugins/homebridge-lutron)
[![Discord](https://img.shields.io/discord/432663330281226270?color=728ED5&logo=discord&label=hb-discord)](https://discord.gg/bHjKNkN)

</span>

### Plugin Information

- This plugin allows you to view and control your [Lutron Caséta](https://www.casetawireless.com) devices within HomeKit. The plugin:
  - connects to a Lutron Smart Bridge (Caséta Smart Bridge 2 / Pro, or RA2 Select) over your local network using the LEAP protocol
  - pairs with the bridge from the plugin settings screen by a physical button press, so no cloud account is required
  - uses Matter by default when Matter is on for the bridge (needs Homebridge `v2`), and HomeKit otherwise - turn off **Enable Matter** to always use HomeKit

### Prerequisites

- To use this plugin, you will need to already have:
  - [Node](https://nodejs.org): latest version of `v22`, `v24` or `v26` - any other major version is not supported.
  - [Homebridge](https://homebridge.io): `v1.11.4` or later, or `v2` (Matter needs `v2`) - refer to link for more information and installation instructions.
  - A Lutron Smart Bridge that supports the LEAP protocol (the Caséta Smart Bridge 2 `L-BDG2-WH`, Smart Bridge Pro `L-BDGPRO2-WH`, or RA2 Select main repeater). The original non-LEAP Smart Bridge is not supported.

### Setup

- [Installation](https://github.com/homebridge-plugins/homebridge-lutron/wiki/Installation)
- [Configuration](https://github.com/homebridge-plugins/homebridge-lutron/wiki/Configuration)
- [Beta Version](https://github.com/homebridge-plugins/homebridge-lutron/wiki/Beta-Version)
- [Node Version](https://github.com/homebridge-plugins/homebridge-lutron/wiki/Node-Version)

### Choose which devices Homebridge exposes

To expose one of several Picos, open the **My Devices** tab in the plugin settings, choose **Only selected**, press **Find Devices** and tick that Pico. The list shows the name, type and serial number of each device. You also find the serial number in the details of the accessory in the Home app. Leave **Exclude Pico remotes that are associated in the Lutron app** off if that Pico also controls a light directly. Save and restart Homebridge (or the plugin’s child bridge). The Pico keeps its native Lutron pairing.

The selection applies across all paired bridges, in both HomeKit and Matter. Only supported devices that pass the device-type and Pico filters can be exposed.

| Device exposure | `options.deviceExposureMode` | Empty selection |
| --- | --- | --- |
| All eligible devices (default) | `all` | Exposes all eligible devices, ignoring the list |
| Only selected devices | `include` | Exposes none |
| All except selected devices | `exclude` | Exposes all eligible devices |

For manual configuration, put the decimal serials in the platform’s options. For example:

```json
{
  "options": {
    "deviceExposureMode": "include",
    "deviceSerials": ["12345678"]
  }
}
```

If an active selection contains an invalid serial or is not an array, the plugin logs a configuration error and pauses discovery until you correct it and restart.

On the next discovery after restart, the plugin unregisters previously exposed devices excluded by serial or type. Removing an accessory can discard its automations and room assignment, even if you later expose it again. Devices that remain exposed keep their existing accessory IDs.

### Supported Devices

- Wall dimmers (including Diva smart dimmers)
- Wall switches
- Pico remotes (2, 3 and 4 button, including raise/lower, scene, 2-group and zone variants, and Paddle Switch Picos)
- Serena tilt-only wood blinds
- Occupancy / vacancy sensors

### Help/About

- [Common Errors](https://github.com/homebridge-plugins/homebridge-lutron/wiki/Common-Errors)
- [Support Request](https://github.com/homebridge-plugins/homebridge-lutron/issues/new/choose)
- [Changelog](https://github.com/homebridge-plugins/homebridge-lutron/blob/latest/CHANGELOG.md)

### Credits

- To Brandon Matthews: the original creator of this plugin and the author of the underlying [`lutron-leap`](https://www.npmjs.com/package/lutron-leap) library. The plugin uses [our own copy](https://github.com/homebridge-plugins/lutron-leap) of it.
- To the creators/contributors of [Homebridge](https://homebridge.io) who make this plugin possible.

### Disclaimer

- I am in no way affiliated with Lutron and this plugin is a personal project that I maintain in my free time.
- Use this plugin entirely at your own risk - please see licence for more information.
