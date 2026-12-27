require('dotenv').config();

const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const {
  createSessionToken,
  verifySessionToken,
  extractBearerToken,
} = require('./src/auth');
const { MeetingStore, toPublicParticipant } = require('./src/meetings');
const { createLiveKitService } = require('./src/livekit');
const { registerFeatures, addExtras, cleanupFiles } = require('./src/features');

function getInviteUrl(req, displayCode) {
  const protocol = req.protocol;
  const host = req.get('host');
  return `${protocol}://${host}/?code=${encodeURIComponent(displayCode)}`;
}

function sendError(res, result) {
  const body = { error: result.error };
  if (result.code) {
    body.code = result.code;
  }
  return res.status(result.status || 400).json(body);
}

function createApp({
  sessionSecret,
  defaultMaxParticipants = 20,
  livekitService,
} = {}) {
  if (!sessionSecret || typeof sessionSecret !== 'string') {
    throw new Error('sessionSecret is required');
  }

  const store = new MeetingStore({ defaultMaxParticipants });
  const livekit = livekitService || createLiveKitService();
  const app = express();

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.use(express.json({ limit: '16kb' }));

  const livekitBundlePath = path.join(
    __dirname,
    'node_modules',
    'livekit-client',
    'dist',
    'livekit-client.umd.js'
  );
  app.get('/vendor/livekit-client.umd.js', (req, res) => {
    res.sendFile(livekitBundlePath);
  });

  app.use(express.static(path.join(__dirname, 'public')));

  function requireSession(req, res, next) {
    const rawToken = extractBearerToken(req);
    const session = verifySessionToken(rawToken, sessionSecret);
    if (!session) {
      return res.status(401).json({ error: 'Invalid or missing session token' });
    }
    const auth = store.authorize(session, req.params.code);
    if (auth.error) {
      return sendError(res, auth);
    }
    req.meeting = auth.meeting;
    req.participant = auth.participant;
    return next();
  }

  app.post('/api/meetings', (req, res) => {
    const hostName = req.body && req.body.name;
    const maxParticipants = req.body && req.body.maxParticipants;

    const created = store.createMeeting({ hostName, maxParticipants });
    if (created.error) {
      return sendError(res, created);
    }

    const { meeting, participant } = created;
    const token = createSessionToken(
      { sid: participant.sid, code: meeting.code },
      sessionSecret
    );

    return res.status(201).json({
      code: meeting.displayCode,
      inviteUrl: getInviteUrl(req, meeting.displayCode),
      token,
      maxParticipants: meeting.maxParticipants,
      self: toPublicParticipant(participant),
    });
  });

  app.post('/api/meetings/:code/join', (req, res) => {
    const rawToken = extractBearerToken(req);
    const existingSession = rawToken ? verifySessionToken(rawToken, sessionSecret) : null;
    const name = req.body && req.body.name;

    const result = store.requestJoin({
      code: req.params.code,
      name,
      existingSession,
    });
    if (result.error) {
      return sendError(res, result);
    }

    const { meeting, participant, reused } = result;
    const token = reused
      ? rawToken
      : createSessionToken({ sid: participant.sid, code: meeting.code }, sessionSecret);

    return res.status(reused ? 200 : 201).json({
      code: meeting.displayCode,
      token,
      maxParticipants: meeting.maxParticipants,
      self: toPublicParticipant(participant),
    });
  });

  app.get('/api/meetings/:code/state', requireSession, (req, res) => {
    return res.json(addExtras(store.getState(req.meeting, req.participant), req.meeting, req.participant));
  });

  app.post('/api/meetings/:code/token', requireSession, async (req, res, next) => {
    try {
      if (req.meeting.ended) {
        return res.status(410).json({ error: 'This meeting has ended', code: 'ENDED' });
      }
      if (req.participant.status !== 'admitted') {
        return res.status(403).json({
          error: 'You must be approved by the host or an admin before joining media',
        });
      }

      const lk = await livekit.createParticipantToken({
        roomName: req.meeting.roomName,
        identity: req.participant.id,
        name: req.participant.name,
        role: req.participant.role,
      });

      return res.json({
        token: lk.token,
        url: lk.url,
        roomName: req.meeting.roomName,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/meetings/:code/waiting/:targetId/approve', requireSession, (req, res) => {
    const result = store.approveWaiting(req.meeting, req.participant, req.params.targetId);
    if (result.error) {
      return sendError(res, result);
    }
    return res.json({ ok: true, participant: toPublicParticipant(result.target) });
  });

  app.post('/api/meetings/:code/waiting/:targetId/reject', requireSession, (req, res) => {
    const result = store.rejectWaiting(req.meeting, req.participant, req.params.targetId);
    if (result.error) {
      return sendError(res, result);
    }
    return res.json({ ok: true, participant: toPublicParticipant(result.target) });
  });

  app.patch('/api/meetings/:code/participants/:targetId/role', requireSession, (req, res) => {
    const nextRole = req.body && req.body.role;
    const result = store.setRole(req.meeting, req.participant, req.params.targetId, nextRole);
    if (result.error) {
      return sendError(res, result);
    }
    return res.json({ ok: true, participant: toPublicParticipant(result.target) });
  });

  app.post(
    '/api/meetings/:code/participants/:targetId/mute',
    requireSession,
    async (req, res, next) => {
      try {
        const check = store.checkModeratePermission(
          req.meeting,
          req.participant,
          req.params.targetId,
          'mute'
        );
        if (check.error) {
          return sendError(res, check);
        }

        const result = await livekit.muteParticipantAudio(
          req.meeting.roomName,
          check.target.id
        );
        return res.json({
          ok: true,
          mutedTracks: result.mutedTracks,
          alreadyMuted: result.alreadyMuted || 0,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  app.post(
    '/api/meetings/:code/participants/:targetId/remove',
    requireSession,
    async (req, res, next) => {
      try {
        const result = store.removeParticipant(
          req.meeting,
          req.participant,
          req.params.targetId
        );
        if (result.error) {
          return sendError(res, result);
        }

        await livekit.removeParticipant(req.meeting.roomName, result.target.id);
        return res.json({ ok: true, participant: toPublicParticipant(result.target) });
      } catch (err) {
        return next(err);
      }
    }
  );

  app.post('/api/meetings/:code/end', requireSession, async (req, res, next) => {
    try {
      const result = store.endMeeting(req.meeting, req.participant);
      if (result.error) {
        return sendError(res, result);
      }

      cleanupFiles(req.meeting);
      await livekit.deleteRoom(req.meeting.roomName);
      return res.json({ ok: true, ended: true });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/meetings/:code/leave', requireSession, async (req, res, next) => {
    try {
      const isHost = req.participant.role === 'host';
      const result = store.leaveMeeting(req.meeting, req.participant);
      if (result.shouldDisconnect && !isHost) {
        await livekit.removeParticipant(req.meeting.roomName, req.participant.id);
      }
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  registerFeatures(app, requireSession);

  app.use('/api', (req, res) => {
    return res.status(404).json({ error: 'API route not found' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON request body' });
    }
    const status = Number.isInteger(err && err.status) ? err.status : 500;
    const message =
      status < 500 ? err.message : 'Internal server error';
    if (status >= 500) {
      console.error('Server error:', err);
    }
    return res.status(status).json({ error: message });
  });

  return app;
}

if (require.main === module) {
  let sessionSecret = process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim();
  if (!sessionSecret) {
    sessionSecret = crypto.randomBytes(32).toString('hex');
    console.warn(
      'WARNING: SESSION_SECRET is not set in .env. Using a temporary random secret (sessions reset on restart).'
    );
  }

  const parsedPort = Number(process.env.PORT);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 3000;

  const parsedMax = Number(process.env.MAX_PARTICIPANTS);
  const defaultMaxParticipants =
    Number.isInteger(parsedMax) && parsedMax >= 2 ? parsedMax : 20;

  const livekitService = createLiveKitService();
  if (!livekitService.isConfigured) {
    console.warn(
      'WARNING: LiveKit credentials are missing in .env (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET). Media connections will return 503 until configured.'
    );
  }

  const app = createApp({ sessionSecret, defaultMaxParticipants, livekitService });
  app.listen(port, () => {
    console.log(`Xcreen Share listening on http://localhost:${port}`);
  });
}

module.exports = { createApp };
