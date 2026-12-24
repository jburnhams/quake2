import type { NavData } from '@quake2ts/game';

/** The movement map made for this level (packages/bot/scripts/navgraphs.ts), if there is one. */
export async function loadNavigation(mapHash: string): Promise<NavData | undefined> {
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}nav/${mapHash}.json`);
    return response.ok ? ((await response.json()) as NavData) : undefined;
  } catch {
    // without it they find their way by the floor alone
    return undefined;
  }
}
