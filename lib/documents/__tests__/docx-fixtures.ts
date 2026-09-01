// Hand-built minimal valid DOCX (OOXML/zip) fixtures for extraction tests —
// deliberately not checked-in binary fixtures and deliberately built with no
// new dependency solely for tests (mirrors pdf-fixtures.ts's/ocr-
// fixtures.ts's own "hand-built fixture" philosophy). A DOCX file is a ZIP
// (OPC package) containing WordprocessingML XML parts; mammoth only strictly
// requires `word/document.xml` to exist (every other part — content types,
// styles, numbering, package relationships — has a documented, verified
// graceful default when absent, per node_modules/mammoth/lib/docx/
// docx-reader.js), so these fixtures build the smallest valid package that
// satisfies that one requirement.
//
// The ZIP itself is hand-assembled using only Node's built-in `zlib.crc32`
// (no compression — every entry is STORED, uncompressed) and Buffer APIs —
// no zip-writing library dependency. jszip (mammoth's own zip reader,
// already an installed transitive dependency) can read STORED entries same
// as compressed ones, so this keeps parsing behavior identical to a
// real-world DOCX for the purposes of these tests.
import zlib from "node:zlib";

function xmlEscape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

type ZipEntry = { name: string; content: Buffer };

// A fixed, valid (non-zero) DOS date/time — Jan 1, 2024 — arbitrary; content
// doesn't depend on it, but some zip readers are stricter than others about
// an all-zero DOS date, so this avoids relying on that leniency.
const DOS_TIME = 0;
const DOS_DATE = ((2024 - 1980) << 9) | (1 << 5) | 1;

// Builds a minimal, valid ZIP (all entries STORED/uncompressed) from
// `entries`, sufficient for jszip (mammoth's zip reader) to open. Standard
// local-file-header + central-directory + end-of-central-directory
// structure, written by hand.
function buildZip(entries: ZipEntry[]): Uint8Array {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf-8");
    const crc = zlib.crc32(entry.content) >>> 0;
    const size = entry.content.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract
    localHeader.writeUInt16LE(0, 6); // general purpose flag
    localHeader.writeUInt16LE(0, 8); // compression method: stored
    localHeader.writeUInt16LE(DOS_TIME, 10);
    localHeader.writeUInt16LE(DOS_DATE, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18); // compressed size == size (stored)
    localHeader.writeUInt32LE(size, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localChunks.push(localHeader, nameBytes, entry.content);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central directory signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed to extract
    centralHeader.writeUInt16LE(0, 8); // general purpose flag
    centralHeader.writeUInt16LE(0, 10); // compression method: stored
    centralHeader.writeUInt16LE(DOS_TIME, 12);
    centralHeader.writeUInt16LE(DOS_DATE, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attributes
    centralHeader.writeUInt32LE(0, 38); // external file attributes
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralChunks.push(centralHeader, nameBytes);

    offset += localHeader.length + nameBytes.length + entry.content.length;
  }

  const localSection = Buffer.concat(localChunks);
  const centralSection = Buffer.concat(centralChunks);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // end of central directory signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central directory
  eocd.writeUInt16LE(entries.length, 8); // entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralSection.length, 12); // size of central directory
  eocd.writeUInt32LE(localSection.length, 16); // offset of central directory
  eocd.writeUInt16LE(0, 20); // comment length

  return new Uint8Array(Buffer.concat([localSection, centralSection, eocd]));
}

const DOCUMENT_XML_NAMESPACE =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function paragraphXml(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
}

function tableXml(rows: string[][]): string {
  const rowsXml = rows
    .map(
      (row) =>
        `<w:tr>${row
          .map((cell) => `<w:tc>${paragraphXml(cell)}</w:tc>`)
          .join("")}</w:tr>`
    )
    .join("");
  return `<w:tbl>${rowsXml}</w:tbl>`;
}

function documentXml(bodyXml: string): Buffer {
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document ${DOCUMENT_XML_NAMESPACE}><w:body>${bodyXml}</w:body></w:document>`,
    "utf-8"
  );
}

// Builds a minimal valid DOCX whose body is one paragraph per entry in
// `paragraphs`. Used for the plain multi-paragraph-text fixture.
export function buildDocx(paragraphs: string[]): Uint8Array {
  const body = paragraphs.map(paragraphXml).join("");
  return buildZip([{ name: "word/document.xml", content: documentXml(body) }]);
}

// Builds a minimal valid DOCX with a mix of ordinary paragraphs, list-item
// paragraphs (numbering itself is not exercised — extractRawText() does not
// render numbering markers; these are plain paragraphs standing in for
// "list-like" structure, matching what mammoth's raw-text output actually
// produces for a list), and a table — proving extraction doesn't collapse
// unpredictably across genuinely different structural element types in one
// document.
export function buildStructuredDocx(options: {
  heading: string;
  paragraphs: string[];
  listItems: string[];
  table: string[][];
}): Uint8Array {
  const body =
    paragraphXml(options.heading) +
    options.paragraphs.map(paragraphXml).join("") +
    options.listItems.map(paragraphXml).join("") +
    tableXml(options.table);
  return buildZip([{ name: "word/document.xml", content: documentXml(body) }]);
}

// A structurally valid DOCX whose body contains no text at all (a single
// empty paragraph, no runs) — used by the no-extractable-text test.
export function buildEmptyDocx(): Uint8Array {
  return buildZip([{ name: "word/document.xml", content: documentXml("<w:p/>") }]);
}

// Bytes that are not a valid zip/DOCX at all — used by the malformed/
// corrupt-DOCX test. Mirrors pdf-fixtures.ts's buildMalformedPdf().
export function buildMalformedDocx(): Uint8Array {
  return new Uint8Array(Buffer.from("this is not a valid DOCX file, just plain bytes", "utf-8"));
}

// Fixture text used across DOCX tests. Simple, non-sensitive, not a real
// permit document — matches the non-sensitive-fixture-text convention from
// ocr-fixtures.ts's OCR_FIXTURE_LINES.
export const DOCX_FIXTURE_PARAGRAPHS = [
  "Permit DOCX Test",
  "Electrical service narrative",
  "Replace existing panel",
];
