import { describe, expect, it } from "vitest";
import { friendlyError } from "../../src/utils/errorMessages";

const FALLBACK = "Something went wrong.";

describe("friendlyError", () => {
  it.each([
    ["Game not found", "Game not found — it may have expired."],
    ["Cannot join game", "This game can't be joined right now."],
    ["You cannot play against yourself", "You can't join a game you created."],
    ["Player color already taken", "That color is already taken."],
    ["Game not active", "The game hasn't started yet."],
    ["Game is not active", "The game isn't active."],
    ["Lobby not active", "The game isn't active."],
    ["Invalid move", "That's not a valid move."],
    ["Promotion piece required", "Choose a piece to promote your pawn."],
    ["No draw offer pending", "There's no pending draw offer."],
    ["Game could not be updated", "Couldn't save the game — please try again."],
  ])("translates the backend error %j", (raw, expected) => {
    expect(friendlyError(new Error(raw))).toBe(expected);
  });

  it.each([
    ["Failed to fetch", "Connection lost — check your network."],
    ["NetworkError when attempting to fetch resource.", "Connection error — please try again."],
    ["Load failed", "Connection error — please try again."],
  ])("translates the network error %j", (raw, expected) => {
    expect(friendlyError(new TypeError(raw))).toBe(expected);
  });

  it.each([
    ["User rejected the request", "Transaction cancelled."],
    ["User denied transaction signature", "Transaction cancelled."],
    ["Request was rejected", "Transaction cancelled."],
    ["insufficient funds for transfer", "Insufficient funds in your wallet."],
    ["execution reverted", "Transaction failed on-chain."],
    ["Internal JSON-RPC error.", "Transaction failed on-chain."],
    ["gas required exceeds allowance", "Transaction failed — not enough gas."],
    ["nonce too low", "Transaction failed — please reset your wallet nonce."],
  ])("translates the wallet error %j", (raw, expected) => {
    expect(friendlyError(raw)).toBe(expected);
  });

  it.each([
    [4001, "Transaction cancelled."],
    [4100, "Wallet not authorised."],
    [4200, "Unsupported wallet method."],
    [4900, "Wallet disconnected."],
    [4901, "Wrong network selected."],
    [-32603, "Transaction failed on-chain."],
    [-32000, "Transaction failed on-chain."],
    [-32002, "Request already pending in your wallet."],
  ])("maps wallet RPC code %i ahead of the message", (code, expected) => {
    expect(friendlyError({ code, message: "Failed to fetch" })).toBe(expected);
  });

  it("prefers a recognised nested data.message over the outer message", () => {
    const error = { code: 1, message: "Failed to fetch", data: { message: "insufficient funds" } };

    expect(friendlyError(error)).toBe("Insufficient funds in your wallet.");
  });

  it("falls through to the outer message when data.message is unrecognised or not a string", () => {
    expect(friendlyError({ message: "Invalid move", data: { message: "boom" } })).toBe(
      "That's not a valid move."
    );
    expect(friendlyError({ message: "Invalid move", data: { message: 42 } })).toBe(
      "That's not a valid move."
    );
  });

  // There is no HTTP status mapping: only the message text is considered.
  it("shows a short status message as is and ignores a bare status property", () => {
    expect(friendlyError(new Error("Request failed with status 503"))).toBe(
      "Request failed with status 503"
    );
    expect(friendlyError({ status: 500 })).toBe(FALLBACK);
  });

  it.each([
    ["a stack-like message", "TypeError thrown at handler (app.js:1)"],
    ["an error-prefixed message", "Error: something internal"],
    ["a long message", "x".repeat(80)],
    ["an empty message", ""],
  ])("hides %s behind the fallback", (_label, raw) => {
    expect(friendlyError(new Error(raw))).toBe(FALLBACK);
  });

  it.each([null, undefined, 42, {}])("uses the fallback for %j", (value) => {
    expect(friendlyError(value)).toBe(FALLBACK);
  });

  it("accepts a custom fallback", () => {
    expect(friendlyError(null, "Could not join.")).toBe("Could not join.");
  });
});
