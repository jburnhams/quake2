/**
 * The beasts' table and frame layout (beast.ts is the code). No imports, so that screens can read
 * it without loading the game's modules out of order.
 */
/** A blow with the head, teeth, hooves or tail at an enemy within reach. */
export interface BeastBlow {
  readonly damage: number;
  readonly kick: number;
}

export interface BeastSpec {
  /** The folder under models/monsters/. */
  readonly id: string;
  readonly label: string;
  /** Half the width of its square box, and its height above the box's floor at z = -24. */
  readonly half: number;
  readonly height: number;
  readonly health: number;
  readonly mass: number;
  /** Units run per frame. */
  readonly speed: number;
  /** The first attack clip. */
  readonly bite: BeastBlow;
  /** The second (the rear kick, or a heavier swing). */
  readonly kick: BeastBlow;
  /** Runs at the enemy and rams it. */
  readonly charge?: BeastBlow;
  /** Jumps onto the enemy. */
  readonly leap?: BeastBlow;
  /** Strikes the ground, hurting everything near it. */
  readonly stomp?: { readonly damage: number; readonly kick: number; readonly radius: number };
}

const spec = (s: BeastSpec): BeastSpec => s;

/** The boxes follow the sizes build-beasts.py prints: `half` is (length + width) / 4, so a long body is covered fairly. */
export const BEASTS: readonly BeastSpec[] = [
  spec({ id: 'cow', label: 'Cow', half: 32, height: 56, health: 200, mass: 350, speed: 18, bite: { damage: 12, kick: 150 }, kick: { damage: 20, kick: 300 }, charge: { damage: 25, kick: 400 } }),
  spec({ id: 'wolf', label: 'Wolf', half: 26, height: 44, health: 90, mass: 120, speed: 30, bite: { damage: 10, kick: 40 }, kick: { damage: 14, kick: 80 }, leap: { damage: 25, kick: 150 } }),
  spec({ id: 'bull', label: 'Bull', half: 34, height: 60, health: 300, mass: 400, speed: 22, bite: { damage: 18, kick: 200 }, kick: { damage: 22, kick: 300 }, charge: { damage: 35, kick: 500 } }),
  spec({ id: 'horse', label: 'Horse', half: 26, height: 72, health: 220, mass: 300, speed: 30, bite: { damage: 10, kick: 100 }, kick: { damage: 25, kick: 400 }, charge: { damage: 20, kick: 300 } }),
  spec({ id: 'deer', label: 'Deer', half: 22, height: 64, health: 100, mass: 150, speed: 30, bite: { damage: 12, kick: 150 }, kick: { damage: 15, kick: 200 }, charge: { damage: 22, kick: 250 } }),
  spec({ id: 'raptor', label: 'Velociraptor', half: 34, height: 56, health: 160, mass: 150, speed: 32, bite: { damage: 15, kick: 60 }, kick: { damage: 20, kick: 100 }, leap: { damage: 35, kick: 200 } }),
  spec({ id: 'trex', label: 'Tyrannosaurus', half: 64, height: 112, health: 900, mass: 900, speed: 24, bite: { damage: 40, kick: 250 }, kick: { damage: 50, kick: 350 }, stomp: { damage: 30, kick: 350, radius: 250 } }),
  spec({ id: 'triceratops', label: 'Triceratops', half: 56, height: 76, health: 600, mass: 800, speed: 20, bite: { damage: 25, kick: 250 }, kick: { damage: 30, kick: 350 }, charge: { damage: 45, kick: 600 } }),
  spec({ id: 'stegosaurus', label: 'Stegosaurus', half: 52, height: 80, health: 500, mass: 700, speed: 16, bite: { damage: 25, kick: 300 }, kick: { damage: 35, kick: 400 }, stomp: { damage: 25, kick: 300, radius: 200 } }),
];

export const beastClassname = (id: string): string => `monster_beast_${id}`;
/** The frame layout build-beasts.py writes, as [first, last]. */
export const BEAST_FRAMES = {
  stand: [0, 15], walk: [16, 27], run: [28, 35], attack: [36, 45], kick: [46, 55], jump: [56, 65], pain: [66, 71], death: [72, 87],
} as const;
