import React, { useEffect, useState, useRef, useImperativeHandle, forwardRef } from "react";
import { useStateMachine } from "little-state-machine";
import { updateIsLoading, updateShowError } from "../common/UpdateActions";
import { getMany } from 'idb-keyval';
import "../styles/SaveData.css";
import ButtonsBar from "../bars/FormNavigateBar";
import { IButtonConfig, nameStatus, replaceNameStatus } from "../@types/props";
import { write, utils } from "xlsx";
import { INamesStringMap } from "../@types/global";

import { getMod } from "../common/Helpers";
import { formatPropagationPath } from "../common/impact";
import {
    hasOwn,
    isSafeKey,
    safeGet,
    safeSet,
    sanitizeFilename,
    sanitizeSpreadsheetCell,
} from "../common/safeObject";
import { ImpactResponse } from "../@types/impact";
import { OptimizerModeResult, OptimizerResponse } from "../@types/optimizer";
import { NO_STRING_ID, SAVED_NAMES_COLUMN_TITLE, SAVED_NUMERIC_COLUMN_PREFIX_TITLE, SAVED_ORGANISM_TITLE, SAVED_STRING_ID_TITLE, SAVED_STRING_NAME_TITLE, SAVED_STRING_SCORE_THRESHOLD_TITLE } from "../Constants";

function sanitizeRow(row: unknown[]): unknown[] {
    return row.map(sanitizeSpreadsheetCell);
}

/**
 * Builds sanitized Excel sheet rows for a perturbation cascade impact simulation.
 */
export function buildImpactSheetRows(impactResult: ImpactResponse): unknown[][] {
    const rows: unknown[][] = [
        ["Seeds", (impactResult.seeds ?? []).join(", ")],
        ["Propagation Mode", impactResult.params?.propagation_mode ?? ""],
        ["Max Hops", impactResult.params?.max_hops ?? ""],
        ["Gamma", impactResult.params?.gamma ?? ""],
        ["Min Impact", impactResult.params?.min_impact ?? ""],
        ["Collapse Score (%)", impactResult.collapseScore],
        ["Impacted Count", impactResult.impactedCount],
        ["Impacted Weight", impactResult.impactedWeight],
        ["Total Active Weight", impactResult.totalActiveWeight],
        ["Active Blocked Count", impactResult.activeBlockedCount ?? ""],
        ["Total Active Nodes", impactResult.totalActiveCount ?? ""],
        ["Active Blocked (%)", impactResult.activeBlockedPct ?? ""],
        [],
        ["Node ID", "Hop", "Impact", "Weight", "Propagation Path"],
    ];

    const nodes = Object.values(impactResult.impactedByNode ?? {}).sort(
        (a, b) => a.hop - b.hop || b.impact - a.impact || a.id.localeCompare(b.id)
    );
    for (const node of nodes) {
        rows.push([
            node.id,
            node.hop,
            node.impact,
            node.weight,
            formatPropagationPath(node.path),
        ]);
    }

    return rows.map(sanitizeRow);
}

/**
 * Builds sanitized Excel sheet rows for a dual-mode target optimizer result.
 */
export function buildOptimizerSheetRows(optimizerResult: OptimizerResponse): unknown[][] {
    const rows: unknown[][] = [
        ["Propagation Mode", optimizerResult.params?.propagation_mode ?? ""],
        ["Max Targets (k)", optimizerResult.params?.max_targets ?? ""],
        ["Max Hops", optimizerResult.params?.max_hops ?? ""],
        ["Gamma", optimizerResult.params?.gamma ?? ""],
        ["Min Impact", optimizerResult.params?.min_impact ?? ""],
        ["Excluded IDs", (optimizerResult.params?.excluded_ids ?? []).join(", ")],
        ["Node Count", optimizerResult.nodeCount],
        ["Active Node Count", optimizerResult.activeNodeCount ?? ""],
        ["Inactive Node Count", optimizerResult.inactiveNodeCount ?? ""],
        ["Druggable Node Count", optimizerResult.druggableNodeCount],
        ["Total Active Weight", optimizerResult.totalActiveWeight],
        ["Unconstrained Collapse Score (%)", optimizerResult.unconstrained.collapseScore],
        ["Unconstrained Target Count", optimizerResult.unconstrained.targetCount],
        ["Unconstrained Impacted Count", optimizerResult.unconstrained.impactedCount],
        ["Unconstrained Active Blocked Count", optimizerResult.unconstrained.activeBlockedCount ?? ""],
        ["Unconstrained Active Blocked (%)", optimizerResult.unconstrained.activeBlockedPct ?? ""],
        ["Unconstrained Impacted Weight", optimizerResult.unconstrained.impactedWeight],
        ["Unconstrained Solver", optimizerResult.unconstrained.solver],
        [
            "Druggable-Constrained Collapse Score (%)",
            optimizerResult.druggableConstrained.collapseScore,
        ],
        [
            "Druggable-Constrained Target Count",
            optimizerResult.druggableConstrained.targetCount,
        ],
        [
            "Druggable-Constrained Impacted Count",
            optimizerResult.druggableConstrained.impactedCount,
        ],
        [
            "Druggable-Constrained Active Blocked Count",
            optimizerResult.druggableConstrained.activeBlockedCount ?? "",
        ],
        [
            "Druggable-Constrained Active Blocked (%)",
            optimizerResult.druggableConstrained.activeBlockedPct ?? "",
        ],
        [
            "Druggable-Constrained Impacted Weight",
            optimizerResult.druggableConstrained.impactedWeight,
        ],
        [
            "Druggable-Constrained Solver",
            optimizerResult.druggableConstrained.solver,
        ],
        [
            "Druggability Gap Collapse Score Delta (%)",
            optimizerResult.druggabilityGap.collapseScoreDelta,
        ],
        [
            "Druggability Gap Target Count Delta",
            optimizerResult.druggabilityGap.targetCountDelta,
        ],
        [],
        [
            "Mode",
            "Rank",
            "Target ID",
            "Weight",
            "Solo Collapse (%)",
            "Marginal Collapse (%)",
            "Drug Count",
            "Drug IDs",
        ],
    ];

    const modeSections: Array<[string, OptimizerModeResult]> = [
        ["Unconstrained", optimizerResult.unconstrained],
        ["Druggable-Constrained", optimizerResult.druggableConstrained],
    ];
    for (const [modeLabel, mode] of modeSections) {
        mode.targets.forEach((target, index) => {
            rows.push([
                modeLabel,
                index + 1,
                target.id,
                target.weight,
                target.soloCollapseScore,
                target.marginalCollapsePct,
                target.drugCount,
                (target.drugIds ?? []).join(", "),
            ]);
        });
    }

    rows.push([]);
    rows.push([
        "Dropped Target ID",
        "Reason",
        "Drug Count",
        "Marginal Collapse (%)",
        "Solo Collapse (%)",
        "Weight",
    ]);
    for (const dropped of optimizerResult.druggabilityGap.droppedKeyTargets) {
        rows.push([
            dropped.id,
            dropped.reason,
            dropped.drugCount,
            dropped.marginalCollapsePct,
            dropped.soloCollapseScore,
            dropped.weight,
        ]);
    }

    return rows.map(sanitizeRow);
}

function formatThresholdCell(value: unknown): string {
    if (typeof value === "number" && Number.isFinite(value)) {
        return String(value);
    }
    return String(sanitizeSpreadsheetCell(value ?? ""));
}

export type ExportSheetKey = "Sheet1" | "Sheet2" | "Sheet3" | "Impact" | "Optimizer";

const SaveData = forwardRef((props, ref) => {

    const { state, actions } = useStateMachine({
        updateIsLoading,
        updateShowError,
    });

    const [replacementMap, setReplacementMap] = useState<{ [key: string]: replaceNameStatus }>(() => Object.create(null));
    const [unMatchedMap, setUnMatchedMap] = useState<{ [key: string]: nameStatus }>(() => Object.create(null));
    const hasImpact = Boolean(state.impactResult);
    const hasOptimizer = Boolean(state.optimizerResult);
    const [selectedSheets, setSelectedSheets] = useState<Record<ExportSheetKey, boolean>>(() => ({
        Sheet1: true,
        Sheet2: true,
        Sheet3: true,
        Impact: hasImpact,
        Optimizer: hasOptimizer,
    }));
    const userToggledOptionalRef = useRef<{ Impact: boolean; Optimizer: boolean }>({
        Impact: false,
        Optimizer: false,
    });
    const prevAvailabilityRef = useRef<{ Impact: boolean; Optimizer: boolean }>({
        Impact: hasImpact,
        Optimizer: hasOptimizer,
    });
    const [exportError, setExportError] = useState<string | null>(null);

    useEffect(() => {
        const prev = prevAvailabilityRef.current;
        const impactAppeared = !prev.Impact && hasImpact;
        const optimizerAppeared = !prev.Optimizer && hasOptimizer;
        prevAvailabilityRef.current = {
            Impact: hasImpact,
            Optimizer: hasOptimizer,
        };

        if (!impactAppeared && !optimizerAppeared) return;

        setSelectedSheets((curr) => {
            const nextImpact =
                impactAppeared && !userToggledOptionalRef.current.Impact
                    ? true
                    : curr.Impact;
            const nextOptimizer =
                optimizerAppeared && !userToggledOptionalRef.current.Optimizer
                    ? true
                    : curr.Optimizer;
            if (nextImpact === curr.Impact && nextOptimizer === curr.Optimizer) {
                return curr;
            }
            return {
                ...curr,
                Impact: nextImpact,
                Optimizer: nextOptimizer,
            };
        });
    }, [hasImpact, hasOptimizer]);

    async function getMainContent(){
        const headersValues = columnsToRows<any>(await getMany(state.vectorsHeaders.map((header) => header + "_data")));
        const [namesStringMap, proteinsNames] = await getMany(["namesStringMap", "proteinsNames"]);

        let content: unknown[][] = [
            [state.idHeader, SAVED_STRING_NAME_TITLE, SAVED_STRING_ID_TITLE]
                .concat(state.vectorsHeaders)
                .map(sanitizeSpreadsheetCell),
        ];

        const safeNamesStringMap =
            namesStringMap && typeof namesStringMap === "object"
                ? (namesStringMap as INamesStringMap)
                : {};
        const safeProteinsNames = Array.isArray(proteinsNames)
            ? (proteinsNames as string[])
            : [];

        safeProteinsNames.forEach((name, index) => {
            const unMatchedEntry = safeGet(unMatchedMap, name);
            if (unMatchedEntry?.accepted) return;
            const match = safeGet(safeNamesStringMap, name);

            let orgName = name;
            let orgSTRINGname =
                match && typeof match === "object" && "stringName" in match
                    ? String(match.stringName ?? "")
                    : "";
            let orgSTRINGId =
                match && typeof match === "object" && "stringId" in match && match.stringId !== undefined && match.stringId !== null
                    ? String(match.stringId)
                    : "";

            if (orgSTRINGId === String(NO_STRING_ID)) {
                orgSTRINGname = "";
                orgSTRINGId = "";
            }

            const replacementEntry = safeGet(replacementMap, name);
            if (replacementEntry?.accepted) {
                orgName = replacementEntry.string_name;
            }

            content.push(
                [orgName, orgSTRINGname, orgSTRINGId, ...(headersValues[index] ?? [])].map(
                    sanitizeSpreadsheetCell
                )
            );
        });
        return content;
    }

    function getThresholdsContent(){
        let content = [
            ['Threshold\\Header']
                .concat(state.vectorsHeaders)
                .map((cell) => String(sanitizeSpreadsheetCell(cell))),
        ];

        const posThresh = state.vectorsHeaders.map((header) => {
            const t = safeGet(state.thresholds, header);
            return t !== undefined ? formatThresholdCell(t.pos) : "";
        });
        content.push(["Positive Threshold"].concat(posThresh));

        const negThresh = state.vectorsHeaders.map((header) => {
            const t = safeGet(state.thresholds, header);
            return t !== undefined ? formatThresholdCell(t.neg) : "";
        });
        content.push(["Negative Threshold"].concat(negThresh));

        return content;
    }

    function getMetaDataContent(){
        let content = [[SAVED_STRING_SCORE_THRESHOLD_TITLE, String(sanitizeSpreadsheetCell(String(state.scoreThreshold)))]];

        content.push([
            SAVED_ORGANISM_TITLE,
            String(sanitizeSpreadsheetCell(String(state.organism.label))),
            String(sanitizeSpreadsheetCell(String(state.organism.value))),
        ]);

        content.push([SAVED_NUMERIC_COLUMN_PREFIX_TITLE, String(sanitizeSpreadsheetCell(String(state.vectorsPrefix)))]);

        content.push([SAVED_NAMES_COLUMN_TITLE, String(sanitizeSpreadsheetCell(String(state.idHeader)))]);

        return content;
    }

    useImperativeHandle(ref, () => ({
        getFormData: async () => {
            const includeSheet1 = selectedSheets.Sheet1;
            const includeSheet2 = selectedSheets.Sheet2;
            const includeSheet3 = selectedSheets.Sheet3;
            const includeImpact = selectedSheets.Impact && Boolean(state.impactResult);
            const includeOptimizer = selectedSheets.Optimizer && Boolean(state.optimizerResult);

            if (!includeSheet1 && !includeSheet2 && !includeSheet3 && !includeImpact && !includeOptimizer) {
                setExportError("Please select at least one sheet to export.");
                return;
            }
            setExportError(null);

            actions.updateIsLoading({ isLoading: true });
            try {
                const workbook = utils.book_new();
                if (includeSheet1) {
                    const mainContent = await getMainContent();
                    const worksheet = utils.aoa_to_sheet(mainContent);
                    utils.book_append_sheet(workbook, worksheet, "Sheet1");
                }
                if (includeSheet2) {
                    const thresholdsContent = getThresholdsContent();
                    const worksheet2 = utils.aoa_to_sheet(thresholdsContent);
                    utils.book_append_sheet(workbook, worksheet2, "Sheet2");
                }
                if (includeSheet3) {
                    const metaDataContent = getMetaDataContent();
                    const worksheet3 = utils.aoa_to_sheet(metaDataContent);
                    utils.book_append_sheet(workbook, worksheet3, "Sheet3");
                }
                if (includeImpact && state.impactResult) {
                    const impactSheet = utils.aoa_to_sheet(
                        buildImpactSheetRows(state.impactResult)
                    );
                    utils.book_append_sheet(workbook, impactSheet, "Impact");
                }
                if (includeOptimizer && state.optimizerResult) {
                    const optimizerSheet = utils.aoa_to_sheet(
                        buildOptimizerSheetRows(state.optimizerResult)
                    );
                    utils.book_append_sheet(workbook, optimizerSheet, "Optimizer");
                }

                // Create a Blob from the workbook
                const file = write(workbook, { bookType: "xlsx", type: "array" });
                const blob = new Blob([file], { type: "application/octet-stream" });
            
                // Create a download link and click it programmatically
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                try {
                    a.href = url;
                    a.download = `${sanitizeFilename((state.fileName ?? "data").split('.')[0])}.xlsx`;
                    document.body.appendChild(a);
                    a.click();
                } finally {
                    if (a.parentNode === document.body) {
                        document.body.removeChild(a);
                    }
                    URL.revokeObjectURL(url);
                }
            } finally {
                actions.updateIsLoading({ isLoading: false });
            }
        }
    }));

    function columnsToRows<T>(columns: (ArrayLike<T> | undefined)[]): T[][] {
        const isColumnArrayLike = (c: ArrayLike<T> | undefined): c is ArrayLike<T> =>
            Array.isArray(c) || (ArrayBuffer.isView(c) && "length" in c);
        const rowCount = columns.reduce(
            (max, c) => (isColumnArrayLike(c) ? Math.max(max, c.length) : max),
            0
        );
        if (rowCount === 0) return [];

        const rows = Array.from({ length: rowCount }, () => Array(columns.length));

        for (let col = 0; col < columns.length; col++) {
            const column = columns[col];
            if (!isColumnArrayLike(column)) continue;
            for (let row = 0; row < column.length; row++) {
                rows[row][col] = column[row];
            }
        }

        return rows;
    }

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            actions.updateIsLoading({ isLoading: true });
            try {
                await getData();
            } catch (err) {
                console.error("Failed to load SaveData:", err);
                if (!cancelled) {
                    actions.updateShowError({ showError: true });
                }
            } finally {
                actions.updateIsLoading({ isLoading: false });
            }
        };
        load();
        return () => {
            cancelled = true;
        };
    }, []);

    const getData = async() => {

        let altmap: { [key: string]: replaceNameStatus } = Object.create(null);
        let manmap: { [key: string]: replaceNameStatus } = Object.create(null);
        let unMatched: { [key: string]: nameStatus } = Object.create(null);

        const [suggestionsObj, namesStringMap] = await getMany(["suggestionsObj", "namesStringMap"]);
        if (!namesStringMap || typeof namesStringMap !== "object") {
            setReplacementMap(Object.create(null));
            setUnMatchedMap(Object.create(null));
            return;
        }

        const altMatch =
            suggestionsObj &&
            typeof suggestionsObj === "object" &&
            suggestionsObj.alternative_match &&
            typeof suggestionsObj.alternative_match === "object"
                ? suggestionsObj.alternative_match
                : null;
        const noMatchList: string[] =
            suggestionsObj &&
            typeof suggestionsObj === "object" &&
            Array.isArray(suggestionsObj.no_match)
                ? suggestionsObj.no_match
                : [];

        for (const [name, match] of Object.entries(namesStringMap as INamesStringMap)) {
            if (!isSafeKey(name)) continue;
            if (match === undefined || match === null || typeof match !== "object" || !("stringName" in match) || !("stringId" in match)) continue;

            const mod = getMod(name);
            if (altMatch && hasOwn(altMatch, name)) {
                safeSet(altmap, name, { string_name: match.stringName + mod, string_id: match.stringId, accepted: false } as replaceNameStatus);
            } else if (noMatchList.includes(name) && match.stringId !== NO_STRING_ID) {
                safeSet(manmap, name, {string_name: match.stringName + mod, string_id: match.stringId, accepted: false} as replaceNameStatus);
            }
            else if (match.stringId === NO_STRING_ID) {
                safeSet(unMatched, name, {accepted: false} as nameStatus);
            }
        }

        console.log(altmap);
        console.log(manmap);
        console.log(unMatched);
        let replacementMap: { [key: string]: replaceNameStatus } = Object.assign(Object.create(null), manmap, altmap);
        console.log(replacementMap);

        setReplacementMap(replacementMap);
        setUnMatchedMap(unMatched);

    }

    const handleformAllAction = (setFunc: React.Dispatch<React.SetStateAction<{ [key: string]: any }>>, map: { [key: string]: any}, status: boolean) => {
        setFunc(applyAll(map, status));
    }

    const applyAll = (map: { [key: string]: any}, status: boolean) => {
        const newMap: { [key: string]: any } = Object.create(null);
        for (const [key, value] of Object.entries(map)) {
            if (!isSafeKey(key)) continue;
            safeSet(newMap, key, {...value, accepted: status});
        }
        return newMap;
    }

    // formbool helps distinguish between the form for replacement names and the form for unMatched names
    const renderButtonBar = (replaceForm: boolean) => {
        const reset: IButtonConfig = {
          label: "Reset",
          type: "button",
          className: "btn btn--outline btn--medium",
          onClick: () => {
            console.log("Reset " + replaceForm? "replace form":"unused form");
            handleformAllAction(replaceForm? setReplacementMap: setUnMatchedMap, replaceForm? replacementMap: unMatchedMap, false);
          },
        };

        const replaceAll: IButtonConfig = {
          label: replaceForm? "Replace All" : "Remove All",
          type: "button",
          className: "btn btn--outline btn--medium",
          onClick: () => {
            console.log("mark all " + replaceForm? "replace form":"unused form");
            handleformAllAction(replaceForm? setReplacementMap: setUnMatchedMap, replaceForm? replacementMap: unMatchedMap, true);
          },
        };
        
        return <ButtonsBar buttons={[reset, replaceAll]} formId="saveDataForm"/>;
    }

    const changeStatus = (name: string, match: nameStatus, map: { [key: string]: nameStatus }, setMap: React.Dispatch<React.SetStateAction<any>>) => {
        if (!isSafeKey(name)) return;
        const updatedMap = Object.assign(Object.create(null), map);
        safeSet(updatedMap, name, {
            ...match,
            accepted: !match.accepted
        });
        setMap(updatedMap);
    }

    const renderAltMap = (name: string, match: replaceNameStatus | nameStatus, index: number) => {

        const isReplace = "string_name" in match;

        const nameClass = isReplace ? "replaceName" : "unMatchedName";
        const orgNameStatusClass = match.accepted ? " cancledOriginalName" : " originalName";
        const StringNameStatusClass = match.accepted ? " chosenSTRINGName" : " STRINGName";

        const map = isReplace ? replacementMap : unMatchedMap;
        const setMap = isReplace ? setReplacementMap : setUnMatchedMap;

        const att = {
            orgNameClass: nameClass.concat(orgNameStatusClass),
            StringNameClass: nameClass.concat(StringNameStatusClass),
            btnClass: isReplace? "ItemBtn" : "ItemBtn removeBtn",
            acceptedBtnSymbol: String.fromCharCode(8635),
            notAcceptedBtnSymbol: isReplace? String.fromCharCode(8594): String.fromCharCode(0x274C),
        }

        return (
            <div key={index} className="ItemContainer">
                <div className={att.orgNameClass}>{name}</div>
                <button type="button" className={att.btnClass} onClick={() => changeStatus(name, match, map, setMap)}>{match.accepted? att.acceptedBtnSymbol : att.notAcceptedBtnSymbol}</button>
                {isReplace && <div className={att.StringNameClass}>{match.string_name}</div>}
            </div>
        )
    }

    const toggleExportSheet = (key: ExportSheetKey) => {
        setExportError(null);
        if (key === "Impact" || key === "Optimizer") {
            userToggledOptionalRef.current[key] = true;
        }
        setSelectedSheets((prev) => ({
            ...prev,
            [key]: !prev[key],
        }));
    };

    const showReimportWarning =
        !selectedSheets.Sheet1 || !selectedSheets.Sheet2 || !selectedSheets.Sheet3;

    return (
        <div className="saveData">
            <div className="SectionWrapper">
                <div className="SectionTitle">
                    <label>Select Sheets to Export</label>
                </div>
                <div className="SectionContent" style={{ padding: "10px 14px" }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "14px", alignItems: "center" }}>
                        {(
                            [
                                { key: "Sheet1", label: "Sheet1 (Main Data)", disabled: false },
                                { key: "Sheet2", label: "Sheet2 (Thresholds)", disabled: false },
                                { key: "Sheet3", label: "Sheet3 (Metadata)", disabled: false },
                                {
                                    key: "Impact",
                                    label: state.impactResult
                                        ? "Impact (Cascade Simulation)"
                                        : "Impact (run Cascade Impact Simulation to enable)",
                                    disabled: !state.impactResult,
                                },
                                {
                                    key: "Optimizer",
                                    label: state.optimizerResult
                                        ? "Optimizer (Target Optimizer)"
                                        : "Optimizer (run Target Optimizer to enable)",
                                    disabled: !state.optimizerResult,
                                },
                            ] as Array<{ key: ExportSheetKey; label: string; disabled: boolean }>
                        ).map((item) => (
                            <label
                                key={item.key}
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "6px",
                                    cursor: item.disabled ? "not-allowed" : "pointer",
                                    opacity: item.disabled ? 0.6 : 1,
                                }}
                            >
                                <input
                                    type="checkbox"
                                    checked={item.disabled ? false : selectedSheets[item.key]}
                                    disabled={item.disabled}
                                    onChange={() => toggleExportSheet(item.key)}
                                />
                                <span>{item.label}</span>
                            </label>
                        ))}
                    </div>
                    {showReimportWarning && (
                        <div
                            role="alert"
                            style={{
                                marginTop: "10px",
                                padding: "8px 10px",
                                backgroundColor: "#fffbeb",
                                border: "1px solid #f59e0b",
                                borderRadius: "4px",
                                color: "#92400e",
                                fontSize: "13px",
                            }}
                        >
                            Warning: FileUploadS.tsx reads Sheet1 ([0]), Sheet2 ([1]), and Sheet3 ([2]) positionally. All three core sheets are required to re-import the exported .xlsx file.
                        </div>
                    )}
                    {exportError && (
                        <p className="detail-error" role="alert" style={{ marginTop: "8px" }}>
                            {exportError}
                        </p>
                    )}
                </div>
            </div>
            <div className="SectionWrapper">
                <div className="SectionTitle">
                    <label>Replace Matched Names</label>
                </div>
                <div className="SectionContent">
                    <form id="saveDataForm1">
                        {Object.entries(replacementMap).map(([name, match], index) => renderAltMap(name, match, index))}
                    </form>
                </div>
                <div className="SectionFooter">
                    {renderButtonBar(true)}
                </div>
            </div>
            <div className="SectionWrapper">
                <div className="SectionTitle">
                    <label>Remove Unmatched Names</label>
                </div>
                <div className="SectionContent">
                    <form id="saveDataForm2">
                        {Object.entries(unMatchedMap).map(([name, match], index) => renderAltMap(name, match, index))}
                    </form>
                </div>
                <div className="SectionFooter">
                    {renderButtonBar(false)}
                </div>
            </div>
        </div>
    )
});

export default SaveData;