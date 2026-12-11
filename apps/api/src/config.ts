import { z } from "zod";

const ConfigSchema = z
  .object({
    PORT: z.coerce.number().int().positive().default(3000),
    OPENRITUALS_VERSION: z.string().default("0.0.0-dev"),
    /** Origin people open in the browser, e.g. https://rituals.example.com. Used for the OAuth redirect. */
    PUBLIC_URL: z.url().default("http://localhost:5173"),
    /** GitLab as the API reaches it (server to server). */
    GITLAB_URL: z.url().optional(),
    /** GitLab as browsers reach it, if different (e.g. inside Docker). Defaults to GITLAB_URL. */
    GITLAB_PUBLIC_URL: z.url().optional(),
    GITLAB_CLIENT_ID: z.string().min(1).optional(),
    GITLAB_CLIENT_SECRET: z.string().min(1).optional(),
    GITLAB_SCOPES: z.string().default("openid profile email read_api"),
    /** At least 32 characters; encrypts GitLab tokens at rest and the OAuth state cookie. */
    SESSION_SECRET: z.string().min(32).optional(),
    SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
    /** GitLab group the web app opens by default, e.g. my-team or my-org/my-team. */
    DEFAULT_GROUP: z.string().optional(),
    /**
     * People's pictures from outside GitLab (#212), e.g. Gravatar: `off` shows their initial
     * instead, so browsers don't ask another site for them.
     */
    /** Where the documentation is (the ritual guides, #197); the project's site by default. */
    DOCS_URL: z.url().default("https://notyusheng.github.io/openrituals/"),
    OUTSIDE_AVATARS: z
      .string()
      .default("on")
      .transform((v) => v.trim().toLowerCase())
      .pipe(z.enum(["on", "off", "true", "false"])),
    /** Minutes cached GitLab data counts as fresh. */
    SYNC_FRESH_MINUTES: z.coerce.number().positive().default(5),
    /** Minutes between background refreshes of recently viewed sprints (0 = off). */
    SYNC_INTERVAL_MINUTES: z.coerce.number().min(0).default(10),
    COOKIE_SECURE: z.enum(["true", "false"]).optional(),
    /** LLM for ritual assistance (#145): an OpenAI-compatible or Anthropic endpoint; off unset. */
    LLM_PROVIDER: z.enum(["openai", "anthropic"]).default("openai"),
    LLM_API_BASE_URL: z.url().optional(),
    LLM_API_KEY: z.string().min(1).optional(),
    LLM_MODEL: z.string().min(1).optional(),
    LLM_TIMEOUT: z.coerce.number().positive().default(120),
    /**
     * Where background jobs run (#194): "api" (in the API process: one container is enough) or
     * "worker" (the worker container runs them; the API only serves).
     */
    BACKGROUND_JOBS: z.enum(["api", "worker"]).default("api"),
    /** Days audit log entries are kept (#32). */
    AUDIT_RETENTION_DAYS: z.coerce.number().int().positive().default(365),
    /** Let leads import holiday calendars from private network addresses (internal servers). */
    HOLIDAY_FETCH_ALLOW_PRIVATE: z.enum(["true", "false"]).default("false"),
    /** Let teams post standups to chat webhooks on private network addresses (self-hosted chat). */
    CHAT_WEBHOOK_ALLOW_PRIVATE: z.enum(["true", "false"]).default("false"),
    /**
     * Teams' own LLM endpoints (#202) on private networks and plain http: on by default (#266),
     * for a model on the local network; "false" allows only https:// on the public internet.
     * Link-local and cloud metadata addresses are refused either way.
     */
    LLM_ALLOW_PRIVATE: z.enum(["true", "false"]).default("true"),
    /** Web Push keys (npx web-push generate-vapid-keys); reminders are off without them. */
    VAPID_PUBLIC_KEY: z.string().min(20).optional(),
    VAPID_PRIVATE_KEY: z.string().min(20).optional(),
    /**
     * File attachments (#506): an S3-compatible bucket, private; attachments are off without it.
     * Path-style requests (http://host:port/bucket/key), which every S3-compatible service takes.
     */
    S3_ENDPOINT: z.url().optional(),
    S3_BUCKET: z.string().min(3).optional(),
    S3_REGION: z.string().min(1).default("us-east-1"),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    /** The largest file any team may allow, in MB; a team's own limit can only be lower. */
    // The API holds a file in memory while it stores it (#515 review): kept well under its memory.
    ATTACHMENT_MAX_MB: z.coerce.number().int().positive().max(100).default(25),
    /** Let API tokens never expire (#522): for instances happy for agents to keep access. */
    TOKENS_NEVER_EXPIRE: z
      .string()
      .default("false")
      .transform((v) => v.trim().toLowerCase())
      .pipe(z.enum(["true", "false", "on", "off", "1", "0", "yes", "no"])),
    /** Contact for push services: a mailto: or https: URL. Defaults to PUBLIC_URL if https. */
    VAPID_SUBJECT: z
      .string()
      .regex(/^(mailto:|https:\/\/)/, "VAPID_SUBJECT must be a mailto: or https: URL")
      .optional(),
  })
  .transform((env) => {
    const trim = (u: string | undefined) => u?.replace(/\/+$/, "");
    const gitlabUrl = trim(env.GITLAB_URL) ?? null;
    const publicUrl = trim(env.PUBLIC_URL) ?? env.PUBLIC_URL;
    const oauthReady = Boolean(
      gitlabUrl && env.GITLAB_CLIENT_ID && env.GITLAB_CLIENT_SECRET && env.SESSION_SECRET,
    );
    return {
      port: env.PORT,
      version: env.OPENRITUALS_VERSION,
      publicUrl,
      gitlab: {
        url: gitlabUrl,
        publicUrl: trim(env.GITLAB_PUBLIC_URL) ?? gitlabUrl,
        clientId: env.GITLAB_CLIENT_ID ?? null,
        clientSecret: env.GITLAB_CLIENT_SECRET ?? null,
        scopes: env.GITLAB_SCOPES,
      },
      oauthReady,
      sessionSecret: env.SESSION_SECRET ?? null,
      sessionTtlDays: env.SESSION_TTL_DAYS,
      auditRetentionDays: env.AUDIT_RETENTION_DAYS,
      backgroundJobs: env.BACKGROUND_JOBS,
      llm:
        env.LLM_API_BASE_URL && env.LLM_MODEL
          ? {
              provider: env.LLM_PROVIDER,
              baseUrl: env.LLM_API_BASE_URL,
              apiKey: env.LLM_API_KEY ?? null,
              model: env.LLM_MODEL,
              timeoutMs: env.LLM_TIMEOUT * 1000,
            }
          : null,
      storage:
        env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
          ? {
              endpoint: trim(env.S3_ENDPOINT) as string,
              bucket: env.S3_BUCKET,
              region: env.S3_REGION,
              accessKeyId: env.S3_ACCESS_KEY_ID,
              secretAccessKey: env.S3_SECRET_ACCESS_KEY,
            }
          : null,
      attachmentMaxMb: env.ATTACHMENT_MAX_MB,
      tokensNeverExpire: ["true", "on", "1", "yes"].includes(env.TOKENS_NEVER_EXPIRE),
      defaultGroup: env.DEFAULT_GROUP ?? null,
      outsideAvatars: env.OUTSIDE_AVATARS === "on" || env.OUTSIDE_AVATARS === "true",
      docsUrl: env.DOCS_URL,
      sync: {
        freshForMs: env.SYNC_FRESH_MINUTES * 60_000,
        intervalMs: env.SYNC_INTERVAL_MINUTES * 60_000,
      },
      holidayFetchAllowPrivate: env.HOLIDAY_FETCH_ALLOW_PRIVATE === "true",
      chatWebhookAllowPrivate: env.CHAT_WEBHOOK_ALLOW_PRIVATE === "true",
      llmAllowPrivate: env.LLM_ALLOW_PRIVATE === "true",
      vapidKeysWithoutSubject: Boolean(
        env.VAPID_PUBLIC_KEY &&
          env.VAPID_PRIVATE_KEY &&
          !env.VAPID_SUBJECT &&
          !publicUrl.startsWith("https://"),
      ),
      // Push services refuse other subjects; without a usable one, reminders stay off.
      vapid:
        env.VAPID_PUBLIC_KEY &&
        env.VAPID_PRIVATE_KEY &&
        (env.VAPID_SUBJECT || publicUrl.startsWith("https://"))
          ? {
              publicKey: env.VAPID_PUBLIC_KEY,
              privateKey: env.VAPID_PRIVATE_KEY,
              subject: env.VAPID_SUBJECT ?? publicUrl,
            }
          : null,
      cookieSecure: env.COOKIE_SECURE
        ? env.COOKIE_SECURE === "true"
        : publicUrl.startsWith("https://"),
    };
  });

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Compose passes unset variables as empty strings; treat them as not set.
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ""),
  );
  return ConfigSchema.parse(cleaned);
}
