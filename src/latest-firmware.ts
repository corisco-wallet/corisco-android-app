import { SUPPORTED_PROTOCOL_VERSION } from "./device-info";

const LATEST_RELEASE_URL = "https://api.github.com/repos/corisco-wallet/corisco-firmware/releases/latest";
const protocolUrl = (tag: string) =>
  `https://raw.githubusercontent.com/corisco-wallet/corisco-firmware/${tag}/protocol/vectors.json`;

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

/** The latest release, if this app can use a device that runs it. `null` if not, or on any failure. */
export async function fetchLatestFirmwareVersion(): Promise<string | null> {
  try {
    const { tag_name: tag } = (await getJson(LATEST_RELEASE_URL)) as { tag_name?: unknown };
    if (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag)) return null;
    const { protocol } = (await getJson(protocolUrl(tag))) as { protocol?: unknown };
    return typeof protocol === "number" && protocol <= SUPPORTED_PROTOCOL_VERSION ? tag.slice(1) : null;
  } catch {
    return null;
  }
}
