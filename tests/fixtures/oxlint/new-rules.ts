// Oxlint parity cases for the rules added after 1.4.7. Each rule fires once.
// The parity script's corpus package.json declares react-router-dom ^6 and jsonwebtoken.
import { useHistory } from 'react-router-dom';
import jwt from 'jsonwebtoken';

declare function cors(options: object): unknown;

// no-stale-api: useHistory was removed in React Router 6.
export const legacyHistory = useHistory;

// no-unvalidated-cast
export async function loadUser(res: Response): Promise<unknown> {
  return (await res.json()) as { id: string };
}

// no-insecure-random
export const resetToken = Math.random().toString(36).slice(2);

// no-jwt-decode-as-verify
export const claims = jwt.decode('header.payload.signature');

// no-permissive-cors
export const corsMiddleware = cors({ origin: true, credentials: true });
