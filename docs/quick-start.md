# Quick start

You need **Docker with Docker Compose v2.20+**. Pick where you're starting from:

| You want to…                                  | Do this                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------ |
| Look around with sample data                  | [Try the demo](#try-the-demo)                                                  |
| Use it with GitLab you already have           | [Connect your GitLab](self-hosting.md#with-the-gitlab-you-already-have)        |
| Start from nothing, with a new GitLab as well | [GitLab and OpenRituals together](self-hosting.md#with-a-new-gitlab-alongside) |

## Try the demo

A throwaway GitLab CE with a sample team (Alex, Sam and Jordan), on your machine only. Also needs
`curl` and `jq` for the seed script.

```bash
git clone https://github.com/NotYuSheng/openrituals.git
cd openrituals
cp .env.example .env
docker compose up -d --build        # API, web app, PostgreSQL and a throwaway GitLab CE
# GitLab's first boot takes a few minutes:
until [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8929/users/sign_in)" = 200 ]; do sleep 10; done
dev/gitlab/seed.sh                  # sample team, projects, a sprint, issues and a merge request
dev/gitlab/oauth-app.sh             # registers GitLab sign-in and writes .env
docker compose up -d api worker     # pick up the sign-in settings
```

Open **http://127.0.0.1:8080** and sign in with GitLab (the sample people's passwords are set
by the seed script; GitLab's root is `root` / `openrituals-dev-only`).

## Once you're in

1. Pick your team: a team is a GitLab group, and its Maintainers and Owners are its leads.
2. A lead opens **Settings**: the time zone and any accounts that aren't people (a CI user,
   say) in Team & people, then standup days, time and deadline in Standups. See
   [Settings](team-settings.md).
3. Everyone sets their working pattern in **Availability** and adds time off in the **Calendar**, so planning sees real
   capacity.
4. Read the [ritual guides](rituals/index.md) for how to run each ritual well.
