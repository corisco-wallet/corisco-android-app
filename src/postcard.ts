// Minimal postcard (https://postcard.jamesmunns.com) encoder/decoder,
// covering exactly the `Request`/`Response` shapes firmware-core's
// ble.rs speaks (see that file's `Request`/`Response` enums) -- not a
// general-purpose postcard implementation. Verified against postcard's
// own documented wire format spec (not guessed): unsigned integers use
// little-endian-group LEB128 varints (7 data bits/byte, MSB = more-bytes
// flag); strings/byte sequences are `varint(usize) length` + raw bytes;
// `Option<T>` is a `0x00`/`0x01` tag byte then T if present; enum
// variants are `varint(u32)` discriminant (declaration order) then the
// variant's fields in order, struct fields with no names/tags at all
// (postcard is not self-describing -- both ends already know the shape).

export class PostcardWriter {
  private bytes: number[] = [];

  writeVarintU32(n: number): void {
    let v = n >>> 0;
    while (true) {
      const byte = v & 0x7f;
      v >>>= 7;
      if (v === 0) {
        this.bytes.push(byte);
        break;
      }
      this.bytes.push(byte | 0x80);
    }
  }

  writeBool(b: boolean): void {
    this.bytes.push(b ? 1 : 0);
  }

  writeBytes(data: Uint8Array): void {
    this.writeVarintU32(data.length);
    for (let i = 0; i < data.length; i++) this.bytes.push(data[i]!);
  }

  writeString(s: string): void {
    this.writeBytes(new TextEncoder().encode(s));
  }

  writeOptionBytes(data: Uint8Array | undefined): void {
    if (data === undefined) {
      this.bytes.push(0);
    } else {
      this.bytes.push(1);
      this.writeBytes(data);
    }
  }

  // u64 varint via bigint arithmetic, not the 32-bit bitwise ops
  // writeVarintU32 uses -- JS's `>>>`/`&` truncate to 32 bits, which
  // would silently corrupt a sat amount above ~4.29 billion.
  writeVarintU64(n: bigint): void {
    let v = n;
    while (true) {
      const byte = Number(v & 0x7fn);
      v >>= 7n;
      if (v === 0n) {
        this.bytes.push(byte);
        break;
      }
      this.bytes.push(byte | 0x80);
    }
  }

  writeOptionU64(n: bigint | undefined): void {
    if (n === undefined) {
      this.bytes.push(0);
    } else {
      this.bytes.push(1);
      this.writeVarintU64(n);
    }
  }

  writeOptionString(s: string | undefined): void {
    if (s === undefined) {
      this.bytes.push(0);
    } else {
      this.bytes.push(1);
      this.writeString(s);
    }
  }

  finish(): Uint8Array {
    return new Uint8Array(this.bytes);
  }
}

export class PostcardReader {
  private pos = 0;
  constructor(private buf: Uint8Array) {}

  private readByte(): number {
    // Without this, a missing byte could pass for a valid answer, such as "approved".
    if (this.remaining <= 0) throw new Error("decodeResponse: message is cut short");
    return this.buf[this.pos++]!;
  }

  readVarintU32(): number {
    let result = 0;
    let shift = 0;
    while (true) {
      const byte = this.readByte();
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    return result >>> 0;
  }

  readBool(): boolean {
    return this.readByte() !== 0;
  }

  readBytes(): Uint8Array {
    const len = this.readVarintU32();
    const out = this.buf.slice(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  readString(): string {
    return new TextDecoder().decode(this.readBytes());
  }

  get remaining(): number {
    return this.buf.length - this.pos;
  }
}

// -- Request (mirrors ble.rs's `Request` enum, declaration order matters --
// it IS the wire discriminant) --

export type StatechainCommitmentWire = {
  identifier: Uint8Array;
  hiding: Uint8Array;
  binding: Uint8Array;
};

export type PrevOutWire = { sats: bigint; script: Uint8Array };

// Mirrors ble.rs's `KeyDerivationRef` enum -- declaration order (Leaf,
// Deposit, StaticDeposit, Ecies, Random) is the wire discriminant, same as
// every other enum here.
export type KeyDerivationRefWire =
  | { type: "Leaf"; leafId: string }
  | { type: "Deposit" }
  | { type: "StaticDeposit"; idx: number }
  | { type: "Ecies"; ciphertext: Uint8Array }
  | { type: "Random" };

function writeKeyDerivationRef(w: PostcardWriter, kd: KeyDerivationRefWire): void {
  switch (kd.type) {
    case "Leaf":
      w.writeVarintU32(0);
      w.writeString(kd.leafId);
      break;
    case "Deposit":
      w.writeVarintU32(1);
      break;
    case "StaticDeposit":
      w.writeVarintU32(2);
      w.writeVarintU32(kd.idx);
      break;
    case "Ecies":
      w.writeVarintU32(3);
      w.writeBytes(kd.ciphertext);
      break;
    case "Random":
      w.writeVarintU32(4);
      break;
  }
}

export type Request =
  | { type: "Commit" }
  | {
      type: "Sign";
      commitmentId: number;
      leafId: string;
      message: Uint8Array;
      statechainCommitments: StatechainCommitmentWire[];
      verifyingKey: Uint8Array;
      adaptorPublicKey: Uint8Array | undefined;
      requiresConfirmation: boolean;
      // App-asserted, not verified against `message` -- see ble.rs's
      // `Request::Sign` doc comment on why that can't be done against the
      // real SDK (it only ever hands a signer the already-hashed sighash,
      // never the raw transaction).
      amountSats: bigint | undefined;
      destination: string | undefined;
    }
  | { type: "GetIdentityPublicKey" }
  | { type: "GetDepositPublicKey" }
  | { type: "GetLeafPublicKey"; leafId: string }
  | { type: "SignSchnorrIdentity"; message: Uint8Array }
  | { type: "SignEcdsaIdentity"; message: Uint8Array; compact: boolean }
  | {
      type: "SubtractAndSplitSecretWithProofs";
      first: KeyDerivationRefWire;
      second: KeyDerivationRefWire;
      threshold: number;
      numShares: number;
    }
  | { type: "DecryptEciesToPublicKey"; ciphertext: Uint8Array }
  | {
      type: "SubtractSplitAndEncrypt";
      first: KeyDerivationRefWire;
      second: KeyDerivationRefWire;
      receiverPublicKey: Uint8Array;
      threshold: number;
      numShares: number;
    }
  | { type: "GetDeviceInfo" }
  | { type: "ConfirmLogin" }
  | {
      type: "ApprovePayment";
      invoice: string;
      /** Only for an invoice that doesn't set an amount. */
      amountSats: bigint | undefined;
      maxFeeSats: bigint;
      /** The most the payment may swap with the provider to get coins of the right size. */
      maxSwapSats: bigint;
    }
  | {
      type: "SignTx";
      commitmentId: number;
      leafId: string;
      /** Without signatures; the device hashes it itself. */
      transaction: Uint8Array;
      prevouts: PrevOutWire[];
      statechainCommitments: StatechainCommitmentWire[];
      verifyingKey: Uint8Array;
      adaptorPublicKey: Uint8Array | undefined;
    }
  | {
      type: "ClaimLeaf";
      leafId: string;
      transferId: string;
      ciphertext: Uint8Array;
      senderSignature: Uint8Array;
      threshold: number;
      numShares: number;
    };

function writeStatechainCommitments(w: PostcardWriter, commitments: StatechainCommitmentWire[]): void {
  w.writeVarintU32(commitments.length);
  for (const sc of commitments) {
    w.writeBytes(sc.identifier);
    w.writeBytes(sc.hiding);
    w.writeBytes(sc.binding);
  }
}

export function encodeRequest(req: Request): Uint8Array {
  const w = new PostcardWriter();
  switch (req.type) {
    case "Commit":
      w.writeVarintU32(0);
      break;
    case "Sign":
      w.writeVarintU32(1);
      w.writeVarintU32(req.commitmentId);
      w.writeString(req.leafId);
      w.writeBytes(req.message);
      writeStatechainCommitments(w, req.statechainCommitments);
      w.writeBytes(req.verifyingKey);
      w.writeOptionBytes(req.adaptorPublicKey);
      w.writeBool(req.requiresConfirmation);
      w.writeOptionU64(req.amountSats);
      w.writeOptionString(req.destination);
      break;
    case "GetIdentityPublicKey":
      w.writeVarintU32(2);
      break;
    case "GetDepositPublicKey":
      w.writeVarintU32(3);
      break;
    case "GetLeafPublicKey":
      w.writeVarintU32(4);
      w.writeString(req.leafId);
      break;
    case "SignSchnorrIdentity":
      w.writeVarintU32(5);
      w.writeBytes(req.message);
      break;
    case "SignEcdsaIdentity":
      w.writeVarintU32(6);
      w.writeBytes(req.message);
      w.writeBool(req.compact);
      break;
    case "SubtractAndSplitSecretWithProofs":
      w.writeVarintU32(7);
      writeKeyDerivationRef(w, req.first);
      writeKeyDerivationRef(w, req.second);
      w.writeVarintU32(req.threshold);
      w.writeVarintU32(req.numShares);
      break;
    case "DecryptEciesToPublicKey":
      w.writeVarintU32(8);
      w.writeBytes(req.ciphertext);
      break;
    case "SubtractSplitAndEncrypt":
      w.writeVarintU32(9);
      writeKeyDerivationRef(w, req.first);
      writeKeyDerivationRef(w, req.second);
      w.writeBytes(req.receiverPublicKey);
      w.writeVarintU32(req.threshold);
      w.writeVarintU32(req.numShares);
      break;
    case "GetDeviceInfo":
      w.writeVarintU32(10);
      break;
    case "ConfirmLogin":
      w.writeVarintU32(11);
      break;
    case "ApprovePayment":
      w.writeVarintU32(12);
      w.writeString(req.invoice);
      w.writeOptionU64(req.amountSats);
      w.writeVarintU64(req.maxFeeSats);
      w.writeVarintU64(req.maxSwapSats);
      break;
    case "SignTx":
      w.writeVarintU32(13);
      w.writeVarintU32(req.commitmentId);
      w.writeString(req.leafId);
      w.writeBytes(req.transaction);
      w.writeVarintU32(req.prevouts.length);
      for (const prevout of req.prevouts) {
        w.writeVarintU64(prevout.sats);
        w.writeBytes(prevout.script);
      }
      writeStatechainCommitments(w, req.statechainCommitments);
      w.writeBytes(req.verifyingKey);
      w.writeOptionBytes(req.adaptorPublicKey);
      break;
    case "ClaimLeaf":
      w.writeVarintU32(14);
      w.writeString(req.leafId);
      w.writeString(req.transferId);
      w.writeBytes(req.ciphertext);
      w.writeBytes(req.senderSignature);
      w.writeVarintU32(req.threshold);
      w.writeVarintU32(req.numShares);
      break;
  }
  return w.finish();
}

// -- Response (mirrors ble.rs's `Response` enum) --

// Mirrors ble.rs's `ShareWire` struct (wire format for
// `signer_core::vss::VerifiableSecretShare`).
export type ShareWire = {
  threshold: number;
  index: number;
  share: Uint8Array;
  proofs: Uint8Array[];
};

function readShareWire(r: PostcardReader): ShareWire {
  const threshold = r.readVarintU32();
  const index = r.readVarintU32();
  const share = r.readBytes();
  const proofsLen = r.readVarintU32();
  const proofs: Uint8Array[] = [];
  for (let i = 0; i < proofsLen; i++) proofs.push(r.readBytes());
  return { threshold, index, share, proofs };
}

const LOGIN_OUTCOMES = ["Approved", "Declined", "TimedOut"] as const;
export type LoginOutcome = (typeof LOGIN_OUTCOMES)[number];

function readLoginOutcome(r: PostcardReader): LoginOutcome {
  const index = r.readVarintU32();
  const outcome = LOGIN_OUTCOMES[index];
  if (outcome === undefined) throw new Error(`decodeResponse: unknown LoginOutcome ${index}`);
  return outcome;
}

export type Response =
  | { type: "Commit"; commitmentId: number; hiding: Uint8Array; binding: Uint8Array }
  | { type: "Sign"; signatureShare: Uint8Array }
  | { type: "PublicKey"; publicKey: Uint8Array }
  | { type: "Signature"; signature: Uint8Array }
  | { type: "Error"; message: string }
  | { type: "Shares"; shares: ShareWire[] }
  | { type: "SubtractSplitAndEncrypt"; shares: ShareWire[]; secretCipher: Uint8Array }
  | { type: "DeviceInfo"; modelId: number; modelName: string; firmwareVersion: string; protocolVersion: number }
  | { type: "LoginResult"; outcome: LoginOutcome }
  | { type: "PaymentApproval"; approved: boolean };

export function decodeResponse(bytes: Uint8Array): Response {
  const r = new PostcardReader(bytes);
  const variant = r.readVarintU32();
  switch (variant) {
    case 0:
      return { type: "Commit", commitmentId: r.readVarintU32(), hiding: r.readBytes(), binding: r.readBytes() };
    case 1:
      return { type: "Sign", signatureShare: r.readBytes() };
    case 2:
      return { type: "PublicKey", publicKey: r.readBytes() };
    case 3:
      return { type: "Signature", signature: r.readBytes() };
    case 4:
      return { type: "Error", message: r.readString() };
    case 5: {
      const len = r.readVarintU32();
      const shares: ShareWire[] = [];
      for (let i = 0; i < len; i++) shares.push(readShareWire(r));
      return { type: "Shares", shares };
    }
    case 6: {
      const len = r.readVarintU32();
      const shares: ShareWire[] = [];
      for (let i = 0; i < len; i++) shares.push(readShareWire(r));
      return { type: "SubtractSplitAndEncrypt", shares, secretCipher: r.readBytes() };
    }
    case 7:
      return {
        type: "DeviceInfo",
        modelId: r.readVarintU32(),
        modelName: r.readString(),
        firmwareVersion: r.readString(),
        protocolVersion: r.readVarintU32(),
      };
    case 8:
      return { type: "LoginResult", outcome: readLoginOutcome(r) };
    case 9:
      return { type: "PaymentApproval", approved: r.readBool() };
    default:
      throw new Error(`decodeResponse: unknown Response variant ${variant}`);
  }
}
