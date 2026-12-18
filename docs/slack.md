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

## What is posted

Set in **Team settings → Standups**:

- **Standups posted to the team chat:** only when the author ticks it (the default), or every
  standup. With every standup, each is posted once, when it is first posted (an update written
  ahead is posted on its day); edits aren't posted again, and an earlier day's update is never
  posted.
- **Post team conversation messages to the team chat:** each new message and reply, with its
  author's name and a link back to OpenRituals. Through a Slack app, a reply goes in the thread
  of the message it answers, when that message was posted to the same channel; otherwise it says
  whom it answers. Edits, deletions and reactions aren't sent, and messages written by agents
  aren't posted.
- **Remind in the team chat at:** one message naming who hasn't posted yet.

A post that fails never stops the standup or message from being saved.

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
