import { describe, expect, it, vi } from "vitest";
import {
  KeyDerivationType,
  SparkWallet,
  getSigHashFromTx,
  getTxFromRawTxBytes,
  type SignFrostParams,
} from "@buildonspark/spark-sdk";

vi.mock("react-native", () => ({ PermissionsAndroid: {}, Platform: { OS: "android" } }));
vi.mock("react-native-ble-plx", () => ({ BleManager: class {} }));

import { BleHardwareSigner, PaymentChangedError, PaymentDeclinedError, type IncomingTransfer } from "../src/ble-hardware-signer";
import { DeviceError } from "../src/device-error";
import { HardwareSparkWallet } from "../src/hardware-spark-wallet";
import { supportsPaymentApproval } from "../src/payment-approval";
import type { Request, Response } from "../src/postcard";

type Answers = Partial<Record<Request["type"], Response | Error>>;

const SHARES: Response = { type: "Shares", shares: [] };
const DEFAULT_ANSWERS: Answers = {
  Commit: { type: "Commit", hiding: new Uint8Array(33), binding: new Uint8Array(33), commitmentId: 1 },
  Sign: { type: "Sign", signatureShare: new Uint8Array(32).fill(1) },
  SignTx: { type: "Sign", signatureShare: new Uint8Array(32).fill(2) },
  SubtractAndSplitSecretWithProofs: SHARES,
  ClaimLeaf: SHARES,
  ApprovePayment: { type: "PaymentApproval", approved: true },
};

function fakeDevice(answers: Answers = {}) {
  const requests: Request[] = [];
  const conn = {
    async request(req: Request): Promise<Response> {
      if (req.type !== "Commit") requests.push(req);
      const answer = { ...DEFAULT_ANSWERS, ...answers }[req.type];
      if (answer === undefined) throw new Error(`unexpected request: ${req.type}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { conn: conn as never, requests, types: () => requests.map((r) => r.type) };
}

// One input, one output, and a witness that must not reach the device.
const SIGNED_TX = new Uint8Array(
  Buffer.from(
    "030000000001" + "01" + "11".repeat(32) + "00000000" + "00" + "6c070040" + "01" + "e803000000000000" + "22" + "5120" + "22".repeat(32) + "0140" + "33".repeat(64) + "00000000",
    "hex",
  ),
);
const PREVOUT = { script: new Uint8Array([0x51, 0x20, ...new Array(32).fill(0x44)]), amount: 2_000n };

const SEQUENCE_OFFSET = 44;
let sequence = 0;
/** A hash made by the SDK, as in a real payment, with the transaction it stands for. */
function sdkHash() {
  const raw = SIGNED_TX.slice();
  raw[SEQUENCE_OFFSET] = ++sequence;
  const tx = getTxFromRawTxBytes(raw);
  return { hash: getSigHashFromTx(tx, 0, PREVOUT), unsigned: tx.toBytes(true, false) };
}

async function sign(signer: BleHardwareSigner, message: Uint8Array, adaptorPubKey = new Uint8Array(0)) {
  const { commitment } = await signer.getRandomSigningCommitment();
  return signer.signFrost({
    message,
    keyDerivation: { type: KeyDerivationType.LEAF, path: "leaf-1" },
    publicKey: new Uint8Array(33),
    verifyingKey: new Uint8Array(33),
    selfCommitment: { commitment },
    statechainCommitments: {},
    adaptorPubKey,
  } as unknown as SignFrostParams);
}

const payment = { amountSats: 1_000n, destination: "lnbc…abcd" };
const invoice = { invoice: "LNBC10U1EXAMPLE", maxFeeSats: 10n, maxSwapSats: 4_096n };

describe("supportsPaymentApproval", () => {
  it("is false for firmware that doesn't know the request", async () => {
    const { conn } = fakeDevice({ ApprovePayment: new DeviceError("bad request framing/encoding: SerdeDeCustom") });
    expect(await supportsPaymentApproval(conn)).toBe(false);
  });

  it("is true for firmware that refuses the empty invoice", async () => {
    const { conn } = fakeDevice({ ApprovePayment: new DeviceError("can't read the invoice: Format") });
    expect(await supportsPaymentApproval(conn)).toBe(true);
  });

  it("fails on a dropped link instead of guessing", async () => {
    const failure = new Error("Device was disconnected");
    const { conn } = fakeDevice({ ApprovePayment: failure });
    await expect(supportsPaymentApproval(conn)).rejects.toBe(failure);
  });
});

describe("approvePayment", () => {
  it("returns true once the user accepts", async () => {
    const { conn, requests } = fakeDevice();
    expect(await new BleHardwareSigner(conn, true).approvePayment(invoice)).toBe(true);
    expect(requests).toEqual([
      { type: "ApprovePayment", invoice: "lnbc10u1example", amountSats: undefined, maxFeeSats: 10n, maxSwapSats: 4_096n },
    ]);
  });

  it("throws when the user declines", async () => {
    const { conn } = fakeDevice({ ApprovePayment: { type: "PaymentApproval", approved: false } });
    await expect(new BleHardwareSigner(conn, true).approvePayment(invoice)).rejects.toBeInstanceOf(PaymentDeclinedError);
  });

  it("returns false when the device can't read the invoice", async () => {
    const { conn } = fakeDevice({ ApprovePayment: new DeviceError("can't read the invoice: Format") });
    expect(await new BleHardwareSigner(conn, true).approvePayment(invoice)).toBe(false);
  });

  it("fails on a dropped link", async () => {
    const { conn } = fakeDevice({ ApprovePayment: new Error("Device was disconnected") });
    await expect(new BleHardwareSigner(conn, true).approvePayment(invoice)).rejects.toThrow("disconnected");
  });

  it("sends nothing to older firmware", async () => {
    const { conn, requests } = fakeDevice();
    expect(await new BleHardwareSigner(conn).approvePayment(invoice)).toBe(false);
    expect(requests).toEqual([]);
  });
});

describe("signing", () => {
  it("sends the transaction, without its witness, for an approved payment", async () => {
    const { conn, requests } = fakeDevice();
    const signer = new BleHardwareSigner(conn, true);
    const { hash, unsigned } = sdkHash();
    const counted: Array<number | null> = [];
    signer.onSignatureConfirmed = (n) => counted.push(n);

    const share = await signer.withSpendContext({ ...payment, approved: true }, () => sign(signer, hash));

    expect(share).toEqual(new Uint8Array(32).fill(2));
    expect(requests).toMatchObject([
      { type: "SignTx", commitmentId: 1, leafId: "leaf-1", transaction: unsigned, prevouts: [{ sats: 2_000n, script: PREVOUT.script }] },
    ]);
    expect(unsigned.length).toBeLessThan(SIGNED_TX.length - 64);
    expect(counted).toEqual([null]);
  });

  it("confirms each signature when the payment wasn't approved as a whole", async () => {
    const { conn, requests } = fakeDevice();
    const signer = new BleHardwareSigner(conn, true);
    await signer.withSpendContext({ ...payment, approved: false }, () => sign(signer, sdkHash().hash));
    expect(requests).toMatchObject([{ type: "Sign", requiresConfirmation: true, amountSats: 1_000n }]);
  });

  it("confirms a hash of unknown origin even in an approved payment", async () => {
    const { conn, requests } = fakeDevice();
    const signer = new BleHardwareSigner(conn, true);
    await signer.withSpendContext({ ...payment, approved: true }, () => sign(signer, new Uint8Array(32).fill(9)));
    expect(requests).toMatchObject([{ type: "Sign", requiresConfirmation: true }]);
  });

  it("only uses Sign with older firmware", async () => {
    const { conn, types } = fakeDevice();
    await sign(new BleHardwareSigner(conn), sdkHash().hash);
    expect(types()).toEqual(["Sign"]);
  });

  it("doesn't turn a refusal into a prompt", async () => {
    const { conn, types } = fakeDevice({ SignTx: new DeviceError("not signed: Destination") });
    const signer = new BleHardwareSigner(conn, true);
    await expect(
      signer.withSpendContext({ ...payment, approved: true }, () => sign(signer, sdkHash().hash)),
    ).rejects.toThrow("not signed");
    expect(types()).toEqual(["SignTx"]);
    expect(signer.refusesBackgroundSwaps).toBe(false);
  });
});

describe("a payment beyond its approved limits", () => {
  const overLimit = new DeviceError("not signed: more than the approved amount");

  it("is reported as changed, whatever the SDK makes of the device's error", async () => {
    const signer = new BleHardwareSigner(fakeDevice({ SignTx: overLimit }).conn, true);
    const pay = signer.withSpendContext({ ...payment, approved: true }, async () => {
      await sign(signer, sdkHash().hash).catch((err) => {
        throw new Error(`SDK: ${err.message} [clientEnv: js]`);
      });
    });
    await expect(pay).rejects.toBeInstanceOf(PaymentChangedError);
  });

  it("doesn't affect the next payment", async () => {
    const answers: Answers = { SignTx: overLimit };
    const signer = new BleHardwareSigner(fakeDevice(answers).conn, true);
    const pay = (fn: () => Promise<unknown>) => signer.withSpendContext({ ...payment, approved: true }, fn);
    await expect(pay(() => sign(signer, sdkHash().hash))).rejects.toBeInstanceOf(PaymentChangedError);
    await expect(pay(() => Promise.reject(new Error("no route")))).rejects.toThrow("no route");
  });
});

describe("background swaps", () => {
  const adaptor = new Uint8Array(33).fill(2);

  it("stop after the device refuses one", async () => {
    const { conn, types } = fakeDevice({ SignTx: new DeviceError("not signed: NotApproved") });
    const signer = new BleHardwareSigner(conn, true);
    await expect(sign(signer, sdkHash().hash, adaptor)).rejects.toThrow("not signed");
    await expect(sign(signer, sdkHash().hash, adaptor)).rejects.toThrow("only swaps coins for a payment");
    expect(types()).toEqual(["SignTx"]);

    const sdkOptimize = vi.spyOn(SparkWallet.prototype, "optimizeLeaves");
    const wallet = new HardwareSparkWallet({ network: "REGTEST", signerWithPreExistingKeys: true }, signer);
    for await (const _ of wallet.optimizeLeaves());
    expect(sdkOptimize).not.toHaveBeenCalled();
    sdkOptimize.mockRestore();
  });

  it("aren't given up because of some other refusal", async () => {
    const { conn } = fakeDevice({ SignTx: new DeviceError("not signed: Fee") });
    const signer = new BleHardwareSigner(conn, true);
    await expect(sign(signer, sdkHash().hash)).rejects.toThrow("not signed");
    expect(signer.refusesBackgroundSwaps).toBe(false);
  });

  it("still work inside an approved payment", async () => {
    const answers: Answers = { SignTx: new DeviceError("not signed: NotApproved") };
    const { conn, types } = fakeDevice(answers);
    const signer = new BleHardwareSigner(conn, true);
    await expect(sign(signer, sdkHash().hash, adaptor)).rejects.toThrow();
    await expect(
      signer.withSpendContext({ ...payment, approved: true }, () => sign(signer, sdkHash().hash, adaptor)),
    ).rejects.toThrow("not signed");
    expect(types()).toEqual(["SignTx", "SignTx"]);
  });
});

describe("claiming", () => {
  const secretCipher = new Uint8Array(129).fill(7);
  const signature = new Uint8Array(64).fill(8);
  const transfer = (sig: unknown) => ({ id: "transfer-1", leaves: [{ secretCipher, sig }] }) as unknown as IncomingTransfer;
  const signed = transfer({ $case: "signature", signature });
  const claim = (signer: BleHardwareSigner) =>
    signer.subtractAndSplitSecretWithProofsGivenDerivations({
      first: { type: KeyDerivationType.ECIES, path: secretCipher },
      second: { type: KeyDerivationType.LEAF, path: "leaf-1" },
      threshold: 2,
      numShares: 3,
    } as Parameters<BleHardwareSigner["subtractAndSplitSecretWithProofsGivenDerivations"]>[0]);

  it("shows the device who sent the coin", async () => {
    const { conn, requests } = fakeDevice();
    const signer = new BleHardwareSigner(conn, true);
    signer.rememberSender(signed);
    await claim(signer);
    expect(requests).toEqual([
      {
        type: "ClaimLeaf",
        leafId: "leaf-1",
        transferId: "transfer-1",
        ciphertext: secretCipher,
        senderSignature: signature,
        threshold: 2,
        numShares: 3,
      },
    ]);
  });

  it("lets the device ask the user when it doesn't know the sender", async () => {
    const { conn, types } = fakeDevice({ ClaimLeaf: new DeviceError("the sender is not the Spark service provider") });
    const signer = new BleHardwareSigner(conn, true);
    signer.rememberSender(signed);
    await claim(signer);
    expect(types()).toEqual(["ClaimLeaf", "SubtractAndSplitSecretWithProofs"]);
  });

  it("doesn't ask again after a dropped link", async () => {
    const { conn, types } = fakeDevice({ ClaimLeaf: new Error("Device was disconnected") });
    const signer = new BleHardwareSigner(conn, true);
    signer.rememberSender(signed);
    await expect(claim(signer)).rejects.toThrow("disconnected");
    expect(types()).toEqual(["ClaimLeaf"]);
  });

  it("claims the old way with older firmware or without a usable signature", async () => {
    const old = fakeDevice();
    const oldSigner = new BleHardwareSigner(old.conn);
    oldSigner.rememberSender(signed);
    await claim(oldSigner);
    expect(old.types()).toEqual(["SubtractAndSplitSecretWithProofs"]);

    const unsigned = fakeDevice();
    const signer = new BleHardwareSigner(unsigned.conn, true);
    signer.rememberSender(transfer(undefined));
    await claim(signer);
    expect(unsigned.types()).toEqual(["SubtractAndSplitSecretWithProofs"]);
  });

  it("learns the sender from the wallet before the SDK checks the transfer", async () => {
    const { conn, types } = fakeDevice();
    const signer = new BleHardwareSigner(conn, true);
    const wallet = new HardwareSparkWallet({ network: "REGTEST", signerWithPreExistingKeys: true }, signer);
    const { transferService } = wallet as unknown as {
      transferService: { verifyPendingTransfer(t: IncomingTransfer): Promise<unknown> };
    };
    await expect(transferService.verifyPendingTransfer(signed)).rejects.toThrow();
    await claim(signer);
    expect(types()).toEqual(["ClaimLeaf"]);
  });
});
