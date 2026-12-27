/* Google sign-in, server side. The page sends Google's one-time code plus its PKCE verifier; the server trades them,
   with the client secret, for an ID token straight from Google's token endpoint over TLS. A token received that way
   can be trusted without checking its signature (OpenID Connect Core 3.1.3.7), but its issuer, audience and expiry
   are still checked here. Only `sub` is used: the page asks for the `openid` scope alone, so there is no email or name. */
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REDIRECTS = new Set(['https://pokehoops.net/auth/google', 'https://dev.pokehoops.net/auth/google']);
export const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/; // RFC 7636: 43-128 unreserved characters

/* The Google account id (`sub`) in an ID token, or null if the token isn't for this app, has expired or is malformed. */
export function googleSubject(idToken: unknown, clientId: string, nowSeconds: number): string | null {
  if (typeof idToken !== 'string' || !clientId) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  let claims: Record<string, unknown>;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    claims = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
  } catch { return null; }
  if (!claims || typeof claims !== 'object') return null;
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') return null;
  if (claims.aud !== clientId || (claims.azp !== undefined && claims.azp !== clientId)) return null;
  if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds) return null;
  if (typeof claims.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(claims.sub)) return null;
  return claims.sub;
}
