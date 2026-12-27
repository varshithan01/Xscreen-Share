(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const h = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids.filter((k) => k !== null && k !== undefined));
    return node;
  };
  let ms, token, code, people = '', chatKey = '', handKey = '', quizKey = '', rev = -1, items = [], loading = false;
  const seen = new Set();

  async function api(path, body, raw) {
    const res = await fetch(`/api/meetings/${code}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined && { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }) },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert(data.error || 'Request failed');
    }
    return res;
  }

  // Chat
  const form = $('#chatForm');
  const search = h('input', { id: 'toSearch', placeholder: 'Search people' });
  const to = h('select', { id: 'toSelect' });
  const file = h('input', { type: 'file', id: 'fileInput', hidden: true });
  form.before(search, to);
  form.prepend(h('button', { type: 'button', className: 'btn-xs', title: 'Share a file (max 5 MB)', onclick: () => file.click() }, '📎'), file);

  function fillPeople() {
    const chosen = to.value;
    const query = search.value.toLowerCase();
    const list = ms.participants.filter((p) => p.id !== ms.self.id && (p.name.toLowerCase().includes(query) || p.id === chosen));
    to.replaceChildren(h('option', { value: '' }, 'Everyone'), ...list.map((p) => h('option', { value: p.id }, `${p.name} (private)`)));
    to.value = list.some((p) => p.id === chosen) ? chosen : '';
    // Never turn a private message into a public one because the person left.
    if (chosen && to.value !== chosen) alert('That person left. Recipient is now Everyone.');
  }
  search.oninput = fillPeople;

  form.onsubmit = async (e) => {
    e.preventDefault();
    const input = $('#chatInput');
    const text = input.value.trim();
    if (text && (await api('/messages', { text, to: to.value || null })).ok) input.value = '';
  };
  file.onchange = async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    const step = 8 * 1024 * 1024;
    const upload = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const recipient = to.value;
    const status = h('div', { className: 'toast' });
    document.body.append(status);
    for (let start = 0; start === 0 || start < f.size; start += step) {
      status.textContent = `Sending ${f.name}: ${Math.round((start / (f.size || 1)) * 100)}%`;
      const last = start + step >= f.size ? 1 : 0;
      const res = await api(`/files?name=${encodeURIComponent(f.name)}&to=${recipient}&upload=${upload}&last=${last}`, f.slice(start, start + step), true).catch(() => null);
      if (!res || !res.ok) { if (!res) alert('Upload failed. Check your connection.'); break; }
    }
    status.remove();
  };
  async function download(f) {
    const res = await api(`/files/${f.id}`);
    if (res.ok) h('a', { href: (await res.json()).url, download: f.name }).click();
  }

  // Toolbar: hand, reactions, board, quiz, invite
  const bar = $('.control-bar');
  const tool = (label, onclick) => h('button', { type: 'button', className: 'btn-control', onclick }, label);
  const handBtn = tool('✋ Raise', () => api('/hand', { up: !ms.hands.some((p) => p.id === ms.self.id) }));
  const emojis = h('div', { className: 'pop hidden' }, ...['👍', '👏', '❤️', '😂', '😮', '🎉', '✅', '❓'].map((emoji) =>
    h('button', { type: 'button', onclick: () => { api('/react', { emoji }); emojis.classList.add('hidden'); } }, emoji)));
  const boardBtn = tool('🖊 Board', () => boardBox.classList.toggle('hidden'));
  const quizBtn = tool('❔ Quiz', () => quizBox.classList.toggle('hidden'));
  const inviteBtn = tool('🔗 Invite', invite);
  $('.control-spacer').before(handBtn, tool('😀 React', () => emojis.classList.toggle('hidden')), boardBtn, quizBtn, inviteBtn);
  bar.append(emojis);
  const hands = h('div', { id: 'hands', className: 'hands' });
  $('.stage').prepend(hands);

  function invite() {
    const url = `${location.origin}/?code=${ms.code}`;
    const u = encodeURIComponent(url);
    const link = (label, href) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label);
    const modal = h('div', { className: 'modal' }, h('div', { className: 'card' },
      h('h2', {}, '🔗 Share with friends'), h('p', { className: 'url' }, url),
      h('div', { className: 'share' }, link('WhatsApp', `https://wa.me/?text=${u}`),
        link('Telegram', `https://t.me/share/url?url=${u}`),
        link('LinkedIn', `https://www.linkedin.com/sharing/share-offsite/?url=${u}`)),
      h('button', { className: 'btn btn-primary', onclick: (e) => navigator.clipboard.writeText(url).then(() => { e.target.textContent = 'Copied'; }) }, 'Copy link'),
      h('button', { className: 'btn btn-secondary', onclick: () => modal.remove() }, 'Close')));
    document.body.append(modal);
  }

  // Whiteboard
  const canvas = h('canvas', { width: 1280, height: 720, id: 'board' });
  const ctx = canvas.getContext('2d');
  const color = h('input', { type: 'color', value: '#222222' });
  const size = h('input', { type: 'range', min: 1, max: 20, value: 4 });
  const mode = h('select', {}, ...['Pen', 'Text', 'Line', 'Box'].map((m) => h('option', {}, m)));
  const clear = h('button', { type: 'button', onclick: () => api('/board/settings', { clear: true }) }, 'Clear');
  const allow = h('button', { type: 'button', onclick: () => api('/board/settings', { open: !ms.board.open }) });
  const save = h('button', { type: 'button', onclick: () => h('a', { href: canvas.toDataURL(), download: 'board.png' }).click() }, 'Save');
  const boardBox = h('div', { className: 'board hidden' }, h('div', { className: 'tools' }, mode, color, size, save, clear, allow), canvas);
  $('.stage').prepend(boardBox);

  function paint(s) {
    ctx.strokeStyle = ctx.fillStyle = s.color;
    ctx.lineWidth = s.size;
    ctx.lineCap = ctx.lineJoin = 'round';
    const pts = s.pts.map(([x, y]) => [x * canvas.width, y * canvas.height]);
    if (s.text) {
      ctx.font = `${16 + s.size * 3}px sans-serif`;
      ctx.fillText(s.text, ...pts[0]);
      return;
    }
    ctx.beginPath();
    ctx.moveTo(...pts[0]);
    pts.forEach((p) => ctx.lineTo(...p));
    ctx.stroke();
  }
  const redraw = () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); items.forEach(paint); };
  redraw();

  let drawing = null;
  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    const clamp = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
    return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)];
  };
  let moving = null;
  function textAt([x, y]) {
    return [...items].reverse().find((s) => {
      if (!s.text) return false;
      const px = 16 + s.size * 3;
      ctx.font = `${px}px sans-serif`;
      const dx = x * canvas.width - s.pts[0][0] * canvas.width;
      const dy = y * canvas.height - s.pts[0][1] * canvas.height;
      return dx >= -8 && dx <= ctx.measureText(s.text).width + 8 && dy >= -px && dy <= 10;
    });
  }
  function typeBox(point, old) {
    const box = h('input', { className: 'textbox', value: old ? old.text : '', maxLength: 200, placeholder: 'Type, then press Enter' });
    box.style.left = `${canvas.offsetLeft + point[0] * canvas.clientWidth}px`;
    box.style.top = `${canvas.offsetTop + point[1] * canvas.clientHeight - 24}px`;
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      const text = box.value.trim();
      box.remove();
      if (!keep) return;
      if (old) api(`/board/${old.id}`, { text });
      else if (text) api('/board', { text, pts: [point], color: color.value, size: Number(size.value) });
    };
    box.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
    box.onblur = () => finish(true);
    boardBox.append(box);
    setTimeout(() => box.focus());
  }
  canvas.ondblclick = (e) => {
    const hit = ms.board.canDraw && textAt(at(e));
    if (hit) typeBox(hit.pts[0], hit);
  };
  canvas.onpointerdown = (e) => {
    if (!ms.board.canDraw) return;
    const p = at(e);
    const hit = textAt(p);
    if (hit) {
      canvas.setPointerCapture(e.pointerId);
      moving = { item: hit, from: p, origin: hit.pts[0], moved: false };
      return;
    }
    const style = { color: color.value, size: Number(size.value) };
    if (mode.value === 'Text') { typeBox(p); return; }
    canvas.setPointerCapture(e.pointerId);
    drawing = { ...style, mode: mode.value, pts: [p] };
  };
  canvas.onpointermove = (e) => {
    const p = at(e);
    if (moving) {
      const next = moving.origin.map((v, i) => Math.round(Math.min(1, Math.max(0, v + p[i] - moving.from[i])) * 1000) / 1000);
      moving.moved = moving.moved || Math.hypot(p[0] - moving.from[0], p[1] - moving.from[1]) > 0.005;
      if (moving.moved) { moving.item.pts = [next]; redraw(); }
      return;
    }
    if (!drawing) return;
    const a = drawing.pts[0];
    if (drawing.mode === 'Pen') { if (drawing.pts.length < 500) drawing.pts.push(p); }
    else drawing.pts = drawing.mode === 'Line' ? [a, p] : [a, [p[0], a[1]], p, [a[0], p[1]], a];
    redraw();
    paint(drawing);
  };
  canvas.onpointerup = canvas.onpointercancel = async () => {
    if (moving) {
      const { item, moved } = moving;
      moving = null;
      if (moved) await api(`/board/${item.id}`, { pt: item.pts[0] });
      return;
    }
    if (!drawing) return;
    const { mode: _, ...stroke } = drawing;
    drawing = null;
    await api('/board', stroke);
  };

  async function syncBoard() {
    if (moving || loading || (ms.board.rev === rev && ms.board.count === items.length)) return;
    loading = true;
    const res = await api(`/board?from=${ms.board.rev === rev ? items.length : 0}`);
    if (res.ok) {
      const data = await res.json();
      items = data.rev === rev ? items.concat(data.items) : data.items;
      rev = data.rev;
      if (!drawing) redraw();
    }
    loading = false;
  }

  // Quiz
  const quizBody = h('div');
  const question = h('input', { placeholder: 'Question' });
  const options = h('textarea', { placeholder: 'One option per line (2-6)', rows: 4 });
  const answer = h('input', { type: 'number', min: 1, max: 6, placeholder: 'Correct option number' });
  const maker = h('div', {}, question, options, answer,
    h('button', { type: 'button', onclick: () => api('/quiz', { question: question.value, options: options.value.split('\n').filter((o) => o.trim()), correct: Number(answer.value) - 1 }) }, 'Start quiz'),
    h('button', { type: 'button', onclick: () => api('/quiz', { close: true }) }, 'End and show answer'));
  const quizBox = h('div', { className: 'quiz hidden' }, h('h3', {}, 'Quiz'), quizBody, maker);
  document.body.append(quizBox);

  function renderQuiz(staff) {
    maker.classList.toggle('hidden', !staff);
    const q = ms.quiz;
    const key = JSON.stringify([q, staff]);
    if (key === quizKey) return;
    if (q && !q.closed && !quizKey.includes(`"id":${q.id},`)) quizBox.classList.remove('hidden');
    quizKey = key;
    quizBody.replaceChildren(...(q ? [h('p', {}, q.question), ...q.options.map((o, i) =>
      h('button', { type: 'button', className: q.mine === i ? 'picked' : '', disabled: q.closed || q.mine !== null, onclick: () => api('/quiz/answer', { choice: i }) },
        `${o}${q.counts ? ` · ${q.counts[i]}` : ''}${q.closed && q.correct === i ? ' ✅' : ''}`))] : [h('p', {}, 'No quiz yet.')]));
  }

  window.onMeetingState = (state, sessionToken, meetingCode) => {
    if (meetingCode !== code) {
      chatKey = people = handKey = quizKey = ''; rev = -1; items = []; seen.clear(); redraw();
      $('#chatList').replaceChildren();
    }
    ms = state; token = sessionToken; code = meetingCode;
    const staff = ms.self.role !== 'participant';

    const nextPeople = ms.participants.map((p) => p.id).join();
    if (nextPeople !== people) { people = nextPeople; fillPeople(); }

    const nextChat = ms.messages.map((m) => m.id).join();
    if (nextChat !== chatKey) {
      chatKey = nextChat;
      const list = $('#chatList');
      list.replaceChildren(...ms.messages.map((m) => {
        const who = m.senderId === ms.self.id ? 'You' : m.name;
        const target = m.to ? ` → ${m.to === ms.self.id ? 'you' : m.toName} 🔒` : '';
        const body = m.file ? h('button', { type: 'button', className: 'btn-xs', onclick: () => download(m.file) }, `⬇ ${m.file.name}`) : m.text;
        return h('li', {}, h('strong', {}, `${who}${target}: `), body);
      }));
      list.scrollTop = list.scrollHeight;
    }

    const nextHands = ms.hands.map((p) => p.name).join(', ');
    if (nextHands !== handKey) { handKey = nextHands; hands.textContent = nextHands ? `✋ ${nextHands}` : ''; }
    handBtn.textContent = ms.hands.some((p) => p.id === ms.self.id) ? '✋ Lower' : '✋ Raise';

    for (const r of ms.reactions) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      const float = h('div', { className: 'float' }, `${r.emoji} ${r.name}`);
      float.style.left = `${10 + Math.random() * 60}%`;
      document.body.append(float);
      setTimeout(() => float.remove(), 3500);
    }

    clear.classList.toggle('hidden', !staff);
    allow.classList.toggle('hidden', !staff);
    allow.textContent = ms.board.open ? 'Stop participant drawing' : 'Let everyone draw';
    syncBoard();
    renderQuiz(staff);
  };
  window.hideExtras = () => { quizBox.classList.add('hidden'); emojis.classList.add('hidden'); };

  // Full screen: button or double tap. The containers persist while video tiles are re-rendered.
  const stage = $('.stage');
  const grid = $('#videoGrid');
  let focusId = null;
  let mainId = null;
  const full = (node) => (document.fullscreenElement ? document.exitFullscreen() : node.requestFullscreen?.());
  function mark() {
    for (const tile of grid.children) {
      tile.classList.toggle('main', tile.dataset.participantId === (focusId || mainId));
    }
    stage.classList.toggle('solo', Boolean(focusId));
  }
  new MutationObserver(mark).observe(grid, { childList: true });
  grid.ondblclick = (e) => {
    const tile = e.target.closest('.video-tile');
    if (!tile) return;
    focusId = document.fullscreenElement ? null : tile.dataset.participantId;
    mark();
    full(stage);
  };
  $('#screenShareContainer').ondblclick = (e) => full(e.currentTarget);
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) { focusId = null; mark(); } });
  $('.tools', boardBox).append(h('button', { type: 'button', onclick: () => full(boardBox) }, '⛶ Full screen'));
  $('.control-spacer').before(tool('⛶ Full screen', () => full($('#meetingView'))));

  // Main tile follows whoever has been speaking most recently and longest.
  let speaking = [];
  const score = new Map();
  window.onSpeakers = (ids) => { speaking = ids; };
  setInterval(() => {
    for (const id of new Set([...score.keys(), ...speaking])) {
      score.set(id, (score.get(id) || 0) * 0.8 + (speaking.includes(id) ? 1 : 0));
    }
    const [best] = [...score].sort((a, b) => b[1] - a[1]);
    // Require a clear lead before switching, so the view does not flicker.
    if (best && best[1] > 1.5 && best[1] > (score.get(mainId) || 0) + 1) { mainId = best[0]; mark(); }
  }, 500);

  // Landing page bubbles with mouse parallax
  const landing = $('#landingView');
  const bubbles = h('div', { className: 'bubbles' }, ...[['VN', 8, 18, 110, 30], ['🎥', 80, 14, 90, -20], ['💬', 14, 70, 76, -35], ['🖊', 84, 68, 120, 22], ['👍', 68, 40, 56, 45], ['❔', 26, 40, 60, -28]].map(([t, x, y, d, depth]) => {
    const b = h('span', {}, t);
    b.style.cssText = `left:${x}%;top:${y}%;width:${d}px;height:${d}px;--d:${depth}px`;
    return b;
  }));
  landing.prepend(bubbles);
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    landing.onpointermove = (e) => {
      bubbles.style.setProperty('--x', e.clientX / innerWidth - 0.5);
      bubbles.style.setProperty('--y', e.clientY / innerHeight - 0.5);
    };
  }
})();
