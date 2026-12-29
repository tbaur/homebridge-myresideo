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
 *
 * HomeKit reads every value through a handler that answers only while the value
 * is known. When it is not, the read fails and the Home app shows No Response:
 * a tile that says "no leak" must mean that somebody looked.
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
  isLowBattery,
  knownLeakState,
  resolveFreezeThreshold,
} from '../utils'
import { elapsedMs } from '../utils/clock'
import type ResideoPlatform from '../platform'

/**
 * Where a record came from: `live` is what Resideo just said, `held` is the last
 * trusted record shown through a short unreachable report, and `cached` is what
 * Homebridge saved before this process started.
 */
export type RecordSource = 'live' | 'held' | 'cached'

type CharacteristicType = Exclude<Parameters<Service['getCharacteristic']>[0], string>

/** Snapshot of the human-meaningful state derived from a single poll. */
interface ObservedState {
  /** `undefined` when the record proves neither wet nor dry. */
  leak?: boolean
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
  characteristic: CharacteristicType,
  value: number,
): number {
  const props = service.getCharacteristic(characteristic)?.props
  return Math.min(Math.max(value, props?.minValue ?? -Infinity), props?.maxValue ?? Infinity)
}

/** True when the service has this characteristic. `getCharacteristic` would add an optional one. */
function hasCharacteristic(service: Service, type: CharacteristicType): boolean {
  return service.characteristics.some(existing => existing.UUID === type.UUID)
}

/**
 * Make a restored accessory answer every read with No Response.
 *
 * Homebridge restores the values HomeKit last saw. Without a handler they are
 * served as if they were current: before the first answer from Resideo, for as
 * long as the config is invalid, and for good when sign-in is refused. A
 * {@link LeakSensorAccessory} replaces these handlers with its own. This does
 * not use the saved context, which may be missing or damaged.
 */
export function refuseReadings(platform: ResideoPlatform, accessory: PlatformAccessory): void {
  const { Service, Characteristic } = platform
  const readings: Array<[Parameters<PlatformAccessory['getService']>[0], CharacteristicType[]]> = [
    [Service.LeakSensor, [Characteristic.LeakDetected, Characteristic.StatusActive]],
    [Service.Battery, [Characteristic.BatteryLevel, Characteristic.StatusLowBattery]],
    [Service.TemperatureSensor, [Characteristic.CurrentTemperature]],
    [Service.HumiditySensor, [Characteristic.CurrentRelativeHumidity]],
    [Service.ContactSensor, [Characteristic.ContactSensorState]],
  ]
  for (const [serviceType, characteristicTypes] of readings) {
    const service = accessory.getService(serviceType)
    for (const type of [...characteristicTypes, Characteristic.StatusFault]) {
      if (service && hasCharacteristic(service, type)) {
        service.getCharacteristic(type).onGet(() => {
          throw platform.noResponse()
        })
      }
    }
  }
}

export class LeakSensorAccessory {
  private readonly leakService: Service
  private readonly batteryService: Service
  private readonly temperatureService?: Service
  private readonly humidityService?: Service
  private readonly freezeService?: Service

  private readonly options: LeakDetectorOptions
  private readonly defaultFreezeThreshold?: number
  /** When the last record came from Resideo, or `undefined` before the first. By {@link elapsedMs}. */
  private recordAt?: number
  /** When each service's reading was last confirmed, by the same clock. Absent means it is not known. */
  private readonly readingAt = new Map<Service, number>()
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
    source: RecordSource = 'live',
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

    this.answerReading(this.leakService, Characteristic.LeakDetected)
    this.answerStatus(this.leakService, Characteristic.StatusActive)
    this.answerStatus(this.leakService, Characteristic.StatusFault)
    this.answerReading(this.batteryService, Characteristic.StatusLowBattery)
    this.answerStatus(this.batteryService, Characteristic.StatusFault)
    if (hasCharacteristic(this.batteryService, Characteristic.BatteryLevel)) {
      this.answerReading(this.batteryService, Characteristic.BatteryLevel)
    }
    this.answerSensor(this.temperatureService, Characteristic.CurrentTemperature)
    this.answerSensor(this.humidityService, Characteristic.CurrentRelativeHumidity)
    this.answerSensor(this.freezeService, Characteristic.ContactSensorState)

    this.applyRecord(device, source)
  }

  private answerSensor(service: Service | undefined, reading: CharacteristicType): void {
    if (service) {
      this.answerReading(service, reading)
      this.answerStatus(service, this.platform.Characteristic.StatusFault)
    }
  }

  /** Answer reads with the stored value while the service's reading is confirmed. */
  private answerReading(service: Service, type: CharacteristicType): void {
    this.answerWhile(service, type, () => this.isCurrent(this.readingAt.get(service)))
  }

  /** Answer reads with the stored value while Resideo is answering for this detector. */
  private answerStatus(service: Service, type: CharacteristicType): void {
    this.answerWhile(service, type, () => this.isCurrent(this.recordAt))
  }

  private answerWhile(service: Service, type: CharacteristicType, isKnown: () => boolean): void {
    const characteristic = service.getCharacteristic(type)
    characteristic.onGet(() => {
      if (!isKnown()) {
        throw this.platform.noResponse()
      }
      return characteristic.value
    })
  }

  private isCurrent(at: number | undefined): boolean {
    return at !== undefined && elapsedMs() - at < this.platform.readingLimitMs
  }

  /** The service's reading is what the last record says, so reads may answer with it. */
  private confirm(service: Service): void {
    this.readingAt.set(service, elapsedMs())
  }

  /** The service's reading is not known, so reads fail until a record confirms it. */
  private forget(service: Service): void {
    this.readingAt.delete(service)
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
  updateStatus(device: WaterLeakDetector, latencyMs?: number, source: RecordSource = 'live'): void {
    this.applyRecord(device, source, latencyMs)
  }

  private applyRecord(device: WaterLeakDetector, source: RecordSource, latencyMs?: number): void {
    if (!hasUsableDeviceId(device)) {
      this.platform.log.debug(
        `${this.displayName}: ignoring a status payload with no deviceID; keeping the last known state`,
      )
      return
    }
    this.accessory.context.device = device
    const state = this.observe(device)
    const alarmActive = hasActiveAlarms(device)
    if (source === 'live') {
      // Lets the next start tell a state from a minute ago from one of last week.
      this.accessory.context.readAt = Date.now()
    }
    this.saveProven('leak', state.leak, source)
    // The low-battery page has the same rule: no battery reading from a reachable detector is not low.
    this.saveProven('lowBattery', state.lowBattery || (state.online ? false : undefined), source)
    if (source !== 'cached') {
      // A cached record is only the baseline for the log. It is not news, so
      // HomeKit gets No Response until Resideo answers.
      this.publish(state, alarmActive)
    }

    this.logCheckIn(device, latencyMs)
    if (source !== 'held' || state.online) {
      // An unreachable record leaves the alarms out. During the hold, that does not mean that they cleared.
      this.logActiveAlarms(device, alarmActive)
    }
    this.logObservedState(state, source)
    this.baselineEstablished = true
  }

  /**
   * Save the last state that a record proved, so that a restart cannot turn a wet
   * detector that is now unreachable into an unknown one, or forget that its
   * battery was low. A held record repeats an older one, so it does not prove that
   * either is over.
   */
  private saveProven(field: 'leak' | 'lowBattery', value: boolean | undefined, source: RecordSource): void {
    const isProven = source === 'live' ? value !== undefined : source === 'held' && value === true
    if (isProven && this.accessory.context[field] !== value) {
      this.accessory.context[field] = value
      // Now, not at the next shutdown: a flood can cut the power.
      this.platform.saveAccessory(this.accessory)
    }
  }

  /** What a record says about the detector. A value that it does not prove is `undefined`. */
  private observe(device: WaterLeakDetector): ObservedState {
    const online = isDeviceActive(device)
    const batteryLevel = clampBatteryLevel(device.batteryRemaining)
    const temperature = device.currentSensorReadings?.temperature
    const freezeThreshold = this.freezeService && resolveFreezeThreshold(
      device,
      this.options.freezeThresholdCelsius ?? this.defaultFreezeThreshold,
    )
    // The derived freeze state is only as trustworthy as the temperature it's
    // computed from, so it is known only while `applyReading` would show that
    // temperature. The two sensors cannot disagree about whether one exists.
    const isFreezeKnown = freezeThreshold !== undefined && online && Number.isFinite(temperature)
    return {
      leak: knownLeakState(device),
      online,
      lowBattery: batteryLevel === undefined ? undefined : isLowBattery(device.batteryRemaining),
      batteryLevel,
      freezing: isFreezeKnown ? isFreezing(temperature, freezeThreshold) : undefined,
      temperature,
      freezeThreshold,
      humidity: device.currentSensorReadings?.humidity,
    }
  }

  /** Send a record from Resideo to HomeKit. */
  private publish(state: ObservedState, alarmActive: boolean): void {
    const { Characteristic } = this.platform
    const { leak, freezing } = state
    // An unreachable device's readings are stale, and an active alarm is a
    // condition the user should see; both are surfaced as a HomeKit fault.
    const offline = !state.online
    this.recordAt = elapsedMs()

    if (leak !== undefined) {
      this.leakService.updateCharacteristic(
        Characteristic.LeakDetected,
        leak
          ? Characteristic.LeakDetected.LEAK_DETECTED
          : Characteristic.LeakDetected.LEAK_NOT_DETECTED,
      )
      this.confirm(this.leakService)
    } else if (offline) {
      this.forget(this.leakService)
    }
    this.leakService.updateCharacteristic(Characteristic.StatusActive, !offline)
    // The Leak Sensor is the primary service, so it carries the device-level
    // fault (offline or any active alarm) as a single "needs attention" signal.
    this.leakService.updateCharacteristic(
      Characteristic.StatusFault,
      offline || alarmActive
        ? Characteristic.StatusFault.GENERAL_FAULT
        : Characteristic.StatusFault.NO_FAULT,
    )

    this.updateBattery(state, offline)
    if (this.temperatureService) {
      this.applyReading(this.temperatureService, Characteristic.CurrentTemperature, state.temperature, offline)
    }
    if (this.humidityService) {
      this.applyReading(this.humidityService, Characteristic.CurrentRelativeHumidity, state.humidity, offline)
    }
    if (this.freezeService) {
      const { CONTACT_DETECTED, CONTACT_NOT_DETECTED } = Characteristic.ContactSensorState
      this.applyReading(
        this.freezeService,
        Characteristic.ContactSensorState,
        freezing === undefined ? undefined : freezing ? CONTACT_NOT_DETECTED : CONTACT_DETECTED,
        offline,
      )
    }
  }

  /**
   * Update the Battery service. Only asserts a level when the API reports one;
   * defaulting a missing reading to "100% / normal" would mislead during outages.
   * When the reading disappears, raise StatusFault so a stale level is not
   * presented as current. The level itself stays readable while the detector is
   * reachable: a battery gap must not take down a leak tile that is working.
   */
  private updateBattery(state: ObservedState, offline: boolean): void {
    const { Characteristic } = this.platform
    const { batteryLevel, lowBattery } = state
    if (offline) {
      this.forget(this.batteryService)
    } else {
      this.confirm(this.batteryService)
    }
    if (batteryLevel === undefined) {
      this.batteryService.updateCharacteristic(
        Characteristic.StatusFault,
        Characteristic.StatusFault.GENERAL_FAULT,
      )
      return
    }
    this.batteryService.updateCharacteristic(Characteristic.BatteryLevel, batteryLevel)
    this.answerReading(this.batteryService, Characteristic.BatteryLevel)
    this.batteryService.updateCharacteristic(
      Characteristic.StatusLowBattery,
      lowBattery
        ? Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
        : Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL,
    )
    this.batteryService.updateCharacteristic(
      Characteristic.StatusFault,
      Characteristic.StatusFault.NO_FAULT,
    )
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
  private logObservedState(state: ObservedState, source: RecordSource): void {
    const prev = this.prev
    const name = this.displayName
    const { log } = this.platform
    // A record that proves neither wet nor dry changes nothing, so it must not
    // log a leak as cleared.
    const leak = state.leak ?? prev?.leak
    // During the hold, an unreachable report is not believed yet.
    const online = source === 'held' && prev ? prev.online : state.online

    // Only after a baseline exists; the discovery-time observation is silent.
    if (this.baselineEstablished && prev !== undefined) {
      if (leak && !prev.leak) {
        log.warn(`${name}: LEAK DETECTED`)
      } else if (!leak && prev.leak) {
        log.info(`${name}: leak cleared`)
      }

      if (!online && prev.online) {
        log.info(`${name}: went offline`)
      } else if (online && !prev.online) {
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
        leak !== prev.leak
        || online !== prev.online
        || state.lowBattery !== prev.lowBattery
        || state.freezing !== prev.freezing
      ) {
        this.platform.recordStateChange()
      }
    }

    this.prev = {
      leak,
      online,
      lowBattery: state.lowBattery,
      freezing: state.freezing,
    }

    const fmt = (value: number | undefined, unit: string): string =>
      typeof value === 'number' ? `${value}${unit}` : 'n/a'
    log.debug(
      `${name}: poll ok — leak=${state.leak ?? 'n/a'}, temp=${fmt(state.temperature, '°C')}, `
      + `humidity=${fmt(state.humidity, '%')}, battery=${fmt(state.batteryLevel, '%')}, online=${state.online}`,
    )
  }

  /**
   * Update a sensor reading. A value from a reachable detector is pushed and
   * confirmed. When the detector is offline the value is stale, so reads fail at
   * once. When the reading is only missing, the last one stays readable until it
   * is too old, so a one-off gap does not make the tile flicker. Both raise a
   * general fault.
   *
   * A non-finite value (NaN or Infinity from a malformed payload) says nothing
   * about the sensor, so it counts as missing rather than being presented as
   * data; a usable value is clamped to what the characteristic accepts.
   */
  private applyReading(
    service: Service,
    characteristic: CharacteristicType,
    value: number | undefined,
    deviceOffline: boolean,
  ): void {
    const { Characteristic } = this.platform
    const hasReading = typeof value === 'number' && Number.isFinite(value)
    if (deviceOffline) {
      this.forget(service)
    } else if (hasReading) {
      service.updateCharacteristic(characteristic, clampToCharacteristicRange(service, characteristic, value))
      this.confirm(service)
    }
    service.updateCharacteristic(
      Characteristic.StatusFault,
      !hasReading || deviceOffline
        ? Characteristic.StatusFault.GENERAL_FAULT
        : Characteristic.StatusFault.NO_FAULT,
    )
  }
}
