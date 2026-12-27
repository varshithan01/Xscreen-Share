const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'xcreen-'));
process.on('exit', () => fs.rmSync(DIR, { recursive: true, force: true }));
['SIGINT', 'SIGTERM'].forEach((s) => process.once(s, () => process.exit()));
// Safety cap so one meeting cannot fill the disk.
const MAX_TOTAL = (Number(process.env.MAX_STORAGE_GB) || 5) * 1024 ** 3;

const CHUNK = 9 * 1024 * 1024;
const EMOJIS = ['👍', '👏', '❤️', '😂', '😮', '🎉', '✅', '❓'];

function extras(m) {
  m.extra = m.extra || { files: new Map(), uploads: new Map(), bytes: 0, reactions: [], n: 0, board: [], rev: 0, open: false, quiz: null };
  return m.extra;
}
const isStaff = (p) => p.role === 'host' || p.role === 'admin';
const canSee = (msg, p) => !msg.to || msg.to === p.id || msg.senderId === p.id;

function addExtras(state, m, me) {
  if (me.status !== 'admitted' || m.ended) return state;
  const x = extras(m);
  state.messages = m.messages.filter((msg) => canSee(msg, me));
  state.hands = [...m.participantsById.values()].filter((p) => p.status === 'admitted' && p.hand).map((p) => ({ id: p.id, name: p.name }));
  state.reactions = x.reactions.filter((r) => Date.now() - r.at < 6000);
  state.board = { rev: x.rev, count: x.board.length, open: x.open, canDraw: x.open || isStaff(me) };
  const q = x.quiz;
  state.quiz = q && {
    id: q.id, question: q.question, options: q.options, closed: q.closed,
    mine: q.answers.get(me.id) ?? null,
    correct: q.closed || isStaff(me) ? q.correct : null,
    counts: q.closed || isStaff(me) ? q.options.map((_, i) => [...q.answers.values()].filter((a) => a === i).length) : null,
  };
  return state;
}

function cleanupFiles(meeting) {
  const x = extras(meeting);
  for (const file of [...x.files.values(), ...x.uploads.values()]) fs.rmSync(file.path, { force: true });
  x.files.clear();
  x.uploads.clear();
  x.bytes = 0;
}

function registerFeatures(app, requireSession) {
  const tickets = new Map();
  const base = '/api/meetings/:code';
  const fail = (res, status, error) => res.status(status).json({ error });
  const active = (req, res, next) =>
    req.participant.status === 'admitted' && !req.meeting.ended ? next() : fail(res, 403, 'Not in this meeting');
  const staff = (req, res, next) => (isStaff(req.participant) ? next() : fail(res, 403, 'Host or admin only'));
  const use = [requireSession, active];

  function post(meeting, me, to, extra) {
    const target = to ? meeting.participantsById.get(to) : null;
    if (to && (!target || target.status !== 'admitted')) return 'Recipient not found';
    meeting.messages.push({
      id: meeting.nextMessageId++, senderId: me.id, name: me.name,
      to: target ? target.id : null, toName: target ? target.name : null, sentAt: Date.now(), ...extra,
    });
    if (meeting.messages.length > 100) meeting.messages.shift();
    return null;
  }

  app.post(`${base}/messages`, use, (req, res) => {
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 2000) return fail(res, 400, 'Message must be 1-2000 characters');
    const error = post(req.meeting, req.participant, req.body.to, { text });
    return error ? fail(res, 404, error) : res.status(201).json({ ok: true });
  });

  // Files arrive in chunks and are written to disk, so size is limited only by storage.
  app.post(`${base}/files`, use, express.raw({ type: 'application/octet-stream', limit: CHUNK }), (req, res) => {
    const x = extras(req.meeting);
    const key = `${req.participant.id}:${String(req.query.upload || crypto.randomUUID())}`;
    const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    let up = x.uploads.get(key);
    if (!up) {
      const name = String(req.query.name || 'file').replace(/[\\/\r\n"]/g, '_').slice(0, 120);
      up = { name, size: 0, path: path.join(DIR, crypto.randomUUID()) };
      x.uploads.set(key, up);
    }
    if (x.bytes + chunk.length > MAX_TOTAL) return fail(res, 413, 'Meeting file storage is full');
    fs.appendFileSync(up.path, chunk);
    up.size += chunk.length;
    x.bytes += chunk.length;
    if (req.query.last === '0') return res.json({ ok: true });
    x.uploads.delete(key);
    const id = crypto.randomUUID();
    const error = post(req.meeting, req.participant, req.query.to, { text: '', file: { id, name: up.name } });
    if (error) {
      fs.rmSync(up.path, { force: true });
      x.bytes -= up.size;
      return fail(res, 404, error);
    }
    x.files.set(id, up);
    return res.status(201).json({ ok: true });
  });

  app.get(`${base}/files/:id`, use, (req, res) => {
    const msg = req.meeting.messages.find((m) => m.file && m.file.id === req.params.id);
    const file = msg && canSee(msg, req.participant) && extras(req.meeting).files.get(req.params.id);
    if (!file) return fail(res, 404, 'File not found');
    const ticket = crypto.randomUUID();
    tickets.set(ticket, file);
    setTimeout(() => tickets.delete(ticket), 60000).unref();
    return res.json({ url: `/api/download/${ticket}` });
  });

  app.get('/api/download/:ticket', (req, res) => {
    const file = tickets.get(req.params.ticket);
    if (!file) return fail(res, 404, 'Link expired');
    return res.download(file.path, file.name);
  });

  app.post(`${base}/hand`, use, (req, res) => {
    req.participant.hand = Boolean(req.body.up);
    res.json({ ok: true });
  });

  app.post(`${base}/react`, use, (req, res) => {
    if (!EMOJIS.includes(req.body.emoji)) return fail(res, 400, 'Unknown reaction');
    const x = extras(req.meeting);
    x.reactions.push({ id: ++x.n, name: req.participant.name, emoji: req.body.emoji, at: Date.now() });
    x.reactions = x.reactions.slice(-30);
    return res.json({ ok: true });
  });

  app.get(`${base}/board`, use, (req, res) => {
    const x = extras(req.meeting);
    res.json({ rev: x.rev, items: x.board.slice(Number(req.query.from) || 0) });
  });

  app.post(`${base}/board`, use, (req, res) => {
    const x = extras(req.meeting);
    if (!x.open && !isStaff(req.participant)) return fail(res, 403, 'Drawing is turned off for participants');
    const { pts, text, color, size } = req.body;
    const point = (p) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
    if (!Array.isArray(pts) || !pts.length || pts.length > 500 || !pts.every(point)) return fail(res, 400, 'Invalid drawing');
    if (x.board.length >= 3000) return fail(res, 409, 'Board is full, clear it first');
    x.board.push({
      id: ++x.n,
      pts,
      text: typeof text === 'string' ? text.slice(0, 200) : '',
      color: /^#[0-9a-f]{6}$/i.test(color) ? color : '#222222',
      size: Math.min(30, Math.max(1, Number(size) || 3)),
    });
    return res.status(201).json({ ok: true });
  });

  // Move, edit or delete a text box.
  app.post(`${base}/board/:itemId`, use, (req, res, next) => {
    if (req.params.itemId === 'settings') return next();
    const x = extras(req.meeting);
    if (!x.open && !isStaff(req.participant)) return fail(res, 403, 'Drawing is turned off for participants');
    const i = x.board.findIndex((s) => s.id === Number(req.params.itemId) && s.text);
    if (i < 0) return fail(res, 404, 'Text box not found');
    const { pt, text } = req.body;
    if (Array.isArray(pt) && pt.length === 2 && pt.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) x.board[i].pts = [pt];
    if (typeof text === 'string') {
      if (text.trim()) x.board[i].text = text.slice(0, 200);
      else x.board.splice(i, 1);
    }
    x.rev += 1;
    return res.json({ ok: true });
  });

  app.post(`${base}/board/settings`, use, staff, (req, res) => {
    const x = extras(req.meeting);
    if (req.body.clear === true) { x.board = []; x.rev += 1; }
    if (typeof req.body.open === 'boolean') x.open = req.body.open;
    res.json({ ok: true });
  });

  app.post(`${base}/quiz`, use, staff, (req, res) => {
    const x = extras(req.meeting);
    if (req.body.close) {
      if (x.quiz) x.quiz.closed = true;
      return res.json({ ok: true });
    }
    const { question, options, correct } = req.body;
    const valid = typeof question === 'string' && question.trim() && Array.isArray(options)
      && options.length >= 2 && options.length <= 6 && options.every((o) => typeof o === 'string' && o.trim())
      && Number.isInteger(correct) && correct >= 0 && correct < options.length;
    if (!valid) return fail(res, 400, 'Enter a question, 2-6 options and the correct option');
    x.quiz = { id: ++x.n, question: question.slice(0, 300), options: options.map((o) => o.slice(0, 100)), correct, closed: false, answers: new Map() };
    return res.status(201).json({ ok: true });
  });

  app.post(`${base}/quiz/answer`, use, (req, res) => {
    const q = extras(req.meeting).quiz;
    const { choice } = req.body;
    if (!q || q.closed || !Number.isInteger(choice) || !q.options[choice]) return fail(res, 400, 'Quiz is not open');
    if (q.answers.has(req.participant.id)) return fail(res, 409, 'You already answered');
    q.answers.set(req.participant.id, choice);
    return res.json({ ok: true });
  });
}

module.exports = { cleanupFiles, registerFeatures, addExtras, EMOJIS };
