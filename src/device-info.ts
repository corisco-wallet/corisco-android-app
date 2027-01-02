import { DeviceError } from "./device-error";
import type { Request, Response } from "./postcard";

export type DeviceInfo = {
  modelId: number;
  modelName: string;
  firmwareVersion: string;
  protocolVersion: number;
  /** `assumed` when the firmware is too old to report its info. */
  source: "reported" | "assumed";
};

const MODEL_NAMES: Readonly<Record<number, string>> = {
  1: "Corisco T-Display-S3",
};

/** Stands in for firmware that predates `GetDeviceInfo` (v0.1.3 and older). */
export const LEGACY_DEVICE_INFO: DeviceInfo = {
  modelId: 1,
  modelName: MODEL_NAMES[1]!,
  firmwareVersion: "0.1.3",
  protocolVersion: 1,
  source: "assumed",
};

/** The app refuses devices above this. The firmware raises it only for a change that breaks older apps. */
export const SUPPORTED_PROTOCOL_VERSION = 1;

type Requester = { request(req: Request): Promise<Response> };

export async function readDeviceInfo(conn: Requester): Promise<DeviceInfo> {
  let resp: Response;
  try {
    resp = await conn.request({ type: "GetDeviceInfo" });
  } catch (err) {
    // Only an explicit device reply means old firmware; a dropped link must not look like one.
    if (err instanceof DeviceError) return LEGACY_DEVICE_INFO;
    throw err;
  }
  if (resp.type !== "DeviceInfo") throw new Error(`unexpected response to GetDeviceInfo: ${resp.type}`);
  const { modelId, modelName, firmwareVersion, protocolVersion } = resp;
  return { modelId, modelName, firmwareVersion, protocolVersion, source: "reported" };
}

function parseVersion(version: string): { parts: number[]; prerelease: boolean } | null {
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?(-[0-9A-Za-z.-]+)?(?:\+.*)?$/.exec(version);
  if (!match) return null;
  return { parts: [match[1], match[2], match[3] ?? "0"].map(Number), prerelease: match[4] !== undefined };
}

/** Negative if `a` is older than `b`. Prereleases sort before their release, unparseable versions before everything. */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return Number(va !== null) - Number(vb !== null);
  for (let i = 0; i < va.parts.length; i++) {
    const diff = va.parts[i]! - vb.parts[i]!;
    if (diff !== 0) return diff;
  }
  return Number(vb.prerelease) - Number(va.prerelease);
}

/** Minimum firmware version per model id; a model that isn't listed doesn't support the feature. */
export type FirmwareRequirement = Readonly<Record<number, string>>;

/** Pass the info read on this connection, never the copy saved for display. */
export function supports(info: DeviceInfo, requirement: FirmwareRequirement): boolean {
  const minimum = requirement[info.modelId];
  return minimum !== undefined && compareVersions(info.firmwareVersion, minimum) >= 0;
}

export function isProtocolSupported(info: DeviceInfo): boolean {
  return info.protocolVersion <= SUPPORTED_PROTOCOL_VERSION;
}

export function isUpdateAvailable(info: DeviceInfo, latestFirmware: string | null): boolean {
  return latestFirmware !== null && compareVersions(info.firmwareVersion, latestFirmware) < 0;
}

export function formatModelName(info: DeviceInfo): string {
  return MODEL_NAMES[info.modelId] ?? info.modelName;
}

export function formatFirmwareVersion(info: DeviceInfo): string {
  return info.source === "assumed" ? `≤ ${info.firmwareVersion}` : `v${info.firmwareVersion}`;
}
