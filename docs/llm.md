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

- **Planning:** a sprint goal coach (two or three goals from the plan's tickets, carry-over and
  capacity) and a goal check (one focus, an outcome, verifiable, achievable, aligned with the
  tickets; with a clearer wording).
- **Standups:** **Tidy up** in the form: a clearer version side by side to use or discard, and
  for amber or red what the ask doesn't say yet. A suggestion that changes any reference
  (`#12`, `!34`) or mention (`@name`) is dropped.

Each use is a POST, so it's in the [audit log](architecture.md#audit-log).
