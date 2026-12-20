import { ruleTester } from '../helpers/rule-tester';
import { requireAuthzCheck } from '../../src/rules/security/require-authz-check';

ruleTester.run('require-authz-check (Hono and user variables)', requireAuthzCheck, {
  valid: [
    // Ownership compared with the user Hono's auth middleware set
    `api.delete('/posts/:id', async (c) => {
      const post = await db.post.findUnique({ where: { id: c.req.param('id') } });
      if (post.authorId !== c.get('user').id) return c.json({ error: 'forbidden' }, 403);
      await db.post.delete({ where: { id: post.id } });
    });`,
    // The user read into a variable first
    `api.put('/posts/:postId', async (c) => {
      const user = c.get('user');
      const post = await db.post.findUnique({ where: { id: c.req.param('postId') } });
      if (post.authorId !== user.id) return c.json({}, 403);
    });`,
    `api.patch('/docs/:id', async (c) => {
      const { sub } = c.get('jwtPayload');
      const doc = await getDoc(c.req.param('id'));
      if (doc.ownerId !== sub) return c.json({}, 403);
    });`,
    // Express: the user read into a variable
    `router.delete('/posts/:id', async (req, res) => {
      const user = req.user;
      const post = await Post.findById(req.params.id);
      if (post.owner.toString() !== user.id) return res.sendStatus(403);
    });`,
    // A param that is not an id
    `api.get('/posts/:slug', async (c) => c.json(await getPost(c.req.param('slug'))));`,
  ],
  invalid: [
    {
      code: `api.delete('/posts/:id', async (c) => {
        await db.post.delete({ where: { id: c.req.param('id') } });
        return c.json({ ok: true });
      });`,
      errors: [{ messageId: 'missingAuthz' }],
    },
    {
      code: `app.put('/users/:userId', async (c) => {
        const { userId } = c.req.param();
        await db.user.update({ where: { id: userId }, data: await c.req.json() });
        return c.json({});
      });`,
      errors: [{ messageId: 'missingAuthz' }],
    },
  ],
});

// Found on honojs/examples (stytch-auth): scoping the query to the user is an ownership check.
ruleTester.run('require-authz-check (user-scoped queries)', requireAuthzCheck, {
  valid: [
    `TodoAPI.delete('/todos/:id', authenticate(), async (c) => {
      const { user_id } = Consumer.getStytchSession(c);
      const todos = await todoService(c.env, user_id).delete(c.req.param().id);
      return c.json({ todos });
    });`,
    `router.delete('/posts/:id', async (req, res) => {
      await Post.findOneAndDelete({ _id: req.params.id, author: req.user._id });
      res.sendStatus(204);
    });`,
    `api.put('/posts/:id', async (c) => {
      const session = await auth();
      await db.post.update({ where: { id: c.req.param('id'), authorId: session.user.id }, data: {} });
      return c.json({});
    });`,
  ],
  invalid: [
    {
      // Logging the user or echoing it in the response does not scope anything
      code: `router.get('/posts/:id', async (req, res) => {
        console.log(req.user.id);
        res.json({ post: await Post.findById(req.params.id), viewer: req.user.id });
      });`,
      errors: [{ messageId: 'missingAuthz' }],
    },
  ],
});

// Found on honojs/examples (basic): an id that is only echoed back reads no resource.
ruleTester.run('require-authz-check (id only echoed)', requireAuthzCheck, {
  valid: [
    `app.get('/entry/:id', (c) => {
      const id = c.req.param('id');
      return c.text('Your ID is ' + id);
    });`,
    `app.get('/entry/:id', (req, res) => {
      res.send(\`Your ID is \${req.params.id}\`);
    });`,
  ],
  invalid: [
    {
      code: `app.get('/post/:id', (c) => {
        const id = c.req.param('id');
        const post = getPost(id);
        return c.html(render(post));
      });`,
      errors: [{ messageId: 'missingAuthz' }],
    },
    {
      code: `app.get('/post/:id', (req, res) => {
        const { id } = req.params;
        res.json(store[id]);
      });`,
      errors: [{ messageId: 'missingAuthz' }],
    },
  ],
});
