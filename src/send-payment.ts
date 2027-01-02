import { decode as decodeBolt11 } from "light-bolt11-decoder";
import { PaymentDeclinedError, type BleHardwareSigner } from "./ble-hardware-signer";
import type { HardwareSparkWallet } from "./hardware-spark-wallet";
import { btcToSats } from "./price";

const FEE_MARGIN_SATS = 10;
const FALLBACK_MAX_FEE_SATS = 100;
/** With blind signing on the device answers at once, so a prompt shown sooner would only flash. */
const PROMPT_DELAY_MS = 500;

/** Head+tail truncation for the device's small confirm screen. Uses the invoice, not its bolt11
 * description: that is arbitrary payee-chosen text and could be written to look like something else. */
export function shortInvoice(invoice: string): string {
  return invoice.length <= 22 ? invoice : `${invoice.slice(0, 12)}…${invoice.slice(-8)}`;
}

/** Rounded up, as the SDK and the device do. null means a 0-amount/any-amount invoice. Throws if the text isn't a bolt11 invoice. */
export function decodeInvoiceAmountSats(invoice: string): bigint | null {
  const { sections } = decodeBolt11(invoice);
  for (const section of sections) {
    if (section.name === "amount") return (BigInt(section.value) + 999n) / 1000n;
  }
  return null;
}

/** The letters the device shows for an invoice: the start of its payment hash, which can't be copied
 * onto another payee's invoice the way its first and last letters can. */
export function invoicePaymentCode(invoice: string): string | null {
  const { sections } = decodeBolt11(invoice);
  for (const section of sections) {
    if (section.name !== "payment_hash") continue;
    const letters = section.letters.toLowerCase();
    return [letters.slice(0, 3), letters.slice(3, 7), letters.slice(7, 11), letters.slice(11, 15)].join(" ");
  }
  return null;
}

/** null when the text isn't a valid positive amount in the given unit. */
export function parseManualAmountSats(text: string, btc: boolean): bigint | null {
  const trimmed = text.trim();
  const parsed = btc ? btcToSats(trimmed) : /^\d+$/.test(trimmed) ? BigInt(trimmed) : null;
  return parsed !== null && parsed > 0n ? parsed : null;
}

export function isInsufficientFunds({
  availableSats,
  amountSats,
  feeSats,
  feeLoading,
}: {
  availableSats: bigint | null;
  amountSats: bigint | null;
  feeSats: bigint | null;
  feeLoading: boolean;
}): boolean {
  if (availableSats === null || amountSats === null) return false;
  return amountSats + (feeLoading ? 0n : (feeSats ?? 0n)) > availableSats;
}

/** `amountSatsToSend` is only accepted by the SDK for a 0-amount invoice. */
export function buildPayParams({
  invoice,
  invoiceAmountSats,
  amountSats,
  feeEstimateSats,
}: {
  invoice: string;
  invoiceAmountSats: bigint | null;
  amountSats: bigint;
  feeEstimateSats: bigint | null;
}) {
  return {
    invoice,
    maxFeeSats: feeEstimateSats !== null ? Number(feeEstimateSats) + FEE_MARGIN_SATS : FALLBACK_MAX_FEE_SATS,
    preferSpark: false,
    ...(invoiceAmountSats === null ? { amountSatsToSend: Number(amountSats) } : {}),
  };
}

/** What the device shows while it waits for the user to approve a payment. */
export type PaymentPrompt = {
  amountSats: bigint;
  maxFeeSats: bigint;
  maxSwapSats: bigint;
  paymentCode: string | null;
};

/**
 * The device approves the whole payment up front or, if it can't, every Sign on its own, so this
 * must never use withoutSpendConfirmation. `onPrompt` gets null once the user has answered.
 */
export async function payInvoice(
  wallet: HardwareSparkWallet,
  signer: BleHardwareSigner,
  params: Parameters<typeof buildPayParams>[0],
  onPrompt: (prompt: PaymentPrompt | null) => void = () => {},
) {
  const { invoice, invoiceAmountSats, amountSats, feeEstimateSats } = params;
  const payParams = buildPayParams(params);
  const maxFeeSats = BigInt(payParams.maxFeeSats);
  const maxSwapSats = wallet.maxSwapSats({
    expectedSats: feeEstimateSats === null ? null : amountSats + feeEstimateSats,
    mostSats: amountSats + maxFeeSats,
  });

  const promptTimer = setTimeout(
    () => onPrompt({ amountSats, maxFeeSats, maxSwapSats, paymentCode: invoicePaymentCode(invoice) }),
    PROMPT_DELAY_MS,
  );
  let approved: boolean;
  try {
    approved = await signer.approvePayment({
      invoice,
      amountSats: invoiceAmountSats === null ? amountSats : undefined,
      maxFeeSats,
      maxSwapSats,
    });
  } finally {
    clearTimeout(promptTimer);
    onPrompt(null);
  }

  return signer.withSpendContext({ amountSats, destination: shortInvoice(invoice), approved }, () =>
    wallet.payLightningInvoice(payParams),
  );
}

export function paymentErrorMessage(err: unknown): string {
  return err instanceof PaymentDeclinedError ? "It wasn't accepted on your device. Nothing was sent." : String(err);
}
