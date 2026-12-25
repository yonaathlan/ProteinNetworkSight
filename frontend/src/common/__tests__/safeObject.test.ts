import {
  formatCsvCell,
  hasOwn,
  isSafeKey,
  safeGet,
  safeSet,
  sanitizeFilename,
  sanitizeSpreadsheetCell,
} from "../safeObject";

describe("safeObject & CSV escaping helpers", () => {
  test("blocks __proto__, constructor, and prototype keys", () => {
    for (const badKey of ["__proto__", "constructor", "prototype"]) {
      expect(isSafeKey(badKey)).toBe(false);
      const obj: Record<string, number> = {};
      safeSet(obj, badKey, 42);
      expect(hasOwn(obj, badKey)).toBe(false);
      expect(safeGet(obj, badKey)).toBeUndefined();
    }
    expect((Object.prototype as any).polluted).toBeUndefined();

    const okObj: Record<string, number> = {};
    safeSet(okObj, "TP53", 1.25);
    expect(hasOwn(okObj, "TP53")).toBe(true);
    expect(safeGet(okObj, "TP53")).toBe(1.25);
    expect(safeGet(okObj, "toString")).toBeUndefined();
  });

  test("formatCsvCell RFC-4180 quotes/escapes cells and neutralizes formula injection", () => {
    expect(formatCsvCell(null)).toBe('""');
    expect(formatCsvCell(undefined)).toBe('""');
    expect(formatCsvCell('hello "world", test')).toBe('"hello ""world"", test"');
    expect(formatCsvCell("line1\nline2")).toBe('"line1\nline2"');

    expect(formatCsvCell("=SUM(A1:A2)")).toBe("\"'=SUM(A1:A2)\"");
    expect(formatCsvCell("+cmd|' /C calc'!A0")).toBe("\"'+" + "cmd|' /C calc'!A0\"");
    expect(formatCsvCell("-1+1")).toBe("\"'-1+1\"");
    expect(formatCsvCell("@SUM(1,1)")).toBe("\"'@SUM(1,1)\"");
    expect(formatCsvCell("\t1+1")).toBe("\"'\t1+1\"");
    expect(formatCsvCell("\r1+1")).toBe("\"'\r1+1\"");
  });

  test("sanitizeFilename strips unsafe characters", () => {
    expect(sanitizeFilename("my/../../evil file:name?.csv")).toBe(
      "my_______evil_file_name__csv"
    );
    expect(sanitizeFilename("G1_G2-vector")).toBe("G1_G2-vector");
  });

  test("sanitizeSpreadsheetCell preserves finite numbers, converts NaN/Infinity to empty string, and neutralizes formula prefixes", () => {
    expect(sanitizeSpreadsheetCell(null)).toBeNull();
    expect(sanitizeSpreadsheetCell(undefined)).toBeUndefined();
    expect(sanitizeSpreadsheetCell(0)).toBe(0);
    expect(sanitizeSpreadsheetCell(42.5)).toBe(42.5);
    expect(sanitizeSpreadsheetCell(-3.14)).toBe(-3.14);

    expect(sanitizeSpreadsheetCell(NaN)).toBe("");
    expect(sanitizeSpreadsheetCell(Infinity)).toBe("");
    expect(sanitizeSpreadsheetCell(-Infinity)).toBe("");

    expect(sanitizeSpreadsheetCell("TP53")).toBe("TP53");
    expect(sanitizeSpreadsheetCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(sanitizeSpreadsheetCell("+1+1")).toBe("'+1+1");
    expect(sanitizeSpreadsheetCell("-CMD")).toBe("'-CMD");
    expect(sanitizeSpreadsheetCell("@HYPERLINK")).toBe("'@HYPERLINK");
    expect(sanitizeSpreadsheetCell("\tcmd")).toBe("'\tcmd");
    expect(sanitizeSpreadsheetCell("\rcmd")).toBe("'\rcmd");
  });
});
