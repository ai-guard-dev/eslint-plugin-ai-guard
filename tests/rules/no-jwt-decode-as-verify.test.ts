import { ruleTester } from '../helpers/rule-tester';
import { noJwtDecodeAsVerify } from '../../src/rules/security/no-jwt-decode-as-verify';

ruleTester.run('no-jwt-decode-as-verify', noJwtDecodeAsVerify, {
  valid: [
    "import jwt from 'jsonwebtoken'; const user = jwt.verify(token, process.env.JWT_SECRET);",
    // decode next to verify: reading the header or exp after (or before) verifying.
    "import jwt from 'jsonwebtoken'; const { header } = jwt.decode(token, { complete: true }); const user = jwt.verify(token, keys[header.kid]);",
    "import { decode, verify } from 'jsonwebtoken'; const exp = decode(t).exp; verify(t, secret);",
    "const jwt = require('jsonwebtoken'); jwt.verify(t, s); const p = jwt.decode(t);",
    // Other libraries' decode, and client-side decoding for display.
    "import { jwtDecode } from 'jwt-decode'; const claims = jwtDecode(token);",
    "import base64 from 'base-64'; base64.decode(s);",
    "const decoded = decode(token);",
    // Tests decode freely.
    { code: "import jwt from 'jsonwebtoken'; const p = jwt.decode(t);", filename: 'src/auth.test.ts' },
  ],
  invalid: [
    {
      code: "import jwt from 'jsonwebtoken';\nexport function requireUser(req) { const user = jwt.decode(req.headers.authorization.slice(7)); if (!user) throw new Error('401'); return user; }",
      errors: [{ messageId: 'decodeWithoutVerify', line: 2 }],
    },
    {
      code: "import * as jwt from 'jsonwebtoken'; const payload = jwt.decode(token);",
      errors: [{ messageId: 'decodeWithoutVerify' }],
    },
    {
      code: "import { decode as readToken } from 'jsonwebtoken'; const { role } = readToken(token);",
      errors: [{ messageId: 'decodeWithoutVerify' }],
    },
    {
      code: "const { decode } = require('jsonwebtoken'); const p = decode(token);",
      errors: [{ messageId: 'decodeWithoutVerify' }],
    },
  ],
});
