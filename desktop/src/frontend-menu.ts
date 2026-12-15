export interface FrontendWindowState {
  exists: boolean;
  visible: boolean;
}

export interface FrontendMenuState {
  open: boolean;
  reload: boolean;
  close: boolean;
  defaultBrowser: boolean;
}

/**
 * The native frontend window outlives its visible presence because the title
 * bar's close button hides it to the tray. Open/closed controls therefore
 * follow `visible`, not the hidden shell's existence. `exists` only keeps Open
 * available so a hidden browser can be revealed even after its server stops.
 */
export function frontendMenuState(
  frontendAvailable: boolean,
  window: FrontendWindowState,
): FrontendMenuState {
  return {
    open: frontendAvailable || window.exists,
    reload: window.visible,
    close: window.visible,
    defaultBrowser: frontendAvailable,
  };
}
