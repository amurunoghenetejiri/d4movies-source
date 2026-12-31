import { isIsoLanguage } from './languages';

type Element = { id: number; start: number; data: number; end: number };
const limit = 2 * 1024 * 1024;
const output = 512 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });

function invalid(): never {
  throw new Error('Invalid Matroska');
}

function vint(bytes: Buffer, offset: number, id = false) {
  const first = bytes[offset];
  if (!first) return invalid();
  let length = 1;
  let mask = 128;
  while (!(first & mask)) {
    length++;
    mask /= 2;
  }
  if (length > (id ? 4 : 8) || offset + length > bytes.length) return invalid();
  let value = id ? first : first - mask;
  let unknown = !id && value === mask - 1;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[offset + i];
    unknown &&= bytes[offset + i] === 255;
  }
  if (unknown) return { value: -1, length };
  if (!Number.isSafeInteger(value)) return invalid();
  return { value, length };
}

function element(bytes: Buffer, start: number): Element {
  const id = vint(bytes, start, true);
  const size = vint(bytes, start + id.length);
  const data = start + id.length + size.length;
  const end = size.value < 0 ? -1 : data + size.value;
  if (!Number.isSafeInteger(end)) return invalid();
  return { id: id.value, start, data, end };
}

function uint(bytes: Buffer) {
  if (!bytes.length || bytes.length > 8) return invalid();
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  if (!Number.isSafeInteger(value)) return invalid();
  return value;
}

function text(bytes: Buffer) {
  return decoder.decode(bytes);
}

function code(value: string) {
  if (!/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(value) || value.length > 64) return null;
  const language = new Intl.Locale(value.split(/[-_]/)[0]).language;
  return isIsoLanguage(language) ? language : null;
}

function stamp(ms: number) {
  return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(
    Math.floor(ms / 60000) % 60
  ).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(
    ms % 1000
  ).padStart(3, '0')}`;
}

export async function matroskaText(
  read: (start: number, length: number) => Promise<Buffer>,
  index: number,
  language: string
): Promise<string | null> {
  if (!Number.isInteger(index) || index < 0 || index > 127 || !isIsoLanguage(language)) return null;
  let calls = 0;
  let fetched = 0;
  let nodes = 0;
  const cache: { start: number; bytes: Buffer }[] = [];
  const pending = new Map<number, Promise<Buffer>>();
  const parsed = new WeakMap<Buffer, Element[]>();
  async function bytes(start: number, length: number) {
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(length) ||
      start < 0 ||
      length < 1 ||
      !Number.isSafeInteger(start + length)
    )
      return invalid();
    for (const item of cache) {
      const offset = start - item.start;
      if (offset >= 0 && offset + length <= item.bytes.length)
        return item.bytes.subarray(offset, offset + length);
    }
    const size = Math.max(1024, length);
    const shared = pending.get(start);
    if (shared) {
      const data = await shared;
      if (data.length >= length) return data.subarray(0, length);
    }
    if (calls >= 512 || fetched + size > limit) return invalid();
    calls++;
    fetched += size;
    const request = read(start, size);
    pending.set(start, request);
    const data = await request;
    pending.delete(start);
    if (!Buffer.isBuffer(data) || data.length > size || data.length < length) return invalid();
    cache.push({ start, bytes: data });
    return data.subarray(0, length);
  }
  function children(data: Buffer) {
    const previous = parsed.get(data);
    if (previous) return previous;
    const result: Element[] = [];
    for (let start = 0; start < data.length;) {
      if (++nodes > 100000) return invalid();
      const child = element(data, start);
      if (child.end < child.data || child.end > data.length) return invalid();
      result.push(child);
      start = child.end;
    }
    parsed.set(data, result);
    return result;
  }
  function one(data: Buffer, id: number, required = true) {
    const found = children(data).filter(child => child.id === id);
    if (found.length > 1 || (required && !found.length)) return invalid();
    return found[0] ? data.subarray(found[0].data, found[0].end) : null;
  }
  function number(data: Buffer, id: number, fallback?: number) {
    const value = one(data, id, fallback === undefined);
    return value ? uint(value) : fallback!;
  }
  async function header(start: number, end: number) {
    const value = element(await bytes(start, Math.min(12, end - start)), 0);
    const result = {
      id: value.id,
      start,
      data: start + value.data,
      end: value.end < 0 ? -1 : start + value.end,
    };
    if (!Number.isSafeInteger(result.end) || result.end > end) return invalid();
    return result;
  }
  async function body(value: Element, maximum = 512 * 1024) {
    const length = value.end - value.data;
    if (length < 1 || length > maximum) return invalid();
    return bytes(value.data, length);
  }
  try {
    const ebml = await header(0, Number.MAX_SAFE_INTEGER);
    if (ebml.id !== 0x1a45dfa3) return null;
    const document = await body(ebml, 4096);
    if (
      text(one(document, 0x4282)!) !== 'matroska' ||
      number(document, 0x42f7, 1) > 1 ||
      number(document, 0x4285, 1) > 4 ||
      number(document, 0x42f2, 4) > 4 ||
      number(document, 0x42f3, 8) > 8
    )
      return null;
    const segment = await header(ebml.end, Number.MAX_SAFE_INTEGER);
    if (segment.id !== 0x18538067) return null;
    const end = segment.end < 0 ? Number.MAX_SAFE_INTEGER : segment.end;
    const seeks = new Map<number, number>();
    const heads: number[] = [];
    for (let start = segment.data, count = 0; start < end; count++) {
      if (count >= 64) return null;
      const child = await header(start, end);
      if (child.id === 0x1f43b675) break;
      if (child.end < child.data) return null;
      if (child.id === 0x114d9b74) heads.push(child.start);
      start = child.end;
      if (heads.length) break;
    }
    const visited = new Set<number>();
    for (let i = 0; i < heads.length; i++) {
      if (visited.has(heads[i]) || visited.size >= 8) return null;
      visited.add(heads[i]);
      const head = await header(heads[i], end);
      if (head.id !== 0x114d9b74) return null;
      const data = await body(head, 128 * 1024);
      for (const entry of children(data)) {
        if (entry.id !== 0x4dbb) continue;
        const seek = data.subarray(entry.data, entry.end);
        const id = uint(one(seek, 0x53ab)!);
        const position = number(seek, 0x53ac) + segment.data;
        if (!Number.isSafeInteger(position) || position < segment.data || position >= end)
          return null;
        if (id === 0x114d9b74) heads.push(position);
        else {
          if (seeks.has(id) && seeks.get(id) !== position) return null;
          seeks.set(id, position);
        }
      }
    }
    async function metadata(id: number) {
      const position = seeks.get(id);
      if (position === undefined) return invalid();
      const value = await header(position, end);
      if (value.id !== id) return invalid();
      return body(value);
    }
    const info = await metadata(0x1549a966);
    const scale = number(info, 0x2ad7b1, 1000000);
    if (!scale || scale > 1000000000) return null;
    const tracks = await metadata(0x1654ae6b);
    const ids = new Set<number>();
    let relative = 0;
    let track: Buffer | undefined;
    let trackId = 0;
    for (const entry of children(tracks)) {
      if (entry.id !== 0xae) continue;
      const data = tracks.subarray(entry.data, entry.end);
      const id = number(data, 0xd7);
      const type = number(data, 0x83);
      if (!id || ids.has(id) || ids.size >= 256) return null;
      ids.add(id);
      if (type === 17 && relative++ === index) {
        track = data;
        trackId = id;
      }
    }
    if (!track) return null;
    const codec = text(one(track, 0x86)!);
    const styled = codec === 'S_TEXT/ASS' || codec === 'S_TEXT/SSA';
    const extra = one(track, 0x63a2, false);
    if (styled) {
      if (!extra || extra.length > 65536 || !/^\[Script Info\]\s*$/im.test(text(extra)))
        return null;
    } else if (codec !== 'S_TEXT/UTF8' || extra?.length) return null;
    const ietf = one(track, 0x22b59d, false);
    const legacy = one(track, 0x22b59c, false);
    if (code(ietf ? text(ietf) : legacy ? text(legacy) : '') !== language) return null;
    if (
      one(track, 0x6d80, false) ||
      one(track, 0x6624, false) ||
      number(track, 0x56aa, 0) !== 0 ||
      number(track, 0x537f, 0) !== 0
    )
      return null;
    const trackScale = one(track, 0x23314f, false);
    if (
      trackScale &&
      (trackScale.length === 4
        ? trackScale.readFloatBE(0) !== 1
        : trackScale.length !== 8 || trackScale.readDoubleBE(0) !== 1)
    )
      return null;
    const cues = await metadata(0x1c53bb6b);
    const positions = new Set<number>();
    const frames: { time: number; duration: number; value: string }[] = [];
    const indexed: { time: number; cue: Buffer }[] = [];
    let size = 8;
    for (const point of children(cues)) {
      if (point.id !== 0xbb) continue;
      const data = cues.subarray(point.data, point.end);
      const time = number(data, 0xb3);
      for (const entry of children(data)) {
        if (entry.id !== 0xb7) continue;
        const cue = data.subarray(entry.data, entry.end);
        if (number(cue, 0xf7) !== trackId) continue;
        if (indexed.length >= 8192 || number(cue, 0xea, 0) !== 0) return null;
        indexed.push({ time, cue });
      }
    }
    async function frame({ time, cue }: { time: number; cue: Buffer }) {
      const cluster = await header(segment.data + number(cue, 0xf1), end);
      if (cluster.id !== 0x1f43b675 || cluster.end < cluster.data) return null;
      const position = cluster.data + number(cue, 0xf0);
      if (positions.has(position) || position < cluster.data || position >= cluster.end)
        return null;
      positions.add(position);
      let clusterTime: number | undefined;
      for (let start = cluster.data, count = 0; start < position; count++) {
        if (count >= 16) return null;
        const child = await header(start, cluster.end);
        if (child.end < child.data || child.end > position) return null;
        if (child.id === 0xe7) {
          if (clusterTime !== undefined) return null;
          clusterTime = uint(await body(child, 8));
        } else if (child.id !== 0xbf && child.id !== 0xa7 && child.id !== 0xab) break;
        start = child.end;
      }
      if (clusterTime === undefined) return null;
      const group = await header(position, cluster.end);
      if (group.id !== 0xa0) return null;
      const blockGroup = await body(group, 64 * 1024);
      if (
        children(blockGroup).some(child => ![0xa1, 0x9b, 0xfb, 0xfa, 0xbf, 0xec].includes(child.id))
      )
        return null;
      const block = one(blockGroup, 0xa1)!;
      const duration = number(blockGroup, 0x9b);
      const blockTrack = vint(block, 0);
      if (
        blockTrack.value !== trackId ||
        block.length <= blockTrack.length + 3 ||
        block[blockTrack.length + 2] !== 0 ||
        !duration
      )
        return null;
      const actual = clusterTime + block.readInt16BE(blockTrack.length);
      if (actual !== time || number(cue, 0xb2, duration) !== duration) return null;
      const begin = (time * scale) / 1000000;
      const finish = ((time + duration) * scale) / 1000000;
      if (
        !Number.isSafeInteger(time * scale) ||
        !Number.isSafeInteger((time + duration) * scale) ||
        !Number.isInteger(begin) ||
        !Number.isInteger(finish) ||
        begin < 0 ||
        finish <= begin
      )
        return null;
      let payload = text(block.subarray(blockTrack.length + 3));
      if (styled) {
        const fields = payload.split(',');
        if (fields.length < 9 || !/^\d+$/.test(fields[0]) || !/^-?\d+$/.test(fields[1]))
          return null;
        payload = fields.slice(8).join(',');
        if (/\\p[1-9]/i.test(payload)) return true;
        payload = payload
          .replace(/\{[^{}]*\}/g, '')
          .replace(/\\[Nn]/g, '\n')
          .replace(/\\h/g, ' ');
      }
      const value = payload
        .replace(/\r\n?/g, '\n')
        .replace(/<[^<>]*>/g, '')
        .replace(/[\p{Cc}\p{Bidi_Control}]/gu, char => (char === '\n' || char === '\t' ? char : ''))
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n(?:[ \t]*\n)+/g, '\n')
        .trim();
      if (!value) return null;
      const rendered = `${stamp(begin)} --> ${stamp(finish)}\n${value}\n\n`;
      size += Buffer.byteLength(rendered);
      if (size > output) return null;
      frames.push({ time: begin, duration: finish, value });
      return true;
    }
    let next = 0;
    const worker = async () => {
      while (next < indexed.length) {
        if (!(await frame(indexed[next++]))) {
          next = indexed.length;
          return false;
        }
      }
      return true;
    };
    if (!(await Promise.all(Array.from({ length: 4 }, worker))).every(Boolean)) return null;
    if (!frames.length) return null;
    frames.sort((a, b) => a.time - b.time);
    return (
      'WEBVTT\n\n' +
      frames.map(row => `${stamp(row.time)} --> ${stamp(row.duration)}\n${row.value}\n\n`).join('')
    );
  } catch {
    return null;
  }
}
