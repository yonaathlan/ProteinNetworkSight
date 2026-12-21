import { serverUrl } from "./GeneralCommon";

export const makeGetRequest = (
  route: string,
  handleJsonString: (jsonString: string) => void,
  handleError?: (error: string) => void

) => {
  /*
  Sends a HTTP request to the server for the route with body,
  updating the progress bar according to the request status,
  performing the given handleJsonString when done.
  */

  fetch(serverUrl + route, {
    mode: "cors",
    method: "GET",
  })
    .then(async (response) => {
      if (!response.ok) {
        let errMsg = `Request failed with status ${response.status}`;
        try {
          const errBody = await response.json();
          if (errBody && typeof errBody.error === "string") {
            errMsg = errBody.error;
          }
        } catch {
          // ignore non-JSON error body
        }
        throw new Error(errMsg);
      }
      return response.json();
    })
    .then((json) => {
      const jsonString = JSON.stringify(json);
      handleJsonString(jsonString);
    })
    .catch((error) =>
      handleError &&
      handleError(error instanceof Error ? error.message : String(error))
    );
};
