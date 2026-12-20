/**
 * json.ts — read JSON the CLI does not control (package.json, settings files,
 * caches, registry responses) without asserting its type.
 *
 * `JSON.parse(text) as T` tells TypeScript the shape without checking it, so a
 * hand-edited or corrupt file reaches code that trusts it. These helpers parse
 * to `unknown` and narrow: a caller gets a plain object or null, and reads
 * fields with their runtime type checked.
 */

export type JsonObject = Record<string, unknown>;

/** A plain object (not an array or null). */
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse `text` as JSON; the result if it is a plain object, otherwise null (also on a syntax error). */
export function parseJsonObject(text: string): JsonObject | null {
  try {
    const value: unknown = JSON.parse(text);
    return isJsonObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** `obj[key]` when it is a string. */
export function stringField(obj: JsonObject | null | undefined, key: string): string | undefined {
  const value = obj?.[key];
  return typeof value === 'string' ? value : undefined;
}
