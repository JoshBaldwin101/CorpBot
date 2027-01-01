import { describe, expect, it } from "vitest";
import {
  cancelBackdropDismiss,
  createBackdropDismissState,
  noteBackdropPointerDown,
  shouldDismissOnBackdropRelease,
} from "./backdrop-dismiss.js";

describe("backdrop dismiss", () => {
  it("dismisses only when press and release both occur on the backdrop", () => {
    const state = createBackdropDismissState();
    noteBackdropPointerDown(state, true);
    expect(shouldDismissOnBackdropRelease(state, true, true)).toBe(true);
  });

  it("does not dismiss when a press starts inside and ends outside", () => {
    const state = createBackdropDismissState();
    noteBackdropPointerDown(state, false);
    expect(shouldDismissOnBackdropRelease(state, true, true)).toBe(false);
  });

  it("does not dismiss when a press starts outside and ends inside", () => {
    const state = createBackdropDismissState();
    noteBackdropPointerDown(state, true);
    expect(shouldDismissOnBackdropRelease(state, false, true)).toBe(false);
  });

  it("does not dismiss when closing is disabled or the gesture is cancelled", () => {
    const disabled = createBackdropDismissState();
    noteBackdropPointerDown(disabled, true);
    expect(shouldDismissOnBackdropRelease(disabled, true, false)).toBe(false);

    const cancelled = createBackdropDismissState();
    noteBackdropPointerDown(cancelled, true);
    cancelBackdropDismiss(cancelled);
    expect(shouldDismissOnBackdropRelease(cancelled, true, true)).toBe(false);
  });
});
