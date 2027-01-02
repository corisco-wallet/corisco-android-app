const LATEST_RELEASE_URL = "https://api.github.com/repos/corisco-wallet/corisco-firmware/releases/latest";

/** `null` on any failure: the app then just doesn't offer an update. */
export async function fetchLatestFirmwareVersion(): Promise<string | null> {
  try {
    const res = await fetch(LATEST_RELEASE_URL, { credentials: "omit" });
    if (!res.ok) return null;
    const { tag_name: tag } = (await res.json()) as { tag_name?: unknown };
    return typeof tag === "string" && /^v\d+\.\d+\.\d+$/.test(tag) ? tag.slice(1) : null;
  } catch {
    return null;
  }
}
