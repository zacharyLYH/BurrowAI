import { useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import type { Session } from "@/lib/api";

type LoginStep = "email" | "code";

const postAuthRequest = async (authPath: string, requestBody: unknown) => {
  const authResponse = await fetch(`/api/auth/${authPath}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody),
  });
  const authPayload = (await authResponse.json().catch(() => ({}))) as {
    error?: string;
  } & Partial<Session>;
  return { isOk: authResponse.ok, authPayload };
};

export function AuthScreen({
  notice,
  onSession,
}: {
  notice?: string;
  onSession: (session: Session) => void;
}) {
  const [loginStep, setLoginStep] = useState<LoginStep>("email");
  const [emailAddress, setEmailAddress] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [authError, setAuthError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Login and account creation share this request; the server decides later.
  const requestLoginCode = async (submitEvent?: SubmitEvent<HTMLFormElement>) => {
    submitEvent?.preventDefault();
    setIsSubmitting(true);
    setAuthError("");
    try {
      const { isOk, authPayload } = await postAuthRequest("email", {
        email: emailAddress,
      });
      if (!isOk) {
        setAuthError(authPayload.error ?? "Could not send a code");
        return;
      }
      setLoginStep("code");
      setVerificationCode("");
    } catch {
      setAuthError("Could not reach the server");
    } finally {
      setIsSubmitting(false);
    }
  };

  const verifyLoginCode = async (submitEvent: SubmitEvent<HTMLFormElement>) => {
    submitEvent.preventDefault();
    setIsSubmitting(true);
    setAuthError("");
    try {
      const { isOk, authPayload } = await postAuthRequest("verify", {
        email: emailAddress,
        code: verificationCode,
      });
      if (!isOk || !authPayload.user || !authPayload.burrowId) {
        setAuthError(authPayload.error ?? "Invalid or expired code");
        setVerificationCode("");
        return;
      }
      onSession({ user: authPayload.user, burrowId: authPayload.burrowId });
    } catch {
      setAuthError("Could not reach the server");
    } finally {
      setIsSubmitting(false);
    }
  };

  const isEmailStep = loginStep === "email";

  return (
    <main
      data-testid="auth-screen"
      className="relative flex min-h-dvh items-center justify-center p-6"
    >
      <a
        href="/"
        data-testid="auth-home"
        aria-label="Back to BurrowAI home"
        className="absolute left-4 top-4 flex items-center gap-2 text-sm font-semibold tracking-tight text-muted-foreground hover:text-foreground"
      >
        <img
          src="/burrowai_logo.png"
          alt=""
          className="size-7 rounded-md object-contain"
          width={28}
          height={28}
        />
        BurrowAI
      </a>
      <Card className="w-full max-w-sm">
        <CardHeader className="text-center">
          <CardTitle className="text-xl tracking-tight">BurrowAI</CardTitle>
          <CardDescription>
            {isEmailStep
              ? "Enter your email and we'll send a six-digit code."
              : `Enter the code we sent to ${emailAddress}.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={isEmailStep ? requestLoginCode : verifyLoginCode}
            className="space-y-3"
          >
            {notice && (
              <p
                data-testid="auth-notice"
                className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground"
              >
                {notice}
              </p>
            )}
            {isEmailStep ? (
              <Input
                data-testid="auth-email"
                type="email"
                autoComplete="email"
                autoFocus
                required
                placeholder="you@example.com"
                value={emailAddress}
                onChange={(changeEvent) => setEmailAddress(changeEvent.target.value)}
              />
            ) : (
              <div className="flex justify-center">
                <InputOTP
                  data-testid="auth-code"
                  maxLength={6}
                  inputMode="numeric"
                  autoFocus
                  value={verificationCode}
                  onChange={setVerificationCode}
                >
                  <InputOTPGroup>
                    {Array.from({ length: 6 }, (_, slotIndex) => (
                      <InputOTPSlot key={slotIndex} index={slotIndex} />
                    ))}
                  </InputOTPGroup>
                </InputOTP>
              </div>
            )}

            {authError && (
              <p data-testid="auth-error" role="alert" className="text-center text-xs text-destructive">
                {authError}
              </p>
            )}

            <Button
              data-testid="auth-submit"
              type="submit"
              className="w-full"
              disabled={isSubmitting}
            >
              {isSubmitting
                ? isEmailStep
                  ? "Sending…"
                  : "Checking…"
                : isEmailStep
                  ? "Send code"
                  : "Continue"}
            </Button>

            {isEmailStep ? (
              <p className="text-center text-[11px] text-muted-foreground">
                New here? The same form creates your account.
              </p>
            ) : (
              <div className="flex items-center justify-center gap-2">
                <Button
                  data-testid="auth-resend"
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={isSubmitting}
                  onClick={() => void requestLoginCode()}
                >
                  Resend code
                </Button>
                <Button
                  data-testid="auth-back"
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setLoginStep("email");
                    setAuthError("");
                  }}
                >
                  Change email
                </Button>
              </div>
            )}
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
