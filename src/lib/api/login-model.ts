import type { SessionEndReason } from "./session";

/** Pure login-form logic shared by the connection page and its tests. */
export interface LoginDraft { email: string; password: string }
export type LoginErrors = Partial<Record<keyof LoginDraft, string>>;

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateLogin(draft: LoginDraft): LoginErrors {
  const errors: LoginErrors = {};
  const email = draft.email.trim();
  if (!email) errors.email = "Escribe tu correo electrónico.";
  else if (!emailPattern.test(email)) errors.email = "Revisa el formato del correo electrónico.";
  if (!draft.password) errors.password = "Escribe tu contraseña.";
  else if (draft.password.length < 8) errors.password = "La contraseña debe tener al menos 8 caracteres.";
  return errors;
}

/**
 * Login errors never reveal whether the account exists. Messages avoid echoing
 * server codes so a shared screen does not show internal details.
 */
const loginMessages: Record<string, string> = {
  INVALID_CREDENTIALS: "El correo o la contraseña no son correctos.",
  RATE_LIMITED: "Demasiados intentos seguidos. Espera unos minutos antes de volver a intentar.",
  API_NOT_ENABLED: "La API de Apps Script no está habilitada. Contacta al administrador del taller.",
  AUTH_VALIDATION_REQUIRED: "Falta completar la validación de autenticación en Apps Script.",
  TRANSPORT_ERROR: "No pudimos conectar con el servicio. Revisa tu conexión a internet e intenta de nuevo.",
  HTTP_ERROR: "El servicio respondió con un error. Intenta de nuevo más tarde.",
  INVALID_RESPONSE: "El servicio devolvió una respuesta inesperada. Revisa la versión desplegada de Apps Script.",
  SERVICE_UNAVAILABLE: "El servicio no está disponible en este momento. Intenta de nuevo más tarde.",
  CONFIGURATION_REQUIRED: "La configuración del servicio está incompleta. Contacta al administrador del taller.",
  UNAUTHENTICATED: "Tu sesión no está iniciada o venció. Inicia sesión de nuevo.",
};

export function loginErrorMessage(code: string): string {
  return loginMessages[code] ?? "No pudimos iniciar sesión. Intenta de nuevo.";
}

/** Contextual notice after a session ended; null for a deliberate logout. */
export function sessionNoticeMessage(reason: SessionEndReason | null): string | null {
  if (reason === "expired") return "Tu sesión venció después de 12 horas. Inicia sesión de nuevo.";
  if (reason === "invalid") return "Tu sesión ya no es válida. Inicia sesión de nuevo.";
  return null;
}
