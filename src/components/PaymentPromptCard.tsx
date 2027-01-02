import { StyleSheet, Text, View } from "react-native";
import type { PaymentPrompt } from "../send-payment";
import { colors, radii, spacing } from "../theme";

const formatSats = (sats: bigint) => `${sats.toString().replace(/\B(?=(\d{3})+$)/g, ",")} sats`;

/** Mirrors the device's payment screen, which is the one to trust: this phone could be hacked. */
export function PaymentPromptCard({ prompt }: { prompt: PaymentPrompt }) {
  return (
    <View style={styles.card}>
      <Row label="Send" value={formatSats(prompt.amountSats)} />
      <Row label="Fee up to" value={formatSats(prompt.maxFeeSats)} />
      {prompt.maxSwapSats > 0n && <Row label="Swaps for change, up to" value={formatSats(prompt.maxSwapSats)} />}
      {prompt.paymentCode && <Row label="Invoice contains" value={prompt.paymentCode} />}
      <Text style={styles.hint}>
        Accept only if the invoice you were given contains the letters shown on your device.
      </Text>
    </View>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    marginTop: spacing.lg,
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
  },
  row: {
    marginBottom: spacing.md,
  },
  label: {
    color: colors.textSecondary,
    fontSize: 13,
    marginBottom: 2,
  },
  value: {
    color: colors.textPrimary,
    fontSize: 17,
    fontWeight: "600",
    fontFamily: "monospace",
  },
  hint: {
    color: colors.textMuted,
    fontSize: 13,
  },
});
