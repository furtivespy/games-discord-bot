# Feature Map notes

Hand-written companion to the generated `INDEX.md`. One section per slash command.

- **Seed**: what state the command needs before it can do anything useful.
- **Reach**: how to run it with `bun run control execute <fixture>`. Fixtures get `ctx.run`, `ctx.session`, `ctx.game.*` and `ctx.stubs.*` (see `scripts/control-fixtures/`). Anything `execute` cannot prove (real Discord rendering, permissions, buttons, network) belongs in a PR's "For you to test".

`bun run control map --check` fails when a command has no section here, a section has no Seed or Reach line, or a `/command subcommand` reference names a subcommand that does not exist. Keep sections short; update them in the same PR that changes the command.

Common recipes:

- **Game commands** need an active game in the channel: `ctx.session({ gameData: ctx.game.createActiveGame({ players, decks }) })`, then `session.run("cards", { subcommandGroup: "deck", subcommand: "draw" })`. The session carries the saved game from one run to the next.
- **Guild-wide data** (`client.getGuildData`/`setGuildData`): pass `clientExtras: ctx.stubs.guildStore({ customDice: [] })`.
- **Per-user maps** (`client.userPreferences`, `client.reminders`): pass `clientExtras: { userPreferences: ctx.stubs.mapStore() }`.
- **BoardGameGeek**: `ctx.harness.withBggStub({ ... }, run)` replaces the network lookups.

## /bgg

BoardGameGeek lookup by name, with autocomplete.

- Seed: none. Needs `client.config` (BGG settings) and the BoardGameGeek client.
- Reach: wrap the run in `ctx.harness.withBggStub`. Real BGG responses are network; see `test/bgg-autocomplete.test.js` for the stub shape.

## /cards

Deck, hand, draft, pile, play area, game board and deck-builder actions for the channel's game.

When `hiddenInfo` is `deck` or `all`, draw and discard counts of 0 or 1 stay visible; only 2+ become `?`, because empty vs one card is easy to see (FUR-274). `/cards hand play|discard|show` ack Discord before they persist, so a failed defer does not save; visual inspect PLAY / DISCARD / SHOW on your own hand cards reuse those same mutations (FUR-271). Dragging a hand card onto another player, the game board, your play area, the table, a deck, or discard runs pass, play (with destination), return (always the card's origin deck), or discard (FUR-281). Custom deck-back URLs are format-only at save (http(s), no fetch); a 404 or non-image keeps the default back in visual mode (FUR-240). `/cards trick collect|summary|endround|undo|setup` tracks face-down won tricks per player and round from the game board (or `source:playareas`), reusing `modules/gameLogic/tricks.js` for both slash commands and visual mode's Collect trick / Undo buttons (FUR-361). `/cards draft deal|take|return|pass` and `/visual` mode's Draft Pack tray, ready badges, and Pass ↻/↺ controls share `modules/gameLogic/draft.js` under `withGameDocumentLock`, keeping draft picks/returns privacy-safe in history and Discord posts and never leaking other players' draft cards into snapshots or ETags (FUR-469). Clicking Pass ↻/↺ in `/visual` always opens a confirmation modal warning that passing rotates draft hands for all players, surfacing uneven-pack counts or unpicked-round warnings when applicable (FUR-470). Users who enable Native Media Gallery via `/preferences card-reveals` render eligible card reveals (≤10 URL-backed cards in `/cards hand view`, `show`, `showall`, `gameboard view`, `pile view`, `pile peek`, and updated play areas) with Components V2 `MediaGalleryBuilder` instead of server-side `canvas` stitching, falling back automatically for >10 cards, text-only cards, or classic preference (FUR-402). Omitting `customlist` on `/cards deck new cardset:custom-csv` or `/cards deck addlist` opens a Components V2 `FileUploadBuilder` modal to upload a `.csv` (or `.txt`) file (up to 512 KB, 500 cards) supporting headered columns (`name`, `description`, `type`, `url`, `format`, `count`/`qty`) or plain card-name lists (FUR-472).

- Seed: an active game with at least one deck (`createDeck`) and players (`createPlayer`). Most subcommands read the deck named by the optional `deck` option and default to the only deck.
- Reach: `scripts/control-fixtures/cards-draw.js` runs `/cards deck draw` then `/cards deck peek`. Hand actions such as `/cards hand play` need cards in the player's `hands.main`. Interactive pickers (select menus, buttons) show up as component rows in the output; clicking them is not simulated.

## /catalog

Shared deck catalog: any player can submit an in-channel deck via `/catalog request` (max 1 pending per deck, 3 per user, DMs the bot owner), and the Bot Owner manages the catalog and review queue (`list`, `show`, `publish`, `setback`, `enable`, `disable`, `queue`, `approve`, `reject`). Approval runs the same publish validation/uniqueness path as `/catalog publish`; failures mark the request `failed` so the requester can fix and re-request.

- Seed: catalog rows in `deck_catalog.sqlite`; `publish` and `request` also need an active game with a deck.
- Reach: `test/catalog-commands.test.js` and `test/catalog-requests.test.js` cover the catalog and publish-request queue flows. Bot Owner gating (everything except `request`) is checked against `client.config.botOwnerId`. Real Discord DMs to the bot owner and channel notifications on approve/reject are stubbed in tests.

## /choose

Pick randomly from a comma-separated list. It first asks how many to pick.

- Seed: none.
- Reach: `ctx.run("choose", { strings: { options: "a, b, c" } })` replies with the "how many" button rows. Clicking them is not simulated, so the final pick is for you to test.

## /config

Administrator settings for the server: games channel, winner portraits, and showing the current values.

- Seed: none; writes per-guild config through `modules/GuildConfig`.
- Reach: `test/guild-config.test.js` and `test/qa-unlock.test.js` cover it. Permission checks (Administrator) are enforced by Discord, so verify those by hand.

## /diagnostic

Bot Owner diagnostic report of the database and settings stores.

- Seed: the real `client.db` and `client.settings`, which the fake client does not have.
- Reach: not reachable with `execute` today. Add `clientExtras: { db, settings }` stubs if a change needs it.

## /dice

Server-wide and per-game custom dice: add, remove and list.

- Seed: guild data with a `customDice` array. Per-game dice need an active game.
- Reach: `scripts/control-fixtures/dice.js` adds a server die and lists it. `sides` is a comma-separated string, not a number.

## /dicepool

Stateful per-game dice pools (`active`, `kept`, optional `platter` zones) with 18 built-in game presets searchable via autocomplete on `/dicepool create preset:` (FUR-423), custom specs (standard or custom dice), interactive tray buttons in a Components V2 container (FUR-420), pure-command fallbacks (`create`, `delete`, `list`, `roll`, `keep`, `unkeep`, `platter`, `reset`, `status`), and visual mode Dice Tray support (FUR-370). v1 intentionally omits auto-platter rules (such as That's Pretty Clever moving lower active dice to the platter when a die is kept) and a global dice-pool catalog (FUR-370).

- Seed: an active game in the channel (`ctx.game.createActiveGame()`). Custom-die specs also read `gameData.customDice` and guild data `customDice` (`ctx.stubs.guildStore({ customDice })`).
- Reach: `test/dicepool-command.test.js` and `test/dice-pools-logic.test.js` cover creation, rolling, keeping, platter, reset, delete, autocomplete, and button interactions. `bun run control browse --path "/?fixture=dice-pool"` renders the visual mode Dice Tray. Real Discord button clicks and Components V2 rendering are for human/QA verification.

## /game

Create, advance, inspect and finish games: new game, active turn tracking (`turn`, `next`, `reverse`), status, winner, history, links and images.

Active turn state (`activePlayerId`) stores the Discord `userId` rather than seat index so the active turn stays stable across `/players first`, `/players add`, and `/players remove` re-indexing; it defaults to Player 1 (`order === 0`) on game start and clears when that player is removed or `/game winner` ends the game (FUR-396). `/game status` and live pinned status render as a Components V2 container with collapsed-by-default secondary zones (enforcing Discord's 4,000-char, 40-component, and 10-file limits), while pre-rollout non-V2 pins keep using the legacy embed-update path until removed (FUR-413, tracked in FUR-415). `/game history` renders in a Components V2 container with active filter pills and inline Prev/Next pagination buttons while keeping `/game history page:N` direct jumps (FUR-421). `/game ref view|add|remove` attaches image-URL reference sheets to the active channel game (`gameData.referenceSheets`) with ephemeral Components V2 `MediaGallery` viewing and inline sheet switching when multiple sheets exist (FUR-474).

- Seed: `newgame` needs none; every other subcommand needs an active game.
- Reach: `ctx.session({ gameData: ctx.game.createActiveGame() })`, then `session.run("game", { subcommand: "status" })` or `session.run("game", { subcommand: "turn" })`. Winner portraits use canvas, which the control preload stubs, so image output is not checked.

## /help

Help topics built from `modules/helpCatalog`.

Renders as an ephemeral Components V2 container; `/help topic:cards` truncates long subcommand groups (`/cards deck`, `/cards hand`, `/cards pile`) with `… (+N more)` to stay within Discord's 4,000-character and 40-component V2 limits (FUR-399).

- Seed: none.
- Reach: `ctx.run("help", { strings: { topic: "cards" } })`.

## /lfg

Looking-for-group post for a game, with BGG autocomplete and an interest button.

Panels render as a single Components V2 container (FUR-400); the legacy embed-update shim for pre-rollout gathers was removed once production had no open non-V2 gathers left (FUR-407).

- Seed: none. Uses BoardGameGeek and `modules/GatherInterest`. Start game prefixes the play thread with a Gemini-chosen unicode emoji (`modules/GameNameEmoji`); missing key, timeout, blocked, truncated thinking output, or invalid output leaves the name unprefixed. Prefixed names truncate on grapheme boundaries; a failed prefixed create retries once with the plain name. The emoji call uses `maxOutputTokens` 256 and `thinkingLevel` LOW so `gemini-3.8-flash` can return a glyph after thinking.
- Reach: `test/gather-interest.test.js` covers the interest flow; use `withBggStub` for game lookups. Button clicks are not simulated by `execute`. Thread naming is covered by `test/gather-start-game.test.js` and `test/game-name-emoji.test.js`.

## /migrate

Bot Owner migration that adds base-game INIS decks to `deck_catalog.sqlite` (idempotent; skips existing).

- Seed: none required (`deck_catalog.sqlite` is created/opened on demand); see ADR 0001 before changing what it moves.
- Reach: covered by `test/migrate-inis-decks.test.js` and `test/deck-catalog-seed.test.js`. Do not run against real data without an approved migration plan.

## /money

Per-player money in a game: check, deal, pay, spend, take and reveal.

- Seed: an active game with players.
- Reach: `session.run("money", { subcommand: "deal", integers: { amount: 5 } })` on a game from `createActiveGame`.

## /players

Manage players in a game: add, remove, set first, custom turn order (`order`), colors and scores.

`/players order` sets a custom player turn order (up to 8 positional user slots) using `Turns.setPlayerOrder`; any seated players omitted from the command keep their existing relative order and are appended at the end, while `activePlayerId` remains stable by `userId` (FUR-422).

- Seed: an active game.
- Reach: `session.run("players", { subcommand: "score", strings: { score: "3" } })` and read `session.game.players`. `score` is a string option. Custom turn order: `session.run("players", { subcommand: "order", users: { first, second } })` (`test/player-order.test.js`). Bulk edit: `scoreall` modal submit (`test/modal-collector.test.js`). Visual Edit Scores and Edit Order reuse `applyPlayerScores` and `setPlayerOrder`.

## /preferences

Personal per-user display preferences stored in `client.userPreferences` (`show`, `card-reveals` toggling between Native Media Gallery Components V2 and Classic Stitched Image PNG, defaulting to classic image) (FUR-402).

- Seed: none; reads and writes `client.userPreferences` keyed by `interaction.user.id`.
- Reach: `clientExtras: { userPreferences: ctx.stubs.mapStore() }`, then `ctx.run("preferences", { subcommand: "card-reveals", strings: { style: "gallery" } })` and `ctx.run("preferences", { subcommand: "show" })`; covered by `test/card-reveal-gallery.test.js`. Real Discord Components V2 MediaGallery zoom rendering is for human/QA verification.

## /releasenotes

Fetch release notes from GitHub.

- Seed: none.
- Reach: network (`fetch` to api.github.com). A fixture can swap `globalThis.fetch` for the run; otherwise leave it for "For you to test".

## /reminder

Set a reminder in natural language such as "in 2 hours".

- Seed: the user's timezone in `client.userPreferences` (see `/timezone`).
- Reach: `clientExtras: { userPreferences: ctx.stubs.mapStore(), reminders: ctx.stubs.mapStore() }`; read `reminders.entries()` afterwards. Delivery at the due time happens in the bot's scheduler, not here.

## /roll

Roll dice such as `2d6` or `d20+5`.

- Seed: none.
- Reach: `scripts/control-fixtures/roll.js`. The optional image lookup uses `client.googleClient`, which the harness stubs.

## /rollcust

Roll a custom die defined with `/dice`.

- Seed: a die created with `/dice add`, in guild or game data.
- Reach: run `/dice add` and `/rollcust` in one session sharing the same `guildStore`.

## /rules

Answer a rules question using BGG data and Google Gemini. Answers render as a Components V2 container with collapsible sources (FUR-418).

- Seed: none required. An active game with a `bggGameId` adds BGG context to the prompt.
- Reach: `test/rules-command.test.js` stubs the model. The real model answer is for you to test.

## /secret

Hidden notes per player in a game: add, check, reveal and anonymous reveal.

- Seed: an active game with players.
- Reach: `session.run("secret", { subcommand: "add", strings: { secret: "x" } })`, then `check` as another user.

## /settings

Bot Owner runtime settings, edited in `client.config`.

- Seed: `client.config.botOwnerId` matching the caller.
- Reach: `ctx.run("settings", { strings: { setting: "..." } })`. Owner gating depends on config, so test the denied path too.

## /suggest

Global suggestions: add, list, vote and set status.

Visual-mode's utility drawer Bug tab writes the same global store as `/suggest add` (`modules/suggestions.js`); `/suggest list` and vote/status autocomplete flatten multiline entries onto one clamped line so Discord autocomplete names and list embeds stay valid (FUR-367).

- Seed: none. Suggestions are stored bot-wide under the `global` scope, not per guild; see ADR 0001 before changing that.
- Reach: `test/suggestions-global-store.test.js` shows the store setup. Visual-mode submits: `test/embedded-feedback-drawer.test.js`.

## /team

Team play: roster, colors, join and randomize.

- Seed: an active game with players.
- Reach: `session.run("team", { subcommand: "randomize" })` replies "No teams exist" until the game has teams; seed `teams` on the game or run `/team roster` first.

## /timezone

Set the caller's timezone for reminders.

- Seed: none.
- Reach: `scripts/control-fixtures/timezone.js`. Invalid names are rejected with a reply, which a second run can assert.

## /tokens

Named tokens per game and player: create, gain, lose, give, take and reveal.

- Seed: an active game with players.
- Reach: `session.run("tokens", { subcommand: "create", strings: { name: "gold" } })`, then `gain`.

## /visual

Launch the embedded Activity in the current channel. `/visual` has no options.

Visual Deal/Draw persist first; Discord chat and pin updates are best-effort and must not block the next action (FUR-232). `/game delete` then `/game newgame` while that post queue is still draining can still receive leftover lines from the old game; that is accepted (FUR-270). Team groups on the Players rail keep original roster order after `/players first` so teams stay visually stable (FUR-266). Inspect arrows step through Hand and Play Area only, not Game Board (FUR-263). Per-deck discard piles sit under the decks, two-wide, with arrows only when there are more than two (FUR-272). Enlarged game/host photos zoom with the wheel from the fitted 1× size up to 4× and never below it; wheel-down at 1× is a no-op, and card inspect does not zoom (FUR-284). Releasing a pan does not close inspect; a leftover click after the 50ms suppress window is a genuine outside click (FUR-285). The card inspect sheet is 44rem (capped to the viewport) so differently sized scans stay centered with no horizontal scrollbar; fit them with art max-width 100% and sheet overflow auto, not overflow-x hidden, which clips, and keep art max-height at min(78vh, 36rem) (FUR-279). The docked side pull-out utility drawer groups Dice, Chat, Reference, Bug, and Settings tabs (FUR-408, FUR-425, FUR-474): the Reference tab is view-only, displays proxied per-game `referenceSheets` thumbnails from snapshots, and expands sheets into the zoomable photo viewer with Prev/Next navigation; the Bug tab submits to the same global suggestions inbox as `/suggest add` (FUR-367), and the Chat tab posts to the game thread via a reused bot webhook (player display name, static PNG avatar) when the bot has Manage Webhooks, otherwise as a bot-prefixed `channel.send` (FUR-368). Discord webhooks drop animated `.gif` avatar overrides, so chat avatar URLs are always `.png` (FUR-369). Deck Review fetches `GET /api/game/deck-review` on demand instead of embedding `allCards` in snapshots so polling stays light, and sorts cards canonically so live draw-pile order is never leaked (FUR-471). Host board photos resolve whenever a game has a host (not only when the Game Board is empty), appearing in a compact Board Photos strip above Game Board cards when both are present while visual mutations use `preferStale: true` so photo lookups never block card actions (FUR-473). The Settings tab stores client-only (`localStorage`) preferences—Card Size (`Compact` / `Standard` / `Large`), Pin Dice Bar on Table (migrating the legacy `gamebot.visual.pinDiceBar` key, tracked in FUR-475), 3D Dice Physics, and Card Entrance Animations (honoring `prefers-reduced-motion`)—applying changes immediately without reload (FUR-411).

- Seed: none.
- Reach: the command reply is covered by `test/visual-command.test.js`. To see the Activity itself, use `bun run control browse`. Team grouping: `bun run control browse --path '/?fixture=team-game&game=team-thread'`. Deal/Draw from a hovered deck, Edit Scores and Edit Order in the Players list, hand-card inspect PLAY / DISCARD / SHOW, drag-to-play drop zones, per-deck discard piles, and the utility drawer: `bun run control browse --path '/?fixture=several-games&game=newest-thread'`. Hidden draw/discard counts (`0` / `1` / `?`): `bun run control browse --path '/?fixture=hidden-decks'` (FUR-280). Photo inspect zoom/pan: `bun run control browse --path '/?fixture=host-images'` (FUR-284).

## /winshare

Share a game's winner and portrait to another channel.

- Seed: a game with a `winner` in the channel named by the `gamechannel` option.
- Reach: `test/winshare-command.test.js` and `test/winner-portrait.test.js`. Portrait rendering is stubbed under the control preload.

## /wordle

Daily Wordle starting-word picker, passive Scoredle/NYT result tracking, customizable score reactions, stats, leaderboard, weekly recap, and channel history backfill (`setup`, `status`, `reactions`, `pick`, `stats`, `leaderboard`, `recap`, `backfill`).

The active pool is auto-detected from parsed posts in the last 14 days with no join/leave/pause commands, and the picker types tomorrow's starting word in chat—the bot intentionally does not capture or validate the word, and has no buttons or auto-reroll (FUR-324). `/wordle pick` and `/wordle backfill` are intentionally open to all users (with all-time backfill locked after one run per channel, resetting only when `/wordle setup` switches channels), and `/wordle stats` tracks average words left after guess 2 because everyone shares the same starting word (FUR-325). `/wordle recap` previews the group-friendly weekly recap ephemerally on demand, and the Sunday scheduler posts it automatically at the server's configured daily post time when at least 2 players submitted that week (FUR-342). `/wordle reactions` lets anyone view the server's score-based reactions (`1/6` through `X/6`) and lets Wordle admins (`Manage Channels`, `Manage Guild`, or `Administrator`) set standard or server-specific custom emojis per score or reset them to defaults (FUR-345).

- Seed: a `WordleStore` passed via `clientExtras: { wordleStore }`; `status`, `reactions`, `pick`, and `backfill` need a guild config saved via `/wordle setup`.
- Reach: `test/wordle-command.test.js`, `test/wordle-parser.test.js`, `test/wordle-stats.test.js`, `test/wordle-scheduler.test.js`, `test/wordle-backfill.test.js`, and `test/wordle-weekly-recap.test.js`. Live Discord message events, score-based reactions, Manage Channels permission enforcement, and real 60-second wall-clock scheduling are not exercised by `execute`.

## /wrapped

Administrator-only year-in-review summary for one server (`preview` ephemerally, `post` publicly with jump link), built read-only from stored game documents, LFG gathers, deck catalog entries, and group-level Wordle results.

- Seed: caller with `Administrator` permission, plus stored rows in `client.db` (`game` and `gather` collections) and optional `client.wordleStore` / `deck_catalog.sqlite`.
- Reach: `test/wrapped.test.js` and `scripts/control-fixtures/wrapped.js` cover aggregation, embed formatting, administrator gating, empty-year handling, and channel permission checks. Real Discord embed rendering and live channel permissions are for you to test.

## /yahtzee

Roll Yahtzee dice.

- Seed: none.
- Reach: `ctx.run("yahtzee", { integers: { dice: 5 } })`.
