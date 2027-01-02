import { SparkWallet, type ConfigOptions, type SparkSigner } from "@buildonspark/spark-sdk";
import { BleHardwareSigner, type IncomingTransfer } from "./ble-hardware-signer";
import { maxSwapSats } from "./change-swap";

/** A claim or swap that hangs must not keep the user from paying. */
const SETTLE_TIMEOUT_MS = 10_000;

/** `SparkWallet` that gives the device what it needs to check incoming coins and background swaps. */
export class HardwareSparkWallet extends SparkWallet {
  private readonly hardwareSigner: BleHardwareSigner | null;
  private readonly coinChanges = new Set<Promise<unknown>>();
  private paymentDone: Promise<void> | null = null;

  constructor(options?: ConfigOptions, signer?: SparkSigner) {
    super(options, signer);
    this.hardwareSigner = signer instanceof BleHardwareSigner ? signer : null;

    // Hooked up here because the SDK can start claiming before `initialize` returns.
    const { transferService } = this;
    const verify = transferService.verifyPendingTransfer.bind(transferService);
    transferService.verifyPendingTransfer = (transfer) => {
      this.hardwareSigner?.rememberSender(transfer);
      return verify(transfer);
    };
  }

  /** `expectedSats` is null when the fee isn't known; `mostSats` is the amount with the highest fee. */
  maxSwapSats({ expectedSats, mostSats }: { expectedSats: bigint | null; mostSats: bigint }): bigint {
    const available = this.leafManager.selectLeavesReadOnly(this.leafManager.getAvailableBalance());
    const sats = maxSwapSats(
      available.map((leaf) => leaf.value),
      { expectedSats: expectedSats === null ? null : Number(expectedSats), mostSats: Number(mostSats) },
    );
    return BigInt(sats);
  }

  availableSats(): bigint {
    return BigInt(this.leafManager.getAvailableBalance());
  }

  /**
   * Runs a payment while nothing else changes the coins: claims wait until it ends and background
   * swaps are skipped. Its approval only covers the coins there were when the user was asked.
   */
  async withCoinsHeld<T>(pay: () => Promise<T>): Promise<T> {
    const payment = this.coinChangesSettled().then(pay);
    const done = payment.then(() => {}, () => {});
    this.paymentDone = done;
    try {
      return await payment;
    } finally {
      if (this.paymentDone === done) this.paymentDone = null;
    }
  }

  private async coinChangesSettled(): Promise<void> {
    if (this.coinChanges.size === 0) return;
    await Promise.race([
      Promise.allSettled(this.coinChanges),
      new Promise((resolve) => setTimeout(resolve, SETTLE_TIMEOUT_MS)),
    ]);
  }

  // The SDK claims a payment's own swapped coins through `transferService`, so those don't wait here.
  protected override async claimTransfer(request: { transfer: IncomingTransfer; emit?: boolean }) {
    while (this.paymentDone) await this.paymentDone;
    const claim = super.claimTransfer(request);
    this.coinChanges.add(claim);
    try {
      return await claim;
    } finally {
      this.coinChanges.delete(claim);
    }
  }

  /** The SDK retries after every sync and claim, which would keep a refusing device busy for nothing. */
  override async *optimizeLeaves(multiplicity?: number) {
    if (this.paymentDone || this.hardwareSigner?.refusesBackgroundSwaps) return;
    let finished = () => {};
    const swaps = new Promise<void>((resolve) => (finished = resolve));
    this.coinChanges.add(swaps);
    try {
      for await (const step of super.optimizeLeaves(multiplicity)) {
        if (this.paymentDone) return;
        yield step;
      }
    } finally {
      this.coinChanges.delete(swaps);
      finished();
    }
  }
}
