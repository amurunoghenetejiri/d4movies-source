import { defineEventHandler, getQuery, createError } from 'h3';
import { getIp } from '~/utils/ip';
import {
  getRoomStatuses,
  getUserStatuses,
  mayUseRoom,
  roomNetwork,
  ROOM_CODE,
} from '~/utils/playerStatus';

export default defineEventHandler(event => {
  const query = getQuery(event);
  const userId = typeof query.user === 'string' ? query.user : '';
  const roomCode = typeof query.room === 'string' ? query.room : '';

  if (!roomCode) {
    throw createError({
      statusCode: 400,
      statusMessage: 'missing required query parameters: room and/or user',
    });
  }
  if (!ROOM_CODE.test(roomCode)) {
    throw createError({ statusCode: 400, statusMessage: 'invalid room' });
  }
  if (!mayUseRoom(roomNetwork(getIp(event)), roomCode)) {
    throw createError({ statusCode: 429, statusMessage: 'too many rooms' });
  }

  if (userId) {
    return {
      user: userId,
      room: roomCode,
      statuses: getUserStatuses(roomCode, userId),
    };
  }

  return {
    room: roomCode,
    users: getRoomStatuses(roomCode),
  };
});
