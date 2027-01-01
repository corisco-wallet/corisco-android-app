import { getTxFromRawTxBytes } from "@buildonspark/spark-sdk";
import { bytesToHex } from "./hex";
import type { PrevOutWire } from "./postcard";

export type SigningTransaction = { transaction: Uint8Array; prevouts: PrevOutWire[] };

const SIGHASH_DEFAULT = 0;
const MAX_REMEMBERED = 2048;
const remembered = new Map<string, SigningTransaction>();
let installed = false;

// One input and one empty output: the smallest transaction that parses.
const EMPTY_TRANSACTION = new Uint8Array([2, 0, 0, 0, 1, ...new Array(41).fill(0), 1, ...new Array(9).fill(0), 0, 0, 0, 0]);

/**
 * The SDK asks for a signature by hash alone, so this keeps the transaction behind every hash it
 * computes. The class comes from the SDK's own parser: a separate import could be another copy.
 */
export function rememberSigningTransactions(): void {
  if (installed) return;
  installed = true;
  const prototype = Object.getPrototypeOf(getTxFromRawTxBytes(EMPTY_TRANSACTION)) as ReturnType<typeof getTxFromRawTxBytes>;
  const original = prototype.preimageWitnessV1;
  prototype.preimageWitnessV1 = function (...args) {
    const hash = original.apply(this, args);
    const [inputIndex, scripts, hashType, amounts, , leafScript, , annex] = args;
    // The device hashes only this shape itself; anything else goes to it as a hash to confirm.
    if (inputIndex === 0 && scripts.length === 1 && hashType === SIGHASH_DEFAULT && !leafScript && !annex) {
      remember(hash, {
        transaction: this.toBytes(true, false),
        prevouts: [{ sats: amounts[0]!, script: scripts[0]! }],
      });
    }
    return hash;
  };
}

function remember(hash: Uint8Array, signing: SigningTransaction): void {
  if (remembered.size >= MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
  remembered.set(bytesToHex(hash), signing);
}

export function findSigningTransaction(hash: Uint8Array): SigningTransaction | undefined {
  return remembered.get(bytesToHex(hash));
}
