// "Add a site": paste an address, check it (the server finds the feed and
// shows its latest posts, storing nothing), then add it to My sites. When
// there is no feed, it says so plainly.
import React, { useState } from 'react';
import { Button, Input } from 'ugly-app/client';
import { useReaderApi, type SiteAddAnswer } from './api';
import { color } from './theme';

type Found = Extract<SiteAddAnswer, { site: unknown }>;
type Failure = Extract<SiteAddAnswer, { error: unknown }>['error'];

const FAILURES: Record<Failure, string> = {
  'no-feed':
    'No feed found at that address. Try the site’s home page or the address of its feed.',
  'unreachable': 'That site did not answer. Check the address and try again.',
  'limit':
    'You have 100 sites of your own, the most allowed. Remove one in settings to add another.',
};
const BROKE = 'Something went wrong. Try again in a minute.';

function postDate(at: number | null): string {
  if (at === null) return '';
  return new Date(at).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

const button: React.CSSProperties = {
  minHeight: 48,
  padding: '0 22px',
  borderRadius: 24,
  fontFamily: 'inherit',
  fontWeight: 800,
};

export function AddSite({
  signedIn,
  onSignIn,
  onAdded,
}: {
  signedIn: boolean;
  onSignIn: () => void;
  /** Called once a site is added, so the page reloads My sites. */
  onAdded: () => void;
}): React.ReactElement {
  const api = useReaderApi();
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const check = (): void => {
    if (!signedIn) {
      onSignIn();
      return;
    }
    const text = address.trim();
    if (!text || busy) return;
    setBusy(true);
    setFound(null);
    setMessage(null);
    api.siteAdd(text, false).then(
      (r) => {
        setBusy(false);
        if ('error' in r) setMessage(FAILURES[r.error]);
        else setFound(r);
      },
      (err: unknown) => {
        console.error('[reader] checking a site failed', err);
        setBusy(false);
        setMessage(BROKE);
      },
    );
  };

  const add = (): void => {
    if (!found || busy) return;
    setBusy(true);
    api.siteAdd(address.trim(), true).then(
      (r) => {
        setBusy(false);
        setFound(null);
        if ('error' in r) {
          setMessage(FAILURES[r.error]);
          return;
        }
        setAddress('');
        setMessage(
          r.site.builtIn
            ? `${r.site.name} is turned on.`
            : `Added ${r.site.name} to My sites.${r.note ? ` ${r.note}` : ''}`,
        );
        onAdded();
      },
      (err: unknown) => {
        console.error('[reader] adding a site failed', err);
        setBusy(false);
        setMessage(BROKE);
      },
    );
  };

  return (
    <div
      data-id="add-site"
      style={{
        breakInside: 'avoid',
        borderTop: `2px solid ${color('text')}`,
        padding: '10px 0 24px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <h3 style={{ margin: 0, fontSize: 19, fontWeight: 700, lineHeight: 1.2 }}>
        Add a site
      </h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          check();
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <Input
          id="add-site-address"
          data-id="add-site-address"
          className="reader-input"
          label="Paste the address of a site or its feed"
          placeholder="example.com"
          value={address}
          onChange={(v) => {
            setAddress(v);
            setFound(null);
          }}
        />
        <div>
          <Button
            type="submit"
            data-id="add-site-check"
            disabled={busy || (signedIn && !address.trim())}
            style={{
              ...button,
              background: color('bg'),
              color: color('ink'),
            }}
          >
            {!signedIn
              ? 'Sign in to add a site'
              : busy && !found
                ? 'Checking'
                : 'Check site'}
          </Button>
        </div>
      </form>

      {found && (
        <div
          data-id="add-site-preview"
          style={{
            background: color('tint'),
            borderRadius: 12,
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <p style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>
            {found.site.name}
          </p>
          <p
            style={{
              margin: 0,
              color: color('muted'),
              overflowWrap: 'anywhere',
            }}
          >
            {found.site.siteUrl}
          </p>
          {found.preview.length > 0 ? (
            <>
              <p style={{ margin: 0, fontWeight: 700 }}>Its latest posts</p>
              <ul style={{ margin: 0, paddingLeft: 20 }}>
                {found.preview.map((p, i) => (
                  <li key={`${i}-${p.title}`} style={{ marginBottom: 4 }}>
                    {p.title}
                    {p.publishedAt !== null && (
                      <span style={{ color: color('muted') }}>
                        {' '}
                        {postDate(p.publishedAt)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p style={{ margin: 0 }}>Its feed has no posts yet.</p>
          )}
          {found.site.builtIn && (
            <p style={{ margin: 0 }}>
              This site is already in a group. Adding it turns it on.
            </p>
          )}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Button
              data-id="add-site-confirm"
              disabled={busy}
              onClick={add}
              style={{
                ...button,
                background: color('on'),
                color: color('onInk'),
              }}
            >
              {busy ? 'Adding' : 'Add site'}
            </Button>
            <Button
              data-id="add-site-cancel"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setFound(null);
              }}
              style={{ ...button, color: color('text') }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {message && (
        <p data-id="add-site-message" role="status" style={{ margin: 0 }}>
          {message}
        </p>
      )}
    </div>
  );
}
