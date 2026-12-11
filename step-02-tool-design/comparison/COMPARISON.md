# A bad note tool and the good ones

`bad-tool.ts` is one tool doing the work of `create_note` and `delete_note`. The good versions are in `../src/notes.ts`.

| | Bad: `manage` | Good: `create_note`, `delete_note` | Effect on the model |
|---|---|---|---|
| Name | Says nothing about notes | Verb and object, in the user's words | A client that loads tools on demand can find it |
| Description | None | What it does, when to use it, what it doesn't do | No guessing |
| Input | Any string for `action`; `data` means text or a key | Named fields, enum, length limits, UUID | `"delete"` instead of `"remove"` cannot silently do nothing |
| Granularity | Saving and deleting in one tool | One job per tool | The host can run reads freely and confirm deletes |
| Annotations | None, so the host assumes the worst for every call | `destructiveHint` only where it is true | Confirmation appears where it matters |
| Result | Always `ok` | The note's ID and title | The model can follow up, and can't report a false success |
| Errors | None | Says what to do next | The model recovers instead of giving up |

The bad tool is not registered, so I have not measured how often a model gets it wrong. This comparison is reasoning from the design.
