import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import pkg from "../../package.json";
import {
  formatFirmwareVersion,
  formatModelName,
  isUpdateAvailable,
  type DeviceInfo,
} from "../device-info";
import { SPARK_NETWORK } from "../network";
import { colors, radii, spacing } from "../theme";

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

export function AboutScreen({
  deviceInfo,
  latestFirmware,
  onBack,
}: {
  deviceInfo: DeviceInfo | null;
  latestFirmware: string | null;
  onBack: () => void;
}) {
  return (
    <ScrollView contentContainerStyle={styles.container}>
      <TouchableOpacity onPress={onBack} style={styles.backButton}>
        <Text style={styles.backText}>{"< Back"}</Text>
      </TouchableOpacity>

      <Text style={styles.title}>About</Text>

      <Text style={styles.sectionLabel}>App</Text>
      <View style={styles.card}>
        <InfoRow label="Version" value={`v${pkg.version}`} />
        <InfoRow label="Network" value={SPARK_NETWORK === "MAINNET" ? "Mainnet" : "Regtest"} />
      </View>

      {deviceInfo && (
        <>
          <Text style={styles.sectionLabel}>Hardware device</Text>
          <View style={styles.card}>
            <InfoRow label="Model" value={formatModelName(deviceInfo)} />
            <InfoRow label="Firmware" value={formatFirmwareVersion(deviceInfo)} />
          </View>
          {isUpdateAvailable(deviceInfo, latestFirmware) && (
            <Text style={styles.updateNotice}>Firmware update available (v{latestFirmware})</Text>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    backgroundColor: colors.background,
    padding: spacing.lg,
    paddingTop: 60,
  },
  backButton: {
    marginBottom: spacing.lg,
  },
  backText: {
    color: colors.textSecondary,
    fontSize: 16,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 28,
    fontWeight: "700",
    marginBottom: spacing.xl,
  },
  sectionLabel: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: "700",
    marginBottom: spacing.sm,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
    marginBottom: spacing.lg,
  },
  infoRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    padding: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  infoLabel: {
    color: colors.textMuted,
    fontSize: 13,
  },
  infoValue: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1,
    textAlign: "right",
  },
  updateNotice: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: "600",
  },
});
