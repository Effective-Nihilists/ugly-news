// The newsletter inbox (owner only): the newest emails that came to
// inbox@news.ugly.bot and what happened to each one. Tap an email to see its
// stories and the email itself.
import React, { useEffect, useState } from 'react';
import { PageLayout, Pressable, ScrollView } from 'ugly-app/client';
import { useReaderApi } from '../reader/api';
import { color, installTheme } from '../reader/theme';
import { useRouter } from '../router';

type Mail = NonNullable<
  Awaited<ReturnType<NonNullable<ReturnType<typeof useReaderApi>['inbox']>>>
>[number];

const SIDE = 'clamp(16px, 4vw, 48px)';

const OUTCOME: Record<Mail['outcome'], { label: string; tone: string }> = {
  'stories': { label: 'Stories', tone: '#1f8a4c' },
  'skipped': { label: 'Skipped', tone: '#8a6d1f' },
  'sign-up': { label: 'Sign-up', tone: '#1d3bea' },
  'not-a-newsletter': { label: 'Forwarded', tone: '#59607d' },
  'unknown-address': { label: 'Wrong address', tone: '#59607d' },
  'error': { label: 'Error', tone: '#c0262d' },
};

function when(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function MailRow({ mail }: { mail: Mail }): React.ReactElement {
  const api = useReaderApi();
  const [open, setOpen] = useState(false);
  const [html, setHtml] = useState<string | null | undefined>(undefined);
  const tone = OUTCOME[mail.outcome];
  const signUpFailed =
    mail.outcome === 'sign-up' && mail.detail.startsWith('NOT');

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    if (next && html === undefined && api.inboxMail) {
      api.inboxMail(mail._id).then(setHtml, () => {
        setHtml(null);
      });
    }
  };

  return (
    <li style={{ borderBottom: `1px solid ${color('line')}` }}>
      <Pressable
        as="button"
        data-id={`inbox-mail-${mail._id}`}
        aria-label={`${mail.fromName ?? mail.from}: ${mail.subject}`}
        aria-expanded={open}
        onPress={toggle}
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(96px, auto) 1fr',
          gap: '4px 16px',
          width: '100%',
          padding: `14px ${SIDE}`,
          border: 0,
          background: 'transparent',
          color: color('text'),
          textAlign: 'left',
          font: 'inherit',
          cursor: 'pointer',
        }}
      >
        <span
          style={{
            alignSelf: 'start',
            justifySelf: 'start',
            padding: '2px 8px',
            borderRadius: 999,
            fontSize: 13,
            fontWeight: 700,
            color: '#fff',
            background: signUpFailed ? OUTCOME.error.tone : tone.tone,
          }}
        >
          {tone.label}
        </span>
        <span style={{ minWidth: 0 }}>
          <span style={{ display: 'block', fontWeight: 700 }}>
            {mail.subject || '(no subject)'}
          </span>
          <span
            style={{ display: 'block', color: color('muted'), fontSize: 14 }}
          >
            {mail.siteName ?? mail.fromName ?? mail.from} ·{' '}
            {when(mail.receivedAt)} · {mail.detail}
          </span>
        </span>
      </Pressable>
      {open && (
        <div style={{ padding: `0 ${SIDE} 18px` }}>
          <p style={{ margin: '0 0 8px', color: color('muted'), fontSize: 14 }}>
            From {mail.fromName ? `${mail.fromName} <${mail.from}>` : mail.from}
          </p>
          {mail.titles.length > 0 && (
            <ol style={{ margin: '0 0 12px', paddingLeft: 22 }}>
              {mail.titles.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ol>
          )}
          {html === undefined && <p>Loading the email…</p>}
          {html === null && <p>The email is no longer kept.</p>}
          {typeof html === 'string' && (
            <iframe
              title={`Email: ${mail.subject}`}
              // No scripts, no forms, no same-origin: the email is only shown.
              sandbox=""
              srcDoc={html}
              style={{
                width: '100%',
                height: 600,
                border: `1px solid ${color('line')}`,
                borderRadius: 8,
                background: '#fff',
              }}
            />
          )}
        </div>
      )}
    </li>
  );
}

export default function InboxPage(): React.ReactElement {
  useEffect(() => {
    installTheme();
  }, []);
  const api = useReaderApi();
  const router = useRouter();
  const [mails, setMails] = useState<Mail[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api.inbox) return;
    let live = true;
    api.inbox().then(
      (list) => {
        if (live) setMails(list);
      },
      (e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [api]);

  const counts = new Map<string, number>();
  for (const m of mails ?? [])
    counts.set(m.outcome, (counts.get(m.outcome) ?? 0) + 1);

  return (
    <PageLayout style={{ background: color('page') }}>
      <ScrollView data-id="inbox-scroll" hideScrollIndicator>
        <div
          style={{
            color: color('text'),
            fontFamily: 'var(--reader-sans)',
            fontSize: 16,
            lineHeight: 1.4,
            minHeight: '100%',
            paddingBottom: 40,
          }}
        >
          <header
            style={{
              padding: `20px ${SIDE} 16px`,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div>
              <h1 style={{ margin: 0, fontSize: 32, fontWeight: 800 }}>
                Newsletter inbox
              </h1>
              <p style={{ margin: '4px 0 0', color: color('muted') }}>
                The last 100 emails to inbox@news.ugly.bot
                {mails?.length
                  ? ` · ${[...counts]
                      .map(
                        ([k, n]) =>
                          `${n} ${OUTCOME[k as Mail['outcome']].label.toLowerCase()}`,
                      )
                      .join(', ')}`
                  : ''}
              </p>
            </div>
            <Pressable
              as="button"
              data-id="inbox-back-home"
              onPress={() => {
                router.replace('', {});
              }}
              style={{
                minHeight: 44,
                padding: 0,
                border: 0,
                background: 'transparent',
                color: color('text'),
                font: 'inherit',
                fontWeight: 700,
                textDecoration: 'underline',
                cursor: 'pointer',
              }}
            >
              Back to reading
            </Pressable>
          </header>
          {error && (
            <p style={{ padding: `0 ${SIDE}` }}>Could not load: {error}</p>
          )}
          {!error && !mails && <p style={{ padding: `0 ${SIDE}` }}>Loading…</p>}
          {mails?.length === 0 && (
            <p style={{ padding: `0 ${SIDE}` }}>No emails yet.</p>
          )}
          {mails && mails.length > 0 && (
            <ul
              style={{
                listStyle: 'none',
                margin: 0,
                padding: 0,
                borderTop: `1px solid ${color('line')}`,
              }}
            >
              {mails.map((m) => (
                <MailRow key={m._id} mail={m} />
              ))}
            </ul>
          )}
        </div>
      </ScrollView>
    </PageLayout>
  );
}
