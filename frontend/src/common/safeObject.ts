const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Returns true when `key` is a string that cannot mutate or read Object.prototype.
 */
export function isSafeKey(key: unknown): key is string {
  return typeof key === "string" && !FORBIDDEN_KEYS.has(key);
}

/**
 * Prototype-safe own-property check that rejects forbidden prototype keys.
 */
export function hasOwn(obj: unknown, key: string): boolean {
  if (!obj || typeof obj !== "object" || !isSafeKey(key)) return false;
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Prototype-safe property read returning `undefined` for missing or forbidden keys.
 */
export function safeGet<T>(
  obj: Record<string, T> | null | undefined,
  key: string
): T | undefined {
  return hasOwn(obj, key) ? (obj as Record<string, T>)[key] : undefined;
}

/**
 * Prototype-safe property assignment using `Object.defineProperty` and blocking forbidden keys.
 */
export function safeSet<T>(
  obj: Record<string, T>,
  key: string,
  value: T
): void {
  if (!isSafeKey(key)) return;
  Object.defineProperty(obj, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * RFC-4180 quotes and escapes a CSV cell and neutralizes leading formula characters
 * (=, +, -, @, \t, \r) with a leading apostrophe to prevent CSV formula injection.
 */
export function formatCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Neutralizes spreadsheet formula-injection triggers (=, +, -, @, \t, \r)
 * on string cells while preserving finite numbers and converting non-finite
 * numbers (NaN, Infinity, -Infinity) to "".
 */
export function sanitizeSpreadsheetCell(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : "";
  }
  const str = String(value);
  return /^[=+\-@\t\r]/.test(str) ? "'" + str : str;
}

/**
 * Sanitizes a string for safe download filenames.
 */
export function sanitizeFilename(name: string): string {
  return String(name).replace(/[^a-zA-Z0-9_-]/g, "_");
}
