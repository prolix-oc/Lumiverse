export interface FrontendWindowState {
  exists: boolean;
  visible: boolean;
  minimized: boolean;
}

export interface FrontendMenuState {
  windowOpen: boolean;
  toggleText: string;
  toggleEnabled: boolean;
  reload: boolean;
  defaultBrowser: boolean;
}

/**
 * The title bar's close button hides the frontend to the tray instead of
 * destroying it, so a hidden shell is not an open browser. A minimized window
 * is still open: closing it destroys the window, whereas minimizing or hiding
 * keeps the live page available to reopen.
 */
export function frontendWindowOpen(window: FrontendWindowState): boolean {
  return window.exists && (window.visible || window.minimized);
}

export function frontendMenuState(
  frontendAvailable: boolean,
  window: FrontendWindowState,
): FrontendMenuState {
  const windowOpen = frontendWindowOpen(window);
  return {
    windowOpen,
    toggleText: windowOpen ? "Close Integrated Browser" : "Open Integrated Browser",
    toggleEnabled: frontendAvailable || window.exists,
    reload: windowOpen,
    defaultBrowser: frontendAvailable,
  };
}
