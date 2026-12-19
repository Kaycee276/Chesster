import { expect, test, type Page, type Route, type WebSocketRoute } from "@playwright/test";

const GAME_CODE = "SPEC01";
/** Just over the default 30 s broadcast delay of the spectator page. */
const BROADCAST_DELAY_MS = 31_000;
const CORS = { "access-control-allow-origin": "*" };

const boardAfterE4 = [
  ["r", "n", "b", "q", "k", "b", "n", "r"],
  ["p", "p", "p", "p", "p", "p", "p", "p"],
  [".", ".", ".", ".", ".", ".", ".", "."],
  [".", ".", ".", ".", ".", ".", ".", "."],
  [".", ".", ".", ".", "P", ".", ".", "."],
  [".", ".", ".", ".", ".", ".", ".", "."],
  ["P", "P", "P", "P", ".", "P", "P", "P"],
  ["R", "N", "B", "Q", "K", "B", "N", "R"],
];

const boardAfterE5 = boardAfterE4.map((row) => [...row]);
boardAfterE5[1][4] = ".";
boardAfterE5[3][4] = "p";

const snapshot = {
  game_code: GAME_CODE,
  game_type: "chess",
  board_state: boardAfterE4,
  current_turn: "black",
  status: "active",
  move_count: 1,
  last_move: { from: [6, 4], to: [4, 4], piece: "P" },
  wager_amount: null,
};

const liveUpdate = {
  ...snapshot,
  board_state: boardAfterE5,
  current_turn: "white",
  move_count: 2,
  last_move: { from: [1, 4], to: [3, 4], piece: "p" },
};

/**
 * Minimal Socket.IO server: the client opens with HTTP long-polling and then
 * upgrades to a WebSocket, so both transports are answered here.
 */
async function mockSocketServer(page: Page) {
  const received: unknown[][] = [];
  const heldPolls: Route[] = [];
  const connected = new Set<string>();
  const probed = new Set<string>();
  let socket: WebSocketRoute | null = null;
  let sessions = 0;

  const record = (packet: string) => {
    if (!packet.startsWith("42")) return;
    received.push(JSON.parse(packet.slice(packet.indexOf("["))));
  };
  const reply = (route: Route, body: string) =>
    route.fulfill({ body, headers: CORS, contentType: "text/plain" });

  await page.route("**/socket.io/**", async (route) => {
    const request = route.request();
    const sid = new URL(request.url()).searchParams.get("sid");

    if (request.method() === "POST") {
      // Polling packets are separated by the record separator character.
      (request.postData() ?? "").split("\u001e").forEach(record);
      return reply(route, "ok");
    }
    if (!sid) {
      sessions += 1;
      return reply(
        route,
        `0${JSON.stringify({
          sid: `session-${sessions}`,
          upgrades: ["websocket"],
          pingInterval: 300_000,
          pingTimeout: 300_000,
          maxPayload: 1_000_000,
        })}`
      );
    }
    if (!connected.has(sid)) {
      connected.add(sid);
      return reply(route, `40${JSON.stringify({ sid: `namespace-${sid}` })}`);
    }
    // Once probed, polls are answered with a no-op so the client can switch transport.
    if (probed.has(sid)) return reply(route, "6");
    heldPolls.push(route);
  });

  await page.routeWebSocket(/\/socket\.io\//, (ws) => {
    ws.onMessage((message) => {
      const packet = String(message);
      if (packet === "2probe") {
        probed.add(new URL(ws.url()).searchParams.get("sid") ?? "");
        ws.send("3probe");
        // The client waits for its pending poll before switching transport.
        // A poll from an already closed session can no longer be fulfilled.
        heldPolls.splice(0).forEach((route) => void reply(route, "6").catch(() => {}));
        return;
      }
      if (packet === "5") {
        socket = ws;
        return;
      }
      record(packet);
    });
  });

  return {
    received,
    isUpgraded: () => socket !== null,
    emit(event: string, payload: unknown) {
      if (!socket) throw new Error("Socket.IO client is not connected yet");
      socket.send(`42${JSON.stringify([event, payload])}`);
    },
  };
}

async function mockApi(page: Page) {
  // Registered first so the specific game route below takes precedence.
  // Anchored at the origin so the dev server's own /src/api/ modules still load.
  await page.route(/^https?:\/\/[^/]+\/api\//, (route) =>
    route.fulfill({ headers: CORS, json: { success: true, data: [] } })
  );
  await page.route(`**/api/games/${GAME_CODE}`, (route) =>
    route.fulfill({ headers: CORS, json: { success: true, data: snapshot } })
  );
}

const square = (page: Page, name: string) =>
  page.getByTestId("spectator-board").locator(`[data-square="${name}"]`);

test.describe("spectator page", () => {
  let pageErrors: string[];
  let consoleErrors: string[];

  test.beforeEach(async ({ page }) => {
    pageErrors = [];
    consoleErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    await page.clock.install();
    await mockApi(page);
  });

  test.afterEach(() => {
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  async function openSpectatorPage(page: Page) {
    const server = await mockSocketServer(page);
    const snapshotLoaded = page.waitForResponse(`**/api/games/${GAME_CODE}`);
    await page.goto(`/spectate/${GAME_CODE}`, { waitUntil: "domcontentloaded" });
    await snapshotLoaded;
    await expect.poll(server.isUpgraded).toBe(true);
    await expect.poll(() => server.received).toContainEqual(["join-game", GAME_CODE]);
    await expect(page.getByTestId("spectator-board")).toBeVisible();
    return server;
  }

  test("releases the snapshot and a live move, then flips the board", async ({ page }) => {
    const server = await openSpectatorPage(page);

    await expect(page.getByText("Waiting for delayed game updates...")).toBeVisible();
    await page.clock.runFor(BROADCAST_DELAY_MS);
    await expect(square(page, "e4")).toHaveAccessibleName(/ on e4$/);
    await expect(square(page, "e2")).toHaveAccessibleName("e2, empty");
    await expect(page.getByText("Black to move")).toBeVisible();

    server.emit("game-update", liveUpdate);
    // The move is buffered for the broadcast delay before it is shown.
    await expect(page.getByText(/1 buffered/)).toBeVisible();
    await expect(square(page, "e5")).toHaveAccessibleName("e5, empty");
    await page.clock.runFor(BROADCAST_DELAY_MS);
    await expect(square(page, "e5")).toHaveAccessibleName(/ on e5$/);
    await expect(square(page, "e7")).toHaveAccessibleName("e7, empty");
    await expect(page.getByText("White to move")).toBeVisible();

    const squares = page.getByTestId("spectator-board").getByRole("gridcell");
    await expect(squares.first()).toHaveAttribute("data-square", "a8");

    const flip = page.getByRole("button", { name: "Flip board" });
    await flip.click();
    await expect(squares.first()).toHaveAttribute("data-square", "h1");
    await expect(page.getByRole("grid", { name: /black at the bottom/ })).toBeVisible();
    await flip.click();
    await expect(squares.first()).toHaveAttribute("data-square", "a8");
  });

  test("opens and closes the spectator list", async ({ page }) => {
    const server = await openSpectatorPage(page);

    server.emit("spectator_joined", { address: "GSPECTATORONE", name: "Ada" });
    server.emit("spectator_joined", { address: "GSPECTATORTWO", name: "Grace" });
    await page.getByRole("button", { name: "Show spectators (2)" }).click();

    const dialog = page.getByRole("dialog", { name: /Spectators/ });
    await expect(dialog.getByText("Ada")).toBeVisible();
    await expect(dialog.getByText("Grace")).toBeVisible();

    await dialog.getByRole("button", { name: "Close spectator list" }).click();
    await expect(dialog).toBeHidden();
  });

  test("sends reactions and clears the reaction burst", async ({ page }) => {
    const server = await openSpectatorPage(page);
    const emojis = ["🔥", "👏", "🤯"];

    for (const emoji of emojis) {
      await page.getByRole("button", { name: `Send ${emoji} reaction` }).click();
      await expect
        .poll(() => server.received)
        .toContainEqual(["spectator:reaction", { gameCode: GAME_CODE, emoji }]);
      // The reaction bar ignores further clicks for 500 ms.
      await page.clock.runFor(600);
    }

    emojis.forEach((emoji, index) =>
      server.emit("spectator:reaction", { id: `burst-${index}`, emoji, xOffset: 20 + index * 25 })
    );
    const floating = page.locator(".reaction-float-up");
    await expect(floating).toHaveText(emojis);

    await page.clock.runFor(2_500);
    await expect(floating).toHaveCount(0);
  });
});
