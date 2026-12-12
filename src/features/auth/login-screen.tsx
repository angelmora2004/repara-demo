"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Eye, EyeOff, LogOut, Wrench } from "lucide-react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { createInputController } from "@ui-sdk/react/input";
import { ApiError, isAppsScriptEndpoint, type AuthenticatedUser } from "@/lib/api/apps-script";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import {
  expireIfNeeded, expiryDelay, getClient, getEndpoint, getExpiresAt, getUser, hasEndpoint,
  sessionEndReason, signIn, signOut,
} from "@/lib/api/session";
import { loginErrorMessage, sessionNoticeMessage, validateLogin, type LoginErrors } from "@/lib/api/login-model";

const expiryFormatter = new Intl.DateTimeFormat("es-EC", { dateStyle: "medium", timeStyle: "short" });
const roleLabel = (role: AuthenticatedUser["role"]) => role === "admin" ? "Administrador" : "Técnico";

function AuthShell({ children }: { children: ReactNode }) {
  return <main className="auth-page">
    <div className="auth-shell">
      <Link href="/" className="auth-brand" aria-label="REPARA, inicio">
        <span className="brand-symbol"><Wrench size={20} strokeWidth={2} aria-hidden="true" /></span>
        repara<span className="brand-dot">.</span>
      </Link>
      {children}
      <p className="auth-footnote"><Link href="/">Volver a REPARA</Link><span aria-hidden="true">·</span>Acceso propio · Apps Script y Google Sheets</p>
    </div>
  </main>;
}

/**
 * Shared login experience for `/` and `/connection`. Without a session it is
 * the whole screen; the workshop shell is never rendered underneath it.
 * The Apps Script endpoint comes only from build configuration
 * (NEXT_PUBLIC_APPS_SCRIPT_URL); nothing is typed, logged or persisted here.
 *
 * `onSignedIn` lets a host that already shows this screen (the workspace at `/`)
 * refresh in place; otherwise the connection page navigates to the workspace.
 */
export function LoginScreen({ onSignedIn }: { onSignedIn?: () => void }) {
  const router = useRouter();
  const [user, setUser] = useState<AuthenticatedUser | null>(() => {
    if (!getUser()) return null;
    if (expireIfNeeded()) return null;
    return getUser();
  });
  const [notice, setNotice] = useState(() => sessionNoticeMessage(sessionEndReason()));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<LoginErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // The kit's controllers reach the native inputs inside the glass fields.
  const [emailController] = useState(() => createInputController());
  const [passwordController] = useState(() => createInputController());
  const errorSummary = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);

  const endpoint = getEndpoint();
  const configured = hasEndpoint();
  const validEndpoint = configured && isAppsScriptEndpoint(endpoint);
  const expiresAt = getExpiresAt();

  // Mirror the workspace: end the in-memory session exactly when its fixed 12-hour window closes.
  useEffect(() => {
    if (!user) return;
    const delay = expiryDelay();
    if (delay === null) return;
    const timer = window.setTimeout(() => {
      signOut("expired");
      setUser(null);
      setNotice(sessionNoticeMessage("expired"));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [user]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const found = validateLogin({ email, password });
    setErrors(found);
    setFormError(null);
    if (found.email || found.password) {
      requestAnimationFrame(() => (found.email ? emailController : passwordController).focus());
      return;
    }
    const active = getClient();
    if (!active) {
      setFormError("La conexión con Apps Script no está configurada correctamente.");
      requestAnimationFrame(() => errorSummary.current?.focus());
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    try {
      const identity = await active.login(email.trim(), password);
      signIn(active, identity, active.expiresAt);
      setPassword("");
      setUser(identity);
      if (onSignedIn) onSignedIn();
      else router.replace("/");
    } catch (error) {
      // The password is discarded on every outcome; it never reaches logs or storage.
      setPassword("");
      setFormError(loginErrorMessage(error instanceof ApiError ? error.code : "UNKNOWN_ERROR"));
      requestAnimationFrame(() => errorSummary.current?.focus());
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  async function logout() {
    if (submitting) return;
    setSubmitting(true);
    try { await getClient()?.logout(); } catch { /* The local session is cleared regardless. */ }
    signOut("logout");
    setUser(null);
    setSubmitting(false);
  }

  if (user) {
    return <AuthShell>
      <section className="auth-card" aria-labelledby="session-title">
        <p className="eyebrow">SESIÓN ACTIVA</p>
        <h1 id="session-title">Ya iniciaste sesión</h1>
        <p className="auth-lead">{user.email}<br /><span className="auth-role">{roleLabel(user.role)}</span></p>
        {expiresAt !== null && <p className="auth-copy">La sesión vence el {expiryFormatter.format(expiresAt)} y no se renueva automáticamente.</p>}
        <div className="auth-actions">
          <GlassButton asChild size="lg" material="tinted" className="w-full bg-blue-600 text-white" icon={<ArrowRight size={16} aria-hidden="true" />}>
            <Link href="/">Ir al espacio de trabajo</Link>
          </GlassButton>
          <GlassButton type="button" size="lg" className="w-full" onClick={() => void logout()} disabled={submitting}
            icon={<LogOut size={16} aria-hidden="true" />} iconPosition="start">
            {submitting ? "Cerrando…" : "Cerrar sesión"}
          </GlassButton>
        </div>
      </section>
    </AuthShell>;
  }

  if (!configured) {
    return <AuthShell>
      <section className="auth-card" aria-labelledby="config-title">
        <p className="eyebrow">CONFIGURACIÓN</p>
        <h1 id="config-title">Falta la dirección de Apps Script</h1>
        <p className="auth-lead">Esta instalación no puede iniciar sesión porque no se definió la URL /exec de la implementación web al compilar.</p>
        <p className="auth-copy">Un administrador debe crear o editar <code>.env.local</code> en la raíz del proyecto (está ignorado por Git) con:</p>
        <code className="auth-code">NEXT_PUBLIC_APPS_SCRIPT_URL=https://script.google.com/macros/s/TU_IMPLEMENTACION/exec</code>
        <ol className="auth-steps">
          <li>Usa la URL <strong>/exec</strong> de la implementación web de Apps Script, no la de desarrollo.</li>
          <li>Reinicia <code>npm run dev</code> o vuelve a compilar con <code>npm run build</code>.</li>
          <li>Recarga esta página e intenta iniciar sesión.</li>
        </ol>
      </section>
    </AuthShell>;
  }

  if (!validEndpoint) {
    return <AuthShell>
      <section className="auth-card" aria-labelledby="invalid-title">
        <p className="eyebrow">CONFIGURACIÓN</p>
        <h1 id="invalid-title">La dirección configurada no es válida</h1>
        <p className="auth-lead"><code>NEXT_PUBLIC_APPS_SCRIPT_URL</code> debe ser exactamente la URL /exec de la implementación web, por ejemplo:</p>
        <code className="auth-code">https://script.google.com/macros/s/TU_IMPLEMENTACION/exec</code>
        <p className="auth-copy">Revisa el valor en <code>.env.local</code>, vuelve a compilar y recarga la página.</p>
      </section>
    </AuthShell>;
  }

  return <AuthShell>
    <section className="auth-card" aria-labelledby="login-title">
      <p className="eyebrow">ACCESO AL TALLER</p>
      <h1 id="login-title">Inicia sesión</h1>
      <p className="auth-lead">Usa la cuenta de REPARA que te asignó el administrador del taller.</p>
      {notice && <p className="auth-notice" role="status">{notice}</p>}
      <form className="auth-form" onSubmit={submit} noValidate>
        {formError && <div ref={errorSummary} id="login-error" className="auth-error" role="alert" tabIndex={-1}>{formError}</div>}
        <Field name="email" className="glass-field">
          <FieldLabel>Correo electrónico</FieldLabel>
          <GlassInput id="login-email" name="email" type="email" inputMode="email"
            autoComplete="username" autoCapitalize="none" spellCheck={false} required size="lg"
            clearLabel="Limpiar correo" controller={emailController}
            value={email} disabled={submitting}
            aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? "login-email-error" : undefined}
            onValueChange={(value) => { setEmail(value); setErrors((current) => ({ ...current, email: undefined })); }} />
          {errors.email && <span className="field-error" id="login-email-error">{errors.email}</span>}
        </Field>
        <Field name="password" className="glass-field">
          <FieldLabel>Contraseña</FieldLabel>
          <GlassInput id="login-password" name="password"
            type={showPassword ? "text" : "password"} autoComplete="current-password" required minLength={8}
            size="lg" clearable={false} controller={passwordController}
            value={password} disabled={submitting}
            aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? "login-password-error" : undefined}
            onValueChange={(value) => { setPassword(value); setErrors((current) => ({ ...current, password: undefined })); }}
            end={<button type="button" className="grid h-8 w-8 place-items-center rounded-full hover:bg-white/10"
              aria-pressed={showPassword} aria-controls="login-password"
              aria-label={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
              onClick={() => setShowPassword((value) => !value)} disabled={submitting}>
              {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>} />
          {errors.password && <span className="field-error" id="login-password-error">{errors.password}</span>}
        </Field>
        <GlassButton type="submit" size="lg" material="tinted" className="auth-submit w-full bg-blue-600 text-white"
          disabled={submitting} aria-busy={submitting}
          icon={!submitting ? <ArrowRight size={16} aria-hidden="true" /> : undefined}>
          {submitting ? "Entrando…" : "Iniciar sesión"}
        </GlassButton>
      </form>
    </section>
  </AuthShell>;
}
