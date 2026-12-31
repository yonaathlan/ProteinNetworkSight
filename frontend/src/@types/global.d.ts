import { IVectorsValues } from './global.d';
import "little-state-machine";
import { ISuggestionsJson, OptionType } from "./json";
import { ImpactResponse } from "./impact";
import { OptimizerResponse } from "./optimizer";

declare module 'cytoscape' {
  interface Core {
    svg(options?: any): string;
  }
}

export interface INamesStringMap {
  [key: string]:
    {
      stringName: string;
      stringId: number;
    };
}

export interface IVectorsValues {
  [key: string]: number[];
}

export type NormalizationMethod = "none" | "minmax" | "zscore";

export interface NormalizationParamsSignature {
  method: NormalizationMethod;
  maxAbs: number;
  mean: number;
  std: number;
}

export interface NormalizationParams extends NormalizationParamsSignature {
  zeroVariance: boolean;
}

declare module "little-state-machine" {
  interface GlobalState {
    fileName: string;
    idHeader: string;
    vectorsPrefix: string;
    headers: string[];
    organism: OptionType;
    scoreThreshold: number;
    vectorsHeaders: string[];
    vectorsLastLayout: string[];
    isLoading: boolean;
    isSetSuggestions: boolean;
    isSetNamesMap: boolean;
    showError:boolean
    thresholds:{[x: string]: threshMap;}
    tooManyModal:{[x: string]: number;}
    sortTable:Array<ColumnState>;
    normalization: { [vector: string]: NormalizationMethod };
    normalizationParams: { [vector: string]: NormalizationParams };
    zeroVarianceVectors: string[];
    lambdaMode?: boolean;
    lambdas?: { [vector: string]: number };
    impactResult?: ImpactResponse | null;
    optimizerResult?: OptimizerResponse | null;
  }
};

export type threshMap = {
  pos: number;
  neg: number;
};

export type MissingItem = {
  orgName: string;
  value: number;
  vectors?: string[];
};

export type Missing = MissingItem[];