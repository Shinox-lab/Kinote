import { useState, type FormEvent } from 'react';
import { Link, useRouteContext, useRouter } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { endSession, queryClient } from '../lib/queryClient.js';
import { loadSession, saveSession } from '../lib/session.js';
import { useUnsaved } from '../lib/useUnsaved.js';
import { AuthShell, Button, ErrorNote, TextField } from '../components/ui.js';

/** /account: the signed-in person's name, password and sessions, or for someone a partner let in, a login of their own. */
export function AccountPage() {
  const { page } = useRouteContext({ from: '/account' });
  return page === 'set-up' ? <SetUpLogin /> : <PasswordAndSessions />;
}

function SetUpLogin() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const ask = useMutation({ mutationFn: () => api.askOwnLogin({ email, password }) });
  const back = (
    <p className="mt-6 text-sm text-muted">
      <Link to="/" className="font-medium text-accent-text underline">
        Back to your workspace
      </Link>
    </p>
  );
  if (ask.isSuccess) {
    return (
      <AuthShell title="Check your email">
        <p className="text-sm text-fg">
          We've sent a link to <strong>{email}</strong>. Open it within a day and enter the password you just chose. Until then, open Kinote from your dashboard as before.
        </p>
        <Button variant="secondary" className="mt-4" onClick={() => ask.reset()}>
          Use another address
        </Button>
        {back}
      </AuthShell>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask.mutate();
  };
  return (
    <AuthShell title="Set up your own login">
      <p className="mb-4 text-sm text-muted">Sign in to Kinote directly, with your email and a password. Opening it from your dashboard goes on working.</p>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <TextField label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" required />
        <TextField
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          minLength={10}
          hint="At least 10 characters, and not a common password."
          required
        />
        <ErrorNote error={ask.error} />
        <Button type="submit" disabled={ask.isPending}>
          {ask.isPending ? 'Sending…' : 'Email me a link'}
        </Button>
      </form>
      {back}
    </AuthShell>
  );
}

/** The name others see beside what this person writes. */
function OwnName() {
  const session = loadSession();
  const saved = session?.user.name ?? '';
  const [name, setName] = useState(saved);
  const save = useMutation({
    mutationFn: () => api.updateMe({ name: name.trim() }),
    onSuccess: ({ user }) => {
      const now = loadSession();
      if (now) saveSession({ ...now, user });
      setName(user.name);
      // Lists of members, pages and versions say it too.
      void queryClient.invalidateQueries();
    },
  });
  const dirty = name.trim() !== saved;
  const { question } = useUnsaved(dirty, 'Your new name is not saved.');
  return (
    <form
      className="mb-6 flex flex-col gap-4 border-b border-line pb-6"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {question}
      <TextField label="Your name" value={name} onChange={setName} autoComplete="name" hint="Shown to others beside what you write." required />
      <ErrorNote error={save.error} />
      {save.isSuccess && !dirty && (
        <p role="status" className="text-sm text-fg">
          Saved
        </p>
      )}
      <Button type="submit" disabled={save.isPending || !dirty || name.trim() === ''}>
        Save name
      </Button>
    </form>
  );
}

function PasswordAndSessions() {
  const router = useRouter();
  const user = loadSession()?.user;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');

  const change = useMutation({
    mutationFn: () => api.changePassword({ current_password: current, new_password: next }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
    },
  });
  const everywhere = useMutation({
    mutationFn: () => api.signOutAll(),
    onSettled: () => {
      router.history.push(endSession());
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    change.mutate();
  };

  return (
    <AuthShell title="Account and security">
      <p className="mb-4 text-sm text-muted">
        Signed in as <strong className="text-fg">{user?.email}</strong>.
      </p>

      <OwnName />

      <section aria-labelledby="password-heading" className="flex flex-col gap-4">
        <h2 id="password-heading" className="text-sm font-semibold text-fg">
          Change password
        </h2>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <TextField
            label="Current password"
            type="password"
            value={current}
            onChange={setCurrent}
            autoComplete="current-password"
            required
          />
          <TextField
            label="New password"
            type="password"
            value={next}
            onChange={setNext}
            autoComplete="new-password"
            minLength={10}
            hint="At least 10 characters, and not a common password. Your other sessions are signed out."
            required
          />
          <ErrorNote error={change.error} />
          {change.isSuccess && (
            <p role="status" className="text-sm text-fg">
              Password changed. You're signed out everywhere else.
            </p>
          )}
          <Button type="submit" disabled={change.isPending}>
            {change.isPending ? 'Saving…' : 'Change password'}
          </Button>
        </form>
      </section>

      <section aria-labelledby="sessions-heading" className="mt-6 flex flex-col gap-3 border-t border-line pt-4">
        <h2 id="sessions-heading" className="text-sm font-semibold text-fg">
          Sessions
        </h2>
        <p className="text-sm text-muted">Lost a device, or signed in somewhere you shouldn't have? End every session, this one included.</p>
        <Button variant="secondary" onClick={() => everywhere.mutate()} disabled={everywhere.isPending}>
          Sign out everywhere
        </Button>
      </section>

      <p className="mt-6 text-sm text-muted">
        <Link to="/" className="font-medium text-accent-text underline">
          Back to your workspace
        </Link>
      </p>
    </AuthShell>
  );
}
