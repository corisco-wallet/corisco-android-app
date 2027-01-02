import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ PermissionsAndroid: {}, Platform: { OS: "android" } }));
vi.mock("react-native-ble-plx", () => ({ BleManager: class {} }));

import { maxSwapSats } from "../src/change-swap";
import { HardwareSparkWallet } from "../src/hardware-spark-wallet";

describe("maxSwapSats", () => {
  it("is zero when coins add up to the expected amount", () => {
    expect(maxSwapSats([4, 1, 2, 64], { expectedSats: 5, mostSats: 15 })).toBe(0);
  });

  it("takes the smallest coins that cover the highest fee", () => {
    expect(maxSwapSats([64, 1, 32, 8], { expectedSats: 40 - 1, mostSats: 41 })).toBe(41);
    expect(maxSwapSats([64, 1, 32, 8], { expectedSats: 39, mostSats: 42 })).toBe(105);
  });

  it("covers the highest fee when the fee isn't known", () => {
    expect(maxSwapSats([4, 1, 2], { expectedSats: null, mostSats: 5 })).toBe(7);
  });

  it("is never more than the whole wallet", () => {
    expect(maxSwapSats([10, 20], { expectedSats: 29, mostSats: 1_000 })).toBe(30);
  });
});

type Leaf = { id: string; value: number };
type SdkInternals = {
  leafManager: {
    addLeaves(leaves: Leaf[]): Promise<void>;
    selectLeavesAndExecute(targets: number[], pay: () => Promise<void>): Promise<void>;
    checkRenewLeaves(leaves: Leaf[]): Promise<Leaf[]>;
  };
  swapService: { requestLeavesSwap(request: { leaves: Leaf[] }): Promise<never> };
};

describe("HardwareSparkWallet.maxSwapSats", () => {
  /** What the SDK itself swaps to pay `sats`. */
  async function sdkSwap(wallet: HardwareSparkWallet, sats: number): Promise<number> {
    const { leafManager, swapService } = wallet as unknown as SdkInternals;
    let swapped = 0;
    swapService.requestLeavesSwap = async ({ leaves }) => {
      swapped = leaves.reduce((sum, leaf) => sum + leaf.value, 0);
      throw new Error("stopped before the swap");
    };
    leafManager.checkRenewLeaves = async (leaves) => leaves;
    await leafManager.selectLeavesAndExecute([sats], () => Promise.reject(new Error("stopped before paying"))).catch(() => {});
    return swapped;
  }

  it.each([
    [[1, 2, 4, 8, 16, 32], 21],
    [[1, 2, 4, 8, 16, 32], 63],
    [[1_000, 5, 300, 300, 7], 606],
    [[1_000, 5, 300, 300, 7], 613],
    [[65_535], 1],
    [[500, 1_000], 900],
  ])("matches what the SDK does with %j to pay %i", async (values, sats) => {
    const wallet = new HardwareSparkWallet({ network: "REGTEST", signerWithPreExistingKeys: true });
    const { leafManager } = wallet as unknown as SdkInternals;
    await leafManager.addLeaves(values.map((value, index) => ({ id: `leaf-${index}`, value })));

    const limit = wallet.maxSwapSats({ expectedSats: BigInt(sats), mostSats: BigInt(sats) });
    expect(limit).toBe(BigInt(await sdkSwap(wallet, sats)));
  });
});
