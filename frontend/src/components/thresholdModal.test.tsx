import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import ThresholdsModal from "./thresholdModal";

describe("ThresholdsModal initialThresholds preservation and validation", () => {
  test("preserves per-vector initialThresholds (e.g. auto-elbow or edited) instead of resetting to defaultValues", () => {
    const onConfirm = jest.fn();
    render(
      <ThresholdsModal
        isOpen={true}
        onClose={jest.fn()}
        onConfirm={onConfirm}
        length={2}
        headers={["G0", "G1"]}
        defaultValues={{ pos: 0.08, neg: -0.08 }}
        initialThresholds={{
          G0: { pos: 12.5, neg: -0.45 },
          G1: { pos: 0.72, neg: -0.61 },
        }}
      />
    );

    const g0Pos = document.getElementById(
      "positiveThresholdG0"
    ) as HTMLInputElement;
    const g0Neg = document.getElementById(
      "negativeThresholdG0"
    ) as HTMLInputElement;
    const g1Pos = document.getElementById(
      "positiveThresholdG1"
    ) as HTMLInputElement;
    const g1Neg = document.getElementById(
      "negativeThresholdG1"
    ) as HTMLInputElement;

    expect(Number(g0Pos.value)).toBe(12.5);
    expect(Number(g0Neg.value)).toBe(-0.45);
    expect(Number(g1Pos.value)).toBe(0.72);
    expect(Number(g1Neg.value)).toBe(-0.61);

    fireEvent.click(screen.getByRole("button", { name: "CONFIRM" }));
    expect(onConfirm).toHaveBeenCalledWith([
      [12.5, -0.45],
      [0.72, -0.61],
    ]);
  });

  test("falls back to defaultValues for missing headers and enforces neg <= 0 <= pos validation", () => {
    const onConfirm = jest.fn();
    render(
      <ThresholdsModal
        isOpen={true}
        onClose={jest.fn()}
        onConfirm={onConfirm}
        length={2}
        headers={["G1", "G2"]}
        defaultValues={{ pos: 0.08, neg: -0.08 }}
        initialThresholds={{ G1: { pos: 0.5, neg: -0.4 } }}
      />
    );

    const g2Pos = document.getElementById(
      "positiveThresholdG2"
    ) as HTMLInputElement;
    const g2Neg = document.getElementById(
      "negativeThresholdG2"
    ) as HTMLInputElement;

    expect(Number(g2Pos.value)).toBe(0.08);
    expect(Number(g2Neg.value)).toBe(-0.08);

    // Invalid negative > 0
    fireEvent.change(g2Neg, { target: { value: "0.2" } });
    fireEvent.click(screen.getByRole("button", { name: "CONFIRM" }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Invalid thresholds for G2/i)
    ).toBeInTheDocument();

    // Fix to valid negative <= 0 <= positive
    fireEvent.change(g2Neg, { target: { value: "-0.3" } });
    fireEvent.click(screen.getByRole("button", { name: "CONFIRM" }));
    expect(onConfirm).toHaveBeenCalledWith([
      [0.5, -0.4],
      [0.08, -0.3],
    ]);
  });

  test("bulk Apply Pos to All and Apply Neg to All update all rows and validate sign bounds", () => {
    const onConfirm = jest.fn();
    render(
      <ThresholdsModal
        isOpen={true}
        onClose={jest.fn()}
        onConfirm={onConfirm}
        length={2}
        headers={["G1", "G2"]}
        defaultValues={{ pos: 0.08, neg: -0.08 }}
        initialThresholds={{
          G1: { pos: 0.5, neg: -0.4 },
          G2: { pos: 0.7, neg: -0.6 },
        }}
      />
    );

    const bulkPosInput = screen.getByLabelText("Bulk Positive Threshold") as HTMLInputElement;
    const bulkNegInput = screen.getByLabelText("Bulk Negative Threshold") as HTMLInputElement;

    // Invalid bulk positive (< 0)
    fireEvent.change(bulkPosInput, { target: { value: "-0.2" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply Pos to All" }));
    expect(
      screen.getByText(/Bulk positive threshold must be a finite number >= 0/i)
    ).toBeInTheDocument();

    // Invalid bulk negative (> 0)
    fireEvent.change(bulkNegInput, { target: { value: "0.2" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply Neg to All" }));
    expect(
      screen.getByText(/Bulk negative threshold must be a finite number <= 0/i)
    ).toBeInTheDocument();

    // Valid bulk positive & negative
    fireEvent.change(bulkPosInput, { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply Pos to All" }));
    fireEvent.change(bulkNegInput, { target: { value: "-0.35" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply Neg to All" }));

    fireEvent.click(screen.getByRole("button", { name: "CONFIRM" }));
    expect(onConfirm).toHaveBeenCalledWith([
      [0.25, -0.35],
      [0.25, -0.35],
    ]);
  });
});
