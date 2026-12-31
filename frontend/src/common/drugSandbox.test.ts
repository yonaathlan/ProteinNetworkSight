import { utils, write } from "xlsx";
import { MAX_FILE_SIZE_BYTES } from "../Constants";
import { DrugSandboxResponse } from "../@types/drugSandbox";
import {
  buildProcessToVectorMap,
  buildSinglePatientBarcodePayload,
  DEFAULT_ERROR_LIMIT,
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

  test("buildSinglePatientBarcodePayload keeps processes and lambdas keys in the same namespace", () => {
    // When raw L-matrix lambdas are available alongside mapped G-prefixed patient.lambdas,
    // prefer raw lambdas so keys match cohort processes ["L1", "L3", "L11"].
    const withRaw = buildSinglePatientBarcodePayload({
      patientId: "Pat_L",
      patientLambdas: { G1: 0.2, G3: -3.5, G11: 4.2 },
      rawPatientLambdas: { L1: 0.2, L3: -3.5, L11: 4.2 },
      cohortProcesses: ["L1", "L3", "L11"],
      vectorsHeaders: ["G1", "G3", "G11"],
      errorLimit: DEFAULT_ERROR_LIMIT,
    });
    expect(withRaw.request.processes).toEqual(["L1", "L3", "L11"]);
    expect(withRaw.request.lambdas).toEqual({ L1: 0.2, L3: -3.5, L11: 4.2 });
    expect(withRaw.request.process_to_vector).toEqual({
      L1: "G1",
      L3: "G3",
      L11: "G11",
    });
    expect(
      Object.keys(withRaw.request.lambdas ?? {}).every((k) =>
        withRaw.request.processes?.includes(k)
      )
    ).toBe(true);

    // Without rawPatientLambdas, if patientLambdas already has mapped G keys,
    // derive processes from mapped keys instead of mixing raw L names with G lambdas.
    const withoutRaw = buildSinglePatientBarcodePayload({
      patientId: "Pat_L",
      patientLambdas: { G1: 0.2, G3: -3.5, G11: 4.2 },
      cohortProcesses: ["L1", "L3", "L11"],
      vectorsHeaders: ["G1", "G3", "G11"],
      errorLimit: DEFAULT_ERROR_LIMIT,
    });
    expect(withoutRaw.request.processes).toEqual(["G1", "G3", "G11"]);
    expect(withoutRaw.request.lambdas).toEqual({ G1: 0.2, G3: -3.5, G11: 4.2 });
    expect(
      Object.keys(withoutRaw.request.lambdas ?? {}).every((k) =>
        withoutRaw.request.processes?.includes(k)
      )
    ).toBe(true);
    expect(withoutRaw.appliedProcessToVector).toEqual({
      L1: "G1",
      L3: "G3",
      L11: "G11",
    });
  });

  test("buildSinglePatientBarcodePayload rejects non-finite lambda values", () => {
    for (const badVal of [NaN, Infinity, -Infinity, "1.5" as unknown as number]) {
      expect(() =>
        buildSinglePatientBarcodePayload({
          patientId: "Pat_BadVal",
          patientLambdas: { L1: badVal, L3: -1.0 },
          cohortProcesses: ["L1", "L3"],
          errorLimit: DEFAULT_ERROR_LIMIT,
        })
      ).toThrow(/non-finite/i);

      expect(() =>
        buildSinglePatientBarcodePayload({
          patientId: "Pat_BadRawVal",
          patientLambdas: { G1: 0.5, G3: -1.0 },
          rawPatientLambdas: { L1: badVal, L3: -1.0 },
          cohortProcesses: ["L1", "L3"],
          errorLimit: DEFAULT_ERROR_LIMIT,
        })
      ).toThrow(/non-finite/i);
    }
  });

  test("buildSinglePatientBarcodePayload rejects reserved prototype-pollution keys", () => {
    for (const badKey of ["__proto__", "constructor", "prototype"]) {
      const badLambdas = JSON.parse(
        `{"${badKey}": 1.0, "L1": 0.5}`
      ) as Record<string, number>;

      expect(() =>
        buildSinglePatientBarcodePayload({
          patientId: "Pat_BadKey",
          patientLambdas: badLambdas,
          errorLimit: DEFAULT_ERROR_LIMIT,
        })
      ).toThrow(/Unsafe lambda process key/i);

      expect(() =>
        buildSinglePatientBarcodePayload({
          patientId: "Pat_BadRawKey",
          patientLambdas: { G1: 0.5 },
          rawPatientLambdas: badLambdas,
          cohortProcesses: ["L1"],
          errorLimit: DEFAULT_ERROR_LIMIT,
        })
      ).toThrow(/Unsafe lambda process key/i);

      expect(() =>
        buildSinglePatientBarcodePayload({
          patientId: "Pat_BadCohortKey",
          patientLambdas: { L1: 0.5 },
          cohortProcesses: ["L1", badKey],
          errorLimit: DEFAULT_ERROR_LIMIT,
        })
      ).toThrow(/Unsafe cohort process key/i);
    }
  });

  test("buildSinglePatientBarcodePayload rejects mixed-namespace and out-of-cohort lambdas", () => {
    expect(() =>
      buildSinglePatientBarcodePayload({
        patientId: "Pat_Mixed",
        patientLambdas: { L1: 0.2, G3: -3.5 },
        cohortProcesses: ["L1", "L3"],
        errorLimit: DEFAULT_ERROR_LIMIT,
      })
    ).toThrow(/mix namespaces|outside cohortProcesses/i);

    expect(() =>
      buildSinglePatientBarcodePayload({
        patientId: "Pat_MixedWithVectors",
        patientLambdas: { L1: 0.2, G3: -3.5 },
        cohortProcesses: ["L1", "L3"],
        vectorsHeaders: ["G1", "G3"],
        errorLimit: DEFAULT_ERROR_LIMIT,
      })
    ).toThrow(/mix namespaces|outside cohortProcesses/i);

    expect(() =>
      buildSinglePatientBarcodePayload({
        patientId: "Pat_RawOutsideCohort",
        patientLambdas: { G1: 0.2, G3: -3.5 },
        rawPatientLambdas: { L1: 0.2, G3: -3.5 },
        cohortProcesses: ["L1", "L3"],
        vectorsHeaders: ["G1", "G3"],
        errorLimit: DEFAULT_ERROR_LIMIT,
      })
    ).toThrow(/outside cohortProcesses/i);
  });
});
