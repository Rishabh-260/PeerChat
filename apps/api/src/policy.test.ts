import { describe, expect, it } from "vitest";
import { isAllowedUpload, MAX_FILE_BYTES, MAX_GROUP_MEMBERS, normalizedDirectKey } from "./policy.js";

describe("conversation and upload policies", () => {
  it("generates one canonical key for a direct pair", () => {
    expect(normalizedDirectKey("user-a", "user-b")).toBe(normalizedDirectKey("user-b", "user-a"));
  });
  it("caps a P2P group at four participants", () => {
    expect(MAX_GROUP_MEMBERS).toBe(4);
  });
  it("accepts supported files up to 25 MB", () => {
    expect(isAllowedUpload("application/pdf", MAX_FILE_BYTES)).toBe(true);
  });
  it("rejects oversized and unlisted file types", () => {
    expect(isAllowedUpload("application/pdf", MAX_FILE_BYTES + 1)).toBe(false);
    expect(isAllowedUpload("application/x-msdownload", 1024)).toBe(false);
    expect(isAllowedUpload("application/octet-stream", 1024)).toBe(false);
  });
});
