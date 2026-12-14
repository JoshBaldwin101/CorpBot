import { AppError } from "../errors.js";

export type GovernanceState = "dark" | "active" | "paused";

export type GovernanceGate = {
  state: () => GovernanceState;
  assertOpen: () => void;
  canRead: () => boolean;
  canMutate: () => boolean;
  capabilities: () => { state: GovernanceState; canMutate: boolean };
};

export function createGovernanceGate(input: { enabled: boolean; complete: boolean; activated: boolean }): GovernanceGate {
  function state(): GovernanceState {
    if (!input.activated) return "dark";
    if (input.enabled && input.complete) return "active";
    return "paused";
  }
  return {
    state,
    assertOpen() {
      const current = state();
      if (current === "active") return;
      if (current === "paused") {
        throw new AppError("GOVERNANCE_PAUSED", "Governance actions are temporarily unavailable due to an operational pause.", 503);
      }
      throw new AppError("NOT_FOUND", "Not found.", 404);
    },
    canRead: () => state() !== "dark",
    canMutate: () => state() === "active",
    capabilities: () => ({ state: state(), canMutate: state() === "active" }),
  };
}
