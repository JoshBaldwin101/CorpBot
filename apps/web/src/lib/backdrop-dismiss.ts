export type BackdropDismissState = {
  pressedOutside: boolean;
};

export function createBackdropDismissState(): BackdropDismissState {
  return { pressedOutside: false };
}

export function noteBackdropPointerDown(state: BackdropDismissState, startedOnBackdrop: boolean): void {
  state.pressedOutside = startedOnBackdrop;
}

export function shouldDismissOnBackdropRelease(state: BackdropDismissState, releasedOnBackdrop: boolean, enabled: boolean): boolean {
  const dismiss = enabled && state.pressedOutside && releasedOnBackdrop;
  state.pressedOutside = false;
  return dismiss;
}

export function cancelBackdropDismiss(state: BackdropDismissState): void {
  state.pressedOutside = false;
}
