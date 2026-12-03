/** G_UseTargets (g_utils.cpp): the activation message and its noise, killtargets before targets. */
import { describe, expect, it, vi } from 'vitest';
import { createTestGame } from '@quake2ts/test-utils';
import { ServerFlags } from '@quake2ts/game';

function setup() {
  const { game } = createTestGame();
  const sys = game.entities;
  const sound = vi.spyOn(sys, 'sound').mockImplementation(() => {});
  const player = sys.spawn();
  player.classname = 'player';
  const trigger = sys.spawn();
  trigger.classname = 'trigger_once';
  return { sys, sound, player, trigger };
}

describe('G_UseTargets', () => {
  it("plays misc/talk1.wav on the activator with a message and no noise of its own", () => {
    const { sys, sound, player, trigger } = setup();
    trigger.message = 'This door is opened elsewhere';
    sys.useTargets(trigger, player);
    expect(sound).toHaveBeenCalledWith(player, 0, 'misc/talk1.wav', 1, 1, 0);
  });

  it('plays its own noise instead, and none at noise_index -1 or without a message', () => {
    const { sys, sound, player, trigger } = setup();
    vi.spyOn(sys.engine, 'soundIndex').mockImplementation(() => 7);
    trigger.noise_index = sys.soundIndex('misc/secret.wav');
    trigger.message = 'You found a secret area!';
    sys.useTargets(trigger, player);
    expect(sound).toHaveBeenLastCalledWith(player, 0, 'misc/secret.wav', 1, 1, 0);

    sound.mockClear();
    trigger.noise_index = -1;
    sys.useTargets(trigger, player);
    trigger.noise_index = 0;
    trigger.message = undefined;
    sys.useTargets(trigger, player);
    expect(sound).not.toHaveBeenCalled();
  });

  it('says nothing to a monster', () => {
    const { sys, sound, player, trigger } = setup();
    player.svflags |= ServerFlags.Monster;
    trigger.message = 'hello';
    sys.useTargets(trigger, player);
    expect(sound).not.toHaveBeenCalled();
  });

  it('removes its killtargets before it uses its targets', () => {
    const { sys, player, trigger } = setup();
    const order: string[] = [];
    const victim = sys.spawn();
    victim.targetname = 'both';
    victim.use = () => order.push('used victim');
    const target = sys.spawn();
    target.targetname = 'go';
    target.use = () => order.push(`used target, victim ${victim.inUse ? 'alive' : 'gone'}`);
    sys.finalizeSpawn(victim);
    sys.finalizeSpawn(target);
    trigger.killtarget = 'both';
    trigger.target = 'go';
    sys.useTargets(trigger, player);
    expect(order).toEqual(['used target, victim gone']);
  });
});
