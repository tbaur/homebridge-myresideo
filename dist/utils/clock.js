"use strict";
/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview The clock that says how old a reading is.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.elapsedMs = elapsedMs;
const node_os_1 = require("node:os");
/**
 * Milliseconds since the host started. A wall clock that is set does not change
 * it, and it counts the time that the host was asleep. `performance.now()` does
 * not count that on Linux, so an old reading would look current after a wake.
 */
function elapsedMs() {
    return (0, node_os_1.uptime)() * 1000;
}
//# sourceMappingURL=clock.js.map