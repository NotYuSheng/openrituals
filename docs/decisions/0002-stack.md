# 0002 · Stack: TypeScript, Docker

- Status: accepted
- Date: 2026-11-29
- Issue: #2

## Context

Requirements from the architecture: an API whose OpenAPI spec is generated from code, an
MCP server over that API, a background worker for GitLab sync and outward writes, an
installable web app (PWA), and simple self-hosting.

## Decision

| Part            | Choice                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| Language        | TypeScript everywhere (one language for API, worker, MCP server and web app)                                    |
| Runtime         | Node.js (current LTS)                                                                                           |
| API framework   | Hono with `@hono/zod-openapi`: zod schemas are the source of the OpenAPI spec                                   |
| Web app         | React + Vite, with a PWA plugin for install, offline cache and push; UI kit in ADR 0003                         |
| Database        | PostgreSQL                                                                                                      |
| Background jobs | A Postgres-backed queue (no separate broker)                                                                    |
| Packaging       | One Docker image per container; Docker Compose for local and small installs, Helm for Kubernetes                |
| Repo layout     | pnpm workspaces: `apps/api`, `apps/web`, `packages/shared`; the MCP server is served by the API at `/mcp` (#33) |

The container view is in [`docs/c4-container.puml`](https://github.com/NotYuSheng/openrituals/blob/main/docs/c4-container.puml)
([SVG](../c4-container.svg)).

## Consequences

- Shared zod schemas give one set of types across the API, worker, MCP server and web app.
- The MCP tools can be generated from, or checked against, the OpenAPI spec.
- Still open, to decide in the first implementation issues: ORM / query builder, queue
  library, test runner, and UI component library.
