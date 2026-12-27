const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server');

const livekitService = {
  async createParticipantToken() { return { token: 't', url: 'ws://x' }; },
  async muteParticipantAudio() { return { mutedTracks: 1 }; },
  async removeParticipant() {},
  async deleteRoom() {},
};

test('roles, waiting room, removal, capacity and end', async (t) => {
  const server = createApp({ sessionSecret: 'test-secret', livekitService }).listen(0);
  t.after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/meetings`;

  async function call(path, { method = 'POST', token, body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  }

  const host = (await call('', { body: { name: 'Host', maxParticipants: 3 } })).data;
  const code = `/${host.code}`;
  const join = async (name) => (await call(`${code}/join`, { body: { name } })).data;
  const a = await join('A');
  const b = await join('B');
  const c = await join('C');

  assert.equal((await call(`${code}/token`, { token: a.token })).status, 403);
  for (const p of [a, b]) {
    assert.equal((await call(`${code}/waiting/${p.self.id}/approve`, { token: host.token })).status, 200);
  }
  assert.equal((await call(`${code}/waiting/${c.self.id}/approve`, { token: host.token })).status, 409);

  const role = (token, id) => call(`${code}/participants/${id}/role`, { method: 'PATCH', token, body: { role: 'admin' } });
  assert.equal((await call(`${code}/messages`, { token: c.token, body: { text: 'hi' } })).status, 403);
  assert.equal((await call(`${code}/messages`, { token: a.token, body: { text: 'hi' } })).status, 201);
  const seen = (await call(`${code}/state`, { method: 'GET', token: b.token })).data.messages;
  assert.equal(seen[0].text, 'hi');
  assert.equal((await role(b.token, a.self.id)).status, 403);
  assert.equal((await role(host.token, a.self.id)).status, 200);
  assert.equal((await call(`${code}/participants/${host.self.id}/remove`, { token: a.token })).status, 403);
  assert.equal((await call(`${code}/end`, { token: a.token })).status, 403);
  assert.equal((await call(`${code}/participants/${b.self.id}/remove`, { token: a.token })).status, 200);
  assert.equal((await call(`${code}/join`, { token: b.token, body: { name: 'B' } })).status, 403);
  assert.equal((await call(`${code}/state`, { method: 'GET', token: `${a.token}x` })).status, 401);
  assert.equal((await call(`${code}/end`, { token: host.token })).status, 200);
  assert.equal((await call(`${code}/join`, { body: { name: 'D' } })).status, 410);
});

test('private chat and files stay private; quiz hides answer', async (t) => {
  const server = createApp({ sessionSecret: 's', livekitService }).listen(0);
  t.after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/meetings`;
  const call = async (path, token, body, type = 'application/json') => {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': type, ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && (type === 'application/json' ? JSON.stringify(body) : body),
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const host = (await call('', null, { name: 'H' })).data;
  const c = `/${host.code}`;
  const [a, b] = [(await call(`${c}/join`, null, { name: 'A' })).data, (await call(`${c}/join`, null, { name: 'B' })).data];
  for (const p of [a, b]) await call(`${c}/waiting/${p.self.id}/approve`, host.token, {});
  await call(`${c}/messages`, a.token, { text: 'secret', to: host.self.id });
  await call(`${c}/files?name=n.txt&to=${host.self.id}`, a.token, Buffer.from('x'), 'application/octet-stream');
  const seen = (await call(`${c}/state`, host.token)).data.messages;
  assert.equal(seen.length, 2);
  assert.equal((await call(`${c}/state`, b.token)).data.messages.length, 0);
  assert.equal((await call(`${c}/files/${seen[1].file.id}`, b.token)).status, 404);
  assert.equal((await call(`${c}/board`, b.token, { pts: [[0, 0]] })).status, 403);
  await call(`${c}/quiz`, host.token, { question: 'q', options: ['1', '2'], correct: 1 });
  assert.equal((await call(`${c}/state`, b.token)).data.quiz.correct, null);
});
