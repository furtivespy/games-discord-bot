export const CHAT_MAX_LENGTH = 1800;
export const CHAT_EMPTY_ERROR = "Please enter a message to send.";
export const CHAT_TOO_LONG_ERROR = `Messages must be ${CHAT_MAX_LENGTH} characters or fewer.`;
export const CHAT_FAILED_ERROR =
  "Could not send your message to chat. Please try again.";
export const CHAT_UNAUTHORIZED_ERROR =
  "Session expired. Reopen visual mode to reconnect.";
export const CHAT_NO_GAME_ERROR = "Select an active game before sending a message.";
export const CHAT_SUCCESS_MESSAGE = "Message sent to chat.";
export const CHAT_SUBMIT_LABEL = "Send message to chat";
export const CHAT_SUBMITTING_LABEL = "Sending…";

export type ChatValidation =
  | { ok: true; text: string }
  | { ok: false; error: string };

export type ChatSubmitResult =
  | { ok: true }
  | { ok: false; message: string };

export type ChatDrawerController = {
  focusInput: () => void;
  clearStatus: () => void;
  reset: () => void;
};

export function validateChatInput(raw: unknown): ChatValidation {
  if (typeof raw !== "string") {
    return { ok: false, error: CHAT_EMPTY_ERROR };
  }
  const text = raw.trim();
  if (!text) {
    return { ok: false, error: CHAT_EMPTY_ERROR };
  }
  if (text.length > CHAT_MAX_LENGTH) {
    return { ok: false, error: CHAT_TOO_LONG_ERROR };
  }
  return { ok: true, text };
}

export function chatErrorMessage(
  errorCode?: unknown,
  serverMessage?: unknown
): string {
  if (typeof serverMessage === "string" && serverMessage.trim()) {
    return serverMessage.trim();
  }
  switch (String(errorCode || "")) {
    case "unauthorized":
      return CHAT_UNAUTHORIZED_ERROR;
    case "empty_message":
      return CHAT_EMPTY_ERROR;
    case "message_too_long":
      return CHAT_TOO_LONG_ERROR;
    case "missing_channel":
    case "no_game":
      return CHAT_NO_GAME_ERROR;
    default:
      return CHAT_FAILED_ERROR;
  }
}

export function bindChatDrawer(
  doc: Document,
  onSubmit: (text: string) => Promise<ChatSubmitResult>
): ChatDrawerController {
  const form = doc.getElementById("chat-form") as HTMLFormElement | null;
  const input = doc.getElementById("chat-input") as HTMLTextAreaElement | null;
  const submitBtn = doc.getElementById(
    "chat-submit"
  ) as HTMLButtonElement | null;
  const statusEl = doc.getElementById("chat-status");

  let submitting = false;
  let submitSeq = 0;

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
      submitBtn.textContent = next ? CHAT_SUBMITTING_LABEL : CHAT_SUBMIT_LABEL;
    }
  }

  function reset() {
    submitSeq += 1;
    setSubmitting(false);
    setStatus(null);
    if (input) input.value = "";
  }

  function submitCurrentInput() {
    if (submitting) return;
    const validation = validateChatInput(input?.value ?? "");
    if (!validation.ok) {
      setStatus(validation.error, true);
      input?.focus();
      return;
    }
    const seq = ++submitSeq;
    setStatus(null);
    setSubmitting(true);
    void onSubmit(validation.text)
      .then((result) => {
        if (seq !== submitSeq) return;
        if (result.ok) {
          if (input) input.value = "";
          setStatus(CHAT_SUCCESS_MESSAGE, false);
        } else {
          setStatus(result.message || CHAT_FAILED_ERROR, true);
        }
      })
      .catch(() => {
        if (seq !== submitSeq) return;
        setStatus(CHAT_FAILED_ERROR, true);
      })
      .finally(() => {
        if (seq !== submitSeq) return;
        setSubmitting(false);
      });
  }

  input?.addEventListener("input", () => {
    setStatus(null);
  });

  input?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submitCurrentInput();
    }
  });

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitCurrentInput();
  });

  return {
    focusInput: () => input?.focus(),
    clearStatus: () => setStatus(null),
    reset,
  };
}
