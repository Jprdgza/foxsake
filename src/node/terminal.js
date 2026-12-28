// Makes text from packages safe to print. Terminals act on control characters: a crafted extension name could
// move the cursor, hide or rewrite lines, change the window title or (OSC 52) the clipboard. Bidirectional
// controls can make text read differently from what it is.
const BIDI = "\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069";
const CONTROLS = new RegExp(`[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029${BIDI}]`, "g"); // all but tab and newline

/** Whole messages: keeps the newlines Fox Sake puts in them. */
export const cleanOutput = (s) => String(s).replace(CONTROLS, "");
/** A value from a package (name, version, file name, …): one line, so it can't fake a message of its own. */
export const cleanValue = (s) => cleanOutput(String(s ?? "").replace(/[\t\n\r\u0085\u2028\u2029]+/g, " "));

/** Asks a question in the terminal; null if there's nobody to ask (a script, a pipe). */
export function askInTerminal() {
  if (!process.stdin.isTTY) return null;
  return async (question) => {
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { return await rl.question(cleanOutput(question)); } finally { rl.close(); }
  };
}
