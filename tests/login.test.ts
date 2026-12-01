import { describe, expect, it, vi } from "vitest";
import { DeviceError } from "../src/device-error";
import { LATEST_FIRMWARE_VERSION, LEGACY_DEVICE_INFO, compareVersions, type DeviceInfo } from "../src/device-info";
import { LOGIN_CONFIRMATION, LoginRefusedError, confirmLogin, loginRefusedAlert } from "../src/login";

const device = (patch: Partial<DeviceInfo> = {}): DeviceInfo => ({
  modelId: 1,
  modelName: "Corisco T-Display-S3",
  firmwareVersion: LOGIN_CONFIRMATION[1]!,
  protocolVersion: 1,
  source: "reported",
  ...patch,
});

describe("confirmLogin", () => {
  it("continues once the login is approved on the device", async () => {
    const onPrompt = vi.fn();
    const request = vi.fn(async () => {
      expect(onPrompt).toHaveBeenCalledOnce();
      return { type: "LoginResult", outcome: "Approved" } as const;
    });
    await confirmLogin({ request }, device(), onPrompt);
    expect(request.mock.calls).toEqual([[{ type: "ConfirmLogin" }]]);
  });

  it.each(["Declined", "TimedOut"] as const)("stops when the outcome is %s", async (outcome) => {
    const request = vi.fn().mockResolvedValue({ type: "LoginResult", outcome });
    const error = await confirmLogin({ request }, device(), vi.fn()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(LoginRefusedError);
    expect(error).toMatchObject({ refusal: outcome });
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([
    ["device error", new DeviceError("bad request framing/encoding")],
    ["dropped connection", new Error("Device was disconnected")],
  ])("fails on a %s without reporting a rejection or assuming old firmware", async (_name, failure) => {
    const request = vi.fn().mockRejectedValue(failure);
    await expect(confirmLogin({ request }, device(), vi.fn())).rejects.toBe(failure);
    expect(failure).not.toBeInstanceOf(LoginRefusedError);
  });

  it("fails on an unexpected response", async () => {
    const request = vi.fn().mockResolvedValue({ type: "PublicKey", publicKey: new Uint8Array(33) });
    await expect(confirmLogin({ request }, device(), vi.fn())).rejects.toThrow("unexpected response");
  });

  it.each([
    ["v0.1.4", device({ firmwareVersion: "0.1.4" })],
    ["firmware too old to report its version", LEGACY_DEVICE_INFO],
    ["an unknown model", device({ modelId: 99, firmwareVersion: "9.0.0" })],
  ])("doesn't send ConfirmLogin to %s", async (_name, info) => {
    const request = vi.fn();
    const onPrompt = vi.fn();
    await confirmLogin({ request }, info, onPrompt);
    expect(request).not.toHaveBeenCalled();
    expect(onPrompt).not.toHaveBeenCalled();
  });

  it("is supported by the pinned firmware", () => {
    expect(compareVersions(LATEST_FIRMWARE_VERSION, LOGIN_CONFIRMATION[1]!)).toBeGreaterThanOrEqual(0);
  });
});

describe("loginRefusedAlert", () => {
  it("only warns about a rejection when the login was rejected", () => {
    expect(loginRefusedAlert("Declined").title).toBe("Login rejected");
    expect(loginRefusedAlert("TimedOut").title).toBe("Login not confirmed");
    expect(loginRefusedAlert("TimedOut").message).not.toContain("rejected");
  });
});
