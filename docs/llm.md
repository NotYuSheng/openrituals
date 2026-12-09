# LLM assistance

OpenRituals can use a language model to help with rituals (#145). It only suggests: nothing is
written for anyone, and every answer carries exactly what was sent to the model.

## Configure the instance

Set these on the API (see [Configuration](configuration.md)):

- `LLM_API_BASE_URL` and `LLM_MODEL`: any OpenAI-compatible chat endpoint (OpenAI, vLLM,
  Ollama, LM Studio…), or Anthropic with `LLM_PROVIDER=anthropic`.
- `LLM_API_KEY` if the endpoint needs one (kept on the server, never shown).
- `LLM_TIMEOUT`: seconds to wait for an answer (120).

Without them, assistance is off and nothing is offered.

## A team's own connection

A lead can give the team its own model instead (#202): **Settings → Assistance: LLM
connection** (from a browser). Pick the provider, give the endpoint, the API key (if it needs
one) and the model, then **Test connection**: it asks the endpoint for its models (`/v1/models`)
and says plainly whether that worked, and why not; the model can be picked from the list or
typed. The key is stored encrypted with the instance's secret and never shown again (only
whether one is set); it can be replaced or removed. Saving without typing a key keeps the
stored one, and a stored key is only ever sent to the endpoint it was given for. **Use the
instance's instead** clears the team's connection.

By default (`LLM_ALLOW_PRIVATE=true`, #266) a team's endpoint may be plain `http://` or on the
instance's own network, for a model run alongside it (Ollama, vLLM, LM Studio). Over `http://`
the key travels unencrypted, and anyone who can change team settings can make the server call
addresses on its network; an instance that doesn't want that sets `LLM_ALLOW_PRIVATE=false`, and
then team endpoints must be `https://` and not on a private network address (checked as each
connection is made). Settings → Assistance says which applies. Requests time out after the connection's timeout.
Changes are in the audit log, never the key.

## Turn it on for a team

A lead turns it on per ritual in **Settings → Assistance** (from a browser), and chooses
whether people's names are sent; by default they're replaced (Person A, Person B). Health
suggestions are the exception: on by default once a model is configured (#388), and run only
when a lead or the person asks; a lead can turn them off there too.

## What it does

- **Planning:** a sprint goal coach and a goal check (#225). The coach knows what makes a good
  sprint goal (one objective, an outcome not a ticket list, attainable, scope left flexible, clear
  when it's met) and is given the team's product goal (Settings → Sprints), the tickets
  with their labels, carry-over, capacity, and last sprint's goal with planned vs delivered.
  When something it needs is missing (no product goal, no ticket says its priority) it asks one
  to three short questions first, with choices where it can, and suggests only once they're
  answered. Each suggestion says the goal as an outcome, why it matters, how you'll know it's met,
  and which tickets serve it. The check rates a goal on one focus, an outcome, clear when met,
  achievable, flexible and aligned, with a clearer wording if it helps. The same switch gives
  **Check with assistance** under Settings → Sprints → Product goal (#263): only the goal is sent,
  and it's rated on an outcome not a feature list, one goal, measurable, months of work, and
  guiding sprint goals, with a clearer wording that fills the field (saved only with Save).
- **Retros:** with the retro switch on, **Refine** (the sparkles icon beside a new card's add
  icon) suggests a clearer card from what you typed (#277), as What / So what / Now what (#286; see
  [writing a good card](rituals/retro.md#writing-a-good-card)): one point, blameless, nothing
  added, and a part the note doesn't say left empty for you. Only the card's text and its column are sent; use it or keep
  yours, and it's added only when you add it. A suggestion that changes a reference or mention
  is dropped. The same switch gives **Help me write my retro notes** (#237).
- **Standups:** **Tidy up** in the form: a clearer version side by side to use or discard, and
  for amber or red what the ask doesn't say yet. A suggestion that changes any reference
  (`#12`, `!34`) or mention (`@name`) is dropped.
- **Replies and the team conversation:** with the messages switch on (the default, #507),
  replies and comments on updates and messages in the team conversation have **Refine**: a
  clearer version below the box, with **Use this** or **Keep mine**. Only that text is sent, and
  nothing is posted until you post. A suggestion that changes a reference or mention is dropped.
- **Health:** with the health switch on (the default, #388), an amber or red person's card on Health has **Suggest
  what to do** (#384), for leads and for that person. Only that person's sprint is sent: why
  they're amber or red, what they reported, their capacity, and their open tickets with what
  Health says of each. It suggests two to four actions, each with why; one naming a ticket that
  wasn't sent is dropped. Nothing is changed or posted.

Each use is a POST, so it's in the [audit log](architecture.md#audit-log).
