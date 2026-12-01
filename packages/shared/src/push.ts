import { z } from "zod";

/** Push reminders (#29): opt-in, per browser and team. */

const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .meta({ description: "Local time, HH:MM", example: "09:30" });

export const PushStatusSchema = z
  .object({
    available: z
      .boolean()
      .meta({ description: "This server can send push messages (VAPID keys set)" }),
    publicKey: z
      .string()
      .nullable()
      .meta({ description: "VAPID public key, for pushManager.subscribe" }),
    subscribed: z
      .object({ standupTime: time, timeZone: z.string() })
      .nullable()
      .meta({ description: "This browser's reminder for the team, if any" }),
  })
  .meta({ id: "PushStatus" });
export type PushStatus = z.infer<typeof PushStatusSchema>;

export const PushSubscribeSchema = z
  .object({
    subscription: z.object({
      endpoint: z.url({ protocol: /^https$/ }).max(2000),
      keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
    }),
    standupTime: time,
    timeZone: z.string().min(1).max(64).meta({ example: "Europe/London" }),
  })
  .meta({ id: "PushSubscribe" });

export const PushUnsubscribeSchema = z
  .object({ endpoint: z.url().max(2000) })
  .meta({ id: "PushUnsubscribe" });
