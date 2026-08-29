// Hand-built minimal valid PDFs for extraction tests — deliberately not
// checked-in binary fixtures, per the approved ticket's guidance to prefer
// small synthetic/programmatically-generated PDFs over adding a second PDF-
// generation dependency solely for tests. Each page's text is emitted as a
// single Tj string (Helvetica, a standard font pdfjs-dist can decode without
// an embedded font program or standardFontDataUrl), so pdfjs-dist's
// getTextContent() returns exactly one text item per page whose `str`
// equals the input string verbatim — no line-break/EOL logic to account
// for.

function pdfEscape(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

// Very wide MediaBox so a single long Tj string never runs past the page's
// visible horizontal bounds — pdfjs-dist's getTextContent() clips extracted
// text to what falls within the page's MediaBox, and this fixture builder
// deliberately puts an entire page's text on one line (no multi-line
// wrapping), so a realistic 612pt-wide page would silently truncate long
// fixtures well before this module's own chunking logic ever saw the full
// text. Verified directly against pdfjs-dist 5.4.624.
const MEDIA_BOX_WIDTH = 20000;

// Builds a valid PDF with one page per entry in `pagesText`. An empty
// string produces a page with a zero-length content stream (no text shown
// at all) — used by the no-text-layer test.
export function buildTextPdf(pagesText: string[]): Uint8Array {
  const numPages = pagesText.length;
  const pageObjNums: number[] = [];
  const contentObjNums: number[] = [];
  let nextObjNum = 3;
  for (let i = 0; i < numPages; i++) {
    pageObjNums.push(nextObjNum++);
    contentObjNums.push(nextObjNum++);
  }
  const fontObjNum = nextObjNum++;
  const kids = pageObjNums.map((n) => `${n} 0 R`).join(" ");

  const objStrings: Record<number, string> = {};
  objStrings[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objStrings[2] = `<< /Type /Pages /Kids [${kids}] /Count ${numPages} >>`;

  for (let i = 0; i < numPages; i++) {
    const pageNum = pageObjNums[i];
    const contentNum = contentObjNums[i];
    objStrings[pageNum] =
      `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /MediaBox [0 0 ${MEDIA_BOX_WIDTH} 792] /Contents ${contentNum} 0 R >>`;
    const text = pdfEscape(pagesText[i]);
    const stream = text.length > 0 ? `BT /F1 12 Tf 72 720 Td (${text}) Tj ET` : "";
    objStrings[contentNum] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  }

  objStrings[fontObjNum] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;

  const totalObjNum = fontObjNum;
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = new Array(totalObjNum + 1).fill(0);
  for (let n = 1; n <= totalObjNum; n++) {
    offsets[n] = Buffer.byteLength(pdf, "latin1");
    pdf += `${n} 0 obj\n${objStrings[n]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${totalObjNum + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= totalObjNum; n++) {
    pdf += `${offsets[n].toString().padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${totalObjNum + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  return new Uint8Array(Buffer.from(pdf, "latin1"));
}

// Bytes that are not a valid PDF at all (no %PDF header, no valid object
// structure) — used by the malformed/corrupt-PDF test.
export function buildMalformedPdf(): Uint8Array {
  return new Uint8Array(Buffer.from("this is not a valid PDF file, just plain bytes", "utf-8"));
}
