import { expect, test } from "bun:test";
import { frontendMenuState, frontendWindowOpen } from "../src/frontend-menu";

test("hiding the browser to the tray switches the first control to Open", () => {
  expect(frontendMenuState(true, { exists: true, visible: false, minimized: false })).toEqual({
    windowOpen: false,
    toggleText: "Open Integrated Browser",
    toggleEnabled: true,
    reload: false,
    defaultBrowser: true,
  });
});

test("an open browser switches the first control to Close", () => {
  expect(frontendMenuState(true, { exists: true, visible: true, minimized: false })).toEqual({
    windowOpen: true,
    toggleText: "Close Integrated Browser",
    toggleEnabled: true,
    reload: true,
    defaultBrowser: true,
  });
});

test("a minimized browser still counts as open", () => {
  expect(frontendWindowOpen({ exists: true, visible: false, minimized: true })).toBe(true);
  expect(frontendMenuState(true, { exists: true, visible: false, minimized: true }).toggleText)
    .toBe("Close Integrated Browser");
});

test("a hidden shell remains reopenable when its server is stopped", () => {
  expect(frontendMenuState(false, { exists: true, visible: false, minimized: false })).toEqual({
    windowOpen: false,
    toggleText: "Open Integrated Browser",
    toggleEnabled: true,
    reload: false,
    defaultBrowser: false,
  });
});

test("a closed browser is unavailable when its server is stopped", () => {
  expect(frontendMenuState(false, { exists: false, visible: false, minimized: false })).toEqual({
    windowOpen: false,
    toggleText: "Open Integrated Browser",
    toggleEnabled: false,
    reload: false,
    defaultBrowser: false,
  });
});
