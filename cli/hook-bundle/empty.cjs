'use strict';
// Replaces modules the hook engine never uses (see tsup.config.ts). The classes are
// subclassed when @typescript-eslint/utils loads, and never created.
module.exports = { FlatESLint: class {}, LegacyESLint: class {} };
