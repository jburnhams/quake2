import { describe, expect, it, vi } from 'vitest';
import { ConfigStringIndex } from '@quake2ts/shared';
import { createEntityFactory, createPlayerEntityFactory } from '@quake2ts/test-utils';
import type { Entity } from '../../../src/entities/entity.js';
import type { EntitySystem } from '../../../src/entities/system.js';
import { statusbarLayout } from '../../../src/player/statusbar.js';
import { ClientUserinfoChanged, infoValueForKey } from '../../../src/player/userinfo.js';

describe('statusbarLayout (G_InitStatusbar)', () => {
  it('draws the keys, the health bars and the story in single player', () => {
    const sp = statusbarLayout({ deathmatch: false, coop: false });
    expect(sp.startsWith('yb -24 xv 0 hnum xv 50 pic 0 if 2 xv 100 anum xv 150 pic 2 endif ')).toBe(true);
    expect(sp).toContain('if 44 xv 296 pic 44 endif if 45 xv 272 pic 45 endif if 46 xv 248 pic 46 endif ');
    expect(sp.endsWith('if 52 yt 24 health_bars endif story ')).toBe(true);
    expect(sp).not.toContain('lives_num');
  });

  it('adds the respawn line and the lives in coop', () => {
    expect(statusbarLayout({ deathmatch: false, coop: true })).toContain('if 49 xr -16 yt 2 lives_num 49 xr 0 yt 28 loc_rstring 0 $g_lives endif ');
  });

  it('draws the frags, spectator and chase lines in deathmatch, quoting a string with a space', () => {
    const dm = statusbarLayout({ deathmatch: true, coop: false });
    expect(dm).toContain('xr -50 yt 2 num 3 14 if 17 xv 0 yb -58 string2 "SPECTATOR MODE" endif ');
    expect(dm).toContain('string CHASING ');
    expect(dm.endsWith('if 27 yb -137 xr -26 pic 27 endif ')).toBe(true);
    expect(dm).not.toContain('story');
  });
});

describe('ClientUserinfoChanged', () => {
  const setup = (deathmatch = false) => {
    const configstring = vi.fn();
    const sys = { deathmatch, imports: { configstring } } as unknown as EntitySystem;
    const ent = createEntityFactory(createPlayerEntityFactory()) as unknown as Entity;
    ent.index = 3;
    return { configstring, sys, ent };
  };

  it('shows the name and skin to other clients, and takes the fov and hand', () => {
    const { configstring, sys, ent } = setup();
    ClientUserinfoChanged(ent, '\\name\\Ranger\\skin\\female/athena\\hand\\1\\fov\\110', sys);
    expect(configstring).toHaveBeenCalledWith(ConfigStringIndex.PlayerSkins + 2, 'Ranger\\female/athena\\');
    expect(configstring).toHaveBeenCalledWith(ConfigStringIndex.General + 2 + 2, 'Ranger');
    expect(ent.client!.fov).toBe(110);
    expect((ent.client!.pers as { hand?: number }).hand).toBe(1);
  });

  it('falls back to badinfo, male/grunt, right-handed and the narrowest fov', () => {
    const { configstring, sys, ent } = setup();
    ClientUserinfoChanged(ent, '', sys);
    expect(configstring).toHaveBeenCalledWith(ConfigStringIndex.PlayerSkins + 2, 'badinfo\\male/grunt\\');
    expect(ent.client!.fov).toBe(1);
    expect((ent.client!.pers as { hand?: number }).hand).toBe(0);
  });

  it('makes a spectator only in deathmatch', () => {
    const sp = setup();
    ClientUserinfoChanged(sp.ent, '\\name\\a\\spectator\\1', sp.sys);
    expect(sp.ent.client!.pers.spectator).toBe(false);
    const dm = setup(true);
    ClientUserinfoChanged(dm.ent, '\\name\\a\\spectator\\1', dm.sys);
    expect(dm.ent.client!.pers.spectator).toBe(true);
  });

  it('reads values out of a userinfo string', () => {
    expect(infoValueForKey('\\name\\player\\skin\\male/grunt', 'skin')).toBe('male/grunt');
    expect(infoValueForKey('\\name\\player', 'skin')).toBeUndefined();
  });
});

describe('the userinfo fov through spawning (PutClientInServer)', () => {
  it('keeps the fov the client asked for once the player has spawned', async () => {
    const { createGame, createLocalPlayerClient } = await import('../../../src/index.js');
    const { createGameImportsAndEngine } = await import('@quake2ts/test-utils');
    const { imports, engine } = createGameImportsAndEngine();
    const game = createGame(imports, engine, { gravity: { x: 0, y: 0, z: -800 } });
    game.init(0);
    const player = game.clientBegin(createLocalPlayerClient('\\name\\Ranger\\fov\\110'));
    expect(player.client!.fov).toBe(110);
    game.respawn(player);
    expect(player.client!.fov).toBe(110);
  });
});
