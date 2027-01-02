import { SparkWallet, type ConfigOptions, type SparkSigner } from "@buildonspark/spark-sdk";
import { BleHardwareSigner } from "./ble-hardware-signer";
import { maxSwapSats } from "./change-swap";

/** `SparkWallet` that gives the device what it needs to check incoming coins and background swaps. */
export class HardwareSparkWallet extends SparkWallet {
  private readonly hardwareSigner: BleHardwareSigner | null;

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

  /** The SDK retries after every sync and claim, which would keep a refusing device busy for nothing. */
  override async *optimizeLeaves(multiplicity?: number) {
    if (this.hardwareSigner?.refusesBackgroundSwaps) return;
    yield* super.optimizeLeaves(multiplicity);
  }
}
