declare const __AI_GUARD_HOOK_BUNDLE__: boolean | undefined;

/**
 * True inside dist/cli/hook-engine.js, which carries its own ESLint engine and
 * TypeScript parser. Loading the project's copies would undo the speed-up.
 */
export const IN_HOOK_BUNDLE: boolean = typeof __AI_GUARD_HOOK_BUNDLE__ !== 'undefined' && __AI_GUARD_HOOK_BUNDLE__ === true;
