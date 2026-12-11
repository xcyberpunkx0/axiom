import { describe, expect, it, vi } from "vitest";
import type { FileStorage } from "../repositories/file-storage";
import { createCaptureLogger } from "../testing";
import { createStorageCleanup } from "./storage-cleanup";

function setup(failOn = "") {
  const remove = vi.fn<FileStorage["remove"]>(async (path) => {
    if (path === failOn) throw new Error(`cannot remove ${path}`);
  });
  const { logger, text } = createCaptureLogger();
  return { cleanUp: createStorageCleanup({ storage: { remove }, logger }), remove, logged: text };
}

describe("storage clean-up", () => {
  it("removes every file", async () => {
    const { cleanUp, remove, logged } = setup();
    await cleanUp({ paths: ["u/d/one.pdf", "u/d/two.pdf"] });
    expect(remove.mock.calls).toEqual([["u/d/one.pdf"], ["u/d/two.pdf"]]);
    expect(logged()).toContain('"files":2');
  });

  it("fails the job, so pg-boss retries it, and gives away no path", async () => {
    const { cleanUp, logged } = setup("u/d/secret.pdf");
    const err: unknown = await cleanUp({ paths: ["u/d/secret.pdf"] }).catch((e: unknown) => e);
    // pg-boss stores what a handler throws.
    expect(err).toMatchObject({ name: "RetryableError", message: "STORAGE_UNAVAILABLE" });
    expect(logged()).toContain("storage clean-up failed");
    expect(logged()).not.toContain("secret.pdf");
  });

  it("one bad file does not keep the others from being removed", async () => {
    const { cleanUp, remove } = setup("bad.pdf");
    await expect(cleanUp({ paths: ["bad.pdf", "good.pdf"] })).rejects.toThrow();
    expect(remove).toHaveBeenCalledWith("good.pdf");
  });

  it.each([null, {}, { paths: "u/d/one.pdf" }, { paths: [""] }])("rejects %j", async (data) => {
    const { cleanUp, remove } = setup();
    await expect(cleanUp(data)).rejects.toThrow();
    expect(remove).not.toHaveBeenCalled();
  });
});
