import { describe, expect, it } from 'vitest';
import { edNewString } from '../../../src/entities/spawn.js';

// ED_NewString (g_spawn.cpp): the map's "\n" is a newline, found by the game fuzzer on target_help's message.
describe('edNewString', () => {
  it('turns a backslash-n into a newline', () => {
    expect(edNewString('Use sewer tunnels to gain\\naccess to the Comm Center.')).toBe('Use sewer tunnels to gain\naccess to the Comm Center.');
  });

  it('keeps any other backslash and, as the C does, drops the character after it', () => {
    expect(edNewString('a\\tb')).toBe('a\\b');
  });

  it('leaves a trailing backslash and plain text alone', () => {
    expect(edNewString('plain')).toBe('plain');
    expect(edNewString('end\\')).toBe('end\\');
  });
});
