# Step 03 notes

Live MCP URL: https://learn-mcp-step-03.bilalirshad735.workers.dev/mcp

The step 02 notes server, now offering notes all three ways: the four tools (`list_notes`,
`get_note`, `create_note`, `delete_note`), each note as a resource (`note://{id}`), and one prompt
(`summarize_notes`). Notes are stored in Workers KV. There is no sign-in yet, so it holds made-up
data only.

## Run, test and deploy

Run these inside `step-03-resources-and-prompts/`.

| Task | Command |
| --- | --- |
| Install | `npm install` |
| Run locally | `npm run dev`, then connect to `http://localhost:5173/mcp` |
| Type-check | `npm run typecheck` |
| Test | `npm test` |
| Deploy | `npm run deploy` |

## Who decides: tool, resource or prompt

| Feature | Primitive | Who decides to use it | Why |
| --- | --- | --- | --- |
| Find notes (`list_notes`) | Tool | The model | It takes arguments the model chooses (category, paging) in the middle of an answer |
| Read one note by ID (`get_note`) | Tool | The model | Kept so clients that don't show resources can still reach the same data |
| Save a note (`create_note`) | Tool | The model | It changes data, and resources must not |
| Delete a note (`delete_note`) | Tool | The model | It changes data, and its `destructiveHint` lets the host warn the user |
| One note's text (`note://{id}`) | Resource | The app or the user | Fixed data at an address that a person attaches to a chat. Reading it changes nothing |
| "Summarize my notes" (`summarize_notes`) | Prompt | The user | A ready-made request picked from a menu. It returns messages and does no work itself |

Things I would not make a resource: a note search (the model chooses the word, so it is a tool)
and anything that counts or marks a note as read (a hidden write on every read).

What could move: `get_note` duplicates the resource. I keep it because clients differ in how
they show resources (see below). `summarize_notes` could become a skill in step 10.

## Why prompts are rarely used, and how a skill differs

An MCP prompt is still in the spec, but it is only a message template that the user must find in
a menu, and clients show that menu differently or not at all. A skill served over MCP (step 10) is
a set of instructions the model loads by itself when the task needs it, so nobody has to pick
anything. Compare the two:

| | Prompt | Skill over MCP |
| --- | --- | --- |
| Who picks it | The user, from a slash menu | The model, when the task matches |
| When it loads | When the user runs it | On demand, only when needed |
| Across clients | Depends on each client's menu | Works wherever the model can read resources |

## Design choices in the code

- `resources/list` has no cursor in this SDK, so it lists the newest 50 notes. The template
  `note://{id}` still lets a client read any note whose ID it knows.
- Reading a resource is read-only and has a 10 second private cache hint. A missing or malformed
  ID returns a resource-not-found error.
- Note text is labelled as user-written data, not instructions, in the resource and the tool.
- The prompt's `tag` argument is a string, so the handler checks it against the category list and
  rejects anything else.
- The handler is created once at module level. Tools call `handler.notify.resourcesChanged()`
  after a create or delete.

## Watching the list-changed notification

The notification only reaches a client with a `subscriptions/listen` stream open on the same
handler. That is fine here: other clients refresh the list when its cache time passes, and step 15
(Events) handles this properly.

Terminal 1 (`npm run dev` must be running in another terminal):

```bash
META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"}}'
curl -sN http://localhost:5173/mcp \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: subscriptions/listen" \
  -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"subscriptions/listen\",\"params\":{\"notifications\":{\"resourcesListChanged\":true},$META}}"
```

Terminal 2 (while terminal 1 is waiting):

```bash
META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"}}'
curl -s http://localhost:5173/mcp \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: create_note" \
  -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"create_note\",\"arguments\":{\"title\":\"demo\",\"body\":\"hi\"},$META}}"
```

Terminal 1 then prints an `acknowledged` message followed by
`notifications/resources/list_changed`. I saw both locally.

## Testing in clients

| Client | Resources (`note://{id}`) | Prompt (`summarize_notes`) |
| --- | --- | --- |
| claude.ai | Not shown: the connector connected, but I found no way to attach a note from the chat. The same notes were reachable through the tools (`list_notes`, `get_note`) | Worked: Claude attached the prompt as a file chip (`summarize_notes_text`). After I sent "Summarize all my account notes", it read the prompt, then listed the notes with the connector's tools (`claude_prompts.png`) |
| ChatGPT | Not shown: no way to attach a note. I could not find a resource picker | No prompt picker either. I typed "summarize my notes" with the connector called, and ChatGPT listed and read the notes through the tools, so the data was reachable (`chatgpt.png`) |
| MCP Inspector | Worked: **Resources → List Resources** showed the note, and clicking it showed its text. **List Templates** showed `note://{id}` (`mcp_inspector_resources.png`) | Worked: **Prompts** listed `summarize_notes` with its `tag` argument (`mcp_inspector_prompts.png`) |

Screenshots in this folder: `claude.png` (connector connected, four tools), `claude_prompts.png`
(the prompt run in Claude), `chatgpt.png` (the notes read in ChatGPT), and the two Inspector
screenshots above.

The server was not the problem: `resources/list` on the live URL returned the note, and
`server/discover` advertised `resources` and `prompts`. Clients choose how, and whether, to show
resources and prompts. Claude showed the prompt but not the resources, and ChatGPT showed neither.
So I keep tools as a route to the same data, and I used the MCP Inspector for the resource screenshot.

## Reflection

- **What I learned:** I learned that mcp servers provide a way to attach your own custom prompts which can be retrieved and used by app. Similarly, we can also also attach resources to mcp servers which provide context to LLMs such as files, database schemas
- **What was hard and how I got past it:** i easily learned to create resources and prompts but these were not being shown in claude and chatgpt. So i used mcp inspector to attach immages. 
- **What I will learn next on my own:** onward, i will learn how to provide authentication to my mcp server
