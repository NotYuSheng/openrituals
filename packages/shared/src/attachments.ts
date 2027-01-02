import { z } from "zod";

/**
 * File attachments (#506) on standup updates, replies and the team conversation. A file is
 * uploaded to the team, then linked from the item's Markdown text:
 * `![name](/api/v1/attachments/<id>/<name>)` for an image, `[name](…)` for anything else.
 * While an item links it, it's attached; an upload no item links is removed after a day.
 */

/** The kinds of file a team can allow, each with what it covers. */
export const ATTACHMENT_KINDS = ["images", "pdf", "text", "data", "office", "archives"] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

export const ATTACHMENT_KIND_NAMES: Record<AttachmentKind, string> = {
  images: "Images (PNG, JPEG, GIF, WebP)",
  pdf: "PDF",
  text: "Text and logs (.txt, .log, .md)",
  data: "CSV and JSON",
  office: "Office and OpenDocument files",
  archives: "ZIP archives",
};

/** File name endings each kind takes; the type is judged by the name, never the browser's say. */
const EXTENSIONS: Record<AttachmentKind, readonly string[]> = {
  images: ["png", "jpg", "jpeg", "gif", "webp"],
  pdf: ["pdf"],
  text: ["txt", "log", "md"],
  data: ["csv", "json"],
  office: ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp"],
  archives: ["zip"],
};

/** The content type a file is served with, by its ending. */
const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  zip: "application/zip",
};

const extensionOf = (name: string) => {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name.trim());
  return m?.[1]?.toLowerCase() ?? "";
};

/** A file's kind by its name, or null when no kind takes it. */
export function attachmentKind(name: string): AttachmentKind | null {
  const ext = extensionOf(name);
  return ATTACHMENT_KINDS.find((k) => EXTENSIONS[k].includes(ext)) ?? null;
}

/** The content type a file is kept and served with, by its name. */
export function attachmentType(name: string): string {
  return TYPES[extensionOf(name)] ?? "application/octet-stream";
}

/** Whether a file shows inline: images only, never SVG or HTML. */
export const isInlineImage = (name: string) => attachmentKind(name) === "images";

/** The file endings the allowed kinds take, for a file picker's accept. */
export const acceptFor = (kinds: readonly AttachmentKind[]) =>
  kinds.flatMap((k) => EXTENSIONS[k].map((e) => `.${e}`)).join(",");

/** A file name made safe to keep and show: no paths, no control characters, not too long. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f"<>|*?:]/g, "").trim();
  const ext = extensionOf(clean);
  // By code point (#515 review): an emoji's halves are never split.
  const stem = Array.from(clean.slice(0, clean.length - (ext ? ext.length + 1 : 0)))
    .slice(0, 100)
    .join("");
  return `${stem || "file"}${ext ? `.${ext}` : ""}`;
}

/**
 * A name encoded for a URL path or an RFC 5987 filename*: encodeURIComponent leaves ( ) ' * and
 * ! as they are, and a ( or ) would end a Markdown link early (#515 review).
 */
export const encodeName = (name: string) =>
  encodeURIComponent(name).replace(
    /[()'*!]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** Where a file is served from, relative to the app. */
export const attachmentPath = (id: string, name: string) =>
  `/api/v1/attachments/${id}/${encodeName(name)}`;

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// Only the app's own, relative links (#515 review): never one on another site.
const LINK = new RegExp(`(?<=^|[\\s(<"'])/api/v1/attachments/(${ID})(?=[/)\\s"']|$)`, "gi");

/** The attachment IDs a text links, each once, in order. */
export function attachmentIds(text: string): string[] {
  return [...new Set([...text.matchAll(LINK)].map((m) => (m[1] as string).toLowerCase()))];
}

/** Whether a link is one of the app's attachments. */
export const isAttachmentLink = (href: string) =>
  new RegExp(`^/api/v1/attachments/${ID}/`, "i").test(href);

/** The name of an attached Markdown file by its link, to show in the app; null for any other. */
export function markdownFileName(href: string): string | null {
  if (!isAttachmentLink(href)) return null;
  const last = href.split(/[?#]/)[0]?.split("/")[5] ?? "";
  try {
    const name = decodeURIComponent(last);
    return extensionOf(name) === "md" ? name : null;
  } catch {
    return null;
  }
}

/**
 * A text as it's copied out of OpenRituals (a chat post, a GitLab comment, #515 review): a link
 * to an attached file works only in the app, for the team, so it becomes the file's name.
 */
export const withoutAttachmentLinks = (text: string) =>
  text.replace(
    new RegExp(`!?\\[([^\\]]*)\\]\\(/api/v1/attachments/${ID}/[^)\\s]*\\)`, "gi"),
    (_m, name: string) => `${name || "a file"} (attached in OpenRituals)`,
  );

/** The Markdown that links an uploaded file. */
export const attachmentMarkdown = (a: { id: string; name: string; size?: number }) => {
  const name = a.name.replace(/[[\]]/g, "");
  // An image shows as itself; any other file by its name and size, to download.
  return isInlineImage(a.name)
    ? `![${name}](${attachmentPath(a.id, a.name)})`
    : `[${name}${a.size === undefined ? "" : ` (${sizeText(a.size)})`}](${attachmentPath(a.id, a.name)})`;
};

/** "2.4 MB" */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

const attachmentField = {
  enabled: z.boolean().meta({ description: "People can attach files (when storage is set)" }),
  maxFileMb: z
    .number()
    .int()
    .min(1)
    .max(100)
    .meta({ description: "Largest file, in MB; never more than the instance allows" }),
  maxPerItem: z
    .number()
    .int()
    .min(1)
    .max(20)
    .meta({ description: "Files per update, reply or message" }),
  personMb: z.number().int().min(1).max(100_000).meta({ description: "Space per person, in MB" }),
  teamMb: z.number().int().min(1).max(1_000_000).meta({ description: "Space for the team, in MB" }),
  keepDays: z
    .number()
    .int()
    .min(0)
    .max(3650)
    .meta({ description: "Days files are kept, from upload; 0 keeps them" }),
  kinds: z
    .array(z.enum(ATTACHMENT_KINDS))
    .max(ATTACHMENT_KINDS.length)
    .meta({ description: "The kinds of file allowed" }),
};

export { attachmentField };

export const AttachmentSettingsSchema = z
  .object({
    enabled: attachmentField.enabled.default(true),
    maxFileMb: attachmentField.maxFileMb.default(10),
    maxPerItem: attachmentField.maxPerItem.default(5),
    personMb: attachmentField.personMb.default(200),
    teamMb: attachmentField.teamMb.default(2048),
    keepDays: attachmentField.keepDays.default(180),
    kinds: attachmentField.kinds.default([...ATTACHMENT_KINDS]),
  })
  .meta({ id: "AttachmentSettings" });
export type AttachmentSettings = z.infer<typeof AttachmentSettingsSchema>;

export const AttachmentSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    size: z.number().int().meta({ description: "Bytes" }),
    url: z.string().meta({ description: "Where it's served, relative to the app" }),
    markdown: z.string().meta({ description: "The Markdown that links it, to put in a text" }),
    uploaderId: z.number().int(),
    createdAt: z.iso.datetime({ offset: true }),
    attached: z.boolean().meta({ description: "An update, reply or message links it" }),
    expiresAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .meta({ id: "Attachment" });
export type Attachment = z.infer<typeof AttachmentSchema>;

export const AttachmentStatusSchema = z
  .object({
    available: z.boolean().meta({ description: "Storage is set and the team allows files" }),
    storage: z.boolean().meta({ description: "The instance has storage set" }),
    limits: AttachmentSettingsSchema.meta({
      description: "The team's limits, the largest file capped by the instance's",
    }),
    instanceMaxFileMb: z.number().int(),
    used: z.object({
      mine: z.number().int().meta({ description: "Bytes your files take in this team" }),
      team: z.number().int().meta({ description: "Bytes the team's files take" }),
    }),
    files: z.array(AttachmentSchema).meta({ description: "Your files in this team, newest first" }),
  })
  .meta({ id: "AttachmentStatus" });
export type AttachmentStatus = z.infer<typeof AttachmentStatusSchema>;

export const AttachmentUsageSchema = z
  .object({
    people: z.array(
      z.object({
        gitlabUserId: z.number().int(),
        name: z.string().nullable().meta({ description: "Null for someone no longer in the team" }),
        bytes: z.number().int(),
        files: z.number().int(),
      }),
    ),
    team: z.number().int(),
  })
  .meta({ id: "AttachmentUsage" });
export type AttachmentUsage = z.infer<typeof AttachmentUsageSchema>;
