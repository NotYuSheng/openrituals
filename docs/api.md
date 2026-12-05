# The API

Everything the web app does goes through the same documented API, so people and coding agents
can use it alike.

- **OpenAPI:** [`openapi.json`](https://github.com/NotYuSheng/openrituals/blob/main/docs/openapi.json),
  also served by every instance at `/openapi.json`, with interactive docs at `/docs`.
- **Tokens:** personal API tokens with scopes (`read`, `write:drafts`, `write:direct`), tied to
  a person and never with more access than they have in GitLab. See [Agents](agents.md).
- **MCP:** every instance serves an MCP server at `/mcp`. See [Agents](agents.md#mcp).
- **Writes from agents** are drafts for their person to approve unless the team lets that kind
  through at once. See [Writes and approvals](architecture.md#writes-and-approvals).
