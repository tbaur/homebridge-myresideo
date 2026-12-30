# Resideo / Honeywell Home API Reference

[AUTH.md](AUTH.md) explains how to link your account. [README-DETAILED.md](README-DETAILED.md) explains the options.

This page describes the API as published at <https://developer.honeywellhome.com>, but only the parts that this plugin needs: OAuth2 and the Water Leak Detector.

> **Important:** Always use the host **`https://api.honeywellhome.com`**. The older `api.honeywell.com` is deprecated, so never use it.

## Authentication — OAuth2 Authorization Code flow

Every API request needs **both** of these:

1. An OAuth2 **bearer access token** in the `Authorization` header.
2. The developer **`apikey`** (your Consumer/API Key) as a **query parameter**.

### 1. Authorize (browser redirect)

```
GET https://api.honeywellhome.com/oauth2/authorize
      ?response_type=code
      &client_id={apikey}
      &redirect_uri={redirectUri}
      &state={opaqueState}
```

Resideo then redirects back to `{redirectUri}?code={authorizationCode}&state={opaqueState}`. If the user says no, or this step fails, it redirects to `?error={oauthError}&state=…` instead. This plugin always sends `state`. If the value is missing from the redirect, or doesn't match, the plugin rejects it (CSRF protection).

### 2. Exchange the code for tokens

```
POST https://api.honeywellhome.com/oauth2/token
Authorization: Basic base64("{apikey}:{apiSecret}")
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&code={code}&redirect_uri={redirectUri}
```

Response:

```json
{
  "access_token": "<ACCESS_TOKEN>",
  "refresh_token": "<REFRESH_TOKEN>",
  "expires_in": "1799"
}
```

### 3. Refresh the access token

```
POST https://api.honeywellhome.com/oauth2/token
Authorization: Basic base64("{apikey}:{apiSecret}")
Content-Type: application/x-www-form-urlencoded

grant_type=refresh_token&refresh_token={refreshToken}
```

Notes:

- `expires_in` comes back **as a string** (~`1799` seconds / ~30 min).
- The refresh token **rotates**. The answer may have a new `refresh_token`, and you must save it, or the next refresh fails.
- If the refresh token has expired or isn't valid, the answer is **`400 invalid_grant`**, and the user must link the account again.
- Apart from a `400` and rejected API credentials (`401`), a failure here says nothing about the refresh token, so the plugin tries again.

## Locations

```
GET https://api.honeywellhome.com/v2/locations?apikey={apikey}
Authorization: Bearer {accessToken}
```

This returns an array of locations. Each one has a numeric `locationID` and a `devices` array. The devices are already in there, so one call is enough to find them all.

## Water Leak Detector

### Get a specific detector

```
GET https://api.honeywellhome.com/v2/devices/waterLeakDetectors/{deviceId}
      ?apikey={apikey}&locationId={locationId}
Authorization: Bearer {accessToken}
```

### Relevant response fields

| Field | Type | Meaning |
|---|---|---|
| `deviceID` | string | The unique ID of the device (UUID). |
| `deviceClass` | string | `"LeakDetector"` for water leak detectors. |
| `deviceType` | string | `"Water Leak Detector"`. |
| `userDefinedDeviceName` | string | The name you see in the Honeywell Home app. |
| `waterPresent` | boolean | **True when the detector is wet.** This sets the Leak Sensor. |
| `currentSensorReadings.temperature` | number | Celsius. |
| `currentSensorReadings.humidity` | number | Percent. |
| `batteryRemaining` | integer | Battery percent. |
| `hasDeviceCheckedIn` | boolean | Whether the device has checked in recently. |
| `isDeviceOffline` / `isAlive` | boolean | Whether Resideo can reach the device. `StatusActive` is true if all of these are: `isAlive !== false`, `isDeviceOffline !== true`, `hasDeviceCheckedIn !== false`, and a `lastCheckin` less than 48 hours old. |
| `lastCheckin` | string | When the detector last uploaded. The timestamp has no time zone, so the plugin reads it as UTC, and the limit of 48 hours leaves room for the difference. If the value is missing, it doesn't count as old. |
| `currentAlarms[]` | array | Active alarms. It's empty when nothing is wrong. According to the published docs, each entry is `{ "type": string, "created": ISO-timestamp }`, with `type` values such as `HighTemperature`, `HighHumidity`, and `DeviceOffline`. If there's any entry, or the device is offline, HomeKit shows a fault (`StatusFault`). |
| `deviceSettings.temp.low.limit` | number | The low-temperature alert limit set on the device (Celsius). The plugin uses it as the default freeze threshold. |

### Freeze detection

The API has no field that says "freezing". So the plugin compares `currentSensorReadings.temperature` with a threshold, and shows the result as an optional HomeKit Contact Sensor. The threshold is the first of these that's set: the one for this detector in your config, the default one in your config, or the device's `deviceSettings.temp.low.limit`. If none is set, it's 4°C.

## Endpoints not used by this plugin

The plugin doesn't use the `thermostats` and `cameras` device types, or `/devices/waterLeakDetectors/{deviceId}/history`, which has the temperature and humidity history.
