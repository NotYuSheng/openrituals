import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { MAX_ICS_BYTES } from "@openrituals/shared";

/**
 * Fetches a holiday feed for a lead. The URL comes from a user, so the API must not become a
 * way to reach services on its own network: only https, at most a few redirects, a size and
 * time limit, and every address the name resolves to is checked when the connection is made
 * (not before, so a DNS answer can't change between the check and the connection).
 */

export class FetchIcsError extends Error {}

/** Longest silence on the connection, and longest the whole fetch may take. */
const IDLE_MS = 10_000;
const TOTAL_MS = 20_000;
const MAX_REDIRECTS = 3;

function isPrivateV4(address: string): boolean {
  const [a = 0, b = 0, c = 0] = address.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** The eight 16-bit groups of an IPv6 address, with any dotted IPv4 tail converted. */
function ipv6Groups(address: string): number[] | null {
  let text = address.toLowerCase().split("%")[0] ?? "";
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4?.[1]) {
    const [a = 0, b = 0, c = 0, d = 0] = v4[1].split(".").map(Number);
    text = `${text.slice(0, -v4[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", tail] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array<string>(fill).fill("0"), ...right].map((g) =>
    Number.parseInt(g, 16),
  );
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}

const v4From = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** True for loopback, private, link-local, carrier-grade NAT, multicast and reserved ranges. */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) return isPrivateV4(address);
  if (isIP(address) !== 6) return true;
  const g = ipv6Groups(address);
  if (!g) return true;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  // IPv4 inside IPv6 reaches the IPv4 address: mapped (::ffff:a.b.c.d), translated
  // (::ffff:0:a.b.c.d), compatible (::a.b.c.d, which includes :: and ::1), NAT64 and 6to4.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0) {
    if ((g4 === 0 && g5 === 0xffff) || (g4 === 0xffff && g5 === 0) || (g4 === 0 && g5 === 0)) {
      return isPrivateV4(v4From(g6, g7));
    }
  }
  if (g0 === 0x64 && g1 === 0xff9b) return true; // NAT64: can reach private IPv4
  if (g0 === 0x2002) return isPrivateV4(v4From(g1, g2)); // 6to4
  return (
    (g0 & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (g0 & 0xffc0) === 0xfe80 || // fe80::/10 link local
    (g0 & 0xff00) === 0xff00 // ff00::/8 multicast
  );
}

/**
 * Link-local addresses (169.254.0.0/16 and fe80::/10), where cloud metadata services live, and
 * AWS's IPv6 metadata address: never a real service to call, so refused even where private
 * addresses are allowed (#266).
 */
export function isLinkLocalAddress(address: string): boolean {
  if (isIP(address) === 4) return address.startsWith("169.254.");
  if (isIP(address) !== 6) return false;
  const g = ipv6Groups(address);
  if (!g) return false;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0) {
    if ((g4 === 0 && g5 === 0xffff) || (g4 === 0xffff && g5 === 0) || (g4 === 0 && g5 === 0)) {
      return v4From(g6, g7).startsWith("169.254.");
    }
  }
  if ((g0 & 0xffc0) === 0xfe80) return true;
  return g0 === 0xfd00 && g1 === 0xec2 && !g2 && !g3 && !g4 && !g5 && !g6 && g7 === 0x254;
}

/**
 * dns.lookup that refuses private addresses (unless allowed) and link-local and metadata ones
 * (always), used by the socket as it connects.
 */
export function guardedLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 4);
      const list = addresses as LookupAddress[];
      if (!list.length) {
        return callback(new FetchIcsError(`${hostname} resolves to no addresses`), "", 4);
      }
      if (list.some((a) => isLinkLocalAddress(a.address))) {
        return callback(
          new FetchIcsError(`${hostname} points to a link-local or metadata address`),
          "",
          4,
        );
      }
      if (!allowPrivate && list.some((a) => isPrivateAddress(a.address))) {
        return callback(
          new FetchIcsError(`${hostname} points to a private network address`),
          "",
          4,
        );
      }
      if (options.all) return callback(null, list as unknown as string, 4);
      const first = list[0] as LookupAddress;
      callback(null, first.address, first.family);
    });
  };
}

export interface FetchIcsOptions {
  /** Allow addresses on private networks, for self-hosters with internal calendar servers. */
  allowPrivate?: boolean;
}

export async function fetchIcs(url: string, options: FetchIcsOptions = {}): Promise<string> {
  // One deadline across every redirect, so a server sending a byte at a time can't hold it.
  const deadline = AbortSignal.timeout(TOTAL_MS);
  let current = parseUrl(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "https:") {
      throw new FetchIcsError("Only https:// calendar addresses can be imported");
    }
    // Sockets skip the lookup for IP literals, so check those here.
    const host = current.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !options.allowPrivate && isPrivateAddress(host)) {
      throw new FetchIcsError(`${current.hostname} is a private network address`);
    }
    const res = await get(current, options.allowPrivate ?? false, deadline);
    if (res.redirect) {
      current = parseUrl(res.redirect, current);
      continue;
    }
    return res.body;
  }
  throw new FetchIcsError("The calendar address redirects too many times");
}

function parseUrl(url: string, base?: URL): URL {
  try {
    return new URL(url, base);
  } catch {
    throw new FetchIcsError("The calendar address (or where it redirects) isn't a valid URL");
  }
}

function get(
  url: URL,
  allowPrivate: boolean,
  deadline: AbortSignal,
): Promise<{ redirect?: string; body: string }> {
  return new Promise((resolve, reject) => {
    if (deadline.aborted) {
      reject(new FetchIcsError("The calendar address took too long to answer"));
      return;
    }
    let req: ReturnType<typeof request>;
    try {
      req = request(
        url,
        {
          method: "GET",
          lookup: guardedLookup(allowPrivate),
          headers: { accept: "text/calendar, text/plain;q=0.5", "user-agent": "OpenRituals" },
          timeout: IDLE_MS,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          // Abandoned responses are destroyed, not drained: a server could keep streaming.
          if (status >= 300 && status < 400 && res.headers.location) {
            resolve({ redirect: res.headers.location, body: "" });
            req.destroy();
            return;
          }
          if (status !== 200) {
            reject(new FetchIcsError(`The calendar address returned HTTP ${status}`));
            req.destroy();
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_ICS_BYTES) {
              req.destroy(
                new FetchIcsError(`The calendar is larger than ${MAX_ICS_BYTES / 1_000_000} MB`),
              );
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => resolve({ body: Buffer.concat(chunks).toString("utf8") }));
          res.on("error", (err) => reject(asFetchError(err)));
        },
      );
    } catch (err) {
      // Building the request can throw synchronously, e.g. on bad percent-encoding.
      reject(asFetchError(err as Error));
      return;
    }
    const onAbort = () =>
      req.destroy(new FetchIcsError("The calendar address took too long to answer"));
    deadline.addEventListener("abort", onAbort, { once: true });
    req.on("close", () => deadline.removeEventListener("abort", onAbort));
    req.on("timeout", () =>
      req.destroy(new FetchIcsError("The calendar address took too long to answer")),
    );
    req.on("error", (err) => reject(asFetchError(err)));
    req.end();
  });
}

const asFetchError = (err: Error) =>
  err instanceof FetchIcsError
    ? err
    : new FetchIcsError(`Could not fetch the calendar: ${err.message}`);

export class WebhookError extends Error {}

/**
 * Posts JSON to a chat's incoming webhook, with the same guard as calendar fetches: https
 * only, no private addresses (unless allowed), a time limit, and no redirects followed (a
 * webhook that redirects is misconfigured, and following it would bypass the check).
 */
export function postWebhook(
  url: string,
  body: unknown,
  options: FetchIcsOptions = {},
): Promise<void> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return Promise.reject(new WebhookError("The webhook address isn't a valid URL"));
  }
  if (target.protocol !== "https:") {
    return Promise.reject(new WebhookError("Only https:// webhook addresses can be used"));
  }
  const host = target.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !options.allowPrivate && isPrivateAddress(host)) {
    return Promise.reject(new WebhookError(`${target.hostname} is a private network address`));
  }
  const payload = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    let req: ReturnType<typeof request>;
    try {
      req = request(
        target,
        {
          method: "POST",
          lookup: guardedLookup(options.allowPrivate ?? false),
          headers: {
            "content-type": "application/json",
            "content-length": payload.length,
            "user-agent": "OpenRituals",
          },
          timeout: IDLE_MS,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          res.resume();
          if (status >= 200 && status < 300) resolve();
          else reject(new WebhookError(`The chat webhook answered HTTP ${status}`));
        },
      );
    } catch (err) {
      reject(new WebhookError(`Could not post to the chat: ${(err as Error).message}`));
      return;
    }
    const timer = setTimeout(
      () => req.destroy(new WebhookError("The chat webhook took too long to answer")),
      TOTAL_MS,
    );
    req.on("close", () => clearTimeout(timer));
    req.on("timeout", () =>
      req.destroy(new WebhookError("The chat webhook took too long to answer")),
    );
    req.on("error", (err) =>
      reject(
        err instanceof WebhookError
          ? err
          : new WebhookError(`Could not post to the chat: ${err.message}`),
      ),
    );
    req.end(payload);
  });
}
