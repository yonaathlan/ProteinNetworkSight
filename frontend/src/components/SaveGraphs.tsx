import React, { useEffect, useState, useImperativeHandle, forwardRef, useRef } from "react";
import { useStateMachine } from "little-state-machine";
import { updateIsLoading, updateShowError, updateThresholds, updateTooManyModal } from "../common/UpdateActions";
import { get, setMany, update } from 'idb-keyval';
import WindowedSelect from "react-windowed-select";
import { GraphDataMem, ICustomAllGraphData, ICustomGraphData } from "../@types/graphs";
import CytoscapejsComponentself from "../components/Cytoscapejs";
import "../styles/SaveGraphs.css";
import "../styles/TooManyModal.css";
import { graphRef } from "../@types/props";
import { GraphSettings, GraphsStatus, getWindowSelectItem } from "../common/GraphSettings";
import { copySettings, baseDownloadAllGraphSetting, supportedSettings, getWindowSelectItemByValue } from "../common/GraphSettings";
import {
  Missing,
  threshMap,
} from "../@types/global";
import JSZip from "jszip";
import LoadingBarComponent from "./LoadingBar";
import TooManyModal from "./tooManyPopUp";

import { getGraphOfVector } from '../common/Helpers';
import { isSafeKey, safeGet, safeSet, sanitizeFilename } from "../common/safeObject";

type FileEntry = {
  filename: string;
  blob: Blob;
};


enum BuildPhase {
  IDLE,
  APPLY_SETTINGS,
  APPLY_POS_COLOR,
  APPLY_NEG_COLOR,
  APPLY_OPACITY,
  APPLY_NODE_SIZE,
  APPLY_POSITIONS,
  WAIT_FOR_LAYOUT,
  SAVE
}

const presetOption = getWindowSelectItem('layouts', 'PRESET');

const SaveGraphs = forwardRef((props, ref) => {
    const { state, actions } = useStateMachine({
        updateIsLoading,
        updateShowError,
        updateThresholds,
        updateTooManyModal
    });

    const [applyAllStatus, setApplyAllStatus] = useState<GraphSettings>(copySettings(baseDownloadAllGraphSetting, false));
    const [graphsStatus, setGraphsStatus] = useState<GraphsStatus>(() => Object.create(null));
    const [usePresetWhenPossible, setUsePresetWhenPossible] = useState<boolean>(false);

    const initialVector = state.vectorsHeaders?.[0];
    const initialThresholds = initialVector
        ? safeGet(state.thresholds, initialVector)
        : undefined;
    const [thresholds, setThresholds] = useState<threshMap>({
        pos: initialThresholds?.pos ?? 0,
        neg: initialThresholds?.neg ?? 0,
    });

    const [currGraphBuildIdx, setCurrGraphBuildIdx] = useState<number | null>(null);
    const [currGraphData, setCurrGraphData] = useState<ICustomGraphData | null>(null);
    const [currGraphRef, setCurrGraphRef] = useState<graphRef>(React.createRef<graphRef>() as graphRef);

    const allGraphData = useRef<ICustomAllGraphData>(Object.create(null));
    const graphIdxRef = useRef<number>(0);
    const phaseRef = useRef<BuildPhase>(BuildPhase.IDLE);
    const pausedForTooManyRef = useRef<boolean>(false);
    const numApplyedRef = useRef<number>(0);
    const blobsRef = useRef<(Blob | null)[]>([]);

    const getData = async () => {
        let newGraphStatus: GraphsStatus = Object.create(null);

        for (const header of state.vectorsHeaders) {
            if (!isSafeKey(header)) continue;
            let graphLayout = await get(header + "_layout");
            const statusEntry = copySettings(baseDownloadAllGraphSetting, Boolean(graphLayout));
            if (graphLayout) {
                console.log("found layout for " + header + " in memory");
                if (graphLayout.layout === supportedSettings.layouts.PRESET) {
                    statusEntry.Layout.options.push(presetOption);
                }

                const layoutOption = getWindowSelectItemByValue('layouts', graphLayout.layout);
                const nodeSizeOption = getWindowSelectItemByValue('nodeSizes', graphLayout.nodeSize);
                const opacityOption = getWindowSelectItemByValue('opacities', graphLayout.opacity);
                const posNodeColorOption = getWindowSelectItemByValue('nodeColors', graphLayout.color.pos);
                const negNodeColorOption = getWindowSelectItemByValue('nodeColors', graphLayout.color.neg);

                statusEntry.Layout.saved = layoutOption || statusEntry.Layout.default;
                statusEntry.NodeSize.saved = nodeSizeOption || statusEntry.NodeSize.default;
                statusEntry.Opacity.saved = opacityOption || statusEntry.Opacity.default;
                statusEntry.PosNodeColor.saved = posNodeColorOption || statusEntry.PosNodeColor.default;
                statusEntry.NegNodeColor.saved = negNodeColorOption || statusEntry.NegNodeColor.default;

                statusEntry.Layout.current = statusEntry.Layout.saved;
                statusEntry.NodeSize.current = statusEntry.NodeSize.saved;
                statusEntry.Opacity.current = statusEntry.Opacity.saved;
                statusEntry.PosNodeColor.current = statusEntry.PosNodeColor.saved;
                statusEntry.NegNodeColor.current = statusEntry.NegNodeColor.saved;

            }
            else{
                console.log("no layout for " + header + " in memory");
                statusEntry.Layout.current = statusEntry.Layout.default;
                statusEntry.NodeSize.current = statusEntry.NodeSize.default;
                statusEntry.Opacity.current = statusEntry.Opacity.default;
                statusEntry.PosNodeColor.current = statusEntry.PosNodeColor.default;
                statusEntry.NegNodeColor.current = statusEntry.NegNodeColor.default;
            }
            statusEntry.fileType.current = statusEntry.fileType.default;
            safeSet(newGraphStatus, header, statusEntry);
        }

        console.log("graphs status: ", newGraphStatus);

        setGraphsStatus(newGraphStatus);
    }

    function kickOffBuild() {
        console.log("kickOffBuild");
        const vector = state.vectorsHeaders[graphIdxRef.current];
        if (!vector) return;
        const vecThreshArg = safeGet(state.thresholds, vector) ?? { pos: 0, neg: 0 };
        getGraphOfVector(
            vector,
            vecThreshArg,
            state.scoreThreshold,
            (safeGet(state.tooManyModal, vector) ?? 0) < 0,
            handleData,
            handleError,
            safeGet(state.normalization, vector) ?? "none",
            safeGet(state.normalizationParams, vector)
        ).then((res) => {
            if (typeof res === "number") {
                console.log("too many modal: " + res);
                console.log(vector);
                pausedForTooManyRef.current = true;
                const nextTooMany = { ...state.tooManyModal };
                safeSet(nextTooMany, vector, res);
                actions.updateTooManyModal({ tooManyModal: nextTooMany });
                const vecThresh = safeGet(state.thresholds, vector);
                setThresholds(vecThresh ? { ...vecThresh } : { pos: 0, neg: 0 });
                return;
            }
    
            res = res as GraphDataMem;
    
            if (res.graphData) {
                console.log("graph data: ", res.graphData);
                safeSet(allGraphData.current, vector, res.graphData);
                phaseRef.current = BuildPhase.APPLY_SETTINGS;
                setCurrGraphRef(React.createRef<graphRef>() as graphRef);
                setCurrGraphData(res.graphData);
                setCurrGraphBuildIdx(graphIdxRef.current);
                const vecThresh = safeGet(state.thresholds, vector);
                if (vecThresh) {
                    setThresholds(vecThresh);
                }
            }
        });
    }

    function handleData(jsonString: string) {
        const tempGraphData: ICustomGraphData = JSON.parse(jsonString);
        const vector = state.vectorsHeaders[graphIdxRef.current];
        update(vector + "_graph", (oldValue) => {
            return {
            ...oldValue,
            graphData: tempGraphData,
            };
        });

        if (vector) {
            safeSet(allGraphData.current, vector, tempGraphData);
        }
        phaseRef.current = BuildPhase.APPLY_SETTINGS;
        setCurrGraphRef(React.createRef<graphRef>() as graphRef);
        setCurrGraphData(tempGraphData);
        setCurrGraphBuildIdx(graphIdxRef.current);
        const vecThresh = safeGet(state.thresholds, vector);
        if (vecThresh) {
            setThresholds(vecThresh);
        }
    }

    useImperativeHandle(ref, () => ({
        getFormData: async () => {
            pausedForTooManyRef.current = false;
            if (state.vectorsHeaders.length === 0) {
                actions.updateIsLoading({ isLoading: false });
                return;
            }
            actions.updateIsLoading({ isLoading: true });

            console.log("starting process")
            blobsRef.current = new Array(state.vectorsHeaders.length).fill(null);
            graphIdxRef.current = 0;
            kickOffBuild();
        }
    }));

    useEffect(() => {
        getData();
    }, [])

    const finishAllGraphs = () => {
        zipBlobs(
            blobsRef.current.map((blob, i) => {
                const vecHeader = state.vectorsHeaders[i];
                const vecStatus = vecHeader ? safeGet(graphsStatus, vecHeader) : undefined;
                const ext =
                    vecStatus?.fileType?.current?.value ??
                    vecStatus?.fileType?.default?.value ??
                    "png";
                const safeBase = sanitizeFilename(vecHeader ?? `graph_${i}`);
                const safeExt = sanitizeFilename(String(ext));
                return {
                    filename: `${safeBase}.${safeExt}`,
                    blob: blob as Blob
                };
            })
        ).then((zipBlob) => {
            const url = URL.createObjectURL(zipBlob);
            try {
                const a = document.createElement("a");
                a.href = url;
                a.download = sanitizeFilename((state.fileName ?? "graphs").split(".")[0]) + "_graphs.zip";
                a.click();
            } finally {
                URL.revokeObjectURL(url);
            }
        });
    }

    const buildGraph = async () => {
        const idx = graphIdxRef.current;
        const ref = currGraphRef?.current;

        console.log("layout stop", {
            refidx: idx,
            stateIdx: currGraphBuildIdx,
            ref: ref,
            phase: phaseRef.current,
            time: performance.now()
        });

        if (!ref) {
            setTimeout(() => {
                console.log("what about now? - ref", {
                    refidx: graphIdxRef.current,
                    stateIdx: currGraphBuildIdx,
                    ref: currGraphRef?.current,
                    time: performance.now()
                })
                if (!currGraphRef?.current) return;
                currGraphRef.current.layoutRender();
            }, 1000)
            return;
        };

        if (currGraphBuildIdx !== idx){
            setTimeout(() => {
                console.log("what about now? - idx", {
                    refidx: graphIdxRef.current,
                    stateIdx: currGraphBuildIdx,
                    ref: currGraphRef?.current,
                    time: performance.now()
                })
                if (currGraphBuildIdx !== idx) return;
            }, 1000)
            return;
        }

        const currentHeader = state.vectorsHeaders[idx];
        const thisGraph = currentHeader ? safeGet(graphsStatus, currentHeader) : undefined;
        console.log("header", currentHeader)
        console.log("thisGraph", thisGraph);
        switch (phaseRef.current) {

            case BuildPhase.APPLY_SETTINGS: {
                console.log("APPLY_SETTINGS", idx);
                numApplyedRef.current = 0;
                phaseRef.current = BuildPhase.APPLY_POS_COLOR;
                ref.layoutRender();
                return;
            }

            case BuildPhase.APPLY_POS_COLOR: {
                console.log("APPLY_POS_COLOR", idx);
                ref.applyNodeColor('pos', thisGraph?.PosNodeColor.current?.value ?? baseDownloadAllGraphSetting.PosNodeColor.default.value);
                phaseRef.current = BuildPhase.APPLY_NEG_COLOR;
                ref.layoutRender();
                return;
            }

            case BuildPhase.APPLY_NEG_COLOR: {
                console.log("APPLY_NEG_COLOR", idx);
                ref.applyNodeColor('neg', thisGraph?.NegNodeColor.current?.value ?? baseDownloadAllGraphSetting.NegNodeColor.default.value);
                phaseRef.current = BuildPhase.APPLY_OPACITY;
                ref.layoutRender();
                return;
            }

            case BuildPhase.APPLY_OPACITY: {
                console.log("APPLY_OPACITY", idx);
                ref.applyOpacity(thisGraph?.Opacity.current?.value ?? baseDownloadAllGraphSetting.Opacity.default.value);
                phaseRef.current = BuildPhase.APPLY_NODE_SIZE;
                ref.layoutRender();
                return;
            }

            case BuildPhase.APPLY_NODE_SIZE: {
                console.log("APPLY_NODE_SIZE", idx);
                const nodeSizeDefault = thisGraph?.NodeSize.default?.value ?? baseDownloadAllGraphSetting.NodeSize.default.value;
                const nodeSizeVal = thisGraph?.NodeSize.current?.value ?? nodeSizeDefault;
                const forceRender = nodeSizeVal === nodeSizeDefault;
                console.log("forceRender", forceRender);
                ref.applyNodeSize(nodeSizeVal);
                phaseRef.current = BuildPhase.APPLY_POSITIONS;
                if (forceRender) {
                    console.log("force render");
                    ref.layoutRender();
                }
                return;
            }

            case BuildPhase.APPLY_POSITIONS: {
                console.log("APPLY_POSITIONS", idx);
                ref.applyLayout(thisGraph?.Layout.current?.value ?? baseDownloadAllGraphSetting.Layout.default.value, false);
                phaseRef.current = BuildPhase.SAVE;
                return;
            }

            case BuildPhase.WAIT_FOR_LAYOUT: {
                console.log("WAIT_FOR_LAYOUT", idx);
                console.log("WAIT_FOR_LAYOUT", {
                    refidx: idx,
                    numApplyWait: numApplyedRef.current,
                });
                
                if (numApplyedRef.current > 0) {
                    numApplyedRef.current -= 1;
                }
                else{
                    console.log("Next step: save");
                    phaseRef.current = BuildPhase.SAVE;
                    ref.layoutRender();
                }
                return;
            }

            case BuildPhase.SAVE: {
                console.log("SAVE", {
                    refidx: idx,
                    stateIdx: currGraphBuildIdx,
                    ref: ref,
                    time: performance.now()
                });

                const fileType =
                    thisGraph?.fileType?.current?.value ??
                    thisGraph?.fileType?.default?.value ??
                    "png";
                blobsRef.current[idx] = ref.getGraphBlob(fileType);

                if (idx + 1 === state.vectorsHeaders.length) {
                    finishAllGraphs();
                    phaseRef.current = BuildPhase.IDLE;
                    graphIdxRef.current = 0;
                    pausedForTooManyRef.current = false;
                    allGraphData.current = Object.create(null);
                    setCurrGraphBuildIdx(null);
                    setCurrGraphData(null);
                    actions.updateIsLoading({ isLoading: false });
                    return;
                }

                phaseRef.current = BuildPhase.IDLE;
                const completedVector = state.vectorsHeaders[idx];
                if (completedVector !== undefined && isSafeKey(completedVector)) {
                    delete allGraphData.current[completedVector];
                }
                graphIdxRef.current += 1;

                kickOffBuild();
                return;
            }

            default:
            return;
        }
    }

    async function zipBlobs(files: FileEntry[]): Promise<Blob> {
        const zip = new JSZip();

        for (const { filename, blob } of files) {
            zip.file(filename, blob);
        }

        return zip.generateAsync({ type: "blob" });
    }


    const handleError = (err: string) => {
        console.log("error in makePostRequest", err);
        pausedForTooManyRef.current = false;
        actions.updateIsLoading({ isLoading: false });
        actions.updateShowError({ showError: true });
    };

    const handleJsonGraphData = async (jsonString: string) => {
        const tempGraphData: ICustomAllGraphData = JSON.parse(jsonString);
        const setManyArray = Object.entries(tempGraphData)
            .filter(([key]) => isSafeKey(key))
            .map(([key, value]) => [key + "_graph", {
                graphData: value as ICustomGraphData,
                thresholds: { ...(safeGet(state.thresholds, key) ?? { pos: 0, neg: 0 }) } as threshMap,
            }]) as [IDBValidKey, {graphData: ICustomGraphData, thresholds: threshMap}][];
        await setMany(setManyArray);
        setCurrGraphData((await get(state.vectorsHeaders[0] + "_graph") as {graphData: ICustomGraphData, thresholds: threshMap}).graphData);
        blobsRef.current = new Array(state.vectorsHeaders.length).fill(null);
        // setBlobs(new Array(state.vectorsHeaders.length).fill(null));
        setCurrGraphRef(React.createRef<graphRef>() as graphRef);
        graphIdxRef.current = 0;
        phaseRef.current = BuildPhase.APPLY_SETTINGS;
        setCurrGraphBuildIdx(0);
    };

    const handleChangeApplyAll = (option: any, key: keyof GraphSettings) => {
        const newApplyAllStatus = copySettings(applyAllStatus, true);
        newApplyAllStatus[key].current = option;
        setApplyAllStatus(newApplyAllStatus);
    }

    const handleIndividualChange = (option: any, key: keyof GraphSettings, header: keyof GraphsStatus) => {
        console.log("inside handleIndividualChange");
        const headerStr = String(header);
        if (!isSafeKey(headerStr) || !isSafeKey(key)) return;
        const existing = safeGet(graphsStatus, headerStr);
        if (!existing) return;
        const newGraphStatus: GraphsStatus = Object.assign(Object.create(null), graphsStatus);
        console.log("selected: ", option);
        const updatedSettings = copySettings(existing, false);
        updatedSettings[key].current = option;
        safeSet(newGraphStatus, headerStr, updatedSettings);
        setGraphsStatus(newGraphStatus);
    }

    const handleApplyAllSubmit = (key: keyof GraphSettings) => {
        const newGraphStatus: GraphsStatus = Object.create(null);

        Object.entries(graphsStatus).forEach(([header, item]) => {
            if (!isSafeKey(header)) return;
            const nextSettings = copySettings(item, false);
            console.log(item)
            console.log(applyAllStatus[key])

            if (usePresetWhenPossible && item.Layout.saved){
                nextSettings.Layout.current = item.Layout.saved;
                nextSettings.NodeSize.current = item.NodeSize.saved;
                nextSettings.Opacity.current = item.Opacity.saved;
                nextSettings.PosNodeColor.current = item.PosNodeColor.saved;
                nextSettings.NegNodeColor.current = item.NegNodeColor.saved;
            }
            else if (applyAllStatus[key].current !== null) {
                nextSettings[key].current = applyAllStatus[key].current;
            }
            safeSet(newGraphStatus, header, nextSettings);
        })

        setGraphsStatus(newGraphStatus);
    }

    const renderApplyAllMenu = () => {
        return (
            <div className="ApplyAllMenu">
                {Object.entries(baseDownloadAllGraphSetting).map(([key, item], index) => (
                    <div className="ApplyAllMenuOption" key={"ApplyAllMenuOption-" + key}>
                        <div className="ApplyAllMenuOptiontitle">{"Apply " + item.title + " to all graphs"}</div>
                        <WindowedSelect
                            className="select"
                            onChange={(option) => {handleChangeApplyAll(option, key as keyof GraphSettings)}}
                            windowThreshold={20}
                            options={item.options}
                            styles={{
                            option: (base) => ({
                                ...base,
                                fontSize: "15px",
                            }),
                            control: (base) => ({
                                ...base,
                                fontSize: "15px",
                                hight: "50px",
                            }),
                            }}
                            id={"select-" + key}
                        />
                        <div className="ApplyAllButtonsWrapper">
                            <button className="btn btn--outline btn--medium" onClick={() => {handleApplyAllSubmit(key as keyof GraphSettings)}}>Apply</button>
                        </div>
                    </div>
                ))}
                <div className="usePresetCheckboxWrapper">
                    <input
                        type="checkbox"
                        checked={usePresetWhenPossible}
                        onChange={() => setUsePresetWhenPossible(!usePresetWhenPossible)}
                        className="usePresetCheckbox"
                    />
                    <label className="usePresetLabel">{"Use Saved when possible"}</label>
                </div>
            </div>
        )
    }

    const renderGraphsSettings = () => {
        return (
            <div className="IndividualMenu">
                {Object.entries(graphsStatus).map(([header, settings], index) => (
                    <div className="IndividualMenuOption" key={"IndividualMenuOption-" + header}>
                        <div className="IndividualMenuOptionTitle">{header + ": "}</div>
                        {Object.entries(settings as GraphSettings).map(([key, item], index) => (
                            <div className="IndividualMenuOptionItem" key={"IndividualMenuOptionItem-" + key}>
                                <div className="IndividualMenuOptionItemTitle">{item.title}</div>
                                <WindowedSelect
                                    className="select"
                                    value={item.current || item.default}
                                    onChange={(option) => handleIndividualChange(option, key as keyof GraphSettings, header as keyof GraphsStatus)}
                                    windowThreshold={20}
                                    options={item.options}
                                    defaultValue={item.current || item.default}
                                    styles={{
                                    option: (base) => ({
                                        ...base,
                                        fontSize: "15px",
                                    }),
                                    control: (base) => ({
                                        ...base,
                                        fontSize: "15px",
                                        hight: "50px",
                                    }),
                                    }}
                                    id={"select-" + key}
                                />
                            </div>
                        ))}
                    </div>
                ))}
            </div>
        )
    }

    const renderInvisibleGraph = () => {
        return (
            <div className="InvisibleComponent">
                {currGraphBuildIdx !== null && (
                    <CytoscapejsComponentself 
                        key={state.vectorsHeaders[currGraphBuildIdx]}
                        graphData={currGraphData as ICustomGraphData} 
                        clickedVector={state.vectorsHeaders[currGraphBuildIdx]}
                        alertLoading={async () => {buildGraph()}} 
                        ref={currGraphRef}
                    />
                )}
            </div>
        )
    }

    useEffect(() => {
        const activeVector = state.vectorsHeaders?.[graphIdxRef.current ?? 0];
        const activeThresh = activeVector
            ? safeGet(state.thresholds, activeVector)
            : undefined;
        if (activeThresh) {
            setThresholds({
                pos: activeThresh.pos,
                neg: activeThresh.neg,
            });
        }
        if (pausedForTooManyRef.current) {
            pausedForTooManyRef.current = false;
            kickOffBuild();
        }
    }, [state.thresholds]);

    const getPercentage = () => {
        const fullBar = state.vectorsHeaders.length;
        return fullBar === 0 ? 0 : Math.round((graphIdxRef.current / fullBar) * 100);
    }

    const getLabel = () => {
        return "Building graph " + (state.vectorsHeaders[graphIdxRef.current] ?? "");
    }

    const currentVector = state.vectorsHeaders?.[graphIdxRef.current];
    const currentTooManyCount = currentVector
        ? (safeGet(state.tooManyModal, currentVector) ?? 0)
        : 0;

    return state.isLoading ? (
        <div className="SaveGraphWrapper">
            <LoadingBarComponent
                percent={getPercentage()} 
                label={getLabel()}
            />
            {currentTooManyCount > 0 && (<TooManyModal 
                clickedVector={currentVector}
                thresholds={thresholds}
                specifyVector={true}
            />)}
            {renderInvisibleGraph()}
        </div>
    ) : (
        <div className="SaveGraphWrapper">
            {renderApplyAllMenu()}
            {renderGraphsSettings()}
        </div>
    )
});

export default SaveGraphs;