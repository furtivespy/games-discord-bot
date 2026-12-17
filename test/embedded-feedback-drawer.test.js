const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  DISCORD_ME_URL,
  createEmbeddedApp,
} = require("../modules/embeddedApp");
const { MOCK_ACCESS_TOKEN, MOCK_USER } = require("../modules/embeddedAppMock");
const {
  ADMIN_USER_ID,
  GLOBAL_SUGGESTIONS_GUILD_ID,
  SUGGESTION_MAX_LENGTH,
  SUGGESTION_STATUS,
  SUGGESTIONS_CHANNEL_ID,
  SUGGESTIONS_COLLECTION,
  addGlobalSuggestion,
  validateSuggestionText,
} = require("../modules/suggestions");
const GameStore = require("../db/gameStore");
const Suggest = require("../slashcommands/info/suggestions");
const { withHarness } = require("./helpers/harness");
const {
  suggestionsRequestUrl,
} = require("../embedded-client/src/handshake.ts");
const {
  FEEDBACK_EMPTY_ERROR,
  FEEDBACK_FAILED_ERROR,
  FEEDBACK_MAX_LENGTH,
  FEEDBACK_SUCCESS_MESSAGE,
  FEEDBACK_TOO_LONG_ERROR,
  FEEDBACK_UNAUTHORIZED_ERROR,
  bindFeedbackDrawer,
  feedbackErrorMessage,
  validateFeedbackInput,
} = require("../embedded-client/src/feedbackDrawer.ts");

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function makeFakeElement(tag = "div") {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  return {
    tagName: tag.toUpperCase(),
    hidden: false,
    disabled: false,
    value: "",
    textContent: "",
    focused: false,
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains(name) {
        return classes.has(name);
      },
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      const evt = { preventDefault() {}, ...event };
      for (const fn of listeners.get(type) || []) {
        fn(evt);
      }
      return evt;
    },
    focus() {
      this.focused = true;
    },
  };
}

function makeFakeFeedbackDoc() {
  const elements = {
    "feedback-widget": makeFakeElement("div"),
    "feedback-toggle": makeFakeElement("button"),
    "feedback-drawer": makeFakeElement("section"),
    "feedback-close": makeFakeElement("button"),
    "feedback-form": makeFakeElement("form"),
    "feedback-input": makeFakeElement("textarea"),
    "feedback-submit": makeFakeElement("button"),
    "feedback-status": makeFakeElement("p"),
  };
  elements["feedback-widget"].hidden = true;
  elements["feedback-status"].hidden = true;
  elements["feedback-drawer"].setAttribute("aria-hidden", "true");
  elements["feedback-drawer"].setAttribute("inert", "");
  elements["feedback-toggle"].setAttribute("aria-expanded", "false");

  const docListeners = new Map();
  const doc = {
    getElementById(id) {
      return elements[id] || null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      const evt = { preventDefault() {}, ...event };
      for (const fn of docListeners.get(type) || []) {
        fn(evt);
      }
      return evt;
    },
  };
  return { doc, elements };
}

describe("embedded suggestions API", () => {
  test("POST /api/suggestions stores entry in global suggestions store with user identity and notifies admin", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "embed-suggest-"));
    const prevDataDir = process.env.GAMEBOT_DATA_DIR;
    process.env.GAMEBOT_DATA_DIR = dataDir;
    const store = new GameStore();
    const adminMessages = [];

    try {
      const discordClient = {
        getGameDataV2: async (guildId, collection, channelId) =>
          store.getSpecificGameData(guildId, collection, channelId),
        setGameDataV2: async (guildId, collection, channelId, data) =>
          store.upsertGameData(guildId, collection, channelId, data),
        users: {
          fetch: async (id) => {
            expect(id).toBe(ADMIN_USER_ID);
            return {
              send: async (msg) => {
                adminMessages.push(msg);
              },
            };
          },
        },
        logger: { log: () => {} },
      };

      const fetchImpl = async (url) => {
        if (String(url) === DISCORD_ME_URL) {
          return jsonResponse(200, {
            id: "user-42",
            username: "player42",
            global_name: "Player Forty-Two",
          });
        }
        return jsonResponse(404, {});
      };

      const app = createEmbeddedApp({
        clientId: "test-client",
        clientSecret: "test-secret",
        discordClient,
        gameStore: store,
        fetchImpl,
      });

      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/suggestions`, {
          method: "POST",
          headers: {
            Authorization: "Bearer valid-token",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            suggestion: "  Card overlap on narrow screens  ",
          }),
        });
        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body.ok).toBe(true);
        expect(body.suggestion).toMatchObject({
          user: "Player Forty-Two",
          userId: "user-42",
          suggestion: "Card overlap on narrow screens",
          status: SUGGESTION_STATUS.SUGGESTED,
        });
        expect(typeof body.suggestion.id).toBe("string");
        expect(body.suggestion.id.length).toBeGreaterThan(0);

        const saved = store.getSpecificGameData(
          GLOBAL_SUGGESTIONS_GUILD_ID,
          SUGGESTIONS_COLLECTION,
          SUGGESTIONS_CHANNEL_ID
        );
        expect(saved.suggestions).toHaveLength(1);
        expect(saved.suggestions[0]).toMatchObject({
          id: body.suggestion.id,
          user: "Player Forty-Two",
          userId: "user-42",
          suggestion: "Card overlap on narrow screens",
          status: SUGGESTION_STATUS.SUGGESTED,
          votes: { count: 0, voters: [] },
        });
        expect(adminMessages).toEqual([
          "New suggestion from Player Forty-Two: Card overlap on narrow screens",
        ]);

        // Verify /suggest list sees the entry identically
        await withHarness(
          { options: { subcommand: "list" } },
          async (harness) => {
            harness.seedCollection(SUGGESTIONS_COLLECTION, saved, {
              serverId: GLOBAL_SUGGESTIONS_GUILD_ID,
              channel: SUGGESTIONS_CHANNEL_ID,
            });
            const command = new Suggest(harness.client);
            await command.execute(harness.interaction);
            expect(harness.calls.editReply[0].embeds[0].description).toContain(
              "Player Forty-Two: Card overlap on narrow screens"
            );
          }
        );
      });
    } finally {
      store.db.close();
      if (prevDataDir === undefined) delete process.env.GAMEBOT_DATA_DIR;
      else process.env.GAMEBOT_DATA_DIR = prevDataDir;
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("POST /.proxy/api/suggestions rejects unauthenticated, empty, and overly long submissions", async () => {
    const fetchImpl = async (url) => {
      if (String(url) === DISCORD_ME_URL) {
        return jsonResponse(200, {
          id: "user-99",
          username: "tester",
        });
      }
      return jsonResponse(404, {});
    };

    const savedWrites = [];
    const app = createEmbeddedApp({
      clientId: "test-client",
      clientSecret: "test-secret",
      fetchImpl,
      getGameData: async () => ({ suggestions: [] }),
      setGameData: async (...args) => {
        savedWrites.push(args);
      },
    });

    await withServer(app, async (baseUrl) => {
      const noAuth = await fetch(`${baseUrl}/.proxy/api/suggestions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ suggestion: "hello" }),
      });
      expect(noAuth.status).toBe(401);

      const empty = await fetch(`${baseUrl}/.proxy/api/suggestions`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ suggestion: "   " }),
      });
      expect(empty.status).toBe(400);
      expect((await empty.json()).error).toBe("empty_suggestion");

      const tooLong = await fetch(`${baseUrl}/.proxy/api/suggestions`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          suggestion: "x".repeat(SUGGESTION_MAX_LENGTH + 1),
        }),
      });
      expect(tooLong.status).toBe(400);
      expect((await tooLong.json()).error).toBe("suggestion_too_long");

      const ok = await fetch(`${baseUrl}/.proxy/api/suggestions`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ suggestion: "Proxy route works" }),
      });
      expect(ok.status).toBe(201);
      expect(savedWrites).toHaveLength(1);
    });
  });

  test("POST /api/suggestions works in mock mode and enforces mock token", async () => {
    const app = createEmbeddedApp({ mock: true });
    await withServer(app, async (baseUrl) => {
      const unauth = await fetch(`${baseUrl}/api/suggestions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ suggestion: "Mock bug" }),
      });
      expect(unauth.status).toBe(401);

      const res = await fetch(`${baseUrl}/api/suggestions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${MOCK_ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ suggestion: "Mock bug report" }),
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.suggestion).toMatchObject({
        user: MOCK_USER.global_name,
        userId: MOCK_USER.id,
        suggestion: "Mock bug report",
        status: SUGGESTION_STATUS.SUGGESTED,
      });
    });
  });

  test("validateSuggestionText validates empty, non-string, and length limits", () => {
    expect(validateSuggestionText(null)).toEqual({
      ok: false,
      error: "empty_suggestion",
    });
    expect(validateSuggestionText("   ")).toEqual({
      ok: false,
      error: "empty_suggestion",
    });
    expect(validateSuggestionText("  Add undo  ")).toEqual({
      ok: true,
      text: "Add undo",
    });
    expect(validateSuggestionText("a".repeat(SUGGESTION_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "suggestion_too_long",
      maxLength: SUGGESTION_MAX_LENGTH,
    });
  });

  test("POST /api/suggestions prefers guild member displayName when guildId is provided", async () => {
    const saved = [];
    const discordClient = {
      guilds: {
        cache: new Map([
          [
            "guild-123",
            {
              members: {
                cache: new Map([
                  ["user-42", { displayName: "Server Nickname" }],
                ]),
              },
            },
          ],
        ]),
      },
      getGameDataV2: async () => ({ suggestions: [] }),
      setGameDataV2: async (_g, _c, _ch, data) => {
        saved.push(data);
      },
      logger: { log: () => {} },
    };

    const fetchImpl = async (url) => {
      if (String(url) === DISCORD_ME_URL) {
        return jsonResponse(200, {
          id: "user-42",
          username: "player42",
          global_name: "Global Name",
        });
      }
      return jsonResponse(404, {});
    };

    const app = createEmbeddedApp({
      clientId: "test-client",
      clientSecret: "test-secret",
      discordClient,
      fetchImpl,
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/suggestions`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          suggestion: "Use my guild nickname",
          guildId: "guild-123",
        }),
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.suggestion.user).toBe("Server Nickname");
      expect(saved[0].suggestions[0].user).toBe("Server Nickname");
    });
  });

  test("addGlobalSuggestion serializes concurrent writes so no suggestion is lost", async () => {
    let persisted = { suggestions: [] };
    const getGameData = async () => {
      await new Promise((r) => setTimeout(r, 10));
      return JSON.parse(JSON.stringify(persisted));
    };
    const setGameData = async (_g, _c, _ch, data) => {
      await new Promise((r) => setTimeout(r, 10));
      persisted = JSON.parse(JSON.stringify(data));
    };

    await Promise.all([
      addGlobalSuggestion({
        suggestion: "First concurrent suggestion",
        user: "Alice",
        userId: "u1",
        getGameData,
        setGameData,
      }),
      addGlobalSuggestion({
        suggestion: "Second concurrent suggestion",
        user: "Bob",
        userId: "u2",
        getGameData,
        setGameData,
      }),
    ]);

    expect(persisted.suggestions.map((s) => s.suggestion)).toEqual([
      "First concurrent suggestion",
      "Second concurrent suggestion",
    ]);
  });

  test("/suggest autocomplete strips newlines and clamps choice names to 100 chars", async () => {
    await withHarness(
      {
        isAutocomplete: true,
        options: {
          subcommand: "vote",
          strings: { suggestion: "" },
        },
      },
      async (harness) => {
        harness.seedCollection(
          SUGGESTIONS_COLLECTION,
          {
            suggestions: [
              {
                id: "multiline-id",
                user: "Alice",
                userId: "u1",
                suggestion: `layout\nbreaks the picker ${"x".repeat(120)}`,
                status: SUGGESTION_STATUS.SUGGESTED,
                votes: { count: 12345, voters: [] },
              },
            ],
          },
          {
            serverId: GLOBAL_SUGGESTIONS_GUILD_ID,
            channel: SUGGESTIONS_CHANNEL_ID,
          }
        );

        const command = new Suggest(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.respond).toHaveLength(1);
        const choice = harness.calls.respond[0][0];
        expect(choice.value).toBe("multiline-id");
        expect(choice.name).not.toMatch(/[\r\n]/);
        expect(choice.name.length).toBeLessThanOrEqual(100);
      }
    );
  });

  test("/suggest list keeps embed description within Discord 4096-char limit for max-length rows", async () => {
    await withHarness(
      { options: { subcommand: "list" } },
      async (harness) => {
        const longSuggestions = Array.from({ length: 10 }, (_, idx) => ({
          id: `long-${idx}`,
          user: `Player ${idx}`,
          userId: `u-${idx}`,
          suggestion: `Line 1\nLine 2 ${"a".repeat(980)}`,
          status: SUGGESTION_STATUS.SUGGESTED,
          votes: { count: idx, voters: [] },
        }));

        harness.seedCollection(
          SUGGESTIONS_COLLECTION,
          { suggestions: longSuggestions },
          {
            serverId: GLOBAL_SUGGESTIONS_GUILD_ID,
            channel: SUGGESTIONS_CHANNEL_ID,
          }
        );

        const command = new Suggest(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.editReply).toHaveLength(1);
        const description = harness.calls.editReply[0].embeds[0].description;
        expect(description.length).toBeLessThanOrEqual(4096);
        expect(description).toContain("Player 9: Line 1 Line 2");
        expect(description).toContain("...");
      }
    );
  });
});

describe("embedded client feedback drawer", () => {
  test("suggestionsRequestUrl builds API URLs matching handshake helpers", () => {
    expect(suggestionsRequestUrl("", "https:")).toBe("/api/suggestions");
    expect(suggestionsRequestUrl("bot.example.com", "https:")).toBe(
      "https://bot.example.com/api/suggestions"
    );
    expect(suggestionsRequestUrl("localhost:3000", "http:")).toBe(
      "http://localhost:3000/api/suggestions"
    );
  });

  test("validateFeedbackInput and feedbackErrorMessage handle edge cases", () => {
    expect(validateFeedbackInput("")).toEqual({
      ok: false,
      error: FEEDBACK_EMPTY_ERROR,
    });
    expect(validateFeedbackInput("a".repeat(FEEDBACK_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: FEEDBACK_TOO_LONG_ERROR,
    });
    expect(validateFeedbackInput("  Fix hover zoom  ")).toEqual({
      ok: true,
      text: "Fix hover zoom",
    });
    expect(feedbackErrorMessage("unauthorized")).toBe(FEEDBACK_UNAUTHORIZED_ERROR);
    expect(feedbackErrorMessage("empty_suggestion")).toBe(FEEDBACK_EMPTY_ERROR);
    expect(feedbackErrorMessage("suggestion_too_long")).toBe(
      FEEDBACK_TOO_LONG_ERROR
    );
    expect(feedbackErrorMessage("unknown")).toBe(FEEDBACK_FAILED_ERROR);
    expect(feedbackErrorMessage("unknown", "Custom server error")).toBe(
      "Custom server error"
    );
  });

  test("bindFeedbackDrawer toggles open/close, handles Escape, and submits feedback", async () => {
    const { doc, elements } = makeFakeFeedbackDoc();
    const submitted = [];
    let nextResult = { ok: true };

    const controller = bindFeedbackDrawer(doc, async (text) => {
      submitted.push(text);
      return nextResult;
    });

    controller.setVisible(true);
    expect(elements["feedback-widget"].hidden).toBe(false);
    expect(controller.isOpen()).toBe(false);

    // Click warning icon to open
    elements["feedback-toggle"].dispatch("click");
    expect(controller.isOpen()).toBe(true);
    expect(elements["feedback-drawer"].classList.contains("is-open")).toBe(true);
    expect(elements["feedback-drawer"].getAttribute("aria-hidden")).toBe("false");
    expect(elements["feedback-drawer"].hasAttribute("inert")).toBe(false);
    expect(elements["feedback-toggle"].getAttribute("aria-expanded")).toBe("true");
    expect(elements["feedback-input"].focused).toBe(true);

    // Empty submit shows validation error
    elements["feedback-input"].value = "   ";
    elements["feedback-form"].dispatch("submit");
    expect(submitted).toEqual([]);
    expect(elements["feedback-status"].hidden).toBe(false);
    expect(elements["feedback-status"].textContent).toBe(FEEDBACK_EMPTY_ERROR);
    expect(elements["feedback-status"].classList.contains("is-error")).toBe(true);

    // Valid submit clears input and shows confirmation
    elements["feedback-input"].value = "  Hand cards clip on small screens  ";
    elements["feedback-form"].dispatch("submit");
    await new Promise((r) => setTimeout(r, 0));
    expect(submitted).toEqual(["Hand cards clip on small screens"]);
    expect(elements["feedback-input"].value).toBe("");
    expect(elements["feedback-status"].textContent).toBe(FEEDBACK_SUCCESS_MESSAGE);
    expect(elements["feedback-status"].classList.contains("is-error")).toBe(false);

    // Failed submit preserves input text and shows error
    nextResult = { ok: false, message: "Server unavailable" };
    elements["feedback-input"].value = "Keep my draft";
    elements["feedback-form"].dispatch("submit");
    await new Promise((r) => setTimeout(r, 0));
    expect(elements["feedback-input"].value).toBe("Keep my draft");
    expect(elements["feedback-status"].textContent).toBe("Server unavailable");
    expect(elements["feedback-status"].classList.contains("is-error")).toBe(true);

    // Escape closes the drawer and restores focus to toggle
    elements["feedback-toggle"].focused = false;
    doc.dispatch("keydown", { key: "Escape" });
    expect(controller.isOpen()).toBe(false);
    expect(elements["feedback-drawer"].classList.contains("is-open")).toBe(false);
    expect(elements["feedback-drawer"].hasAttribute("inert")).toBe(true);
    expect(elements["feedback-toggle"].focused).toBe(true);
  });
});
