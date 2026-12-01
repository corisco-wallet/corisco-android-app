import { supports, type DeviceInfo, type FirmwareRequirement } from "./device-info";
import type { LoginOutcome, Request, Response } from "./postcard";

export const LOGIN_CONFIRMATION: FirmwareRequirement = { 1: "0.1.5" };

export type LoginRefusal = Exclude<LoginOutcome, "Approved">;

export class LoginRefusedError extends Error {
  constructor(readonly refusal: LoginRefusal) {
    super(refusal === "Declined" ? "login rejected on device" : "login not confirmed on device in time");
    this.name = "LoginRefusedError";
  }
}

type Requester = { request(req: Request): Promise<Response> };

/**
 * Resolves only if the user allows the login on the device, or if its firmware predates the prompt.
 * An error is never taken for old firmware: that would let a failed login through.
 */
export async function confirmLogin(conn: Requester, info: DeviceInfo, onPrompt: () => void): Promise<void> {
  if (!supports(info, LOGIN_CONFIRMATION)) return;
  onPrompt();
  const resp = await conn.request({ type: "ConfirmLogin" });
  if (resp.type !== "LoginResult") throw new Error(`unexpected response to ConfirmLogin: ${resp.type}`);
  if (resp.outcome !== "Approved") throw new LoginRefusedError(resp.outcome);
}

export function loginRefusedAlert(refusal: LoginRefusal): { title: string; message: string } {
  if (refusal === "TimedOut") {
    return {
      title: "Login not confirmed",
      message: "The login wasn't confirmed in time. Select the wallet to try again.",
    };
  }
  return {
    title: "Login rejected",
    message:
      "The login was rejected on your device, so the wallet wasn't opened. If you didn't start this login, " +
      "turn off your device and check which phones and apps can access it.",
  };
}
