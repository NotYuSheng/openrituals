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

## Turn it on for a team

A lead turns it on per ritual in **Team settings → Assistance** (from a browser), and chooses
whether people's names are sent; by default they're replaced (Person A, Person B).

## What it does

- **Planning:** a sprint goal coach and a goal check (#225). The coach knows what makes a good
  sprint goal (one objective, an outcome not a ticket list, attainable, scope left flexible, clear
  when it's met) and is given the team's product goal (Team settings → Planning), the tickets
  with their labels, carry-over, capacity, and last sprint's goal with planned vs delivered.
  When something it needs is missing (no product goal, no ticket says its priority) it asks one
  to three short questions first, with choices where it can, and suggests only once they're
  answered. Each suggestion says the goal as an outcome, why it matters, how you'll know it's met,
  and which tickets serve it. The check rates a goal on one focus, an outcome, clear when met,
  achievable, flexible and aligned, with a clearer wording if it helps.
- **Standups:** **Tidy up** in the form: a clearer version side by side to use or discard, and
  for amber or red what the ask doesn't say yet. A suggestion that changes any reference
  (`#12`, `!34`) or mention (`@name`) is dropped.

Each use is a POST, so it's in the [audit log](architecture.md#audit-log).
