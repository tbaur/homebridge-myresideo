/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview What HomeKit is told about a detector when its state is old, was
 * never received, or cannot be read, and which pages stay open. The platform, the
 * accessory and the signal rules are real. Only the Resideo client, the token
 * file, the signal store and HAP are doubles.
 */

const mockGetLocations = jest.fn()
const mockGetDetector = jest.fn()
/** The signal store. Like the real one, it outlives a restart. */
const mockPages = new Map<string, boolean>()

jest.mock('../../src/api', () => ({
  ResideoApiClient: jest.fn(),
  TokenManager: jest.fn(),
}))

jest.mock('../../src/pagerduty-signals', () => ({
  PagerDutySignals: class {
    write(signal: string, state: { active: boolean }): void {
      mockPages.set(signal, state.active)
    }

    close(): void {}
  },
}))

jest.mock('node:fs', () => ({
  promises: {},
  readdirSync: jest.fn(() => []),
  readFileSync: jest.fn(() => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }),
}))

import os from 'node:os'

import { ResideoApiClient, TokenManager } from '../../src/api'
import { CircuitBreaker } from '../../src/api/circuit-breaker'
import { ApiResponseError, ForbiddenError, NetworkError, RefreshTokenInvalidError } from '../../src/errors'
import ResideoPlatform from '../../src/platform'
import {
  SIGNAL_AUTH_FAILED,
  SIGNAL_CLOUD_OFFLINE,
  SIGNAL_DETECTOR_OFFLINE,
  SIGNAL_LEAK,
  SIGNAL_LOW_BATTERY,
} from '../../src/resideo-signals'
import {
  Characteristic,
  FakeAccessory,
  NO_RESPONSE,
  Service,
  asPlatformAccessory,
  makeFakeApi,
  read,
} from '../helpers/fake-hap'
import type { ResideoPlatformConfig, WaterLeakDetector } from '../../src/types'
import type { Logging } from 'homebridge'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = Date.parse('2026-01-10T12:00:00Z')

const { LeakDetected, StatusActive, StatusFault } = Characteristic
const DRY = LeakDetected.LEAK_NOT_DETECTED
const WET = LeakDetected.LEAK_DETECTED
const NO_FREEZE = Characteristic.ContactSensorState.CONTACT_DETECTED

/** A timestamp in the form Resideo sends: no time zone. */
const stamp = (ageMs: number): string => new Date(NOW - ageMs).toISOString().slice(0, 19)

function healthy(overrides: Partial<WaterLeakDetector> = {}): WaterLeakDetector {
  return {
    deviceID: 'dev-1',
    deviceClass: 'LeakDetector',
    deviceType: 'Water Leak Detector',
    userDefinedDeviceName: 'Zone One',
    waterPresent: false,
    isAlive: true,
    isDeviceOffline: false,
    hasDeviceCheckedIn: true,
    batteryRemaining: 70,
    currentSensorReadings: { time: stamp(HOUR), temperature: 21, humidity: 50 },
    currentAlarms: [],
    ...overrides,
  }
}

/** The record Resideo returns for a detector it cannot reach. */
function unreachable(overrides: Partial<WaterLeakDetector> = {}): WaterLeakDetector {
  return healthy({
    isAlive: false,
    isDeviceOffline: true,
    hasDeviceCheckedIn: false,
    batteryRemaining: 0,
    currentSensorReadings: undefined,
    ...overrides,
  })
}

function config(options: ResideoPlatformConfig['options'] = {}): ResideoPlatformConfig {
  return {
    platform: 'MyResideo',
    name: 'MyResideo',
    credentials: { consumerKey: 'test-key', consumerSecret: 'test-secret', refreshToken: 'test-token' },
    options: { devices: [{ deviceID: 'dev-1', enableFreezeSensor: true }], ...options },
  }
}

/** An accessory as Homebridge restores it: the values that HomeKit last saw, and no handlers. */
function restored(
  context: Record<string, unknown> = { device: healthy(), locationId: 1 },
  deviceID = 'dev-1',
): FakeAccessory {
  const accessory = new FakeAccessory('Zone One', `uuid-myresideo-${deviceID}`, context)
  accessory.addService(Service.LeakSensor)
    .updateCharacteristic(LeakDetected, DRY)
    .updateCharacteristic(StatusActive, true)
    .updateCharacteristic(StatusFault, StatusFault.NO_FAULT)
  accessory.addService(Service.Battery)
    .updateCharacteristic(Characteristic.BatteryLevel, 70)
    .updateCharacteristic(Characteristic.StatusLowBattery, 0)
  accessory.addService(Service.TemperatureSensor).updateCharacteristic(Characteristic.CurrentTemperature, 21)
  accessory.addService(Service.HumiditySensor).updateCharacteristic(Characteristic.CurrentRelativeHumidity, 50)
  accessory.addService(Service.ContactSensor).updateCharacteristic(Characteristic.ContactSensorState, NO_FREEZE)
  return accessory
}

const leak = (accessory: FakeAccessory) => read(accessory, Service.LeakSensor, LeakDetected)
const freeze = (accessory: FakeAccessory) =>
  read(accessory, Service.ContactSensor, Characteristic.ContactSensorState)

/** Every value that says something about the detector right now. */
function readings(accessory: FakeAccessory) {
  return {
    leak: leak(accessory),
    freeze: freeze(accessory),
    temperature: read(accessory, Service.TemperatureSensor, Characteristic.CurrentTemperature),
    humidity: read(accessory, Service.HumiditySensor, Characteristic.CurrentRelativeHumidity),
    battery: read(accessory, Service.Battery, Characteristic.BatteryLevel),
    lowBattery: read(accessory, Service.Battery, Characteristic.StatusLowBattery),
  }
}

const NOTHING_KNOWN = {
  leak: NO_RESPONSE,
  freeze: NO_RESPONSE,
  temperature: NO_RESPONSE,
  humidity: NO_RESPONSE,
  battery: NO_RESPONSE,
  lowBattery: NO_RESPONSE,
}

const ALL_CLEAR = { leak: DRY, freeze: NO_FREEZE, temperature: 21, humidity: 50, battery: 70, lowBattery: 0 }

function makeLog() {
  return Object.assign(jest.fn(), {
    info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
  }) as unknown as Logging
}

/** Start the platform, restore `cached`, and let the first discovery and poll finish. */
async function launch(options: {
  cached?: FakeAccessory
  alsoCached?: FakeAccessory
  config?: ResideoPlatformConfig
} = {}) {
  const { api, unregister, events, created } = makeFakeApi('/tmp/hb-storage')
  const log = makeLog()
  const platform = new ResideoPlatform(log, options.config ?? config(), api)
  for (const cached of [options.cached, options.alsoCached]) {
    if (cached) {
      platform.configureAccessory(asPlatformAccessory(cached))
    }
  }
  events.didFinishLaunching?.()
  await jest.advanceTimersByTimeAsync(0)
  const accessory = options.cached ?? created[0]
  return { accessory, created, log, unregister, events }
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW })
  jest.spyOn(Math, 'random').mockReturnValue(0.5)
  ;(ResideoApiClient as unknown as jest.Mock).mockImplementation(() => ({
    getLocations: mockGetLocations,
    getWaterLeakDetector: mockGetDetector,
    unreadableListEntries: 0,
    getStatus: () => ({ circuitBreaker: { state: 'CLOSED' } }),
  }))
  ;(TokenManager as unknown as jest.Mock).mockImplementation(() => ({}))
  mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [healthy()] }])
  mockGetDetector.mockImplementation(async (deviceID: string) => healthy({ deviceID }))
  mockPages.clear()
})

afterEach(() => {
  jest.useRealTimers()
})

describe('a restored detector', () => {
  it('shows No Response until Resideo answers, then its live state', async () => {
    const cached = restored()
    let answer: (locations: unknown) => void = () => {}
    mockGetLocations.mockReturnValue(new Promise((resolve) => {
      answer = resolve
    }))
    await launch({ cached })

    expect(readings(cached)).toEqual(NOTHING_KNOWN)

    answer([{ locationID: 1, devices: [healthy()] }])
    await jest.advanceTimersByTimeAsync(0)
    expect(readings(cached)).toEqual(ALL_CLEAR)
  })

  it('shows No Response when the config is invalid', async () => {
    const cached = restored()
    await launch({ cached, config: { platform: 'MyResideo' } as ResideoPlatformConfig })

    expect(readings(cached)).toEqual(NOTHING_KNOWN)
  })

  it('shows No Response when the account link is refused at startup', async () => {
    const cached = restored()
    mockGetLocations.mockRejectedValue(new RefreshTokenInvalidError())
    await launch({ cached })

    expect(readings(cached)).toEqual(NOTHING_KNOWN)
  })

  it('shows No Response, not its cached state, when the list is empty and it cannot be read', async () => {
    const cached = restored()
    mockGetLocations.mockResolvedValue([])
    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    const { log } = await launch({ cached })

    expect(readings(cached)).toEqual(NOTHING_KNOWN)
    // Nor does the log report the cached state as the state at startup.
    expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining('online | dry'))
  })

  it('does not send a leak from before the restart to HomeKit as news', async () => {
    const cached = restored({ device: healthy({ waterPresent: true }), locationId: 1 })
    const push = jest.spyOn(cached.getService(Service.LeakSensor)!, 'updateCharacteristic')
    mockGetLocations.mockResolvedValue([])
    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    await launch({ cached })

    expect(push).not.toHaveBeenCalled()
  })

  it('shows live state when the list is empty but the detector can be read', async () => {
    const cached = restored()
    mockGetLocations.mockResolvedValue([])
    await launch({ cached })

    expect(readings(cached)).toEqual(ALL_CLEAR)
  })

  it('shows No Response when the list leaves it out and it cannot be read', async () => {
    const cached = restored()
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [healthy({ deviceID: 'dev-2' })] }])
    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    await launch({ cached })

    expect(leak(cached)).toBe(NO_RESPONSE)
  })

  it('shows live state when the list leaves it out but it can be read', async () => {
    const cached = restored()
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [healthy({ deviceID: 'dev-2' })] }])
    await launch({ cached })

    expect(readings(cached)).toEqual(ALL_CLEAR)
  })

  it('gets handlers that refuse even when its saved context is unreadable', async () => {
    const cached = restored({})
    mockGetLocations.mockRejectedValue(new NetworkError('down'))
    await launch({ cached })
    expect(readings(cached)).toEqual(NOTHING_KNOWN)

    const contextless = restored()
    contextless.context = undefined as unknown as Record<string, unknown>
    await launch({ cached: contextless })
    expect(readings(contextless)).toEqual(NOTHING_KNOWN)
  })
})

describe('a discovery retry', () => {
  it('logs a leak that the list reports before any poll does', async () => {
    // The list leaves out another cached detector, so discovery runs again.
    const { api, events, created } = makeFakeApi('/tmp/hb-storage')
    const log = makeLog()
    const platform = new ResideoPlatform(log, config(), api)
    platform.configureAccessory(asPlatformAccessory(new FakeAccessory('Zone Two', 'uuid-myresideo-dev-2', {
      device: healthy({ deviceID: 'dev-2' }), locationId: 1,
    })))
    events.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)
    expect(leak(created[0])).toBe(DRY)

    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [healthy({ waterPresent: true })] }])
    await jest.advanceTimersByTimeAsync(15_000)

    expect(leak(created[0])).toBe(WET)
    expect(log.warn).toHaveBeenCalledWith('Zone One: LEAK DETECTED')
  })
})

describe('a Resideo outage', () => {
  it('keeps the last state for ten minutes, then shows No Response until Resideo answers', async () => {
    const { accessory } = await launch()
    mockGetDetector.mockRejectedValue(new NetworkError('down'))

    await jest.advanceTimersByTimeAsync(9 * MINUTE)
    expect(readings(accessory)).toEqual(ALL_CLEAR)

    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(readings(accessory)).toEqual(NOTHING_KNOWN)
    expect(read(accessory, Service.LeakSensor, StatusActive)).toBe(NO_RESPONSE)

    mockGetDetector.mockResolvedValue(healthy())
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(readings(accessory)).toEqual(ALL_CLEAR)
  })

  it('goes by elapsed time, not by a clock that is set forward or back', async () => {
    // After a power cut, a host with no battery clock starts with the wrong time.
    const { accessory } = await launch()
    jest.setSystemTime(NOW + 6 * HOUR)
    expect(readings(accessory)).toEqual(ALL_CLEAR)

    jest.setSystemTime(NOW - 24 * HOUR)
    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    await jest.advanceTimersByTimeAsync(11 * MINUTE)
    expect(readings(accessory)).toEqual(NOTHING_KNOWN)
  })

  it('counts the time that the host was asleep', async () => {
    const { accessory } = await launch()
    // On Linux, no timer and no other monotonic clock moves while the host sleeps.
    jest.spyOn(os, 'uptime').mockReturnValue((performance.now() + 8 * HOUR) / 1000)
    expect(readings(accessory)).toEqual(NOTHING_KNOWN)

    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(readings(accessory)).toEqual(ALL_CLEAR)
  })

  it('does not come back when the first record after a long outage says unreachable', async () => {
    const { accessory } = await launch()
    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    await jest.advanceTimersByTimeAsync(5 * HOUR)
    expect(readings(accessory)).toEqual(NOTHING_KNOWN)

    mockGetDetector.mockResolvedValue(unreachable())
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(readings(accessory)).toEqual(NOTHING_KNOWN)
  })

  it('does not come back after a restart, when the state was read too long before it', async () => {
    const first = await launch()
    mockGetLocations.mockRejectedValue(new NetworkError('down'))
    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    await jest.advanceTimersByTimeAsync(9 * MINUTE)
    first.events.shutdown()

    const cached = afterRestart(first.accessory)
    await launch({ cached })
    await jest.advanceTimersByTimeAsync(5 * MINUTE)
    answerWith(unreachable())
    for (let minute = 0; minute < 15; minute++) {
      await jest.advanceTimersByTimeAsync(MINUTE)
      expect(readings(cached)).toEqual(NOTHING_KNOWN)
    }
    expect(read(cached, Service.LeakSensor, StatusActive)).toBe(false)
  })

  it('does not log a detector as offline, or its alarms as cleared, before the hold is over', async () => {
    answerWith(healthy({ currentAlarms: [{ type: 'HighHumidity' }] }))
    const { log } = await launch()
    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    await jest.advanceTimersByTimeAsync(5 * HOUR)

    mockGetDetector.mockResolvedValue(unreachable())
    await jest.advanceTimersByTimeAsync(10 * MINUTE)
    expect(log.info).not.toHaveBeenCalledWith('Zone One: went offline')
    expect(log.info).not.toHaveBeenCalledWith('Zone One: alarms cleared')

    await jest.advanceTimersByTimeAsync(4 * MINUTE)
    expect(log.info).toHaveBeenCalledWith('Zone One: went offline')
  })

  it('still shows a leak for the length of the hold when the first record after it says unreachable and wet', async () => {
    const { accessory } = await launch()
    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    await jest.advanceTimersByTimeAsync(5 * HOUR)

    mockGetDetector.mockResolvedValueOnce(unreachable({ waterPresent: true })).mockResolvedValue(unreachable())
    await jest.advanceTimersByTimeAsync(10 * MINUTE)
    expect(leak(accessory)).toBe(WET)

    await jest.advanceTimersByTimeAsync(4 * MINUTE)
    expect(leak(accessory)).toBe(NO_RESPONSE)
  })

  it('does not leave the other detectors unread when some fail on every request', async () => {
    const devices = ['dev-1', 'dev-2', 'dev-3', 'dev-4', 'dev-5'].map(deviceID => healthy({ deviceID }))
    const failing = new Set(['dev-1', 'dev-2'])
    const breaker = new CircuitBreaker()
    let isDown = false
    listOf(...devices)
    mockGetDetector.mockImplementation((deviceID: string) => breaker.execute(async () => {
      if (isDown) {
        throw new NetworkError('down')
      }
      if (failing.has(deviceID)) {
        throw new ApiResponseError(404, 'not found')
      }
      return healthy({ deviceID, waterPresent: deviceID === 'dev-5' })
    }, err => err instanceof NetworkError))
    const { created } = await launch()
    isDown = true
    await jest.advanceTimersByTimeAsync(20 * MINUTE)
    expect(breaker.isOpen).toBe(true)

    // One poll for each detector that still fails, one that closes the breaker, and one that reads the rest.
    isDown = false
    await jest.advanceTimersByTimeAsync(8 * MINUTE)
    expect(created.map(leak)).toEqual([NO_RESPONSE, NO_RESPONSE, DRY, DRY, WET])

    // One that recovers is read in the next poll.
    failing.delete('dev-2')
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(created.map(leak)).toEqual([NO_RESPONSE, DRY, DRY, DRY, WET])
  })

  it('does not keep an old leak on for good', async () => {
    mockGetDetector.mockResolvedValue(healthy({ waterPresent: true }))
    const { accessory } = await launch()
    expect(leak(accessory)).toBe(WET)

    mockGetDetector.mockRejectedValue(new NetworkError('down'))
    await jest.advanceTimersByTimeAsync(11 * MINUTE)
    expect(leak(accessory)).toBe(NO_RESPONSE)
  })

  it.each([
    ['the hold is off', { offlineHoldMinutes: 0 }, 2 * MINUTE],
    ['polls are an hour apart', { refreshRate: 3600 }, HOUR],
  ])('does not flicker over one missed poll when %s', async (_label, options, interval) => {
    const { accessory } = await launch({ config: config(options) })
    mockGetDetector.mockRejectedValueOnce(new NetworkError('down'))

    await jest.advanceTimersByTimeAsync(2 * interval - 1000)
    expect(readings(accessory)).toEqual(ALL_CLEAR)
    await jest.advanceTimersByTimeAsync(2000)
    expect(readings(accessory)).toEqual(ALL_CLEAR)
  })
})

describe('an unreachable detector', () => {
  it('keeps its state during the hold, then shows No Response with a fault', async () => {
    const { accessory } = await launch()
    mockGetDetector.mockResolvedValue(unreachable())

    await jest.advanceTimersByTimeAsync(10 * MINUTE)
    expect(readings(accessory)).toEqual(ALL_CLEAR)

    await jest.advanceTimersByTimeAsync(3 * MINUTE)
    expect(readings(accessory)).toEqual(NOTHING_KNOWN)
    expect(read(accessory, Service.LeakSensor, StatusActive)).toBe(false)
    expect(read(accessory, Service.LeakSensor, StatusFault)).toBe(StatusFault.GENERAL_FAULT)
  })

  it('does not turn a leak into dry when it goes offline wet', async () => {
    mockGetDetector.mockResolvedValue(healthy({ waterPresent: true }))
    const { accessory, log } = await launch()
    mockGetDetector.mockResolvedValue(unreachable())
    await jest.advanceTimersByTimeAsync(13 * MINUTE)

    expect(leak(accessory)).toBe(NO_RESPONSE)
    expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining('leak cleared'))
  })

  it('still shows a leak that its own record reports', async () => {
    const { accessory } = await launch()
    mockGetDetector.mockResolvedValue(unreachable({ waterPresent: true }))
    await jest.advanceTimersByTimeAsync(13 * MINUTE)

    expect(leak(accessory)).toBe(WET)
  })

  it('does not report its last temperature as current', async () => {
    const { accessory } = await launch({ config: config({ offlineHoldMinutes: 0 }) })
    mockGetDetector.mockResolvedValue(unreachable({
      currentSensorReadings: { time: stamp(24 * HOUR), temperature: 18, humidity: 60 },
    }))
    await jest.advanceTimersByTimeAsync(2 * MINUTE)

    expect(readings(accessory)).toEqual(NOTHING_KNOWN)
  })

  it.each([
    ['days ago', NOW - 48 * HOUR],
    ['a time that this clock has not reached', NOW + HOUR],
    ['an unknown time', undefined],
  ])('is not held at startup against state from %s', async (_label, readAt) => {
    const cached = restored({ device: healthy(), locationId: 1, readAt })
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [unreachable()] }])
    mockGetDetector.mockResolvedValue(unreachable())
    await launch({ cached })

    expect(readings(cached)).toEqual(NOTHING_KNOWN)
  })

  it('is held across a short restart, against the state read just before it', async () => {
    const first = await launch()
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    first.events.shutdown()
    const cached = restored(JSON.parse(JSON.stringify(first.accessory.context)) as Record<string, unknown>)

    await jest.advanceTimersByTimeAsync(MINUTE)
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [unreachable()] }])
    mockGetDetector.mockResolvedValue(unreachable())
    await launch({ cached })

    expect(readings(cached)).toEqual(ALL_CLEAR)
  })
})

const paged = config({ pagerdutySignals: true })

function listOf(...devices: WaterLeakDetector[]): void {
  mockGetLocations.mockResolvedValue([{ locationID: 1, devices }])
}

/** List these detectors, and answer for each of them when it is asked directly. */
function answerWith(...devices: WaterLeakDetector[]): void {
  listOf(...devices)
  mockGetDetector.mockImplementation(async (deviceID: string) => devices.find(device => device.deviceID === deviceID))
}

/** An accessory as Homebridge restores it after the platform has stopped. */
function afterRestart(accessory: FakeAccessory): FakeAccessory {
  return restored(JSON.parse(JSON.stringify(accessory.context)) as Record<string, unknown>)
}

describe('a leak page', () => {
  it.each([
    ['it went offline before the restart', 20 * MINUTE, MINUTE],
    ['Homebridge was down for longer than the hold', 0, 15 * MINUTE],
  ])('stays open across a restart when the wet detector is offline and %s', async (_label, offlineMs, downMs) => {
    answerWith(healthy({ waterPresent: true }))
    const first = await launch({ config: paged })
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)
    if (offlineMs > 0) {
      answerWith(unreachable())
      await jest.advanceTimersByTimeAsync(offlineMs)
    }
    first.events.shutdown()

    answerWith(unreachable())
    await jest.advanceTimersByTimeAsync(downMs)
    const cached = afterRestart(first.accessory)
    await launch({ cached, config: paged })
    await jest.advanceTimersByTimeAsync(20 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)
    expect(leak(cached)).toBe(NO_RESPONSE)

    answerWith(healthy())
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(false)
    expect(leak(cached)).toBe(DRY)
  })

  it.each([
    ['is damaged', { device: unreachable(), leak: 'false' }],
    ['is lost, because the whole record is damaged', { device: {} }],
    ['was never saved and the last record says wet', { device: healthy({ waterPresent: true }) }],
  ])('stays open, also after another restart, when the saved leak state %s', async (_label, context) => {
    mockPages.set(SIGNAL_LEAK, true)
    answerWith(unreachable())
    const first = await launch({ cached: restored({ ...context, locationId: 1 }), config: paged })
    await jest.advanceTimersByTimeAsync(20 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)

    first.events.shutdown()
    await launch({ cached: afterRestart(first.accessory), config: paged })
    await jest.advanceTimersByTimeAsync(20 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)
  })

  it.each([
    ['was offline before its leak state could be saved', restored({ device: unreachable({ deviceID: 'dev-2' }), locationId: 1 }, 'dev-2')],
    ['is new and was never reachable', undefined],
    ['is offline and its whole record is damaged', restored({ device: {}, locationId: 1 }, 'dev-2')],
    ['was last known dry and its record is damaged', restored({ device: {}, locationId: 1, leak: false }, 'dev-2')],
  ])('clears, and opens for the next leak, while another detector %s', async (_label, alsoCached) => {
    const quiet = unreachable({ deviceID: 'dev-2' })
    answerWith(healthy({ waterPresent: true }), quiet)
    await launch({ alsoCached, config: paged })
    // Past the hold: until then, nobody knows if the other detector is really unreachable.
    await jest.advanceTimersByTimeAsync(12 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)

    answerWith(healthy(), quiet)
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(false)

    answerWith(healthy({ waterPresent: true }), quiet)
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)
  })

  it('clears, and opens for the next leak, while a detector with a damaged record waits for removal', async () => {
    answerWith(healthy({ waterPresent: true }))
    await launch({ alsoCached: restored({ device: {}, locationId: 1 }, 'dev-2'), config: paged })
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)

    answerWith(healthy())
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(false)

    answerWith(healthy({ waterPresent: true }))
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)
  })

  it.each([
    ['is offline', [unreachable({ deviceID: 'dev-2' })]],
    ['left the account', []],
  ])('from before a restart stays open when its leak ends, while a detector with a damaged record %s', async (_label, others) => {
    mockPages.set(SIGNAL_LEAK, true)
    answerWith(healthy({ waterPresent: true }), ...others)
    await launch({
      cached: restored({ device: healthy({ waterPresent: true }), locationId: 1, leak: true }),
      alsoCached: restored({ device: {}, locationId: 1 }, 'dev-2'),
      config: paged,
    })
    await jest.advanceTimersByTimeAsync(12 * MINUTE)

    // The other one may have been wet since before the restart.
    answerWith(healthy(), ...others)
    await jest.advanceTimersByTimeAsync(20 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)

    // A leak that begins after that ends the page, or the one after it would not page.
    answerWith(healthy({ waterPresent: true }), ...others)
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    answerWith(healthy(), ...others)
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(false)
  })

  it.each([
    ['its saved state says so', { device: unreachable({ deviceID: 'dev-2' }), leak: true }],
    ['its saved state says so and its record is damaged', { device: {}, leak: true }],
    ['the last record from an earlier version says so', { device: healthy({ deviceID: 'dev-2', waterPresent: true }) }],
  ])('stays open for an offline detector that was last known wet, when another leak ends and %s', async (_label, context) => {
    const wet = unreachable({ deviceID: 'dev-2' })
    answerWith(healthy({ waterPresent: true }), wet)
    await launch({ alsoCached: restored({ ...context, locationId: 1 }, 'dev-2'), config: paged })
    await jest.advanceTimersByTimeAsync(20 * MINUTE)

    answerWith(healthy(), wet)
    await jest.advanceTimersByTimeAsync(20 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)
  })

  it('stays open, and the leak stays in HomeKit, when an unreachable record reported it first', async () => {
    const { accessory, log } = await launch({ config: paged })
    mockGetDetector.mockResolvedValueOnce(unreachable({ waterPresent: true })).mockResolvedValue(unreachable())
    await jest.advanceTimersByTimeAsync(4 * MINUTE)

    expect(mockGetDetector).toHaveBeenCalledTimes(3)
    expect(leak(accessory)).toBe(WET)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)
    expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining('leak cleared'))
  })

  it('opens for a detector that the list leaves out', async () => {
    const cached = restored()
    listOf(healthy({ deviceID: 'dev-2' }))
    mockGetDetector.mockImplementation(async (deviceID: string) =>
      healthy({ deviceID, waterPresent: deviceID === 'dev-1' }))
    await launch({ cached, config: paged })

    expect(leak(cached)).toBe(WET)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)
  })

  it('opens for a detector that the list left out, while the list cannot be read', async () => {
    const cached = restored()
    listOf(healthy({ deviceID: 'dev-2' }))
    mockGetDetector.mockImplementation(async (deviceID: string) => {
      if (deviceID === 'dev-1') {
        throw new NetworkError('down')
      }
      return healthy({ deviceID })
    })
    await launch({ cached, config: paged })
    expect(leak(cached)).toBe(NO_RESPONSE)

    mockGetLocations.mockRejectedValue(new NetworkError('down'))
    mockGetDetector.mockImplementation(async (deviceID: string) =>
      healthy({ deviceID, waterPresent: deviceID === 'dev-1' }))
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(leak(cached)).toBe(WET)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)
  })

  it('clears when the only other detector is one that the list leaves out, last known dry and unreachable', async () => {
    const quiet = restored({ device: unreachable({ deviceID: 'dev-2' }), locationId: 1, leak: false }, 'dev-2')
    const answer = (device: WaterLeakDetector): void => {
      listOf(device)
      mockGetDetector.mockImplementation(async (deviceID: string) =>
        deviceID === 'dev-2' ? unreachable({ deviceID }) : device)
    }
    answer(healthy({ waterPresent: true }))
    await launch({ alsoCached: quiet, config: paged })
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)

    answer(healthy())
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(false)
  })

  it('opens and clears with the other pages while a detector that left the account waits for removal', async () => {
    const gone = restored({ device: healthy({ deviceID: 'dev-2' }), locationId: 1, leak: false }, 'dev-2')
    const answer = (device: WaterLeakDetector): void => {
      listOf(device)
      mockGetDetector.mockImplementation(async (deviceID: string) => {
        if (deviceID === 'dev-2') {
          throw new ForbiddenError('not in this account')
        }
        return device
      })
    }
    answer(healthy({ waterPresent: true }))
    await launch({ cached: restored(), alsoCached: gone, config: paged })
    expect(mockPages.get(SIGNAL_LEAK)).toBe(true)

    answer(healthy())
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LEAK)).toBe(false)

    answer(unreachable())
    await jest.advanceTimersByTimeAsync(14 * MINUTE)
    expect(mockPages.get(SIGNAL_DETECTOR_OFFLINE)).toBe(true)
    // A refusal for a detector that is not in the list says nothing about the sign-in.
    expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(false)
  })
})

describe('a low-battery page', () => {
  const low = healthy({ batteryRemaining: 10 })
  const replaced = healthy({ batteryRemaining: 100 })

  it.each([
    ['its last record', unreachable({ deviceID: 'dev-2' })],
    ['a damaged record', {}],
  ])('clears when the battery is replaced, while another detector is offline since before a restart with %s', async (_label, record) => {
    const quiet = unreachable({ deviceID: 'dev-2' })
    answerWith(low, quiet)
    await launch({ alsoCached: restored({ device: record, locationId: 1, leak: false }, 'dev-2'), config: paged })
    expect(mockPages.get(SIGNAL_LOW_BATTERY)).toBe(true)

    answerWith(replaced, quiet)
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LOW_BATTERY)).toBe(false)
  })

  it('stays open across a restart when the battery has died, until it is replaced', async () => {
    answerWith(low)
    const first = await launch({ config: paged })
    expect(mockPages.get(SIGNAL_LOW_BATTERY)).toBe(true)
    answerWith(unreachable())
    await jest.advanceTimersByTimeAsync(20 * MINUTE)
    first.events.shutdown()

    await launch({ cached: afterRestart(first.accessory), config: paged })
    await jest.advanceTimersByTimeAsync(20 * MINUTE)
    expect(mockPages.get(SIGNAL_LOW_BATTERY)).toBe(true)

    answerWith(replaced)
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_LOW_BATTERY)).toBe(false)
  })
})

describe('a cloud-offline page', () => {
  it('stays open across a restart while every detector is offline, until one is back', async () => {
    const other = unreachable({ deviceID: 'dev-2' })
    mockPages.set(SIGNAL_CLOUD_OFFLINE, true)
    answerWith(unreachable(), other)
    await launch({
      cached: restored({ device: unreachable(), locationId: 1 }),
      alsoCached: restored({ device: other, locationId: 1 }, 'dev-2'),
      config: paged,
    })
    for (let minute = 0; minute < 20; minute++) {
      expect(mockPages.get(SIGNAL_CLOUD_OFFLINE)).toBe(true)
      await jest.advanceTimersByTimeAsync(MINUTE)
    }

    answerWith(healthy(), other)
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_CLOUD_OFFLINE)).toBe(false)
  })
})

describe('an auth-failed page', () => {
  const REFUSAL = new ForbiddenError('refused')
  const refuse = (...deviceIDs: string[]): void => {
    mockGetDetector.mockImplementation(async (deviceID: string) => {
      if (deviceIDs.includes(deviceID)) {
        throw REFUSAL
      }
      return healthy({ deviceID })
    })
  }

  beforeEach(() => {
    answerWith(healthy(), healthy({ deviceID: 'dev-2' }))
  })

  it('does not open for a detector that leaves the account, and the detector is removed a day later', async () => {
    const { unregister, log } = await launch({ config: paged })
    listOf(healthy())
    refuse('dev-2')
    for (let minute = 0; minute < 10; minute++) {
      await jest.advanceTimersByTimeAsync(MINUTE)
      expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(false)
    }
    expect(log.error).not.toHaveBeenCalled()

    await jest.advanceTimersByTimeAsync(25 * HOUR)
    expect(unregister).toHaveBeenCalledTimes(1)
  })

  it('opens for a detector that is refused while the list still has it, and clears when it is let in', async () => {
    await launch({ config: paged })
    refuse('dev-2')
    await jest.advanceTimersByTimeAsync(3 * MINUTE)
    const lists = mockGetLocations.mock.calls.length
    for (let minute = 0; minute < 10; minute++) {
      expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(true)
      await jest.advanceTimersByTimeAsync(MINUTE)
    }
    // One more list settled it. The next polls do not ask for it again.
    expect(lists).toBe(2)
    expect(mockGetLocations).toHaveBeenCalledTimes(2)

    refuse()
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(false)
  })

  it('clears when the list drops the refused detector later, and the detector is removed a day after that', async () => {
    const { unregister } = await launch({ config: paged })
    refuse('dev-2')
    await jest.advanceTimersByTimeAsync(3 * MINUTE)
    expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(true)

    listOf(healthy())
    await jest.advanceTimersByTimeAsync(HOUR + 2 * MINUTE)
    expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(false)

    await jest.advanceTimersByTimeAsync(25 * HOUR)
    expect(unregister).toHaveBeenCalledTimes(1)
  })

  it('stays open, with one more list an hour, while the list still has the refused detector', async () => {
    await launch({ config: paged })
    refuse('dev-2')
    await jest.advanceTimersByTimeAsync(3 * MINUTE)
    for (let minute = 0; minute < 5 * 60; minute++) {
      expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(true)
      await jest.advanceTimersByTimeAsync(MINUTE)
    }
    // They are a little more than an hour apart, so the fifth one is not due yet.
    expect(mockGetLocations).toHaveBeenCalledTimes(2 + 4)
  })

  it('opens at the first poll that no detector answers, and does not ask for the list again', async () => {
    await launch({ config: paged })
    refuse('dev-1', 'dev-2')
    await jest.advanceTimersByTimeAsync(2 * MINUTE)
    expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(true)

    await jest.advanceTimersByTimeAsync(5 * HOUR)
    expect(mockGetLocations).toHaveBeenCalledTimes(1)
  })
})

describe('a detector that answers 404', () => {
  const missing = (...deviceIDs: string[]): void => {
    mockGetDetector.mockImplementation(async (deviceID: string) => {
      if (deviceIDs.includes(deviceID)) {
        throw new ApiResponseError(404, 'not found')
      }
      return healthy({ deviceID })
    })
  }

  beforeEach(() => {
    answerWith(healthy(), healthy({ deviceID: 'dev-2' }))
  })

  it('is removed a day after it left the account, without a page or an error', async () => {
    const { unregister, log } = await launch({ config: paged })
    listOf(healthy())
    missing('dev-2')
    for (let minute = 0; minute < 10; minute++) {
      await jest.advanceTimersByTimeAsync(MINUTE)
      expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(false)
    }
    await jest.advanceTimersByTimeAsync(23 * HOUR)
    expect(unregister).not.toHaveBeenCalled()

    await jest.advanceTimersByTimeAsync(2 * HOUR)
    expect(unregister).toHaveBeenCalledTimes(1)
    expect(log.error).not.toHaveBeenCalled()
  })

  it('stays, with one list at once and then one an hour, while the list still has it', async () => {
    const { unregister, log } = await launch({ config: paged })
    missing('dev-2')
    await jest.advanceTimersByTimeAsync(3 * MINUTE)
    expect(mockGetLocations).toHaveBeenCalledTimes(2)

    for (let minute = 0; minute < 5 * 60; minute++) {
      await jest.advanceTimersByTimeAsync(MINUTE)
      expect(mockPages.get(SIGNAL_AUTH_FAILED)).toBe(false)
    }
    // They are a little more than an hour apart, so the fifth one is not due yet.
    expect(mockGetLocations).toHaveBeenCalledTimes(2 + 4)
    expect(unregister).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })

  it('does not have the list read when no detector answers', async () => {
    await launch({ config: paged })
    missing('dev-1', 'dev-2')
    await jest.advanceTimersByTimeAsync(5 * HOUR)

    expect(mockGetLocations).toHaveBeenCalledTimes(1)
  })
})

describe('a record that is old or incomplete', () => {
  /** A record that leaves out the reachability flags, as the API may for a healthy detector. */
  const unflagged = (lastCheckin: string | undefined): WaterLeakDetector =>
    healthy({ isAlive: undefined, isDeviceOffline: undefined, hasDeviceCheckedIn: undefined, lastCheckin })

  it('never says dry when Resideo did not say so', async () => {
    answerWith(healthy({ waterPresent: undefined }))
    const { accessory } = await launch()

    expect(leak(accessory)).toBe(NO_RESPONSE)
  })

  it('never says no freeze when no temperature was received', async () => {
    answerWith(healthy({ currentSensorReadings: undefined }))
    const { accessory } = await launch()

    expect(freeze(accessory)).toBe(NO_RESPONSE)
    expect(readings(accessory)).toMatchObject({ temperature: NO_RESPONSE, humidity: NO_RESPONSE, leak: DRY })
  })

  it('keeps the last temperature through a short gap in the readings, then lets it go', async () => {
    const { accessory } = await launch()
    mockGetDetector.mockResolvedValue(healthy({ currentSensorReadings: undefined }))

    await jest.advanceTimersByTimeAsync(4 * MINUTE)
    expect(readings(accessory)).toEqual(ALL_CLEAR)

    await jest.advanceTimersByTimeAsync(8 * MINUTE)
    expect(readings(accessory)).toMatchObject({
      leak: DRY, temperature: NO_RESPONSE, humidity: NO_RESPONSE, freeze: NO_RESPONSE,
    })
  })

  it.each([
    ['three days ago', stamp(72 * HOUR)],
    ['never', '0001-01-01T00:00:00'],
  ])('is not live when the detector last checked in %s', async (_label, lastCheckin) => {
    answerWith(unflagged(lastCheckin))
    const { accessory } = await launch()

    // This accessory is new and never had a battery level, so HomeKit has none to read.
    expect(readings(accessory)).toEqual({ ...NOTHING_KNOWN, battery: undefined })
    expect(read(accessory, Service.LeakSensor, StatusActive)).toBe(false)
  })

  it.each([
    ['a day and a half ago', stamp(36 * HOUR)],
    ['at an unknown time', undefined],
    ['at an unreadable time', 'soon'],
  ])('is live when the detector last checked in %s', async (_label, lastCheckin) => {
    answerWith(unflagged(lastCheckin))
    const { accessory } = await launch()

    expect(readings(accessory)).toEqual(ALL_CLEAR)
  })
})
