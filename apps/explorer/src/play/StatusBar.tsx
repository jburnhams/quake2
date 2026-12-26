// Classic Quake II bottom HUD status bar for /play: renders health, ammo, armor, selected item,
// pickup toast, powerup countdown timer, held keys, and optional crosshair using Quake II's own
// `pics/` sprites (or HD WebP replacements from `hd.pk2` when enabled), with crisp fallbacks when
// a minimal stub or standalone mod omits an icon.
import * as React from 'react';
import { Crosshair, Heart, KeyRound, Shield, Zap } from 'lucide-react';
import type { FileSource } from '@quake2ts/engine';
import { hudDigitNames, type PlayerHudSnapshot } from './hud';
import { HudPicCache, type ResolvedHudPic } from './hudPics';

const DIGIT_NAMES: readonly string[] = [
  ...Array.from({ length: 10 }, (_, i) => `num_${i}`),
  'num_minus',
  ...Array.from({ length: 10 }, (_, i) => `anum_${i}`),
  'anum_minus',
];

export interface StatusBarProps {
  readonly hud: PlayerHudSnapshot;
  readonly files: FileSource;
  readonly hiResTextures: boolean;
  readonly dead?: boolean;
  readonly showCrosshair?: boolean;
  readonly liftForReplay?: boolean;
}

function HudSprite({
  pic,
  sizeClass,
}: {
  pic: ResolvedHudPic;
  sizeClass: string;
}) {
  return (
    <img
      src={pic.url}
      alt=""
      aria-hidden
      draggable={false}
      className={`${sizeClass} shrink-0 select-none object-contain ${pic.hiRes ? '' : '[image-rendering:pixelated]'}`}
    />
  );
}

function HudDigits({
  value,
  red,
  cache,
}: {
  value: number;
  red: boolean;
  cache: HudPicCache;
}) {
  const names = hudDigitNames(value, red);
  const pics = names.map((name) => cache.peek(name));
  const allReady = pics.length > 0 && pics.every((p): p is ResolvedHudPic => Boolean(p));

  if (allReady) {
    return (
      <span className="inline-flex min-w-12 items-center justify-end gap-0.5" aria-hidden>
        {pics.map((pic, i) => (
          <HudSprite key={`${names[i]}-${i}`} pic={pic} sizeClass="h-7 w-auto" />
        ))}
      </span>
    );
  }

  return (
    <span
      className={`inline-flex min-w-12 items-center justify-end font-mono text-2xl leading-none font-bold tabular-nums ${
        red ? 'text-destructive' : 'text-amber-200'
      }`}
      aria-hidden
    >
      {Math.max(-99, Math.min(999, Math.trunc(value)))}
    </span>
  );
}

function HudIcon({
  name,
  cache,
  fallback,
  sizeClass = 'size-7',
}: {
  name?: string;
  cache: HudPicCache;
  fallback: React.ReactNode;
  sizeClass?: string;
}) {
  const pic = name ? cache.peek(name) : null;
  if (pic) return <HudSprite pic={pic} sizeClass={sizeClass} />;
  return <span className={`inline-flex shrink-0 items-center justify-center ${sizeClass}`} aria-hidden>{fallback}</span>;
}

export function StatusBar({
  hud,
  files,
  hiResTextures,
  dead = false,
  showCrosshair = false,
  liftForReplay = false,
}: StatusBarProps) {
  const cache = React.useMemo(() => new HudPicCache(files, hiResTextures), [files, hiResTextures]);
  const [, setVersion] = React.useState(0);

  React.useEffect(() => {
    return () => cache.dispose();
  }, [cache]);

  const wantedKey = [
    hud.healthIcon ?? '',
    hud.ammoIcon ?? '',
    hud.armorIcon ?? '',
    hud.selectedIcon ?? '',
    hud.pickupIcon ?? '',
    hud.timerIcon ?? '',
    ...hud.keys,
  ].join('|');

  React.useEffect(() => {
    let cancelled = false;
    const wanted = new Set<string>(DIGIT_NAMES);
    for (const name of [
      hud.healthIcon,
      hud.ammoIcon,
      hud.armorIcon,
      hud.selectedIcon,
      hud.pickupIcon,
      hud.timerIcon,
      ...hud.keys,
    ]) {
      if (name) wanted.add(name);
    }

    const pending: Promise<ResolvedHudPic | null>[] = [];
    for (const name of wanted) {
      if (cache.peek(name) === undefined) pending.push(cache.load(name));
    }
    if (pending.length === 0) return;

    Promise.all(pending).then((results) => {
      if (!cancelled && results.some(Boolean)) setVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [cache, wantedKey]);

  const healthFlash = (hud.flashes & 1) !== 0;
  const armorFlash = (hud.flashes & 2) !== 0;
  const lowHealth = hud.health <= 25;
  const lowAmmo = Boolean(hud.ammoIcon) && hud.ammo <= 5;
  const showPickup = Boolean(hud.pickupName || hud.pickupIcon);
  const showSelectedName = Boolean(hud.selectedName && hud.selectedName !== hud.pickupName);
  const showTimer = Boolean(hud.timer > 0 && hud.timerIcon);
  const showSecondary = showPickup || showSelectedName || showTimer || hud.keys.length > 0;

  return (
    <>
      {showCrosshair && !dead ? (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 z-10 grid place-items-center"
        >
          <span className="relative block size-4 opacity-80 drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]">
            <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-amber-300" />
            <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-amber-300" />
          </span>
        </div>
      ) : null}

      <div
        role="region"
        aria-label="Status bar"
        className={`pointer-events-none absolute inset-x-0 z-10 flex flex-col items-center gap-1.5 px-3 ${
          liftForReplay ? 'bottom-14' : 'bottom-3'
        }`}
      >
        {showSecondary ? (
          <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
            {showPickup ? (
              <div
                aria-label={hud.pickupName ? `Picked up ${hud.pickupName}` : 'Pickup'}
                className="inline-flex items-center gap-1.5 rounded-control border border-amber-500/40 bg-background/80 px-2.5 py-1 text-xs font-mono text-amber-200 backdrop-blur-xs"
              >
                <HudIcon
                  name={hud.pickupIcon}
                  cache={cache}
                  sizeClass="size-5"
                  fallback={<Crosshair className="size-4 text-amber-300" />}
                />
                {hud.pickupName ? <span>{hud.pickupName}</span> : null}
              </div>
            ) : null}

            {showSelectedName ? (
              <span className="rounded-control border border-border/70 bg-background/75 px-2 py-0.5 text-xs font-mono text-muted-foreground backdrop-blur-xs">
                {hud.selectedName}
              </span>
            ) : null}

            {showTimer ? (
              <div
                aria-label={`Powerup timer ${hud.timer}`}
                className={`inline-flex items-center gap-1.5 rounded-control border px-2 py-0.5 font-mono text-sm font-bold tabular-nums backdrop-blur-xs ${
                  hud.timer <= 5
                    ? 'animate-pulse border-destructive/70 bg-destructive/20 text-destructive'
                    : 'border-amber-500/50 bg-background/80 text-amber-200'
                }`}
              >
                <span>{hud.timer}</span>
                <HudIcon
                  name={hud.timerIcon}
                  cache={cache}
                  sizeClass="size-5"
                  fallback={<Zap className="size-4 text-amber-300" />}
                />
              </div>
            ) : null}

            {hud.keys.length > 0 ? (
              <div aria-label="Keys" className="inline-flex items-center gap-1 rounded-control border border-border/70 bg-background/80 px-2 py-0.5 backdrop-blur-xs">
                {hud.keys.map((keyIcon, i) => (
                  <HudIcon
                    key={`${keyIcon}-${i}`}
                    name={keyIcon}
                    cache={cache}
                    sizeClass="size-5"
                    fallback={<KeyRound className="size-4 text-amber-300" />}
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="inline-flex flex-wrap items-center justify-center gap-4 rounded-surface border border-border/80 bg-background/75 px-3 py-1.5 shadow-overlay backdrop-blur-xs">
          <div
            aria-label={`Health ${hud.health}`}
            className={`inline-flex items-center gap-2 rounded-control px-1.5 py-0.5 ${
              healthFlash ? 'ring-2 ring-destructive' : ''
            }`}
          >
            <span className="sr-only">{`Health ${hud.health}`}</span>
            <HudDigits value={hud.health} red={lowHealth} cache={cache} />
            <HudIcon
              name={hud.healthIcon}
              cache={cache}
              fallback={<Heart className={`size-6 ${lowHealth ? 'text-destructive' : 'text-amber-300'}`} />}
            />
          </div>

          {hud.ammoIcon ? (
            <div
              aria-label={`Ammo ${hud.ammo}`}
              className="inline-flex items-center gap-2 border-s border-border/60 ps-4 pe-1.5 py-0.5"
            >
              <span className="sr-only">{`Ammo ${hud.ammo}`}</span>
              <HudDigits value={hud.ammo} red={lowAmmo} cache={cache} />
              <HudIcon
                name={hud.ammoIcon}
                cache={cache}
                fallback={<Crosshair className={`size-6 ${lowAmmo ? 'text-destructive' : 'text-amber-300'}`} />}
              />
            </div>
          ) : null}

          {hud.armorIcon && hud.armor > 0 ? (
            <div
              aria-label={`Armor ${hud.armor}`}
              className={`inline-flex items-center gap-2 border-s border-border/60 ps-4 pe-1.5 py-0.5 ${
                armorFlash ? 'rounded-control ring-2 ring-amber-400' : ''
              }`}
            >
              <span className="sr-only">{`Armor ${hud.armor}`}</span>
              <HudDigits value={hud.armor} red={false} cache={cache} />
              <HudIcon
                name={hud.armorIcon}
                cache={cache}
                fallback={<Shield className="size-6 text-amber-300" />}
              />
            </div>
          ) : null}

          {hud.selectedIcon ? (
            <div
              aria-label={hud.selectedName ? `Selected ${hud.selectedName}` : 'Selected item'}
              className="inline-flex items-center border-s border-border/60 ps-3"
            >
              <HudIcon
                name={hud.selectedIcon}
                cache={cache}
                sizeClass="size-7"
                fallback={<Crosshair className="size-5 text-muted-foreground" />}
              />
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}
