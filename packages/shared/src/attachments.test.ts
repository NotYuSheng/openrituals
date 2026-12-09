import { describe, expect, it } from "vitest";
import {
  attachmentIds,
  attachmentKind,
  attachmentMarkdown,
  attachmentType,
  cleanFileName,
  isAttachmentLink,
  isInlineImage,
} from "./attachments.js";

const ID = "0b8f2a4e-1c3d-4e5f-8a9b-0c1d2e3f4a5b";

describe("attachments (#506)", () => {
  it("judges a file by its name, never SVG or HTML", () => {
    expect(attachmentKind("Shot.PNG")).toBe("images");
    expect(attachmentKind("run.log")).toBe("text");
    expect(attachmentKind("plan.xlsx")).toBe("office");
    expect(attachmentKind("x.svg")).toBeNull();
    expect(attachmentKind("x.html")).toBeNull();
    expect(attachmentKind("noext")).toBeNull();
    expect(isInlineImage("a.webp")).toBe(true);
    expect(isInlineImage("a.pdf")).toBe(false);
    expect(attachmentType("a.jpg")).toBe("image/jpeg");
    expect(attachmentType("a.bin")).toBe("application/octet-stream");
  });

  it("cleans names: no paths or control characters, a short stem", () => {
    expect(cleanFileName("../../etc/passwd.txt")).toBe("passwd.txt");
    expect(cleanFileName("C:\\Users\\a\\b<c>.PDF")).toBe("bc.pdf");
    expect(cleanFileName(`${"x".repeat(300)}.png`)).toBe(`${"x".repeat(100)}.png`);
    expect(cleanFileName(".png")).toBe("file.png");
  });

  it("finds the files a text links, each once, and links them as Markdown", () => {
    const md = attachmentMarkdown({ id: ID, name: "a [b].png" });
    expect(md).toBe(`![a b.png](/api/v1/attachments/${ID}/a%20%5Bb%5D.png)`);
    expect(attachmentIds(`${md} and [again](/api/v1/attachments/${ID.toUpperCase()}/x)`)).toEqual([
      ID,
    ]);
    expect(attachmentIds("/api/v1/attachments/not-an-id/x")).toEqual([]);
    expect(isAttachmentLink(`/api/v1/attachments/${ID}/a.png`)).toBe(true);
    expect(isAttachmentLink(`https://rituals.example/api/v1/attachments/${ID}/a.png`)).toBe(true);
    expect(isAttachmentLink("https://example.com/a.png")).toBe(false);
  });
});
