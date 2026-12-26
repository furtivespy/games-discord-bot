const {
  AttachmentBuilder,
  ComponentType,
  MessageFlags,
  PermissionsBitField,
  TextDisplayBuilder,
} = require('discord.js');
const DiscordV2 = require('./DiscordV2');
const Formatter = require('./GameFormatter');
const VisualLaunch = require('./visualLaunch');

const UNKNOWN_MESSAGE_CODE = 10008;
const MISSING_PERMISSIONS_CODE = 50013;
const PINNED_STATUS_HEADER = '📌 Live game status';
const PINNED_STATUS_VERSION_LEGACY = 1;
const PINNED_STATUS_VERSION_V2 = 2;
const MANUAL_PIN_COMMAND_NOTICE = "\n\n⚠️ I can't pin messages in this channel. Please pin the live status message manually.";
const PINNED_STATUS_MODES = Object.freeze({
  OFF: 'off',
  ON: 'on',
  FULL: 'full',
});
const loggedMissingPinPermission = new Set();

function withOptionalChannelLock(withChannelLock, fn) {
  if (typeof withChannelLock === "function") {
    return withChannelLock(fn);
  }
  return fn();
}

function shouldSkipPin(options = {}) {
  return typeof options.skipPin === "function"
    ? options.skipPin()
    : Boolean(options.skipPin);
}

class GameStatusHelper {

  static isValidPinnedStatusMode(mode) {
    return mode === PINNED_STATUS_MODES.OFF
      || mode === PINNED_STATUS_MODES.ON
      || mode === PINNED_STATUS_MODES.FULL;
  }

  // Prefer pinnedStatusMode. Fall back to the legacy boolean without deleting it.
  // Already-migrated mode values win even if they disagree with the old flag.
  static resolvePinnedStatusMode(gameData) {
    if (this.isValidPinnedStatusMode(gameData?.pinnedStatusMode)) {
      return gameData.pinnedStatusMode;
    }
    return gameData?.pinnedStatusEnabled === true ? PINNED_STATUS_MODES.ON : PINNED_STATUS_MODES.OFF;
  }

  // Read-time defaults only: fill missing fields, never overwrite an existing mode.
  static applyPinnedStatusModeDefaults(gameData) {
    if (!gameData || typeof gameData !== 'object') {
      return gameData;
    }
    if (gameData.pinnedStatusMode === undefined) {
      gameData.pinnedStatusMode = gameData.pinnedStatusEnabled === true
        ? PINNED_STATUS_MODES.ON
        : PINNED_STATUS_MODES.OFF;
    }
    if (gameData.pinnedStatusEnabled === undefined) {
      gameData.pinnedStatusEnabled = gameData.pinnedStatusMode === PINNED_STATUS_MODES.ON
        || gameData.pinnedStatusMode === PINNED_STATUS_MODES.FULL;
    }
    return gameData;
  }

  static setPinnedStatusMode(gameData, mode) {
    const nextMode = this.isValidPinnedStatusMode(mode) ? mode : PINNED_STATUS_MODES.OFF;
    gameData.pinnedStatusMode = nextMode;
    // Mirror the legacy boolean (pin active for on/full). Do not delete the old field.
    gameData.pinnedStatusEnabled = nextMode === PINNED_STATUS_MODES.ON
      || nextMode === PINNED_STATUS_MODES.FULL;
    return nextMode;
  }

  static isPinnedStatusEnabled(gameData) {
    const mode = this.resolvePinnedStatusMode(gameData);
    return mode === PINNED_STATUS_MODES.ON || mode === PINNED_STATUS_MODES.FULL;
  }

  // In `full` mode, skip the chat table/image unless the caller is an explicit
  // status command (/game status, /game newgame, and similar setup dumps).
  static shouldPostChatFullStatus(gameData, options = {}) {
    if (this.resolvePinnedStatusMode(gameData) !== PINNED_STATUS_MODES.FULL) {
      return true;
    }
    return options.explicitStatus === true;
  }

  // Command-owned chat payload only: never include the status table/image
  // that createGameStatusReply attaches. Card embeds/files live on
  // additionalEmbeds / additionalFiles and must survive `full` mode.
  static buildCommandNaturalReply(options = {}, { fallbackContent = null } = {}) {
    const payload = {};
    if (typeof options.content === 'string' && options.content.length > 0) {
      payload.content = options.content;
    } else if (typeof fallbackContent === 'string') {
      payload.content = fallbackContent;
    }
    if (options.additionalEmbeds?.length) {
      payload.embeds = options.additionalEmbeds;
    }
    if (options.additionalFiles?.length) {
      payload.files = options.additionalFiles;
    }
    return payload;
  }

  static commandNaturalReplyHasBody(payload) {
    return Boolean(
      (typeof payload.content === 'string' && payload.content.length > 0)
      || payload.embeds?.length
      || payload.files?.length
    );
  }

  static async resolveInteractionWithoutFullStatus(interaction, options = {}) {
    if (!interaction || interaction.replied) {
      return;
    }
    // Keep command media (card embeds/files). Content-only editReply would
    // wipe a prior bespoke reply and drop additionalEmbeds from this payload.
    const payload = this.buildCommandNaturalReply(options, { fallbackContent: '\u200b' });
    if (interaction.deferred) {
      await interaction.editReply(payload);
      return;
    }
    await interaction.reply(payload);
  }

  static async postCommandNaturalReplyToChannel(channel, options = {}) {
    if (!channel) {
      return;
    }
    const payload = this.buildCommandNaturalReply(options);
    if (!this.commandNaturalReplyHasBody(payload)) {
      return;
    }
    await channel.send(payload);
  }

  static buildPinnedStatusContent() {
    const nowUnix = Math.floor(Date.now() / 1000);
    return `${PINNED_STATUS_HEADER}\n*Last updated: <t:${nowUnix}:R>*`;
  }

  static buildManualPinCommandNotice(channel, client, gameData) {
    if (!this.isPinnedStatusEnabled(gameData) || gameData.pinnedStatusPinned === true) {
      return '';
    }
    if (!this.canPinMessages(channel, client) || gameData.pinnedStatusPinned === false) {
      return MANUAL_PIN_COMMAND_NOTICE;
    }
    return '';
  }

  static cloneReplyFiles(files) {
    if (!files?.length) {
      return [];
    }

    return files.map((file) => {
      if (file instanceof AttachmentBuilder) {
        const data = file.attachment;
        const clonedData = Buffer.isBuffer(data) ? Buffer.from(data) : data;
        return new AttachmentBuilder(clonedData, { name: file.name, description: file.description });
      }
      return file;
    });
  }

  static async buildStatusComponents(channel, client) {
    try {
      return await VisualLaunch.buildStatusComponents(channel, client);
    } catch (error) {
      console.error("Could not build Open Table button for game status.", error);
      return [];
    }
  }

  static hasActionRowComponent(components) {
    let found = false;
    DiscordV2.walkV2Components(components, (comp) => {
      if (comp.type === ComponentType.ActionRow) {
        found = true;
      }
    });
    return found;
  }

  static attachStatusComponents(reply, components) {
    if (!reply || !components?.length) {
      return reply;
    }
    if (DiscordV2.hasComponentsV2Flag(reply)) {
      if (this.hasActionRowComponent(reply.components)) {
        return reply;
      }
      return {
        ...reply,
        components: [...(reply.components || []), ...components],
      };
    }
    return {
      ...reply,
      components: [...(reply.components || []), ...components],
    };
  }

  static buildPinSnapshot(snapshotReply) {
    if (!snapshotReply || DiscordV2.hasComponentsV2Flag(snapshotReply)) {
      return null;
    }

    const snapshot = {
      embeds: snapshotReply.embeds || [],
      files: this.cloneReplyFiles(snapshotReply.files || []),
    };
    if (snapshotReply.components?.length) {
      snapshot.components = snapshotReply.components;
    }
    return snapshot;
  }

  static extractPreservedV2CleanupText(previousMessage) {
    const first = Array.isArray(previousMessage?.components)
      ? DiscordV2.toPlainComponent(previousMessage.components[0])
      : null;
    if (
      first &&
      first.type === ComponentType.TextDisplay &&
      typeof first.content === 'string' &&
      first.content.trim().length > 0
    ) {
      return first.content;
    }
    return '📊';
  }

  static isUnknownMessageError(error) {
    const code = error?.code ?? error?.rawError?.code;
    return Number(code) === UNKNOWN_MESSAGE_CODE;
  }

  static isMissingPinPermissionError(error) {
    const code = error?.code ?? error?.rawError?.code;
    return Number(code) === MISSING_PERMISSIONS_CODE;
  }

  static async fetchPinnedMessage(channel, messageId) {
    // Force the API so a human unpin is visible; cached Message.pinned can stay true.
    return channel.messages.fetch({ message: messageId, force: true });
  }

  static async cleanUpPreviousMessage(channel, gameData) {
    const now = Date.now();
    const fiveMinutes = 5 * 60 * 1000;

    if (gameData.lastStatusMessageId && gameData.pinnedStatusMessageId &&
        gameData.lastStatusMessageId === gameData.pinnedStatusMessageId) {
      return;
    }

    if (gameData.lastStatusMessageId && gameData.lastStatusMessageTimestamp && (now - gameData.lastStatusMessageTimestamp < fiveMinutes)) {
      try {
        const previousMessage = await channel.messages.fetch(gameData.lastStatusMessageId);
        if (previousMessage) {
          if (DiscordV2.hasComponentsV2Flag(previousMessage)) {
            const preservedText = this.extractPreservedV2CleanupText(previousMessage);
            await previousMessage.edit({
              components: [new TextDisplayBuilder().setContent(preservedText)],
              attachments: [],
              files: [],
              flags: MessageFlags.IsComponentsV2,
            });
          } else {
            await previousMessage.edit({
              content: previousMessage.content, // Preserve the original content
              attachments: [],
              embeds: [],
              components: [],
            });
          }
        }
      } catch (error) {
        console.error("Could not clean up previous status message. It may have been deleted.", error);
      }
    }
  }

  static async sendGameStatus(interaction, client, gameData, options = {}) {
    const postChat = this.shouldPostChatFullStatus(gameData, options);

    if (postChat) {
      await this.cleanUpPreviousMessage(interaction.channel, gameData);
    }

    const statusComponents = await this.buildStatusComponents(interaction.channel, client);
    let fullReply = null;
    if (postChat) {
      const statusReply = await this.buildStatusReplyOptions(
        gameData,
        interaction.guild,
        client.user.id,
        { ...options, statusComponents }
      );
      fullReply = this.attachStatusComponents(statusReply, statusComponents);
    }

    if (postChat) {
      let sentMessage;
      if (interaction.deferred || interaction.replied) {
          sentMessage = await interaction.editReply(fullReply);
      } else {
          const response = await interaction.reply({
              ...fullReply,
              withResponse: true,
          });
          sentMessage = response?.resource?.message ?? response;
      }

      const statusUpdateResult = sentMessage ? {
          lastStatusMessageId: sentMessage.id,
          lastStatusMessageTimestamp: Date.now()
      } : null;
      
      await this.persistStatusUpdate(client, interaction, gameData, statusUpdateResult, options);
    } else {
      // Keep the command's natural reply (content + additionalEmbeds/files)
      // and skip the table/image. Do not record this as lastStatusMessageId
      // or a later cleanup would strip the command's card media.
      await this.resolveInteractionWithoutFullStatus(interaction, options);
    }

    await this.safeUpsertPinnedStatus(
      interaction.channel,
      client,
      interaction,
      gameData,
      this.buildPinSnapshot(fullReply),
      { ...options, statusComponents }
    );
  }

  static async sendPublicStatusUpdate(interaction, client, gameData, options = {}) {
    const channel = interaction.channel;
    const postChat = this.shouldPostChatFullStatus(gameData, options);
    const statusComponents = await this.buildStatusComponents(channel, client);
    let fullReply = null;
    if (postChat) {
      const statusReply = await this.buildStatusReplyOptions(
        gameData,
        channel.guild,
        client.user.id,
        { ...options, statusComponents }
      );
      fullReply = this.attachStatusComponents(statusReply, statusComponents);
    }

    if (postChat) {
      await this.cleanUpPreviousMessage(channel, gameData);

      // Callers can opt in via options.resolveDeferredReply when the original
      // interaction (deferred publicly) hasn't been resolved by any other means -
      // otherwise it would be left stuck on "thinking..." while this status update
      // is posted as a separate channel message. Callers that already resolve the
      // interaction themselves (e.g. an ephemeral defer + separate editReply/followUp)
      // are unaffected, since this defaults to off and keeps sending a new channel message.
      let sentMessage;
      if (options.resolveDeferredReply && (interaction.deferred || interaction.replied)) {
          sentMessage = await interaction.editReply(fullReply);
      } else {
          sentMessage = await channel.send(fullReply);
      }

      const statusUpdateResult = {
          lastStatusMessageId: sentMessage.id,
          lastStatusMessageTimestamp: Date.now()
      };
      await this.persistStatusUpdate(client, interaction, gameData, statusUpdateResult, options);
    } else if (options.resolveDeferredReply) {
      await this.resolveInteractionWithoutFullStatus(interaction, options);
    } else {
      // Same channel.send path as the full-status update, minus the table/image.
      await this.postCommandNaturalReplyToChannel(channel, options);
    }

    if (!shouldSkipPin(options)) {
      await this.safeUpsertPinnedStatus(
        channel,
        client,
        interaction,
        gameData,
        this.buildPinSnapshot(fullReply),
        { ...options, statusComponents }
      );
    }
  }

  // Single choke point for building the full game status reply (table image,
  // embeds, etc). Rendering can fail (e.g. a bad card image URL, canvas error),
  // so this degrades to a text-only reply rather than letting the failure
  // propagate and leave the interaction with no response at all.
  static async buildStatusReplyOptions(gameData, guild, clientUserId, options = {}) {
    const useLegacy = options.legacy === true;
    try {
      if (useLegacy) {
        return await Formatter.createGameStatusReply(gameData, guild, clientUserId, options);
      }
      return await Formatter.createGameStatusReplyV2(gameData, guild, clientUserId, options);
    } catch (error) {
      console.error('Failed to render game status; falling back to a text-only status update.', error);
      const fallbackText = options.content && options.content.trim() !== '📊'
        ? `${options.content}\n\n⚠️ Could not render the full game status due to an error.`
        : '⚠️ Could not render the full game status due to an error.';
      if (useLegacy) {
        return {
          embeds: [],
          files: [],
          content: options.content
            ? `${options.content}\n\n⚠️ Could not render the full game status due to an error.`
            : '⚠️ Could not render the full game status due to an error.',
        };
      }
      return {
        components: [new TextDisplayBuilder().setContent(fallbackText)],
        files: [],
        flags: MessageFlags.IsComponentsV2,
      };
    }
  }

  static async persistStatusUpdate(client, interaction, gameData, publicUpdateResult, options = {}) {
    if (!publicUpdateResult) {
      return;
    }

    gameData.lastStatusMessageId = publicUpdateResult.lastStatusMessageId;
    gameData.lastStatusMessageTimestamp = publicUpdateResult.lastStatusMessageTimestamp;

    // Chat-status metadata only — merge into the latest saved document so a
    // later persist cannot clobber a newer command write (same idea as
    // persistPinFields). Abort when the latest doc is gone or deleted so a
    // queued visual post cannot resurrect isdeleted. Swallow persist errors
    // so they cannot leave a deferred slash reply unresolved after the chat
    // message already posted. options.withChannelLock serializes this
    // get-then-set with visual load/save without holding that lock through
    // Discord send/pin REST. Visual Deal/Draw posts are themselves serialized
    // on the per-channel post queue, so lastStatusMessageId is last-writer
    // among completed sends, not a timestamp race.
    try {
      await withOptionalChannelLock(options.withChannelLock, async () => {
        const guildId = interaction.guildId;
        const channelId = interaction.channelId;
        const fresh = await client.getGameDataV2(guildId, "game", channelId);
        if (!fresh || fresh.isdeleted) {
          return;
        }
        fresh.lastStatusMessageId = gameData.lastStatusMessageId;
        fresh.lastStatusMessageTimestamp = gameData.lastStatusMessageTimestamp;
        await client.setGameDataV2(guildId, "game", channelId, fresh, {
          skipPinnedRefresh: true,
        });
      });
    } catch (error) {
      console.error("Failed to persist chat status metadata.", error);
    }
  }

  static async persistPinFields(client, interaction, gameData, options = {}) {
    await withOptionalChannelLock(options.withChannelLock, async () => {
      const guildId = interaction.guildId;
      const channelId = interaction.channelId;
      const fresh = await client.getGameDataV2(guildId, "game", channelId);
      if (!fresh || fresh.isdeleted) {
        return;
      }

      fresh.pinnedStatusMessageId = gameData.pinnedStatusMessageId;
      fresh.pinnedStatusChannelId = gameData.pinnedStatusChannelId;
      fresh.pinnedStatusPinned = gameData.pinnedStatusPinned;
      if (gameData.pinnedStatusVersion !== undefined) {
        fresh.pinnedStatusVersion = gameData.pinnedStatusVersion;
      }
      await client.setGameDataV2(guildId, "game", channelId, fresh, { skipPinnedRefresh: true });
    });
  }

  // After a successful channel-game persist, keep the live pin in sync when
  // pinned mode is on/full. Does not post a new chat status table.
  // Callers that only write pin/chat metadata (persistPinFields,
  // persistStatusUpdate) pass options.skipPinnedRefresh to avoid recursion.
  static async refreshPinnedStatusAfterGameSave(client, context, gameData, options = {}) {
    if (options.skipPinnedRefresh) {
      return;
    }
    if (!gameData || typeof gameData !== "object" || gameData.isdeleted) {
      return;
    }
    if (!this.isPinnedStatusEnabled(gameData)) {
      return;
    }

    const channel = await this.resolveChannelForPinnedRefresh(client, context);
    if (!channel) {
      return;
    }

    const interaction = context?.interaction || {
      guildId: context?.guildId,
      channelId: context?.channelId || channel.id,
    };

    await this.safeUpsertPinnedStatus(channel, client, interaction, gameData, null, options);
  }

  static async resolveChannelForPinnedRefresh(client, context) {
    if (context?.channel) {
      return context.channel;
    }

    const channelId = context?.channelId;
    if (!channelId || !client) {
      return null;
    }

    try {
      const cached = client.channels?.cache?.get(channelId);
      if (cached) {
        return cached;
      }
      if (typeof client.channels?.fetch === "function") {
        return await client.channels.fetch(channelId);
      }
    } catch (error) {
      console.error("Could not resolve channel for pinned status refresh after save.", error);
    }
    return null;
  }

  static async safeUpsertPinnedStatus(channel, client, interaction, gameData, snapshotReply, options = {}) {
    try {
      await this.upsertPinnedStatus(channel, client, interaction, gameData, snapshotReply, options);
    } catch (error) {
      console.error("Pinned status update failed.", error);
    }
  }

  static async latestGameForPin(client, interaction, gameData, options = {}) {
    if (!client || typeof client.getGameDataV2 !== "function") {
      return gameData;
    }
    const guildId = interaction?.guildId;
    const channelId = interaction?.channelId;
    if (!guildId || !channelId) {
      return gameData;
    }
    try {
      const load = () => client.getGameDataV2(guildId, "game", channelId);
      const fresh = await withOptionalChannelLock(options.withChannelLock, load);
      if (fresh?.isdeleted) {
        return null;
      }
      if (fresh) {
        return fresh;
      }
    } catch (error) {
      console.error("Could not load latest game for pinned status.", error);
    }
    return gameData;
  }

  static async discardSupersededPinnedMessage(message) {
    if (!message) {
      return;
    }
    try {
      if (message.pinned && typeof message.unpin === "function") {
        await message.unpin();
      }
    } catch (error) {
      console.error("Could not unpin superseded live status message.", error);
    }
    try {
      if (typeof message.delete === "function") {
        await message.delete();
      }
    } catch (error) {
      console.error("Could not delete superseded live status message.", error);
    }
  }

  static async _buildV2PinPayload(pinSource, channel, client, statusComponents) {
    const statusReply = await this.buildStatusReplyOptions(
      pinSource,
      channel.guild,
      client.user.id,
      { isPinned: true, statusComponents }
    );
    const fullReply = this.attachStatusComponents(statusReply, statusComponents);
    return {
      components: fullReply.components || [],
      files: fullReply.files || [],
      flags: MessageFlags.IsComponentsV2,
    };
  }

  static async _buildLegacyPinPayload(pinSource, channel, client, statusComponents, snapshotReply, rebuildFromLatest) {
    let snapshot = !rebuildFromLatest && snapshotReply && !DiscordV2.hasComponentsV2Flag(snapshotReply)
      ? snapshotReply
      : null;
    if (!snapshot) {
      const statusReply = await this.buildStatusReplyOptions(
        pinSource,
        channel.guild,
        client.user.id,
        { legacy: true }
      );
      snapshot = this.attachStatusComponents(statusReply, statusComponents);
    }
    return {
      content: this.buildPinnedStatusContent(),
      embeds: snapshot.embeds || [],
      files: snapshot.files || [],
      components: snapshot.components || [],
    };
  }

  static async upsertPinnedStatus(channel, client, interaction, gameData, snapshotReply = null, options = {}) {
    if (!this.isPinnedStatusEnabled(gameData)) {
      return;
    }
    if (!channel) {
      return;
    }

    const latest = await this.latestGameForPin(client, interaction, gameData, options);
    if (!latest || latest.isdeleted) {
      return;
    }
    if (latest.pinnedStatusMessageId) {
      gameData.pinnedStatusMessageId = latest.pinnedStatusMessageId;
      gameData.pinnedStatusChannelId = latest.pinnedStatusChannelId;
      gameData.pinnedStatusPinned = latest.pinnedStatusPinned;
      if (latest.pinnedStatusVersion !== undefined) {
        gameData.pinnedStatusVersion = latest.pinnedStatusVersion;
      }
    }

    const rebuildFromLatest = options.pinFromLatest === true;
    const pinSource = rebuildFromLatest ? latest : gameData;
    const statusComponents = Array.isArray(options.statusComponents)
      ? options.statusComponents
      : await this.buildStatusComponents(channel, client);

    const channelMismatch = gameData.pinnedStatusChannelId && gameData.pinnedStatusChannelId !== channel.id;

    if (gameData.pinnedStatusMessageId && !channelMismatch) {
      try {
        const existing = await this.fetchPinnedMessage(channel, gameData.pinnedStatusMessageId);
        if (existing) {
          const pinnedBefore = gameData.pinnedStatusPinned;
          const versionBefore = gameData.pinnedStatusVersion;
          const existingIsV2 = DiscordV2.hasComponentsV2Flag(existing);

          if (existingIsV2) {
            const v2PinPayload = await this._buildV2PinPayload(
              pinSource,
              channel,
              client,
              statusComponents
            );
            await existing.edit({
              ...v2PinPayload,
              attachments: [],
            });
            gameData.pinnedStatusVersion = PINNED_STATUS_VERSION_V2;
          } else {
            const legacyPinPayload = await this._buildLegacyPinPayload(
              pinSource,
              channel,
              client,
              statusComponents,
              snapshotReply,
              rebuildFromLatest
            );
            await existing.edit({
              ...legacyPinPayload,
              attachments: [],
            });
          }

          await this.ensurePinned(existing, channel, client, gameData, { isNew: false });
          // Pin ids are already stored. Rewriting the whole game doc here can
          // clobber a newer chat status persist from a concurrent command.
          if (
            gameData.pinnedStatusPinned !== pinnedBefore ||
            gameData.pinnedStatusVersion !== versionBefore
          ) {
            await this.persistPinFields(client, interaction, gameData, options);
          }
          return;
        }
      } catch (error) {
        if (!this.isUnknownMessageError(error)) {
          console.error("Failed to edit pinned status message.", error);
          return;
        }
        // Unknown message: recreate below.
      }
    }

    const v2PinPayload = await this._buildV2PinPayload(
      pinSource,
      channel,
      client,
      statusComponents
    );
    const sent = await channel.send(v2PinPayload);
    gameData.pinnedStatusMessageId = sent.id;
    gameData.pinnedStatusChannelId = channel.id;
    gameData.pinnedStatusVersion = PINNED_STATUS_VERSION_V2;
    await this.ensurePinned(sent, channel, client, gameData, { isNew: true });
    try {
      await this.persistPinFields(client, interaction, gameData, options);
    } catch (error) {
      await this.discardSupersededPinnedMessage(sent);
      throw error;
    }
    const officialId = await this.readPinnedStatusMessageId(client, interaction, options);
    if (officialId !== sent.id) {
      await this.discardSupersededPinnedMessage(sent);
    }
  }

  static async readPinnedStatusMessageId(client, interaction, options = {}) {
    if (typeof client?.getGameDataV2 !== "function") {
      return null;
    }
    const guildId = interaction?.guildId;
    const channelId = interaction?.channelId;
    if (!guildId || !channelId) {
      return null;
    }
    try {
      const fresh = await withOptionalChannelLock(options.withChannelLock, () =>
        client.getGameDataV2(guildId, "game", channelId)
      );
      return fresh?.pinnedStatusMessageId || null;
    } catch (error) {
      console.error("Could not read pinned status id after create.", error);
      return null;
    }
  }

  static canPinMessages(channel, client) {
    try {
      const perms = channel.permissionsFor?.(client.user);
      if (!perms) {
        return false;
      }
      return Boolean(
        perms.has(PermissionsBitField.Flags.PinMessages) ||
          perms.has(PermissionsBitField.Flags.ManageMessages)
      );
    } catch (error) {
      console.error("Could not check Pin Messages permission for pinned status.", error);
      return false;
    }
  }

  static async ensurePinned(message, channel, client, gameData, { isNew = false } = {}) {
    if (message.pinned) {
      gameData.pinnedStatusPinned = true;
      return;
    }

    if (!this.canPinMessages(channel, client)) {
      this.logMissingPinPermission(channel);
      gameData.pinnedStatusPinned = false;
      return;
    }

    // Do not retry pin() forever after a previous failure (e.g. pin cap),
    // but do re-pin when we previously succeeded and someone later unpinned it.
    if (!isNew && gameData.pinnedStatusPinned === false) {
      return;
    }

    try {
      await message.pin();
      gameData.pinnedStatusPinned = true;
    } catch (error) {
      if (this.isMissingPinPermissionError(error)) {
        this.logMissingPinPermission(channel);
      } else {
        console.error("Failed to pin live game status message.", error);
      }
      gameData.pinnedStatusPinned = false;
    }
  }

  static logMissingPinPermission(channel) {
    const key = channel.id || 'unknown';
    if (loggedMissingPinPermission.has(key)) {
      return;
    }
    loggedMissingPinPermission.add(key);
    console.warn(`Cannot pin live game status in channel ${key}: missing Pin Messages permission.`);
  }

  static async clearPinnedStatus(channel, client, gameData, { ended = false } = {}) {
    const messageId = gameData.pinnedStatusMessageId;
    if (messageId && channel) {
      try {
        const message = await this.fetchPinnedMessage(channel, messageId);
        const endedContent = ended
          ? `${PINNED_STATUS_HEADER} — this game has ended.`
          : `${PINNED_STATUS_HEADER} is off for this game.`;
        try {
          if (DiscordV2.hasComponentsV2Flag(message)) {
            await message.edit({
              components: [new TextDisplayBuilder().setContent(endedContent)],
              files: [],
              attachments: [],
              flags: MessageFlags.IsComponentsV2,
            });
          } else {
            await message.edit({
              content: endedContent,
              embeds: [],
              files: [],
              attachments: [],
              components: [],
            });
          }
        } catch (error) {
          console.error("Could not edit pinned status message while clearing it.", error);
        }
        if (message.pinned) {
          try {
            await message.unpin();
          } catch (error) {
            console.error("Could not unpin status message while clearing it.", error);
          }
        }
      } catch (error) {
        if (!this.isUnknownMessageError(error)) {
          console.error("Could not fetch pinned status message while clearing it.", error);
        }
      }
    }

    gameData.pinnedStatusMessageId = null;
    gameData.pinnedStatusChannelId = null;
    gameData.pinnedStatusPinned = false;
    gameData.pinnedStatusVersion = null;
  }
}

GameStatusHelper.PINNED_STATUS_HEADER = PINNED_STATUS_HEADER;
GameStatusHelper.PINNED_STATUS_VERSION_LEGACY = PINNED_STATUS_VERSION_LEGACY;
GameStatusHelper.PINNED_STATUS_VERSION_V2 = PINNED_STATUS_VERSION_V2;
GameStatusHelper.MANUAL_PIN_COMMAND_NOTICE = MANUAL_PIN_COMMAND_NOTICE;
GameStatusHelper.PINNED_STATUS_MODES = PINNED_STATUS_MODES;

module.exports = GameStatusHelper;
