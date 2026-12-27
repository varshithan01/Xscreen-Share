const crypto = require('node:crypto');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const MAX_NAME_LENGTH = 50;
const MIN_CAPACITY = 2;
const MAX_CAPACITY_LIMIT = 200;

const ROLE_ORDER = {
  host: 0,
  admin: 1,
  participant: 2,
};

function generateCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return code;
}

function normalizeCode(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw.toUpperCase().replace(/[\s-]+/g, '');
  if (cleaned.length !== CODE_LENGTH) {
    return null;
  }
  for (const ch of cleaned) {
    if (!CODE_ALPHABET.includes(ch)) {
      return null;
    }
  }
  return cleaned;
}

function formatCode(normalized) {
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

function sanitizeName(raw) {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > MAX_NAME_LENGTH) {
    return null;
  }
  return cleaned;
}

function toPublicParticipant(participant) {
  return {
    id: participant.id,
    name: participant.name,
    role: participant.role,
    status: participant.status,
    joinedAt: participant.joinedAt,
  };
}

class MeetingStore {
  constructor({ defaultMaxParticipants = 20 } = {}) {
    this.defaultMaxParticipants = this._parseCapacity(defaultMaxParticipants) ?? 20;
    this.meetings = new Map();
  }

  _parseCapacity(value) {
    if (value === undefined || value === null || value === '') {
      return null;
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < MIN_CAPACITY || parsed > MAX_CAPACITY_LIMIT) {
      return undefined;
    }
    return parsed;
  }

  _generateUniqueCode() {
    let code = generateCode();
    while (this.meetings.has(code)) {
      code = generateCode();
    }
    return code;
  }

  getAdmittedCount(meeting) {
    let count = 0;
    for (const participant of meeting.participantsBySid.values()) {
      if (participant.status === 'admitted') {
        count += 1;
      }
    }
    return count;
  }

  createMeeting({ hostName, maxParticipants } = {}) {
    const cleanName = sanitizeName(hostName);
    if (!cleanName) {
      return {
        error: `Host name is required (1-${MAX_NAME_LENGTH} characters)`,
        status: 400,
      };
    }

    const parsedCapacity = this._parseCapacity(maxParticipants);
    if (parsedCapacity === undefined) {
      return {
        error: `Max participants must be a whole number between ${MIN_CAPACITY} and ${MAX_CAPACITY_LIMIT}`,
        status: 400,
      };
    }

    const code = this._generateUniqueCode();
    const meeting = {
      code,
      displayCode: formatCode(code),
      roomName: `xcreen-${code}`,
      maxParticipants: parsedCapacity ?? this.defaultMaxParticipants,
      createdAt: Date.now(),
      ended: false,
      endedAt: null,
      participantsBySid: new Map(),
      participantsById: new Map(),
      removedSessions: new Set(),
      rejectedSessions: new Set(),
      messages: [],
      nextMessageId: 1,
    };

    const host = {
      sid: crypto.randomUUID(),
      id: crypto.randomUUID(),
      name: cleanName,
      role: 'host',
      status: 'admitted',
      joinedAt: Date.now(),
    };

    meeting.participantsBySid.set(host.sid, host);
    meeting.participantsById.set(host.id, host);
    this.meetings.set(code, meeting);

    return { meeting, participant: host };
  }

  getMeeting(rawCode) {
    const code = normalizeCode(rawCode);
    if (!code) {
      return null;
    }
    return this.meetings.get(code) || null;
  }

  requestJoin({ code: rawCode, name, existingSession } = {}) {
    const code = normalizeCode(rawCode);
    if (!code) {
      return { error: 'Invalid meeting code format', status: 400 };
    }

    const meeting = this.meetings.get(code);
    if (!meeting) {
      return { error: 'Meeting not found', status: 404 };
    }

    if (meeting.ended) {
      return { error: 'This meeting has ended', status: 410, code: 'ENDED' };
    }

    if (existingSession && existingSession.code === code) {
      if (meeting.removedSessions.has(existingSession.sid)) {
        return {
          error: 'You were removed from this meeting and cannot rejoin with the same session',
          status: 403,
          code: 'REMOVED',
        };
      }
      if (meeting.rejectedSessions.has(existingSession.sid)) {
        return {
          error: 'Your request to join this meeting was rejected',
          status: 403,
          code: 'REJECTED',
        };
      }

      const existing = meeting.participantsBySid.get(existingSession.sid);
      if (existing && (existing.status === 'waiting' || existing.status === 'admitted')) {
        return { meeting, participant: existing, reused: true };
      }

      if (existing && existing.status === 'left') {
        const cleanName = sanitizeName(name) || existing.name;
        if (this.getAdmittedCount(meeting) >= meeting.maxParticipants) {
          return {
            error: `Meeting is full (maximum ${meeting.maxParticipants} participants)`,
            status: 409,
            code: 'FULL',
          };
        }
        existing.name = cleanName;
        existing.role = 'participant';
        existing.status = 'waiting';
        existing.joinedAt = Date.now();
        return { meeting, participant: existing, reused: true };
      }
    }

    const cleanName = sanitizeName(name);
    if (!cleanName) {
      return {
        error: `Name is required (1-${MAX_NAME_LENGTH} characters)`,
        status: 400,
      };
    }

    if (this.getAdmittedCount(meeting) >= meeting.maxParticipants) {
      return {
        error: `Meeting is full (maximum ${meeting.maxParticipants} participants)`,
        status: 409,
        code: 'FULL',
      };
    }

    const participant = {
      sid: crypto.randomUUID(),
      id: crypto.randomUUID(),
      name: cleanName,
      role: 'participant',
      status: 'waiting',
      joinedAt: Date.now(),
    };

    meeting.participantsBySid.set(participant.sid, participant);
    meeting.participantsById.set(participant.id, participant);

    return { meeting, participant, reused: false };
  }

  authorize(session, rawCode) {
    const code = normalizeCode(rawCode);
    if (!code) {
      return { error: 'Invalid meeting code format', status: 400 };
    }
    if (!session) {
      return { error: 'Authentication required', status: 401 };
    }
    if (session.code !== code) {
      return { error: 'Session token does not match this meeting', status: 403 };
    }

    const meeting = this.meetings.get(code);
    if (!meeting) {
      return { error: 'Meeting not found', status: 404 };
    }

    if (meeting.removedSessions.has(session.sid)) {
      return {
        error: 'You were removed from this meeting and cannot rejoin with the same session',
        status: 403,
        code: 'REMOVED',
      };
    }

    const participant = meeting.participantsBySid.get(session.sid);
    if (!participant) {
      return { error: 'Session not found for this meeting', status: 401 };
    }

    return { meeting, participant };
  }

  getState(meeting, caller) {
    const admittedCount = meeting.ended ? 0 : this.getAdmittedCount(meeting);
    const isAdmitted = !meeting.ended && caller.status === 'admitted';
    const canManageWaiting = isAdmitted && (caller.role === 'host' || caller.role === 'admin');

    const participants = [];
    const waiting = [];

    if (isAdmitted) {
      for (const p of meeting.participantsBySid.values()) {
        if (p.status === 'admitted') {
          participants.push(toPublicParticipant(p));
        } else if (canManageWaiting && p.status === 'waiting') {
          waiting.push(toPublicParticipant(p));
        }
      }
      participants.sort((a, b) => {
        const diff = (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9);
        return diff !== 0 ? diff : a.joinedAt - b.joinedAt;
      });
      waiting.sort((a, b) => a.joinedAt - b.joinedAt);
    }

    return {
      code: meeting.displayCode,
      ended: meeting.ended,
      maxParticipants: meeting.maxParticipants,
      admittedCount,
      self: toPublicParticipant(caller),
      participants,
      waiting,
      messages: isAdmitted ? meeting.messages : [],
    };
  }

  approveWaiting(meeting, caller, targetId) {
    if (meeting.ended) {
      return { error: 'This meeting has ended', status: 410, code: 'ENDED' };
    }
    if (caller.status !== 'admitted' || (caller.role !== 'host' && caller.role !== 'admin')) {
      return { error: 'Only the host or an admin can approve waiting participants', status: 403 };
    }

    const target = meeting.participantsById.get(targetId);
    if (!target || target.status !== 'waiting') {
      return { error: 'Participant is not in the waiting room', status: 404 };
    }

    if (this.getAdmittedCount(meeting) >= meeting.maxParticipants) {
      return {
        error: `Meeting is full (maximum ${meeting.maxParticipants} participants)`,
        status: 409,
        code: 'FULL',
      };
    }

    target.status = 'admitted';
    return { target };
  }

  rejectWaiting(meeting, caller, targetId) {
    if (meeting.ended) {
      return { error: 'This meeting has ended', status: 410, code: 'ENDED' };
    }
    if (caller.status !== 'admitted' || (caller.role !== 'host' && caller.role !== 'admin')) {
      return { error: 'Only the host or an admin can reject waiting participants', status: 403 };
    }

    const target = meeting.participantsById.get(targetId);
    if (!target || target.status !== 'waiting') {
      return { error: 'Participant is not in the waiting room', status: 404 };
    }

    target.status = 'rejected';
    meeting.rejectedSessions.add(target.sid);
    return { target };
  }

  setRole(meeting, caller, targetId, nextRole) {
    if (meeting.ended) {
      return { error: 'This meeting has ended', status: 410, code: 'ENDED' };
    }
    if (caller.status !== 'admitted' || caller.role !== 'host') {
      return { error: 'Only the host can promote or demote admins', status: 403 };
    }
    if (nextRole !== 'admin' && nextRole !== 'participant') {
      return { error: 'Role must be admin or participant', status: 400 };
    }

    const target = meeting.participantsById.get(targetId);
    if (!target || target.status !== 'admitted') {
      return { error: 'Participant not found in meeting', status: 404 };
    }
    if (target.id === caller.id || target.role === 'host') {
      return { error: 'Cannot change the host role', status: 400 };
    }

    target.role = nextRole;
    return { target };
  }

  checkModeratePermission(meeting, caller, targetId, action) {
    if (meeting.ended) {
      return { error: 'This meeting has ended', status: 410, code: 'ENDED' };
    }
    if (caller.status !== 'admitted' || (caller.role !== 'host' && caller.role !== 'admin')) {
      return { error: 'Only the host or an admin can perform this action', status: 403 };
    }

    const target = meeting.participantsById.get(targetId);
    if (!target || target.status !== 'admitted') {
      return { error: 'Participant not found in meeting', status: 404 };
    }

    if (action === 'remove' && target.id === caller.id) {
      return { error: 'You cannot remove yourself; use Leave instead', status: 400 };
    }

    if (caller.role === 'admin' && target.role === 'host') {
      return { error: 'Admins cannot act on the host', status: 403 };
    }

    return { target };
  }

  removeParticipant(meeting, caller, targetId) {
    const check = this.checkModeratePermission(meeting, caller, targetId, 'remove');
    if (check.error) {
      return check;
    }

    check.target.status = 'removed';
    meeting.removedSessions.add(check.target.sid);
    return { target: check.target };
  }

  endMeeting(meeting, caller) {
    if (caller.status !== 'admitted' || caller.role !== 'host') {
      return { error: 'Only the host can end the meeting', status: 403 };
    }
    if (!meeting.ended) {
      meeting.ended = true;
      meeting.endedAt = Date.now();
    }
    return { meeting };
  }

  leaveMeeting(meeting, caller) {
    if (meeting.ended) {
      return { shouldDisconnect: false };
    }
    if (caller.role === 'host') {
      // Keep the host seat reserved so the host can rejoin without ending the meeting.
      return { shouldDisconnect: true };
    }
    if (caller.status === 'waiting' || caller.status === 'admitted') {
      caller.status = 'left';
      return { shouldDisconnect: true };
    }
    return { shouldDisconnect: false };
  }
}

module.exports = {
  MeetingStore,
  normalizeCode,
  formatCode,
  sanitizeName,
  toPublicParticipant,
};
