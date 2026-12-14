import { describe, expect, it } from "vitest";
import { verifyRollbackMatrix } from "../src/cli/rollback-matrix.js";

describe("rollback matrix", () => {
  it("refuses an incompatible build before it migrates or restores", () => {
    const lines = verifyRollbackMatrix();
    expect(lines).toContain("floor 2: generation 0 stay");
    expect(lines).toContain("floor 2: generation 1 stay");
    expect(lines).toContain("floor 2: generation 2 rollback");
    expect(lines).toContain("floor 1: generation 0 stay");
    expect(lines).toContain("floor 0: generation 0 rollback");
    expect(lines).toContain("floor unreadable: generation 2 stay");
  });
});
