import { DeviceError } from "./device-error";
import type { Request, Response } from "./postcard";

type Requester = { request(req: Request): Promise<Response> };

/** How every firmware without payment approval (v0.1.6 and older) answers a request it doesn't know. */
const UNKNOWN_REQUEST = "bad request framing/encoding";

/**
 * Whether the device can approve a whole payment with one tap. Asks it rather than comparing
 * versions, so test builds count too. The empty invoice is refused before anything is shown.
 */
export async function supportsPaymentApproval(conn: Requester): Promise<boolean> {
  try {
    await conn.request({ type: "ApprovePayment", invoice: "", amountSats: undefined, maxFeeSats: 0n, maxSwapSats: 0n });
  } catch (err) {
    if (err instanceof DeviceError) return !err.message.includes(UNKNOWN_REQUEST);
    throw err;
  }
  return true;
}
