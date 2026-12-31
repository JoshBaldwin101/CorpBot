import { describe, expect, it } from "vitest";
import { cargoStartBodySchema } from "./cargo.js";

describe("cargo start schema", () => {
  it("accepts navigation assistance on a new vessel", () => {
    const parsed = cargoStartBodySchema.parse({
      requestId: "550e8400-e29b-41d4-a716-446655440000",
      vesselName: "Kestrel",
      propulsion: "sail",
      registrationStatus: "registered",
      auxiliaryEngine: true,
      navigationAids: true,
      customCar: false,
      fromPortId: "pt0123456789abcdef01234567",
      toPortId: "pt0123456789abcdef01234568",
      cargo: ["coal"],
    });
    expect(parsed.navigationAids).toBe(true);
    expect(parsed.auxiliaryEngine).toBe(true);
  });
});
