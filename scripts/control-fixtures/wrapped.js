"use strict";

const { PermissionsBitField } = require("discord.js");

// Server-admin /wrapped preview against a seeded game document.
module.exports = async (ctx) => {
  const adminId = "admin-1";
  const game = ctx.game.createActiveGame({
    name: "Wingspan",
    isCustomGame: true,
    winner: ["user-1"],
    players: [
      ctx.game.createPlayer({ userId: "user-1", name: "Alice" }),
      ctx.game.createPlayer({ userId: "user-2", name: "Bob" }),
    ],
    history: [
      {
        timestamp: "2026-06-15T19:00:00.000Z",
        actor: { userId: "user-1", username: "Alice", displayName: "Alice" },
        action: { category: "game", type: "create" },
        summary: "Alice created Wingspan",
        details: { gameName: "Wingspan", playerCount: 2 },
      },
    ],
  });

  await ctx.run("wrapped", {
    subcommand: "preview",
    integers: { year: 2026 },
    user: ctx.harness.createUser({ id: adminId, username: "ServerAdmin" }),
    memberPermissions: new PermissionsBitField([
      PermissionsBitField.Flags.Administrator,
    ]),
    clientExtras: {
      config: { botOwnerId: "owner-1" },
      db: {
        listGameDocuments: (_gid, collection) =>
          collection === "game"
            ? [{ channelId: "chan-1", updatedAt: "2026-06-15 21:00:00", data: game }]
            : [],
      },
      deckCatalog: { listTemplates: () => [] },
    },
  });
};
