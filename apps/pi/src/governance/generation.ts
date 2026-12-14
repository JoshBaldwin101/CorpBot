export const APP_GENERATION = 2;
export const GOVERNANCE_COMPLETE = true;

export function assertGenerationConstants(): void {
  if (GOVERNANCE_COMPLETE !== APP_GENERATION >= 2) {
    throw new Error("GOVERNANCE_COMPLETE must be true exactly when APP_GENERATION is at least 2.");
  }
}
