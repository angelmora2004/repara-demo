import { CircleAlert, Inbox, LoaderCircle, LogIn, Search } from "lucide-react";
import type { ReactNode } from "react";

export function DataState({ kind, title, description, action }: {
  kind: "loading" | "error" | "empty" | "search" | "auth";
  title: string;
  description: string;
  action?: ReactNode;
}) {
  const Icon = { loading: LoaderCircle, error: CircleAlert, empty: Inbox, search: Search, auth: LogIn }[kind];
  return <div className={`data-state state-${kind}`} role={kind === "error" ? "alert" : "status"} aria-live="polite">
    <span className="state-symbol"><Icon size={25} strokeWidth={1.4} aria-hidden="true" /></span>
    <h3>{title}</h3><p>{description}</p>{action && <div className="state-actions">{action}</div>}
  </div>;
}

/** Render success only after a real confirmation from the operation. */
export function OperationFeedback({ kind, children }: { kind: "info" | "error" | "success"; children: ReactNode }) {
  return <div className={`operation-feedback feedback-${kind}`} role={kind === "error" ? "alert" : "status"}>{children}</div>;
}
