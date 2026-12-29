"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview Homebridge dynamic platform for Resideo / Honeywell Home
 * WiFi Water Leak & Freeze Detectors.
 */
Object.defineProperty(exports, "__esModule", { value: true });
const api_1 = require("./api");
const token_store_1 = require("./api/token-store");
const leak_sensor_1 = require("./devices/leak-sensor");
const collector_1 = require("./diagnostics/collector");
const format_1 = require("./diagnostics/format");
const errors_1 = require("./errors");
const device_hold_1 = require("./device-hold");
const resideo_signals_1 = require("./resideo-signals");
const settings_1 = require("./settings");
const utils_1 = require("./utils");
/**
 * Installed plugin version, used for diagnostics lifecycle reporting.
 *
 * Resolved via `require` rather than a static `import`: `package.json` lives
 * outside the TypeScript `rootDir` (`src/`), so importing it would alter the
 * emitted `dist/` layout. The require resolves correctly from both the compiled
 * `dist/` output and ts-jest.
 */
function readPluginVersion() {
    try {
        return require('../package.json').version || 'unknown';
    }
    catch {
        return 'unknown';
    }
}
const PLUGIN_VERSION = readPluginVersion();
/** Clamp a configured interval into the range a timer can represent safely. */
function clampSeconds(seconds, min, max) {
    return Math.min(Math.max(seconds, min), max);
}
/** Homebridge storage directory, or undefined when persist must stay disabled. */
function readStorageDir(api) {
    try {
        const dir = api.user.storagePath?.();
        if (typeof dir === 'string' && dir.length > 0) {
            return dir;
        }
    }
    catch {
        // Persist stays off rather than guessing a world-writable fallback.
    }
    return undefined;
}
/** The leak state saved on an accessory. The cache is a file that can hold anything, so only a boolean counts. */
function savedLeakState(accessory) {
    const leak = accessory.context.leak;
    return typeof leak === 'boolean' ? leak : undefined;
}
/** How long lists had left an accessory out before the last restart, if the saved value can be true. */
function savedMissingMs(accessory) {
    const missingMs = accessory.context.missingMs;
    return typeof missingMs === 'number' && missingMs >= 0 && missingMs <= settings_1.STALE_REMOVAL_MIN_MS ? missingMs : undefined;
}
class ResideoPlatform {
    log;
    api;
    Service;
    Characteristic;
    accessories = [];
    config;
    /** In the order in which a poll asks for them. */
    handlers = new Map();
    locationByDevice = new Map();
    /** Device IDs whose one-line boot state summary has already been logged, so a
     *  discovery retry that re-registers the same detectors does not re-log it. */
    bootSummaryLogged = new Set();
    /**
     * Accessories that the last non-empty list left out and whose own endpoint has
     * not answered since, with how many lists in this run counted toward removal.
     * Keyed by {@link accessoryKey}. The time they have been missing is saved on the
     * accessory, so that a daily restart does not start the wait again.
     */
    pendingRemovals = new Map();
    /** Detectors whose own endpoint has answered since the last list, and has not refused since. */
    answeredSinceList = new Set();
    /**
     * When the last list that counts toward removal arrived, by the monotonic
     * clock. Unset after an empty, unreadable or unstable one, because nobody
     * knows whether a detector was missing in between.
     */
    countedListAt;
    /** When a list was last asked for, by the same clock. */
    listAskedAt = 0;
    tokenManager;
    tokenStore;
    client;
    pollTimer;
    discoveryTimer;
    discoveryAttempt = 0;
    isPolling = false;
    stopped = false;
    /** True when startup validation failed; the platform stays inert. */
    disabled = false;
    // Opt-in diagnostics subsystem (off unless options.diagnosticsInterval > 0).
    diagnostics;
    diagnosticsTimer;
    lastDiagnosticsHealth = null;
    /** Detectors returned by Resideo at the last trusted (fully reconciled) discovery. */
    lastCloudDetectorCount = 0;
    /** Epoch ms of the last failed token refresh, for the degraded-health window. */
    lastRefreshFailureAt = null;
    /**
     * True while discovery is retrying after an empty cloud device list. Feeds
     * diagnostics `emptyDiscovery` so heartbeats are not falsely "healthy".
     */
    emptyDiscoveryActive = false;
    /** House-level PagerDuty signals. Absent unless options.pagerdutySignals is on. */
    signals;
    /**
     * The poll that follows a non-empty locations list counts as having reached
     * Resideo even when every per-detector GET in it throws.
     */
    signalsInherit = false;
    /**
     * A locations list reached Resideo while a poll was already running.
     * That poll must not start the outage grace when it finishes empty.
     */
    signalsReachedDuringPoll = false;
    /** Keeps the last trusted state while Resideo briefly reports a detector unreachable. */
    deviceHold;
    constructor(log, config, api) {
        this.log = log;
        this.api = api;
        this.Service = api.hap.Service;
        this.Characteristic = api.hap.Characteristic;
        this.config = config;
        this.deviceHold = new device_hold_1.DeviceHold(this.offlineHoldMs, this.readingLimitMs);
        const { errors, warnings } = (0, utils_1.validateConfig)(config);
        for (const warning of warnings) {
            this.log.warn(warning);
        }
        if (errors.length > 0) {
            for (const error of errors) {
                this.log.error(error);
            }
            this.log.error('Invalid configuration; plugin will not start until it is corrected.');
            this.disabled = true;
            return;
        }
        if (this.config.options?.pagerdutySignals === true) {
            this.signals = (0, resideo_signals_1.createResideoSignals)({
                plugin: settings_1.PLUGIN_NAME,
                storagePath: this.api.user.storagePath(),
                log: this.log,
            });
            this.log.info(resideo_signals_1.PAGERDUTY_STARTUP_LOG);
            this.signals.start();
        }
        this.log.info(`Initializing ${this.config.name ?? settings_1.PLATFORM_NAME} platform`);
        // The collector is created before the client/token manager so their metric
        // hooks can feed it. It is cheap and purely in-memory; nothing is emitted
        // to the log unless options.diagnosticsInterval > 0.
        this.diagnostics = new collector_1.DiagnosticsCollector({ pluginVersion: PLUGIN_VERSION, config });
        this.tokenStore = new token_store_1.TokenStore({
            storageDir: readStorageDir(this.api),
            instanceName: config.name,
            consumerKey: config.credentials.consumerKey,
            sourceRefreshToken: config.credentials.refreshToken,
            logger: this.log,
        });
        const stored = this.tokenStore.load();
        this.tokenManager = new api_1.TokenManager({
            consumerKey: config.credentials.consumerKey,
            consumerSecret: config.credentials.consumerSecret,
            refreshToken: stored?.refreshToken ?? config.credentials.refreshToken,
            accessToken: stored?.accessToken || config.credentials.accessToken,
            logger: this.log,
            onRefreshToken: tokens => this.tokenStore?.save(tokens),
            onRefreshSuccess: () => {
                this.lastRefreshFailureAt = null;
                this.diagnostics?.tokenRefresh();
            },
            onRefreshFailure: () => {
                this.lastRefreshFailureAt = Date.now();
            },
        });
        this.client = new api_1.ResideoApiClient({
            tokenManager: this.tokenManager,
            apikey: config.credentials.consumerKey,
            logger: this.log,
            metrics: sample => this.diagnostics?.apiRequest(sample.durationMs, sample.ok),
            onRetry: () => this.diagnostics?.retry(),
            onCircuitOpen: () => this.diagnostics?.breakerTrip(),
        });
        this.api.on('didFinishLaunching', () => {
            void this.discoverDevices();
        });
        this.api.on('shutdown', () => {
            this.stopped = true;
            this.signals?.close();
            this.stopDiagnostics();
            if (this.pollTimer) {
                clearInterval(this.pollTimer);
                this.pollTimer = undefined;
            }
            if (this.discoveryTimer) {
                clearTimeout(this.discoveryTimer);
                this.discoveryTimer = undefined;
            }
        });
    }
    /**
     * Record a device state transition (leak/offline/battery/freeze) for the
     * diagnostics activity counter. Called by the accessory handlers. The collector
     * accumulates counters whenever the platform is active (regardless of
     * `diagnosticsInterval`); only emission to the log is gated on the interval, so
     * this is a no-op only when the platform was disabled by invalid config.
     */
    recordStateChange() {
        this.diagnostics?.stateChange();
    }
    /** Have Homebridge write an accessory's saved context to disk now. */
    saveAccessory(accessory) {
        this.api.updatePlatformAccessories([accessory]);
    }
    /** The error that makes the Home app show No Response for a value that is not known. */
    noResponse() {
        return new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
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
    get readingLimitMs() {
        const twoPollsMs = 2 * this.refreshRateMs + settings_1.MAX_API_RETRY_ATTEMPTS * settings_1.DEFAULT_REQUEST_TIMEOUT_MS;
        return Math.max(this.offlineHoldMs, settings_1.MIN_READING_LIMIT_MS, twoPollsMs);
    }
    /** Restore an accessory from the Homebridge cache. */
    configureAccessory(accessory) {
        (0, leak_sensor_1.refuseReadings)(this, accessory);
        if (typeof accessory.context !== 'object' || accessory.context === null) {
            // A damaged cache file. A throw here would stop Homebridge.
            accessory.context = {};
        }
        if (this.disabled) {
            this.log.debug(`Platform disabled by invalid config; cached accessory "${accessory.displayName}" will not be updated.`);
        }
        if (accessory.context.leak === undefined) {
            // No leak state was ever saved, so the last record decides, once. A later
            // record of an unreachable detector says dry even when this one says wet.
            // One that says neither is saved as `null`, which is not known.
            const waterPresent = accessory.context.device?.waterPresent;
            accessory.context.leak = typeof waterPresent === 'boolean' ? waterPresent : null;
        }
        this.accessories.push(accessory);
        this.restoreSignals(accessory);
        // The cache holds the last state this plugin showed, so a placeholder
        // record right after a restart can be held against it. After a longer gap
        // nobody knows what happened in between, so that state is not used.
        const { readAt } = accessory.context;
        const ageMs = typeof readAt === 'number' ? Date.now() - readAt : -1;
        if (ageMs >= 0 && ageMs < this.readingLimitMs) {
            this.deviceHold.seed(accessory.context.device, ageMs);
        }
    }
    /** Hand the saved state of an accessory to the PagerDuty signals. */
    restoreSignals(accessory) {
        this.signals?.restore(this.accessoryKey(accessory), savedLeakState(accessory), accessory.context.lowBattery === true);
    }
    get offlineHoldMs() {
        const configured = this.config.options?.offlineHoldMinutes;
        const minutes = typeof configured === 'number' && Number.isFinite(configured)
            ? configured
            : settings_1.DEFAULT_OFFLINE_HOLD_MIN;
        return Math.min(Math.max(minutes, 0), settings_1.MAX_OFFLINE_HOLD_MIN) * 60_000;
    }
    get refreshRateMs() {
        // Both ends of the range are hazards, and both collapse to a tight poll loop.
        // A non-finite refreshRate (a stray string, or Infinity) must never reach
        // setInterval, since Math.max(NaN, min) is NaN which setInterval coerces to 0;
        // and Node clamps any delay above 2^31-1 ms to 1 ms. So fall back to the
        // default for non-numbers, then clamp into the supported range.
        const configured = this.config.options?.refreshRate;
        const seconds = typeof configured === 'number' && Number.isFinite(configured)
            ? configured
            : settings_1.DEFAULT_REFRESH_RATE_SEC;
        return clampSeconds(seconds, settings_1.MIN_REFRESH_RATE_SEC, settings_1.MAX_REFRESH_RATE_SEC) * 1000;
    }
    async discoverDevices() {
        if (!this.client || this.stopped) {
            return;
        }
        // Only the time between two lists in a row that both count is time spent missing.
        const previousListAt = this.countedListAt;
        this.countedListAt = undefined;
        this.listAskedAt = performance.now();
        try {
            const locations = await this.client.getLocations();
            // The await above can span a shutdown; if so, stop before wiring anything
            // up (registering accessories or starting a poll timer that nothing clears).
            if (this.stopped) {
                return;
            }
            // After a few empty or partial retries, keep looking but stop spamming
            // per-attempt info/warn. A long Resideo outage would otherwise fill the
            // Homebridge log; we still emit an occasional status line so quiet ≠ gave up.
            const isQuiet = this.discoveryAttempt >= settings_1.EMPTY_DISCOVERY_QUIET_AFTER_ATTEMPTS;
            const noticeLevel = isQuiet ? 'debug' : 'warn';
            let unreadable = this.client.unreadableListEntries;
            const detectors = [];
            for (const location of locations) {
                for (const device of location.devices ?? []) {
                    if (!(0, utils_1.isWaterLeakDetector)(device)) {
                        continue;
                    }
                    // A detector with no deviceID cannot be mapped to a stable accessory:
                    // registering it would produce one that no later list can match. Skip it
                    // and say so rather than churning HomeKit.
                    if (!(0, utils_1.hasUsableDeviceId)(device)) {
                        unreadable++;
                        this.log[noticeLevel]('Skipping a leak detector that Resideo reported without a deviceID; '
                            + 'it cannot be mapped to a HomeKit accessory.');
                        continue;
                    }
                    detectors.push({ ...this.deviceHold.apply(device), locationId: location.locationID });
                }
            }
            const discoveredIds = new Set(detectors.map(d => d.device.deviceID));
            const quietEmptyRetry = detectors.length === 0 && isQuiet;
            if (quietEmptyRetry || (isQuiet && this.missingAccessories(discoveredIds).length > 0)) {
                this.log.debug(`Discovered ${detectors.length} water leak detector(s)`);
            }
            else {
                this.log.info(`Discovered ${detectors.length} water leak detector(s)`);
            }
            // An empty locations/devices payload during a Resideo outage looks like a
            // successful discovery of zero detectors. Never treat that as terminal:
            // pruning would wipe HomeKit when cache remains, and accepting 0 with an
            // empty cache (e.g. after a prior wipe) would sit idle until a manual
            // restart even after the cloud recovers. Keep/restore what we can and retry.
            // Empty responses also must not count toward stale-removal confirmation.
            if (detectors.length === 0) {
                // An empty list is not a detector body. It must not clear a page and
                // must not count as reaching Resideo. Cache restore below does not
                // observe; only a later GET body can.
                this.signals?.noteOutage();
                this.emptyDiscoveryActive = true;
                const cachedDetectorCount = this.countCachedDetectors();
                if (cachedDetectorCount > 0) {
                    const message = (`Discovery returned 0 detectors while ${cachedDetectorCount} cached `
                        + `accessor${cachedDetectorCount === 1 ? 'y' : 'ies'} remain; skipping stale `
                        + 'removal and retrying (empty cloud responses must not wipe HomeKit).');
                    if (quietEmptyRetry) {
                        this.log.debug(message);
                    }
                    else {
                        this.log.warn(message);
                    }
                    this.restoreHandlersFromCache();
                    if (this.handlers.size > 0) {
                        await this.runPollCycle(true);
                        this.startPolling();
                        this.startDiagnostics();
                    }
                }
                else {
                    const message = ('Discovery returned 0 detectors; retrying in case this is a transient empty cloud response.');
                    if (quietEmptyRetry) {
                        this.log.debug(message);
                    }
                    else {
                        this.log.warn(message);
                    }
                    this.startDiagnostics();
                }
                this.logEmptyDiscoveryStatus();
                this.scheduleDiscoveryRetry();
                return;
            }
            this.emptyDiscoveryActive = false;
            for (const { device, locationId, isOfflineHeld } of detectors) {
                this.registerDevice(device, locationId, isOfflineHeld ? 'held' : 'live');
            }
            const missing = this.missingAccessories(discoveredIds);
            this.answeredSinceList.clear();
            this.noteMissing(missing);
            // Never advance stale-removal confirmations or unregister on a list that
            // may hide a detector, or while unstable (degraded health, open breaker, or
            // empty-discovery mode).
            if (unreadable > 0) {
                this.log[noticeLevel](`Resideo's device list has ${unreadable} entr${unreadable === 1 ? 'y' : 'ies'} that cannot be read; `
                    + 'no detector is removed because of this list');
            }
            else if (this.canSafelyRemoveStaleDetectors()) {
                const now = performance.now();
                this.reconcileMissingDetectors(missing, now - (previousListAt ?? now));
                this.countedListAt = now;
            }
            else if (missing.length > 0) {
                this.log[noticeLevel]('Cloud list is missing cached detector(s) but the platform is unstable; '
                    + 'not removing accessories yet');
            }
            // After stale-removal, so a detector removed in this pass is already gone
            // and cannot block a clear.
            this.recordDiscoverySignals(detectors);
            // Partial / unresolved lists keep polling what we have and re-discover
            // until missing detectors are confirmed gone (or they reappear). That can
            // take a day, so the attempt count is kept and the backoff grows.
            if (this.pendingRemovals.size > 0) {
                // A detector that the list left out may still answer when asked directly.
                this.restoreHandlersFromCache();
                await this.runPollCycle(true);
                this.startPolling();
                this.startDiagnostics();
                this.scheduleDiscoveryRetry();
                return;
            }
            this.lastCloudDetectorCount = detectors.length;
            this.discoveryAttempt = 0;
            await this.runPollCycle();
            this.startPolling();
            this.startDiagnostics();
        }
        catch (err) {
            if (!this.stopped) {
                const failure = (0, resideo_signals_1.signalFailureFrom)(err);
                if (failure) {
                    this.signals?.noteAuth(failure);
                }
                else {
                    this.signals?.noteOutage();
                }
            }
            this.handleError('discoverDevices', err);
            if (this.isFatal(err)) {
                this.log.error('Discovery failed with a non-recoverable error; not retrying automatically.');
                return;
            }
            if (this.pendingRemovals.size > 0) {
                // Normal polls skip the detectors that an earlier list left out, and no list may come for hours.
                await this.runPollCycle(true);
            }
            this.scheduleDiscoveryRetry();
        }
    }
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
    isFatal(err) {
        return err instanceof errors_1.RefreshTokenInvalidError || err instanceof errors_1.ConfigurationError;
    }
    /**
     * Retry discovery with capped exponential backoff so a transient outage at
     * boot doesn't leave the plugin permanently inert until a manual restart.
     */
    scheduleDiscoveryRetry() {
        if (this.stopped) {
            return;
        }
        if (this.discoveryTimer) {
            clearTimeout(this.discoveryTimer);
        }
        this.discoveryAttempt++;
        // Same jittered exponential backoff as API/token retries so recovering
        // instances do not align on identical wait times.
        const wait = (0, utils_1.backoffMs)(this.discoveryAttempt, settings_1.INITIAL_DISCOVERY_RETRY_MS, settings_1.MAX_DISCOVERY_RETRY_MS);
        const message = `Retrying device discovery in ${Math.round(wait / 1000)}s (attempt ${this.discoveryAttempt})`;
        // Keep the first few retries visible during an outage; after that demote so a
        // long outage does not warn forever at the 5-minute cap.
        if (this.discoveryAttempt <= settings_1.EMPTY_DISCOVERY_QUIET_AFTER_ATTEMPTS) {
            this.log.warn(message);
        }
        else {
            this.log.debug(message);
        }
        this.discoveryTimer = setTimeout(() => {
            this.discoveryTimer = undefined;
            void this.discoverDevices();
        }, wait);
    }
    /**
     * When empty-discovery retries go quiet, say so once so the log does not imply
     * discovery stopped. Further empty attempts stay at debug until recovery.
     */
    logEmptyDiscoveryStatus() {
        if (this.discoveryAttempt !== settings_1.EMPTY_DISCOVERY_QUIET_AFTER_ATTEMPTS) {
            return;
        }
        const waitSec = Math.round(settings_1.MAX_DISCOVERY_RETRY_MS / 1000);
        this.log.info(`Retrying discovery every ${waitSec}s (next message upon recovery)`);
    }
    registerDevice(device, locationId, source = 'live') {
        const rawOptions = this.optionsForDevice(device.deviceID);
        // Drop out-of-range/non-numeric thresholds here so the device's own limit
        // (or the plugin default) is used, matching what validateConfig warns about.
        const options = {
            ...rawOptions,
            freezeThresholdCelsius: (0, utils_1.sanitizeFreezeThreshold)(rawOptions.freezeThresholdCelsius),
        };
        const defaultFreezeThreshold = (0, utils_1.sanitizeFreezeThreshold)(this.config.options?.freezeThresholdCelsius);
        const displayName = options.name || device.userDefinedDeviceName || 'Water Leak Detector';
        const uuid = this.api.hap.uuid.generate(`${settings_1.UUID_PREFIX}${device.deviceID}`);
        this.locationByDevice.set(device.deviceID, locationId);
        let accessory = this.accessories.find(a => a.UUID === uuid);
        const isRenamed = accessory !== undefined && accessory.displayName !== displayName;
        if (accessory) {
            const isRepaired = this.accessoryKey(accessory) !== device.deviceID;
            accessory.context.device = device;
            if (isRepaired) {
                // The saved record had no deviceID, so the state saved next to it went by the UUID until now.
                this.restoreSignals(accessory);
            }
            // Persist locationId so a later empty-discovery outage can keep polling
            // from cache instead of waiting for a full locations payload to return.
            accessory.context.locationId = locationId;
            // Keep the cached accessory's name in step with a changed config/device name.
            accessory.updateDisplayName(displayName);
            this.api.updatePlatformAccessories([accessory]);
        }
        else {
            accessory = new this.api.platformAccessory(displayName, uuid);
            accessory.context.device = device;
            accessory.context.locationId = locationId;
            this.api.registerPlatformAccessories(settings_1.PLUGIN_NAME, settings_1.PLATFORM_NAME, [accessory]);
            this.accessories.push(accessory);
            // No open page can be its own, so it must not keep one open if it is offline from the start.
            this.signals?.restore(device.deviceID, false);
            this.log.info(`Registered new water leak detector: ${displayName}`);
        }
        const existing = this.handlers.get(device.deviceID);
        if (existing && !isRenamed) {
            // A discovery retry. A new handler would forget which readings are current
            // and log no transition for what this record changes.
            existing.updateStatus(device, undefined, source);
        }
        else {
            this.handlers.set(device.deviceID, new leak_sensor_1.LeakSensorAccessory(this, accessory, options, defaultFreezeThreshold, source));
        }
        // One-line state summary at boot so the log shows each detector's condition,
        // not just the discovered count. Healthy devices read calmly; problems are
        // capitalized in the summary so they stand out (see describeDeviceState). Logged
        // once per device (the accessory establishes its baseline silently, so this is
        // the single startup state report) and never re-logged on a discovery retry.
        // A record from the cache is not the detector's condition, so it is not reported.
        if (source !== 'cached' && !this.bootSummaryLogged.has(device.deviceID)) {
            this.bootSummaryLogged.add(device.deviceID);
            const summary = `${displayName}: ${(0, utils_1.describeDeviceState)(device, options, defaultFreezeThreshold)}`;
            // A leak or active alarm at startup is an actionable condition, so surface it
            // at warn (matching the prior first-poll behavior); routine state stays info.
            if ((0, utils_1.isLeakDetected)(device) || (0, utils_1.hasActiveAlarms)(device)) {
                this.log.warn(summary);
            }
            else {
                this.log.info(summary);
            }
        }
    }
    /** Count cached accessories that look like real detectors (have a deviceID). */
    countCachedDetectors() {
        return this.cachedDetectorIds().length;
    }
    /** Device IDs present on currently cached accessories. */
    cachedDetectorIds() {
        const ids = [];
        for (const accessory of this.accessories) {
            const id = accessory.context.device?.deviceID;
            if (id !== undefined && id !== '') {
                ids.push(id);
            }
        }
        return ids;
    }
    /**
     * Cached accessories that neither a list of these detectors nor their own
     * endpoint accounts for. One with no saved deviceID counts as missing: a list
     * that includes its detector repairs it, because {@link registerDevice} finds
     * it by UUID.
     */
    missingAccessories(discoveredIds) {
        return this.accessories.filter((accessory) => {
            const key = this.accessoryKey(accessory);
            return !discoveredIds.has(key) && !this.answeredSinceList.has(key);
        });
    }
    /** The deviceID of an accessory's detector, or its UUID when the saved record has none. */
    accessoryKey(accessory) {
        return accessory.context.device?.deviceID || accessory.UUID;
    }
    /** Record which accessories are missing now, and start over for every one that is not. */
    noteMissing(missing) {
        const missingKeys = new Set(missing.map(accessory => this.accessoryKey(accessory)));
        for (const key of this.pendingRemovals.keys()) {
            if (!missingKeys.has(key)) {
                this.pendingRemovals.delete(key);
            }
        }
        for (const key of missingKeys) {
            this.pendingRemovals.set(key, this.pendingRemovals.get(key) ?? 0);
        }
        for (const accessory of this.accessories) {
            if (accessory.context.missingMs !== undefined && !missing.includes(accessory)) {
                delete accessory.context.missingMs;
                this.saveAccessory(accessory);
            }
        }
    }
    /**
     * Re-wire handlers from Homebridge cache for the accessories that a list left
     * out, when they still carry a device + locationId from a prior successful pass.
     */
    restoreHandlersFromCache() {
        for (const accessory of this.accessories) {
            const device = accessory.context.device;
            const locationId = accessory.context.locationId;
            if (!device?.deviceID || typeof locationId !== 'number' || Number.isNaN(locationId)) {
                continue;
            }
            if (this.handlers.has(device.deviceID)) {
                continue;
            }
            this.registerDevice(device, locationId, 'cached');
        }
    }
    /**
     * Stale removal is allowed only when the platform looks stable: circuit breaker
     * closed, not in empty-discovery retry, and diagnostics health is not degraded
     * (token issues / polling stalled / empty discovery). The API error rate does
     * not count: a detector that is gone fails every request, and its own errors
     * must not keep it.
     */
    canSafelyRemoveStaleDetectors() {
        if (this.emptyDiscoveryActive) {
            return false;
        }
        const breakerState = this.client?.getStatus().circuitBreaker.state ?? 'CLOSED';
        if (breakerState !== 'CLOSED') {
            return false;
        }
        if (this.diagnostics) {
            const { reasons } = this.diagnostics.rollup(this.buildDiagnosticsReaders());
            if (reasons.some(reason => reason !== 'apiErrorRateHigh')) {
                return false;
            }
        }
        return true;
    }
    /**
     * Track detectors missing from a non-empty discovery and only unregister after
     * {@link STALE_REMOVAL_CONFIRMATIONS} omissions in this run and
     * {@link STALE_REMOVAL_MIN_MS} spent missing in all. A partial cloud list must
     * not wipe accessories, even when Resideo repeats it for hours. `elapsedMs` is
     * the time since the previous list, or 0 when that one does not count. Caller
     * must ensure {@link canSafelyRemoveStaleDetectors} is true.
     */
    reconcileMissingDetectors(missing, elapsedMs) {
        const confirmed = [];
        for (const accessory of missing) {
            const key = this.accessoryKey(accessory);
            const count = (this.pendingRemovals.get(key) ?? 0) + 1;
            this.pendingRemovals.set(key, count);
            const saved = savedMissingMs(accessory);
            const missingMs = saved === undefined ? 0 : Math.min(saved + elapsedMs, settings_1.STALE_REMOVAL_MIN_MS);
            accessory.context.missingMs = missingMs;
            if (count >= settings_1.STALE_REMOVAL_CONFIRMATIONS && missingMs >= settings_1.STALE_REMOVAL_MIN_MS) {
                confirmed.push(accessory);
                continue;
            }
            const message = `Detector ${accessory.displayName} missing from cloud; not removing yet`;
            if (count === 1) {
                this.log.warn(`${message} (it is removed after ${settings_1.STALE_REMOVAL_MIN_MS / 3_600_000} hours missing)`);
            }
            else {
                this.log.debug(message);
            }
        }
        // Re-check immediately before unregister in case health flipped mid-loop.
        if (confirmed.length > 0 && this.canSafelyRemoveStaleDetectors()) {
            this.unregisterAccessories(confirmed);
        }
        else if (confirmed.length > 0) {
            // The counts stay, so the next stable list removes them.
            this.log.warn(`Deferring removal of ${confirmed.length} detector(s); platform became unstable`);
        }
    }
    unregisterAccessories(stale) {
        if (stale.length === 0) {
            return;
        }
        this.api.unregisterPlatformAccessories(settings_1.PLUGIN_NAME, settings_1.PLATFORM_NAME, stale);
        for (const accessory of stale) {
            this.pendingRemovals.delete(this.accessoryKey(accessory));
            const index = this.accessories.indexOf(accessory);
            if (index !== -1) {
                this.accessories.splice(index, 1);
            }
            const cachedId = accessory.context.device?.deviceID;
            // A corrupt entry has lost its deviceID, so fall back to a UUID reverse
            // lookup: leaving the handler/location entries behind would keep polling a
            // detector that no longer exists in HomeKit and skew the device gauges.
            const deviceID = cachedId || this.trackedDeviceIdForUuid(accessory.UUID);
            if (deviceID) {
                this.handlers.delete(deviceID);
                this.locationByDevice.delete(deviceID);
                this.deviceHold.release(deviceID);
                // Forget the boot-summary marker so a detector that later returns to the
                // account is reported again rather than being silently re-added.
                this.bootSummaryLogged.delete(deviceID);
            }
            if (cachedId) {
                // A corrupt cache entry has no deviceID and must not recompute signals.
                this.signals?.release(cachedId, this.publishedDetectorIds());
                this.log.info(`Removed stale water leak detector: ${accessory.displayName}`);
            }
            else {
                this.log.warn(`Removed cached accessory without a deviceID: ${accessory.displayName}`);
            }
        }
    }
    /** Tracked device ID whose generated accessory UUID matches `uuid`, if any. */
    trackedDeviceIdForUuid(uuid) {
        for (const deviceID of this.handlers.keys()) {
            if (this.api.hap.uuid.generate(`${settings_1.UUID_PREFIX}${deviceID}`) === uuid) {
                return deviceID;
            }
        }
        return undefined;
    }
    optionsForDevice(deviceID) {
        // Hand-edited JSON can hold anything here, and one bad entry must not stop
        // every detector from being discovered.
        const devices = this.config.options?.devices;
        const entries = Array.isArray(devices) ? devices : [];
        return entries.find(entry => entry?.deviceID === deviceID) ?? { deviceID };
    }
    startPolling() {
        if (this.stopped) {
            return;
        }
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
        }
        this.pollTimer = setInterval(() => {
            void this.runPollCycle();
        }, this.refreshRateMs);
    }
    /**
     * Run one poll cycle, skipping if a previous cycle is still in flight.
     *
     * `includeMissing` also asks for the detectors that the list left out. Only the
     * cycle after a discovery attempt does that: one that is gone fails every time,
     * and failures at every tick could open the circuit breaker for the others.
     */
    async runPollCycle(includeMissing = false) {
        if (this.stopped) {
            return;
        }
        if (this.isPolling) {
            this.log.debug('Skipping poll tick; previous cycle still running');
            return;
        }
        const inherit = this.signalsInherit;
        this.signalsInherit = false;
        this.signals?.beginPoll();
        this.isPolling = true;
        const cycleStart = Date.now();
        try {
            const result = await this.pollAll(includeMissing);
            this.diagnostics?.pollCycle(result.ok, result.failed, Date.now() - cycleStart);
            if (!this.stopped) {
                this.finishSignalCycle(result, inherit);
            }
        }
        finally {
            this.isPolling = false;
        }
    }
    /**
     * Poll every device with bounded concurrency so cycle time stays bounded.
     * Returns per-cycle success/failure counts for diagnostics.
     */
    async pollAll(includeMissing) {
        if (!this.client) {
            return { ok: 0, failed: 0, sawBody: false };
        }
        // Snapshot the device IDs that currently have a known location. Each worker
        // re-checks per device below, since pruning/discovery can mutate the maps
        // while a cycle is in flight.
        const deviceIds = [...this.handlers.keys()].filter(id => this.locationByDevice.has(id) && (includeMissing || !this.pendingRemovals.has(id)));
        const workerCount = Math.min(settings_1.POLL_DEVICE_CONCURRENCY, deviceIds.length);
        if (workerCount === 0) {
            return { ok: 0, failed: 0, sawBody: false };
        }
        let nextIndex = 0;
        let ok = 0;
        let failed = 0;
        let sawBody = false;
        const refusals = [];
        const worker = async () => {
            while (nextIndex < deviceIds.length) {
                if (this.stopped) {
                    return;
                }
                const deviceID = deviceIds[nextIndex++];
                const locationId = this.locationByDevice.get(deviceID);
                const handler = this.handlers.get(deviceID);
                if (locationId === undefined || !handler || !this.client) {
                    continue;
                }
                // End-to-end poll latency for the per-check-in report. This wraps the
                // whole call, so it includes any client retries/backoff — it is not the
                // single successful-attempt latency that feeds the diagnostics p50/p95.
                const startedAt = Date.now();
                try {
                    const body = await this.client.getWaterLeakDetector(deviceID, locationId);
                    if (this.stopped) {
                        return;
                    }
                    // It answers, so it is not gone, whatever the list says.
                    this.answeredSinceList.add(deviceID);
                    this.pendingRemovals.delete(deviceID);
                    const { device, isOfflineHeld } = this.deviceHold.apply(body);
                    handler.updateStatus(device, Date.now() - startedAt, isOfflineHeld ? 'held' : 'live');
                    this.signals?.observe(device, isOfflineHeld);
                    sawBody = true;
                    ok++;
                }
                catch (err) {
                    if (!(err instanceof errors_1.CircuitBreakerError) && this.handlers.get(deviceID) === handler) {
                        // Only the first request of a poll can close an open breaker. One that
                        // failed goes last, or it could keep every other detector from being asked.
                        this.handlers.delete(deviceID);
                        this.handlers.set(deviceID, handler);
                    }
                    if (this.pendingRemovals.has(deviceID)) {
                        // The list left it out, so a refusal is about this detector. It says
                        // nothing about the sign-in or about how well Resideo is working.
                        this.log.debug(`No answer for ${handler.displayName}, which is missing from cloud: ${(0, utils_1.sanitizeError)(err)}`);
                        continue;
                    }
                    // Preserve HomeKit state on API failure. Every miss stays at debug
                    // here; circuit-breaker transitions are the operator-visible outage
                    // signal, and a refusal is judged when the cycle ends. A thrown read
                    // leaves that detector's last signal contribution in place.
                    failed++;
                    this.log.debug(`Polling skipped for ${handler.displayName}: ${(0, utils_1.sanitizeError)(err)}`);
                    const failure = (0, resideo_signals_1.signalFailureFrom)(err);
                    if (failure || (err instanceof errors_1.ApiResponseError && err.httpStatus === 404)) {
                        refusals.push({ deviceID, failure, err });
                    }
                }
            }
        };
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        return { ok, failed, sawBody, auth: this.judgeRefusals(refusals, ok > 0) };
    }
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
    judgeRefusals(refusals, isSignInAccepted) {
        let auth;
        let needsList = false;
        for (const { deviceID, failure, err } of refusals) {
            if (isSignInAccepted && this.answeredSinceList.delete(deviceID)) {
                needsList = true;
            }
            else if (failure && !auth) {
                auth = failure;
                this.signals?.noteAuth(failure);
                this.handleError('poll', err);
            }
        }
        const isListOld = performance.now() - this.listAskedAt >= settings_1.REFUSED_LIST_INTERVAL_MS;
        if (needsList || (refusals.length > 0 && isSignInAccepted && isListOld)) {
            this.discoveryAttempt = 0;
            this.scheduleDiscoveryRetry();
        }
        return auth;
    }
    /**
     * Record the detectors a non-empty locations list just returned.
     *
     * Auth stays as it was. The poll that follows this list clears it only
     * when that poll does not itself see a stopped sign-in. A list that arrives
     * while a poll is running can raise, and cannot replace a true reading or
     * settle a clear over that poll.
     */
    recordDiscoverySignals(detectors) {
        if (!this.signals) {
            return;
        }
        if (this.isPolling) {
            for (const { device, isOfflineHeld } of detectors) {
                this.signals.raiseOnly(device, isOfflineHeld);
            }
            this.signals.noteCloudReached();
            this.signalsReachedDuringPoll = true;
            return;
        }
        this.signals.beginPoll();
        for (const { device, isOfflineHeld } of detectors) {
            this.signals.observe(device, isOfflineHeld);
        }
        this.signals.settle(this.publishedDetectorIds());
        this.signals.noteCloudReached();
        this.signalsInherit = true;
    }
    /** Recompute house signals from this poll, then record whether Resideo answered. */
    finishSignalCycle(result, inherit) {
        if (!this.signals) {
            return;
        }
        this.signals.settle(this.publishedDetectorIds());
        const reachedDuringPoll = this.signalsReachedDuringPoll;
        this.signalsReachedDuringPoll = false;
        if (result.auth) {
            return;
        }
        if (result.sawBody || inherit || reachedDuringPoll) {
            this.signals.noteReached();
            return;
        }
        this.signals.noteOutage();
    }
    /**
     * Accessories that decide whether a page can clear.
     *
     * One that waits for removal may never be read again, so it counts only while
     * an open leak page can be its own: when it was last known wet, or when its leak
     * state is not known and no leak began in this run. A leak that nobody has seen
     * end then keeps its page until the accessory is removed.
     */
    publishedDetectorIds() {
        return this.accessories
            .filter(accessory => !this.pendingRemovals.has(this.accessoryKey(accessory))
            || (savedLeakState(accessory) ?? this.signals?.hasLeakBegun === false))
            .map(accessory => this.accessoryKey(accessory));
    }
    handleError(context, err) {
        if (err instanceof errors_1.RefreshTokenInvalidError) {
            this.log.error(`[${context}] Refresh token invalid. Re-link your account in the plugin settings.`);
            return;
        }
        if (err instanceof errors_1.ConfigurationError) {
            this.log.error(`[${context}] ${err.message}`);
            return;
        }
        if (err instanceof errors_1.ForbiddenError) {
            this.log.error(`[${context}] Resideo refused access (HTTP 403). Confirm this developer app is authorized `
                + 'for the account and that the linked user can still access the detectors.');
            return;
        }
        if (err instanceof errors_1.AuthenticationError) {
            this.log.error(`[${context}] Authentication failed. Re-link your account in the plugin settings, or verify `
                + 'the Consumer Key and Secret.');
            return;
        }
        this.log.error(`[${context}] ${(0, utils_1.sanitizeError)(err)}`);
    }
    /** Diagnostics heartbeat interval in milliseconds (0 when disabled). */
    diagnosticsIntervalMs() {
        const seconds = this.config.options?.diagnosticsInterval;
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
            return 0;
        }
        return clampSeconds(seconds, settings_1.MIN_DIAGNOSTICS_INTERVAL_SEC, settings_1.MAX_DIAGNOSTICS_INTERVAL_SEC) * 1000;
    }
    /** Effective polling cadence in seconds (mirrors refreshRateMs clamping). */
    pollingCadenceSeconds() {
        return Math.round(this.refreshRateMs / 1000);
    }
    /**
     * Start the diagnostics subsystem: emit the boot snapshot and schedule the
     * heartbeat. No-op unless options.diagnosticsInterval > 0. Diagnostics must
     * never be able to crash the host, so emission is wrapped defensively.
     */
    startDiagnostics() {
        const interval = this.diagnosticsIntervalMs();
        if (interval <= 0 || this.stopped || this.diagnosticsTimer || !this.diagnostics) {
            return;
        }
        try {
            const startReport = this.diagnostics.snapshot('diagnostics.start', this.buildDiagnosticsReaders());
            this.lastDiagnosticsHealth = startReport.lifecycle.health;
            this.emitDiagnostic('info', startReport);
        }
        catch (err) {
            this.log.debug(`Failed to emit diagnostics start snapshot: ${(0, utils_1.sanitizeError)(err)}`);
        }
        this.diagnosticsTimer = setInterval(() => this.diagnosticsHeartbeat(), interval);
    }
    /** Emit the cumulative stop snapshot and tear down the heartbeat timer. */
    stopDiagnostics() {
        if (!this.diagnosticsTimer) {
            return;
        }
        try {
            this.emitDiagnostic('info', this.diagnostics.snapshot('diagnostics.stop', this.buildDiagnosticsReaders()));
        }
        catch (err) {
            this.log.debug(`Failed to emit diagnostics stop snapshot: ${(0, utils_1.sanitizeError)(err)}`);
        }
        clearInterval(this.diagnosticsTimer);
        this.diagnosticsTimer = undefined;
    }
    /**
     * Emit a single heartbeat (per-interval deltas) and log health transitions.
     * Wrapped so a reader failure can never escape the timer and crash Homebridge.
     */
    diagnosticsHeartbeat() {
        if (!this.diagnostics) {
            return;
        }
        try {
            const report = this.diagnostics.buildHeartbeat(this.buildDiagnosticsReaders());
            this.emitDiagnostic('info', report);
            const health = report.lifecycle.health;
            if (this.lastDiagnosticsHealth !== null && health !== this.lastDiagnosticsHealth) {
                const isDegraded = health === 'degraded';
                this.emitDiagnostic(isDegraded ? 'warn' : 'info', {
                    ...report,
                    msg: isDegraded ? 'health.degraded' : 'health.recovered',
                }, { concise: true });
            }
            this.lastDiagnosticsHealth = health;
        }
        catch (err) {
            this.log.debug(`Diagnostics heartbeat failed: ${(0, utils_1.sanitizeError)(err)}`);
        }
    }
    /**
     * Build the synchronous, in-memory readers the collector uses. Never performs
     * network I/O.
     */
    buildDiagnosticsReaders() {
        return {
            clientStatus: () => this.client?.getStatus() ?? { circuitBreaker: { state: 'CLOSED' } },
            devices: () => this.collectDeviceGauges(),
            tokenExpiresInSec: () => this.tokenManager?.getStatus().expiresInSec ?? null,
            tokenLastRefreshAt: () => this.tokenManager?.getStatus().lastRefreshAt ?? null,
            tokenRefreshFailureActive: () => this.isTokenRefreshFailureActive(),
            emptyDiscoveryActive: () => this.emptyDiscoveryActive,
            pollingCadenceSec: () => this.pollingCadenceSeconds(),
            restState: () => (0, format_1.resolveRestTransportState)({
                stopped: this.stopped,
                authFailed: this.isTokenRefreshFailureActive(),
                pollingArmed: this.pollTimer !== undefined,
            }),
        };
    }
    /** True while a recent token-refresh failure is still in its cooldown window. */
    isTokenRefreshFailureActive() {
        return this.lastRefreshFailureAt !== null
            && Date.now() - this.lastRefreshFailureAt < settings_1.TOKEN_REFRESH_FAILURE_COOLDOWN_MS;
    }
    /**
     * Compute absolute device gauges from the latest polled state stored on each
     * accessory's context. Reachability and active conditions are the meaningful
     * signals for these read-only sensors.
     */
    collectDeviceGauges() {
        let online = 0;
        let leak = 0;
        let lowBattery = 0;
        for (const accessory of this.accessories) {
            const device = accessory.context.device;
            if (!device) {
                continue;
            }
            if ((0, utils_1.isDeviceActive)(device)) {
                online++;
            }
            if ((0, utils_1.isLeakDetected)(device)) {
                leak++;
            }
            if (device.batteryRemaining !== undefined && (0, utils_1.isLowBattery)(device.batteryRemaining)) {
                lowBattery++;
            }
        }
        return { cloud: this.lastCloudDetectorCount, total: this.handlers.size, online, leak, lowBattery };
    }
    /**
     * Emit a diagnostics report as a human-readable line, plus a structured JSON
     * line when options.structuredLogs is enabled. The report is already redacted.
     */
    emitDiagnostic(level, report, options = {}) {
        // A transition logs a concise state-only human line, since the heartbeat that
        // detected it already emitted the full metrics body; everything else logs the
        // full summary line.
        this.log[level](options.concise ? (0, format_1.formatHealthTransitionLine)(report) : (0, format_1.formatDiagnosticLine)(report));
        if (this.config.options?.structuredLogs) {
            // Emit the report as-is: `msg` plus the nested groups (lifecycle, devices,
            // polling, token, api, activity, and the config echo on snapshots). The
            // report is already redacted, so this never carries credentials.
            this.log[level](JSON.stringify(report));
        }
    }
}
exports.default = ResideoPlatform;
//# sourceMappingURL=platform.js.map