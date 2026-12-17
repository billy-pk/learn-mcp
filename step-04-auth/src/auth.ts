import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { fetchClientMetadataResource } from "./cimd-fetch.ts";

// The claim that carries the company the user chose when they connected. Namespaced, as RFC 9068
// asks for custom claims. Read it from the verified token, never from a tool argument.
export const ORG_CLAIM = "https://stockroom.example/org";

// Where the sign-in, company-picker and consent pages live (see pages.ts).
export const SIGN_IN_PATH = "/sign-in";
export const SELECT_COMPANY_PATH = "/select-company";
export const CONSENT_PATH = "/consent";

// Only what auth needs from the Worker's env. Naming it here, rather than using the generated Env,
// keeps the types from looping: Env is generated from cloudflare.config.ts, which imports this
// code, so a type that depends on Env cannot also be part of what the config imports.
export type AuthEnv = {
  DB: D1Database;
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
};

export function mcpResource(env: AuthEnv): string {
  return `${env.BETTER_AUTH_URL}/mcp`;
}

// The two Better Auth calls our hooks make. The hooks run inside betterAuth({...}) itself, so
// they cannot name `auth` without TypeScript losing track of its type. Declaring just these two
// calls, and filling them in after the instance exists, keeps the types (and the generated Env)
// from becoming circular.
type HookApi = {
  listOrganizations(input: { headers: Headers }): Promise<{ id: string }[]>;
  createOrganization(input: {
    body: { name: string; slug: string; userId: string };
  }): Promise<unknown>;
};

// Every user gets a company of their own, named after them. The name is shown to other people in
// the company, so an email address (which an app or a blank form field can pass in as the name) is
// never used for it.
//
// Slugs are unique. Sign-up uses a fixed one. The repair (see shouldRedirect) passes a suffix,
// because the first company may still exist and hold that slug: its membership row may never have
// been saved, or the user may have been removed from it. A removed user must not be put back, so
// the repair always makes a new company and never rejoins the old one.
async function createPersonalCompany(
  api: HookApi,
  user: { id: string; name?: string | null },
  slugSuffix = "",
) {
  const person = user.name && !user.name.includes("@") ? user.name : undefined;
  await api.createOrganization({
    body: {
      name: person ? `${person}'s company` : "My company",
      slug: `personal-${user.id.toLowerCase()}${slugSuffix}`,
      userId: user.id,
    },
  });
}

export function createAuth(env: AuthEnv) {
  let api: HookApi;
  const auth = betterAuth({
    // D1 holds users, sessions, companies, OAuth clients and signing keys. Nothing else.
    database: env.DB,
    // Must equal the deployed address: token issuer and redirect targets are built from it.
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    // People sign in with an email and a password on our own page.
    emailAndPassword: { enabled: true },
    // The jwt plugin's /token route would hand out session JWTs. Access tokens must come only
    // from the OAuth flow, so the route is switched off.
    disabledPaths: ["/token"],
    plugins: [
      // Signs the access tokens, and publishes the public keys at /api/auth/jwks.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants) and roles. creatorRole makes the person who creates a company an
      // admin, so this step has just two roles in use: admin and member.
      // Sign-up does not check that an email address is yours, so an invitation sent to an address
      // cannot be accepted until that address is verified. Nothing here verifies one yet, so for
      // now nobody can join a company this way, which is the safe side to be on.
      organization({ creatorRole: "admin", requireEmailVerificationOnInvitation: true }),

      // mcp() IS the OAuth server (it wraps oauthProvider, so never add oauthProvider as well).
      // It also serves the "protected resource" document clients use to find it.
      mcp({
        loginPage: SIGN_IN_PATH,
        consentPage: CONSENT_PATH,
        // The audience: tokens are minted for this URL only, and /mcp rejects any other (RFC 8707).
        resource: mcpResource(env),

        // After sign-in and before consent, the user picks which company this connection is for.
        postLogin: {
          page: SELECT_COMPANY_PATH,
          shouldRedirect: async ({ user, session, headers, isContinuation }) => {
            let companies = await api.listOrganizations({ headers });
            // The company made at sign-up can fail once (it runs in a hook). Without this, that user
            // would reach the company picker with nothing to pick, on every connection, for good.
            if (companies.length === 0) {
              await createPersonalCompany(api, user, `-${crypto.randomUUID()}`);
              companies = await api.listOrganizations({ headers });
            }
            // No valid active company yet: the user must pick one.
            const active = session.activeOrganizationId;
            if (!companies.some((c) => c.id === active)) return true;
            // Otherwise ask once, then let the flow continue.
            return !isContinuation;
          },
          // The chosen company is stored with the consent and handed to the claims below.
          consentReferenceId: ({ session }) => {
            const active = session.activeOrganizationId;
            return typeof active === "string" ? active : undefined;
          },
        },

        // Put the chosen company into the access token. No company, no token.
        customAccessTokenClaims: ({ referenceId }) => {
          if (!referenceId) throw new Error("Choose a company before connecting.");
          return { [ORG_CLAIM]: referenceId };
        },

        // Fallback for clients that cannot publish a metadata document: Dynamic Client
        // Registration. It is open on purpose (clients have no account yet). CIMD is tried first.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
      }),

      // Client ID Metadata Documents: the client's client_id is an HTTPS URL we download and
      // validate, so there is no registration step and nothing to store per client.
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],

    databaseHooks: {
      user: {
        create: {
          // A first sign-in creates the user's personal company, so every user always has one.
          after: (user) => createPersonalCompany(api, user),
        },
      },
    },
  });
  api = auth.api;
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
