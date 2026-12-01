/** The device answered a request with `Response::Error`, as opposed to the BLE link failing. */
export class DeviceError extends Error {
  constructor(message: string) {
    super(`device error: ${message}`);
    this.name = "DeviceError";
  }
}
