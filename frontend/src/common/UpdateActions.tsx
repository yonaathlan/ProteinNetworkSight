import { GlobalState } from "little-state-machine";
import {
  INamesStringMap,
  IVectorsValues,
  NormalizationMethod,
  NormalizationParams,
  threshMap,
} from "../@types/global";
import {ColumnState} from "ag-grid-community";
import { ISuggestionsJson, OptionType } from "../@types/json";
import { ImpactResponse } from "../@types/impact";
import { OptimizerResponse } from "../@types/optimizer";



export function updateIsLoading(
  state: GlobalState,
  payload: { isLoading: boolean }
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
  };
}
export function updateShowError(
  state: GlobalState,
  payload: { showError: boolean }
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
  };
}

export function updateFileName(
  state: GlobalState,
  payload: { fileName: string }
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
  };
}

export function updateFileUpload(
  state: GlobalState,
  payload: { headers: string[] }
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
  };
}

export function updateSavedFileUpload(
  state: GlobalState,
  payload: { 
    scoreThreshold: number;
    organism: OptionType;
    vectorsHeaders: string[];
    thresholds: {[x: string]: threshMap;};
    idHeader: string;
    vectorsPrefix: string;
    normalization?: { [x: string]: NormalizationMethod };
    normalizationParams?: { [x: string]: NormalizationParams };
  }
): GlobalState {
  console.log(payload);
    return {
    ...state,
    ...payload,
  };
}

export function updateFileDetails(
  state: GlobalState,
  payload: {
    idHeader?: string;
    scoreThreshold: number;
    organism: OptionType;
    vectorsHeaders: string[];
    thresholds: {[x: string]: threshMap;};
    normalization?: { [x: string]: NormalizationMethod };
    normalizationParams?: { [x: string]: NormalizationParams };
    zeroVarianceVectors?: string[];
    isSetSuggestions?: boolean;
    isSetNamesMap?: boolean;
  }
): GlobalState {
  const idHeaderChanged =
    payload.idHeader !== undefined && payload.idHeader !== state.idHeader;
  const organismChanged =
    String(payload.organism?.value) !== String(state.organism?.value);
  const shouldInvalidate = idHeaderChanged || organismChanged;
  console.log(payload);
  return {
    ...state,
    ...payload,
    ...(shouldInvalidate
      ? { isSetSuggestions: false, isSetNamesMap: false }
      : {}),
  };
}

export function updateNormalization(
  state: GlobalState,
  payload: {
    normalization: { [x: string]: NormalizationMethod };
    normalizationParams?: { [x: string]: NormalizationParams };
  }
): GlobalState {
  return {
    ...state,
    ...payload,
  };
}

export function updateSuggestionsObj(
  state: GlobalState,
  payload: { suggestionsObj: ISuggestionsJson }
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
    isSetSuggestions: true,
  };
}


export function updateNamesMap(
  state: GlobalState,
  payload: { namesStringMap: INamesStringMap }
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
    isSetNamesMap: true,

  };
}

export function updateUuid(
  state: GlobalState,
  payload: { uuid: string }
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
  };
}


/**
 * Updates the global state with the thresholds as an object with protein names as keys
 * and threshold values as an array of length 3 with the values for negative, score and positive thresholds
 * @param state The current global state
 * @param payload An object with a single property `thresholds` with the thresholds as an object with the same structure as above
 * @returns The new global state
 */

export function updateThresholds(
  state: GlobalState,
  payload: { thresholds: { [x: string]: threshMap; }}
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
  };
};


export function updatestringNames(
  state: GlobalState,
  payload: { stringNames: string[] }
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
  };
};


// Update the payload type to accept an array of ColumnState
export function updateSortTable(
  state: GlobalState,
  payload: { sortTable: ColumnState[] } // Change here
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
  };
}

export function updateTooManyModal(
  state: GlobalState,
  payload: { tooManyModal: {[x: string]: number;} }
): GlobalState {
  console.log(payload);
  return {
    ...state,
    ...payload,
  };
}

export function updateImpactResult(
  state: GlobalState,
  payload: { impactResult: ImpactResponse | null }
): GlobalState {
  return {
    ...state,
    ...payload,
  };
}

export function updateOptimizerResult(
  state: GlobalState,
  payload: { optimizerResult: OptimizerResponse | null }
): GlobalState {
  return {
    ...state,
    ...payload,
  };
}

export function updateLambdaSettings(
  state: GlobalState,
  payload: {
    lambdaMode?: boolean;
    lambdas?: { [vector: string]: number };
  }
): GlobalState {
  return {
    ...state,
    ...payload,
  };
}