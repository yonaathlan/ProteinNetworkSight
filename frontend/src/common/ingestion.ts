/**
 * Parses CSV/TSV text in a single linear pass using charCodeAt/slice cursors without
 * regex full-file copies, split("\n") arrays, or quadratic indexOf tail scans.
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
  let pos = 0;

  while (pos < len) {
    let lineEnd = pos;
    let hasContent = false;
    while (lineEnd < len) {
      const code = data.charCodeAt(lineEnd);
      if (code === 10 || code === 13) break;
      if (code > 32) hasContent = true;
      lineEnd++;
    }

    let nextPos = lineEnd;
    if (lineEnd < len) {
      if (
        data.charCodeAt(lineEnd) === 13 &&
        lineEnd + 1 < len &&
        data.charCodeAt(lineEnd + 1) === 10
      ) {
        nextPos = lineEnd + 2;
      } else {
        nextPos = lineEnd + 1;
      }
    }

    if (hasContent) {
      const cells: string[] = [];
      let cellStart = pos;
      if (singleDelimCode !== -1) {
        for (let j = pos; j < lineEnd; j++) {
          if (data.charCodeAt(j) === singleDelimCode) {
            cells.push(data.slice(cellStart, j).trim());
            cellStart = j + 1;
          }
        }
        cells.push(data.slice(cellStart, lineEnd).trim());
      } else {
        const line = data.slice(pos, lineEnd);
        let localStart = 0;
        while (true) {
          const delimIdx = line.indexOf(delimiter, localStart);
          if (delimIdx === -1) {
            cells.push(line.slice(localStart).trim());
            break;
          }
          cells.push(line.slice(localStart, delimIdx).trim());
          localStart = delimIdx + delimLen;
        }
      }
      rows.push(cells);
      if (rows.length >= maxRows) {
        break;
      }
    }

    pos = nextPos;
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
