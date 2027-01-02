import { useEffect, useState } from "react";
import { fetchLatestFirmwareVersion } from "../latest-firmware";

/** Keeps the first answer; after a failure it asks again the next time it is enabled. */
export function useLatestFirmware(enabled: boolean): string | null {
  const [latest, setLatest] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled || latest !== null) return;
    void fetchLatestFirmwareVersion().then((version) => {
      if (version !== null) setLatest(version);
    });
  }, [enabled, latest]);
  return latest;
}
