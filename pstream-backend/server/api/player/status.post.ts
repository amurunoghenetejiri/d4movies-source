import { defineEventHandler, readBody, createError } from 'h3';
import { getIp } from '~/utils/ip';
import {
  addPlayerStatus,
  mayUseRoom,
  roomNetwork,
  PlayerStatus,
  ROOM_CODE,
  USER_ID,
} from '~/utils/playerStatus';

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const id = (value: unknown) => (typeof value === 'string' ? text(value, 32) : num(value));

export default defineEventHandler(async event => {
  const body = await readBody(event).catch(() => null);

  if (!body || typeof body.user !== 'string' || typeof body.room !== 'string') {
    throw createError({
      statusCode: 400,
      statusMessage: 'missing required fields: user, room',
    });
  }
  if (!USER_ID.test(body.user) || !ROOM_CODE.test(body.room)) {
    throw createError({ statusCode: 400, statusMessage: 'invalid user or room' });
  }
  if (['febbox', 'torbox'].includes(text(body.source, 32)?.toLowerCase() ?? '')) {
    throw createError({ statusCode: 400, statusMessage: 'invalid source' });
  }
  if (!mayUseRoom(roomNetwork(getIp(event)), body.room)) {
    throw createError({ statusCode: 429, statusMessage: 'too many rooms' });
  }

  const status: PlayerStatus = {
    user: body.user,
    room: body.room,
    host: body.host === true,
    control: body.host === true ? !!body.control : undefined,
    nick: text(body.nick, 32),
    source: text(body.source, 32),
    content: {
      title: text(body.content?.title, 200) ?? 'Unknown',
      type: text(body.content?.type, 20) ?? 'Unknown',
      tmdb: id(body.content?.tmdb),
      sid: num(body.content?.sid),
      eid: num(body.content?.eid),
      season: num(body.content?.season),
      episode: num(body.content?.episode),
    },
    player: {
      playing: body.player?.playing === true,
      paused: body.player?.paused === true,
      loading: body.player?.loading === true,
      started: body.player?.started === true,
      time: num(body.player?.time) ?? 0,
      duration: num(body.player?.duration) ?? 0,
      volume: num(body.player?.volume) ?? 0,
      rate: num(body.player?.rate) ?? 1,
      buffered: num(body.player?.buffered) ?? 0,
    },
    at: Date.now(),
  };

  if (!addPlayerStatus(status)) {
    throw createError({ statusCode: 503, statusMessage: 'watch parties are full' });
  }

  return { success: true, at: status.at };
});
