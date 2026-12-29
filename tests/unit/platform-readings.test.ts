/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview What HomeKit is told about a detector when its state is old, was
 * never received, or cannot be read. The platform and the accessory are real.
 * Only the Resideo client, the token file and HAP are doubles.
 */

const mockGetLocations = jest.fn()
const mockGetDetector = jest.fn()

jest.mock('../../src/api', () => ({
  ResideoApiClient: jest.fn(),
  TokenManager: jest.fn(),
}))

jest.mock('node:fs', () => ({
  promises: {},
  readdirSync: jest.fn(() => []),
  readFileSync: jest.fn(() => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }),
}))

import { ResideoApiClient, TokenManager } from '../../src/api'
import { NetworkError, RefreshTokenInvalidError } from '../../src/errors'
import ResideoPlatform from '../../src/platform'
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
function restored(context: Record<string, unknown> = { device: healthy(), locationId: 1 }): FakeAccessory {
  const accessory = new FakeAccessory('Zone One', 'uuid-myresideo-dev-1', context)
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
  config?: ResideoPlatformConfig
} = {}) {
  const { api, unregister, events, created } = makeFakeApi('/tmp/hb-storage')
  const log = makeLog()
  const platform = new ResideoPlatform(log, options.config ?? config(), api)
  if (options.cached) {
    platform.configureAccessory(asPlatformAccessory(options.cached))
  }
  events.didFinishLaunching?.()
  await jest.advanceTimersByTimeAsync(0)
  const accessory = options.cached ?? created[0]
  return { accessory, log, unregister, events }
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW })
  jest.spyOn(Math, 'random').mockReturnValue(0.5)
  ;(ResideoApiClient as unknown as jest.Mock).mockImplementation(() => ({
    getLocations: mockGetLocations,
    getWaterLeakDetector: mockGetDetector,
    getStatus: () => ({ circuitBreaker: { state: 'CLOSED' } }),
  }))
  ;(TokenManager as unknown as jest.Mock).mockImplementation(() => ({}))
  mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [healthy()] }])
  mockGetDetector.mockImplementation(async () => healthy())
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

  it('shows No Response when the list leaves it out', async () => {
    const cached = restored()
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [healthy({ deviceID: 'dev-2' })] }])
    await launch({ cached })

    expect(leak(cached)).toBe(NO_RESPONSE)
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

describe('a record that is old or incomplete', () => {
  const answerWith = (device: WaterLeakDetector): void => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [device] }])
    mockGetDetector.mockResolvedValue(device)
  }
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
