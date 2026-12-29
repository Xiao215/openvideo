import { memo, useMemo, type ReactNode } from "react";

export type TableAlign = "left" | "center" | "right";

export type MarkdownBlock =
  | { kind: "code"; lang: string; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "hr" }
  | { kind: "blockquote"; lines: string[] }
  | { kind: "table"; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "p"; text: string };

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let idx = 0; idx < s.length; idx++) {
    const ch = s[idx]!;
    if (ch === "\\" && s[idx + 1] === "|") {
      cur += "|";
      idx++;
    } else if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableSeparator(line: string): TableAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) alignments.push("center");
    else if (cell.endsWith(":")) alignments.push("right");
    else alignments.push("left");
  }
  return alignments;
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const headerLine = lines[idx]!.trim();
  if (!headerLine.includes("|")) return false;
  const sep = parseTableSeparator(lines[idx + 1]!);
  if (!sep) return false;
  const headers = splitTableRow(headerLine);
  return headers.length >= 2 && sep.length >= 2;
}

/**
 * Normalizes LLM replies that sometimes collapse Markdown headings, bullets, or
 * numbered lists onto a single line (e.g. "**Options** 1. **A** ... 2. **B** ...").
 */
export function normalizeChatMarkdown(raw: string): string {
  const input = raw.replace(/\r\n?/g, "\n").trim();
  if (!input) return "";

  // Preserve fenced code blocks untouched while normalizing prose segments
  const segments = input.split(/(```[\s\S]*?```)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      let s = seg;

      // 1. Put standalone bold section titles before inline bullets/numbers on their own line:
      //    "**What I have now** - **Videos:**" -> "\n\n**What I have now**\n- **Videos:**"
      //    "**Options** 1. **Build...**" -> "\n\n**Options**\n1. **Build...**"
      s = s.replace(/(\*\*[^*\n]{2,48}\*\*)\s+(?=(?:[-•]\s+\*\*|\d+\.\s+\*\*))/g, "\n\n$1\n");

      // 2. Break inline bold section headers after real sentence-ending punctuation
      //    (never after numbered-list markers like "1. **Option**")
      s = s.replace(
        /((?:(?<!\d)\.|[!?。！？]))\s+(\*\*[^*\n:：.!?]{2,36}\*\*)(?=\s+(?:[A-Z0-9\u4e00-\u9fff]|[-•]\s))/g,
        "$1\n\n$2\n"
      );

      // 3. Break inline bullet items ("... - **Photos:** ..." / "... - **Not found:** ...")
      s = s.replace(/([^\n])\s+-\s+(\*\*[^*\n]+?\*\*)/g, "$1\n- $2");

      // 4. Break inline numbered items ONLY when both "1." and "2." appear in the segment
      if (/(?:^|\s)1\.\s+/.test(s) && /\s2\.\s+/.test(s)) {
        s = s.replace(/([^\n])\s+(\d+\.\s+(?:\*\*|[A-Z\u4e00-\u9fff]))/g, "$1\n$2");
      }

      return s;
    })
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const normalized = normalizeChatMarkdown(raw);
  if (!normalized) return [];

  const blocks: MarkdownBlock[] = [];
  const lines = normalized.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (supports languages like c++, c#, tsx title="a", etc.)
    const fenceMatch = trimmed.match(/^```([^\n]*)$/);
    if (fenceMatch) {
      const lang = (fenceMatch[1] || "").trim().split(/\s+/)[0] || "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // skip closing ```
      blocks.push({ kind: "code", lang, text: codeLines.join("\n") });
      continue;
    }

    // ATX Heading (# .. ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        kind: "heading",
        level: headingMatch[1]!.length,
        text: headingMatch[2]!.trim(),
      });
      i++;
      continue;
    }

    // Standalone bold-only line acting as a clean section heading (e.g. "**What I have now**")
    const boldHeadingMatch = trimmed.match(/^\*\*([^*\n]{2,64})\*\*:?\s*$/);
    if (boldHeadingMatch) {
      blocks.push({ kind: "heading", level: 3, text: boldHeadingMatch[1]!.trim() });
      i++;
      continue;
    }

    // Horizontal rule (---, ***, ___)
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }

    // GFM Markdown table (header row + |---|---| separator + body rows)
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]!);
      const alignments = parseTableSeparator(lines[i + 1]!)!;
      const colCount = Math.max(headers.length, alignments.length);
      const normHeaders = Array.from({ length: colCount }, (_, c) => headers[c] ?? "");
      const normAligns: TableAlign[] = Array.from(
        { length: colCount },
        (_, c) => alignments[c] ?? "left"
      );
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        if (
          !cur ||
          !cur.includes("|") ||
          cur.startsWith("```") ||
          /^#{1,4}\s+/.test(cur)
        ) {
          break;
        }
        const rawCells = splitTableRow(cur);
        rows.push(Array.from({ length: colCount }, (_, c) => rawCells[c] ?? ""));
        i++;
      }
      blocks.push({ kind: "table", headers: normHeaders, alignments: normAligns, rows });
      continue;
    }

    // Blockquote (> ...)
    if (/^>\s?/.test(trimmed)) {
      const qLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        if (!/^>\s?/.test(cur)) break;
        qLines.push(cur.replace(/^>\s?/, ""));
        i++;
      }
      if (qLines.length > 0) blocks.push({ kind: "blockquote", lines: qLines });
      continue;
    }

    // Unordered list
    if (/^(?:[-*•])\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        const m = cur.match(/^(?:[-*•])\s+(.+)$/);
        if (!m) break;
        items.push(m[1]!.trim());
        i++;
      }
      if (items.length > 0) blocks.push({ kind: "ul", items });
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        const m = cur.match(/^\d+[.)]\s+(.+)$/);
        if (!m) break;
        items.push(m[1]!.trim());
        i++;
      }
      if (items.length > 0) blocks.push({ kind: "ol", items });
      continue;
    }

    // Regular paragraph (accumulate consecutive plain lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!.trim();
      if (
        !cur ||
        cur.startsWith("```") ||
        /^#{1,4}\s+/.test(cur) ||
        /^\*\*[^*\n]{2,64}\*\*:?\s*$/.test(cur) ||
        /^(?:[-*_]\s*){3,}$/.test(cur) ||
        /^>\s?/.test(cur) ||
        /^(?:[-*•])\s+/.test(cur) ||
        /^\d+[.)]\s+/.test(cur) ||
        isTableStart(lines, i)
      ) {
        break;
      }
      paraLines.push(cur);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: "p", text: paraLines.join("\n") });
    } else {
      // Defensive progress guarantee: never stall if a line matches a stop predicate but no block parser.
      blocks.push({ kind: "p", text: trimmed });
      i++;
    }
  }

  return blocks;
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches: `code`, **bold**, *italic*, or [label](https://...)
  const pattern =
    /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*(?!\s)[^*\n]+?(?<!\s)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0]!;
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code key={`c-${keyIdx++}`} className="md-inline-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={`b-${keyIdx++}`} className="md-strong">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(<em key={`i-${keyIdx++}`}>{token.slice(1, -1)}</em>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a
          key={`a-${keyIdx++}`}
          href={match[3]}
          target="_blank"
          rel="noreferrer"
          className="md-link"
        >
          {match[2]}
        </a>
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export const ChatMarkdown = memo(function ChatMarkdown({ content }: { content: string }) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  if (blocks.length === 0) return null;

  return (
    <div className="chat-markdown">
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case "code":
            return (
              <pre key={idx} className="md-code-block">
                <code>{block.text}</code>
              </pre>
            );
          case "heading":
            return (
              <div key={idx} className={`md-heading md-h${Math.min(4, Math.max(1, block.level))}`}>
                {renderInlineMarkdown(block.text)}
              </div>
            );
          case "hr":
            return <hr key={idx} className="md-hr" />;
          case "blockquote":
            return (
              <blockquote key={idx} className="md-blockquote">
                {block.lines.map((ln, j) => (
                  <span key={j}>
                    {j > 0 && <br />}
                    {renderInlineMarkdown(ln)}
                  </span>
                ))}
              </blockquote>
            );
          case "table":
            return (
              <div key={idx} className="md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>
                      {block.headers.map((h, c) => (
                        <th key={c} style={{ textAlign: block.alignments[c] ?? "left" }}>
                          {renderInlineMarkdown(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, c) => (
                          <td key={c} style={{ textAlign: block.alignments[c] ?? "left" }}>
                            {renderInlineMarkdown(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "ul":
            return (
              <ul key={idx} className="md-ul">
                {block.items.map((item, j) => (
                  <li key={j}>{renderInlineMarkdown(item)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={idx} className="md-ol">
                {block.items.map((item, j) => (
                  <li key={j}>{renderInlineMarkdown(item)}</li>
                ))}
              </ol>
            );
          case "p": {
            const lines = block.text.split("\n");
            return (
              <p key={idx} className="md-p">
                {lines.map((ln, j) => (
                  <span key={j}>
                    {j > 0 && <br />}
                    {renderInlineMarkdown(ln)}
                  </span>
                ))}
              </p>
            );
          }
        }
      })}
    </div>
  );
});
