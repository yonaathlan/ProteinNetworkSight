import {
  useCallback,
  useRef,
  useState,
  useEffect,
  forwardRef,
  useImperativeHandle,
} from "react";
import { Drug_Info, ICustomGraphData, ICustomLink, ICustomNode } from "../@types/graphs";
import { ImpactResponse } from "../@types/impact";
import { OptimizerResponse } from "../@types/optimizer";
import { IGraphProps, MenuItem } from "../@types/props";
import "../styles/Graph.css";
import "../styles/Button.css";
import CytoscapeComponent from "react-cytoscapejs";
import cytoscape from "cytoscape";
import Panel from "./Panel";
import ContextMenu from "./ContextMenu";
import { saveAs } from "file-saver";
import { get, set, keys } from "idb-keyval";
import { useStateMachine } from "little-state-machine";
import {
  supportedSettings,
  SupportedFileType,
  SupportedLayout,
  SupportedNodeSize,
  SupportedOpacity,
  SupportedNodeColor,
} from "../common/GraphSettings";
import {
  faEye,
  faDiagramProject,
  faDownload,
  faPencil,
  faFloppyDisk,
  faSpinner,
  faBrush,
  faPlus,
  faMinus,
  faUpRightAndDownLeftFromCenter,
  faDownLeftAndUpRightToCenter,
  faExpand,
} from "@fortawesome/free-solid-svg-icons";
import svg from "cytoscape-svg";
import fcose from "cytoscape-fcose";
// @ts-ignore
import cise from "cytoscape-cise";
// @ts-ignore
import elk from "cytoscape-elk";
import lcsl from "../LCSL_Layout/index";
import { updateShowError } from "../common/UpdateActions";
import { INamesStringMap } from "../@types/global";
import { getMod } from "../common/Helpers";
import {
  buildNodePieAndBorderData,
  computeNodeBaseSizeMap,
  LAMBDA_ACTIVE_COLOR,
  LAMBDA_INACTIVE_COLOR,
  NodePieAndBorderData,
  resolveUnanimousPositions,
} from "../common/superposition";
import { isSafeKey, safeGet, safeSet, sanitizeFilename } from "../common/safeObject";
import {
  getActiveCascadeEdgePairs,
  getImpactNodeClass,
  toCanonicalEdgeKey,
} from "../common/impact";
import { getOptimizerNodeClasses } from "../common/optimizer";

let unanimousHasFitted = false;
let unanimousFittedFileName = "";
let unanimousLastClickedVector = "";
let unanimousSavedViewport: {
  zoom: number;
  pan: { x: number; y: number };
} | null = null;

export function hasValidPresetPositions(
  nodes: ICustomNode[],
  positions: unknown
): boolean {
  if (
    !Array.isArray(nodes) ||
    nodes.length === 0 ||
    !positions ||
    typeof positions !== "object" ||
    Array.isArray(positions)
  ) {
    return false;
  }
  const posMap = positions as Record<string, { x?: number; y?: number }>;
  for (let i = 0; i < nodes.length; i++) {
    const nodeId = nodes[i]?.id;
    if (!isSafeKey(nodeId)) continue;
    const pos = safeGet(posMap, nodeId);
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
      return false;
    }
  }
  return true;
}

export function isViewportShowingNodes(cy: cytoscape.Core): boolean {
  if (!cy || cy.destroyed()) return false;
  const nodes = cy.nodes();
  if (nodes.length === 0) return true;

  const zoom = cy.zoom();
  const pan = cy.pan();
  if (
    !Number.isFinite(zoom) ||
    zoom <= 0 ||
    !Number.isFinite(pan?.x) ||
    !Number.isFinite(pan?.y)
  ) {
    return false;
  }

  const extent = cy.extent();
  if (
    !extent ||
    !Number.isFinite(extent.w) ||
    !Number.isFinite(extent.h) ||
    extent.w <= 0 ||
    extent.h <= 0
  ) {
    return false;
  }

  const bb = nodes.boundingBox({});
  if (
    !bb ||
    !Number.isFinite(bb.x1) ||
    !Number.isFinite(bb.x2) ||
    !Number.isFinite(bb.y1) ||
    !Number.isFinite(bb.y2)
  ) {
    return false;
  }

  const intersects =
    bb.x2 >= extent.x1 &&
    bb.x1 <= extent.x2 &&
    bb.y2 >= extent.y1 &&
    bb.y1 <= extent.y2;
  if (!intersects) return false;

  for (let i = 0; i < nodes.length; i++) {
    const pos = nodes[i].position();
    if (
      Number.isFinite(pos.x) &&
      Number.isFinite(pos.y) &&
      pos.x >= extent.x1 &&
      pos.x <= extent.x2 &&
      pos.y >= extent.y1 &&
      pos.y <= extent.y2
    ) {
      return true;
    }
  }
  return false;
}

function isValidSavedViewport(
  vp: { zoom: number; pan: { x: number; y: number } } | null
): vp is { zoom: number; pan: { x: number; y: number } } {
  return Boolean(
    vp &&
      Number.isFinite(vp.zoom) &&
      vp.zoom > 1e-4 &&
      Number.isFinite(vp.pan?.x) &&
      Number.isFinite(vp.pan?.y)
  );
}

function captureValidViewport(
  cy: cytoscape.Core
): { zoom: number; pan: { x: number; y: number } } | null {
  if (!cy || cy.destroyed() || cy.nodes().length === 0) return null;
  const vp = { zoom: cy.zoom(), pan: { ...cy.pan() } };
  return isValidSavedViewport(vp) ? vp : null;
}

function isNodePositive(node: ICustomNode): boolean {
  if (node.signConsensus === "negative") return false;
  if (node.signConsensus === "positive") return true;
  if (node.vectorValues && node.activeVectors && node.activeVectors.length === 1) {
    const entry = safeGet(node.vectorValues, node.activeVectors[0]);
    if (entry) return entry.sign >= 0;
  }
  return node.size === undefined || node.size >= 0;
}

cytoscape.use(lcsl);
cytoscape.use(fcose);
cytoscape.use(cise);
cytoscape.use(elk);
cytoscape.use(svg);

export interface CytoscapeStyle {
  selector: string;
  style: {
    "background-color"?: string;
    label?: string;
    width?: string | number;
    height?: string;
    "background-image"?: string;
    "line-color"?: string;
    opacity?: number;
    "border-width"?: string;
    "border-style"?: string;
    "border-color"?: string;
    "pie-size"?: string;
    [key: string]: string | number | undefined;
  };
}

export const CASCADE_NODE_CLASSES = [
  "cascade-seed",
  "cascade-hop-1",
  "cascade-hop-2",
  "cascade-hop-3",
  "cascade-dimmed",
] as const;

export const CASCADE_EDGE_CLASSES = [
  "cascade-edge-active",
  "cascade-edge-dimmed",
] as const;

export const CASCADE_STYLES: CytoscapeStyle[] = [
  {
    selector: ".cascade-seed",
    style: {
      "underlay-color": "#dc2626",
      "underlay-padding": 10,
      "underlay-opacity": 0.45,
      "underlay-shape": "ellipse",
      "z-index": 20,
      opacity: 1,
    },
  },
  {
    selector: ".cascade-hop-1",
    style: {
      "underlay-color": "#ea580c",
      "underlay-padding": 8,
      "underlay-opacity": 0.4,
      "underlay-shape": "ellipse",
      "z-index": 18,
      opacity: 1,
    },
  },
  {
    selector: ".cascade-hop-2",
    style: {
      "underlay-color": "#d97706",
      "underlay-padding": 6,
      "underlay-opacity": 0.35,
      "underlay-shape": "ellipse",
      "z-index": 16,
      opacity: 1,
    },
  },
  {
    selector: ".cascade-hop-3",
    style: {
      "underlay-color": "#eab308",
      "underlay-padding": 5,
      "underlay-opacity": 0.3,
      "underlay-shape": "ellipse",
      "z-index": 14,
      opacity: 1,
    },
  },
  {
    selector: ".cascade-dimmed",
    style: {
      opacity: 0.2,
    },
  },
  {
    selector: ".cascade-edge-active",
    style: {
      "line-color": "#f97316",
      width: 4,
      opacity: 0.95,
      "z-index": 15,
    },
  },
  {
    selector: ".cascade-edge-dimmed",
    style: {
      opacity: 0.12,
    },
  },
];

export const OPTIMIZER_NODE_CLASSES = [
  "optimizer-target-unconstrained",
  "optimizer-target-druggable",
  "optimizer-target-both",
  "optimizer-excluded",
] as const;

export const OPTIMIZER_STYLES: CytoscapeStyle[] = [
  {
    selector: ".optimizer-target-unconstrained",
    style: {
      "overlay-color": "#7c3aed",
      "overlay-padding": 8,
      "overlay-opacity": 0.35,
      "overlay-shape": "ellipse",
      "font-weight": "bold",
      "text-outline-color": "#ffffff",
      "text-outline-width": 2,
    },
  },
  {
    selector: ".optimizer-target-druggable",
    style: {
      "overlay-color": "#059669",
      "overlay-padding": 8,
      "overlay-opacity": 0.35,
      "overlay-shape": "ellipse",
      "font-weight": "bold",
      "text-outline-color": "#ffffff",
      "text-outline-width": 2,
    },
  },
  {
    selector: ".optimizer-target-both",
    style: {
      "overlay-color": "#0284c7",
      "overlay-padding": 10,
      "overlay-opacity": 0.4,
      "overlay-shape": "ellipse",
      "font-weight": "bold",
      "text-outline-color": "#ffffff",
      "text-outline-width": 2,
    },
  },
  {
    selector: ".optimizer-excluded",
    style: {
      "overlay-color": "#4b5563",
      "overlay-padding": 6,
      "overlay-opacity": 0.35,
      "overlay-shape": "ellipse",
    },
  },
];

export function updateEdgeOpacityInStyles(
  prevStyles: CytoscapeStyle[],
  op: SupportedOpacity
): CytoscapeStyle[] {
  return [
    prevStyles[0],
    { ...prevStyles[1], style: { ...prevStyles[1].style, opacity: op } },
    ...prevStyles.slice(2),
  ];
}

export function applyCascadeClassesToCy(
  cy: cytoscape.Core,
  impactResult: ImpactResponse | null | undefined
): void {
  cy.batch(() => {
    cy.nodes().removeClass(CASCADE_NODE_CLASSES.join(" "));
    cy.edges().removeClass(CASCADE_EDGE_CLASSES.join(" "));

    if (!impactResult) return;

    cy.nodes().forEach((node) => {
      node.addClass(getImpactNodeClass(node.id(), impactResult));
    });

    const activeEdgePairs = getActiveCascadeEdgePairs(impactResult);
    cy.edges().forEach((edge) => {
      const src = edge.data("source");
      const tgt = edge.data("target");
      const srcId = typeof src === "string" ? src : edge.source().id();
      const tgtId = typeof tgt === "string" ? tgt : edge.target().id();
      const key = toCanonicalEdgeKey(srcId, tgtId);
      edge.addClass(
        activeEdgePairs.has(key) ? "cascade-edge-active" : "cascade-edge-dimmed"
      );
    });
  });
}

export function applyOptimizerClassesToCy(
  cy: cytoscape.Core,
  optimizerResult: OptimizerResponse | null | undefined,
  excludedIds: string[] = []
): void {
  cy.batch(() => {
    cy.nodes().removeClass(OPTIMIZER_NODE_CLASSES.join(" "));
    if (!optimizerResult && excludedIds.length === 0) return;

    cy.nodes().forEach((node) => {
      const classes = getOptimizerNodeClasses(
        node.id(),
        optimizerResult,
        excludedIds
      );
      if (classes.length > 0) {
        node.addClass(classes.join(" "));
      }
    });
  });
}

const SLICE_DIVIDER_COLOR = "#ffffff";
const SLICE_DIVIDER_SIZE_PERCENT = 1.5;
const SLICE_SHADE_TINTS = [0, 0.3, 0.55] as const;
const LAMBDA_ACTIVE_SLICE_SHADES = ["#111827", "#1f2937", "#374151"] as const;

export function resolveNodeFillColor(
  isActive: boolean,
  lambdaMode: boolean,
  signConsensus: string | undefined,
  positive: boolean,
  posColor: string,
  negColor: string
): string {
  if (!isActive) return LAMBDA_INACTIVE_COLOR;
  if (lambdaMode) return LAMBDA_ACTIVE_COLOR;
  if (signConsensus === "mixed") return "#f9931f";
  return positive ? posColor : negColor;
}

function blendHexColor(hex: string, ratio: number): string {
  if (ratio <= 0) return hex;
  const normalized = hex.trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(normalized);
  if (!match) return hex;

  let digits = match[1];
  if (digits.length === 3) {
    digits = digits
      .split("")
      .map((ch) => ch + ch)
      .join("");
  }

  const r = parseInt(digits.slice(0, 2), 16);
  const g = parseInt(digits.slice(2, 4), 16);
  const b = parseInt(digits.slice(4, 6), 16);
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  const target = luminance > 220 ? 0 : 255;

  const mix = (channel: number) =>
    Math.round(channel + (target - channel) * ratio)
      .toString(16)
      .padStart(2, "0");

  return `#${mix(r)}${mix(g)}${mix(b)}`;
}

function getSliceContrastStep(index: number, total: number): number {
  if (index === total - 1 && total % 3 === 1) {
    return 1;
  }
  return index % 3;
}

/**
 * Enhances multi-vector superposed pie nodes with stepped per-slice shade
 * contrast and crisp radial slice dividers (when 2 * k <= 16) so adjacent
 * same-sign slices remain visually distinguishable and countable.
 * Single-vector and non-vector nodes remain solid circles (pieSize: "0%"),
 * and mixed/consistent border styling from buildNodePieAndBorderData is preserved.
 */
export function buildSeparatedPieAndBorderData(
  node: ICustomNode,
  posColor: string,
  negColor: string,
  lambdaMode = false
): NodePieAndBorderData {
  const basePie = buildNodePieAndBorderData(
    node,
    posColor,
    negColor,
    lambdaMode
  );
  const activeVectors = node.activeVectors;
  if (
    basePie.pieSize === "0%" ||
    !activeVectors ||
    activeVectors.length <= 1 ||
    !node.vectorValues
  ) {
    return basePie;
  }

  const k = Math.min(activeVectors.length, 16);
  const shadedColors: string[] = [];
  for (let i = 0; i < k; i++) {
    const baseColor = String(basePie[`pie${i + 1}Color`]);
    if (baseColor === LAMBDA_INACTIVE_COLOR) {
      shadedColors.push(LAMBDA_INACTIVE_COLOR);
    } else if (lambdaMode) {
      shadedColors.push(
        LAMBDA_ACTIVE_SLICE_SHADES[getSliceContrastStep(i, k)]
      );
    } else {
      const tint = SLICE_SHADE_TINTS[getSliceContrastStep(i, k)];
      shadedColors.push(blendHexColor(baseColor, tint));
    }
  }

  const data: NodePieAndBorderData = { ...basePie };
  const defaultSliceColor = lambdaMode ? LAMBDA_ACTIVE_COLOR : posColor;
  for (let i = 1; i <= 16; i++) {
    data[`pie${i}Size`] = 0;
    data[`pie${i}Color`] = defaultSliceColor;
  }

  if (k <= 8) {
    const dividerSize = SLICE_DIVIDER_SIZE_PERCENT;
    const sliceSize =
      Math.floor(((100 - k * dividerSize) / k) * 10000) / 10000;
    for (let i = 0; i < k; i++) {
      const sliceSlot = i * 2 + 1;
      const dividerSlot = i * 2 + 2;
      data[`pie${sliceSlot}Size`] = sliceSize;
      data[`pie${sliceSlot}Color`] = shadedColors[i];
      data[`pie${dividerSlot}Size`] = dividerSize;
      data[`pie${dividerSlot}Color`] = SLICE_DIVIDER_COLOR;
    }
  } else {
    const sliceSize = Math.floor((100 / k) * 10000) / 10000;
    for (let i = 0; i < k; i++) {
      data[`pie${i + 1}Size`] = sliceSize;
      data[`pie${i + 1}Color`] = shadedColors[i];
    }
  }

  return data;
}

function buildPieNodeStyles(): Record<string, string> {
  const pieStyles: Record<string, string> = {};
  for (let i = 1; i <= 16; i++) {
    pieStyles[`pie-${i}-background-color`] = `data(pie${i}Color)`;
    pieStyles[`pie-${i}-background-size`] = `data(pie${i}Size)`;
  }
  return pieStyles;
}

const CytoscapejsComponentself = forwardRef<HTMLDivElement, IGraphProps>(
  (
    {
      graphData,
      clickedVector,
      unanimousLayoutEnabled = false,
      lambdaMode,
      alertLoading,
      impactResult,
      impactLoading,
      impactError,
      blockedSeeds = [],
      blockedSeedVectorsMap,
      onAddBlockedSeed,
      onRemoveBlockedSeed,
      onSimulateImpact,
      onClearImpact,
      optimizerResult,
      excludedIds = [],
      onToggleExcludeNode,
    },
    ref
  ) => {
    const { state, actions } = useStateMachine({ updateShowError });
    const effectiveLambdaMode = lambdaMode ?? Boolean(state.lambdaMode);
    const effectiveLambdaModeRef = useRef<boolean>(effectiveLambdaMode);
    effectiveLambdaModeRef.current = effectiveLambdaMode;
    const cyRef = useRef<cytoscape.Core | null>(null);
    const initializedCyRef = useRef<cytoscape.Core | null>(null);
    const [selectedNode, setSelectedNode] = useState<ICustomNode | null>(null);
    const [openPanel, setOpenPanel] = useState(false);
    const [openContextMenu, setOpenContextMenu] = useState(false);
    const [menuPosition, setMenuPosition] = useState({ x: 0, y: 0 });
    const [elements, setElements] = useState<Array<any>>([]);
    const [curNodeSize, setCurNodeSize] = useState<SupportedNodeSize>(
      supportedSettings.nodeSizes.NORMAL
    );
    const [curNodeColor, setCurNodeColor] = useState<{
      pos: SupportedNodeColor;
      neg: SupportedNodeColor;
    }>({
      pos: supportedSettings.nodeColors.blue,
      neg: supportedSettings.nodeColors.red,
    });
    const [curLayout, setCurLayout] = useState<SupportedLayout>(
      supportedSettings.layouts.CIRCLE
    );
    const [showingSTRINGNames, setShowingSTRINGNames] =
      useState<boolean>(false);

    const drugs_ref = useRef<any>(null);
    const layoutRef = useRef<any>(null);
    const graphDataRef = useRef<ICustomGraphData>(graphData);
    graphDataRef.current = graphData;

    const unanimousEnabledRef = useRef<boolean>(unanimousLayoutEnabled);
    unanimousEnabledRef.current = unanimousLayoutEnabled;

    const curLayoutRef = useRef<SupportedLayout>(curLayout);
    curLayoutRef.current = curLayout;

    const lastNonPresetLayoutRef = useRef<SupportedLayout>(
      supportedSettings.layouts.CIRCLE
    );
    if (curLayout !== supportedSettings.layouts.PRESET) {
      lastNonPresetLayoutRef.current = curLayout;
    }

    const curNodeSizeRef = useRef<SupportedNodeSize>(curNodeSize);
    curNodeSizeRef.current = curNodeSize;

    const curNodeColorRef = useRef(curNodeColor);
    curNodeColorRef.current = curNodeColor;

    const impactResultRef = useRef<ImpactResponse | null | undefined>(impactResult);
    impactResultRef.current = impactResult;

    const optimizerResultRef = useRef<OptimizerResponse | null | undefined>(
      optimizerResult
    );
    optimizerResultRef.current = optimizerResult;

    const excludedIdsRef = useRef<string[]>(excludedIds);
    excludedIdsRef.current = excludedIds;

    const [myStyle, setMyStyle] = useState<CytoscapeStyle[]>([
      {
        selector: "node",
        style: {
          "background-color": "data(color)",
          label: "data(label)",
          width: "data(size)",
          height: "data(size)",
          "background-image": "#FFFFFF",
          "pie-size": "data(pieSize)",
          "border-width": "data(borderWidth)",
          "border-style": "data(borderStyle)",
          "border-color": "data(borderColor)",
          ...buildPieNodeStyles(),
        },
      },
      {
        selector: "edge",
        style: {
          "line-color": "data(color)",
          "background-image": "#FFFFFF",
          opacity: supportedSettings.opacities.NORMAL,
        },
      },
      ...CASCADE_STYLES,
      ...OPTIMIZER_STYLES,
      {
        selector: ".node-inactive",
        style: {
          opacity: 0.55,
          "background-color": "#9ca3af",
          "border-color": "#6b7280",
          "text-opacity": 0.75,
        },
      },
    ]);

    const myStyleRef = useRef<CytoscapeStyle[]>(myStyle);
    myStyleRef.current = myStyle;

    const isMountedRef = useRef(true);
    useEffect(() => {
      isMountedRef.current = true;
      return () => {
        isMountedRef.current = false;
      };
    }, []);
    const fetchSeqRef = useRef<number>(0);
    const skipViewportSaveRef = useRef<boolean>(false);

    const persistUnanimousPositions = useCallback(async (preserveViewport = false) => {
      const cy = cyRef.current;
      if (!unanimousEnabledRef.current || !cy || cy.destroyed()) return;

      const currentPositions: Record<string, { x: number; y: number }> = Object.create(null);
      cy.nodes().forEach((node) => {
        const pos = node.position();
        if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
          safeSet(currentPositions, node.id(), { x: pos.x, y: pos.y });
        }
      });

      if (Object.keys(currentPositions).length === 0) return;
      if (!preserveViewport && !skipViewportSaveRef.current) {
        const captured = captureValidViewport(cy);
        if (captured) {
          unanimousSavedViewport = captured;
        }
      }
      try {
        const prev = await get("unanimous_layout");
        const mergedPositions: Record<string, { x: number; y: number }> = Object.create(null);
        if (prev?.positions && typeof prev.positions === "object") {
          for (const key of Object.keys(prev.positions)) {
            if (isSafeKey(key)) {
              safeSet(mergedPositions, key, prev.positions[key]);
            }
          }
        }
        for (const key of Object.keys(currentPositions)) {
          safeSet(mergedPositions, key, currentPositions[key]);
        }
        await set("unanimous_layout", {
          positions: mergedPositions,
          layout: curLayoutRef.current,
          nodeSize: curNodeSizeRef.current,
          opacity: myStyleRef.current[1].style.opacity,
          color: curNodeColorRef.current,
        });
      } catch (err) {
        console.error("Failed to persist unanimous layout", err);
      }
    }, []);

    const [layout, setLayout] = useState<any>({
      name: supportedSettings.layouts.CIRCLE,
      fit: true,
      padding: 50,
      avoidOverlap: true,
      avoidOverlapPadding: 80 * curNodeSize,
      nodeDimensionsIncludeLabels: false,
      condense: false,
      animate: false,
      positions: false,
      stop: async function () {
        if (unanimousEnabledRef.current) {
          const isPresetNoFit =
            layoutStateRef.current?.name === supportedSettings.layouts.PRESET &&
            !layoutStateRef.current?.fit;
          await persistUnanimousPositions(isPresetNoFit);
        }
        alertLoading();
      },
    });

    const layoutStateRef = useRef<any>(layout);
    layoutStateRef.current = layout;

    const handleCyViewport = useCallback(() => {
      const cy = cyRef.current;
      if (
        !unanimousEnabledRef.current ||
        skipViewportSaveRef.current ||
        !cy ||
        cy.destroyed()
      ) {
        return;
      }
      const captured = captureValidViewport(cy);
      if (captured) {
        unanimousSavedViewport = captured;
      }
    }, []);

    const [isLoading, setIsLoading] = useState(true);

    // Register global DOM listeners once and clean up on unmount
    useEffect(() => {
      const handleContextMenu = (event: MouseEvent) => {
        event.preventDefault();
      };
      const handleWindowError = () => {
        actions.updateShowError({ showError: true });
      };
      const handleWindowClick = () => {
        setOpenContextMenu(false);
      };

      document.addEventListener("contextmenu", handleContextMenu);
      window.addEventListener("error", handleWindowError);
      window.addEventListener("click", handleWindowClick);

      return () => {
        document.removeEventListener("contextmenu", handleContextMenu);
        window.removeEventListener("error", handleWindowError);
        window.removeEventListener("click", handleWindowClick);
      };
    }, [actions]);

    useEffect(() => {
      if (!unanimousLayoutEnabled) {
        unanimousHasFitted = false;
        unanimousLastClickedVector = "";
        unanimousSavedViewport = null;
      } else if (unanimousFittedFileName !== state.fileName) {
        unanimousHasFitted = false;
        unanimousLastClickedVector = "";
        unanimousSavedViewport = null;
        unanimousFittedFileName = state.fileName;
      }
    }, [unanimousLayoutEnabled, state.fileName]);

    const handleCyInit = useCallback(
      async (cy: cytoscape.Core) => {
        cyRef.current = cy;
        if (initializedCyRef.current === cy) return;
        initializedCyRef.current = cy;

        cy.off("viewport", handleCyViewport);
        if (unanimousEnabledRef.current) {
          cy.on("viewport", handleCyViewport);
        }

        cy.on("error", () => {
          actions.updateShowError({ showError: true });
        });

        cy.on("cxttap", (event) => {
          event.stopImmediatePropagation();
          event.stopPropagation();
          event.preventDefault();

          setTimeout(() => {
            setOpenContextMenu(false);
            setOpenContextMenu(true);

            const Xpos = event.originalEvent.x;
            const Ypos = event.originalEvent.y;
            setMenuPosition({ x: Xpos, y: Ypos });
          }, 0.0001);
        });

        cy.on("free", "node", () => {
          setCurLayout(supportedSettings.layouts.PRESET);
          if (unanimousEnabledRef.current) {
            persistUnanimousPositions();
          }
        });

        cy.on("click", "node", (event) => {
          const node = event.target;
          const currentGraphData = graphDataRef.current;
          const clickedNode = (
            (currentGraphData?.nodes as ICustomNode[]) ?? []
          ).find((n: ICustomNode) => n.id === node.id());
          if (!clickedNode) return;
          drugs_ref.current = currentGraphData?.drugs
            ? Object.entries(
                currentGraphData.drugs as { [key: number]: Drug_Info }
              )
                .filter(
                  ([key]) =>
                    Array.isArray(clickedNode.drug) &&
                    clickedNode.drug.includes(Number(key))
                )
                .map(([key, value]) => ({ ...value, drug_id: Number(key) }))
            : [];
          setSelectedNode({ ...clickedNode } as ICustomNode);
          setOpenPanel(true);
        });

        if (impactResultRef.current) {
          applyCascadeClassesToCy(cy, impactResultRef.current);
        }
        if (optimizerResultRef.current || excludedIdsRef.current.length > 0) {
          applyOptimizerClassesToCy(
            cy,
            optimizerResultRef.current,
            excludedIdsRef.current
          );
        }
      },
      [actions, persistUnanimousPositions, handleCyViewport]
    );

    const createNodes = (elementsList: Array<any>, nodes: ICustomNode[]) => {
      const baseSizes = computeNodeBaseSizeMap(nodes);
      const activeColors = curNodeColorRef.current;
      const sizeMultiplier = curNodeSizeRef.current;
      const isLambda = effectiveLambdaModeRef.current;

      nodes.forEach((node) => {
        const baseSize = baseSizes.get(node.id) ?? 48;
        const isActive = node.isActive !== false;
        const pieData = buildSeparatedPieAndBorderData(
          node,
          activeColors.pos,
          activeColors.neg,
          isLambda
        );
        const positive = isNodePositive(node);
        const nodeColor = resolveNodeFillColor(
          isActive,
          isLambda,
          node.signConsensus,
          positive,
          activeColors.pos,
          activeColors.neg
        );
        elementsList.push({
          data: {
            id: node.id,
            label: node.id,
            color: nodeColor,
            baseSize,
            size: baseSize * sizeMultiplier,
            positive,
            isActive,
            linksWeights:
              node.linksWeights === undefined ? 0 : node.linksWeights,
            vectorValues: node.vectorValues,
            activeVectors: node.activeVectors,
            overlapCount: node.overlapCount,
            signConsensus: node.signConsensus,
            ...pieData,
          },
          classes: isActive ? undefined : "node-inactive",
        });
      });
    };

    const getLinkColor = (score: Number) => {
      if (score === 1994) return "white";
      if (score.valueOf() >= 0.95) return "black";
      if (score.valueOf() >= 0.9) return "#101010";
      if (score.valueOf() >= 0.8) return "#282828";
      if (score.valueOf() >= 0.7) return "#383838";
      if (score.valueOf() >= 0.6) return "#484848";
      if (score.valueOf() >= 0.5) return "#585858";
      if (score.valueOf() >= 0.4) return "#696969";
      if (score.valueOf() >= 0.3) return "#888888";
      return "white";
    };

    const createLinks = (elementsList: Array<any>, links: ICustomLink[]) => {
      links.forEach((link) =>
        elementsList.push({
          data: {
            source: link.source,
            target: link.target,
            label: `Edge from ${link.source} to ${link.target} `,
            color: getLinkColor(link.score === undefined ? 1994 : link.score),
            weight: link.score === undefined ? 1994 : link.score,
          },
        })
      );
    };

    const applySavedGraph = useCallback(
      async (isCancelled?: () => boolean) => {
        const applySeq = fetchSeqRef.current;
        const graphLayout = await get(clickedVector + "_layout");
        if (
          !isMountedRef.current ||
          (isCancelled ? isCancelled() : applySeq !== fetchSeqRef.current)
        ) {
          return false;
        }
        if (graphLayout) {
          if (graphLayout.opacity !== undefined) {
            applyOpacity(graphLayout.opacity);
          }
          if (
            typeof graphLayout.nodeSize === "number" &&
            Number.isFinite(graphLayout.nodeSize)
          ) {
            applyNodeSize(graphLayout.nodeSize);
            setCurNodeSize(graphLayout.nodeSize);
          }
          if (graphLayout.color?.pos) {
            applyNodeColor("pos", graphLayout.color.pos);
          }
          if (graphLayout.color?.neg) {
            applyNodeColor("neg", graphLayout.color.neg);
          }
          if (graphLayout.layout) {
            setCurLayout(graphLayout.layout as SupportedLayout);
          }

          const parsedPositions = Array.isArray(graphLayout.positions)
            ? graphLayout.positions.reduce((positionsObj: any, node: any) => {
                const nodeId = Object.keys(node)[0];
                if (isSafeKey(nodeId)) {
                  safeSet(positionsObj, nodeId, node[nodeId]);
                }
                return positionsObj;
              }, Object.create(null))
            : graphLayout.positions;

          setLayout((prev: any) => ({
            ...prev,
            name: supportedSettings.layouts.PRESET,
            animate: true,
            fit: true,
            positions: parsedPositions,
          }));
          return true;
        }
        return false;
      },
      [clickedVector]
    );

    const resolveNonPresetLayout = useCallback((): SupportedLayout => {
      const candidate =
        curLayoutRef.current === supportedSettings.layouts.PRESET
          ? lastNonPresetLayoutRef.current
          : curLayoutRef.current;
      return candidate === supportedSettings.layouts.PRESET
        ? supportedSettings.layouts.CIRCLE
        : candidate;
    }, []);

    const fetchData = useCallback(
      async (isCancelled?: () => boolean) => {
        const requestId = ++fetchSeqRef.current;
        const isStale = () =>
          !isMountedRef.current ||
          requestId !== fetchSeqRef.current ||
          Boolean(isCancelled?.());

        try {
          setIsLoading(true);
          const newElements: any[] = [];
          createNodes(newElements, graphDataRef.current.nodes);
          createLinks(newElements, graphDataRef.current.links);
          setElements(newElements);

          if (unanimousEnabledRef.current) {
            if (unanimousFittedFileName !== state.fileName) {
              unanimousHasFitted = false;
              unanimousLastClickedVector = "";
              unanimousSavedViewport = null;
              unanimousFittedFileName = state.fileName;
            }
            const switchedFromSuperpose =
              unanimousLastClickedVector.includes("||") &&
              !clickedVector.includes("||");
            unanimousLastClickedVector = clickedVector;

            const saved = await get("unanimous_layout");
            if (isStale()) return;

            const currentNodes = graphDataRef.current.nodes;
            const { positions, hadExisting, addedMissingCount } =
              resolveUnanimousPositions(
                currentNodes,
                graphDataRef.current.links,
                saved?.positions ?? {},
                {
                  minNodeSpacing: Math.max(
                    120,
                    Math.round(90 * curNodeSizeRef.current)
                  ),
                }
              );
            const hasValidPositions =
              currentNodes.length === 0 ||
              hasValidPresetPositions(currentNodes, positions);

            if (hadExisting && hasValidPositions) {
              const shouldFit =
                !unanimousHasFitted ||
                switchedFromSuperpose ||
                !isValidSavedViewport(unanimousSavedViewport);
              unanimousHasFitted = true;
              setCurLayout(supportedSettings.layouts.PRESET);
              setLayout((prev: any) => ({
                ...prev,
                name: supportedSettings.layouts.PRESET,
                positions,
                fit: shouldFit,
                animate: false,
              }));
              if (addedMissingCount > 0) {
                await set("unanimous_layout", {
                  ...(saved ?? {}),
                  positions,
                  layout: saved?.layout ?? lastNonPresetLayoutRef.current,
                  nodeSize: curNodeSizeRef.current,
                  opacity: myStyleRef.current[1].style.opacity,
                  color: curNodeColorRef.current,
                });
                if (isStale()) return;
              }
            } else {
              const nextLayoutName = resolveNonPresetLayout();
              if (curLayoutRef.current !== nextLayoutName) {
                setCurLayout(nextLayoutName);
              }
              unanimousHasFitted = true;
              setLayout((prev: any) => ({
                ...prev,
                name: nextLayoutName,
                positions: false,
                fit: true,
                animate: false,
              }));
            }
          } else {
            unanimousLastClickedVector = clickedVector;
            const storedKeys = await keys();
            if (isStale()) return;

            if (storedKeys.includes(clickedVector + "_layout")) {
              const applied = await applySavedGraph(isStale);
              if (isStale()) return;
              if (!applied) {
                const nextLayoutName = resolveNonPresetLayout();
                if (curLayoutRef.current !== nextLayoutName) {
                  setCurLayout(nextLayoutName);
                }
                setLayout((prev: any) => ({
                  ...prev,
                  name: nextLayoutName,
                  positions: false,
                  fit: true,
                }));
              }
            } else {
              const nextLayoutName = resolveNonPresetLayout();
              if (curLayoutRef.current !== nextLayoutName) {
                setCurLayout(nextLayoutName);
              }
              setLayout((prev: any) => ({
                ...prev,
                name: nextLayoutName,
                positions: false,
                fit: true,
              }));
            }
          }
        } catch (error) {
          if (!isStale()) {
            console.error("Error loading graph data", error);
          }
        } finally {
          if (!isStale()) {
            setIsLoading(false);
          }
        }
      },
      [clickedVector, applySavedGraph, resolveNonPresetLayout, state.fileName]
    );

    useEffect(() => {
      let cancelled = false;
      const run = async () => {
        if (cancelled) return;
        await fetchData(() => cancelled);
      };
      run();
      return () => {
        cancelled = true;
        fetchSeqRef.current += 1;
      };
    }, [graphData, clickedVector, unanimousLayoutEnabled, effectiveLambdaMode, fetchData]);

    useEffect(() => {
      const cy = cyRef.current;
      if (!cy || cy.destroyed()) return;

      cy.off("viewport", handleCyViewport);
      if (unanimousLayoutEnabled) {
        cy.on("viewport", handleCyViewport);
      }

      return () => {
        if (!cy.destroyed()) {
          cy.off("viewport", handleCyViewport);
        }
      };
    }, [unanimousLayoutEnabled, isLoading, clickedVector, handleCyViewport]);

    const layoutRender = () => {
      try {
        if (
          graphData.nodes.length === 0 &&
          layout.name === supportedSettings.layouts.CISE
        ) {
          return;
        }
        const cy = cyRef.current;
        if (!cy || cy.destroyed()) return;

        const hasNodes = cy.nodes().length > 0 || graphDataRef.current.nodes.length > 0;
        if (hasNodes && typeof cy.resize === "function") {
          cy.resize();
        }

        let effectiveLayout = layout;
        if (
          effectiveLayout.name === supportedSettings.layouts.PRESET &&
          graphDataRef.current.nodes.length > 0 &&
          !hasValidPresetPositions(
            graphDataRef.current.nodes,
            effectiveLayout.positions
          )
        ) {
          effectiveLayout = {
            ...effectiveLayout,
            name: resolveNonPresetLayout(),
            positions: false,
            fit: true,
            animate: false,
          };
        }

        const isPresetViewportRestore =
          unanimousEnabledRef.current &&
          effectiveLayout.name === supportedSettings.layouts.PRESET &&
          !effectiveLayout.fit;

        const canRestoreViewport =
          isPresetViewportRestore && isValidSavedViewport(unanimousSavedViewport);

        if (isPresetViewportRestore && !canRestoreViewport) {
          effectiveLayout = {
            ...effectiveLayout,
            fit: true,
          };
        }

        skipViewportSaveRef.current = true;
        try {
          if (canRestoreViewport && unanimousSavedViewport) {
            cy.viewport(unanimousSavedViewport);
          }
          layoutRef.current = cy.layout(effectiveLayout);
          if (layoutRef.current) {
            layoutRef.current.run();
          }
          const hasRealViewport =
            typeof cy.width === "function" &&
            typeof cy.height === "function" &&
            cy.width() > 2 &&
            cy.height() > 2;
          if (cy.nodes().length > 0 && hasRealViewport) {
            if (effectiveLayout.fit || !isViewportShowingNodes(cy)) {
              if (typeof cy.resize === "function") {
                cy.resize();
              }
              const fitPadding = Math.min(
                50,
                Math.max(0, Math.floor(Math.min(cy.width(), cy.height()) * 0.1))
              );
              if (typeof cy.fit === "function") {
                cy.fit(undefined, fitPadding);
              }
              if (unanimousEnabledRef.current) {
                const captured = captureValidViewport(cy);
                if (captured) {
                  unanimousSavedViewport = captured;
                }
              }
            }
          }
        } finally {
          skipViewportSaveRef.current = false;
        }
      } catch (error) {
        console.error("Error applying layout", error);
        actions.updateShowError({ showError: true });
      }
    };

    useEffect(() => {
      if (!isLoading) {
        layoutRender();
      }
    }, [layout, curNodeSize, elements, isLoading]);

    useEffect(() => {
      const cy = cyRef.current;
      if (!cy || cy.destroyed() || isLoading) return;
      applyCascadeClassesToCy(cy, impactResult);
    }, [impactResult, elements, isLoading]);

    useEffect(() => {
      const cy = cyRef.current;
      if (!cy || cy.destroyed() || isLoading) return;
      applyOptimizerClassesToCy(cy, optimizerResult, excludedIds);
    }, [optimizerResult, excludedIds, elements, isLoading]);

    const handleOnclickClosePanel = useCallback(() => {
      setOpenPanel(false);
    }, []);

    const saveGraph = async () => {
      try {
        const cy = cyRef.current;
        if (!cy || cy.destroyed()) {
          return false;
        }
        const nodePositions = cy.nodes().map((node) => {
          const positionObj = node.position();
          return { [node.id()]: { x: positionObj.x, y: positionObj.y } };
        });

        const graphLayout = {
          positions: [...nodePositions],
          elements: elements,
          layout: curLayout,
          nodeSize: curNodeSize,
          opacity: myStyle[1].style.opacity,
          color: curNodeColor,
        };
        await set(clickedVector + "_layout", graphLayout);
        return true;
      } catch (error) {
        console.error("Error saving node positions to IndexedDB", error);
      }
      return false;
    };

    const getGraphBlob = (type: SupportedFileType) => {
      const cy = cyRef.current;
      if (!cy || cy.destroyed()) return null;
      let blob: Blob;
      switch (type) {
        case supportedSettings.fileTypes.SVG:
          blob = new Blob([cy.svg()], {
            type: "image/svg+xml;charset=utf-8",
          });
          break;
        case supportedSettings.fileTypes.PNG:
          blob = cy.png({ output: "blob", full: true });
          break;
        case supportedSettings.fileTypes.JSON:
          blob = new Blob([JSON.stringify(cy.json())], {
            type: "application/json",
          });
          break;
        default:
          return null;
      }
      return blob;
    };

    const downloadGraph = async (type: SupportedFileType) => {
      const cy = cyRef.current;
      if (cy && !cy.destroyed()) {
        const blob = getGraphBlob(type);
        if (!blob) return;
        const baseName = sanitizeFilename(state.fileName.split(".")[0] || "graph");
        const safeVectorName = sanitizeFilename(clickedVector.replace(/\|\|/g, "_"));
        saveAs(blob, `${baseName}_${safeVectorName}.${type}`);
      }
    };

    useEffect(() => {
      return () => {
        const activeLayout = layoutRef.current;
        const cy = cyRef.current;

        if (activeLayout) {
          activeLayout.stop();
          activeLayout.removeAllListeners?.();
          layoutRef.current = null;
        }

        if (cy && !cy.destroyed()) {
          cy.stop(true, true);
        }
      };
    }, [clickedVector]);

    useEffect(() => {
      return () => {
        const activeLayout = layoutRef.current;
        const cy = cyRef.current;

        if (activeLayout) {
          activeLayout.stop();
          activeLayout.removeAllListeners?.();
          layoutRef.current = null;
        }

        if (cy && !cy.destroyed()) {
          cy.stop(true, true);
        }
        cyRef.current = null;
        initializedCyRef.current = null;
      };
    }, []);

    const stopLayout = () => {
      try {
        const activeLayout = layoutRef.current;
        const cy = cyRef.current;

        if (activeLayout) {
          activeLayout.stop();
          activeLayout.removeAllListeners?.();
          layoutRef.current = null;
        }

        if (cy && !cy.destroyed()) {
          cy.stop(true, true);
        }
      } catch (error) {
        console.error("Error stopping layout", error);
      }
    };

    const replaceNames = async () => {
      const initialCy = cyRef.current;
      if (!initialCy || initialCy.destroyed()) return;

      let nameStringMap: INamesStringMap | undefined;
      try {
        nameStringMap = await get("namesStringMap");
      } catch (error) {
        console.error("Error reading namesStringMap", error);
        return;
      }

      const currentCy = cyRef.current;
      if (
        !isMountedRef.current ||
        !currentCy ||
        currentCy.destroyed() ||
        currentCy !== initialCy
      ) {
        return;
      }
      if (!nameStringMap) return;

      currentCy.nodes().forEach(function (node) {
        const entry = safeGet(nameStringMap, node.id());
        const newName =
          showingSTRINGNames || !entry
            ? node.id()
            : entry.stringName + getMod(node.id());
        node.data("label", newName);
      });
      setShowingSTRINGNames((prev) => !prev);
    };

    const applyLayout = async (name: SupportedLayout, animate: boolean) => {
      const cy = cyRef.current;
      if (!isMountedRef.current || !cy || cy.destroyed()) return;

      if (name === supportedSettings.layouts.PRESET) {
        const applied = await applySavedGraph();
        if (!isMountedRef.current) return;
        if (!applied) {
          alert(
            "there is no saved layout. \nto save a layout open the submenu and click 'save'"
          );
          return;
        }
      } else if (
        name === supportedSettings.layouts.CISE &&
        graphDataRef.current.nodes.length === 0
      ) {
        setTimeout(() => {
          if (isMountedRef.current) alertLoading();
        }, 300);
        return;
      } else {
        setCurLayout(name);
        setLayout((prev: any) => ({
          ...prev,
          name: name,
          positions: false,
          animate: animate,
          fit: true,
        }));
      }
    };

    const applyNodeColor = (
      nodeType: "pos" | "neg",
      color: SupportedNodeColor
    ) => {
      const nextColors =
        nodeType === "pos"
          ? { ...curNodeColorRef.current, pos: color }
          : { ...curNodeColorRef.current, neg: color };

      setCurNodeColor(nextColors);

      cyRef.current?.nodes().forEach(function (node) {
        const isLambda = effectiveLambdaModeRef.current;
        const pieData = buildSeparatedPieAndBorderData(
          {
            id: node.id(),
            vectorValues: node.data("vectorValues"),
            activeVectors: node.data("activeVectors"),
            overlapCount: node.data("overlapCount"),
            signConsensus: node.data("signConsensus"),
            isActive: node.data("isActive"),
          } as ICustomNode,
          nextColors.pos,
          nextColors.neg,
          isLambda
        );
        node.data(pieData);

        node.data(
          "color",
          resolveNodeFillColor(
            node.data("isActive") !== false,
            isLambda,
            node.data("signConsensus"),
            node.data("positive") === true,
            nextColors.pos,
            nextColors.neg
          )
        );
      });
    };

    const applyNodeSize = (size: SupportedNodeSize) => {
      cyRef.current?.nodes().forEach(function (node) {
        node.data("size", (node.data("baseSize") ?? 48) * size);
      });
      setCurNodeSize(size);
      setLayout((prev: any) => ({
        ...prev,
        avoidOverlapPadding: 80 * size,
      }));
    };

    const applyOpacity = (op: SupportedOpacity) => {
      setMyStyle((prev) => updateEdgeOpacityInStyles(prev, op));
    };

    /* @ts-ignore */
    useImperativeHandle(ref, () => ({
      fetchData,
      applyLayout,
      applyNodeSize,
      applyOpacity,
      applyNodeColor,
      getGraphBlob,
      layoutRender,
      stopLayout,
    }));

    const contextMenuItems: MenuItem[] = [
      {
        label: "Layout",
        icon: faDiagramProject,
        submenu: Object.values(supportedSettings.layouts)
          .filter((option) => option !== supportedSettings.layouts.PRESET)
          .map((option) => ({
            label: option,
            icon: faDiagramProject,
            onClick: () => {
              setTimeout(() => {
                applyLayout(option, true);
              }, 100);
            },
          })),
      },
      {
        label: "Link Opacity",
        icon: faPencil,
        submenu: Object.entries(supportedSettings.opacities).map(
          ([key, value]) => ({
            label: key,
            icon: faPencil,
            onClick: () => {
              applyOpacity(value);
            },
          })
        ),
      },
      {
        label: "Node Size",
        icon: faUpRightAndDownLeftFromCenter,
        submenu: Object.entries(supportedSettings.nodeSizes).map(
          ([key, value]) => ({
            label: key,
            icon:
              value > 1
                ? faUpRightAndDownLeftFromCenter
                : value < 1
                ? faDownLeftAndUpRightToCenter
                : faExpand,
            onClick: () => {
              applyNodeSize(value);
            },
          })
        ),
      },
      {
        label: "Node Color",
        icon: faBrush,
        submenu: [
          {
            label: "positive",
            icon: faPlus,
            submenu: Object.entries(supportedSettings.nodeColors).map(
              ([key, value]) => ({
                label: key,
                icon: faBrush,
                onClick: () => {
                  applyNodeColor("pos", value);
                },
              })
            ),
          },
          {
            label: "negetive",
            icon: faMinus,
            submenu: Object.entries(supportedSettings.nodeColors).map(
              ([key, value]) => ({
                label: key,
                icon: faBrush,
                onClick: () => {
                  applyNodeColor("neg", value);
                },
              })
            ),
          },
        ],
      },
      {
        label: "Download",
        icon: faDownload,
        submenu: Object.values(supportedSettings.fileTypes).map((option) => ({
          label: option,
          icon: faDownload,
          onClick: () => downloadGraph(option),
        })),
      },
      {
        label: showingSTRINGNames
          ? "show original names"
          : "show STRING names",
        icon: faEye,
        onClick: () => replaceNames(),
      },
      {
        label: "save",
        icon: faFloppyDisk,
        onClick: () => {
          saveGraph();
        },
      },
      {
        label: "load",
        icon: faSpinner,
        onClick: () => {
          applyLayout(supportedSettings.layouts.PRESET, true);
        },
      },
    ];

    return (
      <div className="graph-container">
        {isLoading ? (
          <div>Loading...</div>
        ) : (
          <>
            {openPanel && (
              <Panel
                node={selectedNode}
                drugs={drugs_ref.current}
                organism={state.organism}
                onClickClose={handleOnclickClosePanel}
                impactResult={impactResult}
                impactLoading={impactLoading}
                impactError={impactError}
                blockedSeeds={blockedSeeds}
                blockedSeedVectorsMap={blockedSeedVectorsMap}
                onAddBlockedSeed={onAddBlockedSeed}
                onRemoveBlockedSeed={onRemoveBlockedSeed}
                onSimulateImpact={onSimulateImpact}
                onClearImpact={onClearImpact}
                optimizerResult={optimizerResult}
                excludedIds={excludedIds}
                onToggleExcludeNode={onToggleExcludeNode}
              />
            )}
            {openContextMenu && (
              <ContextMenu
                position={menuPosition}
                depth={0}
                items={contextMenuItems}
              />
            )}
            <CytoscapeComponent
              elements={elements}
              layout={layout}
              style={{ width: "100%", height: "100%" }}
              stylesheet={myStyle}
              cy={handleCyInit}
              wheelSensitivity={0.1}
            />
          </>
        )}
      </div>
    );
  }
);

export default CytoscapejsComponentself;
