/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * @fileoverview The rename method that Homebridge gives every accessory it creates
 * or restores. Spread it into an accessory double as a shorthand property.
 */

export function updateDisplayName(this: { displayName: string }, name: string): void {
  this.displayName = name
}
