# Changelog

All notable changes to this project are documented in this file. This file is maintained automatically by [release-please](https://github.com/googleapis/release-please) based on [Conventional Commits](https://www.conventionalcommits.org).

## [2.1.8](https://github.com/tbaur/homebridge-myresideo/compare/v2.1.7...v2.1.8) (2026-12-29)


### Documentation

* show the Certified by Homebridge badge ([#157](https://github.com/tbaur/homebridge-myresideo/issues/157)) ([c78b698](https://github.com/tbaur/homebridge-myresideo/commit/c78b6986b95f5d4c8d8ebab68f761782449d1f4e))

## [2.1.7](https://github.com/tbaur/homebridge-myresideo/compare/v2.1.6...v2.1.7) (2026-12-29)


### Bug Fixes

* do not page a refused sign-in for a detector that left the account ([78e1ccb](https://github.com/tbaur/homebridge-myresideo/commit/78e1ccbb838ccff49c2865a2ab385a25381c22e2))
* do not show an old no-leak state after an outage or restart ([#154](https://github.com/tbaur/homebridge-myresideo/issues/154)) ([78e1ccb](https://github.com/tbaur/homebridge-myresideo/commit/78e1ccbb838ccff49c2865a2ab385a25381c22e2))
* do not show an old reading as current after the host was asleep ([78e1ccb](https://github.com/tbaur/homebridge-myresideo/commit/78e1ccbb838ccff49c2865a2ab385a25381c22e2))
* keep polling when the clock is set back during a Resideo outage ([78e1ccb](https://github.com/tbaur/homebridge-myresideo/commit/78e1ccbb838ccff49c2865a2ab385a25381c22e2))
* keep reading the other detectors when one always fails ([78e1ccb](https://github.com/tbaur/homebridge-myresideo/commit/78e1ccbb838ccff49c2865a2ab385a25381c22e2))
* keep showing a leak that an unreachable detector still reports ([78e1ccb](https://github.com/tbaur/homebridge-myresideo/commit/78e1ccbb838ccff49c2865a2ab385a25381c22e2))
* keep the cloud-offline page open when Homebridge restarts ([78e1ccb](https://github.com/tbaur/homebridge-myresideo/commit/78e1ccbb838ccff49c2865a2ab385a25381c22e2))
* let a page clear when the saved record of a detector is damaged ([78e1ccb](https://github.com/tbaur/homebridge-myresideo/commit/78e1ccbb838ccff49c2865a2ab385a25381c22e2))
* remove a detector that left the account without a restart ([78e1ccb](https://github.com/tbaur/homebridge-myresideo/commit/78e1ccbb838ccff49c2865a2ab385a25381c22e2))

## [2.1.6](https://github.com/tbaur/homebridge-myresideo/compare/v2.1.5...v2.1.6) (2026-12-29)


### Bug Fixes

* discover detectors when the config or the device list has a bad entry ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* keep a detector's accessory through a long partial device list ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* keep location and device IDs out of the log ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* keep retrying at startup when Resideo refuses a request that can pass ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* keep showing a leak that an unreachable detector reported ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* keep the account linked after the platform is renamed ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* keep the leak page open until a reachable detector reports dry ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* keep the low-battery page open when the battery dies ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* keep the offline page open when Homebridge restarts ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* report a leak on a detector that Resideo's list leaves out ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))
* show No Response when a detector's state is not known ([#151](https://github.com/tbaur/homebridge-myresideo/issues/151)) ([65efc10](https://github.com/tbaur/homebridge-myresideo/commit/65efc10cfa064315d4c60de148e82cdebd6b5a2c))

## [2.1.5](https://github.com/tbaur/homebridge-myresideo/compare/v2.1.4...v2.1.5) (2026-12-29)


### Bug Fixes

* declare HomeKit (HAP) support in the package keywords ([933b0cd](https://github.com/tbaur/homebridge-myresideo/commit/933b0cdd1602cf12f86c7157f4b1753144179d0f))
* send a renamed detector's new name to HomeKit ([#148](https://github.com/tbaur/homebridge-myresideo/issues/148)) ([933b0cd](https://github.com/tbaur/homebridge-myresideo/commit/933b0cdd1602cf12f86c7157f4b1753144179d0f))

## [2.1.4](https://github.com/tbaur/homebridge-myresideo/compare/v2.1.3...v2.1.4) (2026-12-20)


### Bug Fixes

* stop a slow or dropped connection from freezing leak updates ([62982d8](https://github.com/tbaur/homebridge-myresideo/commit/62982d84eec276f713bfe1ccc357942aa8bb29dc))

## [2.1.3](https://github.com/tbaur/homebridge-myresideo/compare/v2.1.2...v2.1.3) (2026-12-20)


### Bug Fixes

* keep lint and test tools away from the published package ([5930b07](https://github.com/tbaur/homebridge-myresideo/commit/5930b0794a026056583eee87acc6f478aeb7fc5b))

## [2.1.2](https://github.com/tbaur/homebridge-myresideo/compare/v2.1.1...v2.1.2) (2026-12-06)


### Bug Fixes

* retry PagerDuty signal writes that fail ([#132](https://github.com/tbaur/homebridge-myresideo/issues/132)) ([b21f774](https://github.com/tbaur/homebridge-myresideo/commit/b21f7746bf5a0f99a81eae11d8027944490b658a))

## [2.1.1](https://github.com/tbaur/homebridge-myresideo/compare/v2.1.0...v2.1.1) (2026-10-31)


### Bug Fixes

* hold brief offline reports and page cloud-wide drops once ([#121](https://github.com/tbaur/homebridge-myresideo/issues/121)) ([6be9da2](https://github.com/tbaur/homebridge-myresideo/commit/6be9da271da317a83bae05d5d064485d7e523972))

## [2.1.0](https://github.com/tbaur/homebridge-myresideo/compare/v2.0.2...v2.1.0) (2026-10-25)


### Features

* page leak, offline, battery, sign-in, and outage through PagerDuty ([360b14a](https://github.com/tbaur/homebridge-myresideo/commit/360b14a1073e2ca1a69747c01514154919b96c5c))

## [2.0.2](https://github.com/tbaur/homebridge-myresideo/compare/v2.0.1...v2.0.2) (2026-09-13)


### Bug Fixes

* default diagnostics interval to off in the settings schema ([#97](https://github.com/tbaur/homebridge-myresideo/issues/97)) ([0b43390](https://github.com/tbaur/homebridge-myresideo/commit/0b433903291262aa9f40fc82b8b1dc626a478b88))

## [2.0.1](https://github.com/tbaur/homebridge-myresideo/compare/v2.0.0...v2.0.1) (2026-09-13)


### Bug Fixes

* persist rotated tokens outside config.json ([#95](https://github.com/tbaur/homebridge-myresideo/issues/95)) ([990c7d3](https://github.com/tbaur/homebridge-myresideo/commit/990c7d35e6715e18144118c8dc352eb2213006e1))

## [2.0.0](https://github.com/tbaur/homebridge-myresideo/compare/v1.4.7...v2.0.0) (2026-09-05)


### ⚠ BREAKING CHANGES

* requires Homebridge 2.0 or newer and Node 22, 24 or 26. Homebridge 1.x and Node 20 are no longer supported.

### Bug Fixes

* stop token rotation widening config.json permissions ([#88](https://github.com/tbaur/homebridge-myresideo/issues/88)) ([c38621a](https://github.com/tbaur/homebridge-myresideo/commit/c38621ab5a253fd340d452692bf225b1191f57b5))

## [1.4.7](https://github.com/tbaur/homebridge-myresideo/compare/v1.4.6...v1.4.7) (2026-08-03)


### Bug Fixes

* align health diagnostics with sibling REST transport state ([#78](https://github.com/tbaur/homebridge-myresideo/issues/78)) ([a485226](https://github.com/tbaur/homebridge-myresideo/commit/a485226ce7cd2ee4ba3786fdb7df81d2a72e8e12))

## [1.4.6](https://github.com/tbaur/homebridge-myresideo/compare/v1.4.5...v1.4.6) (2026-08-01)


### Bug Fixes

* replace interval sliders with number fields ([#76](https://github.com/tbaur/homebridge-myresideo/issues/76)) ([46a39d1](https://github.com/tbaur/homebridge-myresideo/commit/46a39d1628c7ea1b0d5ba70e4b8910a0aa7af85d))

## [1.4.5](https://github.com/tbaur/homebridge-myresideo/compare/v1.4.4...v1.4.5) (2026-07-29)


### Bug Fixes

* harden detector polling and quiet diagnostics logs ([#73](https://github.com/tbaur/homebridge-myresideo/issues/73)) ([c109b91](https://github.com/tbaur/homebridge-myresideo/commit/c109b912f9de47db80083db7443a4da081f38f8b))

## [1.4.4](https://github.com/tbaur/homebridge-myresideo/compare/v1.4.3...v1.4.4) (2026-07-26)


### Bug Fixes

* block stale detector removal while the platform is unstable ([#70](https://github.com/tbaur/homebridge-myresideo/issues/70)) ([40c5fcf](https://github.com/tbaur/homebridge-myresideo/commit/40c5fcf26f826be5eb047ee17d36773f08b34279))

## [1.4.3](https://github.com/tbaur/homebridge-myresideo/compare/v1.4.2...v1.4.3) (2026-07-26)


### Bug Fixes

* harden discovery prune, quiet empty retries, degrade diagnostics ([#68](https://github.com/tbaur/homebridge-myresideo/issues/68)) ([0eb2438](https://github.com/tbaur/homebridge-myresideo/commit/0eb2438b7eb11964f81ef6a508d4b573141f8425))

## [1.4.2](https://github.com/tbaur/homebridge-myresideo/compare/v1.4.1...v1.4.2) (2026-07-26)


### Bug Fixes

* keep retrying discovery after an empty device list ([#66](https://github.com/tbaur/homebridge-myresideo/issues/66)) ([f72eee4](https://github.com/tbaur/homebridge-myresideo/commit/f72eee4fb01cbacce3e54ff8bc93688f20790c61))

## [1.4.1](https://github.com/tbaur/homebridge-myresideo/compare/v1.4.0...v1.4.1) (2026-07-26)


### Bug Fixes

* keep cached detectors when discovery returns empty ([#64](https://github.com/tbaur/homebridge-myresideo/issues/64)) ([d132178](https://github.com/tbaur/homebridge-myresideo/commit/d13217893bc576802cd2bca2edb43d1950c44e5c))

## [1.4.0](https://github.com/tbaur/homebridge-myresideo/compare/v1.3.0...v1.4.0) (2026-07-26)


### Features

* add circuit breaker, OAuth state, and resilient API outage handling ([#61](https://github.com/tbaur/homebridge-myresideo/issues/61)) ([ffd97f9](https://github.com/tbaur/homebridge-myresideo/commit/ffd97f9834cede99977d03309e5871021a514167))


### Bug Fixes

* keep OAuth state on the UI server, not sessionStorage ([#63](https://github.com/tbaur/homebridge-myresideo/issues/63)) ([d843621](https://github.com/tbaur/homebridge-myresideo/commit/d843621e2a71601676aa6a544226b110779a13b2))

## [1.3.0](https://github.com/tbaur/homebridge-myresideo/compare/v1.2.0...v1.3.0) (2026-07-02)


### Features

* per-check-in device reporting and leaner health diagnostics ([#44](https://github.com/tbaur/homebridge-myresideo/issues/44)) ([7d04e51](https://github.com/tbaur/homebridge-myresideo/commit/7d04e5120623abe70b35df65bf638510f413622a))

## [1.2.0](https://github.com/tbaur/homebridge-myresideo/compare/v1.1.0...v1.2.0) (2026-06-29)


### Features

* log per-detector state summary at startup ([#42](https://github.com/tbaur/homebridge-myresideo/issues/42)) ([86a2559](https://github.com/tbaur/homebridge-myresideo/commit/86a255915da85bcb094617bc92523668064d373d))

## [1.1.0](https://github.com/tbaur/homebridge-myresideo/compare/v1.0.1...v1.1.0) (2026-06-29)


### Features

* add opt-in health diagnostics reporting ([#40](https://github.com/tbaur/homebridge-myresideo/issues/40)) ([45c469d](https://github.com/tbaur/homebridge-myresideo/commit/45c469d6b76e8ec205532c0f8a042d18985335b1))

## [1.0.1](https://github.com/tbaur/homebridge-myresideo/compare/v1.0.0...v1.0.1) (2026-06-29)


### Bug Fixes

* remove orphaned optional sensor services from cached accessories ([#38](https://github.com/tbaur/homebridge-myresideo/issues/38)) ([3ca62e3](https://github.com/tbaur/homebridge-myresideo/commit/3ca62e3dea3d62587c384c34f284b689eab7d4cf))

## 1.0.0 (2026-06-29)

Initial stable release. Monitors Resideo / Honeywell Home WiFi Water Leak & Freeze Detectors in Apple HomeKit through Homebridge.

### Features

* Automatic discovery of water leak detectors across all account locations, with removal of detectors that leave the account
* HomeKit leak detection, temperature and humidity sensors (each hideable), and battery level / low-battery status
* Optional freeze contact sensor that trips at or below a configurable temperature threshold
* Offline detectors and active device alarms surfaced as HomeKit faults on the leak sensor
* Guided OAuth2 account linking from the Homebridge UI, with proactive token refresh, refresh-token rotation, and single-flight refresh
* Resilient networking with exponential-backoff retry for transient failures and self-healing startup discovery
* Per-device configuration overrides validated at startup, with secret-safe logging
