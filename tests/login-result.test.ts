import { describe, expect, it } from "vitest";
import { decodeResponse } from "../src/postcard";

describe("LoginResult decoding", () => {
  it.each([
    ["missing outcome", [8]],
    ["cut-off outcome", [8, 0x80]],
    ["unknown outcome", [8, 3]],
  ])("never reads a %s as approval", (_name, bytes) => {
    expect(() => decodeResponse(new Uint8Array(bytes))).toThrow("decodeResponse");
  });
});
