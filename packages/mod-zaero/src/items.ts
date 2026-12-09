import { ItemFlag, type ModItemDef } from '@quake2ts/game';

/**
 * Custom keys, weapons, ammo, and powerups from Zaero (Team Evolve, g_items.c).
 */
export const ZAERO_ITEMS: readonly ModItemDef[] = [
  // Keys
  {
    classname: 'key_landing_area',
    useName: 'Airfield Pass',
    worldModel: 'models/items/keys/key/tris.md2',
    icon: 'k_bluekey',
    flags: ItemFlag.Key | ItemFlag.StayCoop,
  },
  {
    classname: 'key_lab',
    useName: 'Laboratory Key',
    worldModel: 'models/items/keys/pass/tris.md2',
    icon: 'k_security',
    flags: ItemFlag.Key | ItemFlag.StayCoop,
  },
  {
    classname: 'key_clearancepass',
    useName: 'Clearance Pass',
    worldModel: 'models/items/keys/pass/tris.md2',
    icon: 'k_security',
    flags: ItemFlag.Key | ItemFlag.StayCoop,
  },
  {
    classname: 'key_energy',
    useName: 'Energy Key',
    worldModel: 'models/items/keys/energy/tris.md2',
    icon: 'k_energy',
    flags: ItemFlag.Key | ItemFlag.StayCoop,
  },
  {
    classname: 'key_lava',
    useName: 'Lava Key',
    worldModel: 'models/items/keys/lava/tris.md2',
    icon: 'k_lava',
    flags: ItemFlag.Key | ItemFlag.StayCoop,
  },
  {
    classname: 'key_slime',
    useName: 'Slime Key',
    worldModel: 'models/items/keys/slime/tris.md2',
    icon: 'k_slime',
    flags: ItemFlag.Key | ItemFlag.StayCoop,
  },

  // Weapons
  {
    classname: 'weapon_flaregun',
    useName: 'Flare Gun',
    worldModel: 'models/weapons/g_flare/tris.md2',
    pickupSound: 'misc/w_pkup.wav',
    icon: 'w_flare',
    flags: ItemFlag.Weapon | ItemFlag.StayCoop,
    precaches: 'models/objects/flare/tris.md2 weapons/flare/shoot.wav weapons/flare/flarehis.wav',
  },
  {
    classname: 'weapon_sniperrifle',
    useName: 'Sniper Rifle',
    worldModel: 'models/weapons/g_sniper/tris.md2',
    pickupSound: 'misc/w_pkup.wav',
    icon: 'w_sniper',
    flags: ItemFlag.Weapon | ItemFlag.StayCoop,
    precaches: 'weapons/sniper/beep.wav weapons/sniper/fire.wav',
  },
  {
    classname: 'weapon_soniccannon',
    useName: 'Sonic Cannon',
    worldModel: 'models/weapons/g_sonic/tris.md2',
    pickupSound: 'misc/w_pkup.wav',
    icon: 'w_sonic',
    flags: ItemFlag.Weapon | ItemFlag.StayCoop,
    precaches: 'weapons/sonic/sc_warm.wav weapons/sonic/sc_cool.wav weapons/sonic/sc_fire.wav',
  },

  // Ammo & Gadgets
  {
    classname: 'ammo_ired',
    useName: 'Ired',
    worldModel: 'models/items/ammo/ireds/tris.md2',
    worldModelFlags: 0,
    icon: 'w_ired',
    quantity: 3,
    flags: ItemFlag.Ammo,
    precaches: 'models/objects/ired/tris.md2 weapons/ired/las_set.wav weapons/ired/las_arm.wav',
  },
  {
    classname: 'ammo_empnuke',
    useName: 'EMPNuke',
    worldModel: 'models/weapons/g_enuke/tris.md2',
    icon: 'w_enuke',
    quantity: 1,
    flags: ItemFlag.Ammo,
    precaches: 'items/empnuke/emp_trg.wav',
  },
  {
    classname: 'ammo_flares',
    useName: 'Flares',
    worldModel: 'models/items/ammo/flares/tris.md2',
    worldModelFlags: 0,
    icon: 'a_flares',
    quantity: 3,
    flags: ItemFlag.Ammo,
  },
  {
    classname: 'ammo_plasmashield',
    useName: 'Plasma Shield',
    worldModel: 'models/items/plasma/tris.md2',
    pickupSound: 'misc/ar3_pkup.wav',
    icon: 'i_plasma',
    quantity: 5,
    flags: ItemFlag.Ammo,
    precaches: 'items/plasmashield/psactive.wav',
  },
  {
    classname: 'ammo_a2k',
    useName: 'A2K',
    worldModel: 'models/weapons/g_a2k/tris.md2',
    worldModelFlags: 0,
    icon: 'w_a2k',
    quantity: 1,
    flags: ItemFlag.Ammo,
    precaches: 'weapons/a2k/countdn.wav weapons/a2k/ak_exp01.wav',
  },
  {
    classname: 'item_visor',
    useName: 'Visor',
    worldModel: 'models/items/visor/tris.md2',
    pickupSound: 'items/pkup.wav',
    icon: 'i_visor',
    flags: ItemFlag.Powerup,
    precaches: 'items/visor/act.wav items/visor/deact.wav',
  },
];
