import { beforeAll, describe, expect, it } from "vitest";
import { getSigHashFromMultiInputTx, getSigHashFromTx, getTxFromRawTxBytes } from "@buildonspark/spark-sdk";
import { findSigningTransaction, rememberSigningTransactions } from "../src/signing-transactions";

const script = new Uint8Array([0x51, 0x20, ...new Array(32).fill(0x44)]);
const prevout = { script, amount: 2_000n };

let sequence = 0;
function transaction(inputs = 1) {
  const input = "11".repeat(32) + "00000000" + "00" + (++sequence).toString(16).padStart(8, "0");
  const output = "e803000000000000" + "22" + "5120" + "22".repeat(32);
  const hex = "03000000" + `0${inputs}` + input.repeat(inputs) + "01" + output + "00000000";
  return getTxFromRawTxBytes(new Uint8Array(Buffer.from(hex, "hex")));
}

describe("signing transactions", () => {
  beforeAll(() => rememberSigningTransactions());

  it("finds the transaction behind a hash", () => {
    const tx = transaction();
    expect(findSigningTransaction(getSigHashFromTx(tx, 0, prevout))).toEqual({
      transaction: tx.toBytes(true, false),
      prevouts: [{ sats: 2_000n, script }],
    });
  });

  it("knows nothing about other hashes", () => {
    expect(findSigningTransaction(new Uint8Array(32))).toBeUndefined();
  });

  it("leaves out hashes the device wouldn't get from the transaction", () => {
    const SIGHASH_ALL = 1;
    const twoInputs = getSigHashFromMultiInputTx(transaction(2), 0, [prevout, prevout]);
    const otherType = transaction().preimageWitnessV1(0, [script], SIGHASH_ALL, [2_000n]);
    const scriptPath = transaction().preimageWitnessV1(0, [script], 0, [2_000n], undefined, new Uint8Array([0x51]));
    for (const hash of [twoInputs, otherType, scriptPath]) expect(findSigningTransaction(hash)).toBeUndefined();
  });

  it("forgets the oldest hashes instead of growing forever", () => {
    const first = getSigHashFromTx(transaction(), 0, prevout);
    let last = first;
    for (let i = 0; i < 2048; i++) last = getSigHashFromTx(transaction(), 0, prevout);
    expect(findSigningTransaction(first)).toBeUndefined();
    expect(findSigningTransaction(last)).toBeDefined();
  });
});
