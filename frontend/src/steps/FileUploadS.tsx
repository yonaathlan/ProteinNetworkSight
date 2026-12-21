import { useStateMachine } from "little-state-machine";
import { FC, FormEvent, useEffect, useState } from "react";
import { read, utils } from "xlsx";
import { IStepProps } from "../@types/props";
import { updateFileUpload, updateFileName, updateIsLoading, updatestringNames, updateNamesMap, updateThresholds, updateSavedFileUpload } from "../common/UpdateActions";
import { clearAction } from "../common/ClearAction";
import "../styles/FileUpload.css";
import { getExampleFile } from "../common/ExampleFileAction";
import { set, setMany, clear } from "idb-keyval";
import { INamesStringMap, NormalizationMethod, NormalizationParams, threshMap } from "../@types/global";
import { deduplicateByIdColumn, filterEmptyRows, parseDelimitedText } from "../common/ingestion";
import { isSafeKey, safeGet, safeSet } from "../common/safeObject";

import { defaultThresholds, MAX_FILE_SIZE_BYTES, MAX_LINES_PER_FILE, NO_STRING_ID, NO_STRING_NAME, SAVED_NAMES_COLUMN_TITLE, SAVED_NEG_THRESHOLD_TITLE, SAVED_NUMERIC_COLUMN_PREFIX_TITLE, SAVED_ORGANISM_TITLE, SAVED_POS_THRESHOLD_TITLE, SAVED_STRING_ID_TITLE, SAVED_STRING_NAME_TITLE, SAVED_STRING_SCORE_THRESHOLD_TITLE } from "../Constants";
import { OptionType } from "../@types/json";

const FileUploadStep: FC<IStepProps> = ({ step, goNextStep }) => {
  const { state, actions } = useStateMachine({
    updateFileName,
    updateFileUpload,
    updateSavedFileUpload,
    clearAction,
    updateIsLoading,
    updatestringNames,
    updateNamesMap,
    updateThresholds
  });

  const [file, setFile] = useState<File | null>(null);
  const [hasError, setHasError] = useState<string | null>(null);
  const [hasWarning, setHasWarning] = useState<string | null>(null);
  const [isExampleFile, setIsExampleFile] = useState(false);

  useEffect(() => {
    actions.clearAction();
    clear();
  }, []);

  useEffect(() => {
    if (state.fileName.length === 0){
      setFile(null);
      setIsExampleFile(false);
    };
  }, [state.fileName]);

  const onFileDrop = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!event.target.files?.length) return;
    const uploadedFile = event.target.files[0];

    setFile(uploadedFile);
    actions.updateFileName({ fileName: uploadedFile.name });
    setHasError(null);
    setHasWarning(null);
    setIsExampleFile(false);
  };

  const useExampleFile = () => {
    actions.clearAction();
    clear();
    actions.updateFileName({ fileName: "example_data.xlsx" });
    setIsExampleFile(true);
    setHasError(null);
    setHasWarning(null);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (isExampleFile) {
      console.log("using example file");
      const {json, headers} = getExampleFile();
      actions.updateFileUpload({headers: headers});
      set("json", json).then(() => {
        goNextStep();
      })
      .catch(error => {
        console.log(error);
        setHasError("Failed to load example file.");
      });
      return;
    }

    if (!file) {
      setHasError("No file selected.");
      return;
    }

    const fileType = file.name.split(".").pop()?.toLowerCase();
    if (!fileType || !["xlsx", "csv", "tsv"].includes(fileType)) {
      setHasError("Invalid file format. Please upload an XLSX, CSV or TSV file.");
      return;
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      setHasError(
        `File exceeds maximum size of ${Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB.`
      );
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => setHasError("Error reading file.");

    reader.onload = async (e) => {
      try {
        if (!e.target?.result) {
          setHasError("Failed to load file.");
          return;
        }

        let pass: boolean = false;
        if (fileType === "xlsx") {
          pass = await processXLSXFile(e.target.result as ArrayBuffer);
        } else if (fileType === "csv") {
          pass = await processCSVFile(e.target.result as string);
        } else if (fileType === "tsv") {
          pass = await processTSVFile(e.target.result as string);
        }
        console.log("pass", pass);
        if (!pass) return;
        goNextStep();
      } catch (err) {
        console.error("File upload processing failed:", err);
        setHasError("Failed to parse or store the uploaded file.");
      }
    };

    if (fileType === "xlsx") {
      reader.readAsArrayBuffer(file);
    } else {
      reader.readAsText(file);
    }
  };

  const processXLSXFile = async (data: ArrayBuffer) => {
    const workbook = read(new Uint8Array(data), { type: "array", dense: true });
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    const fileData = utils.sheet_to_json(worksheet, { header: 1 }) as any[][];

    const rawFirstRow = Array.isArray(fileData[0])
      ? fileData[0].map((h) => (h === undefined || h === null ? "" : String(h).trim()))
      : [];
    const isSavedWorkbook =
      workbook.SheetNames.length >= 3 &&
      rawFirstRow.includes(SAVED_STRING_NAME_TITLE) &&
      rawFirstRow.includes(SAVED_STRING_ID_TITLE);

    if (!(await processParsedData(fileData))) return false;

    if (isSavedWorkbook) {
      const thresholdsSheetName = workbook.SheetNames[1];
      const thresholdsWorksheet = workbook.Sheets[thresholdsSheetName];
      const thresholdsFileData = utils.sheet_to_json(thresholdsWorksheet, { header: 1 }) as any[][];

      const metaDataSheetName = workbook.SheetNames[2];
      const metaDataWorksheet = workbook.Sheets[metaDataSheetName];
      const metaDataFileData = utils.sheet_to_json(metaDataWorksheet, { header: 1 }) as any[][];

      if (!processMetaDataData(metaDataFileData, thresholdsFileData)) {
        setHasError("Invalid metadata or threshold values in saved workbook.");
        return false;
      }
    }
    return true;
  };

  const processCSVFile = async (data: string) => {
    const fileData = parseDelimitedText(data, ",", MAX_LINES_PER_FILE + 2);
    return (await processParsedData(fileData)) ? true : false;
  };

  const processTSVFile = async (data: string) => {
    const fileData = parseDelimitedText(data, "\t", MAX_LINES_PER_FILE + 2);
    return (await processParsedData(fileData)) ? true : false;
  };

  const processParsedData = async (fileData: any[][]) => {
    const { headers, rows } = filterEmptyRows(fileData);

    if (rows.length > MAX_LINES_PER_FILE) {
      setHasError(`File exceeds ${MAX_LINES_PER_FILE} rows. Please split it.`);
      return false;
    }

    if (!headers || headers.length < 2) {
      setHasError("Invalid file structure: must have at least two columns.");
      return false;
    }

    if (headers.includes(SAVED_STRING_NAME_TITLE) && headers.includes(SAVED_STRING_ID_TITLE)) {
      const idColIndex = Math.max(
        0,
        headers.findIndex((h) => h !== SAVED_STRING_NAME_TITLE && h !== SAVED_STRING_ID_TITLE)
      );
      const { validRows, numInvalid, numDuplicates } = deduplicateByIdColumn(rows, idColIndex);
      if (numDuplicates > 0 || numInvalid > 0) {
        let warning_string = "";
        if (numInvalid > 0) {
          warning_string += `File contains ${numInvalid} invalid rows. these rows will not be used.\n`;
        }
        if (numDuplicates > 0) {
          warning_string += `File contains ${numDuplicates} duplicate entries. Only the first occurrence will be used.\n`;
        }
        warning_string += "click next again to continue.";
        if (!hasWarning) {
          setHasWarning(warning_string);
          return false;
        }
      }
      if (validRows.length === 0) {
        setHasError("File is empty or invalid.");
        return false;
      }
      await processSavedFile(validRows, headers);
      return true;
    } else {
      return await uploadFileData(rows, headers);
    }
  };

  const processMetaDataData = (metaDataFileData: any[][], thresholdsFileData: any[][]) => {
    try{
      let scoreThrehold: number = state.scoreThreshold;
      let organism: OptionType = state.organism;
      let numericalColumnPrefix: string = state.vectorsPrefix;
      let namesColumn: string = state.idHeader;
      metaDataFileData.forEach(row => {
        if (row[0] == SAVED_STRING_SCORE_THRESHOLD_TITLE){
          scoreThrehold = Number(row[1]);
        }
        if (row[0] == SAVED_ORGANISM_TITLE){
          organism = {label: row[1], value: Number(row[2])};
        }
        if (row[0] == SAVED_NUMERIC_COLUMN_PREFIX_TITLE){
          numericalColumnPrefix = row[1] ?? "";
        }
        if (row[0] == SAVED_NAMES_COLUMN_TITLE){
          namesColumn = row[1];
        }
      })    
      
      if (!Number.isFinite(scoreThrehold) || scoreThrehold < 0 || scoreThrehold > 1) {
        throw new Error("Invalid STRING score threshold in metadata.");
      }
      if (!Array.isArray(thresholdsFileData) || !Array.isArray(thresholdsFileData[0])) {
        throw new Error("Missing thresholds sheet header.");
      }

      const headerRow = thresholdsFileData[0]
        .slice(1)
        .map((header) => String(header))
        .filter(
          (header) =>
            isSafeKey(header) &&
            header !== namesColumn &&
            (!numericalColumnPrefix || header.startsWith(numericalColumnPrefix))
        );
      if (headerRow.length === 0){
        throw new Error("No numerical columns found.");
      }
      const thresholds: { [key: string]: threshMap } = Object.create(null);
      for (const header of headerRow) {
        safeSet(thresholds, header, { ...defaultThresholds });
      }
      thresholdsFileData.forEach(row => {
        if (row[0] === SAVED_POS_THRESHOLD_TITLE){
          for (let i = 0; i < headerRow.length; i++){
            const colIdx = thresholdsFileData[0].indexOf(headerRow[i]);
            if (colIdx !== -1) {
              const posVal = Number(row[colIdx]);
              if (!Number.isFinite(posVal) || posVal < 0) {
                throw new Error(`Invalid positive threshold for '${headerRow[i]}'.`);
              }
              const entry = safeGet(thresholds, headerRow[i]);
              if (entry) entry.pos = posVal;
            }
          }
        }
        if (row[0] === SAVED_NEG_THRESHOLD_TITLE){
          for (let i = 0; i < headerRow.length; i++){
            const colIdx = thresholdsFileData[0].indexOf(headerRow[i]);
            if (colIdx !== -1) {
              const negVal = Number(row[colIdx]);
              if (!Number.isFinite(negVal) || negVal > 0) {
                throw new Error(`Invalid negative threshold for '${headerRow[i]}'.`);
              }
              const entry = safeGet(thresholds, headerRow[i]);
              if (entry) entry.neg = negVal;
            }
          }
        }
      });

      for (const header of headerRow) {
        const entry = safeGet(thresholds, header);
        if (!entry || !Number.isFinite(entry.pos) || !Number.isFinite(entry.neg) || entry.neg > entry.pos) {
          throw new Error(`Invalid threshold range for '${header}'.`);
        }
      }

      const normalization: { [key: string]: NormalizationMethod } = Object.create(null);
      const normalizationParams: { [key: string]: NormalizationParams } = Object.create(null);
      for (const header of headerRow) {
        safeSet(normalization, header, "none" as NormalizationMethod);
        safeSet(normalizationParams, header, {
          method: "none" as NormalizationMethod,
          maxAbs: 1,
          mean: 0,
          std: 1,
          zeroVariance: false,
        });
      }

      actions.updateSavedFileUpload({
        scoreThreshold: scoreThrehold,
        organism: organism,
        vectorsHeaders: headerRow,
        thresholds: thresholds,
        idHeader: namesColumn,
        vectorsPrefix: numericalColumnPrefix,
        normalization,
        normalizationParams,
      });
      return true;
    }
    catch(e){
      console.log(e);
      return false;
    }
  }

  const processSavedFile = async (fileData: any[][], headers: string[]) => {
    console.log("loading saved file");
    const namesStringMap: INamesStringMap = Object.create(null);
    const stringNameIdx = headers.indexOf(SAVED_STRING_NAME_TITLE);
    const stringIdIdx = headers.indexOf(SAVED_STRING_ID_TITLE);
    const idColIdx = Math.max(
      0,
      headers.findIndex((h) => h !== SAVED_STRING_NAME_TITLE && h !== SAVED_STRING_ID_TITLE)
    );

    const cleanedRows = fileData.map((row) => {
      const orgKey = String(row[idColIdx]).trim();
      const sName = stringNameIdx !== -1 ? row[stringNameIdx] : undefined;
      const sId = stringIdIdx !== -1 ? row[stringIdIdx] : undefined;
      if (isSafeKey(orgKey)) {
        if (sName) {
          safeSet(namesStringMap, orgKey, { stringId: Number(sId), stringName: String(sName) });
        } else {
          safeSet(namesStringMap, orgKey, { stringId: NO_STRING_ID, stringName: NO_STRING_NAME });
        }
      }
      return row.filter((_, colIdx) => colIdx !== stringNameIdx && colIdx !== stringIdIdx);
    });

    const filteredHeaders = headers.filter((h) => h !== SAVED_STRING_ID_TITLE && h !== SAVED_STRING_NAME_TITLE);
    actions.updateFileUpload({ headers: filteredHeaders });
    await setMany([
      ["json", cleanedRows],
      ["namesStringMap", namesStringMap]
    ]);
  };

  const uploadFileData = async (
    fileData: any[][],
    headers: string[]
  ): Promise<boolean> => {
    if (!fileData.length) {
      setHasError("File is empty or invalid.");
      return false;
    }
    actions.updateFileUpload({ headers: headers });
    await set("json", fileData);
    return true;
  };

  return (
    <form className="upload-form" id={"form" + step} onSubmit={onSubmit}>
      <div className="upload-wrap">
        {state.fileName.length !== 0 ? (
          <h1 className="checked-prompt">
            <i className="fa fa-check" aria-hidden="true"></i>
            {state.fileName}
          </h1>
        ) : (
          <div className="drop-prompt">
            <i className="fa fa-plus" />
            <h1>
              Drop your file here <br /> or <span>browse</span>
            </h1>
            <button
              type="button"
              onClick={useExampleFile}
              className="use-example example-button"
            >
              use example file
            </button>
          </div>
        )}
        <input className="upload-container" type="file" onChange={onFileDrop} />
        {hasError  && (
          <p className="detail-error">{hasError}</p>
        )}
        {hasWarning && (
          <p className="detail-warning">{hasWarning}</p>
        )}
      </div>
    </form>
  );
};

export default FileUploadStep;