/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Hold a detector's last trusted state while Resideo reports it
 * unreachable, until the report has lasted long enough to believe.
 *
 * During a Resideo cloud incident the API answers 200 with a placeholder
 * record: every reachability flag says unreachable, the battery reads 0, and
 * the readings and alarms are gone. The detector is fine and the next poll or
 * two returns the real record. Without a hold each blip flips HomeKit and
 * pages offline and low battery, then resolves both minutes later.
 */

import type { WaterLeakDetector } from './types'
import { elapsedMs } from './utils/clock'
import { isDeviceActive } from './utils/mappers'

/** What callers should apply for one detector body. */
export interface HeldDevice {
  /** The record to show. A fresh leak always shows; a held leak is never cleared by a placeholder. */
  device: WaterLeakDetector
  /**
   * True while an unreachable report is inside the hold. Callers that page
   * must not treat this record as offline.
   */
  isOfflineHeld: boolean
}

interface HoldEntry {
  /**
   * Last record that said the detector was reachable. It is marked wet when an
   * unreachable record says so, because only a reachable one can end a leak.
   * Without such a record, it is the unreachable one that says wet.
   */
  trusted?: WaterLeakDetector
  /** When the last reachable record arrived. */
  trustedAt?: number
  /** When the first unreachable report in the current run arrived. */
  unreachableSince?: number
}

/**
 * Drop the battery from an unreachable record. Resideo sends 0 there, and an
 * unreachable detector has no battery reading worth reporting.
 */
export function withoutPlaceholderBattery(device: WaterLeakDetector): WaterLeakDetector {
  if (isDeviceActive(device) || device.batteryRemaining === undefined) {
    return device
  }
  const { batteryRemaining: _omitted, ...rest } = device
  return rest
}

/** Per-detector offline hold. One instance serves every detector. */
export class DeviceHold {
  readonly #holdMs: number
  readonly #trustMs: number
  readonly #now: () => number
  readonly #entries = new Map<string, HoldEntry>()

  /**
   * `trustMs` is how old the last reachable record may be when the first
   * unreachable report arrives. After a longer gap, nobody knows what happened in
   * between. The clock is not the wall clock, so a host whose clock is set right
   * cannot end a hold early or keep one.
   */
  constructor(holdMs: number, trustMs: number, now: () => number = elapsedMs) {
    this.#holdMs = holdMs
    this.#trustMs = trustMs
    this.#now = now
  }

  /**
   * Remember a reachable record from before this process started, such as the
   * one on a cached accessory, so a placeholder at boot can be held. `ageMs` is
   * how old it is, because a restart must not make it new. Ignored once a live
   * record exists or when the record is not reachable.
   */
  seed(device: WaterLeakDetector | undefined, ageMs: number): void {
    if (!device || !isDeviceActive(device) || this.#entries.has(device.deviceID)) {
      return
    }
    this.#entries.set(device.deviceID, { trusted: device, trustedAt: this.#now() - ageMs })
  }

  /** Filter one fresh body. Call for every body, from polls and from discovery. */
  apply(raw: WaterLeakDetector): HeldDevice {
    const entry = this.#entries.get(raw.deviceID) ?? {}
    this.#entries.set(raw.deviceID, entry)

    const now = this.#now()
    if (isDeviceActive(raw)) {
      entry.trusted = raw
      entry.trustedAt = now
      entry.unreachableSince = undefined
      return { device: raw, isOfflineHeld: false }
    }

    if (entry.unreachableSince === undefined) {
      entry.unreachableSince = now
      if (now - (entry.trustedAt ?? now) >= this.#trustMs) {
        entry.trusted = undefined
      }
    }
    const reported = withoutPlaceholderBattery(raw)
    if (raw.waterPresent === true) {
      entry.trusted = entry.trusted ? { ...entry.trusted, waterPresent: true } : reported
    }
    if (now - entry.unreachableSince >= this.#holdMs) {
      return { device: reported, isOfflineHeld: false }
    }
    if (!entry.trusted) {
      return { device: reported, isOfflineHeld: true }
    }
    return { device: entry.trusted, isOfflineHeld: true }
  }

  /** Forget a detector that left HomeKit. */
  release(deviceId: string): void {
    this.#entries.delete(deviceId)
  }
}
