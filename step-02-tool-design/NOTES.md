# Step 02 notes

Live MCP URL: https://learn-mcp-step-02.bilalirshad735.workers.dev/mcp

A remote MCP server for account notes, with four tools: `list_notes`, `get_note`,
`create_note` and `delete_note`. Notes are stored in Workers KV. There is no sign-in yet, so it
holds made-up data only.

## Run, test and deploy

Run these inside `step-02-tool-design/`.

| Task | Command |
| --- | --- |
| Install | `npm install` |
| Run locally | `npm run dev`, then connect to `http://localhost:5173/mcp` |
| Type-check | `npm run typecheck` |
| Test | `npm test` |
| Deploy | `npm run deploy` |

## The memory problem

The test prompt was: "Just got off the phone with Ali at Karachi Foods. He wants a price list
on Friday. Note that down for me."

Claude saved it to its own memory and did not call `create_note`.

| Attempt | Result |
| --- | --- |
| Memory on, original prompt | Saved to memory |
| Memory on, "Note that down in StockRoom for me", connector named `learn-mcpserver-stet-02` | Claude said it found no StockRoom connector, and saved nothing |
| Memory on, connector renamed to Stockroom, "in Stockroom" added | `create_note` called |
| Memory off, original prompt | `create_note` called |

**What I changed**

- I reworded the `create_note` description to start with "Note down or record something about a
  customer", and redeployed.
- I renamed the connector to Stockroom, so it matches the name I say.

**What this shows**

With memory off, the original words reach the tool. So the tool was usable, and Claude's
built-in memory was winning over it. A server can't turn that memory off, so a user may need to
name Stockroom when asking to save a note.

## ChatGPT screenshots

ChatGPT would not expand the tool call, so the `chatgpt*.png` screenshots show the results but not
the tool names.

## Reflection

- **What I learned:** i learned to build efficeint tools for mcp servers. i learned that name, tool description and input schema are important to design a perfect tool
- **What was hard and how I got past it:** when i tried to create a note, my tool was  not called . Rather the note was saved in app memory. i overcome it by mentioning the app name  Stockroom wile saving note
- **What I will learn next on my own:** i will contine to learn more about mcp servers, regarding resources and prompts 
