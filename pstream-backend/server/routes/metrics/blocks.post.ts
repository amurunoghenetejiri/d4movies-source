export default defineEventHandler(async event => {
  await readBody(event).catch(() => null);
  return { ok: true };
});
