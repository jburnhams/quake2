import { test } from 'vitest';
import { testWebGLRenderer } from '@quake2ts/test-utils';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const snapshotDir = path.join(__dirname, '..', '..', '__snapshots__');

function renderMarineScript(opts: {
  frame: number;
  camPos: [number, number, number];
  lookAt: [number, number, number];
}): string {
  return `
    const { mat4, Camera, createFallbackPlayerModel, createFallbackPlayerWeaponModel } = Quake2Engine;
    const player = createFallbackPlayerModel();
    const weapon = createFallbackPlayerWeaponModel();

    const world = {
      textures: new Map(),
      map: null,
    };
    renderer.uploadModels(world, {
      models: new Map([
        ['players/male/tris.md2', player.model],
        ['players/male/weapon.md2', weapon.model],
      ]),
      sprites: new Map(),
      textures: new Map([
        [player.skinName, player.texture],
        [weapon.skinName, weapon.texture],
      ]),
      missing: [],
    });

    const identity = mat4.create();
    const dlights = [
      { origin: { x: 80, y: -60, z: 70 }, color: { x: 1.0, y: 0.96, z: 0.88 }, intensity: 280, die: Infinity },
      { origin: { x: -60, y: 70, z: 40 }, color: { x: 0.45, y: 0.65, z: 0.95 }, intensity: 180, die: Infinity },
    ];

    const entities = [
      {
        id: 1,
        type: 'md2',
        model: player.model,
        skin: player.skinName,
        transform: identity,
        blend: { frame0: ${opts.frame}, frame1: ${opts.frame}, lerp: 0 },
        tint: [1, 1, 1, 1],
        ambientLight: 0.75,
      },
      {
        id: 2,
        type: 'md2',
        model: weapon.model,
        skin: weapon.skinName,
        transform: identity,
        blend: { frame0: ${opts.frame}, frame1: ${opts.frame}, lerp: 0 },
        tint: [1, 1, 1, 1],
        ambientLight: 0.75,
      },
    ];

    const camera = new Camera(320, 320);
    camera.setPosition(${opts.camPos[0]}, ${opts.camPos[1]}, ${opts.camPos[2]});
    camera.lookAt(${JSON.stringify(opts.lookAt)});
    camera.setPerspective(55, 1.0, 1, 500);

    renderer.renderFrame({
      camera,
      clearColor: [0.11, 0.13, 0.16, 1.0],
      width: 320,
      height: 320,
      time: 0,
      world,
      dlights,
    }, entities);
  `;
}

test('fallback player: 3/4 front standing pose with rifle', { timeout: 30000 }, async () => {
  await testWebGLRenderer(
    renderMarineScript({
      frame: 0,
      camPos: [68, -46, 22],
      lookAt: [4, 0, 2],
    }),
    {
      name: 'fallback-player-stand',
      description: 'Procedural fallback marine + rifle in standing pose (frame 0)',
      width: 320,
      height: 320,
      snapshotDir,
    },
  );
});

test('fallback player: running stride (frame 41)', { timeout: 30000 }, async () => {
  await testWebGLRenderer(
    renderMarineScript({
      frame: 41,
      camPos: [36, -74, 16],
      lookAt: [4, 0, 2],
    }),
    {
      name: 'fallback-player-run',
      description: 'Procedural fallback marine + rifle mid-sprint (frame 41)',
      width: 320,
      height: 320,
      snapshotDir,
    },
  );
});

test('fallback player: crouched pose (frame 135)', { timeout: 30000 }, async () => {
  await testWebGLRenderer(
    renderMarineScript({
      frame: 135,
      camPos: [64, -48, 14],
      lookAt: [4, 0, -6],
    }),
    {
      name: 'fallback-player-crouch',
      description: 'Procedural fallback marine + rifle crouched (frame 135)',
      width: 320,
      height: 320,
      snapshotDir,
    },
  );
});
