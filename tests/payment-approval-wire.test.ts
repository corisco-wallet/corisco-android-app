import { describe, expect, it } from "vitest";
import { decodeResponse } from "../src/postcard";

describe("payment approval messages", () => {
  it("doesn't take a PaymentApproval that is cut short for an approval", () => {
    expect(() => decodeResponse(new Uint8Array([0x09]))).toThrow("cut short");
  });
});
