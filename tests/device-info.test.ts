import { describe, expect, it, vi } from "vitest";
import { DeviceError } from "../src/device-error";
import {
  LEGACY_DEVICE_INFO,
  SUPPORTED_PROTOCOL_VERSION,
  compareVersions,
  formatFirmwareVersion,
  formatModelName,
  isProtocolSupported,
  isUpdateAvailable,
  readDeviceInfo,
  supports,
  type DeviceInfo,
} from "../src/device-info";

const reported = (patch: Partial<DeviceInfo> = {}): DeviceInfo => ({
  modelId: 1,
  modelName: "Corisco T-Display-S3",
  firmwareVersion: "0.1.6",
  protocolVersion: 1,
  source: "reported",
  ...patch,
});

describe("readDeviceInfo", () => {
  it("returns what the device reports", async () => {
    const { source: _, ...wire } = reported({ modelId: 2, firmwareVersion: "1.2.3" });
    const request = vi.fn().mockResolvedValue({ type: "DeviceInfo", ...wire });
    expect(await readDeviceInfo({ request })).toEqual({ ...wire, source: "reported" });
    expect(request).toHaveBeenCalledWith({ type: "GetDeviceInfo" });
  });

  it("assumes legacy firmware when the device rejects the request", async () => {
    const request = vi.fn().mockRejectedValue(new DeviceError("bad request framing/encoding"));
    expect(await readDeviceInfo({ request })).toEqual(LEGACY_DEVICE_INFO);
  });

  it("does not mistake a connection failure for legacy firmware", async () => {
    const failure = new Error("Device was disconnected");
    await expect(readDeviceInfo({ request: vi.fn().mockRejectedValue(failure) })).rejects.toBe(failure);
  });

  it("rejects an unexpected response type", async () => {
    const request = vi.fn().mockResolvedValue({ type: "PublicKey", publicKey: new Uint8Array(33) });
    await expect(readDeviceInfo({ request })).rejects.toThrow("unexpected response");
  });
});

describe("compareVersions", () => {
  it.each([
    ["0.1.3", "0.1.4"],
    ["0.1.9", "0.1.10"],
    ["0.9.9", "1.0.0"],
    ["0.1", "0.1.1"],
    ["0.2.0-rc.1", "0.2.0"],
    ["garbage", "0.0.1"],
  ])("%s is older than %s", (older, newer) => {
    expect(compareVersions(older, newer)).toBeLessThan(0);
    expect(compareVersions(newer, older)).toBeGreaterThan(0);
  });

  it.each([
    ["0.1", "0.1.0"],
    ["v0.1.4", "0.1.4"],
    ["0.1.4+build.5", "0.1.4"],
    ["garbage", ""],
  ])("%s equals %s", (a, b) => {
    expect(compareVersions(a, b)).toBe(0);
  });
});

describe("supports", () => {
  it("requires the minimum version for the device's model", () => {
    const requirement = { 1: "0.2.0" };
    expect(supports(reported({ firmwareVersion: "0.2.0" }), requirement)).toBe(true);
    expect(supports(reported({ firmwareVersion: "0.1.9" }), requirement)).toBe(false);
    expect(supports(LEGACY_DEVICE_INFO, requirement)).toBe(false);
  });

  it("is false for unlisted models and unreadable versions", () => {
    expect(supports(reported({ modelId: 2, firmwareVersion: "9.0.0" }), { 1: "0.2.0" })).toBe(false);
    expect(supports(reported({ firmwareVersion: "garbage" }), { 1: "0.2.0" })).toBe(false);
  });
});

describe("compatibility with this app", () => {
  it("accepts protocols up to the supported one", () => {
    expect(isProtocolSupported(LEGACY_DEVICE_INFO)).toBe(true);
    expect(isProtocolSupported(reported({ protocolVersion: SUPPORTED_PROTOCOL_VERSION }))).toBe(true);
    expect(isProtocolSupported(reported({ protocolVersion: SUPPORTED_PROTOCOL_VERSION + 1 }))).toBe(false);
  });

  it("offers an update only when the device is behind the latest firmware", () => {
    expect(isUpdateAvailable(LEGACY_DEVICE_INFO, "0.1.6")).toBe(true);
    expect(isUpdateAvailable(reported(), "0.1.7")).toBe(true);
    expect(isUpdateAvailable(reported(), "0.1.6")).toBe(false);
    expect(isUpdateAvailable(reported(), "0.1.5")).toBe(false);
  });

  it("doesn't offer an update when the latest firmware is unknown", () => {
    expect(isUpdateAvailable(LEGACY_DEVICE_INFO, null)).toBe(false);
  });
});

describe("display", () => {
  it("marks an assumed version as an upper bound", () => {
    expect(formatFirmwareVersion(LEGACY_DEVICE_INFO)).toBe("≤ 0.1.3");
    expect(formatFirmwareVersion(reported({ firmwareVersion: "0.1.3" }))).toBe("v0.1.3");
  });

  it("falls back to the reported name for unknown models", () => {
    expect(formatModelName(reported({ modelName: "ignored" }))).toBe("Corisco T-Display-S3");
    expect(formatModelName(reported({ modelId: 99, modelName: "Corisco Next" }))).toBe("Corisco Next");
  });
});
