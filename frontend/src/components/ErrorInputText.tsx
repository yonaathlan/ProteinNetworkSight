import { useStateMachine } from "little-state-machine";
import { FC, useEffect, useRef, useState } from "react";
import { IStringIdJson } from "../@types/json";
import { IErrorInputTextProps } from "../@types/props";
import { makePostRequest } from "../common/PostRequest";
import { updateNamesMap, updateIsLoading } from "../common/UpdateActions";
import "react-toggle/style.css";
import "../styles/ErrorInputText.css";
import Toggle from "react-toggle";
import { ClipLoader } from "react-spinners";
import { update } from "idb-keyval";

import { NO_STRING_ID, NO_STRING_NAME } from "../Constants";

enum validOption {
  noValue,
  disabled,
  notValid,
  valid,
}

const ErrorInputText: FC<IErrorInputTextProps> = ({ orgName, stringName }) => {
  const { state, actions } = useStateMachine({ updateNamesMap, updateIsLoading });
  const [enteredName, setEnteredName] = useState<string>(stringName);
  const [smallLoad, setSmallLoad] = useState<boolean>(false);
  const [isValid, setIsValid] = useState<validOption>(stringName !== "" ? validOption.valid : validOption.noValue);
  const [isChecked, setIsChecked] = useState<boolean>(stringName !== "" ? true : false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const requestSeqRef = useRef<number>(0);

  useEffect(() => {
    if (!isChecked) {
      requestSeqRef.current += 1;
      setSmallLoad(false);
      setRequestError(null);
      if (smallLoad) {
        actions.updateIsLoading({ isLoading: false });
      }
      setIsValid(validOption.disabled);
      if (enteredName !== "") {
        update("namesStringMap", (namesStringMap: any) => ({
          ...(namesStringMap && typeof namesStringMap === "object"
            ? namesStringMap
            : {}),
          [orgName]: {
            stringName: NO_STRING_NAME,
            stringId: NO_STRING_ID,
          },
        })).catch((err) => {
          console.error("Failed to reset namesStringMap:", err);
        });
      }
      setEnteredName("");
    }
  }, [isChecked]);

  const handleValidateError = (err: string, seq: number) => {
    if (seq !== requestSeqRef.current) return;
    console.error("Validation request failed:", err);
    setSmallLoad(false);
    actions.updateIsLoading({ isLoading: false });
    setRequestError("Validation request failed. Please try again.");
  };

  const getStringId = (name: string) => {
    const submittedName = name.trim();
    const seq = ++requestSeqRef.current;
    const body = JSON.stringify({
      name: submittedName,
      organism: state.organism.value,
    });
    console.log("body: ", body);

    setRequestError(null);
    actions.updateIsLoading({ isLoading: true });
    setSmallLoad(true);
    makePostRequest(
      body,
      "validate",
      (jsonString: string) => handleJsonStringId(jsonString, submittedName, seq),
      (err: string) => handleValidateError(err, seq)
    );
  };

  const handleJsonStringId = (
    jsonString: string,
    submittedName: string,
    seq: number
  ) => {
    if (seq !== requestSeqRef.current) return;
    try {
      const stringObj: IStringIdJson = JSON.parse(jsonString);
      const stringId = stringObj.match_id;
      console.log("stringId in response: ", stringId);

      if (stringId === "id not found") {
        setIsValid(validOption.notValid);
      } else {
        setIsValid(validOption.valid);

        update("namesStringMap", (namesStringMap: any) => ({
          ...(namesStringMap && typeof namesStringMap === "object"
            ? namesStringMap
            : {}),
          [orgName]: {
            stringName: submittedName,
            stringId: stringId,
          },
        })).catch((err) => {
          console.error("Failed to update namesStringMap:", err);
          setRequestError("Failed to save validated protein.");
        });
      }
      setSmallLoad(false);
      actions.updateIsLoading({ isLoading: false });
    } catch (err) {
      handleValidateError(
        err instanceof Error ? err.message : String(err),
        seq
      );
    }
  };

  const blurHandler = (event: React.FocusEvent<HTMLInputElement>) => {
    if (!event.target.value.trim()) {
      setIsValid(validOption.noValue);
      setRequestError(null);
      return;
    }
    getStringId(event.target.value);
  };

  const changeHandler = (event: React.ChangeEvent<HTMLInputElement>) => {
    setEnteredName(event.target.value.toUpperCase());
  };

  const onToggleChange = () => {
    setIsChecked((prev) => !prev);
  };

  return (
    <div className="other-field" key={orgName}>
      <div className="other-label-row">
        <Toggle checked={isChecked} onChange={onToggleChange} />
        <label
          className={isChecked ? "protein-label" : "lable-disabled"}
          htmlFor={orgName}
        >
          {orgName}:
        </label>
      </div>
      <div className="other-input-div">
        {smallLoad ? (
          <ClipLoader size={40} color="#217BF4" />
        ) : (
          <input
            disabled={!isChecked}
            id={orgName}
            type="string"
            className="text-input other-input"
            onBlur={blurHandler}
            value={enteredName}
            onChange={changeHandler}
          />
        )}

        {isValid === validOption.valid && (
          <span>Protein exists in STRING-db</span>
        )}
        {isValid === validOption.notValid && (
          <p className="detail-error">
            Protein\gene name does not exist in STRING.
          </p>
        )}
        {requestError && <p className="detail-error">{requestError}</p>}
      </div>
    </div>
  );
};

export default ErrorInputText;
