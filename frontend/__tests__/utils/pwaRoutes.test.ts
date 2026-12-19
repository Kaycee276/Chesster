import { describe, expect, it } from "vitest";
import { offlineRedirect } from "../../src/utils/pwaRoutes";

describe("offlineRedirect", () => {
  it.each(["/", "/tournaments", "/offline-play", "/offline-games"])(
    "leaves %s alone while online",
    (pathname) => {
      expect(offlineRedirect(pathname, false)).toBeNull();
    }
  );

  it.each(["/", "/tournaments", "/spectate/ABC123", "/offline-games/extra"])(
    "sends %s to the offline games list while offline",
    (pathname) => {
      expect(offlineRedirect(pathname, true)).toBe("/offline-games");
    }
  );

  it.each(["/offline-play", "/offline-games"])("keeps %s reachable while offline", (pathname) => {
    expect(offlineRedirect(pathname, true)).toBeNull();
  });
});
