import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import type { HardwareSparkWallet } from "../hardware-spark-wallet";
import type { WalletTransfer } from "@buildonspark/spark-sdk/types";
import type { BleHardwareSigner } from "../ble-hardware-signer";
import type { DeviceInfo } from "../device-info";
import { useLatestFirmware } from "../hooks/use-latest-firmware";
import type { Settings } from "../settings-store";
import { colors } from "../theme";
import { AboutScreen } from "./AboutScreen";
import { HomeScreen } from "./HomeScreen";
import { ReceiveScreen } from "./ReceiveScreen";
import { SendScreen } from "./SendScreen";
import { SettingsScreen } from "./SettingsScreen";
import { TransactionDetailScreen } from "./TransactionDetailScreen";

type Screen = "home" | "receive" | "send" | "settings" | "about" | "transaction";

type Props = {
  wallet: HardwareSparkWallet;
  signer: BleHardwareSigner;
  identityPubkey: string | null;
  deviceInfo: DeviceInfo | null;
  lightningAddress: string | null;
  lightningAddressFailed: boolean;
  onRetryLightningAddress: () => void;
  availableSats: bigint | null;
  incomingSats: bigint | null;
  claiming: boolean;
  loading: boolean;
  refreshing: boolean;
  transfers: WalletTransfer[];
  transfersLoading: boolean;
  settings: Settings;
  btcPrice: number | null;
  onRefresh: () => Promise<void>;
  onSettingsChange: (patch: Partial<Settings>) => void;
  onDisconnect: () => void;
};

export function WalletNavigator(props: Props) {
  const { wallet, signer, settings, btcPrice, availableSats } = props;
  const [screen, setScreen] = useState<Screen>("home");
  const [selectedTransfer, setSelectedTransfer] = useState<WalletTransfer | null>(null);
  const latestFirmware = useLatestFirmware(screen === "settings");
  const goHome = () => setScreen("home");

  return (
    <View style={styles.root}>
      {screen === "home" && (
        <HomeScreen
          identityPubkey={props.identityPubkey}
          availableSats={availableSats}
          incomingSats={props.incomingSats}
          claiming={props.claiming}
          loading={props.loading}
          refreshing={props.refreshing}
          onRefresh={props.onRefresh}
          onReceive={() => setScreen("receive")}
          onSend={() => setScreen("send")}
          onSettings={() => setScreen("settings")}
          onSelectTransfer={(transfer) => {
            setSelectedTransfer(transfer);
            setScreen("transaction");
          }}
          transfers={props.transfers}
          transfersLoading={props.transfersLoading}
          settings={settings}
          btcPrice={btcPrice}
        />
      )}
      {screen === "receive" && (
        <ReceiveScreen
          wallet={wallet}
          settings={settings}
          btcPrice={btcPrice}
          lightningAddress={props.lightningAddress}
          addressFailed={props.lightningAddressFailed}
          onRetryAddress={props.onRetryLightningAddress}
          onBack={goHome}
        />
      )}
      {screen === "send" && (
        <SendScreen
          wallet={wallet}
          signer={signer}
          settings={settings}
          btcPrice={btcPrice}
          availableSats={availableSats}
          onBack={goHome}
          onPaid={() => {
            void props.onRefresh();
          }}
        />
      )}
      {screen === "settings" && (
        <SettingsScreen
          settings={settings}
          deviceInfo={props.deviceInfo}
          latestFirmware={latestFirmware}
          onChange={props.onSettingsChange}
          onAbout={() => setScreen("about")}
          onDisconnect={props.onDisconnect}
          onBack={goHome}
        />
      )}
      {screen === "about" && (
        <AboutScreen
          deviceInfo={props.deviceInfo}
          latestFirmware={latestFirmware}
          onBack={() => setScreen("settings")}
        />
      )}
      {screen === "transaction" && selectedTransfer && (
        <TransactionDetailScreen transfer={selectedTransfer} settings={settings} btcPrice={btcPrice} onBack={goHome} />
      )}
      <StatusBar style="light" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
});
