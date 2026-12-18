/**
 * True for a non-empty string. Use it on request fields that reach a database
 * filter: express.json() keeps objects, so a field like `{ "$regex": "^a" }`
 * would otherwise run as a MongoDB query operator.
 */
export const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;

/** True for a 24-character hex string, the only form of id that the API hands out. */
export const isObjectIdString = (value: unknown): value is string =>
  typeof value === "string" && OBJECT_ID_PATTERN.test(value);
