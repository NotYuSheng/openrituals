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

const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

/** True for loopback, private, link-local, carrier-grade NAT, multicast and reserved ranges. */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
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
  if (isIP(address) === 6) {
    const lower = address.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped?.[1]) return isPrivateAddress(mapped[1]);
    if (lower === "::" || lower === "::1") return true;
    const first = Number.parseInt(lower.split(":")[0] || "0", 16);
    return (
      (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
      (first & 0xffc0) === 0xfe80 || // fe80::/10 link local
      (first & 0xff00) === 0xff00 || // ff00::/8 multicast
      lower.startsWith("64:ff9b:") // NAT64 can reach IPv4 private ranges
    );
  }
  return true;
}

/** dns.lookup that refuses private addresses, used by the socket as it connects. */
export function guardedLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 4);
      const list = addresses as LookupAddress[];
      const bad = list.find((a) => !allowPrivate && isPrivateAddress(a.address));
      if (bad || !list.length) {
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
  let current = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "https:") {
      throw new FetchIcsError("Only https:// calendar addresses can be imported");
    }
    // Sockets skip the lookup for IP literals, so check those here.
    const host = current.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !options.allowPrivate && isPrivateAddress(host)) {
      throw new FetchIcsError(`${current.hostname} is a private network address`);
    }
    const res = await get(current, options.allowPrivate ?? false);
    if (res.redirect) {
      current = new URL(res.redirect, current);
      continue;
    }
    return res.body;
  }
  throw new FetchIcsError("The calendar address redirects too many times");
}

function get(url: URL, allowPrivate: boolean): Promise<{ redirect?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        lookup: guardedLookup(allowPrivate),
        headers: { accept: "text/calendar, text/plain;q=0.5", "user-agent": "OpenRituals" },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({ redirect: res.headers.location, body: "" });
        }
        if (status !== 200) {
          res.resume();
          return reject(new FetchIcsError(`The calendar address returned HTTP ${status}`));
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
        res.on("error", reject);
      },
    );
    req.on("timeout", () =>
      req.destroy(new FetchIcsError("The calendar address took too long to answer")),
    );
    req.on("error", (err) =>
      reject(
        err instanceof FetchIcsError
          ? err
          : new FetchIcsError(`Could not fetch the calendar: ${err.message}`),
      ),
    );
    req.end();
  });
}
