const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const { ChannelType, PermissionFlagsBits } = require("discord.js");
const {
  DISCORD_ME_URL,
  createEmbeddedApp,
} = require("../modules/embeddedApp");
const { MOCK_ACCESS_TOKEN } = require("../modules/embeddedAppMock");
const {
  GAME_COLLECTION,
} = require("../modules/embeddedGames");
const {
  CHAT_MESSAGE_MAX_LENGTH,
  GAMEBOT_WEBHOOK_NAME,
  cdnAvatarUrl,
  formatFallbackChatContent,
  validateChatMessage,
} = require("../modules/embeddedChat");
const { chatRequestUrl } = require("../embedded-client/src/handshake.ts");
const {
  CHAT_EMPTY_ERROR,
  CHAT_FAILED_ERROR,
  CHAT_MAX_LENGTH,
  CHAT_NO_GAME_ERROR,
  CHAT_SUBMIT_LABEL,
  CHAT_SUBMITTING_LABEL,
  CHAT_SUCCESS_MESSAGE,
  CHAT_TOO_LONG_ERROR,
  CHAT_UNAUTHORIZED_ERROR,
  bindChatDrawer,
  chatErrorMessage,
  validateChatInput,
} = require("../embedded-client/src/chatDrawer.ts");
const { bindFeedbackDrawer } = require("../embedded-client/src/feedbackDrawer.ts");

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

function makeDiscordGuardFetch({
  user = {
    id: "user-42",
    username: "player42",
    global_name: "Player Forty-Two",
    avatar: "userhash123",
  },
  member = {
    user: { id: "user-42", username: "player42", global_name: "Player Forty-Two" },
    nick: "Table Nick",
    avatar: "guildhash456",
    roles: [],
  },
  guildId = "guild-1",
  channelId = "thread-1",
  parentId = "parent-1",
  channelType = ChannelType.PublicThread,
  allowView = true,
} = {}) {
  return async (url) => {
    const u = String(url);
    if (u === DISCORD_ME_URL) {
      return jsonResponse(200, user);
    }
    if (u.endsWith(`/guilds/${guildId}/members/${user.id}`)) {
      return jsonResponse(200, member);
    }
    if (u.endsWith(`/channels/${channelId}`)) {
      return jsonResponse(200, {
        id: channelId,
        guild_id: guildId,
        parent_id: parentId,
        type: channelType,
      });
    }
    if (parentId && u.endsWith(`/channels/${parentId}`)) {
      return jsonResponse(200, {
        id: parentId,
        guild_id: guildId,
        type: ChannelType.GuildText,
        permission_overwrites: [],
      });
    }
    if (u.endsWith(`/guilds/${guildId}/roles`)) {
      return jsonResponse(200, [
        {
          id: guildId,
          permissions: allowView
            ? String(PermissionFlagsBits.ViewChannel)
            : "0",
        },
      ]);
    }
    if (u.endsWith(`/guilds/${guildId}`)) {
      return jsonResponse(200, { id: guildId, owner_id: "owner-1" });
    }
    return jsonResponse(404, {});
  };
}

function makeGameData(userId = "user-42") {
  return {
    name: "Test Game",
    players: [{ userId, name: "Player Forty-Two" }],
  };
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

function makeFakeDrawersDoc() {
  const elements = {
    "chat-widget": makeFakeElement("div"),
    "chat-toggle": makeFakeElement("button"),
    "chat-drawer": makeFakeElement("section"),
    "chat-close": makeFakeElement("button"),
    "chat-form": makeFakeElement("form"),
    "chat-input": makeFakeElement("textarea"),
    "chat-submit": makeFakeElement("button"),
    "chat-status": makeFakeElement("p"),
    "feedback-widget": makeFakeElement("div"),
    "feedback-toggle": makeFakeElement("button"),
    "feedback-drawer": makeFakeElement("section"),
    "feedback-close": makeFakeElement("button"),
    "feedback-form": makeFakeElement("form"),
    "feedback-input": makeFakeElement("textarea"),
    "feedback-submit": makeFakeElement("button"),
    "feedback-status": makeFakeElement("p"),
  };
  elements["chat-widget"].hidden = true;
  elements["chat-status"].hidden = true;
  elements["chat-submit"].textContent = CHAT_SUBMIT_LABEL;
  elements["chat-drawer"].setAttribute("aria-hidden", "true");
  elements["chat-drawer"].setAttribute("inert", "");
  elements["chat-toggle"].setAttribute("aria-expanded", "false");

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

describe("embedded chat API", () => {
  test("sends to game thread via existing bot-owned webhook on parent channel with restricted allowed_mentions", async () => {
    const webhookSends = [];
    const channelSends = [];
    let createCalls = 0;

    const reusableWebhook = {
      id: "wh-bot",
      name: GAMEBOT_WEBHOOK_NAME,
      token: "secret-wh-token",
      owner: { id: "bot-1" },
      applicationId: "bot-1",
      send: async (payload) => {
        webhookSends.push(payload);
      },
    };
    const foreignWebhook = {
      id: "wh-other",
      name: "Other Integration",
      token: "other-token",
      owner: { id: "someone-else" },
      applicationId: "other-app",
      send: async () => {
        throw new Error("should not use foreign webhook");
      },
    };

    const parentChannel = {
      id: "parent-1",
      guildId: "guild-1",
      guild: { members: { me: { id: "bot-1" } } },
      permissionsFor: () => ({
        has: (flag) => flag === PermissionFlagsBits.ManageWebhooks,
      }),
      fetchWebhooks: async () =>
        new Map([
          ["wh-other", foreignWebhook],
          ["wh-bot", reusableWebhook],
        ]),
      createWebhook: async () => {
        createCalls += 1;
        return reusableWebhook;
      },
    };

    const threadChannel = {
      id: "thread-1",
      guildId: "guild-1",
      parentId: "parent-1",
      parent: parentChannel,
      type: ChannelType.PublicThread,
      isThread: () => true,
      send: async (payload) => {
        channelSends.push(payload);
      },
    };

    const discordClient = {
      user: { id: "bot-1" },
      application: { id: "bot-1" },
      token: "bot-token",
      channels: {
        cache: new Map([
          ["thread-1", threadChannel],
          ["parent-1", parentChannel],
        ]),
      },
    };

    const app = createEmbeddedApp({
      clientId: "test-client",
      clientSecret: "test-secret",
      botToken: "bot-token",
      discordClient,
      getGameData: async () => makeGameData("user-42"),
      fetchImpl: makeDiscordGuardFetch(),
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-1",
          message: "  Hello @everyone, my turn!  ",
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, delivery: "webhook" });
      expect(createCalls).toBe(0);
      expect(channelSends).toHaveLength(0);
      expect(webhookSends).toEqual([
        {
          content: "Hello @everyone, my turn!",
          username: "Table Nick",
          avatarURL:
            "https://cdn.discordapp.com/guilds/guild-1/users/user-42/avatars/guildhash456.png?size=128",
          threadId: "thread-1",
          allowedMentions: { parse: [] },
        },
      ]);
    });
  });

  test("creates a bot webhook on parent channel when none exists and reuses it on the next message", async () => {
    const storedWebhooks = [];
    const webhookSends = [];
    let createCalls = 0;

    const parentChannel = {
      id: "parent-1",
      guildId: "guild-1",
      guild: { members: { me: { id: "bot-1" } } },
      permissionsFor: () => ({
        has: (flag) => flag === PermissionFlagsBits.ManageWebhooks,
      }),
      fetchWebhooks: async () => storedWebhooks,
      createWebhook: async (opts) => {
        createCalls += 1;
        const created = {
          id: `wh-${createCalls}`,
          name: opts.name,
          token: `tok-${createCalls}`,
          owner: { id: "bot-1" },
          applicationId: "bot-1",
          send: async (payload) => {
            webhookSends.push(payload);
          },
        };
        storedWebhooks.push(created);
        return created;
      },
    };

    const threadChannel = {
      id: "thread-1",
      guildId: "guild-1",
      parentId: "parent-1",
      parent: parentChannel,
      type: ChannelType.PublicThread,
      isThread: () => true,
      send: async () => {
        throw new Error("should not fall back");
      },
    };

    const app = createEmbeddedApp({
      clientId: "test-client",
      clientSecret: "test-secret",
      botToken: "bot-token",
      discordClient: {
        user: { id: "bot-1" },
        token: "bot-token",
        channels: { cache: new Map([["thread-1", threadChannel]]) },
      },
      getGameData: async () => makeGameData("user-42"),
      fetchImpl: makeDiscordGuardFetch({
        member: {
          user: { id: "user-42", username: "player42", global_name: "Player 42" },
          nick: null,
          avatar: null,
          roles: [],
        },
        user: {
          id: "user-42",
          username: "player42",
          global_name: "Player 42",
          avatar: "a_animatedhash",
        },
      }),
    });

    await withServer(app, async (baseUrl) => {
      for (const msg of ["First message", "Second message"]) {
        const res = await fetch(`${baseUrl}/.proxy/api/game/chat`, {
          method: "POST",
          headers: {
            Authorization: "Bearer valid-token",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            guildId: "guild-1",
            channelId: "thread-1",
            message: msg,
          }),
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true, delivery: "webhook" });
      }
      expect(createCalls).toBe(1);
      expect(webhookSends).toHaveLength(2);
      expect(webhookSends[0].avatarURL).toBe(
        "https://cdn.discordapp.com/avatars/user-42/a_animatedhash.png?size=128"
      );
      expect(webhookSends[1].content).toBe("Second message");
    });
  });

  test("falls back to channel.send prefixed with player name when bot lacks ManageWebhooks permission", async () => {
    const channelSends = [];
    let fetchWebhooksCalled = false;

    const parentChannel = {
      id: "parent-1",
      guildId: "guild-1",
      guild: { members: { me: { id: "bot-1" } } },
      permissionsFor: () => ({
        has: () => false,
      }),
      fetchWebhooks: async () => {
        fetchWebhooksCalled = true;
        return [];
      },
      createWebhook: async () => {
        throw new Error("should not create webhook without permission");
      },
    };

    const threadChannel = {
      id: "thread-1",
      guildId: "guild-1",
      parentId: "parent-1",
      parent: parentChannel,
      type: ChannelType.PublicThread,
      isThread: () => true,
      send: async (payload) => {
        channelSends.push(payload);
      },
    };

    const app = createEmbeddedApp({
      clientId: "test-client",
      clientSecret: "test-secret",
      botToken: "bot-token",
      discordClient: {
        user: { id: "bot-1" },
        token: "bot-token",
        channels: { cache: new Map([["thread-1", threadChannel]]) },
      },
      getGameData: async () => makeGameData("user-42"),
      fetchImpl: makeDiscordGuardFetch({
        member: {
          user: { id: "user-42", username: "player42" },
          nick: "Star*Player",
          roles: [],
        },
      }),
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-1",
          message: "GG <@12345>!",
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, delivery: "bot" });
      expect(fetchWebhooksCalled).toBe(false);
      expect(channelSends).toEqual([
        {
          content: "**Star\\*Player:** GG <@12345>!",
          allowedMentions: { parse: [] },
        },
      ]);
    });
  });

  test("falls back cleanly to channel.send when webhook execution throws", async () => {
    const channelSends = [];
    const logs = [];

    const parentChannel = {
      id: "parent-1",
      guildId: "guild-1",
      guild: { members: { me: { id: "bot-1" } } },
      permissionsFor: () => ({
        has: (flag) => flag === PermissionFlagsBits.ManageWebhooks,
      }),
      fetchWebhooks: async () => {
        throw new Error("Missing Permissions");
      },
      createWebhook: async () => {
        throw new Error("Missing Permissions");
      },
    };

    const threadChannel = {
      id: "thread-1",
      guildId: "guild-1",
      parentId: "parent-1",
      parent: parentChannel,
      type: ChannelType.PublicThread,
      isThread: () => true,
      send: async (payload) => {
        channelSends.push(payload);
      },
    };

    const app = createEmbeddedApp({
      clientId: "test-client",
      clientSecret: "test-secret",
      botToken: "bot-token",
      discordClient: {
        user: { id: "bot-1" },
        token: "bot-token",
        channels: { cache: new Map([["thread-1", threadChannel]]) },
      },
      getGameData: async () => makeGameData("user-42"),
      fetchImpl: makeDiscordGuardFetch(),
      logger: { log: (msg, level) => logs.push({ msg, level }) },
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-1",
          message: "Fallback still delivers",
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, delivery: "bot" });
      expect(channelSends).toEqual([
        {
          content: "**Table Nick:** Fallback still delivers",
          allowedMentions: { parse: [] },
        },
      ]);
      expect(logs.some((entry) => entry.level === "warn")).toBe(true);
    });
  });

  test("rejects unauthenticated, empty, too-long, non-game, and non-player requests", async () => {
    const app = createEmbeddedApp({
      clientId: "test-client",
      clientSecret: "test-secret",
      botToken: "bot-token",
      discordClient: {
        user: { id: "bot-1" },
        token: "bot-token",
        channels: { cache: new Map() },
      },
      getGameData: async (_g, _collection, channelId) =>
        channelId === "thread-other" ? makeGameData("other-user") : null,
      fetchImpl: makeDiscordGuardFetch({ channelId: "thread-other" }),
    });

    await withServer(app, async (baseUrl) => {
      const unauth = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-other",
          message: "hi",
        }),
      });
      expect(unauth.status).toBe(401);

      const empty = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-other",
          message: "   ",
        }),
      });
      expect(empty.status).toBe(400);
      expect((await empty.json()).error).toBe("empty_message");

      const tooLong = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-other",
          message: "a".repeat(CHAT_MESSAGE_MAX_LENGTH + 1),
        }),
      });
      expect(tooLong.status).toBe(400);
      expect((await tooLong.json()).error).toBe("message_too_long");

      const notPlayer = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-other",
          message: "sneaky message",
        }),
      });
      expect(notPlayer.status).toBe(403);
      expect((await notPlayer.json()).error).toBe("not_a_player");
    });
  });

  test("mock mode accepts valid chat messages and rejects unauthorized or no-game fixtures", async () => {
    const app = createEmbeddedApp({
      mock: true,
      env: { NODE_ENV: "development" },
    });

    await withServer(app, async (baseUrl) => {
      const ok = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${MOCK_ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: "Hello from mock table",
          fixture: "populated",
        }),
      });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ ok: true, delivery: "mock" });

      const badAuth = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer wrong",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ message: "Hello" }),
      });
      expect(badAuth.status).toBe(401);

      const noGame = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${MOCK_ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ message: "Hello", fixture: "no-game" }),
      });
      expect(noGame.status).toBe(404);
    });
  });

  test("resolves games through 3-arg discordClient.getGameDataV2 (production loader path)", async () => {
    const channelSends = [];
    const lookupCalls = [];
    const threadChannel = {
      id: "thread-live",
      guildId: "guild-1",
      parentId: "parent-1",
      parent: {
        id: "parent-1",
        guildId: "guild-1",
        permissionsFor: () => ({ has: () => false }),
      },
      type: ChannelType.PublicThread,
      isThread: () => true,
      send: async (payload) => {
        channelSends.push(payload);
      },
    };
    const missingChannel = {
      id: "thread-missing",
      guildId: "guild-1",
      parentId: "parent-1",
      type: ChannelType.PublicThread,
      isThread: () => true,
      send: async () => {},
    };

    const discordClient = {
      user: { id: "bot-1" },
      token: "bot-token",
      getGameDataV2: async (guildId, collection, channelId) => {
        lookupCalls.push({ guildId, collection, channelId });
        if (
          guildId === "guild-1" &&
          collection === GAME_COLLECTION &&
          channelId === "thread-live"
        ) {
          return makeGameData("user-42");
        }
        return null;
      },
      channels: {
        cache: new Map([
          ["thread-live", threadChannel],
          ["thread-missing", missingChannel],
        ]),
      },
    };

    const baseFetch = makeDiscordGuardFetch({ channelId: "thread-live" });
    const fetchImpl = async (url) => {
      if (String(url).endsWith("/channels/thread-missing")) {
        return jsonResponse(200, {
          id: "thread-missing",
          guild_id: "guild-1",
          parent_id: "parent-1",
          type: ChannelType.PublicThread,
        });
      }
      return baseFetch(url);
    };

    const app = createEmbeddedApp({
      clientId: "test-client",
      clientSecret: "test-secret",
      botToken: "bot-token",
      discordClient,
      fetchImpl,
    });

    await withServer(app, async (baseUrl) => {
      const okRes = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-live",
          message: "Using real 3-arg loader",
        }),
      });
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({ ok: true, delivery: "bot" });
      expect(channelSends).toHaveLength(1);

      const missingRes = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-missing",
          message: "No game here",
        }),
      });
      expect(missingRes.status).toBe(404);
      expect((await missingRes.json()).error).toBe("no_game");

      expect(lookupCalls).toEqual([
        {
          guildId: "guild-1",
          collection: GAME_COLLECTION,
          channelId: "thread-live",
        },
        {
          guildId: "guild-1",
          collection: GAME_COLLECTION,
          channelId: "thread-missing",
        },
      ]);
    });
  });

  test("uses static .png URLs for animated guild/user avatars and cachedMember fallback", async () => {
    expect(
      cdnAvatarUrl({
        userId: "user-42",
        guildId: "guild-1",
        memberAvatar: "a_guildanim",
        userAvatar: "a_useranim",
      })
    ).toBe(
      "https://cdn.discordapp.com/guilds/guild-1/users/user-42/avatars/a_guildanim.png?size=128"
    );
    expect(
      cdnAvatarUrl({
        userId: "user-42",
        guildId: "guild-1",
        memberAvatar: null,
        userAvatar: "a_useranim",
      })
    ).toBe(
      "https://cdn.discordapp.com/avatars/user-42/a_useranim.png?size=128"
    );

    const webhookSends = [];
    const displayAvatarCalls = [];
    const reusableWebhook = {
      id: "wh-bot",
      name: GAMEBOT_WEBHOOK_NAME,
      token: "secret-wh-token",
      owner: { id: "bot-1" },
      applicationId: "bot-1",
      send: async (payload) => {
        webhookSends.push(payload);
      },
    };
    const parentChannel = {
      id: "parent-1",
      guildId: "guild-1",
      guild: { members: { me: { id: "bot-1" } } },
      permissionsFor: () => ({
        has: (flag) => flag === PermissionFlagsBits.ManageWebhooks,
      }),
      fetchWebhooks: async () => [reusableWebhook],
      createWebhook: async () => reusableWebhook,
    };
    const threadChannel = {
      id: "thread-1",
      guildId: "guild-1",
      parentId: "parent-1",
      parent: parentChannel,
      type: ChannelType.PublicThread,
      isThread: () => true,
      send: async () => {
        throw new Error("should not fall back");
      },
    };
    const cachedMember = {
      displayName: "Animated Player",
      displayAvatarURL: (opts) => {
        displayAvatarCalls.push(opts);
        return "https://cdn.discordapp.com/avatars/user-42/a_cached.png?size=128";
      },
    };

    const app = createEmbeddedApp({
      clientId: "test-client",
      clientSecret: "test-secret",
      botToken: "bot-token",
      discordClient: {
        user: { id: "bot-1" },
        token: "bot-token",
        guilds: {
          cache: new Map([
            [
              "guild-1",
              {
                members: {
                  cache: new Map([["user-42", cachedMember]]),
                },
              },
            ],
          ]),
        },
        channels: { cache: new Map([["thread-1", threadChannel]]) },
      },
      getGameData: async () => makeGameData("user-42"),
      fetchImpl: makeDiscordGuardFetch({
        user: {
          id: "user-42",
          username: "player42",
          global_name: "Player 42",
          avatar: null,
        },
        member: {
          user: { id: "user-42", username: "player42", global_name: "Player 42" },
          nick: null,
          avatar: null,
          roles: [],
        },
      }),
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/game/chat`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          guildId: "guild-1",
          channelId: "thread-1",
          message: "Animated avatar fallback check",
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, delivery: "webhook" });
      expect(displayAvatarCalls).toEqual([
        { extension: "png", forceStatic: true, size: 128 },
      ]);
      expect(webhookSends[0].avatarURL).toBe(
        "https://cdn.discordapp.com/avatars/user-42/a_cached.png?size=128"
      );
    });
  });
});

describe("chat drawer client module", () => {
  test("chatRequestUrl resolves local and remote API hosts", () => {
    expect(chatRequestUrl("", "https:")).toBe("/api/game/chat");
    expect(chatRequestUrl("123.discordsays.com", "https:")).toBe(
      "/api/game/chat"
    );
    expect(chatRequestUrl("bot.example.com", "https:")).toBe(
      "https://bot.example.com/api/game/chat"
    );
  });

  test("validateChatInput and chatErrorMessage handle boundaries and codes", () => {
    expect(validateChatInput("   ")).toEqual({
      ok: false,
      error: CHAT_EMPTY_ERROR,
    });
    expect(validateChatInput("x".repeat(CHAT_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: CHAT_TOO_LONG_ERROR,
    });
    expect(validateChatInput("  Ready!  ")).toEqual({
      ok: true,
      text: "Ready!",
    });
    expect(validateChatMessage("  Ready!  ")).toEqual({
      ok: true,
      text: "Ready!",
    });
    expect(formatFallbackChatContent("A_B*C", "hi")).toBe("**A\\_B\\*C:** hi");
    expect(chatErrorMessage("unauthorized")).toBe(CHAT_UNAUTHORIZED_ERROR);
    expect(chatErrorMessage("no_game")).toBe(CHAT_NO_GAME_ERROR);
    expect(chatErrorMessage("unknown")).toBe(CHAT_FAILED_ERROR);
    expect(chatErrorMessage("unknown", "Custom server error")).toBe(
      "Custom server error"
    );
  });

  test("bindChatDrawer handles open/close, Escape, validation, submit, and error recovery", async () => {
    const { doc, elements } = makeFakeDrawersDoc();
    const submitted = [];
    let resolveSubmit;

    const controller = bindChatDrawer(doc, (text) => {
      submitted.push(text);
      return new Promise((resolve) => {
        resolveSubmit = resolve;
      });
    });

    controller.setVisible(true);
    expect(elements["chat-widget"].hidden).toBe(false);

    elements["chat-toggle"].dispatch("click");
    expect(controller.isOpen()).toBe(true);
    expect(elements["chat-drawer"].classList.contains("is-open")).toBe(true);
    expect(elements["chat-drawer"].hasAttribute("inert")).toBe(false);
    expect(elements["chat-input"].focused).toBe(true);

    // Empty submit shows validation error
    elements["chat-input"].value = "   ";
    elements["chat-form"].dispatch("submit");
    expect(submitted).toEqual([]);
    expect(elements["chat-status"].textContent).toBe(CHAT_EMPTY_ERROR);
    expect(elements["chat-status"].classList.contains("is-error")).toBe(true);

    // Valid submit disables controls while in flight, then clears on success
    elements["chat-input"].value = "  Passing to Alice  ";
    elements["chat-form"].dispatch("submit");
    expect(submitted).toEqual(["Passing to Alice"]);
    expect(elements["chat-submit"].disabled).toBe(true);
    expect(elements["chat-submit"].textContent).toBe(CHAT_SUBMITTING_LABEL);

    resolveSubmit({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(elements["chat-input"].value).toBe("");
    expect(elements["chat-submit"].disabled).toBe(false);
    expect(elements["chat-submit"].textContent).toBe(CHAT_SUBMIT_LABEL);
    expect(elements["chat-status"].textContent).toBe(CHAT_SUCCESS_MESSAGE);
    expect(elements["chat-status"].classList.contains("is-error")).toBe(false);

    // Failed submit preserves input text
    elements["chat-input"].value = "Keep this draft";
    elements["chat-input"].dispatch("keydown", { key: "Enter", ctrlKey: true });
    expect(submitted).toEqual(["Passing to Alice", "Keep this draft"]);
    resolveSubmit({ ok: false, message: "Channel unavailable" });
    await new Promise((r) => setTimeout(r, 0));
    expect(elements["chat-input"].value).toBe("Keep this draft");
    expect(elements["chat-status"].textContent).toBe("Channel unavailable");
    expect(elements["chat-status"].classList.contains("is-error")).toBe(true);

    // Escape closes drawer and restores focus to toggle
    doc.dispatch("keydown", { key: "Escape" });
    expect(controller.isOpen()).toBe(false);
    expect(elements["chat-drawer"].hasAttribute("inert")).toBe(true);
    expect(elements["chat-toggle"].focused).toBe(true);
  });

  test("reset clears draft and ignores stale in-flight completion across game switches", async () => {
    const { doc, elements } = makeFakeDrawersDoc();
    let resolveStale;

    const controller = bindChatDrawer(
      doc,
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        })
    );

    controller.setVisible(true);
    controller.setOpen(true);
    elements["chat-input"].value = "Message for Game A";
    elements["chat-form"].dispatch("submit");
    expect(elements["chat-submit"].disabled).toBe(true);

    // Simulate switching games while Game A's POST is still in flight
    controller.setVisible(false);
    controller.reset();
    expect(elements["chat-input"].value).toBe("");
    expect(elements["chat-submit"].disabled).toBe(false);
    expect(elements["chat-submit"].textContent).toBe(CHAT_SUBMIT_LABEL);
    expect(elements["chat-status"].hidden).toBe(true);

    // Game B opens and player starts typing a new draft
    controller.setVisible(true);
    controller.setOpen(true);
    elements["chat-input"].value = "Draft for Game B";

    // Stale Game A request finishes — must NOT clear Game B's draft or write status
    resolveStale({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(elements["chat-input"].value).toBe("Draft for Game B");
    expect(elements["chat-status"].hidden).toBe(true);
    expect(elements["chat-submit"].disabled).toBe(false);
  });

  test("only one bottom-right pull-out drawer can be open at a time", () => {
    const { doc, elements } = makeFakeDrawersDoc();
    let feedbackController;
    const chatController = bindChatDrawer(
      doc,
      async () => ({ ok: true }),
      { onOpen: () => feedbackController.setOpen(false) }
    );
    feedbackController = bindFeedbackDrawer(
      doc,
      async () => ({ ok: true }),
      { onOpen: () => chatController.setOpen(false) }
    );

    chatController.setVisible(true);
    feedbackController.setVisible(true);

    // Open chat drawer
    elements["chat-toggle"].dispatch("click");
    expect(chatController.isOpen()).toBe(true);
    expect(feedbackController.isOpen()).toBe(false);

    // Opening feedback drawer closes chat drawer
    elements["feedback-toggle"].dispatch("click");
    expect(feedbackController.isOpen()).toBe(true);
    expect(chatController.isOpen()).toBe(false);
    expect(elements["chat-drawer"].classList.contains("is-open")).toBe(false);
    expect(elements["chat-toggle"].getAttribute("aria-expanded")).toBe("false");

    // Opening chat drawer closes feedback drawer
    elements["chat-toggle"].dispatch("click");
    expect(chatController.isOpen()).toBe(true);
    expect(feedbackController.isOpen()).toBe(false);
    expect(elements["feedback-drawer"].classList.contains("is-open")).toBe(
      false
    );
    expect(elements["feedback-toggle"].getAttribute("aria-expanded")).toBe(
      "false"
    );
  });

  test("embedded-client/index.html renders chat drawer alongside feedback drawer inside the sidebar footer with pill labels", () => {
    const html = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "index.html"),
      "utf8"
    );
    const css = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "src", "style.css"),
      "utf8"
    );
    expect(html).toContain('id="drawer-dock"');
    expect(html).toContain('id="chat-widget"');
    expect(html).toContain('id="chat-toggle"');
    expect(html).toContain('id="chat-drawer"');
    expect(html).toContain('id="chat-input"');
    expect(html).toContain(">Send message to chat</button>");
    expect(html).toContain('id="feedback-widget"');
    expect(html).toContain('<span class="drawer-toggle-label">Chat</span>');
    expect(html).toContain('<span class="drawer-toggle-label">Feedback</span>');

    const sidePanelStart = html.indexOf('<aside id="side-panel">');
    const sidePanelEnd = html.indexOf("</aside>", sidePanelStart);
    const dockIndex = html.indexOf('id="drawer-dock"');
    expect(sidePanelStart).toBeGreaterThan(-1);
    expect(dockIndex).toBeGreaterThan(sidePanelStart);
    expect(dockIndex).toBeLessThan(sidePanelEnd);

    const dockRule = css.match(/\.drawer-dock\s*\{[^}]*\}/)?.[0] || "";
    expect(dockRule).not.toMatch(/position:\s*fixed/);
    expect(dockRule).toMatch(/margin-top:\s*auto/);
  });
});
