"use strict";

const SlashCommand = require("../../base/SlashCommand.js");
const {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} = require("discord.js");
const GameHelper = require("../../modules/GlobalGameHelper");
const { withGameDocumentLock } = require("../../modules/gameDocumentLock");
const DicePools = require("../../modules/gameLogic/dicePools");

const PRESET_CHOICES = Object.values(DicePools.POOL_PRESETS).map((preset) => ({
  name: `${preset.name} — ${preset.description}`,
  value: preset.key,
}));

function addPoolOption(subcommand, description = "Dice pool name (optional if only one exists)") {
  return subcommand.addStringOption((option) =>
    option
      .setName("pool")
      .setDescription(description)
      .setRequired(false)
      .setAutocomplete(true)
  );
}

class DicePool extends SlashCommand {
  constructor(client) {
    super(client, {
      name: "dicepool",
      description: "Stateful dice pools for keep/reroll and roll-and-write games",
      usage: "dicepool",
      enabled: true,
      permLevel: "User",
    });

    this.data = new SlashCommandBuilder()
      .setName(this.help.name)
      .setDescription(this.help.description)
      .addSubcommand((sub) =>
        sub
          .setName("create")
          .setDescription("Create a dice pool from a preset or custom spec")
          .addStringOption((opt) =>
            opt
              .setName("preset")
              .setDescription("Built-in game preset")
              .setRequired(false)
              .addChoices(...PRESET_CHOICES)
          )
          .addStringOption((opt) =>
            opt
              .setName("spec")
              .setDescription("Custom dice spec (e.g. 5d6, 2 white:d6, red:d6, 4x RailroadDie)")
              .setRequired(false)
          )
          .addStringOption((opt) =>
            opt
              .setName("name")
              .setDescription("Optional name for this pool")
              .setRequired(false)
          )
          .addBooleanOption((opt) =>
            opt
              .setName("platter")
              .setDescription("Enable the shared platter zone")
              .setRequired(false)
          )
      )
      .addSubcommand((sub) =>
        addPoolOption(
          sub.setName("delete").setDescription("Delete a dice pool"),
          "Dice pool to delete"
        )
      )
      .addSubcommand((sub) =>
        sub.setName("list").setDescription("List active dice pools in this game")
      )
      .addSubcommand((sub) =>
        addPoolOption(
          sub.setName("roll").setDescription("Roll all active dice in a pool")
        )
      )
      .addSubcommand((sub) =>
        addPoolOption(
          sub
            .setName("keep")
            .setDescription("Move dice to Kept (skipped on reroll)")
            .addStringOption((opt) =>
              opt
                .setName("dice")
                .setDescription('Dice indices or labels (e.g. "1,3,5" or "yellow, blue")')
                .setRequired(true)
            )
        )
      )
      .addSubcommand((sub) =>
        addPoolOption(
          sub
            .setName("unkeep")
            .setDescription("Move dice back to Active")
            .addStringOption((opt) =>
              opt
                .setName("dice")
                .setDescription('Dice indices or labels (e.g. "1" or "yellow")')
                .setRequired(true)
            )
        )
      )
      .addSubcommand((sub) =>
        addPoolOption(
          sub
            .setName("platter")
            .setDescription("Move dice to the Platter zone")
            .addStringOption((opt) =>
              opt
                .setName("dice")
                .setDescription('Dice indices or labels (e.g. "2,4" or "blue")')
                .setRequired(true)
            )
        )
      )
      .addSubcommand((sub) =>
        addPoolOption(
          sub
            .setName("reset")
            .setDescription("Move all dice back to Active and reset roll count")
        )
      )
      .addSubcommand((sub) =>
        addPoolOption(
          sub
            .setName("status")
            .setDescription("Post the interactive dice tray for a pool")
        )
      );
  }

  async execute(interaction) {
    try {
      if (
        typeof interaction.isAutocomplete === "function" &&
        interaction.isAutocomplete()
      ) {
        await this.autocomplete(interaction);
        return;
      }

      const subcommand = interaction.options.getSubcommand();
      switch (subcommand) {
        case "create":
          await this.handleCreate(interaction);
          break;
        case "delete":
          await this.handleDelete(interaction);
          break;
        case "list":
          await this.handleList(interaction);
          break;
        case "roll":
          await this.handleRoll(interaction);
          break;
        case "keep":
          await this.handleMove(interaction, "kept");
          break;
        case "unkeep":
          await this.handleMove(interaction, "active");
          break;
        case "platter":
          await this.handleMove(interaction, "platter");
          break;
        case "reset":
          await this.handleReset(interaction);
          break;
        case "status":
          await this.handleStatus(interaction);
          break;
      }
    } catch (e) {
      this.client.logger.log(e, "error");
      const isAuto =
        typeof interaction.isAutocomplete === "function" &&
        interaction.isAutocomplete();
      if (!isAuto) {
        const replyOpts = {
          content: `An error occurred: ${e.message}`,
          flags: MessageFlags.Ephemeral,
        };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(replyOpts);
        } else {
          await interaction.reply(replyOpts);
        }
      }
    }
  }

  actorDisplayName(interaction) {
    return interaction.member?.displayName || interaction.user?.username || "Player";
  }

  async handleCreate(interaction) {
    const preset = interaction.options.getString("preset");
    const spec = interaction.options.getString("spec");
    const name = interaction.options.getString("name");
    const platter = interaction.options.getBoolean("platter");
    const actorName = this.actorDisplayName(interaction);

    const outcome = await withGameDocumentLock(
      interaction.guildId,
      interaction.channelId,
      async () => {
        const gameData = await GameHelper.getGameData(this.client, interaction);
        if (!gameData || gameData.isdeleted) {
          return {
            ok: false,
            message: "There is no active game in this channel.",
          };
        }
        const guildData =
          typeof this.client.getGuildData === "function"
            ? await this.client.getGuildData(interaction.guildId)
            : null;
        const result = DicePools.createPool(gameData, {
          preset,
          spec,
          name,
          platter,
          guildData,
          actor: interaction.user,
          displayName: actorName,
        });
        if (!result.ok) return result;
        await this.client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData
        );
        return result;
      }
    );

    if (!outcome.ok) {
      return interaction.reply({
        content: outcome.message,
        flags: MessageFlags.Ephemeral,
      });
    }

    const embed = DicePools.buildPoolEmbed(outcome.pool, { actorName });
    const components = DicePools.buildPoolComponents(outcome.pool);
    return interaction.reply({
      content: `Created dice pool **${outcome.pool.name}** (${outcome.pool.dice.length} dice).`,
      embeds: [embed],
      components,
    });
  }

  async handleDelete(interaction) {
    const poolName = interaction.options.getString("pool");
    const actorName = this.actorDisplayName(interaction);

    const outcome = await withGameDocumentLock(
      interaction.guildId,
      interaction.channelId,
      async () => {
        const gameData = await GameHelper.getGameData(this.client, interaction);
        if (!gameData || gameData.isdeleted) {
          return {
            ok: false,
            message: "There is no active game in this channel.",
          };
        }
        const result = DicePools.deletePool(gameData, {
          poolNameOrId: poolName,
          actor: interaction.user,
          displayName: actorName,
        });
        if (!result.ok) return result;
        await this.client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData
        );
        return result;
      }
    );

    if (!outcome.ok) {
      return interaction.reply({
        content: outcome.message,
        flags: MessageFlags.Ephemeral,
      });
    }

    return interaction.reply({
      content: `Deleted dice pool **${outcome.pool.name}**.`,
    });
  }

  async handleList(interaction) {
    const gameData = await GameHelper.getGameData(this.client, interaction);
    if (!gameData || gameData.isdeleted) {
      return interaction.reply({
        content: "There is no active game in this channel.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const pools = DicePools.getDicePools(gameData);
    if (pools.length === 0) {
      return interaction.reply({
        content: "No active dice pools in this game. Create one with `/dicepool create`.",
      });
    }

    const embed = new EmbedBuilder()
      .setTitle("🎲 Active Dice Pools")
      .setColor(DicePools.DICEPOOL_EMBED_COLOR);

    for (const pool of pools) {
      const activeCount = pool.dice.filter((d) => d.zone === "active").length;
      const keptCount = pool.dice.filter((d) => d.zone === "kept").length;
      const platterCount = pool.dice.filter((d) => d.zone === "platter").length;
      const zoneCounts = [`Active: ${activeCount}`];
      if (pool.zones.includes("kept") || keptCount > 0) {
        zoneCounts.push(`Kept: ${keptCount}`);
      }
      if (pool.zones.includes("platter") || platterCount > 0) {
        zoneCounts.push(`Platter: ${platterCount}`);
      }
      embed.addFields({
        name: `${pool.name} (${pool.dice.length} dice • Roll #${pool.rollCount || 0})`,
        value: zoneCounts.join(" • "),
        inline: false,
      });
    }

    return interaction.reply({ embeds: [embed] });
  }

  async handleRoll(interaction) {
    const poolName = interaction.options.getString("pool");
    const actorName = this.actorDisplayName(interaction);

    const outcome = await withGameDocumentLock(
      interaction.guildId,
      interaction.channelId,
      async () => {
        const gameData = await GameHelper.getGameData(this.client, interaction);
        if (!gameData || gameData.isdeleted) {
          return {
            ok: false,
            message: "There is no active game in this channel.",
          };
        }
        const guildData =
          typeof this.client.getGuildData === "function"
            ? await this.client.getGuildData(interaction.guildId)
            : null;
        const result = DicePools.rollActive(gameData, {
          poolNameOrId: poolName,
          guildData,
          actor: interaction.user,
          displayName: actorName,
        });
        if (!result.ok) return result;
        await this.client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData
        );
        return result;
      }
    );

    if (!outcome.ok) {
      return interaction.reply({
        content: outcome.message,
        flags: MessageFlags.Ephemeral,
      });
    }

    const embed = DicePools.buildPoolEmbed(outcome.pool, { actorName });
    const components = DicePools.buildPoolComponents(outcome.pool);
    return interaction.reply({ embeds: [embed], components });
  }

  async handleMove(interaction, targetZone) {
    const poolName = interaction.options.getString("pool");
    const diceInput = interaction.options.getString("dice");
    const actorName = this.actorDisplayName(interaction);

    const outcome = await withGameDocumentLock(
      interaction.guildId,
      interaction.channelId,
      async () => {
        const gameData = await GameHelper.getGameData(this.client, interaction);
        if (!gameData || gameData.isdeleted) {
          return {
            ok: false,
            message: "There is no active game in this channel.",
          };
        }
        const result = DicePools.moveDice(gameData, {
          poolNameOrId: poolName,
          selectors: diceInput,
          targetZone,
          actor: interaction.user,
          displayName: actorName,
        });
        if (!result.ok) return result;
        await this.client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData
        );
        return result;
      }
    );

    if (!outcome.ok) {
      return interaction.reply({
        content: outcome.message,
        flags: MessageFlags.Ephemeral,
      });
    }

    const embed = DicePools.buildPoolEmbed(outcome.pool, { actorName });
    const components = DicePools.buildPoolComponents(outcome.pool);
    return interaction.reply({ embeds: [embed], components });
  }

  async handleReset(interaction) {
    const poolName = interaction.options.getString("pool");
    const actorName = this.actorDisplayName(interaction);

    const outcome = await withGameDocumentLock(
      interaction.guildId,
      interaction.channelId,
      async () => {
        const gameData = await GameHelper.getGameData(this.client, interaction);
        if (!gameData || gameData.isdeleted) {
          return {
            ok: false,
            message: "There is no active game in this channel.",
          };
        }
        const result = DicePools.resetPool(gameData, {
          poolNameOrId: poolName,
          actor: interaction.user,
          displayName: actorName,
        });
        if (!result.ok) return result;
        await this.client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData
        );
        return result;
      }
    );

    if (!outcome.ok) {
      return interaction.reply({
        content: outcome.message,
        flags: MessageFlags.Ephemeral,
      });
    }

    const embed = DicePools.buildPoolEmbed(outcome.pool, { actorName });
    const components = DicePools.buildPoolComponents(outcome.pool);
    return interaction.reply({ embeds: [embed], components });
  }

  async handleStatus(interaction) {
    const poolName = interaction.options.getString("pool");
    const actorName = this.actorDisplayName(interaction);
    const gameData = await GameHelper.getGameData(this.client, interaction);
    if (!gameData || gameData.isdeleted) {
      return interaction.reply({
        content: "There is no active game in this channel.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const found = DicePools.findPool(gameData, poolName);
    if (!found.ok) {
      return interaction.reply({
        content: found.message,
        flags: MessageFlags.Ephemeral,
      });
    }

    const embed = DicePools.buildPoolEmbed(found.pool, { actorName });
    const components = DicePools.buildPoolComponents(found.pool);
    return interaction.reply({ embeds: [embed], components });
  }

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    if (focused.name !== "pool") {
      await interaction.respond([]);
      return;
    }

    let gameData = null;
    try {
      gameData = await this.client.getGameDataV2(
        interaction.guildId,
        "game",
        interaction.channelId
      );
    } catch {
      gameData = null;
    }

    const pools =
      gameData && !gameData.isdeleted ? DicePools.getDicePools(gameData) : [];
    const query = String(focused.value || "").toLowerCase();
    const filtered = pools
      .filter(
        (pool) =>
          typeof pool?.name === "string" &&
          pool.name.toLowerCase().includes(query)
      )
      .slice(0, 25);

    await interaction.respond(
      filtered.map((pool) => ({ name: pool.name, value: pool.name }))
    );
  }
}

module.exports = DicePool;
