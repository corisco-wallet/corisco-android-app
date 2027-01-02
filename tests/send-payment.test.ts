import { afterEach, describe, expect, it, vi } from "vitest";
import { bech32 } from "@scure/base";

vi.mock("react-native", () => ({ PermissionsAndroid: {}, Platform: { OS: "android" } }));
vi.mock("react-native-ble-plx", () => ({ BleManager: class {} }));

import { PaymentChangedError, PaymentDeclinedError, type BleHardwareSigner } from "../src/ble-hardware-signer";
import type { HardwareSparkWallet } from "../src/hardware-spark-wallet";
import {
  buildPayParams,
  decodeInvoiceAmountSats,
  invoicePaymentCode,
  isInsufficientFunds,
  parseManualAmountSats,
  payInvoice,
  paymentErrorMessage,
  shortInvoice,
} from "../src/send-payment";

// BOLT 11 spec example: 2500u (= 250,000 sats).
const INVOICE_250K_SATS =
  "lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh";

// The decoder doesn't check the signature, so the same invoice can be re-encoded with another amount.
function withAmount(prefix: string) {
  const { words } = bech32.decode(INVOICE_250K_SATS as `${string}1${string}`, 2000);
  return bech32.encode(prefix, words, 2000);
}
const INVOICE_NO_AMOUNT = withAmount("lnbc");

describe("decodeInvoiceAmountSats", () => {
  it("reads the fixed amount in sats", () => {
    expect(decodeInvoiceAmountSats(INVOICE_250K_SATS)).toBe(250_000n);
  });

  it("rounds a part of a sat up", () => {
    expect(decodeInvoiceAmountSats(withAmount("lnbc25005n"))).toBe(2_501n);
  });

  it("returns null for an any-amount invoice", () => {
    expect(decodeInvoiceAmountSats(INVOICE_NO_AMOUNT)).toBeNull();
  });

  it("throws on text that isn't an invoice", () => {
    expect(() => decodeInvoiceAmountSats("not an invoice")).toThrow();
  });
});

describe("parseManualAmountSats", () => {
  it("accepts whole sats", () => {
    expect(parseManualAmountSats(" 2100 ", false)).toBe(2100n);
  });

  it("rejects zero, decimals and junk in sats mode", () => {
    expect(parseManualAmountSats("0", false)).toBeNull();
    expect(parseManualAmountSats("1.5", false)).toBeNull();
    expect(parseManualAmountSats("", false)).toBeNull();
    expect(parseManualAmountSats("-5", false)).toBeNull();
  });

  it("converts BTC to sats", () => {
    expect(parseManualAmountSats("0.00002100", true)).toBe(2100n);
    expect(parseManualAmountSats("1", true)).toBe(100_000_000n);
  });

  it("rejects zero and malformed BTC", () => {
    expect(parseManualAmountSats("0", true)).toBeNull();
    expect(parseManualAmountSats("0.000000001", true)).toBeNull();
    expect(parseManualAmountSats("1,5", true)).toBeNull();
  });
});

describe("isInsufficientFunds", () => {
  const base = { availableSats: 1000n, amountSats: 900n, feeSats: 50n, feeLoading: false };

  it("allows amount plus fee within balance", () => {
    expect(isInsufficientFunds(base)).toBe(false);
    expect(isInsufficientFunds({ ...base, feeSats: 100n })).toBe(false);
  });

  it("blocks when amount plus fee exceeds balance", () => {
    expect(isInsufficientFunds({ ...base, feeSats: 101n })).toBe(true);
    expect(isInsufficientFunds({ ...base, amountSats: 1001n, feeSats: null })).toBe(true);
  });

  it("ignores a stale fee while the estimate is reloading", () => {
    expect(isInsufficientFunds({ ...base, feeSats: 500n, feeLoading: true })).toBe(false);
  });

  it("doesn't flag unknown balance or amount", () => {
    expect(isInsufficientFunds({ ...base, availableSats: null })).toBe(false);
    expect(isInsufficientFunds({ ...base, amountSats: null })).toBe(false);
  });
});

describe("shortInvoice", () => {
  it("keeps short strings as they are", () => {
    expect(shortInvoice("lnbc1short")).toBe("lnbc1short");
  });

  it("keeps the head and tail of a long invoice", () => {
    const short = shortInvoice(INVOICE_250K_SATS);
    expect(short).toBe(`${INVOICE_250K_SATS.slice(0, 12)}…${INVOICE_250K_SATS.slice(-8)}`);
  });
});

describe("buildPayParams", () => {
  const common = { invoice: "lnbcrt1x", amountSats: 500n };

  it("sends no explicit amount for a fixed-amount invoice", () => {
    const params = buildPayParams({ ...common, invoiceAmountSats: 500n, feeEstimateSats: 7n });
    expect(params).not.toHaveProperty("amountSatsToSend");
    expect(params.invoice).toBe("lnbcrt1x");
    expect(params.preferSpark).toBe(false);
  });

  it("sends the typed amount for an any-amount invoice", () => {
    const params = buildPayParams({ ...common, invoiceAmountSats: null, feeEstimateSats: 7n });
    expect(params.amountSatsToSend).toBe(500);
  });

  it("caps the fee at the estimate plus a margin", () => {
    expect(buildPayParams({ ...common, invoiceAmountSats: null, feeEstimateSats: 7n }).maxFeeSats).toBe(17);
  });

  it("falls back to a flat cap without an estimate", () => {
    expect(buildPayParams({ ...common, invoiceAmountSats: null, feeEstimateSats: null }).maxFeeSats).toBe(100);
  });
});

describe("invoicePaymentCode", () => {
  it("is the start of the payment hash, as the device shows it", () => {
    expect(invoicePaymentCode(INVOICE_250K_SATS)).toBe("pp5 qqqs yqcy q5rq");
  });
});

describe("payInvoice", () => {
  const fixed = { invoice: INVOICE_250K_SATS, invoiceAmountSats: 250_000n, amountSats: 250_000n, feeEstimateSats: 3n };

  function setup({ approved = true }: { approved?: boolean } = {}) {
    const events: string[] = [];
    const signer = {
      approvePayment: vi.fn(async (_request: unknown) => {
        events.push("approve");
        return approved;
      }),
      withSpendContext: vi.fn(async (_ctx: unknown, fn: () => Promise<unknown>) => {
        events.push("enter");
        const result = await fn();
        events.push("exit");
        return result;
      }),
      withoutSpendConfirmation: vi.fn(),
    };
    const wallet = {
      withCoinsHeld: vi.fn(async (run: () => Promise<unknown>) => {
        events.push("hold");
        try {
          return await run();
        } finally {
          events.push("release");
        }
      }),
      getLightningSendFeeEstimate: vi.fn(async (_request: unknown) => 3),
      availableSats: vi.fn(() => 1_000_000n),
      maxSwapSats: vi.fn((_payment: unknown) => 262_144n),
      payLightningInvoice: vi.fn(async (_params: unknown) => {
        events.push("pay");
        return { id: "payment" };
      }),
    };
    const pay = (params: Parameters<typeof payInvoice>[2] = fixed, onPrompt?: Parameters<typeof payInvoice>[3]) =>
      payInvoice(wallet as unknown as HardwareSparkWallet, signer as unknown as BleHardwareSigner, params, onPrompt);
    return { events, signer, wallet, pay };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for approval, then pays inside the spend context", async () => {
    const { events, signer, wallet, pay } = setup();
    await pay();

    expect(events).toEqual(["hold", "approve", "enter", "pay", "exit", "release"]);
    expect(signer.approvePayment).toHaveBeenCalledWith({
      invoice: INVOICE_250K_SATS,
      amountSats: undefined,
      maxFeeSats: 13n,
      maxSwapSats: 262_144n,
    });
    expect(signer.withSpendContext.mock.calls[0]![0]).toEqual({
      amountSats: 250_000n,
      destination: shortInvoice(INVOICE_250K_SATS),
      approved: true,
    });
    expect(wallet.payLightningInvoice).toHaveBeenCalledWith({ invoice: INVOICE_250K_SATS, maxFeeSats: 13, preferSpark: false });
  });

  it("has the device approve the same amount and fee limit it pays with", async () => {
    const { signer, wallet, pay } = setup();
    await pay({ invoice: INVOICE_NO_AMOUNT, invoiceAmountSats: null, amountSats: 10n, feeEstimateSats: null });

    expect(signer.approvePayment).toHaveBeenCalledWith({
      invoice: INVOICE_NO_AMOUNT,
      amountSats: 10n,
      maxFeeSats: 100n,
      maxSwapSats: 262_144n,
    });
    expect(wallet.payLightningInvoice).toHaveBeenCalledWith({
      invoice: INVOICE_NO_AMOUNT,
      amountSatsToSend: 10,
      maxFeeSats: 100,
      preferSpark: false,
    });
  });

  it("works out the swap from the fee at that moment, within the limit for the fee on screen", async () => {
    const { wallet, pay } = setup();
    wallet.getLightningSendFeeEstimate.mockResolvedValue(4);
    await pay();
    expect(wallet.getLightningSendFeeEstimate).toHaveBeenLastCalledWith({ encodedInvoice: INVOICE_250K_SATS });
    expect(wallet.maxSwapSats).toHaveBeenLastCalledWith({ expectedSats: 250_004n, mostSats: 250_013n });

    await pay({ invoice: INVOICE_NO_AMOUNT, invoiceAmountSats: null, amountSats: 10n, feeEstimateSats: null });
    expect(wallet.getLightningSendFeeEstimate).toHaveBeenLastCalledWith({ encodedInvoice: INVOICE_NO_AMOUNT, amountSats: 10 });
    expect(wallet.maxSwapSats).toHaveBeenLastCalledWith({ expectedSats: 14n, mostSats: 110n });
  });

  it("uses the fee on screen, if there is one, when the current fee can't be read", async () => {
    const { wallet, pay } = setup();
    wallet.getLightningSendFeeEstimate.mockRejectedValue(new Error("offline"));
    await pay();
    expect(wallet.maxSwapSats).toHaveBeenLastCalledWith({ expectedSats: 250_003n, mostSats: 250_013n });
    await pay({ ...fixed, feeEstimateSats: null });
    expect(wallet.maxSwapSats).toHaveBeenLastCalledWith({ expectedSats: null, mostSats: 250_100n });
  });

  it.each([
    ["the fee went above the limit", 14, 1_000_000n],
    ["the balance no longer covers the fee", 4, 250_003n],
  ])("doesn't ask the user when %s", async (_name, feeSats, availableSats) => {
    const { signer, wallet, pay } = setup();
    wallet.getLightningSendFeeEstimate.mockResolvedValue(feeSats);
    wallet.availableSats.mockReturnValue(availableSats);
    await expect(pay()).rejects.toBeInstanceOf(PaymentChangedError);
    expect(signer.approvePayment).not.toHaveBeenCalled();
  });

  it("says that the payment can be tried again when the fee rises during the prompt", async () => {
    const { wallet, pay } = setup();
    wallet.payLightningInvoice.mockRejectedValue(new Error("maxFeeSats does not cover fee estimate [field: maxFeeSats]"));
    const error = await pay().catch((err) => err);
    expect(paymentErrorMessage(error)).toBe("The fee or your coins changed. Nothing was sent. Try again.");
  });

  it("pays with a prompt per signature when the device can't approve the whole payment", async () => {
    const { events, signer, pay } = setup({ approved: false });
    await pay();
    expect(events).toEqual(["hold", "approve", "enter", "pay", "exit", "release"]);
    expect(signer.withSpendContext.mock.calls[0]![0]).toMatchObject({ approved: false });
  });

  it("pays nothing when the payment is declined", async () => {
    const { signer, wallet, pay } = setup();
    signer.approvePayment.mockRejectedValue(new PaymentDeclinedError());
    const error = await pay().catch((err) => err);
    expect(wallet.payLightningInvoice).not.toHaveBeenCalled();
    expect(paymentErrorMessage(error)).toBe("It wasn't accepted on your device. Nothing was sent.");
  });

  it("describes the prompt only while the device waits for an answer", async () => {
    vi.useFakeTimers();
    const { signer, pay } = setup();
    let answer = (_approved: boolean) => {};
    signer.approvePayment.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const prompts: unknown[] = [];
    const paid = pay(fixed, (prompt) => prompts.push(prompt));

    await vi.advanceTimersByTimeAsync(1_000);
    expect(prompts).toEqual([
      { amountSats: 250_000n, maxFeeSats: 13n, maxSwapSats: 262_144n, paymentCode: "pp5 qqqs yqcy q5rq" },
    ]);
    answer(true);
    await paid;
    expect(prompts.at(-1)).toBeNull();
  });

  it("shows no prompt when the device answers at once", async () => {
    vi.useFakeTimers();
    const prompts: unknown[] = [];
    await setup().pay(fixed, (prompt) => prompts.push(prompt));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(prompts).toEqual([null]);
  });

  it("never uses the confirmation-free wrapper", async () => {
    const { signer, pay } = setup({ approved: false });
    await pay();
    expect(signer.withoutSpendConfirmation).not.toHaveBeenCalled();
  });

  it("propagates a payment failure", async () => {
    const { wallet, pay } = setup();
    wallet.payLightningInvoice.mockRejectedValue(new Error("no route"));
    await expect(pay()).rejects.toThrow("no route");
  });
});
