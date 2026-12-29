/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Unit tests for ResideoPlatform with mocked API, device, and fs.
 */

const mockGetLocations = jest.fn()
const mockGetDetector = jest.fn()
const mockUpdateStatus = jest.fn()
const mockReadFileSync = jest.fn()
const mockReaddirSync = jest.fn()
const mockRename = jest.fn()
const mockRm = jest.fn()
const mockOpen = jest.fn()
// Handle returned by fs.open. The durable write path writes through the handle and
// fsyncs before closing, so tokens cannot be published by rename while still cached.
const mockHandleWriteFile = jest.fn()
const mockHandleSync = jest.fn()
const mockHandleClose = jest.fn()

jest.mock('../../src/api', () => ({
  ResideoApiClient: jest.fn(),
  TokenManager: jest.fn(),
}))

jest.mock('../../src/devices/leak-sensor', () => ({
  LeakSensorAccessory: jest.fn(),
  refuseReadings: jest.fn(),
}))

jest.mock('node:fs', () => ({
  promises: {
    rename: mockRename,
    rm: mockRm,
    open: mockOpen,
  },
  readFileSync: mockReadFileSync,
  readdirSync: mockReaddirSync,
}))

import { ResideoApiClient, TokenManager } from '../../src/api'
import { resolveTokenStorePath } from '../../src/api/token-store'
import { LeakSensorAccessory } from '../../src/devices/leak-sensor'
import {
  ApiParseError,
  ApiResponseError,
  AuthenticationError,
  ForbiddenError,
  NetworkError,
  RefreshTokenInvalidError,
} from '../../src/errors'
import ResideoPlatform from '../../src/platform'
import {
  DEFAULT_REFRESH_RATE_SEC,
  MAX_DIAGNOSTICS_INTERVAL_SEC,
  MAX_REFRESH_RATE_SEC,
  MIN_DIAGNOSTICS_INTERVAL_SEC,
  MIN_REFRESH_RATE_SEC,
} from '../../src/settings'
import { updateDisplayName } from '../helpers/platform-accessory'
import type { ResideoPlatformConfig, WaterLeakDetector } from '../../src/types'
import type { API, Logging, PlatformAccessory } from 'homebridge'

const leakDevice: WaterLeakDetector = {
  deviceID: 'dev-1',
  deviceClass: 'LeakDetector',
  deviceType: 'Water Leak Detector',
  waterPresent: false,
}

const TEST_STORAGE = '/tmp/hb-storage'

function makeLog(): Logging {
  const log = jest.fn() as unknown as Logging
  log.info = jest.fn()
  log.warn = jest.fn()
  log.error = jest.fn()
  log.debug = jest.fn()
  return log
}

function makeApi() {
  const handlers: Record<string, () => void> = {}
  const api = {
    hap: {
      Service: {},
      Characteristic: {},
      uuid: { generate: (s: string) => `uuid-${s}` },
    },
    on: jest.fn((event: string, cb: () => void) => {
      handlers[event] = cb
    }),
    platformAccessory: jest.fn((name: string, uuid: string) => ({
      displayName: name,
      UUID: uuid,
      updateDisplayName,
      context: {} as Record<string, unknown>,
    })),
    registerPlatformAccessories: jest.fn(),
    updatePlatformAccessories: jest.fn(),
    unregisterPlatformAccessories: jest.fn(),
    user: {
      configPath: jest.fn(() => '/tmp/config.json'),
      storagePath: jest.fn(() => TEST_STORAGE),
    },
  }
  return { api, handlers }
}

function validConfig(): ResideoPlatformConfig {
  return {
    platform: 'MyResideo',
    name: 'MyResideo',
    credentials: {
      consumerKey: 'key',
      consumerSecret: 'secret',
      refreshToken: 'refresh',
    },
  } as ResideoPlatformConfig
}

/** Answer for these detectors, and refuse every other one as Resideo does for one that left the account. */
function answerOnlyFor(...devices: WaterLeakDetector[]): void {
  mockGetDetector.mockImplementation(async (deviceID: string) => {
    const device = devices.find(candidate => candidate.deviceID === deviceID)
    if (!device) {
      throw new ApiResponseError(404, 'not found')
    }
    return device
  })
}

/** A cached accessory for a detector that the device list no longer has. */
function omittedAccessory(context: Record<string, unknown> = {}): PlatformAccessory {
  return {
    UUID: 'uuid-myresideo-old-dev',
    displayName: 'Old Detector',
    updateDisplayName,
    context: { device: { ...leakDevice, deviceID: 'old-dev' }, locationId: 1, ...context },
  } as unknown as PlatformAccessory
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve))

function defaultStorePath(name = 'MyResideo', consumerKey = 'key'): string {
  return resolveTokenStorePath(TEST_STORAGE, name, consumerKey)
}

/** Build a platform on the mocked filesystem and run one token rotation through it. */
async function rotateToken(log: Logging, config = validConfig()): Promise<API> {
  const { api } = makeApi()
  new ResideoPlatform(log, config, api as unknown as API)

  const calls = (TokenManager as unknown as jest.Mock).mock.calls
  const tokenOpts = calls[calls.length - 1][0] as {
    onRefreshToken: (tokens: { refreshToken: string, accessToken: string }) => Promise<void>
  }
  await tokenOpts.onRefreshToken({ refreshToken: 'rotated-token', accessToken: 'access-new' })
  return api as unknown as API
}

beforeEach(() => {
  (ResideoApiClient as unknown as jest.Mock).mockImplementation(() => ({
    getLocations: mockGetLocations,
    getWaterLeakDetector: mockGetDetector,
    unreadableListEntries: 0,
    getStatus: () => ({ circuitBreaker: { state: 'CLOSED' } }),
  }));
  (TokenManager as unknown as jest.Mock).mockImplementation((opts: unknown) => ({ opts }));
  (LeakSensorAccessory as unknown as jest.Mock).mockImplementation((
    _platform: unknown,
    accessory: { displayName?: string },
    options?: { name?: string },
  ) => ({
    updateStatus: mockUpdateStatus,
    displayName: options?.name || accessory?.displayName || 'Water Leak Detector',
  }))
  mockGetLocations.mockReset()
  mockGetDetector.mockReset()
  mockUpdateStatus.mockReset()
  mockReadFileSync.mockReset().mockImplementation(() => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  })
  mockReaddirSync.mockReset().mockReturnValue([])
  mockRename.mockReset().mockResolvedValue(undefined)
  mockRm.mockReset().mockResolvedValue(undefined)
  mockHandleWriteFile.mockReset().mockResolvedValue(undefined)
  mockHandleSync.mockReset().mockResolvedValue(undefined)
  mockHandleClose.mockReset().mockResolvedValue(undefined)
  mockOpen.mockReset().mockResolvedValue({
    writeFile: mockHandleWriteFile,
    sync: mockHandleSync,
    close: mockHandleClose,
  })
})

describe('ResideoPlatform construction', () => {
  it('does not start when the config is invalid', () => {
    const log = makeLog()
    const { api } = makeApi()
    new ResideoPlatform(log, { platform: 'MyResideo' } as ResideoPlatformConfig, api as unknown as API)

    expect(ResideoApiClient).not.toHaveBeenCalled()
    expect(api.on).not.toHaveBeenCalled()
    expect(log.error).toHaveBeenCalled()
  })

  it('constructs the client and registers lifecycle hooks when valid', () => {
    const log = makeLog()
    const { api } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    expect(TokenManager).toHaveBeenCalledTimes(1)
    expect(ResideoApiClient).toHaveBeenCalledTimes(1)
    expect(api.on).toHaveBeenCalledWith('didFinishLaunching', expect.any(Function))
    expect(api.on).toHaveBeenCalledWith('shutdown', expect.any(Function))
  })
})

describe('poll cadence clamping', () => {
  // Both ends of the range collapse to a runaway timer: setInterval coerces NaN to
  // 0, and Node clamps any delay above 2^31-1 ms down to 1 ms. A config typo must
  // not turn into hundreds of API requests per second.
  const cadenceCases: Array<[string, unknown, number]> = [
    ['a sane value is used as-is', 300, 300_000],
    ['below the minimum is clamped up', 5, MIN_REFRESH_RATE_SEC * 1000],
    ['zero is clamped up', 0, MIN_REFRESH_RATE_SEC * 1000],
    ['negative is clamped up', -60, MIN_REFRESH_RATE_SEC * 1000],
    ['above the maximum is clamped down', MAX_REFRESH_RATE_SEC * 10, MAX_REFRESH_RATE_SEC * 1000],
    // Non-finite values carry no usable intent, so they take the default rather
    // than being clamped to a once-a-day cadence the user never asked for.
    ['Infinity falls back to the default', Infinity, DEFAULT_REFRESH_RATE_SEC * 1000],
    ['-Infinity falls back to the default', -Infinity, DEFAULT_REFRESH_RATE_SEC * 1000],
    ['NaN falls back to the default', NaN, DEFAULT_REFRESH_RATE_SEC * 1000],
    ['a string falls back to the default', 'fast', DEFAULT_REFRESH_RATE_SEC * 1000],
  ]

  it.each(cadenceCases)('refreshRate: %s', (_label, refreshRate, expectedMs) => {
    const { api } = makeApi()
    const platform = new ResideoPlatform(
      makeLog(),
      { ...validConfig(), options: { refreshRate: refreshRate as number } },
      api as unknown as API,
    )

    const actual = (platform as unknown as { refreshRateMs: number }).refreshRateMs
    expect(actual).toBe(expectedMs)
    // Whatever the input, the result must be a delay setInterval can represent.
    expect(Number.isFinite(actual)).toBe(true)
    expect(actual).toBeLessThanOrEqual(2 ** 31 - 1)
  })

  const diagnosticsCases: Array<[string, unknown, number]> = [
    ['zero disables diagnostics', 0, 0],
    ['negative disables diagnostics', -5, 0],
    // Diagnostics are opt-in, so an unusable value leaves them off.
    ['Infinity disables diagnostics', Infinity, 0],
    ['NaN disables diagnostics', NaN, 0],
    ['above the maximum is clamped down', MAX_DIAGNOSTICS_INTERVAL_SEC + 1, MAX_DIAGNOSTICS_INTERVAL_SEC * 1000],
    ['below the minimum is clamped up', 5, MIN_DIAGNOSTICS_INTERVAL_SEC * 1000],
    ['a sane value is used as-is', 300, 300_000],
  ]

  it.each(diagnosticsCases)('diagnosticsInterval: %s', (_label, diagnosticsInterval, expectedMs) => {
    const { api } = makeApi()
    const platform = new ResideoPlatform(
      makeLog(),
      { ...validConfig(), options: { diagnosticsInterval: diagnosticsInterval as number } },
      api as unknown as API,
    )

    const internal = platform as unknown as { diagnosticsIntervalMs: () => number }
    expect(internal.diagnosticsIntervalMs()).toBe(expectedMs)
  })
})

describe('hand-edited config', () => {
  it.each([
    ['a null entry in options.devices', [null, { deviceID: 'dev-1', name: 'Zone One' }], 'Zone One'],
    ['options.devices as an object', { deviceID: 'dev-1', name: 'Zone One' }, 'Water Leak Detector'],
  ])('still discovers detectors with %s', async (_label, devices, expectedName) => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const { api, handlers } = makeApi()
    const config = { ...validConfig(), options: { devices } } as unknown as ResideoPlatformConfig
    new ResideoPlatform(makeLog(), config, api as unknown as API)
    handlers.didFinishLaunching()
    await flush()

    expect(api.platformAccessory).toHaveBeenCalledWith(expectedName, 'uuid-myresideo-dev-1')
    handlers.shutdown()
  })

  it('does not throw at startup when the name is not text', () => {
    const { api } = makeApi()
    const config = { ...validConfig(), name: 123 } as unknown as ResideoPlatformConfig

    expect(() => new ResideoPlatform(makeLog(), config, api as unknown as API)).not.toThrow()
  })
})

describe('discovery and polling', () => {
  it('discovers, registers, and immediately polls detectors', async () => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    expect(api.registerPlatformAccessories).toHaveBeenCalledTimes(1)
    expect(LeakSensorAccessory).toHaveBeenCalledTimes(1)
    expect(mockGetDetector).toHaveBeenCalledWith('dev-1', 1)
    // The poll also passes the request latency so the accessory can annotate its
    // per-check-in report.
    expect(mockUpdateStatus).toHaveBeenCalledWith(leakDevice, expect.any(Number), 'live')

    handlers.shutdown()
  })

  it('logs a one-line state summary for each discovered detector at startup', async () => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    expect(log.info).toHaveBeenCalledWith('Discovered 1 water leak detector(s)')
    expect(log.info).toHaveBeenCalledWith(
      'Water Leak Detector: online | dry | temp n/a | humidity n/a | battery n/a',
    )

    handlers.shutdown()
  })

  it('unregisters a stale detector only after non-empty discoveries omit it for a whole day', async () => {
    // A Resideo incident can return the same partial list for hours. Three lists
    // in a row arrive within a minute of startup, so they prove nothing alone.
    jest.useFakeTimers()
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    answerOnlyFor(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(log, validConfig(), api as unknown as API)

    const stale = omittedAccessory()
    platform.configureAccessory(stale)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('not removing yet'))

    await jest.advanceTimersByTimeAsync(23 * 60 * 60_000)
    expect(mockGetLocations.mock.calls.length).toBeGreaterThan(3)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
    // It says so once, then waits quietly.
    const notices = (log.warn as jest.Mock).mock.calls.filter(([line]) => String(line).includes('Old Detector'))
    expect(notices).toHaveLength(1)
    const announced = (log.info as jest.Mock).mock.calls.filter(([line]) => String(line).startsWith('Discovered'))
    expect(announced.length).toBeLessThanOrEqual(3)

    await jest.advanceTimersByTimeAsync(2 * 60 * 60_000)
    expect(api.unregisterPlatformAccessories).toHaveBeenCalledWith(
      'homebridge-myresideo',
      'MyResideo',
      [stale],
    )

    handlers.shutdown()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('does not count a clock that is set forward as time spent missing', async () => {
    // After a power cut, a host with no battery clock starts with the wrong time
    // and jumps forward when it reaches a time server.
    jest.useFakeTimers({ now: Date.parse('2026-01-01T00:00:00Z') })
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    answerOnlyFor(leakDevice)

    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(makeLog(), validConfig(), api as unknown as API)
    platform.configureAccessory(omittedAccessory())

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)
    jest.setSystemTime(Date.parse('2026-01-05T00:00:00Z'))
    await jest.advanceTimersByTimeAsync(10 * 60_000)

    expect(mockGetLocations.mock.calls.length).toBeGreaterThan(3)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()

    handlers.shutdown()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('does not remove missing detectors while the circuit breaker is open', async () => {
    jest.useFakeTimers()
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice);
    (ResideoApiClient as unknown as jest.Mock).mockImplementation(() => ({
      getLocations: mockGetLocations,
      getWaterLeakDetector: mockGetDetector,
      unreadableListEntries: 0,
      getStatus: () => ({ circuitBreaker: { state: 'OPEN' } }),
    }))

    const log = makeLog()
    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(log, validConfig(), api as unknown as API)
    platform.configureAccessory(omittedAccessory())

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)

    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('platform is unstable'))
    expect(log.warn).not.toHaveBeenCalledWith(expect.stringContaining('not removing yet'))

    await jest.advanceTimersByTimeAsync(15_000)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()

    handlers.shutdown()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  describe('a detector that the list leaves out', () => {
    const HOUR = 60 * 60_000
    const partial = [{ locationID: 1, devices: [leakDevice] }]
    let breaker: string
    let client: { unreadableListEntries: number }

    beforeEach(() => {
      jest.useFakeTimers()
      jest.spyOn(Math, 'random').mockReturnValue(0.5)
      breaker = 'CLOSED'
      client = {
        getLocations: mockGetLocations,
        getWaterLeakDetector: mockGetDetector,
        unreadableListEntries: 0,
        getStatus: () => ({ circuitBreaker: { state: breaker } }),
      } as typeof client
      ;(ResideoApiClient as unknown as jest.Mock).mockImplementation(() => client)
      mockGetLocations.mockResolvedValue(partial)
      answerOnlyFor(leakDevice)
    })

    afterEach(() => {
      jest.useRealTimers()
      jest.restoreAllMocks()
    })

    async function start(cached: PlatformAccessory, config = validConfig()) {
      const log = makeLog()
      const { api, handlers } = makeApi()
      const platform = new ResideoPlatform(log, config, api as unknown as API)
      platform.configureAccessory(cached)
      handlers.didFinishLaunching()
      await jest.advanceTimersByTimeAsync(0)
      return { log, handlers, removed: api.unregisterPlatformAccessories }
    }

    it('stays while its own endpoint answers', async () => {
      answerOnlyFor(leakDevice, { ...leakDevice, deviceID: 'old-dev' })
      const { handlers, removed } = await start(omittedAccessory())
      await jest.advanceTimersByTimeAsync(30 * HOUR)

      expect(removed).not.toHaveBeenCalled()
      handlers.shutdown()
    })

    it.each([
      ['empty lists', () => mockGetLocations.mockResolvedValue([])],
      ['failures', () => mockGetLocations.mockRejectedValue(new NetworkError('down'))],
    ])('is not removed by one list after a day of %s', async (_label, breakDiscovery) => {
      const { handlers, removed } = await start(omittedAccessory())
      await jest.advanceTimersByTimeAsync(2 * 60_000)
      breakDiscovery()
      await jest.advanceTimersByTimeAsync(25 * HOUR)
      mockGetLocations.mockResolvedValue(partial)
      await jest.advanceTimersByTimeAsync(HOUR)

      expect(removed).not.toHaveBeenCalled()
      handlers.shutdown()
    })

    it('starts over when a list has it, even while the platform is unstable', async () => {
      const { handlers, removed } = await start(omittedAccessory())
      await jest.advanceTimersByTimeAsync(20 * HOUR)

      breaker = 'OPEN'
      mockGetLocations.mockResolvedValueOnce([{
        locationID: 1,
        devices: [leakDevice, { ...leakDevice, deviceID: 'old-dev' }],
      }]).mockResolvedValue(partial)
      await jest.advanceTimersByTimeAsync(6 * 60_000)
      breaker = 'CLOSED'
      await jest.advanceTimersByTimeAsync(6 * HOUR)

      expect(removed).not.toHaveBeenCalled()
      handlers.shutdown()
    })

    it.each([
      ['an entry that could not be read', () => {
        client.unreadableListEntries = 1
      }],
      ['a detector that has no deviceID', () => {
        const nameless = { ...leakDevice, deviceID: undefined }
        mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice, nameless] }])
      }],
    ])('does not count a list with %s', async (_label, spoilList) => {
      spoilList()
      const { log, handlers, removed } = await start(omittedAccessory())
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('cannot be read'))
      await jest.advanceTimersByTimeAsync(30 * HOUR)

      expect(removed).not.toHaveBeenCalled()
      handlers.shutdown()
    })

    it('is removed after 24 hours in total when Homebridge restarts every day', async () => {
      const cached = omittedAccessory()
      const first = await start(cached)
      await jest.advanceTimersByTimeAsync(20 * HOUR)
      first.handlers.shutdown()
      expect(first.removed).not.toHaveBeenCalled()

      const second = await start(omittedAccessory(JSON.parse(JSON.stringify(cached.context)) as Record<string, unknown>))
      await jest.advanceTimersByTimeAsync(3 * HOUR)
      expect(second.removed).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(2 * HOUR)
      expect(second.removed).toHaveBeenCalledTimes(1)
      second.handlers.shutdown()
    })

    it.each(['soon', -1, Number.NaN, 1e15])('starts the wait again when the saved time is %s', async (missingMs) => {
      const { handlers, removed } = await start(omittedAccessory({ missingMs }))
      await jest.advanceTimersByTimeAsync(23 * HOUR)
      expect(removed).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(2 * HOUR)
      expect(removed).toHaveBeenCalledTimes(1)
      handlers.shutdown()
    })

    it('is still removed when its own refused requests are most of the traffic', async () => {
      const { handlers, removed } = await start(omittedAccessory())
      const calls = (ResideoApiClient as unknown as jest.Mock).mock.calls
      const { metrics } = calls[calls.length - 1][0] as {
        metrics: (sample: { durationMs: number, ok: boolean }) => void
      }
      for (let i = 0; i < 50; i++) {
        metrics({ durationMs: 10, ok: false })
      }
      await jest.advanceTimersByTimeAsync(25 * HOUR)

      expect(removed).toHaveBeenCalledTimes(1)
      handlers.shutdown()
    })

    it('is asked again only after a list, so its failures cannot open the circuit breaker', async () => {
      const { handlers } = await start(omittedAccessory(), { ...validConfig(), options: { refreshRate: 30 } })
      await jest.advanceTimersByTimeAsync(HOUR)

      const asked = mockGetDetector.mock.calls.filter(([deviceID]) => deviceID === 'old-dev').length
      expect(asked).toBeGreaterThan(1)
      expect(asked).toBeLessThanOrEqual(mockGetLocations.mock.calls.length)
      handlers.shutdown()
    })

    it('does not warn at every retry while the platform is unstable', async () => {
      breaker = 'OPEN'
      const { log, handlers } = await start(omittedAccessory())
      await jest.advanceTimersByTimeAsync(6 * HOUR)

      const notices = (log.warn as jest.Mock).mock.calls.filter(([line]) => String(line).includes('platform is unstable'))
      expect(notices.length).toBeGreaterThan(0)
      expect(notices.length).toBeLessThanOrEqual(3)
      handlers.shutdown()
    })
  })

  it('does not prune on a single partial discovery during an outage', async () => {
    jest.useFakeTimers()
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    const kept = leakDevice
    const missing: WaterLeakDetector = {
      deviceID: 'dev-2',
      deviceClass: 'LeakDetector',
      deviceType: 'Water Leak Detector',
      waterPresent: false,
      userDefinedDeviceName: 'Laundry',
    }
    mockGetLocations
      .mockResolvedValueOnce([{ locationID: 1, devices: [kept] }])
      .mockResolvedValueOnce([{ locationID: 1, devices: [kept, missing] }])
    mockGetDetector.mockImplementation(async (id: string) => (id === 'dev-2' ? missing : kept))

    const log = makeLog()
    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(log, validConfig(), api as unknown as API)

    platform.configureAccessory({
      UUID: 'uuid-myresideo-dev-1',
      displayName: 'Kitchen',
      updateDisplayName,
      context: { device: { ...kept }, locationId: 1 },
    } as unknown as PlatformAccessory)
    platform.configureAccessory({
      UUID: 'uuid-myresideo-dev-2',
      displayName: 'Laundry',
      updateDisplayName,
      context: { device: { ...missing }, locationId: 1 },
    } as unknown as PlatformAccessory)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)

    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('not removing yet'))

    await jest.advanceTimersByTimeAsync(15_000)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
    expect(mockGetLocations).toHaveBeenCalledTimes(2)

    handlers.shutdown()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it.each([
    ['an empty list', () => []],
    ['a list that may be partial', () => [{ locationID: 1, devices: [leakDevice] }]],
  ])('keeps a cached accessory with no deviceID after %s', async (_label, locations) => {
    // Its UUID still matches its detector, so the next list that includes the
    // detector repairs it. Removing it would cost the user its room and automations.
    jest.useFakeTimers()
    mockGetLocations.mockResolvedValue(locations())
    mockGetDetector.mockResolvedValue(leakDevice)

    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(makeLog(), validConfig(), api as unknown as API)
    platform.configureAccessory({
      UUID: 'uuid-myresideo-dev-1',
      displayName: 'Zone One',
      updateDisplayName,
      context: { device: { ...leakDevice }, locationId: 1 },
    } as unknown as PlatformAccessory)
    platform.configureAccessory({
      UUID: 'uuid-myresideo-dev-2',
      displayName: 'Zone Two',
      updateDisplayName,
      context: {},
    } as unknown as PlatformAccessory)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(5 * 60_000)
    expect(mockGetLocations.mock.calls.length).toBeGreaterThan(1)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()

    const second: WaterLeakDetector = { ...leakDevice, deviceID: 'dev-2' }
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice, second] }])
    await jest.advanceTimersByTimeAsync(10 * 60_000)
    expect(platform.accessories.find(a => a.UUID === 'uuid-myresideo-dev-2')?.context.device).toBe(second)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()

    handlers.shutdown()
    jest.useRealTimers()
  })

  it('removes a cached accessory with no deviceID once no detector has claimed it for a day', async () => {
    jest.useFakeTimers()
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(log, validConfig(), api as unknown as API)

    const corrupt = {
      UUID: 'uuid-corrupt',
      displayName: 'Corrupt Detector',
      updateDisplayName,
      context: { device: {} },
    } as unknown as PlatformAccessory
    platform.configureAccessory(corrupt)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(25 * 60 * 60_000)

    expect(api.unregisterPlatformAccessories).toHaveBeenCalledWith(
      'homebridge-myresideo',
      'MyResideo',
      [corrupt],
    )
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('without a deviceID'),
    )

    handlers.shutdown()
    jest.useRealTimers()
  })

  it('stops polling a corrupt accessory it unregistered', async () => {
    // A pruned accessory whose cached record lost its deviceID must still release
    // its handler/location entries. Otherwise the plugin keeps polling a detector
    // that no longer exists in HomeKit and the device gauges stay wrong forever.
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    const internal = platform as unknown as {
      handlers: Map<string, unknown>
      locationByDevice: Map<string, number>
      unregisterAccessories: (stale: PlatformAccessory[]) => void
    }
    expect(internal.handlers.has('dev-1')).toBe(true)

    // Simulate the cached record losing its deviceID, then remove it.
    platform.accessories[0].context.device = {}
    internal.unregisterAccessories([platform.accessories[0]])

    expect(api.unregisterPlatformAccessories).toHaveBeenCalled()
    expect(internal.handlers.has('dev-1')).toBe(false)
    expect(internal.locationByDevice.has('dev-1')).toBe(false)

    // Nothing left to poll, so no further device requests are issued.
    mockGetDetector.mockClear()
    await (platform as unknown as { runPollCycle: () => Promise<void> }).runPollCycle()
    expect(mockGetDetector).not.toHaveBeenCalled()

    handlers.shutdown()
  })

  it('skips a discovered detector that has no deviceID', async () => {
    // Registering it would mint an accessory that no later list can match, so it
    // is skipped up front with an explanation instead.
    mockGetLocations.mockResolvedValue([{
      locationID: 42,
      devices: [
        { deviceClass: 'LeakDetector', deviceType: 'Water Leak Detector', waterPresent: false },
        leakDevice,
      ],
    }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    expect(api.registerPlatformAccessories).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('Discovered 1 water leak detector'))
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('without a deviceID'))
    // A location ID belongs to the user's account and stays out of the log.
    expect(log.warn).not.toHaveBeenCalledWith(expect.stringContaining('42'))
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()

    handlers.shutdown()
  })

  it('does not wipe cached detectors when discovery returns an empty cloud list', async () => {
    jest.useFakeTimers()
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    mockGetLocations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ locationID: 1293395, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(log, validConfig(), api as unknown as API)

    const cached = {
      UUID: 'uuid-myresideo-dev-1',
      displayName: 'Kitchen Sink LD',
      updateDisplayName,
      context: { device: { ...leakDevice }, locationId: 1293395 },
    } as unknown as PlatformAccessory
    platform.configureAccessory(cached)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)

    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('skipping stale removal'))
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Retrying device discovery'))
    // Restored from cache so polling can continue during the outage.
    expect(LeakSensorAccessory).toHaveBeenCalled()
    expect(mockGetDetector).toHaveBeenCalledWith('dev-1', 1293395)

    await jest.advanceTimersByTimeAsync(15_000)
    expect(mockGetLocations).toHaveBeenCalledTimes(2)
    expect(api.unregisterPlatformAccessories).not.toHaveBeenCalled()

    handlers.shutdown()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('retries empty discovery even with no cached accessories until devices return', async () => {
    jest.useFakeTimers()
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    mockGetLocations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)

    expect(api.registerPlatformAccessories).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('transient empty cloud response'))
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Retrying device discovery'))

    await jest.advanceTimersByTimeAsync(15_000)
    expect(mockGetLocations).toHaveBeenCalledTimes(2)
    expect(api.registerPlatformAccessories).not.toHaveBeenCalled()

    await jest.advanceTimersByTimeAsync(30_000)
    expect(mockGetLocations).toHaveBeenCalledTimes(3)
    expect(api.registerPlatformAccessories).toHaveBeenCalledTimes(1)

    handlers.shutdown()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('demotes repeated empty-discovery logs to debug after a one-line quiet status', async () => {
    jest.useFakeTimers()
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    mockGetLocations.mockResolvedValue([])

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0) // attempt becomes 1
    await jest.advanceTimersByTimeAsync(15_000) // 2
    await jest.advanceTimersByTimeAsync(30_000) // 3
    const warnsBeforeQuiet = (log.warn as jest.Mock).mock.calls.length
    const infosBeforeQuiet = (log.info as jest.Mock).mock.calls.length

    await jest.advanceTimersByTimeAsync(60_000) // attempt 3 at discover → quiet + status
    expect(log.warn).toHaveBeenCalledTimes(warnsBeforeQuiet)
    expect(log.info).toHaveBeenCalledWith('Retrying discovery every 300s (next message upon recovery)')
    expect(log.debug).toHaveBeenCalledWith(expect.stringContaining('Discovered 0'))
    expect(log.debug).toHaveBeenCalledWith(expect.stringContaining('transient empty cloud response'))
    expect(log.debug).toHaveBeenCalledWith(expect.stringContaining('Retrying device discovery'))

    await jest.advanceTimersByTimeAsync(300_000) // still empty — no more info spam
    expect(log.info).toHaveBeenCalledTimes(infosBeforeQuiet + 1)

    handlers.shutdown()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('logs poll failures at debug with the detector name and does not error', async () => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockRejectedValue(new ApiResponseError(500, 'API request failed: 500'))

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    expect(log.debug).toHaveBeenCalledWith(
      expect.stringContaining('Polling skipped for Water Leak Detector: API request failed: 500'),
    )
    expect(log.error).not.toHaveBeenCalledWith(expect.stringContaining('poll'))
    expect(log.error).not.toHaveBeenCalledWith(expect.stringContaining('API request failed'))

    handlers.shutdown()
  })

  it('surfaces a refresh-token failure during polling once at error (not debug-only)', async () => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockRejectedValue(new RefreshTokenInvalidError())

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Re-link'))
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('[poll]'))

    handlers.shutdown()
  })

  it('surfaces a forbidden poll failure with permissions guidance', async () => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockRejectedValue(new ForbiddenError('forbidden'))

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('HTTP 403'))
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('authorized'))

    handlers.shutdown()
  })

  it('surfaces a generic auth poll failure with re-link guidance', async () => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockRejectedValue(new AuthenticationError('API request failed: 401'))

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Authentication failed'))
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Re-link'))

    handlers.shutdown()
  })

  it('logs an actionable poll auth failure only once across multiple detectors', async () => {
    const second: WaterLeakDetector = { ...leakDevice, deviceID: 'dev-2' }
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice, second] }])
    mockGetDetector.mockRejectedValue(new RefreshTokenInvalidError())

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    const reLinkCalls = (log.error as jest.Mock).mock.calls
      .map(args => args[0] as string)
      .filter(line => typeof line === 'string' && line.includes('Re-link'))
    expect(reLinkCalls).toHaveLength(1)

    handlers.shutdown()
  })

  it('re-surfaces a poll auth failure on a later cycle (once per cycle)', async () => {
    jest.useFakeTimers()
    try {
      mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
      mockGetDetector.mockRejectedValue(new RefreshTokenInvalidError())

      const log = makeLog()
      const { api, handlers } = makeApi()
      new ResideoPlatform(log, validConfig(), api as unknown as API)

      handlers.didFinishLaunching()
      await jest.advanceTimersByTimeAsync(0) // discovery + immediate poll

      const countReLink = () => (log.error as jest.Mock).mock.calls
        .map(args => args[0] as string)
        .filter(line => typeof line === 'string' && line.includes('Re-link')).length

      expect(countReLink()).toBe(1)

      await jest.advanceTimersByTimeAsync(DEFAULT_REFRESH_RATE_SEC * 1000)
      expect(countReLink()).toBe(2)

      handlers.shutdown()
    } finally {
      jest.useRealTimers()
    }
  })

  it('wires the circuit-breaker trip hook into diagnostics', () => {
    const log = makeLog()
    const { api } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    const clientOpts = (ResideoApiClient as unknown as jest.Mock).mock.calls[0][0] as {
      onCircuitOpen?: () => void
    }
    expect(typeof clientOpts.onCircuitOpen).toBe('function')
  })

  it('skips a poll tick when a previous cycle is still running', async () => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    let releaseDetector: (d: WaterLeakDetector) => void = () => {}
    mockGetDetector.mockReturnValue(new Promise<WaterLeakDetector>((resolve) => {
      releaseDetector = resolve
    }))

    const log = makeLog()
    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(log, validConfig(), api as unknown as API)
    handlers.didFinishLaunching()
    await flush() // discovery done; immediate poll is now hanging on getDetector

    const internal = platform as unknown as { runPollCycle: () => Promise<void> }
    await internal.runPollCycle() // should hit the in-flight guard and return

    expect(log.debug).toHaveBeenCalledWith(expect.stringContaining('Skipping poll tick'))

    releaseDetector(leakDevice)
    await flush()
    handlers.shutdown()
  })
})

describe('discovery error handling', () => {
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('retries discovery with backoff after a transient failure', async () => {
    jest.useFakeTimers()
    // Pin jitter so the first discovery retry is exactly the 15s base.
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    mockGetLocations
      .mockRejectedValueOnce(new NetworkError('transient'))
      .mockResolvedValueOnce([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Retrying device discovery'))

    await jest.advanceTimersByTimeAsync(15_000)
    expect(mockGetLocations).toHaveBeenCalledTimes(2)
    expect(api.registerPlatformAccessories).toHaveBeenCalledTimes(1)

    handlers.shutdown()
  })

  it('does not retry after a non-recoverable auth failure', async () => {
    jest.useFakeTimers()
    mockGetLocations.mockRejectedValue(new RefreshTokenInvalidError())

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)

    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Re-link'))
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('non-recoverable'))

    await jest.advanceTimersByTimeAsync(120_000)
    expect(mockGetLocations).toHaveBeenCalledTimes(1)

    handlers.shutdown()
  })

  it.each([
    ['a forbidden (403) error', () => new ForbiddenError('forbidden')],
    ['a 404', () => new ApiResponseError(404, 'not found')],
    ['a 401 on a token that Resideo had just issued', () => new AuthenticationError('unauthorized')],
  ])('keeps retrying discovery after %s', async (_label, makeErr) => {
    // None of these proves that the link or the API key is bad: a gateway in
    // front of the API answers the same way during an incident. The poll loop
    // already keeps trying after them, so a start during the incident must too.
    jest.useFakeTimers()
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    mockGetLocations
      .mockRejectedValueOnce(makeErr())
      .mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)
    expect(log.error).not.toHaveBeenCalledWith(expect.stringContaining('non-recoverable'))

    await jest.advanceTimersByTimeAsync(15_000)
    expect(api.registerPlatformAccessories).toHaveBeenCalledTimes(1)

    handlers.shutdown()
  })

  it('retries discovery after a one-off unparseable payload', async () => {
    jest.useFakeTimers()
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    mockGetLocations
      .mockRejectedValueOnce(new ApiParseError('bad json'))
      .mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)
    expect(mockGetLocations).toHaveBeenCalledTimes(1)
    expect(log.error).not.toHaveBeenCalledWith(expect.stringContaining('non-recoverable'))

    await jest.advanceTimersByTimeAsync(15_000)
    expect(mockGetLocations).toHaveBeenCalledTimes(2)
    expect(api.registerPlatformAccessories).toHaveBeenCalledTimes(1)

    handlers.shutdown()
  })
})

describe('accessory re-discovery', () => {
  it('updates a cached accessory display name when the device name changes', async () => {
    const renamed: WaterLeakDetector = { ...leakDevice, userDefinedDeviceName: 'Kitchen' }
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [renamed] }])
    mockGetDetector.mockResolvedValue(renamed)

    const log = makeLog()
    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(log, validConfig(), api as unknown as API)

    const cached = {
      UUID: 'uuid-myresideo-dev-1',
      displayName: 'Old Name',
      updateDisplayName,
      context: { device: { ...leakDevice } },
    } as unknown as PlatformAccessory
    platform.configureAccessory(cached)

    handlers.didFinishLaunching()
    await flush()

    expect(cached.displayName).toBe('Kitchen')
    expect(api.updatePlatformAccessories).toHaveBeenCalledWith([cached])
    expect(api.registerPlatformAccessories).not.toHaveBeenCalled()
    // The boot summary is logged for cached accessories too, using the resolved name.
    expect(log.info).toHaveBeenCalledWith('Kitchen: online | dry | temp n/a | humidity n/a | battery n/a')

    handlers.shutdown()
  })
})

describe('boot state summary', () => {
  const summaryLineCount = (log: Logging, name: string): number =>
    (log.info as jest.Mock).mock.calls
      .concat((log.warn as jest.Mock).mock.calls)
      .filter(call => String(call[0]).startsWith(`${name}:`)).length

  it('logs the boot summary at warn when a detector is leaking at startup', async () => {
    const leaking: WaterLeakDetector = { ...leakDevice, waterPresent: true }
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leaking] }])
    mockGetDetector.mockResolvedValue(leaking)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()

    expect(log.warn).toHaveBeenCalledWith(
      'Water Leak Detector: online | LEAK DETECTED | temp n/a | humidity n/a | battery n/a',
    )

    handlers.shutdown()
  })

  it('logs the boot summary once per device, not again on a later discovery pass', async () => {
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    const platform = new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await flush()
    expect(summaryLineCount(log, 'Water Leak Detector')).toBe(1)

    // Re-registering the same detector (as a discovery retry would) must not re-log.
    const internal = platform as unknown as { registerDevice: (d: WaterLeakDetector, loc: number) => void }
    internal.registerDevice(leakDevice, 1)
    expect(summaryLineCount(log, 'Water Leak Detector')).toBe(1)

    handlers.shutdown()
  })
})

describe('refresh token persistence', () => {
  it('writes the rotated token to the plugin store, not config.json', async () => {
    const log = makeLog()
    const api = await rotateToken(log)
    const destPath = defaultStorePath()

    expect(mockOpen).toHaveBeenCalledTimes(1)
    const [tempPath] = mockOpen.mock.calls[0] as [string, string, number]
    expect(tempPath).toMatch(/\.tmp$/)
    expect(tempPath.startsWith(`${destPath}.`)).toBe(true)

    const [content] = mockHandleWriteFile.mock.calls[0] as [string, string]
    expect(content).toContain('rotated-token')
    expect(content).toContain('access-new')
    expect(content).toContain('"sourceRefreshToken": "refresh"')
    expect(content).not.toContain('platforms')

    expect(mockHandleSync).toHaveBeenCalledTimes(1)
    expect(mockHandleClose).toHaveBeenCalledTimes(1)
    expect(mockRename).toHaveBeenCalledWith(tempPath, destPath)
    expect(mockRm).toHaveBeenCalledWith(tempPath, { force: true })
    expect(api.user.configPath).not.toHaveBeenCalled()
  })

  it('starts TokenManager from the store when the record belongs to this link', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({
      version: 1,
      refreshToken: 'rotated',
      accessToken: 'access-stored',
      sourceRefreshToken: 'refresh',
      updatedAt: 1,
    }))

    new ResideoPlatform(makeLog(), validConfig(), makeApi().api as unknown as API)

    const tokenOpts = (TokenManager as unknown as jest.Mock).mock.calls[0][0] as {
      refreshToken: string
      accessToken: string
    }
    expect(tokenOpts.refreshToken).toBe('rotated')
    expect(tokenOpts.accessToken).toBe('access-stored')
  })

  it('starts TokenManager from config when the store is from a previous link', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({
      version: 1,
      refreshToken: 'stale-rotated',
      accessToken: 'stale-access',
      sourceRefreshToken: 'older-link',
      updatedAt: 1,
    }))

    new ResideoPlatform(makeLog(), validConfig(), makeApi().api as unknown as API)

    const tokenOpts = (TokenManager as unknown as jest.Mock).mock.calls[0][0] as {
      refreshToken: string
      accessToken?: string
    }
    expect(tokenOpts.refreshToken).toBe('refresh')
    expect(tokenOpts.accessToken).toBeUndefined()
  })

  it('writes each instance to its own store file', async () => {
    const kitchen = validConfig()
    kitchen.name = 'Kitchen'
    const garage = validConfig()
    garage.name = 'Garage'

    await rotateToken(makeLog(), kitchen)
    const kitchenTemp = mockOpen.mock.calls[0][0] as string
    expect(mockRename).toHaveBeenCalledWith(kitchenTemp, defaultStorePath('Kitchen'))

    mockOpen.mockClear()
    mockRename.mockClear()
    await rotateToken(makeLog(), garage)
    const garageTemp = mockOpen.mock.calls[0][0] as string
    expect(mockRename).toHaveBeenCalledWith(garageTemp, defaultStorePath('Garage'))
    expect(defaultStorePath('Kitchen')).not.toBe(defaultStorePath('Garage'))
  })

  it('does not throw when persistence fails', async () => {
    mockHandleSync.mockRejectedValue(new Error('disk gone'))

    const log = makeLog()
    await expect(rotateToken(log)).resolves.toBeTruthy()
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Could not persist'))
  })

  it('skips persist when Homebridge gave no storage directory', async () => {
    const log = makeLog()
    const { api } = makeApi()
    api.user.storagePath = jest.fn(() => '')
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    const tokenOpts = (TokenManager as unknown as jest.Mock).mock.calls[0][0] as {
      onRefreshToken: (tokens: { refreshToken: string, accessToken: string }) => Promise<void>
      refreshToken: string
    }
    expect(tokenOpts.refreshToken).toBe('refresh')
    await tokenOpts.onRefreshToken({ refreshToken: 'rotated-token', accessToken: 'access-new' })

    expect(mockOpen).not.toHaveBeenCalled()
    expect(api.user.configPath).not.toHaveBeenCalled()
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('storage directory'))
  })
})

describe('refresh token file permissions', () => {
  it('creates the temp token file owner-only', async () => {
    await rotateToken(makeLog())

    const [, flags, mode] = mockOpen.mock.calls[0] as [string, string, number]
    expect(flags).toBe('w')
    expect(mode).toBe(0o600)
    expect(mode & 0o077).toBe(0)
  })
})

describe('refresh token temp file cleanup', () => {
  it('removes the temp token file when the atomic replace fails', async () => {
    mockRename.mockRejectedValue(new Error('disk full'))

    const log = makeLog()
    await rotateToken(log)

    const [tempPath] = mockOpen.mock.calls[0] as [string, string, number]
    expect(tempPath).toMatch(/\.tmp$/)
    expect(mockRm).toHaveBeenCalledWith(tempPath, { force: true })
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Could not persist tokens'))
  })
})

describe('refresh rate', () => {
  function refreshRateMsFor(refreshRate: unknown): number {
    const log = makeLog()
    const { api } = makeApi()
    const config = validConfig()
    config.options = { refreshRate: refreshRate as number }
    const platform = new ResideoPlatform(log, config, api as unknown as API)
    return (platform as unknown as { refreshRateMs: number }).refreshRateMs
  }

  it('falls back to the default when refreshRate is not a number', () => {
    expect(refreshRateMsFor('fast')).toBe(DEFAULT_REFRESH_RATE_SEC * 1000)
    expect(refreshRateMsFor(NaN)).toBe(DEFAULT_REFRESH_RATE_SEC * 1000)
  })

  it('clamps a too-small refreshRate to the minimum', () => {
    expect(refreshRateMsFor(5)).toBe(MIN_REFRESH_RATE_SEC * 1000)
  })

  it('honors a valid refreshRate', () => {
    expect(refreshRateMsFor(300)).toBe(300 * 1000)
  })
})

describe('diagnostics', () => {
  interface TokenOpts {
    onRefreshSuccess?: () => void
    onRefreshFailure?: () => void
  }

  /**
   * Override the TokenManager mock with one that exposes the getStatus() surface
   * the diagnostics readers call, and capture the options so a test can drive the
   * refresh-success/failure callbacks. Returns a live reference to the captured
   * options (populated once the platform constructs the TokenManager).
   */
  function stubTokenManagerWithStatus(): { current: TokenOpts | undefined } {
    const captured: { current: TokenOpts | undefined } = { current: undefined }
    ;(TokenManager as unknown as jest.Mock).mockImplementation((opts: TokenOpts) => {
      captured.current = opts
      return {
        opts,
        getStatus: () => ({ expiresInSec: 1000, lastRefreshAt: null }),
        getAccessToken: jest.fn(),
        forceRefresh: jest.fn(),
        getRefreshToken: jest.fn(),
      }
    })
    return captured
  }

  function diagnosticsConfig(overrides: Record<string, unknown> = {}): ResideoPlatformConfig {
    const config = validConfig()
    config.options = { diagnosticsInterval: 30, ...overrides }
    return config
  }

  afterEach(() => {
    jest.useRealTimers()
  })

  it('emits a boot snapshot, periodic heartbeat, and a stop snapshot', async () => {
    jest.useFakeTimers()
    stubTokenManagerWithStatus()
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, diagnosticsConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('Diagnostics start'))

    // The 30s diagnostics interval fires before the 120s poll interval.
    await jest.advanceTimersByTimeAsync(30_000)
    const healthLine = (log.info as jest.Mock).mock.calls
      .map(args => args[0] as string)
      .find(line => typeof line === 'string' && line.includes('Health: healthy'))
    expect(healthLine).toBeDefined()
    // Sibling shape: devices | rest <state> | api p50/p95 (req, err). Leak and
    // breaker only appear when they carry signal; token expiry stays in JSON.
    expect(healthLine).toContain('devices ')
    expect(healthLine).toMatch(/rest (live|connecting|stopped|auth-failed)/)
    expect(healthLine).toContain('rest live')
    expect(healthLine).toMatch(/api p50 \d+ms p95 \d+ms \(req \d+, err \d+\)/)
    expect(healthLine).not.toContain('latency p50')
    expect(healthLine).not.toContain('breaker ')
    expect(healthLine).not.toContain(' leak')
    expect(healthLine).not.toContain('token exp')
    expect(healthLine).not.toMatch(/\bpoll\b/)
    expect(healthLine).not.toContain('retried')

    handlers.shutdown()
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('Diagnostics stop'))
  })

  it('surfaces an active leak and a non-CLOSED breaker on the health line', async () => {
    jest.useFakeTimers()
    stubTokenManagerWithStatus()
    const leaking = { ...leakDevice, waterPresent: true }
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leaking] }])
    mockGetDetector.mockResolvedValue(leaking);
    (ResideoApiClient as unknown as jest.Mock).mockImplementation(() => ({
      getLocations: mockGetLocations,
      getWaterLeakDetector: mockGetDetector,
      unreadableListEntries: 0,
      getStatus: () => ({ circuitBreaker: { state: 'OPEN' } }),
    }))

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, diagnosticsConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)
    // Boot poll writes the leak into accessory context so the gauges see it.
    await jest.advanceTimersByTimeAsync(0)

    const startLine = (log.info as jest.Mock).mock.calls
      .map(args => args[0] as string)
      .find(line => typeof line === 'string' && line.includes('Diagnostics start'))
    expect(startLine).toContain('(1 leak)')
    expect(startLine).toContain('breaker OPEN')
    expect(startLine).toContain('api p50')
    expect(startLine).not.toContain('token exp')

    handlers.shutdown()
  })

  it('does not emit diagnostics when diagnosticsInterval is unset (default off)', async () => {
    jest.useFakeTimers()
    stubTokenManagerWithStatus()
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, validConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)
    await jest.advanceTimersByTimeAsync(60_000)

    expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining('Diagnostics start'))
    expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining('Health:'))

    handlers.shutdown()
  })

  it('emits a structured JSON line when structuredLogs is enabled', async () => {
    jest.useFakeTimers()
    stubTokenManagerWithStatus()
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, diagnosticsConfig({ structuredLogs: true }), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0)

    const jsonLine = (log.info as jest.Mock).mock.calls
      .map(args => args[0] as string)
      .find(line => typeof line === 'string' && line.startsWith('{'))
    expect(jsonLine).toBeDefined()
    const parsed = JSON.parse(jsonLine as string) as {
      msg: string
      lifecycle: { health: string }
      circuitBreaker: { state: string }
    }
    expect(parsed.circuitBreaker.state).toBe('CLOSED')
    expect(parsed.msg).toBe('diagnostics.start')
    expect(parsed.lifecycle.health).toBe('healthy')
    // The lifecycle fields live only under the nested object, not duplicated at root.
    expect(parsed).not.toHaveProperty('health')

    handlers.shutdown()
  })

  it('logs a degraded transition when a token refresh starts failing', async () => {
    jest.useFakeTimers()
    const tokenOpts = stubTokenManagerWithStatus()
    mockGetLocations.mockResolvedValue([{ locationID: 1, devices: [leakDevice] }])
    mockGetDetector.mockResolvedValue(leakDevice)

    const log = makeLog()
    const { api, handlers } = makeApi()
    new ResideoPlatform(log, diagnosticsConfig(), api as unknown as API)

    handlers.didFinishLaunching()
    await jest.advanceTimersByTimeAsync(0) // boot snapshot: healthy

    // Simulate the token manager reporting a failed refresh, which opens the
    // degraded-health cooldown window the heartbeat reads.
    tokenOpts.current?.onRefreshFailure?.()

    await jest.advanceTimersByTimeAsync(30_000)
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Health degraded'))
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('tokenRefreshFailing'))

    // The transition notice is concise (state + reasons only); the heartbeat that
    // detected the change already carried the full metrics body, so none of it is
    // duplicated onto the transition line.
    const degradedLine = (log.warn as jest.Mock).mock.calls
      .map(args => args[0] as string)
      .find(line => typeof line === 'string' && line.includes('Health degraded'))
    expect(degradedLine).toBe('Health degraded: degraded [tokenRefreshFailing]')

    // A subsequent successful refresh clears the cooldown and recovers health.
    tokenOpts.current?.onRefreshSuccess?.()
    await jest.advanceTimersByTimeAsync(30_000)
    const recoveredLine = (log.info as jest.Mock).mock.calls
      .map(args => args[0] as string)
      .find(line => typeof line === 'string' && line.includes('Health recovered'))
    expect(recoveredLine).toBe('Health recovered: healthy')

    handlers.shutdown()
  })
})
