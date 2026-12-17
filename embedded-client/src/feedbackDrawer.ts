export const FEEDBACK_MAX_LENGTH = 1000;
export const FEEDBACK_EMPTY_ERROR = "Please enter a bug report or suggestion.";
export const FEEDBACK_TOO_LONG_ERROR = `Suggestions must be ${FEEDBACK_MAX_LENGTH} characters or fewer.`;
export const FEEDBACK_FAILED_ERROR =
  "Could not send your feedback. Please try again.";
export const FEEDBACK_UNAUTHORIZED_ERROR =
  "Session expired. Reopen visual mode to reconnect.";
export const FEEDBACK_SUCCESS_MESSAGE =
  "Thanks! Sent to the suggestions inbox.";

export type FeedbackValidation =
  | { ok: true; text: string }
  | { ok: false; error: string };

export type FeedbackSubmitResult =
  | { ok: true }
  | { ok: false; message: string };

export type FeedbackDrawerController = {
  setVisible: (visible: boolean) => void;
  setOpen: (open: boolean) => void;
  isOpen: () => boolean;
};

export type FeedbackDrawerOptions = {
  onOpen?: () => void;
};

export function validateFeedbackInput(raw: unknown): FeedbackValidation {
  if (typeof raw !== "string") {
    return { ok: false, error: FEEDBACK_EMPTY_ERROR };
  }
  const text = raw.trim();
  if (!text) {
    return { ok: false, error: FEEDBACK_EMPTY_ERROR };
  }
  if (text.length > FEEDBACK_MAX_LENGTH) {
    return { ok: false, error: FEEDBACK_TOO_LONG_ERROR };
  }
  return { ok: true, text };
}

export function feedbackErrorMessage(
  errorCode?: unknown,
  serverMessage?: unknown
): string {
  if (typeof serverMessage === "string" && serverMessage.trim()) {
    return serverMessage.trim();
  }
  switch (String(errorCode || "")) {
    case "unauthorized":
      return FEEDBACK_UNAUTHORIZED_ERROR;
    case "empty_suggestion":
      return FEEDBACK_EMPTY_ERROR;
    case "suggestion_too_long":
      return FEEDBACK_TOO_LONG_ERROR;
    default:
      return FEEDBACK_FAILED_ERROR;
  }
}

export function bindFeedbackDrawer(
  doc: Document,
  onSubmit: (text: string) => Promise<FeedbackSubmitResult>,
  options: FeedbackDrawerOptions = {}
): FeedbackDrawerController {
  const widget = doc.getElementById("feedback-widget");
  const toggle = doc.getElementById(
    "feedback-toggle"
  ) as HTMLButtonElement | null;
  const drawer = doc.getElementById("feedback-drawer");
  const closeBtn = doc.getElementById(
    "feedback-close"
  ) as HTMLButtonElement | null;
  const form = doc.getElementById("feedback-form") as HTMLFormElement | null;
  const input = doc.getElementById(
    "feedback-input"
  ) as HTMLTextAreaElement | null;
  const submitBtn = doc.getElementById(
    "feedback-submit"
  ) as HTMLButtonElement | null;
  const statusEl = doc.getElementById("feedback-status");

  let open = false;
  let submitting = false;

  function setStatus(message: string | null, isError = false) {
    if (!statusEl) return;
    const text = typeof message === "string" ? message.trim() : "";
    statusEl.textContent = text;
    statusEl.hidden = !text;
    statusEl.classList.toggle("is-error", Boolean(text && isError));
  }

  function setSubmitting(next: boolean) {
    submitting = next;
    if (input) input.disabled = next;
    if (submitBtn) {
      submitBtn.disabled = next;
      submitBtn.textContent = next ? "Submitting…" : "Submit";
    }
  }

  function setOpen(next: boolean, { restoreFocus = false } = {}) {
    const wasOpen = open;
    open = next;
    if (next && !wasOpen) {
      options.onOpen?.();
    }
    drawer?.classList.toggle("is-open", next);
    widget?.classList.toggle("is-open", next);
    toggle?.setAttribute("aria-expanded", next ? "true" : "false");
    if (drawer) {
      drawer.setAttribute("aria-hidden", next ? "false" : "true");
      if (next) {
        drawer.removeAttribute("inert");
      } else {
        drawer.setAttribute("inert", "");
      }
    }
    if (next) {
      input?.focus();
    } else if (restoreFocus) {
      toggle?.focus();
    }
  }

  function setVisible(visible: boolean) {
    if (!widget) return;
    widget.hidden = !visible;
    if (!visible && open) {
      setOpen(false);
    }
  }

  toggle?.addEventListener("click", () => {
    setOpen(!open, { restoreFocus: false });
  });

  closeBtn?.addEventListener("click", () => {
    setOpen(false, { restoreFocus: true });
  });

  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    setOpen(false, { restoreFocus: true });
  });

  input?.addEventListener("input", () => {
    setStatus(null);
  });

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (submitting) return;
    const validation = validateFeedbackInput(input?.value ?? "");
    if (!validation.ok) {
      setStatus(validation.error, true);
      input?.focus();
      return;
    }
    setStatus(null);
    setSubmitting(true);
    void onSubmit(validation.text)
      .then((result) => {
        if (result.ok) {
          if (input) input.value = "";
          setStatus(FEEDBACK_SUCCESS_MESSAGE, false);
        } else {
          setStatus(result.message || FEEDBACK_FAILED_ERROR, true);
        }
      })
      .catch(() => {
        setStatus(FEEDBACK_FAILED_ERROR, true);
      })
      .finally(() => {
        setSubmitting(false);
      });
  });

  return {
    setVisible,
    setOpen: (next: boolean) => setOpen(next),
    isOpen: () => open,
  };
}
