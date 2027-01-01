import { SparkWallet, type ConfigOptions, type SparkSigner } from "@buildonspark/spark-sdk";
import { BleHardwareSigner } from "./ble-hardware-signer";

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

  /** The SDK retries after every sync and claim, which would keep a refusing device busy for nothing. */
  override async *optimizeLeaves(multiplicity?: number) {
    if (this.hardwareSigner?.refusesBackgroundSwaps) return;
    yield* super.optimizeLeaves(multiplicity);
  }
}
