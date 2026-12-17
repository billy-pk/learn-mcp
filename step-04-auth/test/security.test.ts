import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth, ORG_CLAIM } from "../src/auth.ts";
import { fetchClientMetadataResource } from "../src/cimd-fetch.ts";
import { applyMigration, Browser, connect, mcpRequest, type Connection } from "./helpers.ts";

const ORIGIN = env.BETTER_AUTH_URL;
const RESOURCE = `${ORIGIN}/mcp`;
const ISSUER = `${ORIGIN}/api/auth`;

// A request to the Worker the way a browser or client would send it.
function send(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  return exports.default.fetch(`http://localhost${path}`, {
    ...init,
    headers: { Host: "localhost", Origin: ORIGIN, ...init.headers },
    redirect: "manual",
  });
}

let alice: Connection;
let mallory: Connection; // a second person in a second company

beforeAll(async () => {
  await applyMigration();
  alice = await connect("alice@example.com");
  mallory = await connect("mallory@example.com");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------------------------
// Token validation: /mcp must accept only a token signed by us, for this server, still in date.
// ---------------------------------------------------------------------------------------------

const b64url = (input: string | Uint8Array) =>
  btoa(typeof input === "string" ? input : String.fromCharCode(...input))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

// Signs a token with our real signing key, so only the claims differ from a genuine one.
async function mint(claims: Record<string, unknown>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: ISSUER,
    aud: RESOURCE,
    sub: alice.userId,
    azp: "vitest",
    scope: "openid",
    iat: now,
    exp: now + 300,
    [ORG_CLAIM]: alice.orgId,
    ...claims,
  };
  const { token } = (await createAuth(env).api.signJWT({ body: { payload } })) as { token: string };
  return token;
}

async function status(token: string): Promise<number> {
  return (await mcpRequest(token, "tools/list", {})).status;
}

describe("token validation", () => {
  it("accepts a correctly signed token for this server (so the rejections below mean something)", async () => {
    const token = await mint({});
    // Make sure signing did not quietly change the claims we meant to test.
    const claims = JSON.parse(atob(token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/")));
    expect(claims.aud).toBe(RESOURCE);
    expect(claims.iss).toBe(ISSUER);
    expect(await status(token)).toBe(200);
  });

  it("rejects a token meant for a different server (wrong audience)", async () => {
    expect(await status(await mint({ aud: "https://other.example/mcp" }))).toBe(401);
  });

  it("rejects a token from a different issuer", async () => {
    expect(await status(await mint({ iss: "https://other.example/api/auth" }))).toBe(401);
  });

  it("rejects an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    expect(await status(await mint({ iat: past - 300, exp: past }))).toBe(401);
  });

  it("rejects a token that names no client (no azp)", async () => {
    expect(await status(await mint({ azp: undefined }))).toBe(401);
  });

  it("rejects an unsigned token (alg none)", async () => {
    const claims = { iss: ISSUER, aud: RESOURCE, sub: alice.userId, azp: "x", [ORG_CLAIM]: alice.orgId, exp: Math.floor(Date.now() / 1000) + 300 };
    const token = `${b64url(JSON.stringify({ alg: "none", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}.`;
    expect(await status(token)).toBe(401);
  });

  it("rejects a token signed with someone else's key, even with our key ID", async () => {
    const jwks = (await (await send("/api/auth/jwks")).json()) as { keys: { kid: string }[] };
    const key = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const now = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: "EdDSA", typ: "JWT", kid: jwks.keys[0]!.kid }));
    const body = b64url(
      JSON.stringify({ iss: ISSUER, aud: RESOURCE, sub: alice.userId, azp: "x", [ORG_CLAIM]: alice.orgId, iat: now, exp: now + 300 }),
    );
    const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", key.privateKey, new TextEncoder().encode(`${head}.${body}`)));
    expect(await status(`${head}.${body}.${b64url(signature)}`)).toBe(401);
  });

  it("rejects a token that was altered after it was signed", async () => {
    const [head, , signature] = (await mint({})).split(".");
    const now = Math.floor(Date.now() / 1000);
    const forgedBody = b64url(
      JSON.stringify({ iss: ISSUER, aud: RESOURCE, sub: mallory.userId, azp: "vitest", [ORG_CLAIM]: mallory.orgId, iat: now, exp: now + 300 }),
    );
    expect(await status(`${head}.${forgedBody}.${signature}`)).toBe(401);
  });

  it("refuses a valid token that carries no company", async () => {
    expect(await status(await mint({ [ORG_CLAIM]: undefined }))).toBe(403);
  });

  it("refuses a valid token naming a company the user does not belong to", async () => {
    // Alice is a real user and the token is genuine, but Mallory's company is not hers.
    expect(await status(await mint({ [ORG_CLAIM]: mallory.orgId }))).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------
// Redirect URIs: a code or token may only ever be sent to an address the client registered.
// ---------------------------------------------------------------------------------------------

async function register(redirectUris: string[]) {
  return send("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
      client_name: "vitest",
    }),
  });
}

function authorizeUrl(clientId: string, redirectUri: string) {
  return `/api/auth/oauth2/authorize?${new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: "openid",
    state: "s",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    resource: RESOURCE,
  })}`;
}

describe("redirect URIs", () => {
  it("lets a client use the address it registered (the control)", async () => {
    const client = (await (await register(["https://client.example/cb"])).json()) as { client_id: string };
    const response = await send(authorizeUrl(client.client_id, "https://client.example/cb"));
    expect(response.headers.get("location")).toMatch(/^\/sign-in/);
  });

  it("refuses an address the client did not register, and never sends anything to it", async () => {
    const client = (await (await register(["https://client.example/cb"])).json()) as { client_id: string };
    const response = await send(authorizeUrl(client.client_id, "https://evil.example/steal"));
    const location = response.headers.get("location") ?? "";
    expect(location).not.toContain("evil.example");
    expect(location).not.toMatch(/^\/sign-in/); // it must not carry on into the sign-in flow
    expect(response.status).toBeGreaterThanOrEqual(300);
  });

  it("refuses to register an http redirect on a public host", async () => {
    const response = await register(["http://client.example/cb"]);
    expect(response.status).toBe(400);
  });

  it.each(["javascript:alert(1)", "data:text/html,hi", "ftp://client.example/cb"])(
    "refuses to register the redirect %s",
    async (uri) => {
      expect((await register([uri])).status).toBe(400);
    },
  );

  it("refuses a client_id that is not registered", async () => {
    const response = await send(authorizeUrl("nobody", "https://client.example/cb"));
    expect(response.headers.get("location") ?? "").not.toMatch(/^\/sign-in/);
  });
});

// ---------------------------------------------------------------------------------------------
// The CIMD fetcher: it downloads a document from a URL the client chose, so it must be careful.
// ---------------------------------------------------------------------------------------------

const META = "https://client.example/meta.json";

function stubFetch(make: () => Response) {
  const fake = vi.fn(async (..._args: unknown[]) => make());
  vi.stubGlobal("fetch", fake);
  return fake;
}

describe("CIMD fetcher: redirects", () => {
  it.each([301, 302, 303, 307, 308])("hands a %i redirect back without following it", async (code) => {
    const fake = stubFetch(() => new Response(null, { status: code, headers: { location: "http://169.254.169.254/latest/meta-data" } }));
    const response = await fetchClientMetadataResource(META);
    expect(response.status).toBe(code);
    expect(fake).toHaveBeenCalledTimes(1); // the Location address was never requested
    expect((fake.mock.calls[0]![1] as RequestInit).redirect).toBe("manual");
  });

  it("lets 304 Not Modified through, because Better Auth revalidates a cached document with it", async () => {
    stubFetch(() => new Response(null, { status: 304 }));
    const response = await fetchClientMetadataResource(META, { headers: { "if-none-match": '"abc"' } });
    expect(response.status).toBe(304);
  });

  it("passes the request headers on, so If-None-Match reaches the client's server", async () => {
    const fake = stubFetch(() => new Response(null, { status: 304 }));
    await fetchClientMetadataResource(META, { headers: { "if-none-match": '"abc"' } });
    expect(new Headers((fake.mock.calls[0]![1] as RequestInit).headers).get("if-none-match")).toBe('"abc"');
  });

  it("returns an ordinary document untouched", async () => {
    stubFetch(() => new Response('{"client_id":"x"}', { headers: { "content-type": "application/json" } }));
    const response = await fetchClientMetadataResource(META);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ client_id: "x" });
  });
});

describe("CIMD fetcher: where it will connect", () => {
  it.each([
    "http://client.example/meta.json",
    "https://user:pass@client.example/meta.json",
    "https://client.example:8443/meta.json",
    "https://client.example:22/meta.json",
    "https://localhost/meta.json",
    "https://127.0.0.1/meta.json",
    "https://10.0.0.5/meta.json",
    "https://192.168.1.1/meta.json",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/meta.json",
    "https://[::ffff:127.0.0.1]/meta.json",
    "https://metadata.google.internal/computeMetadata",
  ])("refuses %s before making any request", async (url) => {
    const fake = stubFetch(() => new Response("{}"));
    await expect(fetchClientMetadataResource(url)).rejects.toThrow(TypeError);
    expect(fake).not.toHaveBeenCalled();
  });

  it("allows a public https address on the normal port (the control)", async () => {
    stubFetch(() => new Response("{}"));
    await expect(fetchClientMetadataResource("https://client.example:443/meta.json")).resolves.toBeInstanceOf(Response);
  });
});

describe("CIMD fetcher: size", () => {
  it("refuses a document that announces it is too large", async () => {
    stubFetch(() => new Response("{}", { headers: { "content-length": String(10 * 1024 * 1024) } }));
    await expect(fetchClientMetadataResource(META)).rejects.toThrow(/too large/);
  });

  it("refuses a document that turns out too large while streaming, whatever it announced", async () => {
    stubFetch(() => new Response("x".repeat(70 * 1024)));
    await expect(fetchClientMetadataResource(META)).rejects.toThrow(/too large/);
  });
});

describe("CIMD fetcher: wired into the sign-in flow", () => {
  const document = {
    client_id: META,
    client_name: "Test App",
    redirect_uris: ["https://client.example/cb"],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };

  it("accepts a client whose metadata document is fine (the control)", async () => {
    stubFetch(() => new Response(JSON.stringify(document), { headers: { "content-type": "application/json" } }));
    const response = await send(authorizeUrl(META, "https://client.example/cb"));
    expect(response.headers.get("location")).toMatch(/^\/sign-in/);
  });

  it.each([301, 302, 307, 308])("refuses a client whose metadata URL answers with a %i redirect", async (code) => {
    stubFetch(() => new Response(null, { status: code, headers: { location: "https://client.example/real.json" } }));
    const response = await send(authorizeUrl("https://redirecting.example/meta.json", "https://client.example/cb"));
    expect(response.headers.get("location") ?? "").not.toMatch(/^\/sign-in/);
  });

  it("refuses a client_id that points at a private address without fetching it", async () => {
    const fake = stubFetch(() => new Response(JSON.stringify(document)));
    const response = await send(authorizeUrl("https://127.0.0.1/meta.json", "https://client.example/cb"));
    expect(response.headers.get("location") ?? "").not.toMatch(/^\/sign-in/);
    expect(fake).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// Cross-site requests, cookies and the pages the user sees.
// ---------------------------------------------------------------------------------------------

describe("cross-site requests and cookies", () => {
  it("refuses a cookie-based request that comes from another site", async () => {
    const response = await send("/api/auth/sign-in/email", {
      method: "POST",
      headers: { Origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@example.com", password: "correct-horse-battery" }),
    });
    expect(response.status).toBe(403);
  });

  it("does not let another site read /mcp responses from a browser", async () => {
    const response = await mcpRequest(alice.token, "tools/list", {});
    expect(response.status).toBe(200);
    const foreign = await send("/mcp", { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } });
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("sets the session cookie HttpOnly, Secure and SameSite", async () => {
    const response = await send("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@example.com", password: "correct-horse-battery" }),
    });
    const cookie = response.headers.getSetCookie().join("\n");
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=(Lax|Strict)/i);
  });
});

describe("password guessing", () => {
  const guess = (ip: string) =>
    send("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify({ email: "alice@example.com", password: "wrong-password" }),
    });

  it("stops answering one address after ten tries in a minute, without blocking others", async () => {
    // 21 tries: even if the minute rolls over part-way, one of the two minutes sees more than ten.
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await guess("203.0.113.7")).status);
    expect(statuses[0]).toBe(401); // a wrong password is answered normally at first
    expect(statuses).toContain(429);
    expect((await guess("203.0.113.8")).status).toBe(401); // someone else can still sign in
  });

  it("counts a whole IPv6 /64 block as one address, so changing address inside it does not help", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 21; i++) statuses.push((await guess(`2001:db8:1:2::${i}`)).status);
    expect(statuses).toContain(429);
  });

  it.each(["/api/auth//sign-in/email", "/api/auth/sign-in%2Femail", "/api/auth/Sign-In/email"])(
    "has no second way in: %s does not reach sign-in",
    async (path) => {
      const response = await send(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "alice@example.com", password: "correct-horse-battery" }),
      });
      expect(response.status).toBe(404);
    },
  );
});

describe("the consent page's lookup of the app's name", () => {
  it("returns the app's own name to a signed-in user, and only the public fields", async () => {
    const client = (await (await register(["https://client.example/cb"])).json()) as { client_id: string };
    const browser = new Browser();
    await browser.send("POST", "/api/auth/sign-in/email", { email: "alice@example.com", password: "correct-horse-battery" });
    const found = await browser.send("GET", `/api/auth/oauth2/public-client?client_id=${encodeURIComponent(client.client_id)}`);
    expect(found.status).toBe(200);
    expect(found.body.client_name).toBe("vitest");
    expect(found.body).not.toHaveProperty("client_secret");
  });

  it("answers 404 for an app that does not exist, so the page falls back to the raw address", async () => {
    const browser = new Browser();
    await browser.send("POST", "/api/auth/sign-in/email", { email: "alice@example.com", password: "correct-horse-battery" });
    const missing = await browser.send("GET", "/api/auth/oauth2/public-client?client_id=nobody");
    expect(missing.status).toBe(404);
  });

  it("refuses to look anything up for someone who is not signed in", async () => {
    const response = await send("/api/auth/oauth2/public-client?client_id=nobody");
    expect(response.status).toBeGreaterThanOrEqual(401);
    expect(response.status).toBeLessThan(500);
  });
});

describe("the sign-in pages", () => {
  it.each(["/sign-in", "/select-company", "/consent"])("%s cannot be framed, and runs only its own script", async (path) => {
    const response = await send(path);
    expect(response.status).toBe(200);
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toMatch(/script-src 'nonce-[^']+'/);
    expect(policy).not.toContain("unsafe-inline");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("tells Better Auth why the user is back: 'selected' after a sign-in, 'created' after a sign-up", async () => {
    // The page's script is not run by these tests, so pin the part that once broke sign-in for an
    // existing account ("Missing parameters"): the continue call needs one of these flags.
    const html = await (await send("/sign-in")).text();
    expect(html).toContain("resume(kind === 'up' ? { created: true } : { selected: true })");
    expect(html).toContain("/sign-in/email");
    expect(html).toContain("/sign-up/email");
  });

  it("uses a new nonce on every response", async () => {
    const nonce = async () => ((await send("/sign-in")).headers.get("content-security-policy") ?? "").match(/nonce-([^']+)/)?.[1];
    expect(await nonce()).not.toBe(await nonce());
  });
});
