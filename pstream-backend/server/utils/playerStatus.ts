import { getClientNetwork } from './ip';

export interface PlayerStatus {
  user: string;
  room: string;
  host: boolean;
  nick?: string;
  source?: string;
  control?: boolean;
  content: {
    title: string;
    type: string;
    tmdb?: number | string;
    sid?: number;
    eid?: number;
    season?: number;
    episode?: number;
  };
  player: {
    playing: boolean;
    paused: boolean;
    loading: boolean;
    started: boolean;
    time: number;
    duration: number;
    volume: number;
    rate: number;
    buffered: number;
  };
  at: number;
}

export const playerStatusStore = new Map<string, Map<string, PlayerStatus[]>>();

export const CLEANUP_INTERVAL = 30 * 60 * 1000;
const KEEP_PER_USER = 5;
const MAX_ROOMS = 5000;
const MAX_USERS_PER_ROOM = 50;
const ROOM_WINDOW_MS = 10 * 60 * 1000;
const ROOMS_PER_NETWORK = 12;

export const ROOM_CODE = /^[A-Za-z0-9_-]{1,32}$/;
export const USER_ID = /^[^\p{Cc}]{1,64}$/u;

const roomsByNetwork = new Map<string, Map<string, number>>();

export function roomNetwork(ip: string): string {
  return ip.includes(':') ? getClientNetwork(ip) : ip;
}

export function mayUseRoom(net: string, room: string, now = Date.now()): boolean {
  if (!net) return true;
  let rooms = roomsByNetwork.get(net);
  if (!rooms) {
    rooms = new Map();
    roomsByNetwork.set(net, rooms);
  }
  for (const [code, at] of rooms) if (now - at > ROOM_WINDOW_MS) rooms.delete(code);
  if (!rooms.has(room) && rooms.size >= ROOMS_PER_NETWORK) return false;
  rooms.set(room, now);
  return true;
}

export function addPlayerStatus(status: PlayerStatus): boolean {
  let room = playerStatusStore.get(status.room);
  if (!room) {
    if (playerStatusStore.size >= MAX_ROOMS) return false;
    room = new Map();
    playerStatusStore.set(status.room, room);
  }
  let statuses = room.get(status.user);
  if (!statuses) {
    if (room.size >= MAX_USERS_PER_ROOM) return false;
    statuses = [];
    room.set(status.user, statuses);
  }
  statuses.push(status);
  if (statuses.length > KEEP_PER_USER) statuses.shift();
  return true;
}

function recent(statuses: PlayerStatus[], now: number): PlayerStatus[] {
  return statuses.filter(status => status.at >= now - CLEANUP_INTERVAL);
}

export function getRoomStatuses(room: string, now = Date.now()): Record<string, PlayerStatus[]> {
  const out: Record<string, PlayerStatus[]> = {};
  for (const [user, statuses] of playerStatusStore.get(room) ?? []) {
    const kept = recent(statuses, now);
    if (kept.length) out[user] = kept;
  }
  return out;
}

export function getUserStatuses(room: string, user: string, now = Date.now()): PlayerStatus[] {
  return recent(playerStatusStore.get(room)?.get(user) ?? [], now);
}

function cleanupOldStatuses(now = Date.now()) {
  for (const [code, room] of playerStatusStore) {
    for (const [user, statuses] of room) {
      const kept = recent(statuses, now);
      if (kept.length) room.set(user, kept);
      else room.delete(user);
    }
    if (room.size === 0) playerStatusStore.delete(code);
  }
  for (const [net, rooms] of roomsByNetwork) {
    for (const [code, at] of rooms) if (now - at > ROOM_WINDOW_MS) rooms.delete(code);
    if (rooms.size === 0) roomsByNetwork.delete(net);
  }
}

setInterval(cleanupOldStatuses, 5 * 60 * 1000).unref?.();

export function resetPlayerStatuses(): void {
  playerStatusStore.clear();
  roomsByNetwork.clear();
}
