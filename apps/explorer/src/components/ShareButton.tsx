// Copies a link to what is on screen. Every page keeps its setup in its address, so the address is
// the link unless the page says otherwise (`link`: the play page adds where you are standing). It
// says so on the button rather than in a toast, which full screen would hide.
import * as React from 'react';
import { Button } from 'strata-react';
import { Check, Share2 } from 'lucide-react';

export function ShareButton({ link, label = 'Share', className }: { link?: () => string; label?: string; className?: string }) {
  const [shared, setShared] = React.useState<{ url: string; copied: boolean } | null>(null);
  React.useEffect(() => {
    if (!shared?.copied) return;
    const id = window.setTimeout(() => setShared(null), 2000);
    return () => window.clearTimeout(id);
  }, [shared]);
  const share = async () => {
    const url = link?.() ?? window.location.href;
    try {
      // only a secure page (https or localhost) has a clipboard
      await navigator.clipboard.writeText(url);
      setShared({ url, copied: true });
    } catch {
      setShared({ url, copied: false });
    }
  };
  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ''}`}>
      <Button size="sm" variant="ghost" onPress={() => void share()}>
        {shared?.copied ? <Check aria-hidden className="size-3.5" /> : <Share2 aria-hidden className="size-3.5" />}
        {shared?.copied ? 'Link copied' : label}
      </Button>
      {shared && !shared.copied ? (
        <input
          readOnly
          autoFocus
          aria-label="Link to copy"
          className="w-72 rounded-sm border border-border bg-background px-2 py-1 text-xs"
          value={shared.url}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => setShared(null)}
        />
      ) : null}
    </span>
  );
}
