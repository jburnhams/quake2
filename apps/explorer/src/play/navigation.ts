import { decodeNavBinary, type NavData } from '@quake2ts/game';

/** The movement map made for this level (packages/bot/scripts/navgraphs.ts), if there is one. */
export async function loadNavigation(mapHash: string): Promise<NavData | undefined> {
  try {
    const bin = await fetch(`${import.meta.env.BASE_URL}nav/${mapHash}.q2nav`);
    if (bin.ok) {
      return await decodeNavBinary(new Uint8Array(await bin.arrayBuffer()));
    }
  } catch {
    // Fall back to legacy JSON format if binary nav is missing or unreadable.
  }
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}nav/${mapHash}.json`);
    return response.ok ? ((await response.json()) as NavData) : undefined;
  } catch {
    // without it they find their way by the floor alone
    return undefined;
  }
}
