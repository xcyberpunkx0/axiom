import { describe, expect, it } from "vitest";
import { displayName, nameError } from "./profile";

describe("displayName", () => {
  it("uses the stored names, trimmed", () => {
    expect(displayName({ first_name: " Ada ", last_name: "Lovelace" })).toEqual({
      first: "Ada",
      last: "Lovelace",
    });
  });

  it("never derives a name from the email: no usable first name means none", () => {
    expect(displayName({})).toEqual({ first: "", last: "" });
    expect(displayName(undefined)).toEqual({ first: "", last: "" });
    expect(displayName({ first_name: "   " }).first).toBe("");
    expect(displayName({ first_name: "a".repeat(51) }).first).toBe("");
  });
});

describe("nameError", () => {
  it("needs both names after trimming", () => {
    expect(nameError("Ada", "Lovelace")).toBeNull();
    expect(nameError("  ", "Lovelace")).toBe("Enter your first and last name.");
    expect(nameError("Ada", "")).toBe("Enter your first and last name.");
  });
});
