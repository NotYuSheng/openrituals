# Slack

A team can post to its chat in two ways, set by a lead in **Team settings → Standups → Team
chat**:

- **A Slack app** posts as itself to one channel. It is set up once per workspace by someone
  allowed to install apps, and it is what later Slack features (real @mentions, direct-message
  reminders, threads) build on.
- **An incoming webhook** works with Slack, Mattermost, Rocket.Chat and other chats that take
  Slack's message format.

When both are set, posts go through the Slack app; the webhook is used again if the app is
removed. Standups, the chat standup reminder and chat drafts that are sent all go the same way.

OpenRituals only calls Slack (`https://slack.com/api/`); Slack never calls OpenRituals. So the
Slack app works on an instance that isn't reachable from the internet, as long as the instance
can reach Slack.

## Create the Slack app

1. Open [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App → From a
   manifest**, and pick your workspace.
2. Paste this manifest (change the name if you like):

   ```yaml
   display_information:
     name: OpenRituals
     description: Standups and sprint rituals from OpenRituals
   features:
     bot_user:
       display_name: OpenRituals
       always_online: false
   oauth_config:
     scopes:
       bot:
         - chat:write
   settings:
     org_deploy_enabled: false
     socket_mode_enabled: false
     token_rotation_enabled: false
   ```

3. Choose **Install to Workspace** and allow it. If your workspace needs an admin's approval,
   the app waits for it.
4. Under **OAuth & Permissions**, copy the **Bot User OAuth Token**. It starts with `xoxb-`.
5. In Slack, open the channel the team uses, type `/invite @OpenRituals`, and send it. Then
   open the channel's details: its ID (such as `C0123ABCD`) is at the bottom.
6. In OpenRituals, a lead pastes the token and the channel ID into **Team settings → Standups
   → Team chat → Slack app** and saves. OpenRituals checks the token with Slack before saving.

One app can serve several teams: each team saves the same token with its own channel.

## How the token is kept

- Only Maintainers and Owners of the team can set or remove it.
- It is encrypted in the database with the server's `SESSION_SECRET`, and never returned by
  the API, not even to leads. To replace it, save a new one.
- If `SESSION_SECRET` is changed, saved tokens can't be read any more: posts fail with a message
  saying so, and a lead saves the token again.
- Members who aren't leads only see that the team's chat is set up and which kind it is.

## When a post fails

A lead sees Slack's reason when a post fails; others are asked to tell a lead. The usual ones:

| Message                             | What to do                                                  |
| ----------------------------------- | ----------------------------------------------------------- |
| The Slack app isn't in that channel | Invite it with `/invite @OpenRituals` in the channel.       |
| Slack can't find that channel       | Check the channel ID in Team settings.                      |
| Slack refused the bot token         | The app was reinstalled or removed: save the current token. |
