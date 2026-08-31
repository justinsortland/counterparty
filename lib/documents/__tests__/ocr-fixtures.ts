// Synthetic scanned-PDF fixture for OCR extraction tests. Genuinely has no
// PDF text layer — unlike pdf-fixtures.ts's buildTextPdf() (which emits real
// Tj text operators), this renders fixture text to a bitmap with
// @napi-rs/canvas and embeds it as a raw, uncompressed DeviceGray Image
// XObject. The page's content stream contains only a `Do` operator (no Tj/TJ
// anywhere), so pdfjs-dist's getTextContent() returns zero text — verified
// directly by extract-pdf.test.ts's regression test against this same
// builder.
//
// Fonts: a minimal Linux container ships no system fonts, so relying on a
// system/default font would make this fixture non-portable. Instead this
// registers the Liberation Sans TTF that pdfjs-dist itself already vendors
// (node_modules/pdfjs-dist/standard_fonts) for its own standard-font
// fallback — no new dependency, and the exact same file ships on every
// platform npm installs pdfjs-dist on.
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const LIBERATION_SANS_FAMILY = "Counterparty Test Liberation Sans";
let fontRegistered = false;

function ensureFontRegistered(): void {
  if (fontRegistered) return;
  const fontPath = path.join(
    path.dirname(require.resolve("pdfjs-dist/package.json")),
    "standard_fonts",
    "LiberationSans-Regular.ttf"
  );
  GlobalFonts.registerFromPath(fontPath, LIBERATION_SANS_FAMILY);
  fontRegistered = true;
}

// Renders `lines` as separate, evenly spaced rows of black text on a white
// background and returns raw single-byte-per-pixel grayscale samples
// (no alpha, no compression) plus the pixel dimensions.
function renderLinesToGrayscale(
  lines: string[],
  width: number,
  lineHeight: number
): { width: number; height: number; gray: Buffer } {
  ensureFontRegistered();
  const height = lineHeight * lines.length + lineHeight;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "black";
  ctx.font = `36px '${LIBERATION_SANS_FAMILY}'`;
  ctx.textBaseline = "top";
  lines.forEach((line, i) => {
    ctx.fillText(line, 20, lineHeight * i + 20);
  });

  const rgba = ctx.getImageData(0, 0, width, height).data;
  const gray = Buffer.alloc(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return { width, height, gray };
}

// Builds a valid, minimal one-page-per-entry PDF whose only content is a
// full-bleed DeviceGray Image XObject per page (no text operators at all).
// Mirrors pdf-fixtures.ts's buildTextPdf() structure/object-numbering
// approach, adapted for raw binary image streams instead of Tj text streams.
export function buildScannedPdf(pagesLines: string[][]): Uint8Array {
  const rendered = pagesLines.map((lines) => renderLinesToGrayscale(lines, 900, 70));

  const numPages = rendered.length;
  const pageObjNums: number[] = [];
  const imageObjNums: number[] = [];
  const contentObjNums: number[] = [];
  let nextObjNum = 3;
  for (let i = 0; i < numPages; i++) {
    pageObjNums.push(nextObjNum++);
    imageObjNums.push(nextObjNum++);
    contentObjNums.push(nextObjNum++);
  }
  const kids = pageObjNums.map((n) => `${n} 0 R`).join(" ");

  const objStrings: Record<number, string> = {};
  objStrings[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objStrings[2] = `<< /Type /Pages /Kids [${kids}] /Count ${numPages} >>`;

  for (let i = 0; i < numPages; i++) {
    const pageNum = pageObjNums[i];
    const imageNum = imageObjNums[i];
    const contentNum = contentObjNums[i];
    const { width, height, gray } = rendered[i];

    objStrings[pageNum] =
      `<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im0 ${imageNum} 0 R >> >> /MediaBox [0 0 ${width} ${height}] /Contents ${contentNum} 0 R >>`;

    const imgStreamStr = gray.toString("latin1");
    objStrings[imageNum] =
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${gray.length} >>\nstream\n${imgStreamStr}\nendstream`;

    const contentStr = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;
    objStrings[contentNum] = `<< /Length ${contentStr.length} >>\nstream\n${contentStr}\nendstream`;
  }

  const totalObjNum = contentObjNums[contentObjNums.length - 1];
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

// Fixture text used across OCR tests. Simple, non-sensitive, not a real
// permit document.
export const OCR_FIXTURE_LINES = ["Permit OCR Test", "Electrical panel replacement", "Page one"];
