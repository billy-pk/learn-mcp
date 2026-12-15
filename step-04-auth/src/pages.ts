import { CONSENT_PATH, SELECT_COMPANY_PATH, SIGN_IN_PATH } from "./auth.ts";

// The three small pages the OAuth flow sends the user to:
//   sign in -> choose company -> consent -> back to Claude or ChatGPT.
// They are plain HTML and a little script that calls Better Auth's own endpoints, so there is no
// front-end build to maintain. Page text is only ever written with textContent, never innerHTML,
// so nothing from the URL can turn into markup.

const STYLE = `
  body{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:4rem auto;padding:0 1rem;color:#1a1a1a}
  h1{font-size:1.4rem} label{display:block;margin:.8rem 0 .2rem} input{width:100%;padding:.5rem;box-sizing:border-box}
  button{margin:1rem .5rem 0 0;padding:.5rem 1rem;cursor:pointer} .err{color:#b00020;min-height:1.5rem}
  ul{padding:0;list-style:none} li button{width:100%;text-align:left}
`;

// Shared by every page: post JSON to Better Auth, then follow the redirect it returns.
const HELPERS = `
  const query = location.search.slice(1); // the signed OAuth query that Better Auth put on this URL
  const $ = (id) => document.getElementById(id);
  const fail = (msg) => { $('err').textContent = msg; };
  async function call(path, body) {
    const res = await fetch('/api/auth' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error_description || 'Something went wrong (' + res.status + ').');
    return data;
  }
  const follow = (data) => { location.href = data.url || data.redirectTo || '/'; };
  // Resume the OAuth flow Claude or ChatGPT started.
  const resume = (extra) => call('/oauth2/continue', { oauth_query: query, ...extra }).then(follow);
`;

function page(title: string, body: string, script: string): Response {
  // A fresh nonce lets only our own inline script run; the policy blocks everything else.
  const nonce = btoa(crypto.randomUUID());
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style nonce="${nonce}">${STYLE}</style></head><body><h1>${title}</h1>${body}
<p class="err" id="err" role="alert"></p>
<script nonce="${nonce}">${HELPERS}${script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // frame-ancestors stops another site framing these pages (clickjacking).
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "x-content-type-options": "nosniff",
    },
  });
}

const signIn = () =>
  page(
    "Sign in to Stockroom",
    `<form id="f"><label for="name">Name (new accounts only)</label><input id="name" autocomplete="name">
<label for="email">Email</label><input id="email" type="email" required autocomplete="email">
<label for="password">Password</label><input id="password" type="password" required minlength="8" autocomplete="current-password">
<button type="submit" id="in">Sign in</button><button type="button" id="up">Create account</button></form>`,
    `
  async function go(kind) {
    const email = $('email').value, password = $('password').value;
    try {
      // First get a session, then tell Better Auth to carry on with the authorization Claude or
      // ChatGPT started. It needs to be told WHY we are back, and a plain sign-in has no flag of its
      // own: "created" means a new account was just made, "selected" means an existing one signed in.
      if (kind === 'up') await call('/sign-up/email', { email, password, name: $('name').value || email.split('@')[0] });
      else await call('/sign-in/email', { email, password });
      if (!query) return fail('You are signed in. Go back to the app you were connecting and connect again.');
      await resume(kind === 'up' ? { created: true } : { selected: true });
    } catch (e) { fail(e.message); }
  }
  $('f').addEventListener('submit', (e) => { e.preventDefault(); go('in'); });
  $('up').addEventListener('click', () => { if ($('f').reportValidity()) go('up'); });
`,
  );

const selectCompany = () =>
  page(
    "Choose a company",
    `<p>Which company is this connection for?</p><ul id="list"></ul>`,
    `
  async function choose(id) {
    try {
      await call('/organization/set-active', { organizationId: id });
      await resume({ postLogin: true });
    } catch (e) { fail(e.message); }
  }
  fetch('/api/auth/organization/list').then((r) => r.json()).then((companies) => {
    if (!Array.isArray(companies) || companies.length === 0) return fail('You do not belong to a company yet.');
    // One company: no need to ask.
    if (companies.length === 1) return choose(companies[0].id);
    for (const c of companies) {
      const li = document.createElement('li'), b = document.createElement('button');
      b.textContent = c.name; b.addEventListener('click', () => choose(c.id));
      li.append(b); $('list').append(li);
    }
  }).catch((e) => fail(e.message));
`,
  );

const consent = () =>
  page(
    "Allow access?",
    `<p><strong id="client"></strong> wants to use your Stockroom notes on your behalf.</p>
<p id="where"></p><p id="warn" class="err"></p>
<p>It will be able to:</p><ul id="scopes"></ul><button id="yes">Allow</button><button id="no">Deny</button>`,
    `
  const params = new URLSearchParams(query);
  const clientId = params.get('client_id') || '';
  $('client').textContent = clientId || 'An app';
  // Where you are sent after you click Allow. This is the part worth reading: a look-alike app
  // can pick any name it likes, but it cannot make this address say claude.ai.
  try { $('where').textContent = 'After you allow, you will be sent to ' + new URL(params.get('redirect_uri')).host + '.'; }
  catch { $('where').textContent = ''; }
  // An app that identified itself with a web address (CIMD) can be traced to that address. One that
  // registered itself with a name of its own choosing cannot be checked, so say so.
  if (!clientId.startsWith('https://')) $('warn').textContent = 'This app registered itself, and its name is not verified. Only allow it if you started this connection yourself.';
  // The name the app gave for itself. Shown as text only, and never trusted as who it is.
  fetch('/api/auth/oauth2/public-client?client_id=' + encodeURIComponent(clientId))
    .then((r) => (r.ok ? r.json() : null))
    .then((c) => { if (c && c.client_name) $('client').textContent = c.client_name + ' (' + clientId + ')'; })
    .catch(() => {});
  for (const s of (params.get('scope') || '').split(' ').filter(Boolean)) {
    const li = document.createElement('li'); li.textContent = s; $('scopes').append(li);
  }
  async function answer(accept) {
    try { follow(await call('/oauth2/consent', { accept, oauth_query: query })); }
    catch (e) { fail(e.message); }
  }
  $('yes').addEventListener('click', () => answer(true));
  $('no').addEventListener('click', () => answer(false));
`,
  );

// Returns the page for a path, or undefined if it is not one of ours.
export function authPage(pathname: string): Response | undefined {
  if (pathname === SIGN_IN_PATH) return signIn();
  if (pathname === SELECT_COMPANY_PATH) return selectCompany();
  if (pathname === CONSENT_PATH) return consent();
  return undefined;
}
