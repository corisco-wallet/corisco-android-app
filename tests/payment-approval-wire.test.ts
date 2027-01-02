import { describe, expect, it } from "vitest";
import { decodeResponse, encodeRequest } from "../src/postcard";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (h: string) => new Uint8Array(Buffer.from(h, "hex"));

// The pinned firmware release predates these messages, so the contract tests don't cover them yet.
describe("payment approval messages", () => {
  it("encodes ApprovePayment", () => {
    const request = { type: "ApprovePayment", invoice: "lnbc2500u1example" } as const;
    expect(hex(encodeRequest({ ...request, amountSats: undefined, maxFeeSats: 710n, maxSwapSats: 0n }))).toBe(
      "0c116c6e62633235303075316578616d706c6500c60500",
    );
    const large = { amountSats: 5_000_000_000n, maxFeeSats: 5_000_000_001n, maxSwapSats: 5_000_000_002n };
    expect(hex(encodeRequest({ ...request, ...large }))).toBe(
      "0c116c6e62633235303075316578616d706c650180e497d01281e497d01282e497d012",
    );
  });

  it("encodes SignTx", () => {
    const bytes = encodeRequest({
      type: "SignTx",
      commitmentId: 70_000,
      leafId: "leaf-1",
      transaction: unhex("0a0b"),
      prevouts: [{ sats: 5_000_000_000n, script: unhex("5120") }],
      statechainCommitments: [{ identifier: unhex("01"), hiding: unhex("02"), binding: unhex("03") }],
      verifyingKey: unhex("04"),
      adaptorPublicKey: unhex("05"),
    });
    expect(hex(bytes)).toBe(
      "0d" + "f0a204" + "066c6561662d31" + "020a0b" + "01" + "80e497d012" + "025120" + "01" + "0101" + "0102" + "0103" + "0104" + "010105",
    );
  });

  it("encodes ClaimLeaf", () => {
    const bytes = encodeRequest({
      type: "ClaimLeaf",
      leafId: "leaf-1",
      transferId: "transfer-1",
      ciphertext: unhex("0304"),
      senderSignature: unhex("0607"),
      threshold: 2,
      numShares: 3,
    });
    expect(hex(bytes)).toBe("0e" + "066c6561662d31" + "0a7472616e736665722d31" + "020304" + "020607" + "02" + "03");
  });

  it("decodes PaymentApproval", () => {
    expect(decodeResponse(unhex("0901"))).toEqual({ type: "PaymentApproval", approved: true });
    expect(decodeResponse(unhex("0900"))).toEqual({ type: "PaymentApproval", approved: false });
  });

  it("doesn't take a PaymentApproval that is cut short for an approval", () => {
    expect(() => decodeResponse(unhex("09"))).toThrow("cut short");
  });
});
