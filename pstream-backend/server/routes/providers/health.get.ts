export default defineEventHandler(event => {
  event.node.res.setHeader('Content-Type', 'application/json');
  return { unhealthy: [], cooldown: {}, updated: Date.now() };
});
