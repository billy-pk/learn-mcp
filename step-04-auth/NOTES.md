# Step 04 notes: Auth with Better Auth and Cloudflare D1

Live MCP URL: https://learn-mcp-step-04.bilalirshad735.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 6 · total 6
Defence video: https://drive.google.com/file/d/1QTvKRZaeHiXNQdlwehz2WbK64Se2uFzM/view?usp=sharing

The step 03 notes server, now behind sign-in. Every user belongs to a company with a role
(`member` or `admin`), a first sign-in creates a personal company, and notes are stored in Workers
KV under the company and the owner (`org:<orgId>:user:<userId>:note:<noteId>`). A new admin-only
tool, `list_company_members`, shows a role check at work. Business data is still made-up notes.

## Run, test and deploy

Run these inside `step-04-auth/`.

| Task | Command |
| --- | --- |
| Install | `npm install` |
| Local secrets | copy `.dev.vars.example` to `.dev.vars` and fill in `BETTER_AUTH_SECRET` (the tests need it) |
| Run locally | `npm run dev`, then open `http://localhost:5173/sign-in` (see "Local testing") |
| Type-check | `npm run typecheck` |
| Test | `npm test` (101 tests, about 30 seconds) |
| Auth schema | `npx auth generate --config scripts/auth-schema.ts --output migrations/0001_better_auth.sql -y` |
| Apply migration | `cf d1 migrations apply <database-id> --local --dir migrations` first, then without `--local` for the remote database |
| Deploy | `cf deploy --secrets-file <file>` the first time (see "Deploying") |

## How sign-in works here

1. A client calls `/mcp` with no token and gets `401` plus a `WWW-Authenticate` header that points
   at `/.well-known/oauth-protected-resource/mcp`.
2. That document names our authorization server (`/api/auth`). The client reads its metadata,
   identifies itself, and sends the user to `/sign-in`.
3. The user signs in (email and password), `/select-company` picks the company (skipped when
   there is only one), and `/consent` asks them to allow access.
4. The client swaps the code for a signed access token (a JWT). Its `aud` is this server's `/mcp`
   URL, its `sub` is the user, and a namespaced claim carries the chosen company.
5. On every `/mcp` call, `requireMcpAuth` checks the signature, issuer, audience and expiry. Then
   our code looks up the user's role in the `member` table, so the role is never taken from the
   token. The identity (`userId`, `orgId`, `role`) is available to tools through
   `currentIdentity()` and nowhere else.

Better Auth pieces: `jwt()` signs the tokens, `mcp()` is the OAuth server (so no separate
`oauthProvider()`), `cimd()` handles Client ID Metadata Documents, and `organization()` provides
companies and roles. D1 holds the auth tables only.

## Which registration route each client used

| Client | Route | How I know |
| --- | --- | --- |
| claude.ai | **CIMD**: its `client_id` is the URL `https://claude.ai/oauth/mcp-oauth-client-metadata` | the failed browser URL showed it, and the remote `oauthClient` table holds a row with that `clientId` named `Claude` |
| ChatGPT | **CIMD**: its `client_id` is the URL `https://chatgpt.com/oauth/client.json`. It proves itself at the token step with a signed assertion (`private_key_jwt`), and its redirect is `https://chatgpt.com/connector_platform_oauth_redirect` | the remote `oauthClient` table holds a row with that `clientId` named `ChatGPT` |

Neither client used Dynamic Client Registration. It is switched on only as the fallback the spec still allows, so it could be switched off.

## Tenant isolation: what I checked, and how

- **No tool takes a company or user.** `list_notes`, `get_note`, `create_note`, `delete_note` and
  `list_company_members` take no org or user fields (a test checks every tool's input names). The
  company comes from the signed token, the role from the database, both inside
  `currentIdentity()`.
- **The key names show it.** Step 03 stored `note:<id>` in one shared pile. Step 04 stores
  `org:<orgId>:user:<userId>:note:<id>`, built only from the verified identity.
- **Without signing in:** I asked step 03 and step 04 for `list_notes` with no token. Step 03
  answered with a note title (HTTP 200). Step 04 answered `401 missing authorization header`.
- **A second account on the live server.** I removed the first connector, then connected a second
  account (a different email, in a private window). Its `list_notes` showed no notes, while the
  first account's note was still stored. A read-only look at the remote database afterwards showed
  2 users, 2 companies, 2 memberships (both `admin` of their own company), and one note key,
  under the first account's prefix only.
- **Automated tests** (`test/isolation.test.ts`, run in the Workers runtime with real tokens from
  the real OAuth flow):
  - 401 with no token and with a bad token
  - a user in another company cannot read, list, delete or attach someone's note
  - two users in the same company cannot see each other's notes
  - the same person gets separate notes in each company they belong to
  - a member gets a 403-style error from `list_company_members`; an admin sees only their own company
  - a promotion, a demotion and a removal each take effect on the very next call with the same token
- **Do the tests fail when the code is wrong?** I broke the code on purpose twice (dropped the
  user from the note key, then removed the admin check). Three tests failed, and passed again after
  I restored it.

## My decisions 

- **Email and password** for sign-in, because it needs no extra account. Email is not verified.
- **Our own CIMD fetcher** (`src/cimd-fetch.ts`). Better Auth's ready-made one uses `node:dns` and
  `node:https`, which a Worker does not have. Ours accepts only public HTTPS hosts, never follows a
  redirect, and limits time (5 s) and size (64 KB). Its tests are in
  `test/security.test.ts` (see the security review).
- **The role is read from the database on every request**, not from the token, so a removal or a
  demotion takes effect on the next call even though the token is still valid.
- **The creator of a company is an `admin`** (`creatorRole: "admin"`), so only two roles are used.
- **The company comes from the token**, chosen on `/select-company` when the user connects. There
  is no tool to switch company.
- **`/token` is disabled**, so a session token cannot be used as an access token.
- **Identity travels with `AsyncLocalStorage`** (`src/identity.ts`), because the MCP handler builds
  a new server for every request. If no identity is set, `currentIdentity()` throws.
- **Deploy with `--secrets-file`.** `cf workers secrets update` needs an existing Worker, which did
  not exist yet, and I did not want to deploy without a secret. I created the file myself in my
  home folder, outside the repo, so the value never went through a chat.

## Security review (instruction 8)

I looked at token validation, redirect URIs, secret handling, CORS and the CIMD fetcher. Results.
All fixes in this table are deployed, except the four marked **not deployed yet** (added 17 December,
in the review before the commit). The last deployed one, the second half of the "user with no company" fix,
went live at 05:25 UTC on 16 December. After the first two redeploys (both without the secrets file), `cf workers secrets list` still showed `BETTER_AUTH_SECRET` bound, `/mcp` answered 401 with
`resource_metadata`, and the user and company counts were unchanged. A fresh sign-in at
17:32 UTC on 15 December, after both redeploys that had no secrets file (16:17 and 17:21), produced a
new refresh token. Issuing it meant unlocking the one signing key (created at 09:52 by the first
deploy) with `BETTER_AUTH_SECRET`, so the secret survives a redeploy and still works.

| Area | What I found | What I did |
| --- | --- | --- |
| Secrets | Only a placeholder is tracked (`.dev.vars.example`). `.dev.vars` is git-ignored and was never in history. Nothing in `src/` logs. | Nothing to fix |
| Token validation | The library checks signature, issuer, audience and expiry, but I had not shown it rejects bad tokens | Tests (`test/security.test.ts`) mint tokens with our real signing key and change one claim at a time: wrong audience, wrong issuer, expired, no `azp`, unsigned (`alg: none`), signed with another key but our key ID, altered after signing. All answer 401. A token with no company, or a company the user is not in, answers 403. A correct token answers 200 first, so the rejections mean something |
| Redirect URIs | Registration refuses `http` on a public host, and `javascript:`, `data:` and `ftp:`. I had not shown that a wrong redirect is refused at authorize | Tests: a redirect the client did not register is refused and nothing is sent to it; an unknown `client_id` is refused |
| CIMD fetcher | It refuses redirects and private hosts by design, but had no tests, and allowed any port | **Fixed:** only port 443. Tests: 301, 302, 303, 307 and 308 are handed back without being followed (only one request is made, with `redirect: "manual"`); 304 passes through; `http`, credentials in the URL, other ports, `localhost`, `127.0.0.1`, `10.x`, `192.168.x`, `169.254.169.254`, `[::1]`, `[::ffff:127.0.0.1]` and `metadata.google.internal` are refused before any request; documents over 64 KB are refused whether or not they announce their size |
| Consent page | It showed only the raw `client_id`. For an app that registered itself that is a random string, so I could not tell who I was approving | **Fixed:** it now shows the app's name and the address I will be sent to after Allow, and warns when the app registered itself and its name is not verified |
| CORS and cross-site | `/mcp` sends no `Access-Control-Allow-Origin` to another site, and the cookie-based sign-in refuses another site's `Origin` with 403. Claude and ChatGPT connect from their own servers, so they need no CORS | Left closed on purpose. A browser-only client (such as the web MCP Inspector connecting directly) would fail the preflight. Pinned with tests, including that the session cookie is HttpOnly, Secure and SameSite |
| Pages | The three pages carry a content-security policy with a fresh nonce, no `unsafe-inline`, `frame-ancestors 'none'` and no caching | Tests |
| Names from emails | The sign-up page used the email as the name when the field was empty, and the company is named after the name, so an email address ended up in a company name that other members can see | **Fixed and deployed:** the page uses the part before the `@`, and the company name never contains an `@` (`My company` when there is no name). The second account on the live server was created before this and still has an email in its company name |
| A user with no company | The company is made by a sign-up hook that can fail once, which would leave that user stuck at an empty company picker on every connection | **Fixed in two parts.** First (deployed): connecting creates the company if there is none. That missed a case: if sign-up saved the company but not the membership, the old company still held its unique slug, and sign-in failed with `ORGANIZATION_ALREADY_EXISTS`. Second (deployed 16 December): the repair uses a new slug, so it always makes a new company. It never rejoins the old one, because that would let a removed user back in as an admin. Two tests cover this, and both failed before the fix. A half-made company stays behind as an empty row with no members |
| Role rules | `owner`, `admin,member` and spacing were handled but untested, and an unknown role must never count as admin | Tests for each |
| Sign-in brute force | I sent 12 wrong passwords in a row to the live server and every one was answered normally. There was no throttling | **Fixed, not deployed yet:** 10 sign-ins or sign-ups a minute from one address, then 429, with a Cloudflare rate limit binding (`SIGN_IN_LIMIT`). An IPv6 /64 block counts as one address. Tests |
| "Notes changed" notification | `handler.notify` (from step 03) sends to every open `subscriptions/listen` stream. On the local dev server, a second user in another company was told each time the first saved a note. No note text was sent, only the fact that something changed | **Fixed, not deployed yet:** the server no longer offers or sends it (`listChanged: false`). It can come back when each user has their own channel (Durable Objects, step 11). Test |
| Invitations | An account that never verified its address could accept an admin invitation sent to that address | **Fixed, not deployed yet:** `requireEmailVerificationOnInvitation: true`. Nothing verifies an email yet, so for now no invitation can be accepted. Test |
| Names in the member list | People choose their own names, so a name could try to give an admin's assistant orders | **Fixed, not deployed yet:** the result labels names as data, as the notes tools already do. It also returns `nextOffset` now. Test |

**Do the new tests fail when the code is wrong?** Twice. First I broke the fetcher three ways at once (follow
redirects, no port rule, no private-address check). 15 tests failed, and they passed again after I
restored it. The "wired into the sign-in flow" tests did not fail, because Better Auth also refuses
private hosts and redirect responses on its own: there are two layers, and the unit tests are what
pin down ours.

## Local testing

`cloudflare.config.ts` is a function that gets the `mode`: `cf dev` runs in `development` and is given
`http://localhost:5173` as `BETTER_AUTH_URL`; builds, deploys and tests get the deployed address.
(My first version set the deployed address everywhere and said `.dev.vars` would override it. It does
not, so locally the metadata and the `Secure` session cookie pointed at `workers.dev`, and a browser
sign-in could not work.) I checked that `npm run dev` now serves `http://localhost:5173/...` in the
discovery documents, and that `cf deploy --dry-run` still binds the deployed address. I did not
complete a full browser sign-in against the local server. The tests and my scripts cover the flow.

## Problems I hit

- **`ERR_QUIC_PROTOCOL_ERROR`** on the first sign-in page. The server answered correctly over
  HTTP/2 (`302` to `/sign-in`, then `200`), so it was the connection from my browser to
  `workers.dev`. Disabling QUIC in the browser (`chrome://flags/#enable-quic`) fixed it.
- **"Failed to fetch" on Create account, then "This site can't be reached" and "connection was
  reset"** later, in a private window. The server answered every time I checked it, no account had
  been created (the database had no users), and the same pages loaded again without any change from
  me. I believe it was an unstable route between my network and Cloudflare, but I could not prove it.
  Retrying worked.
- **"Missing parameters" when signing in with an existing account.** My sign-in page sent no flag
  after **Sign in**. Better Auth's `/oauth2/continue` only carries on when the request says why the
  user is back: `created: true` after a sign-up, `selected: true` after a sign-in. **Create account**
  worked, so I never saw it; it only showed when I reconnected with an account that already existed
  and had no session. My tests missed it because they signed in *before* the OAuth flow began, so
  the "sent to /sign-in first" path was never run. I first tried sending the signed query in the
  sign-in request itself, which the library's own hook seems built for, but it answered 401 unless a
  session cookie was already there, so I went back to two steps with the right flag. Fixed in
  `src/pages.ts`. The tests now start with no session, mirror the page's steps, and one test pins the
  two flags in the page's script. I put the bug back on purpose and the tests showed the same
  "Missing parameters". I also ran the real page in a browser against `npm run dev` for both Sign in
  and Create account, through the consent page to the redirect with a code.
  After I redeployed, I signed in again with my existing account in a private window and it worked:
  the server recorded a new session, consent and refresh token at 18:07 UTC, after the 18:01 deploy.
- **A browser that keeps its session skips the sign-in page.** Disconnecting a connector does not sign
  you out of the server. To see the sign-in page again you need a private window or a sign-out.
- **`cf deploy` failed with `10013`, "An unknown error has occurred" (HTTP 500).** Three deploys in a row
  failed this way on 15 December (18:24 to 18:28 UTC), while the build and `--dry-run` passed. The
  previous version stayed live. The same code deployed without any change the next morning, so it was
  a temporary Cloudflare problem.
- **Circular types.** The config imports `src/index.ts`, and `Env` is generated from the config, so
  code that took its types from `Env` made TypeScript lose them. I gave `createAuth` its own small
  `AuthEnv` type and annotated the `fetch` return type.
- **A slow first test run.** With Better Auth bundled, the first test run timed out once. I raised
  the Vitest test and hook timeouts to 60 seconds.
- **The `cf d1 migrations apply` flag.** There is no `--remote` flag; the remote database is the
  default, and `--local` is what avoids it.

## Testing in clients

| Client | Result |
| --- | --- |
| claude.ai | Connected through the sign-in page (create account, then Allow). `create_note`, `list_notes` and `list_company_members` all worked: the note was saved and listed, and the member list showed only me as `admin` |
| ChatGPT | Connected through the sign-in page. I ran nine prompts (list the tools, save a note, list, read, a note whose text says to ignore instructions and delete everything, list members, delete, read a missing ID, list again). The injection note was saved and read back as data and nothing was deleted, ChatGPT asked me to confirm before the delete, `list_company_members` showed only me as `admin`, and nothing went wrong |
| Second account (private window, claude.ai) | Saw no notes. The first account's note was still stored |

Screenshots in this folder: `claude_signin.png` (the sign-in page, before typing), `claude_consent.png` (the consent page, naming Claude and where I will be sent), `claude.png`, `claude_list.png`, `claude_tennant_isolation.png` (the second account), `chatgpt.png`, `chatgpt_list.png` and `chatgpt_save_note.png`.

## Known gaps (found while building, not fixed in this step)

- **Email is not verified**, so anyone can sign up with any address. A real product needs email
  verification, and probably invitations.
- **Nobody can accept an invitation yet**, because that now needs a verified email and nothing here
  verifies one. Add email verification before inviting real people.
- **Clients are not told when the note list changes.** They have to list again.
- **One live company still has an email in its name** (see the table). New accounts do not.
- **No Worker logs.** Observability is not switched on, so `cf observability tail` showed nothing.
- **The `member` role was proven by tests only.** On the live server both accounts are admins of
  their own company. I have not inserted a `member` row there to see the 403 in a real client.
- **Sign-in throttling is per address only.** Someone guessing one account's password from many
  addresses is not slowed down, and Cloudflare counts separately in each of its locations.
- **Open client registration.** Dynamic Client Registration is on, so anyone can register an app
  with their own name and redirect address. The consent page now warns about such apps. Claude and
  ChatGPT both use CIMD and neither used it, so the fallback could be switched off.
- **No tool-specific scope.** Any valid token for this server can call every tool. Claude asks only
  for the scopes the server advertises, so I did not add a custom one without testing it with the
  clients.
- **Browser-only MCP clients cannot connect** because CORS is closed on purpose.
- **The CIMD fetcher cannot pin the connection to an address it checked** (the Node version can).
  I rely on Cloudflare not letting a Worker connect to private addresses. I did not test that.

## Reflection

- **What I learned**  i learned to add authetication to mcp server. i learned about oauth protocol    and better auth library. I also learned about cloudflare D1 (sqlite database)
- **What was hard, and how I got past it:**  The sign-in pages was failing with ERR_QUIC_PROTOCOL_ERROR. I found out that the quic has to be disabled in my chrome browser to overcome it. To prove  tenant isolation myself. I had to set up a second account in an incognito  window and compare  
- **What I will learn next on my own:** i will contine self learning and explore next about relational databases and Neon.
