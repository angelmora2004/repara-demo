import { LoginScreen } from "@/features/auth/login-screen";

/** Direct route for the shared login screen; `/` shows it too when there is no session. */
export default function ConnectionPage() {
  return <LoginScreen />;
}
