import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchLatestFirmwareVersion } from "../src/latest-firmware";

const answer = (body: string, status = 200) =>
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status })));

afterEach(() => vi.unstubAllGlobals());

describe("fetchLatestFirmwareVersion", () => {
  it("returns the version of the latest release", async () => {
    answer(JSON.stringify({ tag_name: "v0.1.10" }));
    expect(await fetchLatestFirmwareVersion()).toBe("0.1.10");
  });

  it.each([
    ["GitHub refuses the request", JSON.stringify({ tag_name: "v0.1.7" }), 403],
    ["there is no release", JSON.stringify({ message: "Not Found" }), 404],
    ["the answer isn't JSON", "<html></html>", 200],
    ["the answer has no tag", "{}", 200],
    ["the answer is null", "null", 200],
    ["the tag isn't a firmware version", JSON.stringify({ tag_name: "corisco-policy-v0.1.0" }), 200],
  ])("returns null when %s", async (_name, body, status) => {
    answer(body, status);
    expect(await fetchLatestFirmwareVersion()).toBeNull();
  });

  it("returns null when offline", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Network request failed")));
    expect(await fetchLatestFirmwareVersion()).toBeNull();
  });
});
