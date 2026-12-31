import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { purgeDate } from "../src/cargo/retention.js";
import { tempApp } from "./helpers.js";

const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

describe("cargo retention", () => {
  it("uses the earliest bounded purge date", () => {
    expect(
      purgeDate({
        closedAt: "2026-01-01T00:00:00.000Z",
        startedAt: "2025-12-01T00:00:00.000Z",
        submittedAt: "2025-12-02T00:00:00.000Z",
        accessOffAt: null,
        unfinished: false,
      }),
    ).toBe("2026-04-01T00:00:00.000Z");
    expect(
      purgeDate({
        closedAt: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        submittedAt: null,
        accessOffAt: null,
        unfinished: true,
      }),
    ).toBe("2026-05-01T00:00:00.000Z");
    expect(
      purgeDate({
        closedAt: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        submittedAt: "2026-01-02T00:00:00.000Z",
        accessOffAt: null,
        unfinished: true,
      }),
    ).toBeNull();
  });

  it("sweeps while access is off", () => {
    const app = tempApp();
    apps.push(app);
    writeAccess(app.sqlite, { mode: "off" });
    expect(app.services.cargo.retention.sweep(new Date("2099-01-01T00:00:00.000Z")).purged).toBe(0);
  });
});
