/**
 * Opening classification (ECO) for the analysis page (#897).
 *
 * A compact table of the most common openings, matched by the longest SAN
 * prefix of the game's mainline. PGN `ECO` / `Opening` headers take priority
 * when present because they were assigned by the source of the game.
 */

export interface OpeningInfo {
  eco: string;
  name: string;
}

interface OpeningEntry extends OpeningInfo {
  /** Space separated SAN moves without move numbers or annotations. */
  line: string;
}

const OPENINGS: OpeningEntry[] = [
  { eco: "A00", name: "Uncommon Opening", line: "g4" },
  { eco: "A00", name: "Polish Opening", line: "b4" },
  { eco: "A01", name: "Nimzo-Larsen Attack", line: "b3" },
  { eco: "A04", name: "Reti Opening", line: "Nf3" },
  { eco: "A10", name: "English Opening", line: "c4" },
  { eco: "A20", name: "English Opening: Reversed Sicilian", line: "c4 e5" },
  { eco: "A40", name: "Queen's Pawn Game", line: "d4" },
  { eco: "A45", name: "Indian Defense", line: "d4 Nf6" },
  { eco: "A80", name: "Dutch Defense", line: "d4 f5" },
  { eco: "B00", name: "King's Pawn Opening", line: "e4" },
  { eco: "B01", name: "Scandinavian Defense", line: "e4 d5" },
  { eco: "B02", name: "Alekhine Defense", line: "e4 Nf6" },
  { eco: "B06", name: "Modern Defense", line: "e4 g6" },
  { eco: "B07", name: "Pirc Defense", line: "e4 d6 d4 Nf6" },
  { eco: "B10", name: "Caro-Kann Defense", line: "e4 c6" },
  { eco: "B12", name: "Caro-Kann Defense: Advance Variation", line: "e4 c6 d4 d5 e5" },
  { eco: "B20", name: "Sicilian Defense", line: "e4 c5" },
  { eco: "B23", name: "Sicilian Defense: Closed", line: "e4 c5 Nc3" },
  { eco: "B27", name: "Sicilian Defense: Open", line: "e4 c5 Nf3 d6 d4 cxd4 Nxd4" },
  { eco: "B30", name: "Sicilian Defense: Old Sicilian", line: "e4 c5 Nf3 Nc6" },
  { eco: "B40", name: "Sicilian Defense: French Variation", line: "e4 c5 Nf3 e6" },
  { eco: "B50", name: "Sicilian Defense: Modern Variations", line: "e4 c5 Nf3 d6" },
  { eco: "B90", name: "Sicilian Defense: Najdorf Variation", line: "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6" },
  { eco: "C00", name: "French Defense", line: "e4 e6" },
  { eco: "C02", name: "French Defense: Advance Variation", line: "e4 e6 d4 d5 e5" },
  { eco: "C10", name: "French Defense: Paulsen Variation", line: "e4 e6 d4 d5 Nc3" },
  { eco: "C20", name: "King's Pawn Game", line: "e4 e5" },
  { eco: "C21", name: "Center Game", line: "e4 e5 d4 exd4" },
  { eco: "C23", name: "Bishop's Opening", line: "e4 e5 Bc4" },
  { eco: "C25", name: "Vienna Game", line: "e4 e5 Nc3" },
  { eco: "C30", name: "King's Gambit", line: "e4 e5 f4" },
  { eco: "C40", name: "King's Knight Opening", line: "e4 e5 Nf3" },
  { eco: "C42", name: "Petrov's Defense", line: "e4 e5 Nf3 Nf6" },
  { eco: "C44", name: "Scotch Game", line: "e4 e5 Nf3 Nc6 d4" },
  { eco: "C45", name: "Scotch Game: Scotch Variation", line: "e4 e5 Nf3 Nc6 d4 exd4 Nxd4" },
  { eco: "C46", name: "Three Knights Game", line: "e4 e5 Nf3 Nc6 Nc3" },
  { eco: "C50", name: "Italian Game", line: "e4 e5 Nf3 Nc6 Bc4" },
  { eco: "C51", name: "Italian Game: Evans Gambit", line: "e4 e5 Nf3 Nc6 Bc4 Bc5 b4" },
  { eco: "C53", name: "Italian Game: Giuoco Piano", line: "e4 e5 Nf3 Nc6 Bc4 Bc5 c3" },
  { eco: "C55", name: "Italian Game: Two Knights Defense", line: "e4 e5 Nf3 Nc6 Bc4 Nf6" },
  { eco: "C60", name: "Ruy Lopez", line: "e4 e5 Nf3 Nc6 Bb5" },
  { eco: "C68", name: "Ruy Lopez: Exchange Variation", line: "e4 e5 Nf3 Nc6 Bb5 a6 Bxc6" },
  { eco: "C78", name: "Ruy Lopez: Morphy Defense", line: "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O" },
  { eco: "D00", name: "Queen's Pawn Game: London System", line: "d4 d5 Bf4" },
  { eco: "D02", name: "Queen's Pawn Game", line: "d4 d5 Nf3" },
  { eco: "D06", name: "Queen's Gambit", line: "d4 d5 c4" },
  { eco: "D10", name: "Slav Defense", line: "d4 d5 c4 c6" },
  { eco: "D20", name: "Queen's Gambit Accepted", line: "d4 d5 c4 dxc4" },
  { eco: "D30", name: "Queen's Gambit Declined", line: "d4 d5 c4 e6" },
  { eco: "E00", name: "Catalan Opening", line: "d4 Nf6 c4 e6 g3" },
  { eco: "E10", name: "Indian Game: Bogo-Indian / Queen's Indian", line: "d4 Nf6 c4 e6 Nf3" },
  { eco: "E20", name: "Nimzo-Indian Defense", line: "d4 Nf6 c4 e6 Nc3 Bb4" },
  { eco: "E60", name: "King's Indian Defense", line: "d4 Nf6 c4 g6" },
  { eco: "D80", name: "Grunfeld Defense", line: "d4 Nf6 c4 g6 Nc3 d5" },
];

/** Strips check / mate / annotation glyphs so "Nf3+" and "Nf3!?" compare equal. */
function normalizeSan(san: string): string {
  return san.replace(/[+#!?]+$/g, "").replace(/0/g, "O");
}

const PARSED = OPENINGS.map((o) => ({ ...o, tokens: o.line.split(" ") })).sort(
  (a, b) => b.tokens.length - a.tokens.length
);

/**
 * Returns the opening that matches the longest prefix of `sanMoves`, or null
 * when the game does not start with any known line.
 */
export function classifyOpening(sanMoves: string[]): OpeningInfo | null {
  const normalized = sanMoves.map(normalizeSan);
  for (const opening of PARSED) {
    if (opening.tokens.length > normalized.length) continue;
    if (opening.tokens.every((token, i) => token === normalized[i])) {
      return { eco: opening.eco, name: opening.name };
    }
  }
  return null;
}

/**
 * Resolves the opening shown on the analysis page. PGN headers win, then the
 * SAN prefix table. Returns null when nothing is known.
 */
export function resolveOpening(
  headers: Record<string, string>,
  sanMoves: string[]
): OpeningInfo | null {
  const headerEco = headers.ECO?.trim();
  const headerName = headers.Opening?.trim();
  if (headerEco && /^[A-E]\d{2}$/.test(headerEco)) {
    const fromTable = PARSED.find((o) => o.eco === headerEco);
    return { eco: headerEco, name: headerName || fromTable?.name || "Unnamed opening" };
  }
  if (headerName) return { eco: headerEco ?? "", name: headerName };
  return classifyOpening(sanMoves);
}
