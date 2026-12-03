import { describe, expect, it } from "vitest";
import { normalizeError, ApiError } from "./api";

describe("normalizeError", () => {
  const signup422Body = {
    detail: [
      {
        type: "value_error",
        loc: ["body", "email"],
        msg:
          "value is not a valid email address: The part after the @-sign is a special-use or reserved name that cannot be used with email.",
        input: "signup-mvetzaj1404q@freebuff.test",
        ctx: {
          reason:
            "The part after the @-sign is a special-use or reserved name that cannot be used with email.",
        },
      },
    ],
  };

  it("flattens the exact signup 422 validation array that crashed the page", () => {
    const err = new ApiError("", 422, signup422Body);
    expect(normalizeError(err)).toBe(
      "body.email: value is not a valid email address: The part after the @-sign is a special-use or reserved name that cannot be used with email."
    );
  });

  it("renders a plain string detail directly (e.g. 401)", () => {
    expect(
      normalizeError(new ApiError("Not authenticated", 401, { detail: "Not authenticated" }))
    ).toBe("Not authenticated");
  });

  it("renders the message field of a plain thrown object", () => {
    expect(normalizeError({ message: "Network Error" })).toBe("Network Error");
  });

  it("falls back to Request failed for null/undefined", () => {
    expect(normalizeError(null)).toBe("Request failed");
    expect(normalizeError(undefined)).toBe("Request failed");
  });

  it("renders a thrown string as-is", () => {
    expect(normalizeError("boom")).toBe("boom");
  });

  it("only ever returns a string, so JSX rendering cannot throw React error #31", () => {
    const dangerous: unknown[] = [
      signup422Body.detail,
      ["first", "second"],
      { foo: 1, bar: [1, 2, 3] },
      { data: { detail: signup422Body.detail } },
      [{ msg: "x" }],
      { message: { toString: () => "x" } },
      null,
      undefined,
    ];
    for (const v of dangerous) {
      expect(typeof normalizeError(v)).toBe("string");
    }
  });
});
