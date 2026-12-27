function readTableCells(line: string): string[] | null {
  if (/^(?: {4}|\t)/.test(line) || !line.includes("|")) return null;
  const row = line.trim();
  const cells = [""];
  for (const [token] of row.matchAll(/\\.|[^\\|]+|[\\|]/gu)) {
    if (token === "|") {
      cells.push("");
    } else {
      const last = cells.length - 1;
      cells[last] += token === "\\|" ? "|" : token;
    }
  }
  if (cells.length === 1) return null;
  if (row.startsWith("|")) cells.shift();
  if (cells.at(-1) === "") cells.pop();
  return cells.length ? cells.map((cell) => cell.trim()) : null;
}

function formatMarkdownTables(value: string, unwrapFencedTables = true): string {
  if (!value.includes("|")) return value;
  const lines = value.split("\n");
  const formatted: string[] = [];
  let fence:
    | { marker: string; info: string; sourceIndex: number; outputIndex: number }
    | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.trimEnd());
    if (fence) {
      if (
        marker?.[1]?.[0] === fence.marker[0] &&
        marker[1].length >= fence.marker.length &&
        !marker[2]?.trim()
      ) {
        const { info, sourceIndex, outputIndex } = fence;
        fence = undefined;
        if (
          unwrapFencedTables &&
          /^(?:markdown|md|text|txt|plaintext)?$/i.test(info)
        ) {
          const contents = lines.slice(sourceIndex + 1, index).join("\n");
          const body = formatMarkdownTables(contents, false);
          if (body !== contents) {
            formatted.length = outputIndex;
            formatted.push(body);
            continue;
          }
        }
      }
      formatted.push(line);
      continue;
    }
    if (marker) {
      fence = {
        marker: marker[1]!,
        info: marker[2]!.trim(),
        sourceIndex: index,
        outputIndex: formatted.length,
      };
      formatted.push(line);
      continue;
    }

    const headers = readTableCells(line);
    const separator = headers && readTableCells(lines[index + 1] ?? "");
    if (
      !headers ||
      !separator ||
      separator.length !== headers.length ||
      !separator.every((cell) => /^:?-+:?$/.test(cell))
    ) {
      formatted.push(line);
      continue;
    }

    let rowIndex = index + 2;
    for (; rowIndex < lines.length; rowIndex++) {
      const rowLine = lines[rowIndex]!;
      const row = readTableCells(rowLine);
      if (!row || row.length > headers.length || !row.some(Boolean)) break;
      const fields = row.flatMap((cell, column) =>
        cell
          ? [column > 0 && headers[column] ? `${headers[column]} ${cell}` : cell]
          : [],
      );
      formatted.push(
        `- ${fields.join(" · ")}${rowLine.endsWith("\r") ? "\r" : ""}`,
      );
    }
    if (rowIndex > index + 2) index = rowIndex - 1;
    else formatted.push(line);
  }
  return formatted.join("\n");
}

/** Plain text only. Unbalanced markers and non-HTTPS links remain literal. */
export function normalizeCommerceReplyText(value: string): string {
  const linked = formatMarkdownTables(value).replace(
    /\[([^\]\r\n]+)\]\((https:\/\/[^\s)]+)\)/g,
    (original, label: string, raw: string) => {
      try {
        const url = new URL(raw);
        return url.protocol === "https:" && !url.username && !url.password
          ? `${label}: ${raw}`
          : original;
      } catch {
        return original;
      }
    },
  );
  const strip = (text: string, pattern: RegExp) =>
    text.replace(
      pattern,
      (original: string, inner: string, offset: number, source: string) =>
        /https?:\/\/[^\s]*$/.test(source.slice(0, offset)) ? original : inner,
    );
  return strip(strip(linked, /\*\*([^*]+)\*\*/g), /~~([^~]+)~~/g);
}
