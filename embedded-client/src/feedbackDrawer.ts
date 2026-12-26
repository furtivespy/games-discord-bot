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

export type FeedbackContextInfo = {
  channelLabel?: string | null;
  channelId?: string | null;
  viewportWidth?: number | null;
  viewportHeight?: number | null;
  snapshotVersion?: string | null;
};

export type FeedbackDrawerController = {
  setVisible: (visible: boolean) => void;
  setOpen: (open: boolean) => void;
  isOpen: () => boolean;
  focusInput: () => void;
  setContext: (context: FeedbackContextInfo) => void;
  getContextText: () => string;
};

export type FeedbackDrawerOptions = {
  onOpen?: () => void;
  manageOpenState?: boolean;
};

export function formatFeedbackContextChip(info: FeedbackContextInfo): string {
  const parts: string[] = [];
  const label =
    typeof info.channelLabel === "string" ? info.channelLabel.trim() : "";
  const channelId =
    typeof info.channelId === "string" ? info.channelId.trim() : "";
  if (label) {
    parts.push(`Channel: ${label}`);
  } else if (channelId) {
    parts.push(`Channel: ${channelId}`);
  } else {
    parts.push("No active game");
  }

  const width =
    typeof info.viewportWidth === "number" && Number.isFinite(info.viewportWidth)
      ? Math.round(info.viewportWidth)
      : 0;
  const height =
    typeof info.viewportHeight === "number" && Number.isFinite(info.viewportHeight)
      ? Math.round(info.viewportHeight)
      : 0;
  if (width > 0 && height > 0) {
    parts.push(`${width}×${height}`);
  }

  const version =
    typeof info.snapshotVersion === "string" ? info.snapshotVersion.trim() : "";
  parts.push(version ? `v${version.slice(0, 8)}` : "v—");

  return parts.join(" · ");
}

export function appendFeedbackContext(
  text: string,
  contextText: string
): string {
  const cleanText = text.trim();
  const cleanContext = contextText.trim();
  if (!cleanContext) return cleanText;
  const suffix = ` [${cleanContext}]`;
  if (cleanText.length + suffix.length <= FEEDBACK_MAX_LENGTH) {
    return `${cleanText}${suffix}`;
  }
  return cleanText;
}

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
  const contextEl = doc.getElementById("feedback-context-chip");

  const manageOpenState = options.manageOpenState !== false;
  let open = false;
  let submitting = false;
  let contextText = "";

  function setContext(info: FeedbackContextInfo) {
    contextText = formatFeedbackContextChip(info);
    if (contextEl) {
      contextEl.textContent = contextText;
      contextEl.hidden = !contextText;
    }
  }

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

  if (manageOpenState) {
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
  }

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
    focusInput: () => input?.focus(),
    setContext,
    getContextText: () => contextText,
  };
}
