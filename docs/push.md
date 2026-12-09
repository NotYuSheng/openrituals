# Push notifications

The web app is installable on phones (a PWA) and can send **standup reminders** and
**notifications** (replies, help, reactions, mentions, late notices) with Web Push.

## Configure the instance

Set on the API (see [Configuration](configuration.md)):

- `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`: make them with `npx web-push generate-vapid-keys`.
  Keep the private key secret. Without them, push is off.
- `VAPID_SUBJECT`: a `mailto:` or `https:` contact push services can reach you at; it defaults
  to `PUBLIC_URL` when that's https, and is required otherwise.

Push needs the app served over HTTPS (a reverse proxy in front of the web container).

## For people

Each person opts in per browser and team, with a reminder time in their own time zone, in
Settings → Your standups. Today offers it too (#497): a banner, **Get a reminder to post your
standup**, while the browser gets neither reminders nor notifications for the team. **Turn on**
asks the browser's permission (browsers ask only after a click), then turns on the reminder and
notifications. The reminder is at the team's usual standup time or half an hour before its
posting deadline, whichever is earlier, else 09:30 (the team's times only when its time zone is
the browser's). **Dismiss** hides the banner on that browser, as does turning both off in
Settings; signing out forgets that for the next person. With notifications blocked, the banner
says how to allow them. Reminders go out at most once a day, skipping days they've posted or don't work. Signing out
forgets the browser's subscriptions. More in
[Phones: install, offline, reminders](architecture.md#phones-install-offline-reminders).
