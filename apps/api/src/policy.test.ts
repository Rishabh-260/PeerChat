import { describe, expect, it } from "vitest";
import { checkCapacity, fallbackRecipients, normalizedDirectKey } from "./policy.js";

describe("conversation policies", () => {
  it("generates one canonical key for a direct pair", () => {
    expect(normalizedDirectKey("user-a", "user-b")).toBe(normalizedDirectKey("user-b", "user-a"));
  });
  it("allows the fourth member and rejects a fifth", () => {
    expect(() => checkCapacity(3)).not.toThrow();
    expect(() => checkCapacity(4)).toThrow("full");
  });
  it("only sends fallback to members without a peer receipt", () => {
    expect(fallbackRecipients(["a", "b", "c", "d"], "a", ["b", "x"])).toEqual(["c", "d"]);
    expect(fallbackRecipients(["a", "b"], "a", [])).toEqual(["b"]);
    expect(fallbackRecipients(["a", "b"], "a", ["b"])).toEqual([]);
  });
});
