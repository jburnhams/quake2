import { f, vectorCopy, vectorScale, type Vec3 } from './math.js';
import { rClipAndDrawPoly, rClipVerts } from './poly.js';
import { RF_TRANSLUCENT, type SoftState } from './state.js';

const sprLeft: Vec3 = [0, 0, 0];
const sprUp: Vec3 = [0, 0, 0];
const sprRight: Vec3 = [0, 0, 0];
const sprDown: Vec3 = [0, 0, 0];

/*
** R_DrawSprite
**
** Draw currententity / currentmodel as a single texture
** mapped polygon
*/
export function rDrawSprite(state: SoftState): void {
  const currentmodel = state.currentmodel;
  const currententity = state.currententity;
  if (!currentmodel || !currententity || !currentmodel.sprite) {
    return;
  }

  const psprite = currentmodel.sprite;
  if (psprite.numframes <= 0) {
    return;
  }

  currententity.frame = (currententity.frame % psprite.numframes) | 0;

  const psprframe = psprite.frames[currententity.frame]!;
  const skin = currentmodel.skins[currententity.frame];
  if (!skin || !skin.pixels[0]) {
    return;
  }

  const rPolydesc = state.r_polydesc;
  rPolydesc.pixels = skin.pixels[0];
  rPolydesc.pixel_width = psprframe.width;
  rPolydesc.pixel_height = psprframe.height;
  rPolydesc.dist = 0;

  // generate the sprite's axes, completely parallel to the viewplane.
  vectorCopy(state.vup, rPolydesc.vup);
  vectorCopy(state.vright, rPolydesc.vright);
  vectorCopy(state.vpn, rPolydesc.vpn);

  // build the sprite poster in worldspace
  vectorScale(rPolydesc.vright, f(psprframe.width - psprframe.originX), sprRight);
  vectorScale(rPolydesc.vup, f(psprframe.height - psprframe.originY), sprUp);
  vectorScale(rPolydesc.vright, f(-psprframe.originX), sprLeft);
  vectorScale(rPolydesc.vup, f(-psprframe.originY), sprDown);

  // invert UP vector for sprites
  rPolydesc.vup[0] = f(-rPolydesc.vup[0]);
  rPolydesc.vup[1] = f(-rPolydesc.vup[1]);
  rPolydesc.vup[2] = f(-rPolydesc.vup[2]);

  const pverts = rClipVerts[0];
  const entorg = state.r_entorigin;

  const pv0 = pverts[0]!;
  pv0[0] = f(f(entorg[0] + sprUp[0]) + sprLeft[0]);
  pv0[1] = f(f(entorg[1] + sprUp[1]) + sprLeft[1]);
  pv0[2] = f(f(entorg[2] + sprUp[2]) + sprLeft[2]);
  pv0[3] = 0;
  pv0[4] = 0;

  const pv1 = pverts[1]!;
  pv1[0] = f(f(entorg[0] + sprUp[0]) + sprRight[0]);
  pv1[1] = f(f(entorg[1] + sprUp[1]) + sprRight[1]);
  pv1[2] = f(f(entorg[2] + sprUp[2]) + sprRight[2]);
  pv1[3] = f(psprframe.width);
  pv1[4] = 0;

  const pv2 = pverts[2]!;
  pv2[0] = f(f(entorg[0] + sprDown[0]) + sprRight[0]);
  pv2[1] = f(f(entorg[1] + sprDown[1]) + sprRight[1]);
  pv2[2] = f(f(entorg[2] + sprDown[2]) + sprRight[2]);
  pv2[3] = f(psprframe.width);
  pv2[4] = f(psprframe.height);

  const pv3 = pverts[3]!;
  pv3[0] = f(f(entorg[0] + sprDown[0]) + sprLeft[0]);
  pv3[1] = f(f(entorg[1] + sprDown[1]) + sprLeft[1]);
  pv3[2] = f(f(entorg[2] + sprDown[2]) + sprLeft[2]);
  pv3[3] = 0;
  pv3[4] = f(psprframe.height);

  rPolydesc.nump = 4;
  rPolydesc.s_offset = f(rPolydesc.pixel_width >> 1);
  rPolydesc.t_offset = f(rPolydesc.pixel_height >> 1);
  vectorCopy(state.modelorg, rPolydesc.viewer_position);

  rPolydesc.stipple_parity = 1;
  if ((currententity.flags & RF_TRANSLUCENT) !== 0) {
    rClipAndDrawPoly(state, f(currententity.alpha), false, true);
  } else {
    rClipAndDrawPoly(state, f(1.0), false, true);
  }
  rPolydesc.stipple_parity = 0;
}
