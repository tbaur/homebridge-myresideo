/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Homebridge dynamic platform for Resideo / Honeywell Home
 * WiFi Water Leak & Freeze Detectors.
 */
import type { API, Characteristic as CharacteristicClass, DynamicPlatformPlugin, HapStatusError, Logging, PlatformAccessory, Service as ServiceClass } from 'homebridge';
import type { ResideoPlatformConfig } from './types';
export default class ResideoPlatform implements DynamicPlatformPlugin {
    readonly log: Logging;
    private readonly api;
    readonly Service: typeof ServiceClass;
    readonly Characteristic: typeof CharacteristicClass;
    readonly accessories: PlatformAccessory[];
    private readonly config;
    /** In the order in which a poll asks for them. */
    private readonly handlers;
    private readonly locationByDevice;
    /** Device IDs whose one-line boot state summary has already been logged, so a
     *  discovery retry that re-registers the same detectors does not re-log it. */
    private readonly bootSummaryLogged;
    /**
     * Accessories that the last non-empty list left out and whose own endpoint has
     * not answered since, with how many lists in this run counted toward removal.
     * Keyed by {@link accessoryKey}. The time they have been missing is saved on the
     * accessory, so that a daily restart does not start the wait again.
     */
    private readonly pendingRemovals;
    /** Detectors whose own endpoint has answered since the last list, and has not refused since. */
    private readonly answeredSinceList;
    /**
     * When the last list that counts toward removal arrived, by the monotonic
     * clock. Unset after an empty, unreadable or unstable one, because nobody
     * knows whether a detector was missing in between.
     */
    private countedListAt?;
    /** When a list was last asked for, by the same clock. */
    private listAskedAt;
    private tokenManager?;
    private tokenStore?;
    private client?;
    private pollTimer?;
    private discoveryTimer?;
    private discoveryAttempt;
    private isPolling;
    private stopped;
    /** True when startup validation failed; the platform stays inert. */
    private disabled;
    private diagnostics?;
    private diagnosticsTimer?;
    private lastDiagnosticsHealth;
    /** Detectors returned by Resideo at the last trusted (fully reconciled) discovery. */
    private lastCloudDetectorCount;
    /** Epoch ms of the last failed token refresh, for the degraded-health window. */
    private lastRefreshFailureAt;
    /**
     * True while discovery is retrying after an empty cloud device list. Feeds
     * diagnostics `emptyDiscovery` so heartbeats are not falsely "healthy".
     */
    private emptyDiscoveryActive;
    /** House-level PagerDuty signals. Absent unless options.pagerdutySignals is on. */
    private signals?;
    /**
     * The poll that follows a non-empty locations list counts as having reached
     * Resideo even when every per-detector GET in it throws.
     */
    private signalsInherit;
    /**
     * A locations list reached Resideo while a poll was already running.
     * That poll must not start the outage grace when it finishes empty.
     */
    private signalsReachedDuringPoll;
    /** Keeps the last trusted state while Resideo briefly reports a detector unreachable. */
    private readonly deviceHold;
    constructor(log: Logging, config: ResideoPlatformConfig, api: API);
    /**
     * Record a device state transition (leak/offline/battery/freeze) for the
     * diagnostics activity counter. Called by the accessory handlers. The collector
     * accumulates counters whenever the platform is active (regardless of
     * `diagnosticsInterval`); only emission to the log is gated on the interval, so
     * this is a no-op only when the platform was disabled by invalid config.
     */
    recordStateChange(): void;
    /** Have Homebridge write an accessory's saved context to disk now. */
    saveAccessory(accessory: PlatformAccessory): void;
    /** The error that makes the Home app show No Response for a value that is not known. */
    noResponse(): HapStatusError;
    /**
     * How long HomeKit keeps a reading that Resideo has stopped confirming.
     *
     * This is the age of the last answer, not of the detector's last check-in. A
     * detector that reports once a day has a reading that is hours old and still
     * current, but a leak that starts while Resideo cannot be asked would not show.
     * An unreachable cloud gets the same patience as an unreachable detector, the
     * offline hold. It is never less than two polls with all their retries, so one
     * missed poll cannot make a tile flicker.
     */
    get readingLimitMs(): number;
    /** Restore an accessory from the Homebridge cache. */
    configureAccessory(accessory: PlatformAccessory): void;
    /** Hand the saved state of an accessory to the PagerDuty signals. */
    private restoreSignals;
    private get offlineHoldMs();
    private get refreshRateMs();
    private discoverDevices;
    /**
     * Errors that retrying discovery cannot resolve, so we stop instead of
     * looping the capped backoff forever and spamming the log. Only the token
     * endpoint can say this: the refresh token is spent
     * ({@link RefreshTokenInvalidError}), or the API key and secret are wrong
     * ({@link ConfigurationError}). The user has to change the config and restart
     * Homebridge for either.
     *
     * Every other answer can pass, so it is retried. A 401 for a token that
     * Resideo has just issued, a 403, a 404 and an unparseable body are also what
     * a gateway sends during an incident. Stopping on one would leave every
     * detector dead until somebody restarted Homebridge.
     */
    private isFatal;
    /**
     * Retry discovery with capped exponential backoff so a transient outage at
     * boot doesn't leave the plugin permanently inert until a manual restart.
     */
    private scheduleDiscoveryRetry;
    /**
     * When empty-discovery retries go quiet, say so once so the log does not imply
     * discovery stopped. Further empty attempts stay at debug until recovery.
     */
    private logEmptyDiscoveryStatus;
    private registerDevice;
    /** Count cached accessories that look like real detectors (have a deviceID). */
    private countCachedDetectors;
    /** Device IDs present on currently cached accessories. */
    private cachedDetectorIds;
    /**
     * Cached accessories that neither a list of these detectors nor their own
     * endpoint accounts for. One with no saved deviceID counts as missing: a list
     * that includes its detector repairs it, because {@link registerDevice} finds
     * it by UUID.
     */
    private missingAccessories;
    /** The deviceID of an accessory's detector, or its UUID when the saved record has none. */
    private accessoryKey;
    /** Record which accessories are missing now, and start over for every one that is not. */
    private noteMissing;
    /**
     * Re-wire handlers from Homebridge cache for the accessories that a list left
     * out, when they still carry a device + locationId from a prior successful pass.
     */
    private restoreHandlersFromCache;
    /**
     * Stale removal is allowed only when the platform looks stable: circuit breaker
     * closed, not in empty-discovery retry, and diagnostics health is not degraded
     * (token issues / polling stalled / empty discovery). The API error rate does
     * not count: a detector that is gone fails every request, and its own errors
     * must not keep it.
     */
    private canSafelyRemoveStaleDetectors;
    /**
     * Track detectors missing from a non-empty discovery and only unregister after
     * {@link STALE_REMOVAL_CONFIRMATIONS} omissions in this run and
     * {@link STALE_REMOVAL_MIN_MS} spent missing in all. A partial cloud list must
     * not wipe accessories, even when Resideo repeats it for hours. `elapsedMs` is
     * the time since the previous list, or 0 when that one does not count. Caller
     * must ensure {@link canSafelyRemoveStaleDetectors} is true.
     */
    private reconcileMissingDetectors;
    private unregisterAccessories;
    /** Tracked device ID whose generated accessory UUID matches `uuid`, if any. */
    private trackedDeviceIdForUuid;
    private optionsForDevice;
    private startPolling;
    /**
     * Run one poll cycle, skipping if a previous cycle is still in flight.
     *
     * `includeMissing` also asks for the detectors that the list left out. Only the
     * cycle after a discovery attempt does that: one that is gone fails every time,
     * and failures at every tick could open the circuit breaker for the others.
     */
    private runPollCycle;
    /**
     * Poll every device with bounded concurrency so cycle time stays bounded.
     * Returns per-cycle success/failure counts for diagnostics.
     */
    private pollAll;
    /**
     * Decide what the refusals of one poll cycle mean, and page and log a refused
     * sign-in once.
     *
     * When Resideo let the same sign-in read another detector, a refused one may
     * have left the account since the last list. That list is then read again
     * before anything pages. A detector that it still has and that is refused
     * again pages. One that it leaves out is missing, and its refusals do not count.
     * While the refusals go on, the list is read once an hour, because the detector
     * may leave the account later. A 404 only has the list read, and never pages.
     */
    private judgeRefusals;
    /**
     * Record the detectors a non-empty locations list just returned.
     *
     * Auth stays as it was. The poll that follows this list clears it only
     * when that poll does not itself see a stopped sign-in. A list that arrives
     * while a poll is running can raise, and cannot replace a true reading or
     * settle a clear over that poll.
     */
    private recordDiscoverySignals;
    /** Recompute house signals from this poll, then record whether Resideo answered. */
    private finishSignalCycle;
    /**
     * Accessories that decide whether a page can clear.
     *
     * One that waits for removal may never be read again, so it counts only while
     * an open leak page can be its own: when it was last known wet, or when its leak
     * state is not known and no leak began in this run. A leak that nobody has seen
     * end then keeps its page until the accessory is removed.
     */
    private publishedDetectorIds;
    private handleError;
    /** Diagnostics heartbeat interval in milliseconds (0 when disabled). */
    private diagnosticsIntervalMs;
    /** Effective polling cadence in seconds (mirrors refreshRateMs clamping). */
    private pollingCadenceSeconds;
    /**
     * Start the diagnostics subsystem: emit the boot snapshot and schedule the
     * heartbeat. No-op unless options.diagnosticsInterval > 0. Diagnostics must
     * never be able to crash the host, so emission is wrapped defensively.
     */
    private startDiagnostics;
    /** Emit the cumulative stop snapshot and tear down the heartbeat timer. */
    private stopDiagnostics;
    /**
     * Emit a single heartbeat (per-interval deltas) and log health transitions.
     * Wrapped so a reader failure can never escape the timer and crash Homebridge.
     */
    private diagnosticsHeartbeat;
    /**
     * Build the synchronous, in-memory readers the collector uses. Never performs
     * network I/O.
     */
    private buildDiagnosticsReaders;
    /** True while a recent token-refresh failure is still in its cooldown window. */
    private isTokenRefreshFailureActive;
    /**
     * Compute absolute device gauges from the latest polled state stored on each
     * accessory's context. Reachability and active conditions are the meaningful
     * signals for these read-only sensors.
     */
    private collectDeviceGauges;
    /**
     * Emit a diagnostics report as a human-readable line, plus a structured JSON
     * line when options.structuredLogs is enabled. The report is already redacted.
     */
    private emitDiagnostic;
}
//# sourceMappingURL=platform.d.ts.map