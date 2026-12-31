import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

const mockGet = jest.fn();
const mockSetMany = jest.fn();

jest.mock("idb-keyval", () => ({
  get: (...args: any[]) => mockGet(...args),
  setMany: (...args: any[]) => mockSetMany(...args),
}));

jest.mock("react-windowed-select", () => () => (
  <div data-testid="organism-select" />
));

jest.mock("../assets/OrganismFile", () => ({
  organism: {
    organisms: [{ label: "Homo sapiens", value: "9606" }],
  },
}));

const mockUpdateThresholds = jest.fn();
jest.mock("little-state-machine", () => ({
  useStateMachine: () => ({
    state: {
      headers: ["UID", "G1", "G2"],
      idHeader: "UID",
      vectorsPrefix: "G",
      vectorsHeaders: ["G1", "G2"],
      organism: { label: "Homo sapiens", value: "9606" },
      scoreThreshold: 0.4,
      thresholds: {},
      normalization: {},
      isLoading: false,
      isSetSuggestions: false,
      isSetNamesMap: false,
    },
    actions: {
      updateFileDetails: jest.fn(),
      updateIsLoading: jest.fn(),
      updateThresholds: mockUpdateThresholds,
      updateShowError: jest.fn(),
      updateTooManyModal: jest.fn(),
    },
  }),
}));

import FileDetailsStep from "./FileDetailsS";

describe("FileDetailsS post-Auto-Elbow Review / Bulk Edit Thresholds affordance", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGet.mockImplementation((key: string) => {
      if (key === "json") {
        return Promise.resolve([
          ["P1", 0.1, 0.2],
          ["P2", 0.5, -0.4],
          ["P3", 1.2, -1.1],
          ["P4", -0.8, 0.9],
          ["P5", 0.3, -0.2],
        ]);
      }
      return Promise.resolve(undefined);
    });
  });

  test("Auto-Threshold (Elbow) shows confirmation count and Review / Bulk Edit Thresholds opens ThresholdsModal", async () => {
    render(<FileDetailsStep step={2} goNextStep={jest.fn()} />);

    const autoBtn = screen.getByRole("button", {
      name: /Auto-Threshold \(Elbow\)/i,
    });
    await act(async () => {
      fireEvent.click(autoBtn);
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Auto-Threshold \(Elbow\) computed for 2 vector\(s\)\./i)
      ).toBeInTheDocument();
    });

    const reviewBtn = screen.getByRole("button", {
      name: /Review \/ Bulk Edit Thresholds/i,
    });
    expect(reviewBtn).toBeInTheDocument();

    fireEvent.click(reviewBtn);

    expect(
      screen.getByLabelText("Bulk Positive Threshold")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Apply Pos to All" })
    ).toBeInTheDocument();
  });
});
