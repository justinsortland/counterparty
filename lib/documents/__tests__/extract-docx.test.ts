import { describe, it, expect } from "vitest";
import {
  buildDocx,
  buildStructuredDocx,
  buildEmptyDocx,
  buildMalformedDocx,
  DOCX_FIXTURE_PARAGRAPHS,
} from "./docx-fixtures";
import { extractDocx, DocxExtractionError, DOCX_PLACEHOLDER_PAGE_NUMBER } from "../extract-docx";
import { chunkPageText, normalizePageText } from "../extract-pdf";

describe("extractDocx — real mammoth parser against synthetic fixtures", () => {
  it("extracts body text as a single logical section with a fixed, non-real placeholder page number", async () => {
    const bytes = buildDocx(DOCX_FIXTURE_PARAGRAPHS);

    const result = await extractDocx(bytes);

    expect(result.pages).toHaveLength(1);
    expect(result.pages[0].pageNumber).toBe(DOCX_PLACEHOLDER_PAGE_NUMBER);
    expect(result.pages[0].pageNumber).toBe(1);
  });

  it("recovers each fixture paragraph's text, in order", async () => {
    const bytes = buildDocx(DOCX_FIXTURE_PARAGRAPHS);

    const result = await extractDocx(bytes);
    const joined = result.pages[0].chunks.map((c) => c.text).join(" ");

    for (const paragraph of DOCX_FIXTURE_PARAGRAPHS) {
      expect(joined).toContain(paragraph);
    }
    // Order preserved: each paragraph appears after the previous one.
    const indexes = DOCX_FIXTURE_PARAGRAPHS.map((p) => joined.indexOf(p));
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
  });

  it("is deterministic — repeated extraction of the same input produces identical structure", async () => {
    const first = await extractDocx(buildDocx(DOCX_FIXTURE_PARAGRAPHS));
    const second = await extractDocx(buildDocx(DOCX_FIXTURE_PARAGRAPHS));

    expect(second).toEqual(first);
  });

  it("produces 0-based, stably-indexed chunks matching extract-pdf.ts's chunkPageText() output for the same normalized text", async () => {
    const bytes = buildDocx(DOCX_FIXTURE_PARAGRAPHS);

    const result = await extractDocx(bytes);

    result.pages[0].chunks.forEach((chunk, i) => expect(chunk.index).toBe(i));

    // Reuse proof: chunking the extracted text's own normalized form through
    // extract-pdf.ts's exported chunkPageText() directly reproduces the same
    // chunk boundaries extractDocx() itself computed — i.e. extractDocx()
    // is not reimplementing chunking, it is calling the same function.
    const rejoined = result.pages[0].chunks.map((c) => c.text).join(" ");
    expect(chunkPageText(normalizePageText(rejoined))).toEqual(result.pages[0].chunks);
  });

  it("extracts heading, paragraph, list-item, and table cell text from a structurally varied document without collapsing content", async () => {
    const bytes = buildStructuredDocx({
      heading: "Scope of Work",
      paragraphs: ["This is a narrative paragraph describing the electrical service upgrade."],
      listItems: ["Item one", "Item two", "Item three"],
      table: [
        ["Header A", "Header B"],
        ["Row1ColA", "Row1ColB"],
      ],
    });

    const result = await extractDocx(bytes);
    const joined = result.pages[0].chunks.map((c) => c.text).join(" ");

    for (const expected of [
      "Scope of Work",
      "This is a narrative paragraph describing the electrical service upgrade.",
      "Item one",
      "Item two",
      "Item three",
      "Header A",
      "Header B",
      "Row1ColA",
      "Row1ColB",
    ]) {
      expect(joined).toContain(expected);
    }
  });

  it("splits a sufficiently long document into multiple chunks, reproducing the original text", async () => {
    const longText = Array.from({ length: 60 }, (_, i) => `paragraph-word-${i}`).join(" ");
    expect(longText.length).toBeGreaterThan(800);
    const bytes = buildDocx([longText]);

    const result = await extractDocx(bytes);

    expect(result.pages[0].chunks.length).toBeGreaterThan(1);
    const rejoined = result.pages[0].chunks.map((c) => c.text).join(" ");
    expect(rejoined).toBe(longText);
  });

  it("rejects with DocxExtractionError(NO_EXTRACTABLE_TEXT) for a structurally valid but essentially blank document", async () => {
    await expect(extractDocx(buildEmptyDocx())).rejects.toBeInstanceOf(DocxExtractionError);
    await expect(extractDocx(buildEmptyDocx())).rejects.toMatchObject({
      category: "NO_EXTRACTABLE_TEXT",
    });
  });

  it("rejects with DocxExtractionError(PARSE_FAILED) for a malformed/corrupt DOCX, without crashing", async () => {
    await expect(extractDocx(buildMalformedDocx())).rejects.toBeInstanceOf(DocxExtractionError);
    await expect(extractDocx(buildMalformedDocx())).rejects.toMatchObject({ category: "PARSE_FAILED" });
  });

  it("never lets a raw error/message escape — only the bounded category is observable", async () => {
    try {
      await extractDocx(buildMalformedDocx());
      expect.unreachable("extractDocx should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(DocxExtractionError);
      expect((error as DocxExtractionError).category).toBe("PARSE_FAILED");
      expect((error as DocxExtractionError).message).toBe("DOCX extraction unavailable: PARSE_FAILED");
    }
  });
});
