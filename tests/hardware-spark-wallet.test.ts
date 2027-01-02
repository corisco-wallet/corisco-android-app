import { afterEach, describe, expect, it, vi } from "vitest";
import { SparkWallet } from "@buildonspark/spark-sdk";

vi.mock("react-native", () => ({ PermissionsAndroid: {}, Platform: { OS: "android" } }));
vi.mock("react-native-ble-plx", () => ({ BleManager: class {} }));

import { HardwareSparkWallet } from "../src/hardware-spark-wallet";

type Sdk = {
  claimTransfer(request: unknown): Promise<unknown[]>;
  optimizeLeaves(): AsyncGenerator<{ step: number }, void, void>;
};

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("withCoinsHeld", () => {
  const sdk = SparkWallet.prototype as unknown as Sdk;
  const newWallet = () => new HardwareSparkWallet({ network: "REGTEST", signerWithPreExistingKeys: true });
  const claim = (wallet: HardwareSparkWallet) => (wallet as unknown as Sdk).claimTransfer({});

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps claims waiting until the payment ends", async () => {
    const sdkClaim = vi.spyOn(sdk, "claimTransfer").mockResolvedValue([]);
    const wallet = newWallet();
    const paying = deferred();
    const payment = wallet.withCoinsHeld(() => paying.promise);
    const claimed = claim(wallet);
    await tick();
    expect(sdkClaim).not.toHaveBeenCalled();

    paying.resolve();
    await payment;
    await claimed;
    expect(sdkClaim).toHaveBeenCalledOnce();
  });

  it("lets claims go on after a failed payment", async () => {
    const sdkClaim = vi.spyOn(sdk, "claimTransfer").mockResolvedValue([]);
    const wallet = newWallet();
    await expect(wallet.withCoinsHeld(() => Promise.reject(new Error("declined")))).rejects.toThrow("declined");
    await claim(wallet);
    expect(sdkClaim).toHaveBeenCalledOnce();
  });

  it("starts the payment once a running claim is done, even if that claim fails", async () => {
    const claiming = deferred();
    vi.spyOn(sdk, "claimTransfer").mockImplementation(() => claiming.promise.then(() => Promise.reject(new Error("no"))));
    const wallet = newWallet();
    const claimed = claim(wallet).catch(() => "failed");
    const pay = vi.fn(async () => "paid");
    const payment = wallet.withCoinsHeld(pay);
    await tick();
    expect(pay).not.toHaveBeenCalled();

    claiming.resolve();
    expect(await claimed).toBe("failed");
    expect(await payment).toBe("paid");
  });

  it("doesn't wait forever for a claim that hangs", async () => {
    vi.useFakeTimers();
    vi.spyOn(sdk, "claimTransfer").mockReturnValue(new Promise(() => {}));
    const wallet = newWallet();
    void claim(wallet);
    const payment = wallet.withCoinsHeld(async () => "paid");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await payment).toBe("paid");
  });

  it("starts no background swap during a payment", async () => {
    const sdkOptimize = vi.spyOn(sdk, "optimizeLeaves");
    const wallet = newWallet();
    await wallet.withCoinsHeld(async () => {
      for await (const _ of wallet.optimizeLeaves());
    });
    expect(sdkOptimize).not.toHaveBeenCalled();
  });

  it("stops a running background swap after its current step, then pays", async () => {
    const swapping = deferred();
    const swapped: number[] = [];
    let cleanedUp = false;
    vi.spyOn(sdk, "optimizeLeaves").mockImplementation(async function* () {
      try {
        for (const step of [1, 2, 3]) {
          await swapping.promise;
          swapped.push(step);
          yield { step };
        }
      } finally {
        cleanedUp = true;
      }
    });
    const wallet = newWallet();
    const optimizing = (async () => {
      for await (const _ of wallet.optimizeLeaves());
    })();
    await tick();
    const payment = wallet.withCoinsHeld(async () => ({ swapped: [...swapped], cleanedUp }));
    swapping.resolve();

    expect(await payment).toEqual({ swapped: [1], cleanedUp: true });
    await optimizing;
  });
});
