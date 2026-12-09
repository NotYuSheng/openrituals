import { AwsClient } from "aws4fetch";

/**
 * Where attachments' bytes are kept (#506): an S3-compatible bucket, private. Only the API
 * reads and writes it; browsers get files through the API, with the team's access checked.
 */
export interface ObjectStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** The object's bytes as a stream, or null when it isn't there. */
  get(key: string): Promise<ReadableStream<Uint8Array> | null>;
  delete(key: string): Promise<void>;
}

export interface S3Settings {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** An S3-compatible bucket, by path-style requests. */
export class S3ObjectStore implements ObjectStore {
  readonly #client: AwsClient;
  readonly #base: string;
  #ready: Promise<void> | null = null;

  constructor(
    private readonly settings: S3Settings,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.#client = new AwsClient({
      accessKeyId: settings.accessKeyId,
      secretAccessKey: settings.secretAccessKey,
      service: "s3",
      region: settings.region,
    });
    this.#base = `${settings.endpoint}/${encodeURIComponent(settings.bucket)}`;
    this.#fetch = fetchImpl;
  }
  readonly #fetch: typeof fetch;

  #url(key: string) {
    return `${this.#base}/${key.split("/").map(encodeURIComponent).join("/")}`;
  }

  async #send(url: string, init: RequestInit) {
    const signed = await this.#client.sign(url, init);
    return this.#fetch(signed);
  }

  /** Makes the bucket once, if it isn't there (a self-hosted one starts empty). */
  #bucket() {
    this.#ready ??= (async () => {
      const head = await this.#send(this.#base, { method: "HEAD" });
      // There, or keys allowed only object operations (403, #515 review): the bucket is someone
      // else's to make, so carry on. Missing (404): made. Anything else: tried again next time.
      if (head.ok || head.status === 403) return;
      if (head.status !== 404) {
        throw new Error(`Storage: can't reach bucket ${this.settings.bucket} (${head.status})`);
      }
      // Outside us-east-1, AWS needs the region said (#515 review).
      const region = this.settings.region;
      const made = await this.#send(this.#base, {
        method: "PUT",
        ...(region !== "us-east-1" && {
          body: `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`,
        }),
      });
      // 409: made meanwhile, or already ours.
      if (!made.ok && made.status !== 409) {
        throw new Error(`Storage: can't use bucket ${this.settings.bucket} (${made.status})`);
      }
    })().catch((err) => {
      this.#ready = null;
      throw err;
    });
    return this.#ready;
  }

  async put(key: string, body: Uint8Array, contentType: string) {
    await this.#bucket();
    const r = await this.#send(this.#url(key), {
      method: "PUT",
      body: body as Uint8Array<ArrayBuffer>,
      headers: { "content-type": contentType, "content-length": String(body.byteLength) },
    });
    if (!r.ok) throw new Error(`Storage: upload failed (${r.status})`);
  }

  async get(key: string) {
    const r = await this.#send(this.#url(key), { method: "GET" });
    if (r.status === 404) return null;
    if (!r.ok || !r.body) throw new Error(`Storage: download failed (${r.status})`);
    return r.body;
  }

  async delete(key: string) {
    const r = await this.#send(this.#url(key), { method: "DELETE" });
    if (!r.ok && r.status !== 404) throw new Error(`Storage: delete failed (${r.status})`);
  }
}

/** In memory, for tests and trying it out. */
export class MemoryObjectStore implements ObjectStore {
  readonly objects = new Map<string, { body: Uint8Array; contentType: string }>();
  async put(key: string, body: Uint8Array, contentType: string) {
    this.objects.set(key, { body: body.slice(), contentType });
  }
  async get(key: string) {
    const o = this.objects.get(key);
    if (!o) return null;
    const bytes = o.body.slice();
    return new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    });
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
}
