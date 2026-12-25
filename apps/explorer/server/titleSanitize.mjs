/** Sanitizes Quake II / Paintball 2 worldspawn titles (color escapes, NBSP, literal `\n`, control bytes). */
export function sanitizeWorldspawnTitle(raw) {
  return raw
    .replace(/[\x86-\x89]./g, '')
    .replace(/\xa0/g, ' ')
    .replace(/\\n/g, ' ')
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
