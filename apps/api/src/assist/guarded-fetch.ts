import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { guardedLookup, isPrivateAddress } from "../team/fetch-ics.js";

/** Biggest answer read from a team's model endpoint (a model list, a reply). */
const MAX_BYTES = 5_000_000;

export class EndpointError extends Error {}

/**
 * A fetch for an endpoint a team sets (#202): https only, and never to a private network address
 * (checked as the socket connects, so DNS can't be used to get round it) unless the instance
 * allows it, in which case plain http is allowed too (a model on the local network). No
 * redirects are followed; the caller's signal bounds the time.
 */
export function guardedFetch(allowPrivate: boolean): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    let url: URL;
    try {
      url = new URL(input instanceof Request ? input.url : String(input));
    } catch {
      throw new EndpointError("The endpoint isn't a valid URL");
    }
    if (url.protocol !== "https:" && !(allowPrivate && url.protocol === "http:")) {
      throw new EndpointError(
        allowPrivate
          ? "Only http:// and https:// endpoints can be used"
          : "Only https:// endpoints can be used",
      );
    }
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !allowPrivate && isPrivateAddress(host)) {
      throw new EndpointError(`${url.hostname} is a private network address`);
    }
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body =
      init.body === undefined || init.body === null ? null : Buffer.from(String(init.body));
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise<Response>((resolve, reject) => {
      const req = send(
        url,
        {
          method: init.method ?? "GET",
          lookup: guardedLookup(allowPrivate),
          headers: {
            "user-agent": "OpenRituals",
            ...headers,
            ...(body && { "content-length": String(body.length) }),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BYTES) {
              req.destroy(new EndpointError("The endpoint's answer was too large"));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const status = res.statusCode ?? 502;
            const empty = status === 204 || status === 304;
            resolve(
              new Response(empty ? null : Buffer.concat(chunks), {
                status,
                headers: Object.entries(res.headers).flatMap(([k, v]) =>
                  v === undefined
                    ? []
                    : [[k, Array.isArray(v) ? v.join(", ") : v] as [string, string]],
                ),
              }),
            );
          });
          res.on("error", reject);
        },
      );
      const signal = init.signal;
      if (signal) {
        if (signal.aborted) req.destroy(new EndpointError("The endpoint took too long to answer"));
        signal.addEventListener(
          "abort",
          () => req.destroy(new EndpointError("The endpoint took too long to answer")),
          { once: true },
        );
      }
      req.on("error", (err) =>
        reject(err instanceof EndpointError ? err : new EndpointError(err.message)),
      );
      if (body) req.write(body);
      req.end();
    });
  }) as typeof fetch;
}
