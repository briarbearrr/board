"use client";

import { useRouter } from "next/navigation";
import { useCallback, useId, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { textError, textFieldLength, textLimits, type TextField } from "@/lib/board/input";

import { LazyBoardMarkdown } from "./lazy-markdown";

type OptionField = { name: "category" | "reason" | "status"; label: string; options: { value: string; label: string; description?: string }[]; initial?: string };
type BoardField = OptionField | { name: TextField; initial?: string; placeholder?: string | ((values: Record<string, string>) => string) };
type Props = {
  endpoint: string;
  method?: "POST" | "PATCH" | "DELETE";
  fields?: BoardField[];
  extra?: Record<string, string>;
  button: string;
  primary?: boolean;
  preview?: boolean;
  confirmMessage?: string;
  successMessage: string;
  onValuesChange?: (values: Record<string, string>) => void;
  onSaved?: (data: unknown) => void;
  refresh?: boolean;
  reset?: boolean;
  buttonLabel?: string;
  bodyLabelledBy?: string;
  draftKey?: string;
  submitHint?: string;
  secondaryAction?: (values: Record<string, string>) => ReactNode;
};

function formValues(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form)) as Record<string, string>;
}

function resizeComposerBody(control: Element | RadioNodeList | null) {
  if (!(control instanceof HTMLTextAreaElement) || !control.matches(":is(.board-new-thread, .board-reply) textarea[name=body]")
    || CSS.supports("field-sizing", "content")) return;
  control.style.height = "";
  control.style.height = `${control.scrollHeight + control.offsetHeight - control.clientHeight}px`;
}

const subscribe = () => () => {};
const isClient = () => true;
const isServer = () => false;

export function BoardForm({ endpoint, method = "POST", fields = [], extra, button, primary, preview, confirmMessage, successMessage, onValuesChange, onSaved, refresh = !onSaved, reset, buttonLabel, bodyLabelledBy, draftKey, submitHint, secondaryAction }: Props) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(subscribe, isClient, isServer);
  const id = useId();
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((field) => [field.name, field.initial ?? ""])));
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<string, string>>>({});
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const attachForm = useCallback((form: HTMLFormElement | null) => {
    if (!form || !draftKey) return;
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey) ?? "null");
      for (const [name, value] of Object.entries(draft ?? {})) {
        const control = form.elements.namedItem(name);
        if (typeof value !== "string") continue;
        if ((control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)
          && control.value === control.defaultValue) {
          control.value = value;
        }
        if (control instanceof HTMLSelectElement) {
          const options = Array.from(control.options);
          if (control.value === (options.find((option) => option.defaultSelected)?.value ?? "")
            && options.some((option) => option.value === value)) control.value = value;
        }
      }
    } catch {
      // Browser storage is optional.
    }
    resizeComposerBody(form.elements.namedItem("body"));
    const current = formValues(form);
    setValues(current);
    onValuesChange?.(current);
  }, [draftKey, onValuesChange]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setMessage("");
    setSuccess("");
    const form = event.currentTarget;
    const submitted = formValues(form);
    const errors: Record<string, string> = {};
    for (const field of fields) {
      const value = submitted[field.name];
      const error = "options" in field ? (value ? null : `Choose a ${field.label.toLowerCase()}.`) : textError(field.name, value);
      if (error) errors[field.name] = error;
    }
    setFieldErrors(errors);
    const invalid = fields.find((field) => errors[field.name]);
    if (invalid) {
      document.getElementById(`${id}-${invalid.name}`)?.focus();
      return;
    }
    if (confirmMessage && !window.confirm(confirmMessage)) return;
    setBusy(true);
    const hasBody = Boolean(fields.length || extra);
    try {
      const response = await fetch(`/board/api/${endpoint}/`, {
        method,
        headers: hasBody ? { "Content-Type": "application/json" } : undefined,
        body: hasBody ? JSON.stringify({ ...submitted, ...extra }) : undefined,
      });
      const data = await response.json();
      if (!response.ok) {
        setMessage(data.error?.message ?? "Couldn’t save your change. Try again.");
        return;
      }
      if (draftKey) {
        try { localStorage.removeItem(draftKey); } catch {}
      }
      if (reset) {
        form.reset();
        resizeComposerBody(form.elements.namedItem("body"));
        const current = Object.fromEntries(fields.map((field) => [field.name, field.initial ?? ""]));
        setValues(current);
        onValuesChange?.(current);
      }
      setSuccess(successMessage);
      onSaved?.(data);
      if (refresh) router.refresh();
    } catch {
      setMessage("Couldn’t reach the board. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const lengths: Partial<Record<TextField, number>> = {};
  const overLimit = new Set<TextField>();
  for (const field of fields) {
    if ("options" in field) continue;
    const length = textFieldLength(field.name, values[field.name] ?? "");
    lengths[field.name] = length;
    if (length > textLimits[field.name].max) overLimit.add(field.name);
  }
  const hasBodyField = lengths.body !== undefined;
  const bodyLength = lengths.body ?? 0;
  const submitDisabled = !hydrated || busy || overLimit.size > 0;
  const markdownHelp = hasBodyField && <small className="board-markdown-help" id={`${id}-body-help`}>
    <a className="text-link" href="https://commonmark.org/help/" target="_blank" rel="noopener noreferrer">Markdown formatting help</a>
  </small>;

  return <form ref={attachForm} method="post" className="board-form" onSubmit={submit} aria-busy={busy} noValidate>
    {fields.map((field) => {
      const fieldId = `${id}-${field.name}`;
      const labelledBy = field.name === "body" ? bodyLabelledBy : undefined;
      const value = values[field.name] ?? "";
      const tooLong = !("options" in field) && overLimit.has(field.name);
      const error = tooLong ? textError(field.name, value) : fieldErrors[field.name];
      const showCount = field.name === "details" || (field.name === "title" && value.length > 0);
      const description = "options" in field ? field.options.find((option) => option.value === value)?.description : undefined;
      const hint = "placeholder" in field ? field.placeholder : undefined;
      const placeholder = typeof hint === "function" ? hint(values) : hint;
      const attributes = {
        id: fieldId,
        name: field.name,
        autoComplete: "off",
        defaultValue: field.initial ?? "",
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
          const form = event.currentTarget.form;
          if (!form) return;
          resizeComposerBody(event.currentTarget);
          const current = formValues(form);
          setValues(current);
          onValuesChange?.(current);
          if (draftKey) {
            try { localStorage.setItem(draftKey, JSON.stringify(current)); } catch {}
          }
          setFieldErrors({ ...fieldErrors, [field.name]: undefined });
        },
        "aria-invalid": Boolean(error),
        disabled: busy,
      };
      return <div className="form-field" key={field.name}>
        {!labelledBy && <label htmlFor={fieldId}>{"options" in field ? field.label : textLimits[field.name].label}{field.name === "details" && " (optional)"}</label>}
        {"options" in field ? <>
          <select {...attributes} required
            aria-describedby={[description && `${fieldId}-hint`, error && `${fieldId}-error`].filter(Boolean).join(" ") || undefined}>
            <option value="">{field.name === "category" ? "Choose a category" : "Choose…"}</option>
            {field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          {description && <small className="board-field-hint" id={`${fieldId}-hint`}>{description}</small>}
        </> : <>
          {field.name === "title" ? <input {...attributes} dir="auto" placeholder={placeholder} required
            aria-describedby={[showCount && `${fieldId}-hint`, error && `${fieldId}-error`].filter(Boolean).join(" ") || undefined} /> :
            <textarea {...attributes} dir="auto" placeholder={placeholder} required={field.name === "body"} rows={field.name === "body" ? 5 : 3}
              aria-labelledby={labelledBy}
              aria-describedby={[field.name === "body" ? `${id}-body-help` : `${fieldId}-hint`, error && `${fieldId}-error`].filter(Boolean).join(" ")} />}
          {field.name !== "body" && showCount && <small className="board-field-hint" data-over-limit={tooLong}
            id={`${fieldId}-hint`} aria-live="polite">
            {lengths[field.name]?.toLocaleString("en-US")} / {textLimits[field.name].max.toLocaleString("en-US")} characters
          </small>}
        </>}
        <p className="field-error" id={`${fieldId}-error`} aria-live="polite">{error}</p>
      </div>;
    })}
    {preview && <>
      <div className="board-markdown-tools">
        <button type="button" className="button outline" aria-expanded={previewOpen}
          aria-controls={`${id}-preview`} onClick={() => setPreviewOpen((open) => !open)}>Markdown preview</button>
        {markdownHelp}
      </div>
      <div className="board-preview" id={`${id}-preview`} hidden={!previewOpen}>
        {previewOpen && (values.body?.trim() ? <LazyBoardMarkdown body={values.body} /> : <p>Write a post to see its preview here.</p>)}
      </div>
    </>}
    {submitHint && <p className="board-field-hint board-submit-hint">{submitHint}</p>}
    <div className={hasBodyField ? "board-form-footer" : undefined}>
      {!preview && markdownHelp}
      {bodyLength >= 8000 && <span className="board-field-hint board-body-count" data-over-limit={overLimit.has("body")} aria-live="polite">
        {bodyLength.toLocaleString("en-US")} / {textLimits.body.max.toLocaleString("en-US")} characters
      </span>}
      {secondaryAction?.(values)}
      <button type="submit" className={`button ${primary ? "primary" : "outline"}`} disabled={submitDisabled} aria-disabled={submitDisabled} aria-label={buttonLabel}>
        {busy ? "Saving…" : button}
      </button>
    </div>
    {message && <p className="notice form-errors board-form-message" role="alert">{message}</p>}
    {success && <p className="board-form-message meta-line" role="status">{success}</p>}
  </form>;
}
