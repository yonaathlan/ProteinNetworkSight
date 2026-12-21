/**
 * Parses CSV/TSV text in a single linear pass using charCodeAt/slice cursors with
 * RFC-4180 quoted-field support, without regex full-file copies, split("\n")
 * arrays, or quadratic indexOf tail scans.
 */
export function parseDelimitedText(
  data: string,
  delimiter: string,
  maxRows = Infinity
): string[][] {
  const rows: string[][] = [];
  const len = data.length;
  if (len === 0) return rows;

  const delimLen = delimiter.length || 1;
  const singleDelimCode = delimLen === 1 ? delimiter.charCodeAt(0) : -1;
  const firstDelimCode = delimiter.charCodeAt(0);
  let pos = 0;

  while (pos < len) {
    const cells: string[] = [];
    let rowHasContent = false;

    while (true) {
      const cellStart = pos;
      let peek = pos;
      while (peek < len) {
        const code = data.charCodeAt(peek);
        if (code > 32 || code === 10 || code === 13) break;
        if (
          singleDelimCode !== -1
            ? code === singleDelimCode
            : code === firstDelimCode && data.startsWith(delimiter, peek)
        ) {
          break;
        }
        peek++;
      }

      if (peek < len && data.charCodeAt(peek) === 34) {
        rowHasContent = true;
        pos = peek + 1;
        let segmentStart = pos;
        let parts: string[] | null = null;
        let cellValue = "";
        let closed = false;

        while (pos < len) {
          if (data.charCodeAt(pos) === 34) {
            if (pos + 1 < len && data.charCodeAt(pos + 1) === 34) {
              if (!parts) parts = [];
              parts.push(data.slice(segmentStart, pos), '"');
              pos += 2;
              segmentStart = pos;
            } else {
              cellValue = parts
                ? parts.join("") + data.slice(segmentStart, pos)
                : data.slice(segmentStart, pos);
              pos++;
              closed = true;
              break;
            }
          } else {
            pos++;
          }
        }

        if (!closed) {
          cellValue = parts
            ? parts.join("") + data.slice(segmentStart, pos)
            : data.slice(segmentStart, pos);
        }

        while (pos < len) {
          const code = data.charCodeAt(pos);
          if (code === 10 || code === 13) break;
          if (
            singleDelimCode !== -1
              ? code === singleDelimCode
              : code === firstDelimCode && data.startsWith(delimiter, pos)
          ) {
            break;
          }
          pos++;
        }
        cells.push(cellValue.trim());
      } else {
        pos = peek;
        while (pos < len) {
          const code = data.charCodeAt(pos);
          if (code === 10 || code === 13) break;
          if (
            singleDelimCode !== -1
              ? code === singleDelimCode
              : code === firstDelimCode && data.startsWith(delimiter, pos)
          ) {
            break;
          }
          if (code > 32) rowHasContent = true;
          pos++;
        }
        cells.push(data.slice(cellStart, pos).trim());
      }

      if (pos < len) {
        const code = data.charCodeAt(pos);
        if (
          singleDelimCode !== -1
            ? code === singleDelimCode
            : code === firstDelimCode && data.startsWith(delimiter, pos)
        ) {
          pos += delimLen;
          continue;
        }
        if (code === 13 && pos + 1 < len && data.charCodeAt(pos + 1) === 10) {
          pos += 2;
        } else if (code === 10 || code === 13) {
          pos += 1;
        }
      }
      break;
    }

    if (rowHasContent) {
      rows.push(cells);
      if (rows.length >= maxRows) {
        break;
      }
    }
  }

  return rows;
}

function hasNonEmptyCell(row: any[]): boolean {
  for (let j = 0; j < row.length; j++) {
    const cell = row[j];
    if (cell === undefined || cell === null) continue;
    if (typeof cell === "string") {
      if (cell.trim() !== "") return true;
    } else {
      return true;
    }
  }
  return false;
}

/**
 * Extracts trimmed headers from row 0 without Array.shift() and filters out
 * completely empty rows in a single pass.
 */
export function filterEmptyRows(data: any[][]): {
  headers: string[];
  rows: any[][];
} {
  if (!data || data.length === 0 || !Array.isArray(data[0])) {
    return { headers: [], rows: [] };
  }

  const rawHeaders = data[0];
  const headers: string[] = new Array(rawHeaders.length);
  for (let i = 0; i < rawHeaders.length; i++) {
    const h = rawHeaders[i];
    headers[i] = h === undefined || h === null ? "" : String(h).trim();
  }

  const rows: any[][] = [];
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (Array.isArray(row) && hasNonEmptyCell(row)) {
      rows.push(row);
    }
  }

  return { headers, rows };
}

/**
 * Validates and deduplicates rows using the selected ID column index.
 * Drops rows with missing/blank IDs and keeps the first occurrence of each ID.
 */
export function deduplicateByIdColumn(
  rows: any[][],
  idIndex: number
): { validRows: any[][]; numInvalid: number; numDuplicates: number } {
  const validRows: any[][] = [];
  const seen = new Set<string>();
  let numInvalid = 0;
  let numDuplicates = 0;

  if (idIndex < 0) {
    return { validRows, numInvalid: rows.length, numDuplicates: 0 };
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row)) {
      numInvalid++;
      continue;
    }
    const idCell = row[idIndex];
    if (idCell === undefined || idCell === null) {
      numInvalid++;
      continue;
    }
    const key = String(idCell).trim();
    if (key === "") {
      numInvalid++;
      continue;
    }
    if (seen.has(key)) {
      numDuplicates++;
      continue;
    }
    seen.add(key);
    validRows.push(row);
  }

  return { validRows, numInvalid, numDuplicates };
}
