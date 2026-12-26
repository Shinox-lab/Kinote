import { useEffect, useRef, useState } from 'react';
import { Link, useRouter } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { partnerLinkStep } from '../lib/partnerSignIn.js';
import { startSession } from '../lib/queryClient.js';
import { loadSession } from '../lib/session.js';
import { AuthShell, Button, ErrorNote, Loading } from '../components/ui.js';

/** /partner-sign-in#secret: opens the workspace for the person the partner's dashboard made the link for. */
export function PartnerSignInPage() {
  const router = useRouter();
  const [step] = useState(() => partnerLinkStep(window.location.hash, loadSession()));
  const started = useRef(false);
  const signIn = useMutation({
    mutationFn: (secret: string) => api.partnerSignIn(secret),
    onSuccess: (auth) => {
      startSession(auth, { partnerSignIn: true });
      router.history.replace(auth.joined ? `/w/${encodeURIComponent(auth.joined.tenant.slug)}` : '/');
    },
  });

  useEffect(() => {
    // The secret leaves the address bar, and so the history, before anything else.
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (step.do !== 'sign-in' || started.current) return;
    started.current = true;
    signIn.mutate(step.secret);
  }, [step]);

  if (step.do === 'ask' && signIn.isIdle) {
    return (
      <AuthShell title="Open this workspace?">
        <p className="mb-4 text-sm text-muted">
          You are signed in to Kinote as <strong className="text-fg">{step.signedInAs}</strong> in this browser. Opening this link signs you out of that.
        </p>
        <div className="flex gap-2">
          <Button onClick={() => signIn.mutate(step.secret)}>Open it</Button>
          <Button variant="secondary" onClick={() => router.history.replace('/')}>
            Stay signed in
          </Button>
        </div>
      </AuthShell>
    );
  }
  if (step.do === 'over' || signIn.error) {
    return (
      <AuthShell title="This link no longer works">
        <p className="text-sm text-muted">A link works once, for a minute. Go back to your dashboard and open Kinote again from there.</p>
        <ErrorNote error={signIn.error} />
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Opening your workspace">
      <Loading what="workspace" />
    </AuthShell>
  );
}

/** /signed-out: where a session opened by a partner's link ends. They have no password to sign in with here. */
export function SignedOutPage() {
  return (
    <AuthShell title="You are signed out">
      <p className="text-sm text-muted">To go on, open Kinote again from your dashboard.</p>
      <p className="mt-4 text-sm text-muted">
        Have a Kinote account of your own?{' '}
        <Link to="/sign-in" search={{ redirect: undefined }} className="font-medium text-accent-text underline">
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
