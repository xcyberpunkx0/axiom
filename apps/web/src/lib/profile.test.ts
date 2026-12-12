import { describe, expect, it } from "vitest";
import { displayName } from "./profile";

describe("displayName", () => {
  it("uses the names given at sign-up", () => {
    expect(displayName({ first_name: " Ada ", last_name: "Lovelace" }, "x@y.z")).toEqual({
      first: "Ada",
      full: "Ada Lovelace",
    });
  });

  it("falls back to the email for accounts without names", () => {
    expect(displayName({}, "grace.hopper@navy.mil")).toEqual({ first: "Grace", full: "" });
    expect(displayName(undefined, "")).toEqual({ first: "", full: "" });
  });

  it("ignores blank or oversized names", () => {
    expect(displayName({ first_name: "   " }, "alan@x.y").first).toBe("Alan");
    expect(displayName({ first_name: "a".repeat(51) }, "alan@x.y").first).toBe("Alan");
  });
});
