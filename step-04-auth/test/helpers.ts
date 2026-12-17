import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import migration from "../migrations/0001_better_auth.sql?raw";

// Better Auth checks the Origin header against its own address, so the tests send that address.
const ORIGIN = env.BETTER_AUTH_URL;
const RESOURCE = `${ORIGIN}/mcp`;
// The OAuth client's redirect address. It is never contacted: the tests read the code from it.
const REDIRECT = "https://client.example/cb";

// Create the auth tables in the test database, the same file `cf d1 migrations apply` runs.
export async function applyMigration(): Promise<void> {
  const statements = migration
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
}

type Reply = { status: number; headers: Headers; body: any };

// A tiny stand-in for a browser: it keeps the session cookie between requests.
export class Browser {
  private cookies = new Map<string, string>();
  // Sign-ins are limited per address, so each browser gets its own, as separate people would have.
  private ip = `2001:db8:${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}::1`;

  async send(method: string, path: string, body?: unknown, form?: URLSearchParams): Promise<Reply> {
    const headers: Record<string, string> = {
      Origin: ORIGIN,
      Host: "localhost",
      "CF-Connecting-IP": this.ip,
    };
    if (this.cookies.size) {
      headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (body !== undefined) headers["content-type"] = "application/json";
    if (form) headers["content-type"] = "application/x-www-form-urlencoded";
    const response = await exports.default.fetch(`http://localhost${path}`, {
      method,
      headers,
      body: form ? form.toString() : body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    // The cookie is marked Secure (our address is https), so we replay it by hand.
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const [name, ...value] = pair!.split("=");
      this.cookies.set(name!, value.join("="));
    }
    const text = await response.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: response.status, headers: response.headers, body: parsed };
  }
}

export type Connection = { token: string; userId: string; orgId: string };

// Does what Claude or ChatGPT does when a user adds the connector: register as a client, get sent
// to the sign-in page, sign in there, choose a company, consent, and swap the code for an access
// token. No shortcuts, so the tests exercise the real token the server will see.
export async function connect(email: string, chooseOrgId?: string): Promise<Connection> {
  const browser = new Browser(); // no session yet, exactly as when an app first sends someone here
  const password = "correct-horse-battery";

  const registered = await browser.send("POST", "/api/auth/oauth2/register", {
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    client_name: "vitest",
  });
  expect(registered.status).toBe(201);
  const clientId: string = registered.body.client_id;

  // PKCE: the client proves it is the one that started the flow.
  const verifier = btoa(crypto.randomUUID() + crypto.randomUUID()).replaceAll("=", "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

  const authorize = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: REDIRECT,
    scope: "openid offline_access",
    state: "s1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  const first = await browser.send("GET", `/api/auth/oauth2/authorize?${authorize}`);
  // A browser gets a 302 with a Location header; a script may get the same address in JSON.
  const target = first.headers.get("location") ?? first.body?.url;
  if (typeof target !== "string") {
    throw new Error(`authorize gave no next page: ${first.status} ${JSON.stringify(first.body)}`);
  }
  let next: string = target;

  // Follow the pages the server sends the user to, until it hands back the redirect with the code.
  for (let hop = 0; hop < 8 && !next.startsWith(REDIRECT); hop++) {
    const url = new URL(next, ORIGIN);
    const oauth_query = url.search.slice(1);
    let reply: Reply;
    if (url.pathname === "/select-company") {
      const companies = (await browser.send("GET", "/api/auth/organization/list")).body as { id: string }[];
      const organizationId = chooseOrgId ?? companies[0]!.id;
      expect(companies.map((c) => c.id)).toContain(organizationId);
      await browser.send("POST", "/api/auth/organization/set-active", { organizationId });
      reply = await browser.send("POST", "/api/auth/oauth2/continue", { oauth_query, postLogin: true });
    } else if (url.pathname === "/consent") {
      reply = await browser.send("POST", "/api/auth/oauth2/consent", { accept: true, oauth_query });
    } else if (url.pathname === "/sign-in") {
      // What the sign-in page does: get a session, then ask Better Auth to carry on. A new person
      // creates an account (flag "created"); an existing one signs in (flag "selected").
      const signedUp = await browser.send("POST", "/api/auth/sign-up/email", { email, password, name: email });
      if (signedUp.status === 200) {
        reply = await browser.send("POST", "/api/auth/oauth2/continue", { oauth_query, created: true });
      } else {
        const signedIn = await browser.send("POST", "/api/auth/sign-in/email", { email, password });
        expect(signedIn.status, `sign-in for ${email}: ${JSON.stringify(signedIn.body)}`).toBe(200);
        reply = await browser.send("POST", "/api/auth/oauth2/continue", { oauth_query, selected: true });
      }
    } else {
      throw new Error(`Unexpected page in the sign-in flow: ${next}`);
    }
    expect(reply.status, `${url.pathname} step for ${email}: ${JSON.stringify(reply.body)}`).toBe(200);
    next = reply.body.url;
  }
  const code = new URL(next).searchParams.get("code");
  expect(code).toBeTruthy();

  const token = await browser.send(
    "POST",
    "/api/auth/oauth2/token",
    undefined,
    new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  );
  expect(token.status, `token exchange for ${email}: ${JSON.stringify(token.body)}`).toBe(200);
  const accessToken: string = token.body.access_token;
  const claims = JSON.parse(atob(accessToken.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/")));
  return { token: accessToken, userId: claims.sub, orgId: claims["https://stockroom.example/org"] };
}

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: any; // each tool has its own shape; the tests assert on it
};

// One stateless MCP request, sent to the Worker the way a client would send it.
export async function mcpRequest(token: string | undefined, method: string, params: Record<string, unknown>) {
  const name = (params.name ?? params.uri) as string | undefined;
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(name && { "Mcp-Name": name }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
}

// A client for one signed-in user.
export function clientFor(token: string) {
  async function rpc(method: string, params: Record<string, unknown>) {
    const response = await mcpRequest(token, method, params);
    expect(response.status).toBe(200);
    return ((await response.json()) as { result: any }).result;
  }
  // A client may get a JSON-RPC error instead of a result, so keep the whole body.
  async function rpcRaw(method: string, params: Record<string, unknown>) {
    const response = await mcpRequest(token, method, params);
    return (await response.json()) as { result?: any; error?: { message: string } };
  }
  const call = (name: string, args: Record<string, unknown>): Promise<ToolResult> =>
    rpc("tools/call", { name, arguments: args });
  return { rpc, rpcRaw, call };
}
