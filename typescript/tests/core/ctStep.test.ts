import { describe, expect, it } from "vitest";
import { CtForbiddenError, CtHttpError, NotAuthenticatedError } from "ct-utils";
import { CtStepError, ctStep } from "../../src/core/ctStep.js";

const SENTINEL = "SENTINEL-ct-token-c41e";

async function failure(promise: Promise<unknown>): Promise<CtStepError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CtStepError);
    return error as CtStepError;
  }
  throw new Error("expected the step to fail");
}

describe("ctStep", () => {
  it("passes the result through", async () => {
    expect(await ctStep("ct-guests", "GET", "/persons", async () => 7)).toBe(7);
  });

  it("names step, method, path and status", async () => {
    const error = await failure(
      ctStep("ct-guests", "GET", "/custommodules/9/customdatacategories/4/customdatavalues", async () => {
        throw new CtForbiddenError("error.forbidden.view", "view custom data");
      })
    );
    expect(error.message).toBe(
      "ct-guests: GET /custommodules/9/customdatacategories/4/customdatavalues: ChurchTools answered 403 (error.forbidden.view)"
    );
    expect(error).toMatchObject({ step: "ct-guests", method: "GET", path: "/custommodules/9/customdatacategories/4/customdatavalues", status: 403 });
  });

  it("takes the status of a CtHttpError, a 401 and a raw axios-style error", async () => {
    const http = await failure(ctStep("s", "GET", "/p", async () => { throw new CtHttpError(500); }));
    expect(http.message).toBe("s: GET /p: ChurchTools answered 500");
    expect(http.status).toBe(500);
    const unauthenticated = await failure(ctStep("s", "GET", "/p", async () => { throw new NotAuthenticatedError("Session expired!"); }));
    expect(unauthenticated.message).toBe("s: GET /p: ChurchTools answered 401 (Session expired!)");
    expect(unauthenticated.status).toBe(401);
    const raw = Object.assign(new Error("Request failed with status code 404"), { response: { status: 404, data: { message: "Not found" } } });
    const direct = await failure(ctStep("s", "GET", "/groups/71", async () => { throw raw; }));
    expect(direct.message).toBe("s: GET /groups/71: ChurchTools answered 404 (Not found)");
    expect(direct.status).toBe(404);
  });

  it("a network error gives its message and no status", async () => {
    const error = await failure(ctStep("s", "GET", "/persons", async () => { throw new Error("socket hang up"); }));
    expect(error.message).toBe("s: GET /persons: socket hang up");
    expect(error.status).toBeUndefined();
  });

  it("keeps the cause", async () => {
    const cause = new CtForbiddenError();
    const error = await failure(ctStep("s", "GET", "/p", async () => { throw cause; }));
    expect(error.cause).toBe(cause);
    expect(error.cause).toBeInstanceOf(CtForbiddenError);
  });

  it("message carries no header even if the cause had one", async () => {
    const cause = Object.assign(new Error("Request failed with status code 401"), {
      config: { headers: { Authorization: `Login ${SENTINEL}` } },
      response: { status: 401, data: {} }
    });
    const error = await failure(ctStep("s", "GET", "/persons", async () => { throw cause; }));
    for (const text of [error.message, String(error), JSON.stringify(error)]) {
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toContain("Authorization");
    }
  });
});
