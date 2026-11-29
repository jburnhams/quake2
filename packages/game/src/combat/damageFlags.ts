export enum DamageFlags {
  NONE = 0,
  RADIUS = 0x00000001,
  NO_ARMOR = 0x00000002,
  ENERGY = 0x00000004,
  NO_KNOCKBACK = 0x00000008,
  BULLET = 0x00000010,
  NO_PROTECTION = 0x00000020,
  DESTROY_ARMOR = 0x00000040,
  NO_REG_ARMOR = 0x00000080,
  NO_POWER_ARMOR = 0x00000100,
  NO_INDICATOR = 0x00000200,
  NO_DAMAGE_EFFECTS = 0x00000400, // Custom flag to suppress blood/sparks
}

/**
 * The edict->flags bits T_Damage reads, at their bits in ent_flags_t (g_local.h), so they are the
 * same bits as EntityFlags: they once sat at bits 0 to 3, where FL_FLY made every flying monster
 * take damage as if in god mode and FL_SWIM made swimming ones immortal.
 */
export enum EntityDamageFlags {
  /** FL_GODMODE */
  GODMODE = 1 << 4,
  /** FL_IMMORTAL is bit 34, past the 32 a flags number holds in bit operations; see hasImmortalFlag. */
  IMMORTAL = 2 ** 34,
  /** FL_NO_KNOCKBACK */
  NO_KNOCKBACK = 1 << 11,
  /** FL_NO_DAMAGE_EFFECTS */
  NO_DAMAGE_EFFECTS = 1 << 20,
}

/** FL_IMMORTAL (bit 34), read with arithmetic, since a bit operation would drop it. */
export function hasImmortalFlag(flags: number | undefined): boolean {
  return Math.floor((flags ?? 0) / 2 ** 34) % 2 === 1;
}

export function hasAnyDamageFlag(flags: number, mask: DamageFlags): boolean {
  return (flags & mask) !== 0;
}
