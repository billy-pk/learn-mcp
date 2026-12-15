import { isPublicRoutableHost } from "@better-auth/core/utils/host";

// When Claude or ChatGPT connects, our auth server downloads that client's "Client ID Metadata
// Document" from a URL the client chose. A hostile client could point it at an internal address,
// so this fetcher only allows public HTTPS hosts, never follows redirects, and caps time and size.
// Better Auth's own fetcher uses node:dns and node:https, which a Worker does not have.
// (Cloudflare's network already refuses to connect a Worker to private addresses, which covers the
// DNS-rebinding case the Node version pins against.)

const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== "https:") throw new TypeError("metadata URL must use https");
  if (url.username || url.password) throw new TypeError("metadata URL must not carry credentials");
  if (!isPublicRoutableHost(url.hostname)) throw new TypeError("metadata host is not public");
  // A metadata document lives on the normal HTTPS port. Refusing others stops the server being
  // used to probe other services (SSH, databases) on a public host.
  if (url.port !== "" && url.port !== "443") throw new TypeError("metadata URL must use port 443");

  const signal = AbortSignal.any([
    AbortSignal.timeout(TIMEOUT_MS),
    ...(init?.signal ? [init.signal] : []),
  ]);
  // redirect: "manual" hands any 3xx back to the caller instead of following it. Better Auth
  // treats a redirect as a failure, and lets 304 Not Modified through for cache revalidation.
  const response = await fetch(url, { ...init, redirect: "manual", signal });

  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) throw new TypeError("metadata document is too large");
  if (!response.body) return response;

  // Read at most MAX_BYTES, because content-length can be missing or wrong.
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new TypeError("metadata document is too large");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
