import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(SERVER_DIR, "../src");

function collectTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsxFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("Studio UI engineering standards guard (AGENTS.md)", () => {
  it("forbids native OS color emojis (Emoji_Presentation) in desktop UI chrome TSX files", () => {
    const emojiPresentationRe = /\p{Emoji_Presentation}/gu;
    const files = collectTsxFiles(SRC_ROOT);
    expect(files.length).toBeGreaterThan(10);

    const violations: string[] = [];
    for (const file of files) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line: string, idx: number) => {
        const matches = line.match(emojiPresentationRe);
        if (matches) {
          violations.push(`${path.relative(SRC_ROOT, file)}:${idx + 1} (${matches.join(" ")})`);
        }
      });
    }

    expect(violations).toEqual([]);
  });
});
