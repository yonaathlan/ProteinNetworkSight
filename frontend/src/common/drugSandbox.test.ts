import { utils, write } from "xlsx";
import { MAX_FILE_SIZE_BYTES } from "../Constants";
import { DrugSandboxResponse } from "../@types/drugSandbox";
import {
  buildProcessToVectorMap,
  mapProcessToVector,
  parseLMatrixFile,
  toImpactResponseFromSandbox,
} from "./drugSandbox";

function makeTextFile(content: string, name: string): File {
  return new File([content], name, { type: "text/csv" });
}

describe("drugSandbox utilities", () => {
  test("rejects prototype-pollution keys in patient IDs and process headers", async () => {
    for (const badKey of ["__proto__", "constructor", "prototype"]) {
      const badHeaderFile = makeTextFile(
        `PatientID,${badKey},P2\nPat1,3.0,-1.0\n`,
        "bad_header.csv"
      );
      await expect(parseLMatrixFile(badHeaderFile)).rejects.toThrow(
        /Unsafe process header/i
      );

      const badPatientFile = makeTextFile(
        `PatientID,P1,P2\n${badKey},3.0,-1.0\n`,
        "bad_patient.csv"
      );
      await expect(parseLMatrixFile(badPatientFile)).rejects.toThrow(
        /Unsafe patient ID/i
      );
    }
  });

  test("rejects non-finite, empty, and non-numeric lambda cells", async () => {
    for (const badCell of ["NaN", "Infinity", "-Infinity", "abc", ""]) {
      const file = makeTextFile(
        `PatientID,P1,P2\nPat1,${badCell},1.5\n`,
        "bad_cell.csv"
      );
      await expect(parseLMatrixFile(file)).rejects.toThrow(
        /(Non-finite|Empty|Invalid)/i
      );
    }
  });

  test("rejects oversized files exceeding MAX_FILE_SIZE_BYTES", async () => {
    const file = makeTextFile("PatientID,P1\nPat1,1.0\n", "huge.csv");
    Object.defineProperty(file, "size", {
      value: MAX_FILE_SIZE_BYTES + 1,
    });
    await expect(parseLMatrixFile(file)).rejects.toThrow(/maximum size/i);
  });

  test("rejects duplicate patient IDs", async () => {
    const file = makeTextFile(
      "PatientID,P1,P2\nPat1,2.5,-3.0\nPat1,1.0,2.0\n",
      "dup.csv"
    );
    await expect(parseLMatrixFile(file)).rejects.toThrow(/Duplicate patient ID/i);
  });

  test("parses a valid .xlsx L-matrix file into { patients, processes }", async () => {
    const wb = utils.book_new();
    const ws = utils.aoa_to_sheet([
      ["PatientID", "P1", "P2"],
      ["Pat_A", -3.4, 2.8],
      ["Pat_B", 0.5, -0.2],
    ]);
    utils.book_append_sheet(wb, ws, "Cohort");
    const out = write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const xlsxFile = new File([out], "cohort.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    const parsed = await parseLMatrixFile(xlsxFile);
    expect(parsed.processes).toEqual(["P1", "P2"]);
    expect(parsed.patients.Pat_A).toEqual({ P1: -3.4, P2: 2.8 });
    expect(parsed.patients.Pat_B).toEqual({ P1: 0.5, P2: -0.2 });
  });

  test("toImpactResponseFromSandbox maps DrugSandboxResponse to ImpactResponse", () => {
    const sandboxRes: DrugSandboxResponse = {
      selectedGroupIds: ["grp_1"],
      selectedDrugIds: [],
      seeds: ["EGFR"],
      params: {
        propagation_mode: "binary_hop",
        gamma: null,
        min_impact: null,
        max_hops: 1,
      },
      collapseScore: 72.5,
      activeBlockedCount: 2,
      totalActiveCount: 3,
      activeBlockedPct: 66.67,
      impactedCount: 2,
      totalActiveWeight: 10,
      impactedWeight: 7.25,
      mainTargetCount: 1,
      signedFinalScoreSum: 3.1,
      hops: {
        "1": [
          {
            id: "BRAF",
            hop: 1,
            impact: 1,
            weight: 3.25,
            isActive: true,
            path: [
              { node: "EGFR", edgeScore: null },
              { node: "BRAF", edgeScore: 0.9 },
            ],
          },
        ],
      },
      impactedByNode: {
        EGFR: {
          id: "EGFR",
          hop: 0,
          impact: 1,
          weight: 4,
          isActive: true,
          path: [{ node: "EGFR", edgeScore: null }],
        },
      },
    };

    const mapped = toImpactResponseFromSandbox(sandboxRes);
    expect(mapped.seeds).toEqual(["EGFR"]);
    expect(mapped.collapseScore).toBe(72.5);
    expect(mapped.activeBlockedCount).toBe(2);
    expect(mapped.totalActiveCount).toBe(3);
    expect(mapped.activeBlockedPct).toBe(66.67);
    expect(mapped.impactedCount).toBe(2);
    expect(mapped.impactedByNode.EGFR.hop).toBe(0);
    expect(mapped.hops["1"][0].id).toBe("BRAF");
  });

  test("mapProcessToVector handles explicit mapping, exact/CI match, generic prefix->index match, and ambiguous rejection", () => {
    const gHeaders = ["G1", "G2", "G3", "G11"];

    // Exact and case-insensitive match
    expect(mapProcessToVector("G3", gHeaders)).toBe("G3");
    expect(mapProcessToVector("g3", gHeaders)).toBe("G3");
    expect(mapProcessToVector("G11+", gHeaders)).toBe("G11");

    // Generic trailing numeric-index match without hardcoded L/P prefixes
    expect(mapProcessToVector("L3", gHeaders)).toBe("G3");
    expect(mapProcessToVector("P3", gHeaders)).toBe("G3");
    expect(mapProcessToVector("J3", gHeaders)).toBe("G3");
    expect(mapProcessToVector("Process_3", gHeaders)).toBe("G3");
    expect(mapProcessToVector("L3-", gHeaders)).toBe("G3");
    expect(mapProcessToVector("J11+", gHeaders)).toBe("G11");
    expect(mapProcessToVector("L3", ["V1", "V2", "V3"])).toBe("V3");

    // Ambiguous multi-header rejection (fail closed)
    expect(mapProcessToVector("L3", ["G3", "V3"])).toBeNull();
    expect(mapProcessToVector("P3", ["G3", "V3"])).toBeNull();
    expect(mapProcessToVector("J3", ["P3", "G3"])).toBeNull();

    // Unmatched or non-trailing digits fail closed
    expect(mapProcessToVector("L99", gHeaders)).toBeNull();
    expect(mapProcessToVector("P1_V3", gHeaders)).toBeNull();
    expect(mapProcessToVector("Alpha", gHeaders)).toBeNull();

    // Explicit process_to_vector mapping takes precedence even over ambiguous headers
    expect(
      mapProcessToVector("L3", ["G3", "V3"], { L3: "G3" })
    ).toBe("G3");
    expect(
      mapProcessToVector("L3-", ["G3", "V3"], { L3: "V3" })
    ).toBe("V3");

    // buildProcessToVectorMap maps 1-to-1 and omits collisions
    expect(
      buildProcessToVectorMap(["L1", "L3", "L11"], gHeaders)
    ).toEqual({
      L1: "G1",
      L3: "G3",
      L11: "G11",
    });
    expect(
      buildProcessToVectorMap(["L3", "P3"], ["G3"])
    ).toEqual({});
  });
});
