import { WorkspaceRevisionResponse } from "@axiom/contracts";
import { describe, expect, it } from "vitest";
import { ApiError, parseApiResponse } from "./api-response";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function failure(res: Response): Promise<ApiError> {
  const err = await parseApiResponse(res, WorkspaceRevisionResponse).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
}

describe("parseApiResponse", () => {
  it("returns the parsed body on success", async () => {
    await expect(
      parseApiResponse(json(200, { revision: 3 }), WorkspaceRevisionResponse),
    ).resolves.toEqual({
      revision: 3,
    });
  });

  it("maps the error envelope to ApiError", async () => {
    const err = await failure(
      json(401, { error: { code: "UNAUTHENTICATED", message: "Sign in", requestId: "req-1" } }),
    );
    expect(err).toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
      message: "Sign in",
      requestId: "req-1",
    });
  });

  it("treats a non-envelope error body as INTERNAL", async () => {
    const err = await failure(new Response("<html>Bad gateway</html>", { status: 502 }));
    expect(err).toMatchObject({ status: 502, code: "INTERNAL", requestId: null });
  });

  it("rejects a success body that breaks the contract", async () => {
    const err = await failure(json(200, { revision: -1 }));
    expect(err).toMatchObject({ status: 200, code: "INTERNAL" });
  });
});
