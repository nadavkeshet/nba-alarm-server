// The one place the app builds requests to its own server. Each helper takes a
// path such as '/settings/teams' and returns the raw fetch Response, so callers
// keep their own status checks and JSON handling.

import { SERVER_URL } from '../config';

/** Absolute URL for a server path ('/games?date=...'). */
export function apiUrl(path: string): string {
  return `${SERVER_URL}${path}`;
}

/** GET a server path. Pass `signal` to make the request abortable. */
export function apiGet(path: string, init?: { signal?: AbortSignal }): Promise<Response> {
  return fetch(apiUrl(path), init);
}

/** POST a JSON body to a server path. */
export function apiPostJson(path: string, body: unknown): Promise<Response> {
  return fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** DELETE a server path. */
export function apiDelete(path: string): Promise<Response> {
  return fetch(apiUrl(path), { method: 'DELETE' });
}
