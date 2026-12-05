import {
  AppRouter,
  initClient,
  isZodType,
  type ApiFetcherArgs,
} from "@ts-rest/core";
import { envConfig } from "virtual:env-config";
import { getIdToken } from "../../auth/system";
import {
  COMPATIBILITY_CHECK,
  COMPATIBILITY_CHECK_HEADER,
} from "@monkeytype/contracts";
import { addBanner } from "../../states/banners";
import {
  ACCESS_SESSION_EXPIRED_MESSAGE,
  isAccessSessionExpiredResponse,
} from "../../utils/access-session";

let bannerShownThisSession = false;

export let lastSeenServerCompatibility: number | undefined;

function timeoutSignal(ms: number): AbortSignal {
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(new Error("request timed out")), ms);
  return ctrl.signal;
}

async function parseTsRestResponse(
  result: Response,
  request: ApiFetcherArgs,
): Promise<{
  status: number;
  body: unknown;
  headers: Headers;
}> {
  const contentType = result.headers.get("content-type");
  if (contentType?.includes("application/") && contentType.includes("json")) {
    const response = {
      status: result.status,
      body: (await result.json()) as unknown,
      headers: result.headers,
    };
    const responseSchema = request.route.responses[response.status];
    if (request.validateResponse === true && isZodType(responseSchema)) {
      return {
        ...response,
        body: responseSchema.parse(response.body) as unknown,
      };
    }
    return response;
  }
  if (contentType?.includes("text/")) {
    return {
      status: result.status,
      body: await result.text(),
      headers: result.headers,
    };
  }
  return {
    status: result.status,
    body: await result.blob(),
    headers: result.headers,
  };
}

function buildApi(timeout: number): (args: ApiFetcherArgs) => Promise<{
  status: number;
  body: unknown;
  headers: Headers;
}> {
  return async (request: ApiFetcherArgs) => {
    try {
      const token = await getIdToken();
      if (token !== null) {
        request.headers["Authorization"] = `Bearer ${token}`;
      }

      const usePolyfill = AbortSignal?.timeout === undefined;

      request.fetchOptions = {
        ...request.fetchOptions,
        credentials: "include",
        redirect: "manual",
        signal: usePolyfill
          ? timeoutSignal(timeout)
          : AbortSignal.timeout(timeout),
      };
      const rawResponse = await fetch(request.path, {
        ...request.fetchOptions,
        method: request.method,
        headers: request.headers,
        body: request.body,
      });

      if (isAccessSessionExpiredResponse(rawResponse)) {
        console.error(
          `${request.method} ${request.path} failed (session expired)`,
          {
            status: rawResponse.status,
            type: rawResponse.type,
          },
        );
        return {
          status: 401,
          body: { message: ACCESS_SESSION_EXPIRED_MESSAGE },
          headers: rawResponse.headers,
        };
      }

      const response = await parseTsRestResponse(rawResponse, request);
      if (response.status >= 400) {
        console.error(`${request.method} ${request.path} failed`, {
          status: response.status,
          ...(response.body as object),
        });
      }

      const compatibilityCheckHeader = response.headers.get(
        COMPATIBILITY_CHECK_HEADER,
      );

      if (compatibilityCheckHeader !== null) {
        lastSeenServerCompatibility = parseInt(compatibilityCheckHeader);
      }

      if (compatibilityCheckHeader !== null && !bannerShownThisSession) {
        const backendCheck = parseInt(compatibilityCheckHeader);
        if (backendCheck !== COMPATIBILITY_CHECK) {
          const message =
            backendCheck > COMPATIBILITY_CHECK
              ? `Looks like the client and server versions are mismatched (backend is newer). Please refresh the page.`
              : `Looks like our monkeys didn't deploy the new server version correctly. If this message persists contact support.`;
          addBanner({
            level: "error",
            text: message,
          });
          bannerShownThisSession = true;
        }
      }

      return response;
    } catch (e: Error | unknown) {
      let message = "Unknown error";

      if (e instanceof Error) {
        if (e.message.includes("timed out")) {
          message = "request took too long to complete";
        } else {
          message = e.message;
        }
      }

      return {
        status: 500,
        body: { message },
        headers: new Headers(),
      };
    }
  };
}

// oxlint-disable-next-line explicit-function-return-type
export function buildClient<T extends AppRouter>(
  contract: T,
  baseUrl: string,
  timeout: number = 10_000,
) {
  return initClient(contract, {
    baseUrl: baseUrl,
    jsonQuery: true,
    api: buildApi(timeout),
    baseHeaders: {
      Accept: "application/json",
      "X-Client-Version": envConfig.clientVersion,
    },
  });
}
