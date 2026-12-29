import { describe, expect, it } from "vitest";
import { ChatMarkdown, parseMarkdownBlocks } from "./ChatMarkdown";

describe("ChatMarkdown parser & inline list normalization", () => {
  it("wraps ChatMarkdown in React.memo to prevent re-parsing unchanged history", () => {
    expect((ChatMarkdown as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo")
    );
  });

  it("normalizes collapsed single-line bold headings, bullets, and numbered options cleanly", () => {
    const raw =
      "I haven't built the 10-minute video yet. **What I have now** - **Videos:** I imported 7 clips. - **Photos:** I only have 1 photo. - **Not found:** No music. **The gap** Ten minutes is about 600 s. **Options** 1. **Build a 2–3 minute cut now.** Chapters and music. 2. **Keep collecting.** Run more searches. 3. **You supply footage.** Add your own clips.";
    const blocks = parseMarkdownBlocks(raw);

    expect(blocks.some((b) => b.kind === "heading" && b.text === "What I have now")).toBe(true);
    expect(blocks.some((b) => b.kind === "heading" && b.text === "The gap")).toBe(true);
    expect(blocks.some((b) => b.kind === "heading" && b.text === "Options")).toBe(true);

    const ul = blocks.find((b) => b.kind === "ul");
    expect(ul && ul.kind === "ul" ? ul.items.length : 0).toBe(3);

    const ol = blocks.find((b) => b.kind === "ol");
    expect(ol && ol.kind === "ol" ? ol.items.length : 0).toBe(3);
    expect(ol && ol.kind === "ol" ? ol.items[0] : "").toContain("Build a 2–3 minute cut now.");
  });

  it("parses standard multiline markdown lists, headings, and code fences", () => {
    const raw = "## Summary\n- First item\n- Second item\n\n```ts\nconst x = 1;\n```";
    const blocks = parseMarkdownBlocks(raw);
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "ul", "code"]);
  });

  it("never infinite-loops on special-char code fence info strings (c++, tsx title) or unclosed fences", () => {
    const cppBlocks = parseMarkdownBlocks("Intro\n```c++\nint main() { return 0; }\n```\nOutro");
    expect(cppBlocks).toEqual([
      { kind: "p", text: "Intro" },
      { kind: "code", lang: "c++", text: "int main() { return 0; }" },
      { kind: "p", text: "Outro" },
    ]);

    const titledBlocks = parseMarkdownBlocks('```tsx title="demo.tsx"\nconst a = 1;\n```');
    expect(titledBlocks).toEqual([{ kind: "code", lang: "tsx", text: "const a = 1;" }]);

    const unclosed = parseMarkdownBlocks("```foo.bar\nline 1\nline 2");
    expect(unclosed).toEqual([{ kind: "code", lang: "foo.bar", text: "line 1\nline 2" }]);
  });

  it("parses GFM Markdown tables (with alignments, escaped pipes, and surrounding paragraphs)", () => {
    const raw = [
      "Intro paragraph.",
      "",
      "| Time | Section |",
      "|---|:---:|",
      '| 0–6s | Title card: "LIYUE" |',
      "| 6–15s | **Qixing** & Morax \\| Rex Lapis |",
      "",
      "Closing note.",
    ].join("\n");

    const blocks = parseMarkdownBlocks(raw);
    expect(blocks).toEqual([
      { kind: "p", text: "Intro paragraph." },
      {
        kind: "table",
        headers: ["Time", "Section"],
        alignments: ["left", "center"],
        rows: [
          ["0–6s", 'Title card: "LIYUE"'],
          ["6–15s", "**Qixing** & Morax | Rex Lapis"],
        ],
      },
      { kind: "p", text: "Closing note." },
    ]);
  });

  it("parses blockquotes and horizontal rules cleanly", () => {
    const blocks = parseMarkdownBlocks("> Quoted note\n> second line\n\n---\n\nAfter rule");
    expect(blocks).toEqual([
      { kind: "blockquote", lines: ["Quoted note", "second line"] },
      { kind: "hr" },
      { kind: "p", text: "After rule" },
    ]);
  });
});
