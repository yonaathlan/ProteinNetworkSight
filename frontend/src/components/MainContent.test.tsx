import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

let step5Mounts = 0;
let step5Unmounts = 0;

jest.mock("little-state-machine", () => ({
  useStateMachine: () => ({
    state: { showError: false },
    actions: { clearAction: jest.fn() },
  }),
}));

jest.mock("../steps/FileUploadS", () => (props: any) => (
  <button type="button" onClick={props.goNextStep}>
    Next Step 1
  </button>
));
jest.mock("../steps/FileDetailsS", () => (props: any) => (
  <button type="button" onClick={props.goNextStep}>
    Next Step 2
  </button>
));
jest.mock("../steps/SuggestionsS", () => (props: any) => (
  <button type="button" onClick={props.goNextStep}>
    Next Step 3
  </button>
));
jest.mock("../steps/OthersS", () => (props: any) => (
  <button type="button" onClick={props.goNextStep}>
    Next Step 4
  </button>
));
jest.mock("../steps/ResultS", () => {
  const ReactLib = require("react");
  return () => {
    ReactLib.useEffect(() => {
      step5Mounts += 1;
      return () => {
        step5Unmounts += 1;
      };
    }, []);
    return <div data-testid="mock-step5-result">Step 5 Result</div>;
  };
});
jest.mock("../steps/SaveResults", () => () => <div>Step 6</div>);
jest.mock("../explanations/FileUploadE", () => () => <div>Upload Help</div>);
jest.mock("../explanations/FileDetailsE", () => () => <div>Details Help</div>);
jest.mock("../explanations/StringSuggestionsE", () => () => (
  <div>Suggestions Help</div>
));
jest.mock("../explanations/OthersE", () => () => <div>Others Help</div>);
jest.mock("../explanations/GraphE", () => () => (
  <div data-testid="graph-explanation">Graph Explanation Content</div>
));
jest.mock("../explanations/SaveResultsE", () => () => <div>Save Help</div>);
jest.mock("../bars/StepsBar", () => () => <div data-testid="steps-bar" />);
jest.mock("../bars/FormNavigateBar", () => () => (
  <div data-testid="nav-bar" />
));

import MainContent from "./MainContent";

describe("MainContent Step 5 Help drawer toggle", () => {
  beforeEach(() => {
    step5Mounts = 0;
    step5Unmounts = 0;
  });

  test("collapses GraphExplanation by default on Step 5 and toggles without unmounting Result", () => {
    render(<MainContent />);

    // Step 1 shows explanation normally
    expect(screen.getByText("Upload Help")).toBeInTheDocument();

    // Advance Steps 1 -> 2 -> 3 -> 4 -> 5
    fireEvent.click(screen.getByRole("button", { name: "Next Step 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Next Step 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Next Step 3" }));
    fireEvent.click(screen.getByRole("button", { name: "Next Step 4" }));

    expect(screen.getByTestId("mock-step5-result")).toBeInTheDocument();
    expect(step5Mounts).toBe(1);
    expect(step5Unmounts).toBe(0);

    // Help drawer is collapsed by default on Step 5
    const helpTab = screen.getByRole("button", { name: "Help" });
    expect(helpTab).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("graph-explanation")).not.toBeInTheDocument();

    // Click Help pull-out tab -> expands GraphExplanation without remounting Result
    fireEvent.click(helpTab);
    expect(helpTab).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("graph-explanation")).toBeInTheDocument();
    expect(step5Mounts).toBe(1);
    expect(step5Unmounts).toBe(0);

    // Click Help again -> collapses drawer without unmounting Result
    fireEvent.click(helpTab);
    expect(helpTab).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("graph-explanation")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-step5-result")).toBeInTheDocument();
    expect(step5Mounts).toBe(1);
    expect(step5Unmounts).toBe(0);
  });
});
