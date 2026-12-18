import { isNonEmptyString, isObjectIdString } from "../validation";

describe("isNonEmptyString", () => {
  it("accepts a non-empty string", () => {
    expect(isNonEmptyString("user@example.com")).toBe(true);
  });

  it.each([[""], [undefined], [null], [42], [{ $regex: "^a" }], [["a"]]])("rejects %p", (value) => {
    expect(isNonEmptyString(value)).toBe(false);
  });
});

describe("isObjectIdString", () => {
  it("accepts a 24-character hex id", () => {
    expect(isObjectIdString("64b7f0c2a1b2c3d4e5f60123")).toBe(true);
  });

  it.each([["challenge-id"], ["64b7f0c2a1b2c3d4e5f6012"], [{ $ne: null }], [undefined]])(
    "rejects %p",
    (value) => {
      expect(isObjectIdString(value)).toBe(false);
    }
  );
});
