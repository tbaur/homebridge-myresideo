/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview HomeKit accessory for a Resideo / Honeywell Home WiFi Water
 * Leak & Freeze Detector.
 *
 * Services exposed:
 *   - Leak Sensor      (water present)
 *   - Temperature      (current temperature, optional)
 *   - Humidity         (current relative humidity, optional)
 *   - Battery          (level + low-battery status)
 *   - Contact Sensor   (optional "freeze" trigger derived from temperature;
 *                       CONTACT_NOT_DETECTED == freezing)
 */

import type { PlatformAccessory, Service } from 'homebridge'

import type { LeakDetectorOptions, WaterLeakDetector } from '../types'
import {
  activeAlarmTypes,
  clampBatteryLevel,
  describeDeviceState,
  hasActiveAlarms,
  hasUsableDeviceId,
  isDeviceActive,
  isFreezing,
  isLeakDetected,
  isLowBattery,
  resolveFreezeThreshold,
} from '../utils'
import type ResideoPlatform from '../platform'

/** Snapshot of the human-meaningful state derived from a single poll. */
interface ObservedState {
  leak: boolean
  online: boolean
  /** `undefined` when no battery reading is available (state unknown). */
  lowBattery?: boolean
  batteryLevel?: number
  /** `undefined` when the freeze sensor is disabled or no temperature is known. */
  freezing?: boolean
  temperature?: number
  freezeThreshold?: number
  humidity?: number
}

/**
 * Clamp `value` into the range the characteristic itself advertises. HAP rejects
 * an out-of-range update with "characteristic was supplied illegal value" and
 * keeps the previous value, so an implausible reading (humidity above 100, a
 * temperature below the sensor floor) would otherwise log on every poll and never
 * land. The bounds are read from HAP rather than hardcoded so they track the
 * characteristic definition; one that declares no bounds is left alone.
 */
function clampToCharacteristicRange(
  service: Service,
  characteristic: Parameters<Service['updateCharacteristic']>[0],
  value: number,
): number {
  const props = service.getCharacteristic(characteristic)?.props
  return Math.min(Math.max(value, props?.minValue ?? -Infinity), props?.maxValue ?? Infinity)
}

export class LeakSensorAccessory {
  private readonly leakService: Service
  private readonly batteryService: Service
  private readonly temperatureService?: Service
  private readonly humidityService?: Service
  private readonly freezeService?: Service

  private readonly options: LeakDetectorOptions
  private readonly defaultFreezeThreshold?: number
  /** Last-logged alarm summary, so an unchanged alarm set isn't re-logged each poll. */
  private lastAlarmSignature?: string
  /** Last observed state, so transitions are logged once instead of every poll. */
  private prev?: Pick<ObservedState, 'leak' | 'online' | 'lowBattery' | 'freezing'>
  /**
   * The device's `lastCheckin` timestamp at the previous observation. These
   * detectors upload to the cloud only on their configured check-in period
   * (`deviceSettings.checkinPeriod`, the app's 1–3×/day update frequency), so a
   * change here marks a genuine device report-in rather than a routine poll that
   * returned the same unchanged cloud data.
   */
  private lastCheckinAt?: string
  /**
   * False after the silent baseline observation is established. The constructor
   * applies the discovery payload as that baseline (the platform already logs a
   * one-line boot state summary); only subsequent *transitions* are logged here.
   */
  private baselineEstablished = false

  constructor(
    private readonly platform: ResideoPlatform,
    private readonly accessory: PlatformAccessory,
    options: LeakDetectorOptions,
    defaultFreezeThreshold?: number,
  ) {
    this.options = options
    this.defaultFreezeThreshold = defaultFreezeThreshold
    const { Service, Characteristic } = this.platform
    const device = this.accessory.context.device as WaterLeakDetector

    // A restored accessory keeps the Name it was cached with, so write it on
    // every start or a renamed detector keeps its old name in HomeKit.
    this.accessory.getService(Service.AccessoryInformation)!
      .setCharacteristic(Characteristic.Name, this.displayName)
      .setCharacteristic(Characteristic.Manufacturer, 'Resideo')
      .setCharacteristic(Characteristic.Model, device.deviceType || 'Water Leak Detector')
      .setCharacteristic(Characteristic.SerialNumber, device.deviceID)
      .setCharacteristic(Characteristic.FirmwareRevision, device.firmwareVer || '0.0.0')

    this.leakService = this.accessory.getService(Service.LeakSensor)
      ?? this.accessory.addService(Service.LeakSensor)

    this.batteryService = this.accessory.getService(Service.Battery)
      ?? this.accessory.addService(Service.Battery)
    // These detectors are battery-powered and cannot be charged; declaring it
    // avoids HomeKit showing a misleading "not charging/charging" default.
    this.batteryService.setCharacteristic(
      Characteristic.ChargingState,
      Characteristic.ChargingState.NOT_CHARGEABLE,
    )

    if (!options.hideTemperatureSensor) {
      this.temperatureService = this.accessory.getService(Service.TemperatureSensor)
        ?? this.accessory.addService(Service.TemperatureSensor)
      // Distinct service names so broken-out tiles aren't all the accessory name.
      this.temperatureService.setCharacteristic(Characteristic.Name, `${this.displayName} Temperature`)
    } else {
      // The option was toggled off after the service had already been added to a
      // cached accessory; drop the now-orphaned service so it leaves HomeKit too.
      this.removeService(this.accessory.getService(Service.TemperatureSensor))
    }

    if (!options.hideHumiditySensor) {
      this.humidityService = this.accessory.getService(Service.HumiditySensor)
        ?? this.accessory.addService(Service.HumiditySensor)
      this.humidityService.setCharacteristic(Characteristic.Name, `${this.displayName} Humidity`)
    } else {
      this.removeService(this.accessory.getService(Service.HumiditySensor))
    }

    if (options.enableFreezeSensor) {
      this.freezeService = this.accessory.getService(Service.ContactSensor)
        ?? this.accessory.addService(Service.ContactSensor)
      this.freezeService.setCharacteristic(Characteristic.Name, `${this.displayName} Freeze`)
    } else {
      this.removeService(this.accessory.getService(Service.ContactSensor))
    }

    this.updateStatus(device)
  }

  /** HomeKit / log display name for this detector. */
  get displayName(): string {
    return this.options.name || this.accessory.displayName
  }

  /**
   * Remove an optional service that a cached accessory still carries after the
   * user disabled it (e.g. set `hideTemperatureSensor`/`hideHumiditySensor` or
   * cleared `enableFreezeSensor`). A no-op when the service was never present.
   */
  private removeService(service: Service | undefined): void {
    if (service) {
      this.accessory.removeService(service)
    }
  }

  /**
   * Push the latest device state into all HomeKit characteristics. `latencyMs`
   * is the wall-clock duration of the poll request that produced this payload,
   * used only to annotate the per-check-in report; it is absent for the initial
   * constructor observation.
   *
   * A payload without a `deviceID` is ignored rather than applied: the client and
   * discovery both reject those, so reaching here means something upstream changed,
   * and caching one would corrupt `context.device` and cost the user this accessory.
   */
  updateStatus(device: WaterLeakDetector, latencyMs?: number): void {
    if (!hasUsableDeviceId(device)) {
      this.platform.log.debug(
        `${this.displayName}: ignoring a status payload with no deviceID; keeping the last known state`,
      )
      return
    }
    this.accessory.context.device = device
    const { Characteristic } = this.platform

    // An unreachable device's readings are stale, and an active alarm is a
    // condition the user should see; both are surfaced as a HomeKit fault.
    const offline = !isDeviceActive(device)
    const leak = isLeakDetected(device)
    const alarmActive = hasActiveAlarms(device)

    this.leakService.updateCharacteristic(
      Characteristic.LeakDetected,
      leak
        ? Characteristic.LeakDetected.LEAK_DETECTED
        : Characteristic.LeakDetected.LEAK_NOT_DETECTED,
    )
    this.leakService.updateCharacteristic(Characteristic.StatusActive, !offline)
    // The Leak Sensor is the primary service, so it carries the device-level
    // fault (offline or any active alarm) as a single "needs attention" signal.
    this.leakService.updateCharacteristic(
      Characteristic.StatusFault,
      offline || alarmActive
        ? Characteristic.StatusFault.GENERAL_FAULT
        : Characteristic.StatusFault.NO_FAULT,
    )

    const battery = clampBatteryLevel(device.batteryRemaining)
    this.updateBattery(device, battery)

    const temperature = device.currentSensorReadings?.temperature
    if (this.temperatureService) {
      this.applyReading(this.temperatureService, Characteristic.CurrentTemperature, temperature, offline)
    }

    const humidity = device.currentSensorReadings?.humidity
    if (this.humidityService) {
      this.applyReading(this.humidityService, Characteristic.CurrentRelativeHumidity, humidity, offline)
    }

    const freeze = this.updateFreezeService(device, temperature, offline)

    this.logCheckIn(device, latencyMs)
    this.logActiveAlarms(device, alarmActive)
    this.logObservedState({
      leak,
      online: !offline,
      lowBattery: battery === undefined ? undefined : isLowBattery(device.batteryRemaining),
      batteryLevel: battery,
      freezing: freeze.freezing,
      temperature,
      freezeThreshold: freeze.threshold,
      humidity,
    })
    this.baselineEstablished = true
  }

  /**
   * Update the Battery service. Only asserts a level when the API reports one;
   * defaulting a missing reading to "100% / normal" would mislead during outages.
   * When the reading disappears, raise StatusFault so a stale level is not
   * presented as current (mirrors temperature/humidity handling).
   */
  private updateBattery(device: WaterLeakDetector, battery: number | undefined): void {
    const { Characteristic } = this.platform
    if (battery === undefined) {
      this.batteryService.updateCharacteristic(
        Characteristic.StatusFault,
        Characteristic.StatusFault.GENERAL_FAULT,
      )
      return
    }
    this.batteryService.updateCharacteristic(Characteristic.BatteryLevel, battery)
    this.batteryService.updateCharacteristic(
      Characteristic.StatusLowBattery,
      isLowBattery(device.batteryRemaining)
        ? Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
        : Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL,
    )
    this.batteryService.updateCharacteristic(
      Characteristic.StatusFault,
      Characteristic.StatusFault.NO_FAULT,
    )
  }

  /**
   * Update the optional freeze Contact Sensor and report the freeze state used
   * for logging. The state is only "known" (not `undefined`) when the sensor is
   * enabled and a real temperature reading backs it.
   */
  private updateFreezeService(
    device: WaterLeakDetector,
    temperature: number | undefined,
    offline: boolean,
  ): { freezing?: boolean, threshold?: number } {
    if (!this.freezeService) {
      return {}
    }
    const { Characteristic } = this.platform
    const threshold = resolveFreezeThreshold(
      device,
      this.options.freezeThresholdCelsius ?? this.defaultFreezeThreshold,
    )
    const freezing = isFreezing(temperature, threshold)
    this.freezeService.updateCharacteristic(
      Characteristic.ContactSensorState,
      freezing
        ? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
        : Characteristic.ContactSensorState.CONTACT_DETECTED,
    )
    // The derived freeze state is only as trustworthy as the temperature it's
    // computed from, so fault it when the reading is missing, unusable or stale.
    // This matches what `applyReading` treats as a reading, so the freeze sensor
    // and the temperature sensor cannot disagree about whether one exists.
    const hasReading = Number.isFinite(temperature)
    this.freezeService.updateCharacteristic(
      Characteristic.StatusFault,
      !hasReading || offline
        ? Characteristic.StatusFault.GENERAL_FAULT
        : Characteristic.StatusFault.NO_FAULT,
    )
    return { freezing: hasReading ? freezing : undefined, threshold }
  }

  /**
   * Log a one-line, named readings summary when the device's cloud check-in
   * timestamp (`lastCheckin`) advances. Because these detectors upload to the
   * cloud only on their configured check-in period (`deviceSettings.checkinPeriod`,
   * the Resideo app's 1–3×/day update frequency), most polls return unchanged
   * cloud data; keying on `lastCheckin` fires this only on a genuine fresh report,
   * so the log reflects each device update — identified by name, with its current
   * readings and the poll latency — without the noise of every poll. The first
   * observation records the baseline silently (the platform's boot summary
   * already reports startup state). A payload with no `lastCheckin` is treated as
   * "cannot tell" and stays silent rather than logging on unchanged data.
   */
  private logCheckIn(device: WaterLeakDetector, latencyMs?: number): void {
    const current = device.lastCheckin
    if (!this.baselineEstablished) {
      this.lastCheckinAt = current
      return
    }
    if (current === undefined) {
      return
    }
    if (this.lastCheckinAt !== undefined && current !== this.lastCheckinAt) {
      const summary = describeDeviceState(device, this.options, this.defaultFreezeThreshold, {
        includeReachability: false,
      })
      const latency = typeof latencyMs === 'number' ? ` (Latency: ${latencyMs}ms)` : ''
      this.platform.log.info(`${this.displayName}: ${summary}${latency}`)
    }
    this.lastCheckinAt = current
  }

  /**
   * Emit a one-time diagnostic when the active-alarm set changes, so users can
   * see *which* condition (e.g. `HighHumidity`) drove the fault without re-logging
   * the same alarms on every poll. Alarm type strings carry no account data.
   */
  private logActiveAlarms(device: WaterLeakDetector, alarmActive: boolean): void {
    if (!this.baselineEstablished) {
      // Record the baseline silently: the platform's boot summary already reports
      // any alarm active at startup, so only later changes should log here.
      this.lastAlarmSignature = alarmActive ? activeAlarmTypes(device).join(',') : undefined
      return
    }
    if (!alarmActive) {
      if (this.lastAlarmSignature !== undefined) {
        this.platform.log.info(`${this.displayName}: alarms cleared`)
      }
      this.lastAlarmSignature = undefined
      return
    }
    const types = activeAlarmTypes(device)
    const signature = types.join(',')
    if (signature === this.lastAlarmSignature) {
      return
    }
    this.lastAlarmSignature = signature
    const summary = types.length > 0 ? types.join(', ') : 'unspecified'
    this.platform.log.warn(`${this.displayName}: active alarm(s) reported: ${summary}`)
  }

  /**
   * Log human-meaningful state transitions once when they flip (so the log
   * reflects what changed each poll, not the unchanging baseline), and emit a
   * full per-poll snapshot at debug level. The constructor applies the discovery
   * payload as a silent baseline (for healthy *and* abnormal devices): the
   * platform logs a one-line boot state summary per device at startup, so
   * transitions are only reported here on later polls.
   */
  private logObservedState(state: ObservedState): void {
    const prev = this.prev
    const name = this.displayName
    const { log } = this.platform

    // Only after a baseline exists; the discovery-time observation is silent.
    if (this.baselineEstablished && prev !== undefined) {
      if (state.leak && !prev.leak) {
        log.warn(`${name}: LEAK DETECTED`)
      } else if (!state.leak && prev.leak) {
        log.info(`${name}: leak cleared`)
      }

      if (!state.online && prev.online) {
        log.info(`${name}: went offline`)
      } else if (state.online && !prev.online) {
        log.info(`${name}: back online`)
      }

      if (state.lowBattery !== undefined) {
        if (state.lowBattery && !prev.lowBattery) {
          log.info(`${name}: low battery (${state.batteryLevel}%)`)
        } else if (!state.lowBattery && prev.lowBattery) {
          log.info(`${name}: battery recovered (${state.batteryLevel}%)`)
        }
      }

      if (state.freezing !== undefined) {
        if (state.freezing && !prev.freezing) {
          log.info(`${name}: freezing (${state.temperature}°C ≤ ${state.freezeThreshold}°C)`)
        } else if (!state.freezing && prev.freezing) {
          log.info(`${name}: above freeze threshold (${state.temperature}°C)`)
        }
      }

      if (
        state.leak !== prev.leak
        || state.online !== prev.online
        || state.lowBattery !== prev.lowBattery
        || state.freezing !== prev.freezing
      ) {
        this.platform.recordStateChange()
      }
    }

    this.prev = {
      leak: state.leak,
      online: state.online,
      lowBattery: state.lowBattery,
      freezing: state.freezing,
    }

    const fmt = (value: number | undefined, unit: string): string =>
      typeof value === 'number' ? `${value}${unit}` : 'n/a'
    log.debug(
      `${name}: poll ok — leak=${state.leak}, temp=${fmt(state.temperature, '°C')}, `
      + `humidity=${fmt(state.humidity, '%')}, battery=${fmt(state.batteryLevel, '%')}, online=${state.online}`,
    )
  }

  /**
   * Update a sensor reading. Pushes the value whenever one is present (so the
   * last-known reading is still shown), and raises a general fault when the
   * reading is missing or the device is offline (and the value is therefore
   * stale) instead of presenting unreliable data as current.
   *
   * A non-finite value (NaN or Infinity from a malformed payload) says nothing
   * about the sensor, so it counts as missing rather than being presented as
   * data; a usable value is clamped to what the characteristic accepts.
   */
  private applyReading(
    service: Service,
    characteristic: Parameters<Service['updateCharacteristic']>[0],
    value: number | undefined,
    deviceOffline: boolean,
  ): void {
    const { Characteristic } = this.platform
    const hasReading = typeof value === 'number' && Number.isFinite(value)
    if (hasReading) {
      service.updateCharacteristic(characteristic, clampToCharacteristicRange(service, characteristic, value))
    }
    service.updateCharacteristic(
      Characteristic.StatusFault,
      !hasReading || deviceOffline
        ? Characteristic.StatusFault.GENERAL_FAULT
        : Characteristic.StatusFault.NO_FAULT,
    )
  }
}
