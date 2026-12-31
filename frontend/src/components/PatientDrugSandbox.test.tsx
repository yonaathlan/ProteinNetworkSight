import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import PatientDrugSandbox from "./PatientDrugSandbox";
import { ICustomGraphData } from "../@types/graphs";

const emptyGraph: ICustomGraphData = {
  nodes: [
    {
      id: "EGFR",
      string_name: "EGFR",
      info: "",
      color: "#2b5b9b",
      size: 1.5,
      drug: [],
      links: [],
      linksWeights: 0,
      isActive: true,
    },
  ],
  links: [],
  drugs: {},
};

function makeCohortFetchMock(opts?: {
  processes?: string[];
  cohortPatientLambdas?: Record<string, number>;
  cohortActiveVectors?: string[];
  barcode?: string;
}) {
  const processes = opts?.processes ?? ["L1", "L3", "L11"];
  const cohortPatientLambdas = opts?.cohortPatientLambdas ?? {
    L1: 0.2,
    L3: -3.5,
    L11: 4.2,
  };
  const cohortActiveVectors = opts?.cohortActiveVectors ?? ["L3", "L11"];
  const barcode = opts?.barcode ?? "L3-|L11+";

  const singlePatientRequests: Array<Record<string, unknown>> = [];

  const fetchMock = jest.fn(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (body.patients) {
        return {
          ok: true,
          json: async () => ({
            mode: "cohort",
            errorLimit: 2.17667696445674,
            processes,
            patientCount: 1,
            distinctBarcodeCount: 1,
            patients: [
              {
                patientId: "Pat_L",
                barcode,
                isSteadyState: false,
                activeVectors: cohortActiveVectors,
                lambdas: cohortPatientLambdas,
                activeProcessLambdas: {},
                activeProcesses: [],
                cacheHit: false,
              },
            ],
            barcodeSummary: [
              {
                barcode,
                isSteadyState: false,
                patientCount: 1,
                patientIds: ["Pat_L"],
                activeVectors: cohortActiveVectors,
              },
            ],
            cacheStats: { hits: 0, misses: 1, size: 1, maxsize: 4096 },
          }),
        } as Response;
      }

      if (body.lambdas) {
        singlePatientRequests.push(body);
        const p2v = (body.process_to_vector ?? {}) as Record<string, string>;
        const mappedL3 = p2v.L3 ?? "L3";
        const mappedL11 = p2v.L11 ?? "L11";
        return {
          ok: true,
          json: async () => ({
            mode: "single_patient",
            errorLimit: 2.17667696445674,
            patientId: body.patient_id ?? "Pat_L",
            barcode,
            isSteadyState: false,
            activeVectors: [mappedL3, mappedL11],
            lambdas: body.lambdas,
            activeProcessLambdas: {
              [mappedL3]: -3.5,
              [mappedL11]: 4.2,
            },
            activeProcesses: [],
            cacheHit: false,
            cacheStats: { hits: 0, misses: 1, size: 1, maxsize: 4096 },
            processToVector: p2v,
          }),
        } as Response;
      }

      throw new Error("Unexpected fetch payload");
    }
  );

  return { fetchMock, singlePatientRequests };
}

describe("PatientDrugSandbox Vector Mapping UI", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  test("renders collapsible Vector Mapping UI with auto-populated values after cohort upload", async () => {
    const { fetchMock } = makeCohortFetchMock({
      processes: ["L1", "L3", "L11", "L_extra"],
      cohortPatientLambdas: { L1: 0.2, L3: -3.5, L11: 4.2, L_extra: 0.1 },
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(
      <PatientDrugSandbox
        graphData={emptyGraph}
        vectorsHeaders={["G1", "G3", "G5", "G11"]}
        propagationMode="binary_hop"
        maxHops={2}
        activeSteadyStateBanner={null}
        onApplyPatientBarcode={jest.fn()}
        onApplySandboxImpact={jest.fn()}
      />
    );

    expect(
      screen.queryByRole("button", { name: /Vector Mapping/i })
    ).not.toBeInTheDocument();

    const csvFile = new File(
      ["PatientID,L1,L3,L11,L_extra\nPat_L,0.2,-3.5,4.2,0.1\n"],
      "cohort.csv",
      { type: "text/csv" }
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Upload Patient Cohort"), {
        target: { files: [csvFile] },
      });
    });

    const toggleBtn = await screen.findByRole("button", {
      name: /Vector Mapping \(3\/4\)/i,
    });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByLabelText("Vector mapping for L3")
    ).not.toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    const l1Select = screen.getByLabelText(
      "Vector mapping for L1"
    ) as HTMLSelectElement;
    const l3Select = screen.getByLabelText(
      "Vector mapping for L3"
    ) as HTMLSelectElement;
    const l11Select = screen.getByLabelText(
      "Vector mapping for L11"
    ) as HTMLSelectElement;
    const extraSelect = screen.getByLabelText(
      "Vector mapping for L_extra"
    ) as HTMLSelectElement;

    expect(l1Select.value).toBe("G1");
    expect(l3Select.value).toBe("G3");
    expect(l11Select.value).toBe("G11");
    expect(extraSelect.value).toBe("");

    const optionValues = Array.from(l3Select.options).map((o) => o.value);
    expect(optionValues).toEqual(["", "G1", "G3", "G5", "G11"]);
    expect(l3Select.options[0].textContent).toBe("(Auto / Unmapped)");

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByLabelText("Vector mapping for L3")
    ).not.toBeInTheDocument();
  });

  test("manually overriding L3 from G3 to G5 updates process_to_vector and re-resolves selected patient without mixing namespaces", async () => {
    const { fetchMock, singlePatientRequests } = makeCohortFetchMock({
      processes: ["L1", "L3", "L11"],
      // Simulate backend cohort response returning mapped G-prefixed lambdas
      cohortPatientLambdas: { G1: 0.2, G3: -3.5, G11: 4.2 },
      cohortActiveVectors: ["G3", "G11"],
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const onApplyPatientBarcode = jest.fn();

    render(
      <PatientDrugSandbox
        graphData={emptyGraph}
        vectorsHeaders={["G1", "G3", "G5", "G11"]}
        propagationMode="binary_hop"
        maxHops={2}
        activeSteadyStateBanner={null}
        onApplyPatientBarcode={onApplyPatientBarcode}
        onApplySandboxImpact={jest.fn()}
      />
    );

    const csvFile = new File(
      ["PatientID,L1,L3,L11\nPat_L,0.2,-3.5,4.2\n"],
      "cohort.csv",
      { type: "text/csv" }
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Upload Patient Cohort"), {
        target: { files: [csvFile] },
      });
    });

    const patButton = await screen.findByRole("button", { name: /Pat_L/i });
    await act(async () => {
      fireEvent.click(patButton);
    });

    await waitFor(() => {
      expect(onApplyPatientBarcode).toHaveBeenCalledTimes(1);
    });
    expect(singlePatientRequests[0]).toMatchObject({
      patient_id: "Pat_L",
      processes: ["L1", "L3", "L11"],
      lambdas: { L1: 0.2, L3: -3.5, L11: 4.2 },
      process_to_vector: { L1: "G1", L3: "G3", L11: "G11" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Vector Mapping/i }));
    const l3Select = screen.getByLabelText(
      "Vector mapping for L3"
    ) as HTMLSelectElement;

    await act(async () => {
      fireEvent.change(l3Select, { target: { value: "G5" } });
    });

    expect(l3Select.value).toBe("G5");

    await waitFor(() => {
      expect(onApplyPatientBarcode).toHaveBeenCalledTimes(2);
    });

    expect(singlePatientRequests[1]).toMatchObject({
      patient_id: "Pat_L",
      processes: ["L1", "L3", "L11"],
      lambdas: { L1: 0.2, L3: -3.5, L11: 4.2 },
      process_to_vector: { L1: "G1", L3: "G5", L11: "G11" },
    });
    expect(onApplyPatientBarcode).toHaveBeenLastCalledWith(
      expect.objectContaining({
        activeVectors: ["G5", "G11"],
        activeProcessLambdas: { G5: -3.5, G11: 4.2 },
      }),
      { L1: "G1", L3: "G5", L11: "G11" }
    );

    // Reset to Auto restores L3 -> G3 and re-resolves
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Reset to Auto/i }));
    });
    expect(l3Select.value).toBe("G3");
    await waitFor(() => {
      expect(onApplyPatientBarcode).toHaveBeenCalledTimes(3);
    });
    expect(singlePatientRequests[2]).toMatchObject({
      process_to_vector: { L1: "G1", L3: "G3", L11: "G11" },
    });
  });

  test("shows duplicate-target warning and prevents resolution when two processes map to the same vector", async () => {
    const { fetchMock, singlePatientRequests } = makeCohortFetchMock({
      processes: ["L1", "L3", "L11"],
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const onApplyPatientBarcode = jest.fn();

    render(
      <PatientDrugSandbox
        graphData={emptyGraph}
        vectorsHeaders={["G1", "G3", "G5", "G11"]}
        propagationMode="binary_hop"
        maxHops={2}
        activeSteadyStateBanner={null}
        onApplyPatientBarcode={onApplyPatientBarcode}
        onApplySandboxImpact={jest.fn()}
      />
    );

    const csvFile = new File(
      ["PatientID,L1,L3,L11\nPat_L,0.2,-3.5,4.2\n"],
      "cohort.csv",
      { type: "text/csv" }
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Upload Patient Cohort"), {
        target: { files: [csvFile] },
      });
    });

    // Select Pat_L first so we verify collision blocks automatic re-resolution too
    const patButton = await screen.findByRole("button", { name: /Pat_L/i });
    await act(async () => {
      fireEvent.click(patButton);
    });
    await waitFor(() => {
      expect(onApplyPatientBarcode).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: /Vector Mapping/i }));
    const l1Select = screen.getByLabelText(
      "Vector mapping for L1"
    ) as HTMLSelectElement;
    const l3Select = screen.getByLabelText(
      "Vector mapping for L3"
    ) as HTMLSelectElement;
    const l11Select = screen.getByLabelText(
      "Vector mapping for L11"
    ) as HTMLSelectElement;

    // Remap L1 to G3 while L3 is already mapped to G3
    await act(async () => {
      fireEvent.change(l1Select, { target: { value: "G3" } });
    });

    const warning = screen.getByRole("alert");
    expect(warning).toHaveTextContent(/Duplicate target vector mapping/i);
    expect(warning).toHaveTextContent(/G3 \(L1, L3\)/i);
    expect(l1Select).toHaveAttribute("aria-invalid", "true");
    expect(l3Select).toHaveAttribute("aria-invalid", "true");
    expect(l11Select).toHaveAttribute("aria-invalid", "false");

    // Patient button is disabled and no colliding resolution request was sent
    const patientBtn = screen.getByRole("button", { name: /Pat_L/i });
    expect(patientBtn).toBeDisabled();
    fireEvent.click(patientBtn);
    expect(singlePatientRequests).toHaveLength(1);
    expect(onApplyPatientBarcode).toHaveBeenCalledTimes(1);

    // Resolving the collision by moving L3 to G5 clears the warning and re-resolves cleanly
    await act(async () => {
      fireEvent.change(l3Select, { target: { value: "G5" } });
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(l1Select).toHaveAttribute("aria-invalid", "false");
    expect(l3Select).toHaveAttribute("aria-invalid", "false");
    expect(patientBtn).not.toBeDisabled();

    await waitFor(() => {
      expect(onApplyPatientBarcode).toHaveBeenCalledTimes(2);
    });
    expect(singlePatientRequests[1]).toMatchObject({
      process_to_vector: { L1: "G3", L3: "G5", L11: "G11" },
    });
  });

  test("keeps ambiguous unmapped process P3 explicitly unmapped when overriding L3", async () => {
    const singlePatientRequests: Array<Record<string, unknown>> = [];
    const fetchMock = jest.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : {};

        if (body.patients) {
          return {
            ok: true,
            json: async () => ({
              mode: "cohort",
              errorLimit: 2.17667696445674,
              processes: ["L3", "P3"],
              patientCount: 1,
              distinctBarcodeCount: 1,
              patients: [
                {
                  patientId: "Pat_LP",
                  barcode: "L3-",
                  isSteadyState: false,
                  activeVectors: ["L3"],
                  lambdas: { L3: -3.5, P3: 1.8 },
                  activeProcessLambdas: {},
                  activeProcesses: [],
                  cacheHit: false,
                },
              ],
              barcodeSummary: [
                {
                  barcode: "L3-",
                  isSteadyState: false,
                  patientCount: 1,
                  patientIds: ["Pat_LP"],
                  activeVectors: ["L3"],
                },
              ],
              cacheStats: { hits: 0, misses: 1, size: 1, maxsize: 4096 },
            }),
          } as Response;
        }

        if (body.lambdas) {
          singlePatientRequests.push(body);
          const p2v = (body.process_to_vector ?? {}) as Record<string, string>;
          const mappedL3 = p2v.L3 ?? "L3";
          return {
            ok: true,
            json: async () => ({
              mode: "single_patient",
              errorLimit: 2.17667696445674,
              patientId: body.patient_id ?? "Pat_LP",
              barcode: "L3-",
              isSteadyState: false,
              activeVectors: [mappedL3],
              lambdas: body.lambdas,
              activeProcessLambdas: { [mappedL3]: -3.5 },
              activeProcesses: [],
              cacheHit: false,
              cacheStats: { hits: 0, misses: 1, size: 1, maxsize: 4096 },
              processToVector: p2v,
            }),
          } as Response;
        }

        throw new Error("Unexpected fetch payload");
      }
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const onApplyPatientBarcode = jest.fn();

    render(
      <PatientDrugSandbox
        graphData={emptyGraph}
        vectorsHeaders={["G3", "G5"]}
        propagationMode="binary_hop"
        maxHops={2}
        activeSteadyStateBanner={null}
        onApplyPatientBarcode={onApplyPatientBarcode}
        onApplySandboxImpact={jest.fn()}
      />
    );

    const csvFile = new File(
      ["PatientID,L3,P3\nPat_LP,-3.5,1.8\n"],
      "cohort.csv",
      { type: "text/csv" }
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Upload Patient Cohort"), {
        target: { files: [csvFile] },
      });
    });

    const toggleBtn = await screen.findByRole("button", {
      name: /Vector Mapping \(0\/2\)/i,
    });
    fireEvent.click(toggleBtn);

    const l3Select = screen.getByLabelText(
      "Vector mapping for L3"
    ) as HTMLSelectElement;
    const p3Select = screen.getByLabelText(
      "Vector mapping for P3"
    ) as HTMLSelectElement;
    expect(l3Select.value).toBe("");
    expect(p3Select.value).toBe("");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Pat_LP/i }));
    });
    await waitFor(() => {
      expect(onApplyPatientBarcode).toHaveBeenCalledTimes(1);
    });
    expect(singlePatientRequests[0].process_to_vector).toBeUndefined();

    // Override L3 -> G5; P3 must remain explicitly unmapped rather than auto-mapping to G3
    await act(async () => {
      fireEvent.change(l3Select, { target: { value: "G5" } });
    });

    expect(l3Select.value).toBe("G5");
    expect(p3Select.value).toBe("");
    expect(
      screen.getByRole("button", { name: /Vector Mapping \(1\/2\)/i })
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(onApplyPatientBarcode).toHaveBeenCalledTimes(2);
    });
    expect(singlePatientRequests[1].process_to_vector).toEqual({ L3: "G5" });
    expect(singlePatientRequests[1].process_to_vector).not.toHaveProperty("P3");
    expect(onApplyPatientBarcode).toHaveBeenLastCalledWith(
      expect.objectContaining({
        activeVectors: ["G5"],
        activeProcessLambdas: { G5: -3.5 },
      }),
      { L3: "G5" }
    );
  });

  test("introducing a collision aborts and invalidates an in-flight patient resolution request", async () => {
    let resolveInFlight!: (value: Response) => void;
    let inFlightSignal: AbortSignal | undefined;
    let singlePatientCallCount = 0;

    const fetchMock = jest.fn(
      (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const body = init?.body ? JSON.parse(String(init.body)) : {};

        if (body.patients) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              mode: "cohort",
              errorLimit: 2.17667696445674,
              processes: ["L1", "L3", "L11"],
              patientCount: 1,
              distinctBarcodeCount: 1,
              patients: [
                {
                  patientId: "Pat_L",
                  barcode: "L3-|L11+",
                  isSteadyState: false,
                  activeVectors: ["L3", "L11"],
                  lambdas: { L1: 0.2, L3: -3.5, L11: 4.2 },
                  activeProcessLambdas: {},
                  activeProcesses: [],
                  cacheHit: false,
                },
              ],
              barcodeSummary: [
                {
                  barcode: "L3-|L11+",
                  isSteadyState: false,
                  patientCount: 1,
                  patientIds: ["Pat_L"],
                  activeVectors: ["L3", "L11"],
                },
              ],
              cacheStats: { hits: 0, misses: 1, size: 1, maxsize: 4096 },
            }),
          } as Response);
        }

        if (body.lambdas) {
          singlePatientCallCount += 1;
          if (singlePatientCallCount === 1) {
            inFlightSignal = init?.signal ?? undefined;
            return new Promise<Response>((resolve) => {
              resolveInFlight = resolve;
            });
          }

          const p2v = (body.process_to_vector ?? {}) as Record<string, string>;
          const mappedL3 = p2v.L3 ?? "L3";
          const mappedL11 = p2v.L11 ?? "L11";
          return Promise.resolve({
            ok: true,
            json: async () => ({
              mode: "single_patient",
              errorLimit: 2.17667696445674,
              patientId: body.patient_id ?? "Pat_L",
              barcode: "L3-|L11+",
              isSteadyState: false,
              activeVectors: [mappedL3, mappedL11],
              lambdas: body.lambdas,
              activeProcessLambdas: { [mappedL3]: -3.5, [mappedL11]: 4.2 },
              activeProcesses: [],
              cacheHit: false,
              cacheStats: { hits: 0, misses: 1, size: 1, maxsize: 4096 },
              processToVector: p2v,
            }),
          } as Response);
        }

        return Promise.reject(new Error("Unexpected fetch payload"));
      }
    );

    global.fetch = fetchMock as unknown as typeof fetch;
    const onApplyPatientBarcode = jest.fn();

    render(
      <PatientDrugSandbox
        graphData={emptyGraph}
        vectorsHeaders={["G1", "G3", "G5", "G11"]}
        propagationMode="binary_hop"
        maxHops={2}
        activeSteadyStateBanner={null}
        onApplyPatientBarcode={onApplyPatientBarcode}
        onApplySandboxImpact={jest.fn()}
      />
    );

    const csvFile = new File(
      ["PatientID,L1,L3,L11\nPat_L,0.2,-3.5,4.2\n"],
      "cohort.csv",
      { type: "text/csv" }
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Upload Patient Cohort"), {
        target: { files: [csvFile] },
      });
    });

    const patButton = await screen.findByRole("button", { name: /Pat_L/i });
    fireEvent.click(patButton);

    await waitFor(() => {
      expect(singlePatientCallCount).toBe(1);
    });
    expect(inFlightSignal).toBeDefined();
    expect(inFlightSignal?.aborted).toBe(false);

    // Introduce a collision (L1 -> G3 while L3 -> G3) while the first request is in-flight
    fireEvent.click(screen.getByRole("button", { name: /Vector Mapping/i }));
    const l1Select = screen.getByLabelText(
      "Vector mapping for L1"
    ) as HTMLSelectElement;
    const l3Select = screen.getByLabelText(
      "Vector mapping for L3"
    ) as HTMLSelectElement;

    await act(async () => {
      fireEvent.change(l1Select, { target: { value: "G3" } });
    });

    expect(inFlightSignal?.aborted).toBe(true);
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Duplicate target vector mapping/i
    );

    // Even if the stale in-flight response resolves after abort, it must not apply state
    await act(async () => {
      resolveInFlight({
        ok: true,
        json: async () => ({
          mode: "single_patient",
          errorLimit: 2.17667696445674,
          patientId: "Pat_L",
          barcode: "L3-|L11+",
          isSteadyState: false,
          activeVectors: ["G3", "G11"],
          lambdas: { L1: 0.2, L3: -3.5, L11: 4.2 },
          activeProcessLambdas: { G3: -3.5, G11: 4.2 },
          activeProcesses: [],
          cacheHit: false,
          cacheStats: { hits: 0, misses: 1, size: 1, maxsize: 4096 },
          processToVector: { L1: "G1", L3: "G3", L11: "G11" },
        }),
      } as Response);
      await Promise.resolve();
    });

    expect(onApplyPatientBarcode).not.toHaveBeenCalled();
    expect(screen.queryByText(/Active:/i)).not.toBeInTheDocument();

    // Resolving the collision triggers a fresh valid resolution
    await act(async () => {
      fireEvent.change(l3Select, { target: { value: "G5" } });
    });

    await waitFor(() => {
      expect(onApplyPatientBarcode).toHaveBeenCalledTimes(1);
    });
    expect(onApplyPatientBarcode).toHaveBeenCalledWith(
      expect.objectContaining({
        activeVectors: ["G5", "G11"],
      }),
      { L1: "G3", L3: "G5", L11: "G11" }
    );
  });
});
