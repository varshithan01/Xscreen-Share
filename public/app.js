(() => {
  'use strict';

  const POLL_INTERVAL_MS = 1500;
  const ACTIVE_CODE_KEY = 'xcreen_active_code';
  const SESSION_KEY_PREFIX = 'xcreen_session_';

  const el = {
    toast: document.getElementById('toast'),
    landingView: document.getElementById('landingView'),
    waitingView: document.getElementById('waitingView'),
    statusView: document.getElementById('statusView'),
    meetingView: document.getElementById('meetingView'),

    tabJoin: document.getElementById('tabJoin'),
    tabCreate: document.getElementById('tabCreate'),
    joinForm: document.getElementById('joinForm'),
    createForm: document.getElementById('createForm'),
    joinName: document.getElementById('joinName'),
    joinCode: document.getElementById('joinCode'),
    joinSubmitBtn: document.getElementById('joinSubmitBtn'),
    hostName: document.getElementById('hostName'),
    maxParticipants: document.getElementById('maxParticipants'),
    createSubmitBtn: document.getElementById('createSubmitBtn'),
    landingError: document.getElementById('landingError'),

    waitingCode: document.getElementById('waitingCode'),
    waitingError: document.getElementById('waitingError'),
    waitingLeaveBtn: document.getElementById('waitingLeaveBtn'),

    statusTitle: document.getElementById('statusTitle'),
    statusMessage: document.getElementById('statusMessage'),
    statusHomeBtn: document.getElementById('statusHomeBtn'),

    meetingCodeLabel: document.getElementById('meetingCodeLabel'),
    copyCodeBtn: document.getElementById('copyCodeBtn'),
    copyLinkBtn: document.getElementById('copyLinkBtn'),
    capacityBadge: document.getElementById('capacityBadge'),
    selfRoleBadge: document.getElementById('selfRoleBadge'),
    connectionBanner: document.getElementById('connectionBanner'),

    screenShareContainer: document.getElementById('screenShareContainer'),
    screenShareLabel: document.getElementById('screenShareLabel'),
    screenShareMedia: document.getElementById('screenShareMedia'),
    videoGrid: document.getElementById('videoGrid'),
    audioContainer: document.getElementById('audioContainer'),

    waitingPanel: document.getElementById('waitingPanel'),
    waitingCount: document.getElementById('waitingCount'),
    waitingList: document.getElementById('waitingList'),
    participantCount: document.getElementById('participantCount'),
    participantsList: document.getElementById('participantsList'),

    chatList: document.getElementById('chatList'),
    chatForm: document.getElementById('chatForm'),
    chatInput: document.getElementById('chatInput'),

    micBtn: document.getElementById('micBtn'),
    cameraBtn: document.getElementById('cameraBtn'),
    screenBtn: document.getElementById('screenBtn'),
    leaveBtn: document.getElementById('leaveBtn'),
    endBtn: document.getElementById('endBtn'),
  };

  const state = {
    code: null,
    normalizedCode: null,
    token: null,
    meetingState: null,
    pollTimer: null,
    room: null,
    connectingLiveKit: false,
    livekitConnected: false,
    nextLivekitAttemptAt: 0,
    lastMediaParticipantKey: '',
    micEnabled: false,
    cameraEnabled: false,
    screenEnabled: false,
    toastTimer: null,
    leavingIntentionally: false,
  };

  function normalizeCode(raw) {
    return String(raw || '').toUpperCase().replace(/[\s-]+/g, '');
  }

  function getSessionKey(normCode) {
    return `${SESSION_KEY_PREFIX}${normCode}`;
  }

  function saveSession(normCode, displayCode, token) {
    state.normalizedCode = normCode;
    state.code = displayCode;
    state.token = token;
    sessionStorage.setItem(getSessionKey(normCode), JSON.stringify({ code: displayCode, token }));
    sessionStorage.setItem(ACTIVE_CODE_KEY, normCode);
  }

  function loadSession(normCode) {
    try {
      const raw = sessionStorage.getItem(getSessionKey(normCode));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.token ? parsed : null;
    } catch {
      return null;
    }
  }

  function clearActiveCode() {
    sessionStorage.removeItem(ACTIVE_CODE_KEY);
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.remove('hidden');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.toast.classList.add('hidden');
    }, 3000);
  }

  function showView(name) {
    if (name !== 'meeting' && window.hideExtras) window.hideExtras();
    el.landingView.classList.toggle('hidden', name !== 'landing');
    el.waitingView.classList.toggle('hidden', name !== 'waiting');
    el.statusView.classList.toggle('hidden', name !== 'status');
    el.meetingView.classList.toggle('hidden', name !== 'meeting');
  }

  function setBanner(message) {
    if (!message) {
      el.connectionBanner.textContent = '';
      el.connectionBanner.classList.add('hidden');
      return;
    }
    el.connectionBanner.textContent = message;
    el.connectionBanner.classList.remove('hidden');
  }

  function setLandingError(message) {
    if (!message) {
      el.landingError.textContent = '';
      el.landingError.classList.add('hidden');
      return;
    }
    el.landingError.textContent = message;
    el.landingError.classList.remove('hidden');
  }

  function setActiveTab(tab) {
    const isJoin = tab === 'join';
    el.tabJoin.classList.toggle('active', isJoin);
    el.tabJoin.setAttribute('aria-selected', String(isJoin));
    el.tabCreate.classList.toggle('active', !isJoin);
    el.tabCreate.setAttribute('aria-selected', String(!isJoin));
    el.joinForm.classList.toggle('hidden', !isJoin);
    el.createForm.classList.toggle('hidden', isJoin);
    setLandingError('');
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(() => {
      refreshState();
    }, POLL_INTERVAL_MS);
  }

  async function apiFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    } else if (options.useStateToken !== false && state.token) {
      headers.Authorization = `Bearer ${state.token}`;
    }

    const res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }

    return { ok: res.ok, status: res.status, data };
  }

  function clearMediaContainer(container) {
    for (const node of Array.from(container.querySelectorAll('video, audio'))) {
      if (node.__lkTrack) {
        try {
          node.__lkTrack.detach(node);
        } catch {
          // Track may already be detached.
        }
        node.__lkTrack = null;
      }
    }
    container.textContent = '';
  }

  function attachTrackElement(track) {
    const elNode = track.attach();
    elNode.__lkTrack = track;
    return elNode;
  }

  async function disconnectLiveKit() {
    const room = state.room;
    state.room = null;
    state.livekitConnected = false;
    state.connectingLiveKit = false;
    state.nextLivekitAttemptAt = 0;
    state.lastMediaParticipantKey = '';
    state.micEnabled = false;
    state.cameraEnabled = false;
    state.screenEnabled = false;
    updateControlButtons();

    if (room) {
      try {
        await room.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup.
      }
    }

    clearMediaContainer(el.videoGrid);
    clearMediaContainer(el.screenShareMedia);
    el.screenShareContainer.classList.add('hidden');
    clearMediaContainer(el.audioContainer);
  }

  async function showTerminalStatus(title, message, { keepSession = true } = {}) {
    stopPolling();
    state.leavingIntentionally = true;
    await disconnectLiveKit();
    clearActiveCode();
    if (!keepSession && state.normalizedCode) {
      sessionStorage.removeItem(getSessionKey(state.normalizedCode));
    }
    state.meetingState = null;
    setBanner('');
    el.statusTitle.textContent = title;
    el.statusMessage.textContent = message;
    showView('status');
    state.leavingIntentionally = false;
  }

  function initialsFor(name) {
    const parts = String(name || '?').trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function updateControlButtons() {
    const disabled = !state.livekitConnected;
    el.micBtn.disabled = disabled;
    el.cameraBtn.disabled = disabled;
    el.screenBtn.disabled = disabled;

    el.micBtn.classList.toggle('active', state.micEnabled);
    el.micBtn.setAttribute('aria-pressed', String(state.micEnabled));
    el.micBtn.textContent = state.micEnabled ? 'Mic On' : 'Mic Off';

    el.cameraBtn.classList.toggle('active', state.cameraEnabled);
    el.cameraBtn.setAttribute('aria-pressed', String(state.cameraEnabled));
    el.cameraBtn.textContent = state.cameraEnabled ? 'Camera On' : 'Camera Off';

    el.screenBtn.classList.toggle('active', state.screenEnabled);
    el.screenBtn.setAttribute('aria-pressed', String(state.screenEnabled));
    el.screenBtn.textContent = state.screenEnabled ? 'Stop Sharing' : 'Share Screen';
  }

  function getLiveKitParticipant(participantId) {
    if (!state.room) return null;
    if (state.room.localParticipant && state.room.localParticipant.identity === participantId) {
      return state.room.localParticipant;
    }
    for (const remote of state.room.remoteParticipants.values()) {
      if (remote.identity === participantId) {
        return remote;
      }
    }
    return null;
  }

  function isMicActive(lkParticipant) {
    if (!lkParticipant || !window.LivekitClient) return false;
    const { Track } = window.LivekitClient;
    const pub = lkParticipant.getTrackPublication(Track.Source.Microphone);
    return Boolean(pub && pub.track && !pub.isMuted);
  }

  function syncLocalMediaFlags() {
    if (!state.room || !window.LivekitClient) return;
    const { Track } = window.LivekitClient;
    const local = state.room.localParticipant;
    if (!local) return;

    const micPub = local.getTrackPublication(Track.Source.Microphone);
    const camPub = local.getTrackPublication(Track.Source.Camera);
    const screenPub = local.getTrackPublication(Track.Source.ScreenShare);

    state.micEnabled = Boolean(micPub && micPub.track && !micPub.isMuted);
    state.cameraEnabled = Boolean(camPub && camPub.track && !camPub.isMuted);
    state.screenEnabled = Boolean(screenPub && screenPub.track && !screenPub.isMuted);
    updateControlButtons();
  }

  function renderMedia() {
    const ms = state.meetingState;
    if (!ms || !ms.participants) return;
    const LivekitClient = window.LivekitClient;

    // 1. Screen share spotlight
    let screenPub = null;
    let screenOwnerName = '';
    let screenIsLocal = false;

    if (state.room && LivekitClient) {
      const { Track } = LivekitClient;
      const participants = [
        state.room.localParticipant,
        ...Array.from(state.room.remoteParticipants.values()),
      ];
      for (const p of participants) {
        const pub = p.getTrackPublication(Track.Source.ScreenShare);
        if (pub && pub.track && !pub.isMuted) {
          screenPub = pub;
          const serverP = ms.participants.find((item) => item.id === p.identity);
          screenOwnerName = serverP ? serverP.name : p.name || 'Participant';
          screenIsLocal = p === state.room.localParticipant;
          break;
        }
      }
    }

    clearMediaContainer(el.screenShareMedia);
    if (screenPub && screenPub.track) {
      el.screenShareContainer.classList.remove('hidden');
      el.screenShareLabel.textContent = screenIsLocal
        ? 'You are sharing your screen'
        : `${screenOwnerName} is sharing their screen`;
      const videoEl = attachTrackElement(screenPub.track);
      videoEl.autoplay = true;
      videoEl.playsInline = true;
      videoEl.muted = true;
      el.screenShareMedia.appendChild(videoEl);
    } else {
      el.screenShareContainer.classList.add('hidden');
    }

    // 2. Camera grid (one tile per admitted participant)
    clearMediaContainer(el.videoGrid);
    for (const p of ms.participants) {
      const isSelf = p.id === ms.self.id;
      const lkP = getLiveKitParticipant(p.id);

      const tile = document.createElement('div');
      tile.className = 'video-tile';
      tile.dataset.participantId = p.id;

      let cameraAttached = false;
      if (lkP && LivekitClient) {
        const camPub = lkP.getTrackPublication(LivekitClient.Track.Source.Camera);
        if (camPub && camPub.track && !camPub.isMuted) {
          const videoEl = attachTrackElement(camPub.track);
          videoEl.autoplay = true;
          videoEl.playsInline = true;
          videoEl.muted = isSelf;
          if (isSelf) videoEl.classList.add('mirrored');
          tile.appendChild(videoEl);
          cameraAttached = true;
        }
      }

      if (!cameraAttached) {
        const avatar = document.createElement('div');
        avatar.className = 'avatar-placeholder';
        avatar.textContent = initialsFor(p.name);
        tile.appendChild(avatar);
      }

      const overlay = document.createElement('div');
      overlay.className = 'tile-overlay';

      const nameEl = document.createElement('span');
      nameEl.className = 'tile-name';
      nameEl.textContent = isSelf ? `${p.name} (You)` : p.name;
      overlay.appendChild(nameEl);

      const statusWrap = document.createElement('div');
      statusWrap.className = 'tile-status';

      const micLive = isMicActive(lkP);
      const micBadge = document.createElement('span');
      micBadge.className = `mic-pill ${micLive ? 'live' : 'muted'}`;
      micBadge.textContent = micLive ? 'Mic' : 'Muted';
      statusWrap.appendChild(micBadge);

      overlay.appendChild(statusWrap);
      tile.appendChild(overlay);
      el.videoGrid.appendChild(tile);
    }

    // 3. Remote audio tracks
    clearMediaContainer(el.audioContainer);
    if (state.room && LivekitClient) {
      const { Track } = LivekitClient;
      for (const remote of state.room.remoteParticipants.values()) {
        for (const source of [Track.Source.Microphone, Track.Source.ScreenShareAudio]) {
          const pub = remote.getTrackPublication(source);
          if (pub && pub.track && pub.track.kind === Track.Kind.Audio && !pub.isMuted) {
            const audioEl = attachTrackElement(pub.track);
            audioEl.autoplay = true;
            audioEl.playsInline = true;
            el.audioContainer.appendChild(audioEl);
          }
        }
      }
    }
  }

  function renderSidebarAndHeader() {
    const ms = state.meetingState;
    if (!ms) return;

    const role = ms.self.role;
    el.meetingCodeLabel.textContent = ms.code;
    el.capacityBadge.textContent = `${ms.admittedCount} / ${ms.maxParticipants}`;
    el.selfRoleBadge.textContent = role;
    el.selfRoleBadge.className = `role-badge role-${role}`;

    el.endBtn.classList.toggle('hidden', role !== 'host');

    const canModerate = role === 'host' || role === 'admin';
    el.waitingPanel.classList.toggle('hidden', !canModerate);

    if (canModerate) {
      el.waitingCount.textContent = String(ms.waiting.length);
      el.waitingList.textContent = '';

      if (ms.waiting.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'empty-note';
        empty.textContent = 'No one is waiting.';
        el.waitingList.appendChild(empty);
      } else {
        for (const w of ms.waiting) {
          const li = document.createElement('li');
          li.className = 'person-item';

          const row = document.createElement('div');
          row.className = 'person-row';
          const nameEl = document.createElement('span');
          nameEl.className = 'person-name';
          nameEl.textContent = w.name;
          row.appendChild(nameEl);
          li.appendChild(row);

          const actions = document.createElement('div');
          actions.className = 'person-actions';

          const approveBtn = document.createElement('button');
          approveBtn.type = 'button';
          approveBtn.className = 'btn-xs approve';
          approveBtn.textContent = 'Approve';
          approveBtn.addEventListener('click', () => handleWaitingAction(w.id, 'approve'));

          const rejectBtn = document.createElement('button');
          rejectBtn.type = 'button';
          rejectBtn.className = 'btn-xs danger';
          rejectBtn.textContent = 'Reject';
          rejectBtn.addEventListener('click', () => handleWaitingAction(w.id, 'reject'));

          actions.appendChild(approveBtn);
          actions.appendChild(rejectBtn);
          li.appendChild(actions);
          el.waitingList.appendChild(li);
        }
      }
    }

    el.participantCount.textContent = String(ms.participants.length);
    el.participantsList.textContent = '';

    for (const p of ms.participants) {
      const isSelf = p.id === ms.self.id;
      const li = document.createElement('li');
      li.className = 'person-item';

      const row = document.createElement('div');
      row.className = 'person-row';

      const nameEl = document.createElement('span');
      nameEl.className = 'person-name';
      nameEl.textContent = isSelf ? `${p.name} (You)` : p.name;
      row.appendChild(nameEl);

      const meta = document.createElement('div');
      meta.className = 'person-meta';

      const roleBadge = document.createElement('span');
      roleBadge.className = `role-badge role-${p.role}`;
      roleBadge.textContent = p.role;
      meta.appendChild(roleBadge);

      row.appendChild(meta);
      li.appendChild(row);

      const actions = document.createElement('div');
      actions.className = 'person-actions';

      if (role === 'host' && !isSelf) {
        const promoteBtn = document.createElement('button');
        promoteBtn.type = 'button';
        promoteBtn.className = 'btn-xs';
        if (p.role === 'admin') {
          promoteBtn.textContent = 'Demote';
          promoteBtn.addEventListener('click', () => handleRoleChange(p.id, 'participant'));
        } else {
          promoteBtn.textContent = 'Make Admin';
          promoteBtn.addEventListener('click', () => handleRoleChange(p.id, 'admin'));
        }
        actions.appendChild(promoteBtn);
      }

      const canActOnTarget =
        !isSelf &&
        (role === 'host' || (role === 'admin' && p.role !== 'host'));

      if (canActOnTarget) {
        const muteBtn = document.createElement('button');
        muteBtn.type = 'button';
        muteBtn.className = 'btn-xs';
        muteBtn.textContent = 'Mute';
        muteBtn.addEventListener('click', () => handleMute(p.id));
        actions.appendChild(muteBtn);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn-xs danger';
        removeBtn.textContent = 'Remove';
        removeBtn.addEventListener('click', () => handleRemove(p.id, p.name));
        actions.appendChild(removeBtn);
      }

      if (actions.childNodes.length > 0) {
        li.appendChild(actions);
      }

      el.participantsList.appendChild(li);
    }
  }

  async function ensureLiveKitConnected() {
    if (state.room || state.connectingLiveKit || !state.normalizedCode || !state.token) {
      return;
    }
    if (Date.now() < state.nextLivekitAttemptAt) {
      return;
    }
    if (!window.LivekitClient) {
      setBanner('LiveKit client library failed to load.');
      return;
    }

    state.connectingLiveKit = true;
    setBanner('Connecting to media server...');

    const tokenRes = await apiFetch(`/api/meetings/${state.normalizedCode}/token`, {
      method: 'POST',
    });

    if (!tokenRes.ok) {
      state.connectingLiveKit = false;
      state.nextLivekitAttemptAt = Date.now() + 10000;
      if (tokenRes.data && tokenRes.data.code === 'REMOVED') {
        await showTerminalStatus('Removed from meeting', tokenRes.data.error);
        return;
      }
      if (tokenRes.data && tokenRes.data.code === 'ENDED') {
        await showTerminalStatus('Meeting ended', 'The host has ended this meeting.');
        return;
      }
      setBanner(tokenRes.data.error || 'Could not obtain media token.');
      return;
    }

    const { Room, RoomEvent, DisconnectReason } = window.LivekitClient;
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
    });

    const onMediaChange = () => {
      syncLocalMediaFlags();
      renderMedia();
    };

    room
      .on(RoomEvent.ActiveSpeakersChanged, (list) => window.onSpeakers(list.map((p) => p.identity)))
      .on(RoomEvent.ParticipantConnected, onMediaChange)
      .on(RoomEvent.ParticipantDisconnected, onMediaChange)
      .on(RoomEvent.TrackSubscribed, onMediaChange)
      .on(RoomEvent.TrackUnsubscribed, onMediaChange)
      .on(RoomEvent.TrackMuted, onMediaChange)
      .on(RoomEvent.TrackUnmuted, onMediaChange)
      .on(RoomEvent.LocalTrackPublished, onMediaChange)
      .on(RoomEvent.LocalTrackUnpublished, onMediaChange)
      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        if (room.canPlaybackAudio) return;
        showToast('Click anywhere to enable audio.');
        document.addEventListener('click', () => room.startAudio().catch(() => {}), { once: true });
      })
      .on(RoomEvent.MediaDevicesError, (err) => {
        showToast(err && err.message ? err.message : 'Unable to access camera/microphone.');
      })
      .on(RoomEvent.Disconnected, async (reason) => {
        if (state.leavingIntentionally) return;
        state.livekitConnected = false;
        state.room = null;
        state.micEnabled = false;
        state.cameraEnabled = false;
        state.screenEnabled = false;
        updateControlButtons();

        if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
          await showTerminalStatus(
            'Removed from meeting',
            'You were removed from this meeting and cannot rejoin with the same session.'
          );
          return;
        }
        if (reason === DisconnectReason.ROOM_DELETED) {
          await showTerminalStatus('Meeting ended', 'The host has ended this meeting.');
          return;
        }
        await refreshState();
      });

    try {
      await room.connect(tokenRes.data.url, tokenRes.data.token);
      if (!state.normalizedCode || state.leavingIntentionally) {
        await room.disconnect();
        return;
      }
      state.room = room;
      state.livekitConnected = true;
      state.connectingLiveKit = false;
      setBanner('');
      syncLocalMediaFlags();
      renderMedia();
    } catch (err) {
      state.connectingLiveKit = false;
      state.livekitConnected = false;
      state.nextLivekitAttemptAt = Date.now() + 10000;
      setBanner(`Failed to connect to LiveKit: ${err.message || 'Unknown error'}`);
    }
  }

  async function refreshState() {
    if (!state.normalizedCode || !state.token) return;

    const res = await apiFetch(`/api/meetings/${state.normalizedCode}/state`);
    if (!res.ok) {
      if (res.data && res.data.code === 'REMOVED') {
        await showTerminalStatus(
          'Removed from meeting',
          'You were removed from this meeting and cannot rejoin with the same session.'
        );
        return;
      }
      if (res.status === 404 || res.status === 401) {
        await showTerminalStatus(
          'Meeting unavailable',
          res.data.error || 'This meeting is no longer available.',
          { keepSession: false }
        );
        return;
      }
      if (el.waitingView && !el.waitingView.classList.contains('hidden')) {
        el.waitingError.textContent = res.data.error || 'Connection issue.';
        el.waitingError.classList.remove('hidden');
      }
      return;
    }

    const ms = res.data;
    state.meetingState = ms;
    state.code = ms.code;

    if (ms.ended) {
      await showTerminalStatus('Meeting ended', 'The host has ended this meeting.');
      return;
    }

    if (ms.self.status === 'removed') {
      await showTerminalStatus(
        'Removed from meeting',
        'You were removed from this meeting and cannot rejoin with the same session.'
      );
      return;
    }

    if (ms.self.status === 'rejected') {
      await showTerminalStatus(
        'Join request rejected',
        'The host or an admin rejected your request to join this meeting.'
      );
      return;
    }

    if (ms.self.status === 'left') {
      await showTerminalStatus('You left the meeting', 'You can join again with the meeting code.');
      return;
    }

    if (ms.self.status === 'waiting') {
      el.waitingCode.textContent = ms.code;
      el.waitingError.classList.add('hidden');
      showView('waiting');
      return;
    }

    if (ms.self.status === 'admitted') {
      showView('meeting');
      renderSidebarAndHeader();
      window.onMeetingState(ms, state.token, state.normalizedCode);
      const participantKey = ms.participants.map((p) => `${p.id}:${p.name}`).join('|');
      if (participantKey !== state.lastMediaParticipantKey) {
        state.lastMediaParticipantKey = participantKey;
        renderMedia();
      }
      await ensureLiveKitConnected();
    }
  }

  async function handleWaitingAction(targetId, action) {
    const res = await apiFetch(`/api/meetings/${state.normalizedCode}/waiting/${targetId}/${action}`, {
      method: 'POST',
    });
    if (!res.ok) {
      showToast(res.data.error || `Failed to ${action} participant.`);
      await refreshState();
      return;
    }
    showToast(action === 'approve' ? 'Participant approved.' : 'Participant rejected.');
    await refreshState();
  }

  async function handleRoleChange(targetId, role) {
    const res = await apiFetch(`/api/meetings/${state.normalizedCode}/participants/${targetId}/role`, {
      method: 'PATCH',
      body: { role },
    });
    if (!res.ok) {
      showToast(res.data.error || 'Failed to update role.');
      await refreshState();
      return;
    }
    showToast(role === 'admin' ? 'Promoted to admin.' : 'Demoted to participant.');
    await refreshState();
  }

  async function handleMute(targetId) {
    const res = await apiFetch(`/api/meetings/${state.normalizedCode}/participants/${targetId}/mute`, {
      method: 'POST',
    });
    if (!res.ok) {
      showToast(res.data.error || 'Failed to mute participant.');
      await refreshState();
      return;
    }
    if (res.data.mutedTracks > 0) {
      showToast('Participant muted.');
    } else if (res.data.alreadyMuted > 0) {
      showToast('Participant is already muted.');
    } else {
      showToast('No active microphone to mute.');
    }
  }

  async function handleRemove(targetId, name) {
    const res = await apiFetch(`/api/meetings/${state.normalizedCode}/participants/${targetId}/remove`, {
      method: 'POST',
    });
    if (!res.ok) {
      showToast(res.data.error || 'Failed to remove participant.');
      await refreshState();
      return;
    }
    showToast(`${name} was removed.`);
    await refreshState();
  }

  async function handleLeave() {
    state.leavingIntentionally = true;
    stopPolling();
    if (state.normalizedCode && state.token) {
      await apiFetch(`/api/meetings/${state.normalizedCode}/leave`, { method: 'POST' });
    }
    await disconnectLiveKit();
    clearActiveCode();
    state.meetingState = null;
    setBanner('');
    el.statusTitle.textContent = 'You left the meeting';
    el.statusMessage.textContent = 'You have disconnected from Xcreen Share.';
    showView('status');
    state.leavingIntentionally = false;
  }

  async function handleEndMeeting() {
    const res = await apiFetch(`/api/meetings/${state.normalizedCode}/end`, {
      method: 'POST',
    });
    if (!res.ok) {
      showToast(res.data.error || 'Failed to end meeting.');
      return;
    }
    await showTerminalStatus('Meeting ended', 'You ended the meeting for everyone.');
  }

  async function toggleMic() {
    if (!state.room) return;
    try {
      await state.room.localParticipant.setMicrophoneEnabled(!state.micEnabled);
      syncLocalMediaFlags();
      renderMedia();
    } catch (err) {
      showToast(err && err.message ? err.message : 'Unable to toggle microphone.');
    }
  }

  async function toggleCamera() {
    if (!state.room) return;
    try {
      await state.room.localParticipant.setCameraEnabled(!state.cameraEnabled);
      syncLocalMediaFlags();
      renderMedia();
    } catch (err) {
      showToast(err && err.message ? err.message : 'Unable to toggle camera.');
    }
  }

  async function toggleScreenShare() {
    if (!state.room) return;
    try {
      await state.room.localParticipant.setScreenShareEnabled(!state.screenEnabled);
      syncLocalMediaFlags();
      renderMedia();
    } catch (err) {
      showToast(err && err.message ? err.message : 'Screen sharing was cancelled or blocked.');
    }
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
    } catch {
      showToast('Copy failed. Please copy manually.');
    }
  }

  // Event bindings
  el.tabJoin.addEventListener('click', () => setActiveTab('join'));
  el.tabCreate.addEventListener('click', () => setActiveTab('create'));

  el.createForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setLandingError('');
    el.createSubmitBtn.disabled = true;

    const res = await apiFetch('/api/meetings', {
      method: 'POST',
      useStateToken: false,
      body: {
        name: el.hostName.value,
        maxParticipants: Number(el.maxParticipants.value),
      },
    });

    el.createSubmitBtn.disabled = false;
    if (!res.ok) {
      setLandingError(res.data.error || 'Could not create meeting.');
      return;
    }

    const normCode = normalizeCode(res.data.code);
    saveSession(normCode, res.data.code, res.data.token);
    const inviteUrl = new URL(window.location.origin);
    inviteUrl.searchParams.set('code', res.data.code);
    window.history.replaceState({}, '', inviteUrl.toString());

    await refreshState();
    startPolling();
  });

  el.joinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setLandingError('');
    const normCode = normalizeCode(el.joinCode.value);
    if (!normCode) {
      setLandingError('Please enter a meeting code.');
      return;
    }
    const existing = loadSession(normCode);

    el.joinSubmitBtn.disabled = true;
    const res = await apiFetch(`/api/meetings/${normCode}/join`, {
      method: 'POST',
      useStateToken: false,
      token: existing ? existing.token : undefined,
      body: {
        name: el.joinName.value,
      },
    });
    el.joinSubmitBtn.disabled = false;

    if (!res.ok) {
      setLandingError(res.data.error || 'Could not join meeting.');
      return;
    }

    saveSession(normCode, res.data.code, res.data.token);
    const inviteUrl = new URL(window.location.origin);
    inviteUrl.searchParams.set('code', res.data.code);
    window.history.replaceState({}, '', inviteUrl.toString());

    await refreshState();
    startPolling();
  });

  el.waitingLeaveBtn.addEventListener('click', handleLeave);
  el.leaveBtn.addEventListener('click', handleLeave);
  el.endBtn.addEventListener('click', handleEndMeeting);

  el.statusHomeBtn.addEventListener('click', () => {
    stopPolling();
    clearActiveCode();
    state.code = null;
    state.normalizedCode = null;
    state.token = null;
    window.history.replaceState({}, '', '/');
    setLandingError('');
    showView('landing');
  });

  el.copyCodeBtn.addEventListener('click', () => {
    if (state.code) copyText(state.code, 'Meeting code copied.');
  });

  el.copyLinkBtn.addEventListener('click', () => {
    if (!state.code) return;
    const url = new URL(window.location.origin);
    url.searchParams.set('code', state.code);
    copyText(url.toString(), 'Invite link copied.');
  });

  el.micBtn.addEventListener('click', toggleMic);
  el.cameraBtn.addEventListener('click', toggleCamera);
  el.screenBtn.addEventListener('click', toggleScreenShare);

  // Initialize from URL ?code= and sessionStorage
  async function init() {
    updateControlButtons();
    const params = new URLSearchParams(window.location.search);
    const urlCode = params.get('code');
    if (urlCode) {
      el.joinCode.value = urlCode.toUpperCase();
      setActiveTab('join');
    }

    const activeCode = sessionStorage.getItem(ACTIVE_CODE_KEY);
    if (activeCode && (!urlCode || normalizeCode(urlCode) === activeCode)) {
      const existing = loadSession(activeCode);
      if (existing) {
        state.normalizedCode = activeCode;
        state.code = existing.code;
        state.token = existing.token;
        await refreshState();
        if (!el.statusView.classList.contains('hidden')) {
          return;
        }
        startPolling();
        return;
      }
    }

    showView('landing');
    if (urlCode) {
      el.joinName.focus();
    }
  }

  init();
})();
