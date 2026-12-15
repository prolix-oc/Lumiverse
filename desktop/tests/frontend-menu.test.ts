import { expect, test } from "bun:test";
import { frontendMenuState } from "../src/frontend-menu";

test("hiding the browser to the tray disables open-only controls despite the hidden window", () => {
  expect(frontendMenuState(true, { exists: true, visible: false })).toEqual({
    open: true,
    reload: false,
    close: false,
    defaultBrowser: true,
  });
});

test("an open browser enables reload and close", () => {
  expect(frontendMenuState(true, { exists: true, visible: true })).toEqual({
    open: true,
    reload: true,
    close: true,
    defaultBrowser: true,
  });
});

test("a hidden shell remains reopenable when its server is stopped", () => {
  expect(frontendMenuState(false, { exists: true, visible: false })).toEqual({
    open: true,
    reload: false,
    close: false,
    defaultBrowser: false,
  });
});

test("a closed browser is unavailable when its server is stopped", () => {
  expect(frontendMenuState(false, { exists: false, visible: false })).toEqual({
    open: false,
    reload: false,
    close: false,
    defaultBrowser: false,
  });
});
