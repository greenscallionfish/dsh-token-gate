// Where token-gate keeps state. A published package directory is immutable, so the
// tokenizer cache and the ledger live in the user's data directory instead.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function userDataDir() {
  if (process.env.TOKENGATE_HOME) return path.resolve(process.env.TOKENGATE_HOME);
  const home = os.homedir();
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return path.join(base, "token-gate");
  }
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "token-gate");
  const base = process.env.XDG_DATA_HOME || path.join(home, ".local", "share");
  return path.join(base, "token-gate");
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function userPaths() {
  const dir = userDataDir();
  return {
    dir,
    tokenizer: path.join(dir, "tokenizer.json"),
    ledger: path.join(dir, "ledger.jsonl"),
    prices: path.join(dir, "prices.json"),
    limits: path.join(dir, "limits.json"),
  };
}

/** User override wins over the package default, so a published package stays read-only. */
export function userOverride(packagedFile) {
  const name = path.basename(String(packagedFile instanceof URL ? packagedFile.pathname : packagedFile));
  const target = path.join(userDataDir(), name);
  return fs.existsSync(target) ? target : packagedFile;
}
