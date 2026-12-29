/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Plugin-wide constants and Resideo / Honeywell Home API endpoints.
 */

/** Name used to register the plugin with Homebridge (must match package.json name). */
export const PLUGIN_NAME = 'homebridge-myresideo'

/** Platform identifier referenced in the user's Homebridge config. */
export const PLATFORM_NAME = 'MyResideo'

/** Prefix used when generating stable HAP accessory UUIDs. */
export const UUID_PREFIX = 'myresideo-'

/**
 * Base host for the Resideo / Honeywell Home API.
 *
 * All requests must target `api.honeywellhome.com`; the older `api.honeywell.com`
 * host is deprecated and must not be used.
 *
 * @see https://developer.honeywellhome.com
 */
export const API_BASE_URL = 'https://api.honeywellhome.com'

/** OAuth2 authorize endpoint (browser redirect target). */
export const AUTHORIZE_URL = `${API_BASE_URL}/oauth2/authorize`

/** OAuth2 token endpoint (authorization_code exchange and refresh_token). */
export const TOKEN_URL = `${API_BASE_URL}/oauth2/token`

/** Returns all locations (and their devices) for the authenticated user. */
export const LOCATIONS_URL = `${API_BASE_URL}/v2/locations`

/** Base path for device resources. Append `/{deviceType}` and `/{deviceId}`. */
export const DEVICES_URL = `${API_BASE_URL}/v2/devices`

/** Device-type path segment for WiFi Water Leak & Freeze Detectors. */
export const WATER_LEAK_DETECTOR_TYPE = 'waterLeakDetectors'

/** Honeywell `deviceClass` value identifying a water leak detector. */
export const LEAK_DETECTOR_DEVICE_CLASS = 'LeakDetector'

/** Default polling interval (seconds) for refreshing device status. */
export const DEFAULT_REFRESH_RATE_SEC = 120

/** Minimum allowed polling interval (seconds) to avoid hammering the API. */
export const MIN_REFRESH_RATE_SEC = 30

/**
 * Maximum allowed polling interval (seconds). An upper bound matters as much as the
 * lower one: Node clamps any `setInterval` delay above 2^31-1 ms (~24.9 days) down
 * to 1 ms, so an out-of-range value would silently become a tight poll loop that
 * hammers the API. A day is already far longer than the detectors' own check-in
 * period, so nothing useful lives above it.
 */
export const MAX_REFRESH_RATE_SEC = 86_400

/** Default request timeout (ms) for API calls (including token refresh). */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

/** Maximum number of token-refresh attempts before surfacing the failure. */
export const MAX_TOKEN_REFRESH_ATTEMPTS = 3

/** Maximum number of attempts for a single API request before surfacing the failure. */
export const MAX_API_RETRY_ATTEMPTS = 3

/** Upper bound on how long a server-supplied `Retry-After` can pause a retry. */
export const MAX_RETRY_AFTER_MS = 60_000

/**
 * Cap on how many bytes a single API or token response body may buffer. Real
 * Resideo payloads are a few KB; this guards against a buggy/hostile endpoint
 * streaming an unbounded body into memory and exhausting the process.
 */
export const MAX_RESPONSE_BODY_BYTES = 5 * 1024 * 1024

/**
 * Number of devices polled concurrently each cycle. Keeps API fan-out bounded
 * while still parallelizing so cycle time does not grow linearly with devices.
 */
export const POLL_DEVICE_CONCURRENCY = 4

/**
 * Self-healing discovery: if initial device discovery fails (transient cloud or
 * network outage at boot), retry with capped exponential backoff instead of
 * leaving the plugin permanently inert until a manual Homebridge restart.
 */
export const INITIAL_DISCOVERY_RETRY_MS = 15_000

/** Upper bound on the self-healing discovery backoff. */
export const MAX_DISCOVERY_RETRY_MS = 5 * 60_000

/**
 * Consecutive non-empty discoveries that must omit a cached detector before it
 * is unregistered. A single partial locations payload during a Resideo outage
 * must not wipe HomeKit accessories that are only temporarily missing.
 */
export const STALE_REMOVAL_CONFIRMATIONS = 3

/**
 * How long a detector must stay missing from Resideo's list before it is
 * unregistered. The confirmations above arrive within a minute of startup, and
 * one Resideo incident can return the same partial list for hours. Removing an
 * accessory costs the user its room and automations, so waiting a day is cheap.
 */
export const STALE_REMOVAL_MIN_MS = 24 * 60 * 60_000

/**
 * How often the device list is read again while Resideo refuses a detector that
 * the list still has and answers for another one. The refused one may leave the
 * account later, and only the list shows that.
 */
export const REFUSED_LIST_INTERVAL_MS = 60 * 60_000

/**
 * After this many empty-discovery attempts, per-attempt notices move to debug.
 * A single info line is logged at that transition so quiet does not look like
 * the plugin gave up; the next info line is when detectors return.
 */
export const EMPTY_DISCOVERY_QUIET_AFTER_ATTEMPTS = 3

/**
 * Refresh the access token this many milliseconds before it actually expires,
 * so an in-flight poll never races a token expiry.
 */
export const TOKEN_REFRESH_BUFFER_MS = 60_000

/** Fallback access-token lifetime (seconds) when the API omits `expires_in`. */
export const DEFAULT_TOKEN_TTL_SEC = 1799

/**
 * Floor on the usable lifetime of an access token after subtracting the refresh
 * buffer. Guards against a pathologically short `expires_in` (≤ the buffer)
 * causing every {@link getAccessToken} call to treat a brand-new token as
 * already expired and stampede the auth endpoint.
 */
export const MIN_TOKEN_LIFETIME_MS = 30_000

/** Battery percentage at or below which HomeKit reports "low battery". */
export const LOW_BATTERY_THRESHOLD = 15

/**
 * How long a detector must stay unreachable before HomeKit and PagerDuty see it
 * offline. Resideo's cloud sometimes returns a placeholder record (unreachable,
 * battery 0) for a few minutes while the detector itself is fine.
 */
export const DEFAULT_OFFLINE_HOLD_MIN = 10

/** Upper bound on `offlineHoldMinutes`, so a real outage is never hidden for long. */
export const MAX_OFFLINE_HOLD_MIN = 60

/**
 * Shortest time HomeKit keeps a reading that Resideo has stopped confirming,
 * before it shows No Response. This is also how long the cloud-offline signal
 * waits before it says that the state in HomeKit may be stale.
 */
export const MIN_READING_LIMIT_MS = 5 * 60_000

/**
 * Age at which a detector's last check-in means its data is old. Detectors
 * upload one to three times a day, so this is at least one missed upload for
 * the slowest setting. The second day is slack: Resideo's timestamps name no
 * time zone, so an age can be up to half a day out.
 */
export const MAX_CHECK_IN_AGE_MS = 48 * 60 * 60_000

/**
 * Minimum allowed diagnostics interval (seconds). Below this the health report
 * would spam the log without adding signal; a sub-minimum value is clamped up.
 */
export const MIN_DIAGNOSTICS_INTERVAL_SEC = 30

/**
 * Maximum allowed diagnostics interval (seconds). Bounded for the same reason as
 * {@link MAX_REFRESH_RATE_SEC}: an over-range `setInterval` delay collapses to 1 ms.
 */
export const MAX_DIAGNOSTICS_INTERVAL_SEC = 86_400

/**
 * How long after a failed token refresh the plugin keeps reporting degraded
 * health, so a transient refresh blip is visible in diagnostics for a sensible
 * window rather than only on the exact heartbeat that coincided with it.
 */
export const TOKEN_REFRESH_FAILURE_COOLDOWN_MS = 5 * 60_000

/**
 * Default temperature (Celsius) at or below which the detector is considered to
 * be in a "freeze" condition. Used when the device does not expose its own
 * configured low-temperature limit.
 */
export const DEFAULT_FREEZE_THRESHOLD_C = 4
