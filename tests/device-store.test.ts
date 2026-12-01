import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value),
  },
}));

import { LEGACY_DEVICE_INFO, type DeviceInfo } from "../src/device-info";
import { listSavedDevices, markConnected } from "../src/device-store";

const oldEntry = { id: "device-1", name: "My wallet", identityPubkey: "02ab", lastConnected: 1 };

describe("device store", () => {
  beforeEach(() => {
    storage.clear();
    storage.set("corisco.savedDevices", JSON.stringify([oldEntry]));
  });

  it("loads entries saved before device info existed", async () => {
    expect(await listSavedDevices()).toEqual([oldEntry]);
  });

  it("replaces the saved device info on each connect", async () => {
    const updated: DeviceInfo = { ...LEGACY_DEVICE_INFO, firmwareVersion: "0.1.4", source: "reported" };
    await markConnected("device-1", LEGACY_DEVICE_INFO);
    await markConnected("device-1", updated);
    const [device] = await listSavedDevices();
    expect(device).toMatchObject({ name: "My wallet", identityPubkey: "02ab", deviceInfo: updated });
    expect(device!.lastConnected).toBeGreaterThan(1);
  });

  it("ignores unknown devices", async () => {
    await markConnected("other", LEGACY_DEVICE_INFO);
    expect(await listSavedDevices()).toEqual([oldEntry]);
  });
});
