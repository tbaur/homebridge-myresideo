# Resideo / Honeywell Home API Reference

Account linking: [AUTH.md](AUTH.md). User-facing options: [README-DETAILED.md](README-DETAILED.md).

Evaluation of the API as published at <https://developer.honeywellhome.com>, scoped to what this plugin needs (OAuth2 + Water Leak Detector).

> **Important:** The base host is **`https://api.honeywellhome.com`**. The older `api.honeywell.com` host is deprecated and must not be used.

## Authentication — OAuth2 Authorization Code flow

Every API request requires **both**:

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

Resideo redirects back to `{redirectUri}?code={authorizationCode}&state={opaqueState}` (or `?error={oauthError}&state=…` if the user denies / the authorize step fails). This plugin always sends `state` and rejects a mismatched or missing value on the redirect (CSRF protection).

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

- `expires_in` is returned **as a string** (~`1799` seconds / ~30 min).
- The refresh token **rotates** — a new `refresh_token` may be returned and must be persisted, or the next refresh fails.
- An expired/invalid refresh token returns **`400 invalid_grant`** → the user must re-link their account.
- Any other failure of this endpoint, apart from a `400` and rejected API credentials (`401`), says nothing about the refresh token, so the plugin retries it.

## Locations

```
GET https://api.honeywellhome.com/v2/locations?apikey={apikey}
Authorization: Bearer {accessToken}
```

Returns an array of locations; each has a numeric `locationID` and a `devices` array (devices are embedded, so discovery needs only this one call).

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
| `deviceID` | string | Unique device ID (UUID). |
| `deviceClass` | string | `"LeakDetector"` for water leak detectors. |
| `deviceType` | string | `"Water Leak Detector"`. |
| `userDefinedDeviceName` | string | Name shown in the Honeywell Home app. |
| `waterPresent` | boolean | **True when water is detected** (drives Leak Sensor). |
| `currentSensorReadings.temperature` | number | Celsius. |
| `currentSensorReadings.humidity` | number | Percentage. |
| `batteryRemaining` | integer | Battery percent. |
| `hasDeviceCheckedIn` | boolean | Recently checked in. |
| `isDeviceOffline` / `isAlive` | boolean | Connectivity. `StatusActive` is the AND of `isAlive !== false`, `isDeviceOffline !== true`, `hasDeviceCheckedIn !== false`, and a `lastCheckin` less than 48 hours old. |
| `lastCheckin` | string | When the detector last uploaded. The timestamp names no time zone, so the plugin reads it as UTC and allows for the difference. A missing value is not treated as old. |
| `currentAlarms[]` | array | Active alarms; empty on healthy devices. Each entry is `{ "type": string, "created": ISO-timestamp }` per the published docs, with `type` values such as `HighTemperature`, `HighHumidity`, and `DeviceOffline`. The plugin surfaces any non-empty array (and an offline device) as a HomeKit `StatusFault`. |
| `deviceSettings.temp.low.limit` | number | Configured low-temp alert limit (Celsius) — used as the default freeze threshold. |

### Freeze detection

The API exposes no dedicated "freeze" boolean. This plugin derives a freeze condition by comparing `currentSensorReadings.temperature` against a threshold (per-device override → device's `deviceSettings.temp.low.limit` → plugin default of 4°C) and exposes it as an optional HomeKit Contact Sensor.

## Endpoints not used by this plugin

`thermostats` and `cameras` device types, and the `/devices/waterLeakDetectors/{deviceId}/history` (temperature/humidity history) endpoint, are out of scope.
