import fs from "fs";
import path from "path";

const STYLES_DIR = path.resolve(__dirname, "..");
const COMPONENTS_DIR = path.resolve(__dirname, "../../components");

function readStyle(fileName: string): string {
  return fs.readFileSync(path.join(STYLES_DIR, fileName), "utf8");
}

function readComponent(fileName: string): string {
  return fs.readFileSync(path.join(COMPONENTS_DIR, fileName), "utf8");
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Extracts the declaration block body for an exact CSS selector.
 */
function getCssBlock(css: string, selector: string): string {
  const cleaned = stripCssComments(css);
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, "m");
  const match = cleaned.match(regex);
  return match ? match[1] : "";
}

describe("Branch D CSS & UI layout bug reproductions (BUG-35 through BUG-40)", () => {
  describe("BUG-35: GraphBar fixed 85px height and missing flex-wrap cause horizontal overlap", () => {
    const graphBarCss = readStyle("GraphBar.css");
    const resultCss = readStyle("Result.css");
    const buttonCss = readStyle("Button.css");

    test("GraphBar container and Result .graph-buttons should not enforce a fixed 85px height", () => {
      const graphbarContainer = getCssBlock(graphBarCss, ".graphbar-container");
      const graphButtons = getCssBlock(resultCss, ".graph-buttons");

      expect(graphbarContainer).not.toMatch(/(?:^|;)\s*height\s*:\s*85px\b/i);
      expect(graphButtons).not.toMatch(/(?:^|;)\s*height\s*:\s*85px\b/i);
    });

    test(".btns-row, .btns-container, and .threashold-row should wrap instead of overflowing with 240px .btn--wide buttons", () => {
      const btnsRow = getCssBlock(graphBarCss, ".btns-row");
      const btnsContainer = getCssBlock(graphBarCss, ".btns-container");
      const thresholdRow = getCssBlock(graphBarCss, ".threashold-row");
      const btnWide = getCssBlock(buttonCss, ".btn--wide");

      // Sanity check that .btn--wide is currently 240px wide
      expect(btnWide).toMatch(/width\s*:\s*240px/i);

      // Fixed layout must enable wrapping on flex rows so controls do not collide
      expect(btnsRow).toMatch(/flex-wrap\s*:\s*wrap\b/i);
      expect(btnsContainer).toMatch(/flex-wrap\s*:\s*wrap\b/i);
      expect(thresholdRow).toMatch(/flex-wrap\s*:\s*wrap\b/i);
    });
  });

  describe("BUG-36: SaveGraphs 6-item row width calc(25% - 20px) and cramped widths overflow horizontally", () => {
    const saveGraphsCss = readStyle("SaveGraphs.css");

    test(".IndividualMenuOption should wrap and .IndividualMenuOptionItem should not use calc(25% - 20px) for a 6-item row", () => {
      const individualRow = getCssBlock(saveGraphsCss, ".IndividualMenuOption");
      const individualItem = getCssBlock(saveGraphsCss, ".IndividualMenuOptionItem");

      expect(individualRow).toMatch(/flex-wrap\s*:\s*wrap\b/i);
      expect(individualItem).not.toMatch(/width\s*:\s*calc\(\s*25%\s*-\s*20px\s*\)/i);
    });

    test(".ApplyAllMenuOption should not be locked to width: 12% without min-width and .usePresetCheckboxWrapper should not be fixed at 60px", () => {
      const applyAllOption = getCssBlock(saveGraphsCss, ".ApplyAllMenuOption");
      const presetWrapper = getCssBlock(saveGraphsCss, ".usePresetCheckboxWrapper");

      const hasNarrowWidthOnly =
        /(?:^|;)\s*width\s*:\s*12%/i.test(applyAllOption) &&
        !/min-width\s*:/i.test(applyAllOption);
      expect(hasNarrowWidthOnly).toBe(false);

      expect(presetWrapper).not.toMatch(/(?:^|;)\s*width\s*:\s*60px\b/i);
    });
  });

  describe("BUG-37: Result view height 110%, main-wrapper calc(100% + 80px), and fixed 65px vector-bar clip content", () => {
    const resultCss = readStyle("Result.css");
    const actionCss = readStyle("Action.css");

    test(".main-wrapper should not exceed 100% height via calc(100% + 80px) and .result-container should not use height: 110%", () => {
      const mainWrapper = getCssBlock(actionCss, ".main-wrapper");
      const fullStep = getCssBlock(actionCss, ".full");
      const resultContainer = getCssBlock(resultCss, ".result-container");

      // .full clips overflow, so overflowing child heights clip the bottom of the Result view
      expect(fullStep).toMatch(/overflow\s*:\s*hidden/i);
      expect(mainWrapper).not.toMatch(/height\s*:\s*calc\(\s*100%\s*\+\s*80px\s*\)/i);
      expect(resultContainer).not.toMatch(/(?:^|;)\s*height\s*:\s*110%/i);
    });

    test(".vector-bar should not enforce a fixed 65px height that clips wrapped vector buttons", () => {
      const vectorBar = getCssBlock(resultCss, ".vector-bar");

      expect(vectorBar).not.toMatch(/(?:^|;)\s*height\s*:\s*65px\b/i);
    });
  });

  describe("BUG-38: ThresholdModal .formWrapper height: 90% overflows action buttons", () => {
    const thresholdModalCss = readStyle("ThresholdModal.css");
    const thresholdModalTsx = readComponent("thresholdModal.tsx");

    test(".formWrapper should not claim fixed height: 90% leaving only 10% for errors and .btn--wide buttons", () => {
      const formWrapper = getCssBlock(thresholdModalCss, ".formWrapper");

      expect(formWrapper).not.toMatch(/(?:^|;)\s*height\s*:\s*90%/i);
    });

    test("thresholdModal.tsx should use a flex column layout instead of rigid height: 100% + 90% .formWrapper + unwrapping .btn--wide row", () => {
      const hasFixedModalBox =
        /height:\s*['"]80%['"]/.test(thresholdModalTsx) &&
        /width:\s*['"]40%['"]/.test(thresholdModalTsx);
      const hasFlexColumnContainer =
        /display:\s*['"]flex['"][^}]*flexDirection:\s*['"]column['"]/.test(
          thresholdModalTsx
        );

      if (hasFixedModalBox) {
        expect(hasFlexColumnContainer).toBe(true);
      }
    });
  });

  describe("BUG-39: TooManyPopUp reuses GraphBar .threashold-row (width: 50%, no wrap)", () => {
    const tooManyTsx = readComponent("tooManyPopUp.tsx");
    const graphBarCss = readStyle("GraphBar.css");

    test("tooManyPopUp.tsx should not reuse the GraphBar .threashold-row class constrained to width: 50% without flex-wrap", () => {
      const usesSharedClass = /className\s*=\s*["']threashold-row["']/.test(tooManyTsx);
      const thresholdRow = getCssBlock(graphBarCss, ".threashold-row");
      const isSqueezedToHalfWidth =
        /(?:^|;)\s*width\s*:\s*50%/i.test(thresholdRow) &&
        !/flex-wrap\s*:\s*wrap\b/i.test(thresholdRow);

      expect(usesSharedClass && isSqueezedToHalfWidth).toBe(false);
    });
  });

  describe("BUG-40: DrugDetailModal trapped in Panel z-index: 2 stacking context without its own z-index", () => {
    const panelCss = readStyle("Panel.css");
    const tableCss = readStyle("Table.css");
    const panelTsx = readComponent("Panel.tsx");

    test(".drug-detail-modal should declare an explicit z-index above popovers/dropdowns (> 1000)", () => {
      const drugDetailModal = getCssBlock(tableCss, ".drug-detail-modal");
      const zIndexMatch = drugDetailModal.match(/z-index\s*:\s*(\d+)/i);

      expect(zIndexMatch).not.toBeNull();
      expect(Number(zIndexMatch?.[1] ?? 0)).toBeGreaterThan(1000);
    });

    test("Panel.tsx should render DrugDetailModal via a portal or outside .panel-container's z-index: 2 stacking context", () => {
      const panelContainer = getCssBlock(panelCss, ".panel-container");
      const panelHasLowStackingContext =
        /position\s*:\s*absolute/i.test(panelContainer) &&
        /z-index\s*:\s*2\b/i.test(panelContainer);

      const rendersModalInsidePanelDiv =
        /<div\s+className="panel-container">[\s\S]*<DrugDetailModal[\s\S]*<\/div>\s*\)\s*;/.test(
          panelTsx
        );
      const usesPortal = /createPortal\s*\(/.test(panelTsx);

      if (panelHasLowStackingContext) {
        expect(rendersModalInsidePanelDiv && !usesPortal).toBe(false);
      }
    });
  });
});
