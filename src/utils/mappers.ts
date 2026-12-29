/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Pure helper functions for mapping Honeywell device state to
 * HomeKit-friendly values. Kept side-effect free so they are trivially testable.
 */

import {
  DEFAULT_FREEZE_THRESHOLD_C,
  LEAK_DETECTOR_DEVICE_CLASS,
  LOW_BATTERY_THRESHOLD,
  MAX_CHECK_IN_AGE_MS,
} from '../settings'
import type { LeakDetectorOptions, WaterLeakDetector } from '../types'

/** True when liquid water is currently detected. */
export function isLeakDetected(device: Pick<WaterLeakDetector, 'waterPresent'>): boolean {
  return device.waterPresent === true
}

/**
 * The leak state that a record proves, or `undefined` when it proves none.
 *
 * A record that says wet is always believed. Dry is believed only from a
 * detector that Resideo can reach: a record for an unreachable one says dry
 * whether or not the detector is wet.
 */
export function knownLeakState(
  device: Pick<WaterLeakDetector, 'waterPresent' | 'isAlive' | 'isDeviceOffline' | 'hasDeviceCheckedIn' | 'lastCheckin'>,
): boolean | undefined {
  if (isLeakDetected(device)) {
    return true
  }
  return device.waterPresent === false && isDeviceActive(device) ? false : undefined
}

/** True when battery percentage is at or below the low-battery threshold. */
export function isLowBattery(batteryRemaining: number | undefined, threshold = LOW_BATTERY_THRESHOLD): boolean {
  if (typeof batteryRemaining !== 'number' || Number.isNaN(batteryRemaining)) {
    return false
  }
  return batteryRemaining <= threshold
}

/**
 * Resolve the freeze threshold (Celsius) for a device, preferring an explicit
 * override, then the device's own configured low-temperature alert limit, then
 * the plugin default.
 */
export function resolveFreezeThreshold(
  device: Pick<WaterLeakDetector, 'deviceSettings'>,
  override?: number,
): number {
  if (typeof override === 'number' && !Number.isNaN(override)) {
    return override
  }
  const deviceLimit = device.deviceSettings?.temp?.low?.limit
  if (typeof deviceLimit === 'number' && !Number.isNaN(deviceLimit)) {
    return deviceLimit
  }
  return DEFAULT_FREEZE_THRESHOLD_C
}

/**
 * True when the latest temperature reading is at or below the freeze threshold.
 * Returns false when no reading is available (fail-safe: don't assert a freeze
 * we can't substantiate).
 */
export function isFreezing(temperatureC: number | undefined, threshold: number): boolean {
  // `Number.isFinite` rather than a NaN check alone: `-Infinity` is a number and
  // compares below every threshold, so a malformed reading would otherwise
  // assert a freeze this cannot substantiate.
  if (!Number.isFinite(temperatureC)) {
    return false
  }
  return (temperatureC as number) <= threshold
}

/**
 * Clamp a battery reading to the valid HomeKit 0-100 range, or return
 * `undefined` when no usable reading is available so callers can avoid
 * asserting a misleading default (e.g. a fake "100%" during an outage).
 */
export function clampBatteryLevel(batteryRemaining: number | undefined): number | undefined {
  if (typeof batteryRemaining !== 'number' || Number.isNaN(batteryRemaining)) {
    return undefined
  }
  return Math.max(0, Math.min(100, Math.round(batteryRemaining)))
}

/** Identify whether an API device record is a water leak detector. */
export function isWaterLeakDetector(device: Pick<WaterLeakDetector, 'deviceClass'>): boolean {
  return device.deviceClass === LEAK_DETECTOR_DEVICE_CLASS
}

/**
 * True when a device record carries the `deviceID` the platform depends on. The ID
 * seeds the accessory UUID, keys the handler map, and distinguishes a real detector
 * from a corrupt cache entry, so a record without one cannot be registered or
 * cached — it would later be pruned and unregister the accessory from HomeKit.
 */
export function hasUsableDeviceId(device: Pick<WaterLeakDetector, 'deviceID'>): boolean {
  return typeof device.deviceID === 'string' && device.deviceID !== ''
}

/**
 * True when the device reports at least one active alarm (e.g. HighTemperature,
 * HighHumidity, DeviceOffline). The array is empty on healthy devices. Guarded
 * with `Array.isArray` so a malformed/absent payload is treated as "no alarm"
 * rather than throwing.
 */
export function hasActiveAlarms(device: Pick<WaterLeakDetector, 'currentAlarms'>): boolean {
  return Array.isArray(device.currentAlarms) && device.currentAlarms.length > 0
}

/**
 * The distinct, non-empty alarm `type` strings currently active on a device, in
 * first-seen order. Useful for human-readable diagnostics; returns an empty
 * array when there are no alarms or none carry a usable `type`.
 */
export function activeAlarmTypes(device: Pick<WaterLeakDetector, 'currentAlarms'>): string[] {
  if (!Array.isArray(device.currentAlarms)) {
    return []
  }
  const types: string[] = []
  for (const alarm of device.currentAlarms) {
    const type = alarm?.type
    if (typeof type === 'string' && type.length > 0 && !types.includes(type)) {
      types.push(type)
    }
  }
  return types
}

/**
 * True when the last check-in is too old for the record to describe the
 * detector now. A missing or unreadable timestamp says nothing, so it is not old.
 */
function isCheckInOverdue(lastCheckin: string | undefined, now: number): boolean {
  if (typeof lastCheckin !== 'string') {
    return false
  }
  // Without a zone, `Date.parse` would use this host's own. Read it as UTC so
  // the answer does not depend on where Homebridge runs.
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(lastCheckin)
  const checkedInAt = Date.parse(hasZone ? lastCheckin : `${lastCheckin}Z`)
  return Number.isFinite(checkedInAt) && now - checkedInAt >= MAX_CHECK_IN_AGE_MS
}

/**
 * True when the device should be reported as active in HomeKit. Treats an
 * explicit offline/not-alive/not-checked-in signal as inactive; missing fields
 * are optimistically treated as active (the API omits them for healthy devices).
 * A check-in more than {@link MAX_CHECK_IN_AGE_MS} old is inactive whatever the
 * flags say, because its readings no longer describe the room.
 */
export function isDeviceActive(
  device: Pick<WaterLeakDetector, 'isAlive' | 'isDeviceOffline' | 'hasDeviceCheckedIn' | 'lastCheckin'>,
): boolean {
  return device.isAlive !== false
    && device.isDeviceOffline !== true
    && device.hasDeviceCheckedIn !== false
    && !isCheckInOverdue(device.lastCheckin, Date.now())
}

/**
 * Build a one-line, human-readable summary of a detector's state for the startup
 * discovery log. Healthy conditions render lowercase (`online`, `dry`); problems
 * (`OFFLINE`, `LEAK DETECTED`, `(LOW)`, `(FREEZING …)`, active alarms) are
 * capitalized so they stand out when scanning the boot log. Missing readings
 * render as `n/a` rather than a misleading default. The freeze annotation is
 * only shown when the freeze sensor is enabled and a real temperature backs it,
 * matching what is actually exposed to HomeKit. Carries no account data.
 *
 * Segments are pipe-delimited to match the diagnostics `Health:` line, so the
 * boot summary and the periodic health report read consistently in the log.
 * Pass `report.includeReachability: false` to drop the leading online/OFFLINE
 * segment (used by the per-check-in report, where a fresh report implies online).
 */
export function describeDeviceState(
  device: WaterLeakDetector,
  options: Pick<LeakDetectorOptions, 'enableFreezeSensor' | 'freezeThresholdCelsius'>,
  defaultFreezeThreshold?: number,
  report: { includeReachability?: boolean } = {},
): string {
  const parts: string[] = []
  // The per-check-in report omits the reachability word: a fresh report already
  // implies the device is online, and connectivity changes log as their own
  // transition. The startup summary keeps it for an at-a-glance status.
  if (report.includeReachability ?? true) {
    parts.push(isDeviceActive(device) ? 'online' : 'OFFLINE')
  }
  const leak = knownLeakState(device)
  parts.push(leak === undefined ? 'leak n/a' : leak ? 'LEAK DETECTED' : 'dry')

  const temperature = device.currentSensorReadings?.temperature
  if (typeof temperature === 'number' && Number.isFinite(temperature)) {
    const threshold = resolveFreezeThreshold(device, options.freezeThresholdCelsius ?? defaultFreezeThreshold)
    const freezing = options.enableFreezeSensor === true && isFreezing(temperature, threshold)
    parts.push(`${temperature}°C${freezing ? ` (FREEZING ≤ ${threshold}°C)` : ''}`)
  } else {
    parts.push('temp n/a')
  }

  const humidity = device.currentSensorReadings?.humidity
  parts.push(typeof humidity === 'number' && Number.isFinite(humidity) ? `${humidity}% RH` : 'humidity n/a')

  const battery = clampBatteryLevel(device.batteryRemaining)
  parts.push(battery === undefined
    ? 'battery n/a'
    : `battery ${battery}%${isLowBattery(device.batteryRemaining) ? ' (LOW)' : ''}`)

  const alarms = activeAlarmTypes(device)
  if (alarms.length > 0) {
    parts.push(`alarms: ${alarms.join(', ')}`)
  }

  return parts.join(' | ')
}
