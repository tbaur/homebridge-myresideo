"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Which Resideo detector conditions are worth a PagerDuty page.
 *
 * The store writer is the copied module. This file owns the house-level OR,
 * the five-minute outage grace, and which errors mean sign-in has stopped.
 * It does not read the store. A detector name never enters a summary.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.ResideoSignals = exports.CLOUD_DEGRADED_MIN_DETECTORS = exports.CLOUD_DEGRADED_SUMMARY = exports.CLOUD_OFFLINE_SUMMARY = exports.AUTH_CREDENTIALS_SUMMARY = exports.AUTH_FORBIDDEN_SUMMARY = exports.AUTH_REJECTED_SUMMARY = exports.LOW_BATTERY_SUMMARY = exports.DETECTOR_OFFLINE_SUMMARY = exports.LEAK_SUMMARY = exports.CLOUD_OFFLINE_GRACE_MS = exports.SIGNAL_CLOUD_OFFLINE = exports.SIGNAL_AUTH_FAILED = exports.SIGNAL_LOW_BATTERY = exports.SIGNAL_DETECTOR_OFFLINE = exports.SIGNAL_LEAK = exports.PAGERDUTY_STARTUP_LOG = void 0;
exports.signalFailureFrom = signalFailureFrom;
exports.createResideoSignals = createResideoSignals;
const errors_1 = require("./errors");
const pagerduty_signals_1 = require("./pagerduty-signals");
const mappers_1 = require("./utils/mappers");
/** Logged once, in this order, when the setting is on. */
exports.PAGERDUTY_STARTUP_LOG = 'homebridge-pagerduty support is enabled (leak, detector-offline, low-battery, auth-failed, cloud-offline)';
exports.SIGNAL_LEAK = 'leak';
exports.SIGNAL_DETECTOR_OFFLINE = 'detector-offline';
exports.SIGNAL_LOW_BATTERY = 'low-battery';
exports.SIGNAL_AUTH_FAILED = 'auth-failed';
exports.SIGNAL_CLOUD_OFFLINE = 'cloud-offline';
/** How long a detector body must stay absent before cloud-offline turns on. */
exports.CLOUD_OFFLINE_GRACE_MS = 5 * 60 * 1000;
exports.LEAK_SUMMARY = 'A water leak detector is wet.';
exports.DETECTOR_OFFLINE_SUMMARY = 'A water leak detector is offline.';
exports.LOW_BATTERY_SUMMARY = 'A water leak detector battery is low.';
exports.AUTH_REJECTED_SUMMARY = 'Resideo rejected the account link. Leaks may not be reported. If this page stays open, link the account again in Homebridge.';
exports.AUTH_FORBIDDEN_SUMMARY = 'Resideo refused access for this developer app. Leaks may not be reported. If this page stays open, allow the app to see the detectors.';
exports.AUTH_CREDENTIALS_SUMMARY = 'Resideo rejected the API credentials. This plugin has stopped until the Consumer Key and Secret are corrected in Homebridge.';
exports.CLOUD_OFFLINE_SUMMARY = 'Homebridge has not reached Resideo for 5 minutes. Leak detector state in HomeKit may be stale.';
exports.CLOUD_DEGRADED_SUMMARY = 'Resideo reports every water leak detector offline. This is most likely a Resideo cloud problem.';
/** Fewest published detectors for an all-offline report to count as a cloud problem. */
exports.CLOUD_DEGRADED_MIN_DETECTORS = 2;
/**
 * `prior` is the last reading of the same detector. It stands for whatever the
 * new record does not prove. Any record can raise a leak or a low battery. Only
 * a fresh record from a reachable detector says that one is over: an unreachable
 * one says dry whether or not the detector is wet and has no battery reading,
 * and a held one repeats an older record.
 */
function readingFrom(device, isOfflineHeld, prior = {}) {
    const isReachable = !isOfflineHeld && (0, mappers_1.isDeviceActive)(device);
    return {
        leak: (0, mappers_1.isLeakDetected)(device) || (isReachable && device.waterPresent === false ? false : prior.leak),
        offline: isOfflineHeld ? prior.offline : !isReachable,
        lowBattery: (0, mappers_1.isLowBattery)(device.batteryRemaining) || (isReachable ? false : prior.lowBattery),
    };
}
/**
 * Classify an error for the auth-failed page.
 *
 * Undefined means the failure is not a stopped sign-in. A 401 the client is
 * about to refresh never arrives here. The AuthenticationError that does is
 * the one that remained after that refresh. RefreshTokenInvalidError is a
 * subclass, so it has to be named before the parent.
 */
function signalFailureFrom(error) {
    if (error instanceof errors_1.RefreshTokenInvalidError) {
        return 'rejected';
    }
    if (error instanceof errors_1.ConfigurationError) {
        return 'credentials';
    }
    if (error instanceof errors_1.ForbiddenError) {
        return 'forbidden';
    }
    if (error instanceof errors_1.AuthenticationError) {
        return 'rejected';
    }
    return undefined;
}
/**
 * House-level PagerDuty signals for the detectors this plugin is publishing.
 *
 * A body that says leak or low battery pages immediately. Offline pages when
 * settle runs. If every published detector is offline, that is a cloud problem
 * and pages cloud-offline instead of detector-offline. A clear waits until every
 * detector still published is known not to have the condition, with one exception
 * for a leak, see {@link ResideoSignals.settle}. A detector that was not read
 * keeps its last reading, and one that was never read is not known. An empty
 * cloud list and a thrown read are therefore not a clear. Shutdown closes the
 * writer and leaves every row as it was.
 */
class ResideoSignals {
    #writer;
    #graceMs;
    #readings = new Map();
    #offlineTimer = null;
    #isCloudOfflineConfirmed = false;
    /** Resideo answered, but reported every published detector offline. `undefined` until that is known. */
    #isCloudDegraded;
    /** A dry detector became wet in this run, so an open leak page is not only about a leak from before a restart. */
    #hasLeakBegun = false;
    #cloudSummary = exports.CLOUD_OFFLINE_SUMMARY;
    #isAuthRejected = false;
    /** This poll saw a stopped sign-in. noteReached must not clear it. */
    #authLatched = false;
    /** Kept so a clear writes the same sentence the page used. */
    #authFailure = 'rejected';
    #hasStarted = false;
    #isClosed = false;
    constructor(writer, graceMs = exports.CLOUD_OFFLINE_GRACE_MS) {
        this.#writer = writer;
        this.#graceMs = graceMs;
    }
    /**
     * Start the offline grace.
     *
     * Does not write. Call once, before the first request, so an outage already
     * under way at launch still pages. Later failures do not push this timer out.
     */
    start() {
        if (this.#isClosed || this.#hasStarted) {
            return;
        }
        this.#hasStarted = true;
        this.#armOfflineGrace();
    }
    /**
     * Take over the state that was saved for a detector before a restart.
     *
     * Does not write. A page that is open for it then stays open until a record
     * says that the condition is over. `undefined` means that the leak state is
     * not known, see {@link settle}. A battery page is not worth that.
     */
    restore(deviceId, leak, lowBattery = false) {
        this.#readings.set(deviceId, { leak, lowBattery });
    }
    /**
     * Record one detector body that just arrived.
     *
     * Leak and low battery raise at once. Offline waits for settle, which can
     * tell one offline detector from a cloud that reports all of them offline.
     * Does not clear. A missing battery is not a low battery. Omitted
     * reachability fields are online, matching isDeviceActive. isOfflineHeld
     * means the offline report is still inside the hold and is not believed yet.
     */
    observe(device, isOfflineHeld = false) {
        if (this.#isClosed || device.deviceID.length === 0) {
            return;
        }
        const prior = this.#readings.get(device.deviceID);
        const reading = readingFrom(device, isOfflineHeld, prior);
        this.#readings.set(device.deviceID, reading);
        this.#noteLeakBegun(prior, reading);
        if (reading.leak) {
            this.#writeLeak(true);
        }
        if (reading.lowBattery) {
            this.#writeBattery(true);
        }
    }
    /**
     * Store a body that arrived while a poll is already in flight.
     *
     * A true flag is stored, and leak or low battery is written. Anything else
     * leaves the last reading as it was, so the in-flight poll decides on a clear.
     */
    raiseOnly(device, isOfflineHeld = false) {
        if (this.#isClosed || device.deviceID.length === 0) {
            return;
        }
        const next = readingFrom(device, isOfflineHeld);
        if (!next.leak && !next.offline && !next.lowBattery) {
            return;
        }
        const prior = this.#readings.get(device.deviceID);
        this.#noteLeakBegun(prior, next);
        this.#readings.set(device.deviceID, {
            leak: next.leak || prior?.leak,
            offline: next.offline || prior?.offline,
            lowBattery: next.lowBattery || prior?.lowBattery,
        });
        if (next.leak) {
            this.#writeLeak(true);
        }
        if (next.lowBattery) {
            this.#writeBattery(true);
        }
    }
    /** False while an open leak page can only be about a leak from before a restart. */
    get hasLeakBegun() {
        return this.#hasLeakBegun;
    }
    /** Start a poll. It has not seen a stopped sign-in yet. */
    beginPoll() {
        if (this.#isClosed) {
            return;
        }
        this.#authLatched = false;
    }
    /**
     * Raise or clear each house signal from what is known about every published
     * detector. Zero published detectors is a real clear: the last one was
     * removed, which is not an empty cloud list.
     *
     * A detector whose record does not say if it is wet can be what an open leak
     * page from before a restart is about, so it keeps that page open. It does not
     * keep a leak that began in this run from ending, or the next leak would not
     * page. If it is wet after all, its next record that says so pages again.
     */
    settle(publishedIds) {
        if (this.#isClosed) {
            return;
        }
        const readings = publishedIds.map((id) => this.#readings.get(id) ?? {});
        const canAllBeOffline = readings.length >= exports.CLOUD_DEGRADED_MIN_DETECTORS
            && readings.every(reading => reading.offline !== false);
        const isEveryDetectorOffline = canAllBeOffline && readings.every(reading => reading.offline === true);
        const leaks = readings.map(({ leak, offline }) => leak ?? (this.#hasLeakBegun && offline !== undefined ? false : undefined));
        this.#settleSignal(leaks, active => this.#writeLeak(active));
        this.#settleSignal(isEveryDetectorOffline ? [] : readings.map(reading => reading.offline), active => this.#writeOffline(active));
        this.#settleSignal(readings.map(reading => reading.lowBattery), active => this.#writeBattery(active));
        if (isEveryDetectorOffline || !canAllBeOffline) {
            this.#setCloudDegraded(isEveryDetectorOffline);
        }
    }
    /** One detector that has the condition raises it. It clears only when none has it and none is unknown. */
    #settleSignal(flags, write) {
        if (flags.includes(true)) {
            write(true);
        }
        else if (!flags.includes(undefined)) {
            write(false);
        }
    }
    /**
     * Drop one detector that left HomeKit and recompute.
     *
     * The remaining detectors keep their readings. A removed wet detector
     * clears the house leak once the others are known to be dry.
     */
    release(deviceId, publishedIds) {
        this.#readings.delete(deviceId);
        this.settle(publishedIds);
    }
    /**
     * Sign-in has stopped.
     *
     * Cancels the outage grace and writes cloud-offline inactive. Does not
     * change leak, offline, or battery. Latched until a later cycle reaches
     * Resideo without another auth failure.
     */
    noteAuth(failure) {
        if (this.#isClosed) {
            return;
        }
        this.#isAuthRejected = true;
        this.#authLatched = true;
        this.#authFailure = failure;
        this.#isCloudOfflineConfirmed = false;
        this.#clearOfflineTimer();
        this.#writeAuth(true);
        this.#writeCloud();
    }
    /**
     * A locations list or device poll reached Resideo.
     *
     * Ends the outage grace and writes cloud-offline inactive. Does not change
     * auth-failed. The poll that follows a locations list decides that.
     */
    noteCloudReached() {
        if (this.#isClosed) {
            return;
        }
        this.#isCloudOfflineConfirmed = false;
        this.#clearOfflineTimer();
        this.#writeCloud();
    }
    /**
     * This cycle reached Resideo and did not see a stopped sign-in.
     *
     * Clears auth and the outage grace. When auth is latched, the grace still
     * ends and cloud-offline stays off, and the auth page stays up.
     */
    noteReached() {
        if (this.#isClosed) {
            return;
        }
        this.noteCloudReached();
        if (!this.#authLatched) {
            this.#isAuthRejected = false;
            this.#writeAuth(false);
        }
    }
    /**
     * No detector body in this attempt.
     *
     * Arms the grace if it is not already running. Does not extend it, and
     * does nothing while auth-failed is on.
     */
    noteOutage() {
        if (this.#isClosed || this.#isAuthRejected) {
            return;
        }
        this.#armOfflineGrace();
    }
    /** Close the store and stop the grace timer. Does not clear any signal. */
    close() {
        if (this.#isClosed) {
            return;
        }
        this.#isClosed = true;
        this.#clearOfflineTimer();
        this.#writer.close();
    }
    /** One that was already wet, or not known, may have leaked since before a restart. */
    #noteLeakBegun(prior, next) {
        this.#hasLeakBegun ||= prior?.leak === false && next.leak === true;
    }
    #writeLeak(active) {
        this.#writer.write(exports.SIGNAL_LEAK, { active, severity: 'critical', summary: exports.LEAK_SUMMARY });
    }
    #writeOffline(active) {
        this.#writer.write(exports.SIGNAL_DETECTOR_OFFLINE, {
            active,
            severity: 'error',
            summary: exports.DETECTOR_OFFLINE_SUMMARY,
        });
    }
    #writeBattery(active) {
        this.#writer.write(exports.SIGNAL_LOW_BATTERY, {
            active,
            severity: 'warning',
            summary: exports.LOW_BATTERY_SUMMARY,
        });
    }
    #writeAuth(active) {
        const summary = this.#authFailure === 'forbidden'
            ? exports.AUTH_FORBIDDEN_SUMMARY
            : this.#authFailure === 'credentials'
                ? exports.AUTH_CREDENTIALS_SUMMARY
                : exports.AUTH_REJECTED_SUMMARY;
        this.#writer.write(exports.SIGNAL_AUTH_FAILED, { active, severity: 'error', summary });
    }
    #setCloudDegraded(isDegraded) {
        const hasChanged = isDegraded !== (this.#isCloudDegraded ?? false);
        this.#isCloudDegraded = isDegraded;
        if (hasChanged) {
            this.#writeCloud();
        }
    }
    /**
     * One cloud-offline row covers both causes. Resideo not answering wins the
     * summary. A clear repeats the sentence the page used, and it waits until it is
     * known that a detector is reachable: after a restart, a page can still be open.
     */
    #writeCloud() {
        const isDown = this.#isCloudOfflineConfirmed || this.#isCloudDegraded;
        if (isDown === undefined && !this.#isAuthRejected) {
            return;
        }
        const active = isDown === true && !this.#isAuthRejected;
        if (active) {
            this.#cloudSummary = this.#isCloudOfflineConfirmed ? exports.CLOUD_OFFLINE_SUMMARY : exports.CLOUD_DEGRADED_SUMMARY;
        }
        this.#writer.write(exports.SIGNAL_CLOUD_OFFLINE, {
            active,
            severity: 'error',
            summary: this.#cloudSummary,
        });
    }
    #armOfflineGrace() {
        if (this.#offlineTimer !== null || this.#isCloudOfflineConfirmed) {
            return;
        }
        this.#offlineTimer = setTimeout(() => {
            this.#offlineTimer = null;
            if (this.#isClosed || this.#isAuthRejected) {
                return;
            }
            this.#isCloudOfflineConfirmed = true;
            this.#writeCloud();
        }, this.#graceMs);
        this.#offlineTimer.unref?.();
    }
    #clearOfflineTimer() {
        if (this.#offlineTimer !== null) {
            clearTimeout(this.#offlineTimer);
            this.#offlineTimer = null;
        }
    }
}
exports.ResideoSignals = ResideoSignals;
/** Build the signals for this plugin, backed by the homebridge-pagerduty store. */
function createResideoSignals(options) {
    return new ResideoSignals(new pagerduty_signals_1.PagerDutySignals(options));
}
//# sourceMappingURL=resideo-signals.js.map