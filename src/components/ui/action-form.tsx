"use client";

import * as React from "react";
import type { ActionResult } from "@/lib/action-result";
import { Button, type ButtonProps } from "./button";
import { Alert } from "./feedback";

const FormState = React.createContext<{ pending: boolean; result: ActionResult }>({ pending: false, result: null });

/**
 * A form whose server action answers with a message, shown under the fields
 * (or wherever an <ActionMessage /> is placed, with `customMessage`).
 * React clears a form after every action; here the typed values stay when there
 * is a problem to correct, and are cleared only once the entry is saved.
 */
export function ActionForm({
  action,
  children,
  className,
  customMessage = false,
}: {
  action: (previous: ActionResult, data: FormData) => Promise<ActionResult>;
  children?: React.ReactNode;
  className?: string;
  customMessage?: boolean;
}) {
  const [result, run, pending] = React.useActionState(action, null);
  const form = React.useRef<HTMLFormElement>(null);

  React.useEffect(() => {
    if (result?.ok) form.current?.reset();
  }, [result]);

  return (
    <form
      ref={form}
      action={run}
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        const data = new FormData(e.currentTarget);
        React.startTransition(() => run(data));
      }}
      aria-busy={pending}
      className={className}
    >
      <FormState.Provider value={{ pending, result }}>
        {children}
        {!customMessage && <ActionMessage />}
      </FormState.Provider>
    </form>
  );
}

/** The action's latest message; nothing before the first submit or while one is running. */
export function ActionMessage() {
  const { pending, result } = React.useContext(FormState);
  if (!result || pending) return null;
  return (
    <Alert variant={result.ok ? "success" : "danger"} className="col-span-full">
      {result.message}
    </Alert>
  );
}

/** The form's latest result and whether it is running, for parts that change once it succeeds. */
export function useActionResult() {
  return React.useContext(FormState);
}

/** Submit button for an ActionForm: shows a spinner while the action runs. */
export function SubmitButton(props: Omit<ButtonProps, "type" | "loading">) {
  return <Button type="submit" loading={React.useContext(FormState).pending} {...props} />;
}
