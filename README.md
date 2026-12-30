# homebridge-myresideo

[![Tests](https://github.com/tbaur/homebridge-myresideo/actions/workflows/test.yml/badge.svg)](https://github.com/tbaur/homebridge-myresideo/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/homebridge-myresideo?style=flat-square)](https://www.npmjs.com/package/homebridge-myresideo)
[![npm downloads](https://img.shields.io/npm/dt/homebridge-myresideo?label=downloads&style=flat-square)](https://www.npmjs.com/package/homebridge-myresideo)
[![Node.js](https://img.shields.io/badge/node-22%20%7C%7C%2024%20%7C%7C%2026-green)](https://nodejs.org)
[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-myresideo.json&style=flat)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)
[![Homebridge](https://img.shields.io/badge/homebridge-2.x-purple)](https://homebridge.io)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

See your **Resideo / Honeywell Home WiFi Water Leak & Freeze Detectors** in Apple Home, through Homebridge.

## Features

### Device Support
- **Finds your detectors** at startup, in every location on your account. If you add a detector later, restart Homebridge to pick it up
- **Leak Sensor** that shows if the detector is wet, updated on each poll (every 120s by default)
- **Temperature and humidity** as standard HomeKit sensors. You can hide either one. If a reading is missing, you see a fault, not an old value that looks current
- **Battery** level and low-battery status
- **Faults** on the Leak Sensor when a detector is offline or has an active alarm, such as high humidity
- **No Response when the plugin doesn't know the state**, so "no leak" is never an old value or a guess. See [When the state is not known](docs/README-DETAILED.md#when-the-state-is-not-known)
- **Optional freeze sensor**, a contact sensor that trips when the temperature is at or below a threshold

### Reliability
- **Keeps you signed in.** The plugin refreshes its OAuth2 tokens before they expire, and saves the new ones in its own file in the Homebridge storage folder, not in `config.json`
- **Tries again** after network errors, timeouts, and 5xx or 429 answers
- **Circuit breaker** for long Resideo outages, so the plugin stops sending requests that would only fail
- **Keeps your detectors in HomeKit** if Resideo sends an empty or partial list
- **Diagnostics** *(optional):* regular health lines in the Homebridge log
- **PagerDuty** *(optional, off by default):* pages you when a detector is wet or offline, a battery is low, Resideo refuses the sign-in, or the plugin hasn't reached Resideo for 5 minutes

### Quality
- **Strict TypeScript** and a Jest suite with an 80% coverage gate
- **No secrets in the log.** The plugin never logs your credentials
- **No analytics**

The [detailed documentation](docs/README-DETAILED.md) has every option, how polling works, and what to do when something goes wrong.

## Quick Start

### 1. Install

**Homebridge UI** (recommended): Plugins → Search `homebridge-myresideo` → Install

```bash
npm install -g homebridge-myresideo
```

### 2. Get API credentials

Create a developer application at [developer.honeywellhome.com](https://developer.honeywellhome.com). It gives you a **Consumer Key (API Key)** and a **Consumer Secret (API Secret)**.

Then open this plugin's settings and use **Link your Resideo account**: enter the key and secret, click **Open Resideo sign-in**, approve access, and paste the **full redirect URL** from the address bar. The plugin gets the tokens and saves them for you.

[docs/AUTH.md](docs/AUTH.md) goes through this step by step. [docs/API.md](docs/API.md) describes the API.

### 3. Configure

Use the Homebridge UI (recommended), or add the platform to your config:

```json
{
  "platforms": [
    {
      "platform": "MyResideo",
      "name": "MyResideo",
      "credentials": {
        "consumerKey": "your-api-key",
        "consumerSecret": "your-api-secret",
        "accessToken": "obtained-when-linking",
        "refreshToken": "obtained-when-linking"
      },
      "options": {
        "refreshRate": 120
      }
    }
  ]
}
```

### 4. Restart Homebridge

Your detectors appear in the Home app once Homebridge has started and the plugin has found them. If you add a detector to your Honeywell Home account later, restart Homebridge again.

## Supported Devices

| Type | Description |
|------|-------------|
| **WiFi Water Leak & Freeze Detector** | Resideo / Honeywell Home water leak detectors (`deviceClass: LeakDetector`), including temperature, humidity, and battery |

## Configuration Options

| Option | Required | Description |
|--------|:--------:|-------------|
| `name` | ✓ | The name you see in the Homebridge log |
| `credentials.consumerKey` | ✓ | The API Key of your Resideo developer application |
| `credentials.consumerSecret` | ✓ | The API Secret of your Resideo developer application |
| `credentials.refreshToken` | ✓ | OAuth2 refresh token. You get it when you link your account |
| `credentials.accessToken` | | OAuth2 access token. You get it when you link your account |
| `options.refreshRate` | | Seconds between polls (default 120, min 30, max 86400) |
| `options.freezeThresholdCelsius` | | Default freeze threshold in °C (−40 to 40). If you leave it out, the plugin uses the detector's own limit |
| `options.offlineHoldMinutes` | | How many minutes a detector must stay unreachable before it shows as offline (default 10, 0 to 60, 0 is off). See [Offline hold](docs/README-DETAILED.md#offline-hold). |
| `options.diagnosticsInterval` | | Seconds between health lines in the log (default 0, off) |
| `options.structuredLogs` | | If diagnostics are on, also log each report as a line of JSON (default false) |
| `options.pagerdutySignals` | | Pages you through homebridge-pagerduty. It's off until you turn it on. See [PagerDuty](docs/README-DETAILED.md#pagerduty). |
| `options.devices[]` | | Settings for one detector, matched by its `deviceID` |

The [detailed documentation](docs/README-DETAILED.md#full-configuration-reference) lists the settings for one detector, and says what happens if a value is out of range.

## Not Working?

1. **Check your credentials.** The Consumer Key and Secret must match your Resideo developer app, and your account must be linked.
2. **Link again if the log asks for it.** If it says "refresh token invalid", you need to link your account again.
3. **Check the Honeywell Home app.** Your detectors must be online there.
4. **Restart Homebridge** after you change the config.

The [full troubleshooting list](docs/README-DETAILED.md#troubleshooting) also covers detectors that disappear, tiles that show No Response, and readings that look old.

## Security

When you link your account, the plugin saves OAuth tokens in Homebridge's `config.json`, which is plain text. It never saves your account password. After that, it keeps the newer tokens in its own file in the Homebridge storage folder. Anyone who can read the files on that machine can read the tokens. Before you post a log or a backup, remove `credentials`, and leave out the plugin's own token file (its name starts with `.homebridge-myresideo-tokens`).

The plugin only talks to Resideo over TLS, and it keeps every credential out of the log. See [SECURITY.md](SECURITY.md).

## Requirements

- Homebridge 2.x
- Node.js 22, 24, or 26
- A Resideo developer application, and at least one water leak detector on your account

## More Info

- [Detailed documentation](docs/README-DETAILED.md)
- [Account linking](docs/AUTH.md)
- [API notes](docs/API.md)
- [Features](docs/FEATURES.md)
- [Development](DEVELOPMENT.md)
- [Report Issues](https://github.com/tbaur/homebridge-myresideo/issues)
- [Changelog](CHANGELOG.md)

## Trademarks

homebridge-myresideo is an independent project. It is not affiliated with or endorsed by Resideo or Honeywell. Resideo is a trademark of Resideo USA LLC. Honeywell Home and Honeywell are trademarks of Honeywell International Inc.

## License

Copyright 2026 tbaur

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) file for details.
