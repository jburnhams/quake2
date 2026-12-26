import { describe, it, expect } from 'vitest';
import { OriginalClient } from '../../src/cl/client.js';

describe('OriginalClient stuffText cvars', () => {
  it('parses hand and cl_gun from svc_stufftext commands', () => {
    const client = new OriginalClient({ assets: {} as any });
    expect(client.hand).toBe(0);

    (client as any).stuffText('hand 2\n');
    expect(client.hand).toBe(2);

    (client as any).stuffText('setu hand "1"; cl_gun 0\n');
    expect(client.hand).toBe(1);
    expect((client as any).gun).toBe(false);

    (client as any).stuffText('set cl_gun 1\n');
    expect((client as any).gun).toBe(true);
  });
});
