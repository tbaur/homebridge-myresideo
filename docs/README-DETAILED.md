# homebridge-myresideo detailed documentation

The [README](../README.md) shows you how to install the plugin, and has a short table of the options. This page has the rest: every option, how polling and a detector's own check-in work together, and what happens in HomeKit during a Resideo outage.

## Table of Contents

- [Full configuration reference](#full-configuration-reference)
- [How devices appear](#how-devices-appear)
- [When the state is not known](#when-the-state-is-not-known)
- [Polling and check-in](#polling-and-check-in)
- [Discovery and stale removal](#discovery-and-stale-removal)
- [Diagnostics](#diagnostics)
- [PagerDuty](#pagerduty)
- [Troubleshooting](#troubleshooting)
- [Related docs](#related-docs)

## Full configuration reference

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
        "refreshRate": 120,
        "freezeThresholdCelsius": 4,
        "diagnosticsInterval": 0,
        "structuredLogs": false,
        "pagerdutySignals": false,
        "devices": [
          {
            "deviceID": "L123456",
            "name": "Zone Nine",
            "hideTemperatureSensor": false,
            "hideHumiditySensor": false,
            "enableFreezeSensor": true,
            "freezeThresholdCelsius": 2
          }
        ]
      }
    }
  ]
}
```

You need a `name`. The settings page fills in `MyResideo` for you.

| Option | Required | Description |
|--------|:--------:|-------------|
| `name` | ✓ | The name you see in the Homebridge log |
| `credentials.consumerKey` | ✓ | The API Key of your Resideo developer application |
| `credentials.consumerSecret` | ✓ | The API Secret of your Resideo developer application |
| `credentials.refreshToken` | ✓ | OAuth2 refresh token. You get it when you link your account |
| `credentials.accessToken` | | OAuth2 access token. You get it when you link your account |
| `options.refreshRate` | | How many seconds to wait between polls. Default 120, minimum 30, maximum 86400. If you enter less or more, the plugin uses the nearest limit. If it isn't a number, the plugin uses the default. |
| `options.freezeThresholdCelsius` | | Default freeze threshold in °C, between −40 and 40. The plugin ignores a value outside that range. If you leave it out, the plugin uses the low-temperature limit set on each detector, or 4 °C if the detector doesn't report one. A threshold you set for one detector comes before this one. |
| `options.offlineHoldMinutes` | | How many minutes a detector must stay unreachable before HomeKit and PagerDuty show it offline. Default 10, from 0–60. If you enter less or more, the plugin uses the nearest limit. 0 turns the hold off. See [Offline hold](#offline-hold). |
| `options.diagnosticsInterval` | | Seconds between health lines in the log. Default 0 (off). If you enter 1–29, the plugin uses 30. Maximum is 86400 (24h). |
| `options.structuredLogs` | | If diagnostics are on, also log each report as a line of JSON, for other programs to read. Default false. |
| `options.pagerdutySignals` | | Tells homebridge-pagerduty when something needs attention, so it can page you. It's off until you turn it on. See [PagerDuty](#pagerduty). Needs Node 22.13 or later. |
| `options.devices[]` | | Settings for one detector (see below) |

You can change some settings for one detector (`options.devices[]`), matched by its `deviceID`:

| Option | Required | Description |
|--------|:--------:|-------------|
| `deviceID` | ✓ | The Honeywell device ID of the detector. The plugin ignores an entry without one |
| `name` | | Another name for the accessory |
| `hideTemperatureSensor` | | Hide the temperature sensor |
| `hideHumiditySensor` | | Hide the humidity sensor |
| `enableFreezeSensor` | | Add a freeze contact sensor for this detector |
| `freezeThresholdCelsius` | | Freeze threshold in °C for this detector, between −40 and 40. The plugin ignores a value outside that range |

[AUTH.md](AUTH.md) explains how to link your account, in the settings or with `npm run get-tokens`.

## How devices appear

| Type | Honeywell `deviceClass` | HomeKit services |
|------|-------------------------|------------------|
| WiFi Water Leak & Freeze Detector | `LeakDetector` | Leak Sensor and Battery. Temperature and Humidity, unless you hide them. A Contact Sensor for freezing, if you turn on `enableFreezeSensor` |

If a temperature, humidity, or battery reading is missing, HomeKit shows a fault. If a temperature or humidity reading stays missing, its tile shows No Response instead of an old value.

If a detector is offline, or has any active alarm such as high humidity, the Leak Sensor shows a fault. The plugin logs the type of alarm when it changes.

A freeze contact sensor trips when the temperature is at or below the threshold.

## When the state is not known

If a tile says "no leak" or "no freeze", it must mean that a detector said so recently. When the plugin can't be sure of a value, HomeKit shows **No Response** for it:

| Situation | What HomeKit shows |
|-----------|--------------------|
| Homebridge has just started, and Resideo hasn't answered yet | No Response. You don't see the state from before the restart as if it were current. |
| The config is invalid, or Resideo refuses the account link | No Response until you fix that |
| Resideo stops answering | The last state for as long as the [offline hold](#offline-hold), then No Response. This is never shorter than 5 minutes, or than two polls and their retries, so one missed poll changes nothing. |
| Resideo says the detector is unreachable | The last state for as long as the offline hold, then No Response with a fault. If that state is already too old to show, such as after a long outage, No Response at once. If the answer itself says the detector is wet, you see the leak, and a later dry answer about the same unreachable detector doesn't end it during the hold. |
| The detector last checked in more than 2 days ago | The same as unreachable. Detectors upload one to three times a day, so at least one upload is missing. |
| The answer has no water state, or no temperature | No Response for that sensor, once the last value it had is too old |
| Resideo's list leaves a detector out | The plugin asks for that detector directly. If it answers, you see its live state. If it doesn't, No Response. |

The tile recovers on the next poll that gets an answer. If a detector dries out while Resideo can't reach it, you only see it as dry once Resideo can reach it again.

To measure the hold, and the time since Resideo's last answer, the plugin goes by how long the host has been running, not by its clock. So if the clock is wrong after a power cut and is then corrected, a working tile doesn't change to No Response. Time that the host spends asleep counts.

## Polling and check-in

`refreshRate` is how often the plugin asks Resideo for the latest data. The detector itself uploads on its own schedule, 1–3 times a day, depending on the update frequency you chose in the Resideo app. So however often the plugin asks, the leak and sensor data in HomeKit is only as new as the detector's `lastCheckin`.

A poll only logs what changed: a leak, online or offline, a low battery, freezing, or an alarm. You see each change once. If a poll misses a detector now and then, you only see that in debug mode.

When `lastCheckin` moves forward, the plugin logs one line that starts with the detector's name and shows its current readings and how long the poll took.

### Offline hold

During a problem at Resideo, its API can answer as usual but say that your detectors are unreachable, with a battery of 0% and without their readings and alarms. The detectors are fine, and the next poll or two brings the real data. `offlineHoldMinutes` (default 10) sets how long Resideo must keep saying that a detector is unreachable before the plugin believes it.

During the hold, HomeKit keeps the last state that the plugin trusts: online, battery, temperature, humidity and alarms. The log doesn't say that the detector is offline, and PagerDuty doesn't page you for it. A leak still shows and pages at once, and it stays until Resideo can reach the detector and says it's dry. If the plugin last read the detector too long ago to show that state, such as before a long outage, HomeKit shows No Response instead.

If the detector is still unreachable after the hold, it shows No Response and a fault. It has no battery reading, because the 0% isn't a real one.

The hold also works across a short restart. The plugin then uses the state it last saved in the Homebridge accessory cache, if that state isn't too old. The limit is the same as when Resideo stops answering, see [When the state is not known](#when-the-state-is-not-known). After a longer stop, the plugin can't use it.

## Discovery and stale removal

When Homebridge starts, the plugin looks for every water leak detector in all the locations on your account.

It looks again if Resideo refuses one detector, or says that it doesn't exist (404), but still answers for another one. It does that within seconds, and then about once an hour for as long as this goes on. That way, a detector that has left the account is removed without a restart, after the wait described below.

If the search at startup fails, the plugin keeps trying, and waits longer each time, up to about 5 minutes. You don't have to restart Homebridge. Only two answers make it stop, because you have to change the config for either one: Resideo says that the refresh token is no longer valid, or that the Consumer Key or Secret is wrong.

If Resideo sends an empty or partial device list during an outage, the plugin keeps the detectors you have and keeps looking. When a list leaves a detector out, the plugin also asks for that detector directly. As long as it answers, it stays in HomeKit with its live state.

The plugin only removes a detector after it's been missing for 24 hours. Missing means that every list left it out, and that it didn't answer when the plugin asked for it directly. Only the time between two good lists counts. These add no time:

- An empty list, or a list with an entry that the plugin can't read.
- A failed request.
- An unstable connection: the circuit breaker is open, the sign-in is failing, or every poll fails.

The plugin saves that time, so restarting Homebridge doesn't start the wait again. If the detector is in a list again, or answers, the wait starts over. That's why a long problem at Resideo can't empty HomeKit. Until a missing detector is removed, its tile shows No Response. To remove it sooner, delete the accessory from the cache in the Homebridge UI.

If you've just added a detector to your Honeywell Home account, restart Homebridge to pick it up.

The plugin refreshes its tokens before they expire. After every successful refresh, it saves the current refresh and access tokens in its own file in the Homebridge storage folder, and leaves `config.json` alone. If several requests need a new token at the same time, they share one refresh. If you change the platform `name`, the plugin finds the tokens it saved under the old name.

If requests to Resideo keep failing, a circuit breaker opens, and for a while the plugin doesn't send any. Then it sends one request at a time to test whether Resideo is back. Each poll tests with another detector, so one that always fails doesn't keep the others from being read. In the log, OPEN is a warning. HALF_OPEN, which is a test, and CLOSED, which means that Resideo is back, are info lines.

## Diagnostics

`diagnosticsInterval` is 0 by default, which means off. Set it to a number of seconds, and the plugin logs a health report that often. If you enter 1–29, it uses 30.

Each report says `healthy` or `degraded`. It shows how many detectors are online, the state of the connection to Resideo (`live` / `connecting` / `stopped` / `auth-failed`), and how fast the API answers (p50/p95, with the number of requests and errors).

You also see an active leak, and the circuit breaker when it's not CLOSED. The time until the token expires, and the full counters, are only in the optional JSON.

When the health has changed between healthy and degraded, you see an extra line right after the next report. If you turn on `structuredLogs`, the plugin also logs each of these lines as JSON.

[FEATURES.md](FEATURES.md) lists everything the plugin does to stay reliable. [DEVELOPMENT.md](../DEVELOPMENT.md) describes how the code is built.

In these reports, `auth-failed` means that a token refresh failed a short time ago. It's separate from the PagerDuty signal with the same name.

## PagerDuty

The plugin can page you through [homebridge-pagerduty](https://github.com/tbaur/homebridge-pagerduty) when something needs attention. It needs Node 22.13 or later, and it's off until you turn it on.

1. Turn on **Send Signals to PagerDuty** (`options.pagerdutySignals`) in this plugin's settings, under **General**.
2. Restart Homebridge.
3. In homebridge-pagerduty's settings, allow homebridge-myresideo to page, save, and restart Homebridge again. [Signals from other plugins](https://github.com/tbaur/homebridge-pagerduty/blob/main/docs/SIGNALS.md#let-a-plugin-page) explains each step, and what else you can set for each signal.

Each of these opens a PagerDuty alert when it starts, and resolves the alert when it's over. The page doesn't say which detector it is.

| Signal | Severity | Active when |
| --- | --- | --- |
| `leak` | critical | A water leak detector in HomeKit is wet |
| `detector-offline` | error | A water leak detector in HomeKit is offline |
| `low-battery` | warning | A water leak detector in HomeKit reports a battery at or below 15% |
| `auth-failed` | error | Resideo refuses the sign-in |
| `cloud-offline` | error | The plugin has had no data about any detector for 5 minutes, or Resideo reports every detector offline |

What turns each signal on and off:

- `leak` follows `waterPresent` in the data that Resideo has just sent for a detector. Only a dry reading from a detector that Resideo can reach clears it. A dry reading from an unreachable detector doesn't, and neither does data without `waterPresent`. The plugin saves the last leak state that each detector proved, so this also works after a restart or a power cut. The summary is "A water leak detector is wet."
- `detector-offline` turns on when Resideo says that a detector isn't alive, is offline, or hasn't checked in, or when its last check-in was more than 2 days ago. That must last longer than the [offline hold](#offline-hold). A failed request doesn't count as offline. If the data doesn't say whether a detector can be reached, the plugin treats it as online. The summary is "A water leak detector is offline."
- If two or more detectors are in HomeKit and every one of them is offline, the plugin treats that as a problem at Resideo. `cloud-offline` pages instead, and `detector-offline` stays clear.
- `low-battery` turns on when a detector reports a battery at or below 15%. If a detector that Resideo can reach reports no battery level, that doesn't count as low. The battery in the data for an unreachable detector isn't a real reading, so it neither turns the signal on nor clears it. When a low battery dies, the page stays open, even after a restart. The summary is "A water leak detector battery is low."
- `auth-failed` turns on when Resideo rejects the account link, refuses this developer app (HTTP 403), or rejects the Consumer Key or Secret. The summary says which one it is. These don't turn it on: a 404, a 429, a network timeout, an open circuit breaker, or a 401 that the plugin is about to fix with a new token. The state with the same name in the [diagnostics](#diagnostics) doesn't turn it on either.
- `cloud-offline` turns on after 5 minutes without data about any detector. The plugin counts from its start, and again from the start of each later outage. More failures during that time don't start the count again. It stays off while `auth-failed` is on. If the plugin can't write to the signal file when the five minutes are over, it tries again for as long as the outage lasts. The summary is "Homebridge has not reached Resideo for 5 minutes. Leak detector state in HomeKit may be stale."
- `cloud-offline` also turns on when Resideo answers, but reports every detector offline for longer than the hold. The summary is then "Resideo reports every water leak detector offline. This is most likely a Resideo cloud problem."

When a page opens and clears:

- `leak` and `low-battery` page as soon as the data for one detector says so. The plugin decides at the end of each poll whether `detector-offline` is on, and whether `cloud-offline` is on because every detector is offline.
- `leak`, `detector-offline` and `low-battery` only clear once the plugin knows that no detector in HomeKit has the problem anymore. A detector that it couldn't read keeps its last known state.
- After a restart, a detector that was last known to be wet still counts as wet, and a battery that was last known to be low still counts as low. `detector-offline` only pages once new data arrives.
- After a restart, a detector may still be offline if the plugin hasn't read it yet, or if it's still inside the offline hold. So it doesn't clear the `detector-offline` page. If `cloud-offline` is open because every detector was offline, that page also waits, until the plugin knows that Resideo can reach one of them.
- A detector doesn't keep the leak page open for the others if it was last known to be dry, or if it was never reported wet, even while it stays offline. The same is true for `low-battery`.
- There's one exception. If a detector is offline or missing, and its saved leak state is damaged, nobody knows if it's wet. That detector keeps a leak page from before the restart open until it's back or is removed from HomeKit. It doesn't stop a later leak of another detector from clearing, because then the next leak couldn't page.
- A detector that's waiting for [removal](#discovery-and-stale-removal) doesn't stop a page from clearing if it was last known to be dry. If it was last known to be wet, it keeps the leak page open until it's removed.
- An empty device list doesn't clear `leak`, `detector-offline` or `low-battery`, and it doesn't count as reaching Resideo.

When Resideo refuses some requests but not others:

- If Resideo refuses a detector that the list leaves out, `auth-failed` doesn't turn on.
- If Resideo refuses one detector and answers for another, the plugin reads the list again first. It only pages if the refused detector is still in the list. While that page is open, the plugin reads the list about once an hour, so the page clears after the detector leaves the account.
- A device list from Resideo doesn't clear `auth-failed` by itself, because the poll that follows is still running. That poll clears it, but only if it doesn't run into a refused sign-in itself.

In the log and on disk:

- At startup, before the first request, the plugin logs the line `homebridge-pagerduty support is enabled (leak, detector-offline, low-battery, auth-failed, cloud-offline)` once. You don't see it if the setting is off, or if the plugin didn't start because of a problem in the config.
- When Homebridge shuts down, the plugin closes the signal file. That doesn't clear a signal.
- The signal file needs `node:sqlite`, which Node has from 22.13. On an older Node, the plugin logs one warning and works without signals. It writes nothing until you turn the setting on.

The summaries are always the same sentences. They never include a detector name, an account, or an address.

## Troubleshooting

1. **Check your credentials.** The Consumer Key and Secret must match your Resideo developer app, and your account must be linked.
2. **Link again if the log asks for it.** If it says "refresh token invalid", you need to link your account again. See [AUTH.md](AUTH.md).
3. **Check the Honeywell Home app.** Your detectors must be online there.
4. **HomeKit looks out of date.** The plugin can ask more often than the detector uploads. Each time a detector checks in, the plugin logs a line with its readings, so look for the last one.
5. **A detector disappeared after an outage.** That should only happen if every list left it out, and it didn't answer, for 24 hours. In the log, look for the circuit breaker going to OPEN, and for new searches after an empty list.
6. **A tile shows No Response.** The plugin doesn't know the detector's state right now. See [When the state is not known](#when-the-state-is-not-known), and check that the detector is online in the Honeywell Home app.
7. **Restart Homebridge** after you change the config, and after you add a detector to your account.

## Related docs

- [README](../README.md): how to install, and a short table of the options
- [AUTH.md](AUTH.md): how to link your Resideo account
- [API.md](API.md): the Honeywell Home API
- [FEATURES.md](FEATURES.md): the full list of features
- [DEVELOPMENT.md](../DEVELOPMENT.md)
- [SECURITY.md](../SECURITY.md)

## License

Copyright 2026 tbaur

Licensed under the Apache License, Version 2.0. See [LICENSE](../LICENSE) file for details.
