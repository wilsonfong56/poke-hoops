import { describe, expect, it } from 'vitest';
import { googleSubject } from '../src/google';

const CLIENT = 'abc.apps.googleusercontent.com';
const b64url = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const token = (claims: object) => `${b64url({ alg: 'RS256' })}.${b64url(claims)}.sig`;
const good = { iss: 'https://accounts.google.com', aud: CLIENT, azp: CLIENT, sub: '1234567890', exp: 2000 };

describe('Google ID token checks', () => {
  it('returns the account id from a token for this app', () => {
    expect(googleSubject(token(good), CLIENT, 1000)).toBe('1234567890');
    expect(googleSubject(token({ ...good, iss: 'accounts.google.com', azp: undefined }), CLIENT, 1000)).toBe('1234567890');
  });
  it('refuses another issuer, another app, or an expired token', () => {
    expect(googleSubject(token({ ...good, iss: 'https://evil.example' }), CLIENT, 1000)).toBeNull();
    expect(googleSubject(token({ ...good, aud: 'other.apps.googleusercontent.com' }), CLIENT, 1000)).toBeNull();
    expect(googleSubject(token({ ...good, azp: 'other' }), CLIENT, 1000)).toBeNull();
    expect(googleSubject(token(good), CLIENT, 2000)).toBeNull();
  });
  it('refuses malformed tokens and missing account ids', () => {
    for (const bad of [undefined, 42, '', 'a.b', 'a.!!!.c', token({ ...good, sub: '' }), token({ ...good, sub: 7 }), token({ ...good, exp: '3000' })]) {
      expect(googleSubject(bad, CLIENT, 1000)).toBeNull();
    }
    expect(googleSubject(token(good), '', 1000)).toBeNull();
  });
});
