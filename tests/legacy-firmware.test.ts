import { describe, expect, it, vi } from "vitest";
import { PostcardWriter } from "../src/postcard";

const ble = vi.hoisted(() => ({ onWrite: async () => {}, notify: (_error: unknown, _characteristic: unknown) => {} }));

vi.mock("react-native", () => ({ PermissionsAndroid: {}, Platform: { OS: "ios" } }));
vi.mock("react-native-ble-plx", () => ({
  BleManager: class {
    connectToDevice = async (id: string) => ({ id, name: "Corisco-ABC123", mtu: 247 });
    requestMTUForDevice = async (id: string) => ({ id, mtu: 247 });
    discoverAllServicesAndCharacteristicsForDevice = async () => {};
    monitorCharacteristicForDevice = (_id: string, _service: string, _char: string, cb: typeof ble.notify) => {
      ble.notify = cb;
      return { remove: () => {} };
    };
    writeCharacteristicWithResponseForDevice = () => ble.onWrite();
  },
}));

import { BleSignerConnection } from "../src/ble-transport";
import { LEGACY_DEVICE_INFO, readDeviceInfo } from "../src/device-info";

async function connect() {
  const conn = new BleSignerConnection();
  await conn.connect(undefined, "device-1");
  return conn;
}

function errorFrame(message: string): string {
  const w = new PostcardWriter();
  w.writeVarintU32(4);
  w.writeString(message);
  const payload = w.finish();
  return Buffer.from([payload.length & 0xff, payload.length >> 8, ...payload]).toString("base64");
}

describe("GetDeviceInfo over the BLE transport", () => {
  it("treats an Error response from old firmware as legacy", async () => {
    const conn = await connect();
    ble.onWrite = async () => ble.notify(null, { value: errorFrame("bad request framing/encoding: SerdeDeCustom") });
    expect(await readDeviceInfo(conn)).toEqual(LEGACY_DEVICE_INFO);
  });

  it("fails when the link drops while waiting for the response", async () => {
    const conn = await connect();
    const failure = new Error("Device was disconnected");
    ble.onWrite = async () => ble.notify(failure, null);
    await expect(readDeviceInfo(conn)).rejects.toBe(failure);
  });
});
