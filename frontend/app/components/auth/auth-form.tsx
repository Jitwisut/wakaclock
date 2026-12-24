'use client';

import * as React from 'react';

import { useMutation } from '@tanstack/react-query';
import { EyeIcon, EyeOffIcon } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { SiteLocale } from '@/lib/seo/site';
import { cn } from '@/lib/utils';
import { WakaclockError } from '@/lib/wakaclock/client';
import { loginAccount, registerAccount } from '@/lib/wakaclock/endpoints';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

import { AUTH_COPY } from './auth-copy';

export type AuthMode = 'login' | 'register';

/**
 * The credential form itself, kept separate from the page it sits on so the login and
 * register routes differ only in copy and destination rather than in behaviour.
 *
 * The server derives `user_id` from a verified session, so username plus password is the
 * only way in — there is no "type any uuid" path to fall back to.
 */
export function AuthForm({
  locale = 'en',
  mode,
  onSuccess,
}: {
  locale?: SiteLocale;
  mode: AuthMode;
  onSuccess: () => void;
}) {
  const copy = AUTH_COPY[locale];
  const label = locale === 'th' ? 'text-sm' : 'text-xs tracking-[0.14em] uppercase';
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const setSession = useWakaclockUserStore((state) => state.setSession);
  const errorId = React.useId();

  const mutation = useMutation({
    mutationFn: () =>
      mode === 'login' ? loginAccount(username, password) : registerAccount(username, password),
    onSuccess: (res) => {
      setSession({
        userId: res.data.user_id,
        username: res.data.username,
        token: res.data.token,
      });
      toast.success(copy[mode].done);
      onSuccess();
    },
  });

  const failed = mutation.isError;

  return (
    <form
      className="space-y-5"
      noValidate={false}
      onSubmit={(event) => {
        event.preventDefault();
        mutation.mutate();
      }}
    >
      <div className="space-y-2">
        <Label className={label} htmlFor={`${mode}-username`}>
          {copy.username}
        </Label>
        <Input
          aria-describedby={failed ? errorId : undefined}
          aria-invalid={failed || undefined}
          autoCapitalize="none"
          autoComplete="username"
          className="h-11"
          id={`${mode}-username`}
          name="username"
          onChange={(event) => setUsername(event.target.value)}
          required
          spellCheck={false}
          value={username}
        />
      </div>

      <div className="space-y-2">
        <Label className={label} htmlFor={`${mode}-password`}>
          {copy.password}
        </Label>
        <div className="relative">
          <Input
            aria-describedby={mode === 'register' ? `${mode}-password-hint` : undefined}
            aria-invalid={failed || undefined}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            className="h-11 pr-12"
            id={`${mode}-password`}
            minLength={mode === 'register' ? 8 : undefined}
            name="password"
            onChange={(event) => setPassword(event.target.value)}
            required
            type={showPassword ? 'text' : 'password'}
            value={password}
          />
          <button
            aria-label={showPassword ? copy.hidePassword : copy.showPassword}
            aria-pressed={showPassword}
            className="absolute top-0 right-0 flex size-11 items-center justify-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2"
            onClick={() => setShowPassword((value) => !value)}
            type="button"
          >
            {showPassword ? (
              <EyeOffIcon aria-hidden className="size-4" />
            ) : (
              <EyeIcon aria-hidden className="size-4" />
            )}
          </button>
        </div>
        {mode === 'register' ? (
          <p className="text-muted-foreground text-xs" id={`${mode}-password-hint`}>
            {copy.passwordHint}
          </p>
        ) : null}
      </div>

      {/*
        The only place the failure is reported. A toast would land in a corner, disappear
        on a timer and — because this is also a live region — be announced twice, which is
        the wrong treatment for the one message explaining why the form did not go through.
      */}
      <p aria-live="polite" className="text-destructive min-h-5 text-sm" id={errorId} role="status">
        {failed ? errorMessage(mutation.error, copy.errors) : null}
      </p>

      <Button
        className={cn('h-11 w-full text-sm', locale === 'en' && 'tracking-[0.08em] uppercase')}
        disabled={mutation.isPending}
        type="submit"
      >
        {mutation.isPending ? copy[mode].pending : copy[mode].submit}
      </Button>
    </form>
  );
}

function errorMessage(error: Error, translated: Readonly<Record<number, string>>) {
  const status = error instanceof WakaclockError ? error.status : null;
  return (status ? translated[status] : undefined) ?? error.message;
}
