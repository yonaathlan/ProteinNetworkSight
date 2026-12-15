import {
  deduplicateByIdColumn,
  filterEmptyRows,
  parseDelimitedText,
} from "../ingestion";

describe("ingestion module", () => {
  test("parseDelimitedText handles CRLF, CR, and LF without leaving trailing carriage returns", () => {
    const crlf = "UID,G1,G2\r\nTP53,1.2,-0.5\r\n   \r\nMDM2,0.3,0.4\r\n";
    expect(parseDelimitedText(crlf, ",")).toEqual([
      ["UID", "G1", "G2"],
      ["TP53", "1.2", "-0.5"],
      ["MDM2", "0.3", "0.4"],
    ]);

    const cr = "UID\tG1\rBRCA1\t2.0\r\rEGFR\t-1.1";
    expect(parseDelimitedText(cr, "\t")).toEqual([
      ["UID", "G1"],
      ["BRCA1", "2.0"],
      ["EGFR", "-1.1"],
    ]);

    const lf = "A,B\n1,2\n\n3,4\n";
    expect(parseDelimitedText(lf, ",")).toEqual([
      ["A", "B"],
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  test("parseDelimitedText handles large 50,000+ row inputs efficiently", () => {
    const lines: string[] = ["Idx,UID,Val"];
    for (let i = 0; i < 55_000; i++) {
      lines.push(`${i},PROT_${i},${(i % 10) - 5}`);
    }
    const text = lines.join("\r\n");
    const parsed = parseDelimitedText(text, ",");
    expect(parsed.length).toBe(55_001);
    expect(parsed[0]).toEqual(["Idx", "UID", "Val"]);
    expect(parsed[55_000]).toEqual(["54999", "PROT_54999", "4"]);
  });

  test("parseDelimitedText parses large LF-only and CR-only files in O(N) time", () => {
    const lines: string[] = ["Idx,UID,Val"];
    for (let i = 0; i < 60_000; i++) {
      lines.push(`${i},PROT_${i},${i % 5}`);
    }

    const lfText = lines.join("\n");
    const t0 = performance.now();
    const parsedLf = parseDelimitedText(lfText, ",");
    const lfElapsed = performance.now() - t0;
    expect(parsedLf.length).toBe(60_001);
    expect(parsedLf[0]).toEqual(["Idx", "UID", "Val"]);
    expect(parsedLf[60_000]).toEqual(["59999", "PROT_59999", "4"]);
    expect(lfElapsed).toBeLessThan(2000);

    const crText = lines.join("\r");
    const t1 = performance.now();
    const parsedCr = parseDelimitedText(crText, ",");
    const crElapsed = performance.now() - t1;
    expect(parsedCr.length).toBe(60_001);
    expect(parsedCr[60_000]).toEqual(["59999", "PROT_59999", "4"]);
    expect(crElapsed).toBeLessThan(2000);

    const capped = parseDelimitedText(lfText, ",", 10);
    expect(capped.length).toBe(10);
  });

  test("filterEmptyRows preserves headers without shift and drops blank rows", () => {
    const raw = [
      ["  Idx ", " UID ", " G1 "],
      [1, "TP53", 0.5],
      ["", "   ", null],
      [],
      [2, "MDM2", -0.3],
    ];
    const { headers, rows } = filterEmptyRows(raw);
    expect(headers).toEqual(["Idx", "UID", "G1"]);
    expect(rows).toEqual([
      [1, "TP53", 0.5],
      [2, "MDM2", -0.3],
    ]);
  });

  test("deduplicateByIdColumn works when idIndex !== 0 (numeric col 0, UID at col 2)", () => {
    const rows = [
      [1, 0.5, "TP53"],
      [2, 0.2, ""],
      [3, 0.9, "TP53"],
      [4, -0.4, "MDM2"],
      [5, 0.1, null],
    ];
    const { validRows, numInvalid, numDuplicates } = deduplicateByIdColumn(
      rows,
      2
    );
    expect(numInvalid).toBe(2);
    expect(numDuplicates).toBe(1);
    expect(validRows).toEqual([
      [1, 0.5, "TP53"],
      [4, -0.4, "MDM2"],
    ]);
  });
});
