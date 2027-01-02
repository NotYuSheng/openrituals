import { describe, expect, it } from "vitest";
import {
  attachmentIds,
  attachmentKind,
  attachmentMarkdown,
  attachmentType,
  cleanFileName,
  isAttachmentLink,
  isInlineImage,
  markdownFileName,
  withoutAttachmentLinks,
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

  it("names attached files in text copied out of the app, and encodes awkward names", () => {
    const md = attachmentMarkdown({ id: ID, name: "notes(1.txt" });
    expect(md).toBe(`[notes(1.txt](/api/v1/attachments/${ID}/notes%281.txt)`);
    expect(attachmentMarkdown({ id: ID, name: "run.log", size: 2048 })).toBe(
      `[run.log (2 KB)](/api/v1/attachments/${ID}/run.log)`,
    );
    expect(
      withoutAttachmentLinks(`See ${md} and ![shot.png](/api/v1/attachments/${ID}/shot.png)`),
    ).toBe("See notes(1.txt (attached in OpenRituals) and shot.png (attached in OpenRituals)");
    expect(withoutAttachmentLinks("[x](https://example.com/a)")).toBe("[x](https://example.com/a)");
  });

  it("finds the files a text links, each once, and links them as Markdown", () => {
    const md = attachmentMarkdown({ id: ID, name: "a [b].png" });
    expect(md).toBe(`![a b.png](/api/v1/attachments/${ID}/a%20%5Bb%5D.png)`);
    expect(attachmentIds(`${md} and [again](/api/v1/attachments/${ID.toUpperCase()}/x)`)).toEqual([
      ID,
    ]);
    expect(attachmentIds("/api/v1/attachments/not-an-id/x")).toEqual([]);
    expect(isAttachmentLink(`/api/v1/attachments/${ID}/a.png`)).toBe(true);
    // Only the app's own (relative) links: another site's never loads as a picture.
    expect(isAttachmentLink(`https://tracker.example/api/v1/attachments/${ID}/a.png`)).toBe(false);
    expect(isAttachmentLink("https://example.com/a.png")).toBe(false);
  });
});

describe("markdownFileName", () => {
  const at = "/api/v1/attachments/11111111-2222-4333-8444-555555555555/";
  it("names an attached .md file, and nothing else", () => {
    expect(markdownFileName(`${at}my%20plan.MD`)).toBe("my plan.MD");
    expect(markdownFileName(`${at}plan.pdf`)).toBeNull();
    expect(markdownFileName(`${at}bad%ZZ.md`)).toBeNull();
    expect(markdownFileName("https://example.com/plan.md")).toBeNull();
  });
});
