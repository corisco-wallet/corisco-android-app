import { afterEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_PROTOCOL_VERSION } from "../src/device-info";
import { fetchLatestFirmwareVersion } from "../src/latest-firmware";

type Answer = { body: string; status?: number };

const release = (tag: string): Answer => ({ body: JSON.stringify({ tag_name: tag }) });
const protocol = (version: unknown): Answer => ({ body: JSON.stringify({ protocol: version }) });
const supported = protocol(SUPPORTED_PROTOCOL_VERSION);

/** The app asks for the latest release first, then for that release's protocol. */
function github(...answers: Answer[]) {
  const fetch = vi.fn(async (_url: string) => {
    const { body, status = 200 } = answers.shift()!;
    return new Response(body, { status });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchLatestFirmwareVersion", () => {
  it("returns the version of the latest release", async () => {
    const fetch = github(release("v0.1.10"), supported);
    expect(await fetchLatestFirmwareVersion()).toBe("0.1.10");
    expect(fetch.mock.calls[1]![0]).toContain("/v0.1.10/protocol/vectors.json");
  });

  it("doesn't offer a release whose protocol this app doesn't support", async () => {
    github(release("v1.0.0"), protocol(SUPPORTED_PROTOCOL_VERSION + 1));
    expect(await fetchLatestFirmwareVersion()).toBeNull();
  });

  it.each<[string, Answer[]]>([
    ["GitHub refuses the request", [{ ...release("v0.1.7"), status: 403 }]],
    ["there is no release", [{ body: JSON.stringify({ message: "Not Found" }), status: 404 }]],
    ["the answer isn't JSON", [{ body: "<html></html>" }]],
    ["the answer has no tag", [{ body: "{}" }]],
    ["the answer is null", [{ body: "null" }]],
    ["the tag isn't a firmware version", [release("corisco-policy-v0.1.0")]],
    ["the release's protocol can't be read", [release("v0.1.7"), { body: "404: Not Found", status: 404 }]],
    ["the release's protocol isn't a number", [release("v0.1.7"), protocol("1")]],
  ])("returns null when %s", async (_name, answers) => {
    github(...answers);
    expect(await fetchLatestFirmwareVersion()).toBeNull();
  });

  it("returns null when offline", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Network request failed")));
    expect(await fetchLatestFirmwareVersion()).toBeNull();
  });
});
