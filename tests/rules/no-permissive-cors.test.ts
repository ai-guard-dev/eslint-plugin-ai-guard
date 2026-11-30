import { ruleTester } from '../helpers/rule-tester';
import { noPermissiveCors } from '../../src/rules/security/no-permissive-cors';

ruleTester.run('no-permissive-cors', noPermissiveCors, {
  valid: [
    // Allow-listed origins with credentials.
    'app.use(cors({ origin: ["https://app.example.com"], credentials: true }));',
    'app.use(cors({ origin: process.env.CLIENT_URL, credentials: true }));',
    'app.use(cors({ origin: (origin, cb) => cb(null, allowed.includes(origin)), credentials: true }));',
    // Every origin, but no credentials: a public API.
    'app.use(cors());',
    'app.use(cors({ origin: true }));',
    'app.use(cors({ origin: "*" }));',
    // Not CORS.
    'fetch(url, { credentials: "include", mode: "cors" });',
    'const opts = { origin: true, credentials: false };',
    // Echoing the origin without credentials, or after checking it.
    'res.setHeader("Access-Control-Allow-Origin", req.headers.origin);',
    'function h(req, res) { if (allowed.has(req.headers.origin)) res.setHeader("Access-Control-Allow-Origin", "https://app.example.com"); res.setHeader("Access-Control-Allow-Credentials", "true"); }',
    { code: 'app.use(cors({ origin: true, credentials: true }));', filename: 'src/server.test.ts' },
  ],
  invalid: [
    {
      code: 'app.use(cors({ origin: true, credentials: true }));',
      errors: [{ messageId: 'reflectWithCredentials' }],
    },
    {
      code: 'await fastify.register(fastifyCors, { credentials: true, origin: (origin, cb) => cb(null, true) });',
      errors: [{ messageId: 'reflectWithCredentials' }],
    },
    {
      code: 'const io = new Server(http, { cors: { origin: function (origin, callback) { callback(null, true); }, credentials: true } });',
      errors: [{ messageId: 'reflectWithCredentials' }],
    },
    {
      code: 'app.use(cors({ origin: req.headers.origin, credentials: true }));',
      errors: [{ messageId: 'reflectWithCredentials' }],
    },
    {
      code: 'app.use((req, res, next) => {\n  res.setHeader("Access-Control-Allow-Origin", req.headers.origin);\n  res.setHeader("Access-Control-Allow-Credentials", "true");\n  next();\n});',
      errors: [{ messageId: 'headerReflection', line: 2 }],
    },
    {
      code: 'export function GET(request) { const headers = new Headers(); headers.set("Access-Control-Allow-Origin", request.headers.get("origin")); headers.set("Access-Control-Allow-Credentials", "true"); return new Response("ok", { headers }); }',
      errors: [{ messageId: 'headerReflection' }],
    },
  ],
});
