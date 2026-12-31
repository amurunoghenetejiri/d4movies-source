export function normaliseMeta<T extends Record<string, any>>(meta: T) {
  const { anime, ...rest } = meta;
  return anime ? { ...rest, anime: true } : rest;
}
