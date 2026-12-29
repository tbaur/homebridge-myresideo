/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview A small HAP double that answers reads the way HAP-NodeJS does.
 *
 * A characteristic with a get handler answers with what the handler returns or
 * throws. One without a handler answers with the value it was last given, and a
 * new one starts at a default such as "no leak". Tests read through
 * {@link read}, so they see what the Home app would show.
 */

import type { API, PlatformAccessory } from 'homebridge'

/** What {@link read} returns when HomeKit would show No Response. */
export const NO_RESPONSE = 'No Response'

type Value = string | number | boolean

/** A characteristic type, with the constants that the plugin reads from it. */
export interface CharacteristicType {
  readonly UUID: string
  readonly initial: Value
  readonly [constant: string]: Value
}

class FakeHapStatusError extends Error {
  constructor(readonly hapStatus: number) {
    super(`HAP Status Error: ${hapStatus}`)
  }
}

class FakeCharacteristic {
  value: Value
  readonly UUID: string
  readonly props = {}
  #handler?: () => Value

  constructor(type: CharacteristicType) {
    this.UUID = type.UUID
    this.value = type.initial
  }

  onGet(handler: () => Value): this {
    this.#handler = handler
    return this
  }

  read(): Value {
    if (this.#handler) {
      this.value = this.#handler()
    }
    return this.value
  }
}

class FakeService {
  readonly characteristics: FakeCharacteristic[] = []

  constructor(readonly type: string) {}

  /** Adds the characteristic when it is missing, as HAP-NodeJS does for an optional one. */
  getCharacteristic(type: CharacteristicType): FakeCharacteristic {
    const existing = this.characteristics.find(candidate => candidate.UUID === type.UUID)
    if (existing) {
      return existing
    }
    const created = new FakeCharacteristic(type)
    this.characteristics.push(created)
    return created
  }

  updateCharacteristic(type: CharacteristicType, value: Value | Error): this {
    if (!(value instanceof Error)) {
      this.getCharacteristic(type).value = value
    }
    return this
  }

  setCharacteristic(type: CharacteristicType, value: Value): this {
    return this.updateCharacteristic(type, value)
  }
}

export class FakeAccessory {
  readonly #services = new Map<string, FakeService>()

  constructor(
    public displayName: string,
    readonly UUID: string,
    public context: Record<string, unknown> = {},
  ) {
    this.addService(Service.AccessoryInformation)
  }

  getService(type: string): FakeService | undefined {
    return this.#services.get(type)
  }

  addService(type: string): FakeService {
    const service = new FakeService(type)
    this.#services.set(type, service)
    return service
  }

  removeService(service: FakeService): void {
    this.#services.delete(service.type)
  }

  updateDisplayName(name: string): void {
    this.displayName = name
  }
}

const characteristic = (UUID: string, initial: Value, constants: Record<string, Value> = {}): CharacteristicType =>
  ({ UUID, initial, ...constants })

export const Service = {
  AccessoryInformation: 'AccessoryInformation',
  LeakSensor: 'LeakSensor',
  Battery: 'Battery',
  TemperatureSensor: 'TemperatureSensor',
  HumiditySensor: 'HumiditySensor',
  ContactSensor: 'ContactSensor',
}

export const Characteristic = {
  Name: characteristic('Name', ''),
  Manufacturer: characteristic('Manufacturer', ''),
  Model: characteristic('Model', ''),
  SerialNumber: characteristic('SerialNumber', ''),
  FirmwareRevision: characteristic('FirmwareRevision', ''),
  LeakDetected: characteristic('LeakDetected', 0, { LEAK_NOT_DETECTED: 0, LEAK_DETECTED: 1 }),
  StatusActive: characteristic('StatusActive', false),
  StatusFault: characteristic('StatusFault', 0, { NO_FAULT: 0, GENERAL_FAULT: 1 }),
  StatusLowBattery: characteristic('StatusLowBattery', 0, { BATTERY_LEVEL_NORMAL: 0, BATTERY_LEVEL_LOW: 1 }),
  BatteryLevel: characteristic('BatteryLevel', 0),
  ChargingState: characteristic('ChargingState', 0, { NOT_CHARGEABLE: 2 }),
  CurrentTemperature: characteristic('CurrentTemperature', 0),
  CurrentRelativeHumidity: characteristic('CurrentRelativeHumidity', 0),
  ContactSensorState: characteristic('ContactSensorState', 0, { CONTACT_DETECTED: 0, CONTACT_NOT_DETECTED: 1 }),
}

/** What the Home app gets when it asks for one value. */
export function read(accessory: FakeAccessory, service: string, type: CharacteristicType): Value | undefined {
  try {
    return accessory.getService(service)?.characteristics.find(candidate => candidate.UUID === type.UUID)?.read()
  } catch (error) {
    if (error instanceof FakeHapStatusError) {
      return NO_RESPONSE
    }
    throw error
  }
}

/** Hand a fake accessory to code that is typed for the real one. */
export function asPlatformAccessory(accessory: FakeAccessory): PlatformAccessory {
  return accessory as unknown as PlatformAccessory
}

/** A Homebridge API double, with the lifecycle events it was given and the accessories it created. */
export function makeFakeApi(storagePath: string) {
  const events: Record<string, () => void> = {}
  const created: FakeAccessory[] = []
  const api = {
    hap: {
      Service,
      Characteristic,
      HapStatusError: FakeHapStatusError,
      HAPStatus: { SERVICE_COMMUNICATION_FAILURE: -70402 },
      uuid: { generate: (seed: string) => `uuid-${seed}` },
    },
    on: (event: string, listener: () => void) => {
      events[event] = listener
    },
    platformAccessory: class extends FakeAccessory {
      constructor(name: string, uuid: string) {
        super(name, uuid)
        created.push(this)
      }
    },
    registerPlatformAccessories: jest.fn(),
    updatePlatformAccessories: jest.fn(),
    unregisterPlatformAccessories: jest.fn(),
    user: { storagePath: () => storagePath },
  }
  return { api: api as unknown as API, unregister: api.unregisterPlatformAccessories, events, created }
}
