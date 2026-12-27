const { AccessToken, RoomServiceClient, TrackType } = require('livekit-server-sdk');

function toHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('wss://')) {
    return `https://${trimmed.slice(6)}`;
  }
  if (trimmed.startsWith('ws://')) {
    return `http://${trimmed.slice(5)}`;
  }
  return trimmed;
}

function isNotFoundError(err) {
  if (!err) return false;
  const status = err.status || err.statusCode || err.code;
  if (status === 404 || status === 'not_found' || status === 'NOT_FOUND') {
    return true;
  }
  const msg = String(err.message || '').toLowerCase();
  return (
    msg.includes('not found') ||
    msg.includes('does not exist') ||
    msg.includes('unknown room') ||
    msg.includes('unknown participant')
  );
}

function createLiveKitService({
  url = process.env.LIVEKIT_URL,
  apiKey = process.env.LIVEKIT_API_KEY,
  apiSecret = process.env.LIVEKIT_API_SECRET,
} = {}) {
  const cleanUrl = url ? url.trim() : '';
  const cleanKey = apiKey ? apiKey.trim() : '';
  const cleanSecret = apiSecret ? apiSecret.trim() : '';
  const isConfigured = Boolean(cleanUrl && cleanKey && cleanSecret);

  const httpUrl = isConfigured ? toHttpUrl(cleanUrl) : null;
  const roomService = isConfigured
    ? new RoomServiceClient(httpUrl, cleanKey, cleanSecret)
    : null;

  return {
    isConfigured,
    url: cleanUrl,

    async createParticipantToken({ roomName, identity, name, role }) {
      if (!isConfigured) {
        const err = new Error(
          'LiveKit is not configured. Fill in LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET in .env.'
        );
        err.status = 503;
        throw err;
      }

      const accessToken = new AccessToken(cleanKey, cleanSecret, {
        identity,
        name,
        metadata: JSON.stringify({ role }),
        ttl: '10m',
      });

      accessToken.addGrant({
        roomJoin: true,
        room: roomName,
        canPublish: true,
        canPublishData: false,
        canSubscribe: true,
        canUpdateOwnMetadata: false,
        roomAdmin: false,
      });

      return {
        token: await accessToken.toJwt(),
        url: cleanUrl,
      };
    },

    async muteParticipantAudio(roomName, identity) {
      if (!roomService) {
        return { mutedTracks: 0, alreadyMuted: 0, skipped: true };
      }

      let participant;
      try {
        participant = await roomService.getParticipant(roomName, identity);
      } catch (err) {
        if (isNotFoundError(err)) {
          return { mutedTracks: 0, alreadyMuted: 0 };
        }
        throw err;
      }

      const audioTracks = (participant.tracks || []).filter(
        (track) => track.type === TrackType.AUDIO
      );

      let mutedTracks = 0;
      let alreadyMuted = 0;

      for (const track of audioTracks) {
        if (track.muted) {
          alreadyMuted += 1;
          continue;
        }
        try {
          await roomService.mutePublishedTrack(roomName, identity, track.sid, true);
          mutedTracks += 1;
        } catch (err) {
          if (!isNotFoundError(err)) {
            throw err;
          }
        }
      }

      return { mutedTracks, alreadyMuted };
    },

    async removeParticipant(roomName, identity) {
      if (!roomService) {
        return { ok: true, skipped: true };
      }
      try {
        await roomService.removeParticipant(roomName, identity);
      } catch (err) {
        if (!isNotFoundError(err)) {
          throw err;
        }
      }
      return { ok: true };
    },

    async deleteRoom(roomName) {
      if (!roomService) {
        return { ok: true, skipped: true };
      }
      try {
        await roomService.deleteRoom(roomName);
      } catch (err) {
        if (!isNotFoundError(err)) {
          throw err;
        }
      }
      return { ok: true };
    },
  };
}

module.exports = {
  createLiveKitService,
  toHttpUrl,
};
