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
import type { PlatformAccessory } from 'homebridge';
import type { LeakDetectorOptions, WaterLeakDetector } from '../types';
import type ResideoPlatform from '../platform';
/**
 * Where a record came from: `live` is what Resideo just said, `held` is the last
 * trusted record shown through a short unreachable report, and `cached` is what
 * Homebridge saved before this process started.
 */
export type RecordSource = 'live' | 'held' | 'cached';
/**
 * Make a restored accessory answer every read with No Response.
 *
 * Homebridge restores the values HomeKit last saw. Without a handler they are
 * served as if they were current: before the first answer from Resideo, for as
 * long as the config is invalid, and for good when sign-in is refused. A
 * {@link LeakSensorAccessory} replaces these handlers with its own. This does
 * not use the saved context, which may be missing or damaged.
 */
export declare function refuseReadings(platform: ResideoPlatform, accessory: PlatformAccessory): void;
export declare class LeakSensorAccessory {
    private readonly platform;
    private readonly accessory;
    private readonly leakService;
    private readonly batteryService;
    private readonly temperatureService?;
    private readonly humidityService?;
    private readonly freezeService?;
    private readonly options;
    private readonly defaultFreezeThreshold?;
    /** When the last record came from Resideo, or `undefined` before the first. By the monotonic clock. */
    private recordAt?;
    /** When each service's reading was last confirmed, by the same clock. Absent means it is not known. */
    private readonly readingAt;
    /** Last-logged alarm summary, so an unchanged alarm set isn't re-logged each poll. */
    private lastAlarmSignature?;
    /** Last observed state, so transitions are logged once instead of every poll. */
    private prev?;
    /**
     * The device's `lastCheckin` timestamp at the previous observation. These
     * detectors upload to the cloud only on their configured check-in period
     * (`deviceSettings.checkinPeriod`, the app's 1–3×/day update frequency), so a
     * change here marks a genuine device report-in rather than a routine poll that
     * returned the same unchanged cloud data.
     */
    private lastCheckinAt?;
    /**
     * False after the silent baseline observation is established. The constructor
     * applies the discovery payload as that baseline (the platform already logs a
     * one-line boot state summary); only subsequent *transitions* are logged here.
     */
    private baselineEstablished;
    constructor(platform: ResideoPlatform, accessory: PlatformAccessory, options: LeakDetectorOptions, defaultFreezeThreshold?: number, source?: RecordSource);
    private answerSensor;
    /** Answer reads with the stored value while the service's reading is confirmed. */
    private answerReading;
    /** Answer reads with the stored value while Resideo is answering for this detector. */
    private answerStatus;
    private answerWhile;
    private isCurrent;
    /** The service's reading is what the last record says, so reads may answer with it. */
    private confirm;
    /** The service's reading is not known, so reads fail until a record confirms it. */
    private forget;
    /** HomeKit / log display name for this detector. */
    get displayName(): string;
    /**
     * Remove an optional service that a cached accessory still carries after the
     * user disabled it (e.g. set `hideTemperatureSensor`/`hideHumiditySensor` or
     * cleared `enableFreezeSensor`). A no-op when the service was never present.
     */
    private removeService;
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
    updateStatus(device: WaterLeakDetector, latencyMs?: number, source?: RecordSource): void;
    private applyRecord;
    /**
     * Save the last state that a record proved, so that a restart cannot turn a wet
     * detector that is now unreachable into an unknown one, or forget that its
     * battery was low. A held record repeats an older one, so it does not prove that
     * either is over.
     */
    private saveProven;
    /** What a record says about the detector. A value that it does not prove is `undefined`. */
    private observe;
    /** Send a record from Resideo to HomeKit. */
    private publish;
    /**
     * Update the Battery service. Only asserts a level when the API reports one;
     * defaulting a missing reading to "100% / normal" would mislead during outages.
     * When the reading disappears, raise StatusFault so a stale level is not
     * presented as current. The level itself stays readable while the detector is
     * reachable: a battery gap must not take down a leak tile that is working.
     */
    private updateBattery;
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
    private logCheckIn;
    /**
     * Emit a one-time diagnostic when the active-alarm set changes, so users can
     * see *which* condition (e.g. `HighHumidity`) drove the fault without re-logging
     * the same alarms on every poll. Alarm type strings carry no account data.
     */
    private logActiveAlarms;
    /**
     * Log human-meaningful state transitions once when they flip (so the log
     * reflects what changed each poll, not the unchanging baseline), and emit a
     * full per-poll snapshot at debug level. The constructor applies the discovery
     * payload as a silent baseline (for healthy *and* abnormal devices): the
     * platform logs a one-line boot state summary per device at startup, so
     * transitions are only reported here on later polls.
     */
    private logObservedState;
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
    private applyReading;
}
//# sourceMappingURL=leak-sensor.d.ts.map