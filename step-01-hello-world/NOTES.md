# Step 01 notes

Live MCP URL: https://learn-mcp-step-01.bilalirshad735.workers.dev/mcp

A remote MCP server with no sign-in and two read-only tools: `greet` and `get_time`.

## Run, test and deploy

Needs Node 26.12 or later (or 22.23+, or 24.22+). Run these inside `step-01-hello-world/`.

| Task | Command |
| --- | --- |
| Install | `npm install` |
| Run locally | `npm run dev`, then connect to `http://localhost:5173/mcp` |
| Inspect | `npx @modelcontextprotocol/inspector` (transport: `streamable-http`) |
| Type-check | `npm run typecheck` |
| Test | `npm test` |
| Sign in to Cloudflare (once) | `npx cf auth login` |
| Deploy | `npm run deploy` |

## What the concurrency test proves

It sends 20 `greet` calls at once and checks that each reply has its own name. It would not
catch one shared `McpServer` by itself, because `greet` finishes too fast for calls to overlap.
With `greet` delayed by 100 ms, a shared server returned `500` errors and a fresh server per
request passed.

## Reflection

- **Wht I learned** I learned to build a mcp server, test it locally with mcp inspector and then deploy it on cloudflare using cloudflare cli cf
- **What was hard and how i got past it:**  I updated node to version 26.14.0 ans set this version as default. But claude kept using node version 22.12.0 Then i realized that i was running claude in a previously opened terminal . I also learned how to login to cloudflare and get a sub domain
- **What i will learn on my own** i will learn to design good tools
