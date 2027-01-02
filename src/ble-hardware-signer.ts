// Real hardware transport for `SparkSigner`, over `ble-transport.ts`'s
// connection to the firmware's actual BLE GATT service. Built on
// `signerWithPreExistingKeys` -- no private key material ever touches
// this process; every signing operation is a round trip to the device.
//
// Covers identity/deposit/leaf public keys, FROST commit/sign (including
// the adaptor-signature path Lightning leaf-swaps need), identity-key
// Schnorr/ECDSA signing, and the full leaf-ownership-transfer "key tweak"
// pair: `subtractAndSplitSecretWithProofsGivenDerivations` + `decryptEcies`
// (receiving/claiming) and `subtractSplitAndEncrypt` (sending a leaf-swap
// payment, i.e. one whose leaves don't sum to the exact invoice amount).
//
// Still NOT covered: `subtractPrivateKeysGivenDerivationPaths` and
// `splitSecretWithProofs` standalone -- neither is on any path exercised
// yet; they fall through to `DefaultSparkSigner`'s base implementation,
// which throws (no local private key material to read, by design) rather
// than silently failing insecurely. Add them here the same way once
// something real needs them.

import {
  DefaultSparkSigner,
  KeyDerivationType,
  type KeyDerivation,
  type SignFrostParams,
  type SigningCommitment,
  type SigningCommitmentWithOptionalNonce,
  type SplitSecretWithProofsParams,
  type SubtractSplitAndEncryptParams,
  type SubtractSplitAndEncryptResult,
  type TransferService,
  type VerifiableSecretShare,
} from "@buildonspark/spark-sdk";
import { BleSignerConnection } from "./ble-transport";
import { DeviceError } from "./device-error";
import { bytesToHex } from "./hex";
import type { KeyDerivationRefWire, ShareWire, StatechainCommitmentWire } from "./postcard";
import { findSigningTransaction, rememberSigningTransactions } from "./signing-transactions";

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** Translates the SDK's `KeyDerivation` union into `postcard.ts`'s binary
 * wire shape (raw ciphertext bytes, matching `ble.rs`'s `KeyDerivationRef`). */
function toKeyDerivationRefWire(kd: KeyDerivation): KeyDerivationRefWire {
  switch (kd.type) {
    case KeyDerivationType.LEAF:
      return { type: "Leaf", leafId: kd.path };
    case KeyDerivationType.DEPOSIT:
      return { type: "Deposit" };
    case KeyDerivationType.STATIC_DEPOSIT:
      return { type: "StaticDeposit", idx: kd.path };
    case KeyDerivationType.ECIES:
      return { type: "Ecies", ciphertext: kd.path };
    case KeyDerivationType.RANDOM:
      return { type: "Random" };
  }
}

function sharesFromWire(shares: ShareWire[]): VerifiableSecretShare[] {
  return shares.map((s) => ({ threshold: s.threshold, index: s.index, share: s.share, proofs: s.proofs }));
}

export class PaymentDeclinedError extends Error {
  constructor() {
    super("payment declined on device");
    this.name = "PaymentDeclinedError";
  }
}

/** The fee or the coins changed after the limits of a payment were worked out. Nothing was sent. */
export class PaymentChangedError extends Error {
  constructor() {
    super("payment changed before it was signed");
    this.name = "PaymentChangedError";
  }
}

/** How the device refuses a signature beyond the limits the user approved. */
const OVER_LIMIT = "more than the approved amount";

export type IncomingTransfer = Parameters<TransferService["verifyPendingTransfer"]>[0];

type SpendContext = {
  amountSats: bigint;
  destination: string;
  /** From `approvePayment`: the device already approved the whole payment. */
  approved?: boolean;
};

export class BleHardwareSigner extends DefaultSparkSigner {
  /** Called with the number of device signatures confirmed so far during a payment, and null once it ends. */
  onSignatureConfirmed?: (confirmed: number | null) => void;
  private confirmedInSpend = 0;

  // Keyed by object identity, same as HardwareBridgeSigner -- the SDK
  // hands back the exact same SigningCommitment object in signFrost's
  // selfCommitment later.
  private pendingCommitmentIds = new Map<SigningCommitment, number>();

  // Depth counter, not a plain bool, so one nested/concurrent claim call finishing doesn't
  // re-enable confirmation while a sibling is still in flight. Claims send requiresConfirmation
  // false so they need no taps; the device still prompts for any leaf it didn't see being claimed.
  private spendConfirmationSuppressedDepth = 0;

  // Set only while a `withSpendContext`-wrapped send is in flight; `null`
  // otherwise. Just the display context -- deliberately does NOT also
  // carry any "skip confirmation for this leaf" logic: there is no way to
  // verify from a `SignFrostParams` alone that a given `Sign` call
  // corresponds to the leaf the app claims it does, so a filter like that
  // is unsafe -- it would let a real spend go through with no on-device
  // confirmation at all.
  private spendContext: (SpendContext & { overLimit?: boolean }) | null = null;

  /** Set once the device refuses to hand coins to the provider while no payment is approved. */
  refusesBackgroundSwaps = false;

  // Who sent each encrypted key share, by ciphertext: the SDK passes the signer only the ciphertext.
  private senders = new Map<string, { transferId: string; senderSignature: Uint8Array }>();

  /** `approvesPayments`: from `supportsPaymentApproval`, read on this same connection. */
  constructor(
    private conn: BleSignerConnection,
    private readonly approvesPayments = false,
  ) {
    super();
    if (approvesPayments) rememberSigningTransactions();
  }

  /** Asks for the one tap that covers a whole payment, and throws if it's declined. Returns false
   * if the device can't ask, in which case it confirms each signature instead. */
  async approvePayment({
    invoice,
    amountSats,
    maxFeeSats,
    maxSwapSats,
  }: {
    invoice: string;
    amountSats?: bigint;
    maxFeeSats: bigint;
    maxSwapSats: bigint;
  }): Promise<boolean> {
    if (!this.approvesPayments) return false;
    let resp;
    try {
      resp = await this.conn.request({
        type: "ApprovePayment",
        invoice: invoice.toLowerCase(),
        amountSats,
        maxFeeSats,
        maxSwapSats,
      });
    } catch (err) {
      if (err instanceof DeviceError) return false;
      throw err;
    }
    if (resp.type !== "PaymentApproval") throw new Error(`unexpected response to ApprovePayment: ${resp.type}`);
    if (!resp.approved) throw new PaymentDeclinedError();
    return true;
  }

  /** Call before the SDK claims `transfer`, so the device can check who sent it. */
  rememberSender(transfer: IncomingTransfer): void {
    if (!this.approvesPayments) return;
    for (const { secretCipher, sig } of transfer.leaves) {
      if (sig?.$case !== "signature") continue;
      this.senders.set(bytesToHex(secretCipher), { transferId: transfer.id, senderSignature: sig.signature });
    }
  }

  /** Marks the `Sign` requests `fn` triggers as claim refund-tx signatures (`requiresConfirmation:
   * false`). Only wrap claim-shaped operations: the device skips the prompt only for leaves it saw
   * being claimed, but this class can't verify from a `SignFrostParams` what a call is for. */
  async withoutSpendConfirmation<T>(fn: () => Promise<T>): Promise<T> {
    this.spendConfirmationSuppressedDepth++;
    try {
      return await fn();
    } finally {
      this.spendConfirmationSuppressedDepth--;
    }
  }

  /** Runs `fn` (a real outgoing payment, e.g. `payLightningInvoice`) with
   * `amountSats`/`destination` attached to every `Sign` request it
   * triggers, all of them requiring on-device confirmation.
   *
   * Deliberately does NOT try to guess which underlying `signFrost` call
   * is "the real spend" and skip confirmation on the rest, the way
   * `withoutSpendConfirmation` does for claiming: `payLightningInvoice`'s
   * internal signing order isn't independently verifiable from here (its
   * leaf-swap for a non-exact amount likely signs a freshly-swapped leaf
   * for the real payment, which any "already-known-leaf" filter would
   * misclassify as safe to skip). A hardware wallet that silently signs a
   * real spend is a much worse failure than one that asks more than
   * once, so this errs unconditionally toward asking every time.
   * `knownLeafIds` is unused for now -- kept in the parameter shape for a
   * future dedup that only activates once the signing order above is
   * actually confirmed, not assumed.
   *
   * None of that applies to an `approved` payment: the device checks each
   * signature against what the user approved, so it doesn't ask again. */
  async withSpendContext<T>(
    { amountSats, destination, approved }: SpendContext & { knownLeafIds?: ReadonlySet<string> },
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = this.spendContext;
    if (!previous) this.confirmedInSpend = 0;
    const context: NonNullable<typeof this.spendContext> = { amountSats, destination, approved };
    this.spendContext = context;
    try {
      return await fn();
    } catch (err) {
      // The SDK wraps the device's error, so what it was is only known here.
      throw context.overLimit ? new PaymentChangedError() : err;
    } finally {
      this.spendContext = previous;
      if (!previous) this.onSignatureConfirmed?.(null);
    }
  }

  override async getRandomSigningCommitment(): Promise<SigningCommitmentWithOptionalNonce> {
    const resp = await this.conn.request({ type: "Commit" });
    if (resp.type !== "Commit") throw new Error(`unexpected response to Commit: ${resp.type}`);

    const commitment: SigningCommitment = { hiding: resp.hiding, binding: resp.binding };
    this.pendingCommitmentIds.set(commitment, resp.commitmentId);
    return { commitment };
  }

  override async signFrost(params: SignFrostParams): Promise<Uint8Array> {
    if (params.keyDerivation.type !== KeyDerivationType.LEAF) {
      throw new Error(
        `BleHardwareSigner only supports LEAF signing (the only scheme a single hardware-wallet device needs), got: ${params.keyDerivation.type}`,
      );
    }
    const leafId = params.keyDerivation.path;

    const commitmentId = this.pendingCommitmentIds.get(params.selfCommitment.commitment);
    if (commitmentId === undefined) {
      throw new Error(
        "signFrost called with a selfCommitment that didn't come from this signer's getRandomSigningCommitment()",
      );
    }
    this.pendingCommitmentIds.delete(params.selfCommitment.commitment);

    const statechainCommitments: StatechainCommitmentWire[] = Object.entries(
      params.statechainCommitments ?? {},
    ).map(([idHex, commitment]) => ({
      identifier: hexToBytes(idHex),
      hiding: commitment.hiding,
      binding: commitment.binding,
    }));

    // Same empty-Uint8Array-is-truthy caveat as HardwareBridgeSigner's
    // signFrost -- see that file's comment on this exact gotcha.
    const adaptorPublicKey =
      params.adaptorPubKey && params.adaptorPubKey.length > 0 ? params.adaptorPubKey : undefined;

    // A payment the device couldn't approve as a whole needs the prompts only `Sign` has.
    const canCheck = this.approvesPayments && (!this.spendContext || this.spendContext.approved);
    const signing = canCheck ? findSigningTransaction(params.message) : undefined;
    if (signing) {
      const isBackgroundSwap = adaptorPublicKey !== undefined && !this.spendContext;
      if (isBackgroundSwap && this.refusesBackgroundSwaps) throw new Error("the device only swaps coins for a payment");
      try {
        const resp = await this.conn.request({
          type: "SignTx",
          commitmentId,
          leafId,
          ...signing,
          statechainCommitments,
          verifyingKey: params.verifyingKey,
          adaptorPublicKey,
        });
        if (resp.type !== "Sign") throw new Error(`unexpected response to SignTx: ${resp.type}`);
        return resp.signatureShare;
      } catch (err) {
        if (err instanceof DeviceError && isBackgroundSwap) this.refusesBackgroundSwaps = true;
        if (err instanceof DeviceError && this.spendContext && err.message.includes(OVER_LIMIT)) {
          this.spendContext.overLimit = true;
        }
        throw err;
      }
    }

    // Every Sign during an active spend context requires confirmation --
    // see `withSpendContext`'s doc comment for why this doesn't try to
    // filter which one is "the real spend" the way claiming's
    // `withoutSpendConfirmation` safely can. A claim that waits for the payment to end is still
    // inside that wrapper, so the payment must not go by the depth alone.
    const requiresConfirmation = this.spendContext !== null || this.spendConfirmationSuppressedDepth === 0;

    const resp = await this.conn.request({
      type: "Sign",
      commitmentId,
      leafId,
      message: params.message,
      statechainCommitments,
      verifyingKey: params.verifyingKey,
      adaptorPublicKey,
      requiresConfirmation,
      amountSats: requiresConfirmation ? this.spendContext?.amountSats : undefined,
      destination: requiresConfirmation ? this.spendContext?.destination : undefined,
    });
    if (resp.type !== "Sign") throw new Error(`unexpected response to Sign: ${resp.type}`);
    if (requiresConfirmation && this.spendContext) {
      this.confirmedInSpend++;
      this.onSignatureConfirmed?.(this.confirmedInSpend);
    }
    return resp.signatureShare;
  }

  override async getIdentityPublicKey(): Promise<Uint8Array> {
    const resp = await this.conn.request({ type: "GetIdentityPublicKey" });
    if (resp.type !== "PublicKey") throw new Error(`unexpected response: ${resp.type}`);
    return resp.publicKey;
  }

  override async getDepositSigningKey(): Promise<Uint8Array> {
    const resp = await this.conn.request({ type: "GetDepositPublicKey" });
    if (resp.type !== "PublicKey") throw new Error(`unexpected response: ${resp.type}`);
    return resp.publicKey;
  }

  override async signSchnorrWithIdentityKey(message: Uint8Array): Promise<Uint8Array> {
    const resp = await this.conn.request({ type: "SignSchnorrIdentity", message });
    if (resp.type !== "Signature") throw new Error(`unexpected response: ${resp.type}`);
    return resp.signature;
  }

  override async getPublicKeyFromDerivation(keyDerivation?: KeyDerivation): Promise<Uint8Array> {
    if (!keyDerivation) {
      throw new Error("BleHardwareSigner.getPublicKeyFromDerivation requires a keyDerivation");
    }
    switch (keyDerivation.type) {
      case KeyDerivationType.LEAF: {
        const resp = await this.conn.request({ type: "GetLeafPublicKey", leafId: keyDerivation.path });
        if (resp.type !== "PublicKey") throw new Error(`unexpected response: ${resp.type}`);
        return resp.publicKey;
      }
      case KeyDerivationType.DEPOSIT:
        return this.getDepositSigningKey();
      default:
        throw new Error(
          `BleHardwareSigner.getPublicKeyFromDerivation: ${keyDerivation.type} isn't wired into ble.rs yet (only LEAF/DEPOSIT are)`,
        );
    }
  }

  override async signMessageWithIdentityKey(message: Uint8Array, compact?: boolean): Promise<Uint8Array> {
    const resp = await this.conn.request({ type: "SignEcdsaIdentity", message, compact: compact ?? false });
    if (resp.type !== "Signature") throw new Error(`unexpected response: ${resp.type}`);
    return resp.signature;
  }

  override async subtractAndSplitSecretWithProofsGivenDerivations({
    first,
    second,
    threshold,
    numShares,
  }: Omit<SplitSecretWithProofsParams, "secret"> & {
    first: KeyDerivation;
    second: KeyDerivation | undefined;
  }): Promise<VerifiableSecretShare[]> {
    if (!second) {
      throw new Error("BleHardwareSigner.subtractAndSplitSecretWithProofsGivenDerivations requires `second`");
    }
    const checked = await this.claimFromKnownSender(first, second, threshold, numShares);
    if (checked) return checked;
    const resp = await this.conn.request({
      type: "SubtractAndSplitSecretWithProofs",
      first: toKeyDerivationRefWire(first),
      second: toKeyDerivationRefWire(second),
      threshold,
      numShares,
    });
    if (resp.type !== "Shares") throw new Error(`unexpected response: ${resp.type}`);
    return sharesFromWire(resp.shares);
  }

  /** Undefined if the device can't tell that the provider sent the coin; it then asks the user. */
  private async claimFromKnownSender(
    first: KeyDerivation,
    second: KeyDerivation,
    threshold: number,
    numShares: number,
  ): Promise<VerifiableSecretShare[] | undefined> {
    if (first.type !== KeyDerivationType.ECIES || second.type !== KeyDerivationType.LEAF) return undefined;
    const sender = this.senders.get(bytesToHex(first.path));
    if (!sender) return undefined;
    try {
      const resp = await this.conn.request({
        type: "ClaimLeaf",
        leafId: second.path,
        ...sender,
        ciphertext: first.path,
        threshold,
        numShares,
      });
      if (resp.type !== "Shares") throw new Error(`unexpected response to ClaimLeaf: ${resp.type}`);
      return sharesFromWire(resp.shares);
    } catch (err) {
      if (err instanceof DeviceError) return undefined;
      throw err;
    }
  }

  // Despite decrypting to a private key internally, the interface contract
  // for this method returns only the *public* key of that decrypted value
  // (see `DefaultSparkSigner.decryptEcies` in signer.ts) -- needed on the
  // claim path specifically by `verifyPendingTransfer` (called from
  // `claimTransferCore` before the key-tweak step even runs). Confirmed
  // required on real hardware: without this override, claiming failed
  // with "identityKey not initialized" (the base class's fallback for
  // this exact method, since this signer never populates that field).
  override async decryptEcies(ciphertext: Uint8Array): Promise<Uint8Array> {
    const resp = await this.conn.request({ type: "DecryptEciesToPublicKey", ciphertext });
    if (resp.type !== "PublicKey") throw new Error(`unexpected response: ${resp.type}`);
    return resp.publicKey;
  }

  // Sending side of the leaf-ownership-transfer key tweak, needed
  // whenever a payment's leaves don't sum to the exact invoice amount and
  // the SSP swaps them for ones that do. Confirmed required on real
  // hardware: without this override, such a payment failed with "Private
  // key not initialized" (`DefaultSparkSigner`'s own
  // `subtractSplitAndEncrypt` falling through to
  // `getSigningPrivateKeyFromDerivation`, which needs local key material
  // this signer never has).
  override async subtractSplitAndEncrypt({
    first,
    second,
    threshold,
    numShares,
    receiverPublicKey,
  }: SubtractSplitAndEncryptParams): Promise<SubtractSplitAndEncryptResult> {
    const resp = await this.conn.request({
      type: "SubtractSplitAndEncrypt",
      first: toKeyDerivationRefWire(first),
      second: toKeyDerivationRefWire(second),
      receiverPublicKey,
      threshold,
      numShares,
    });
    if (resp.type !== "SubtractSplitAndEncrypt") throw new Error(`unexpected response: ${resp.type}`);
    return { shares: sharesFromWire(resp.shares), secretCipher: resp.secretCipher };
  }
}
