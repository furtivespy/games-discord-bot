const DeckCatalog = require("../db/deckCatalog.js");

const INIS_CARD_BACK_URL =
  "https://furtivespy.com/images/inis/no-card/720/_cardBackground.jpg";

const SEASON_CARDS = [
  {
    name: "Citadel",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/citadel.jpg",
    description:
      "Place 1 Citadel in a territory with you present; if its Advantage card is not yet played, take it.",
    players: "all",
  },
  {
    name: "Craftsmen & Peasants",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/craftsmen%20&%20peasants.jpg",
    description:
      "In each territory with you present, you may place 1 new clan for each Citadel in that territory.",
    players: "all",
  },
  {
    name: "New Alliance",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/new%20alliance.jpg",
    description:
      "In a territory with your presence, place 1 new clan OR choose an opponent with 2 or more clans and replace 1 with 1 of yours.",
    players: "all",
  },
  {
    name: "Festival",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/festival.jpg",
    description:
      "In a territory with 1 or more Sanctuaries with you present, place 1 clan and the Festival token; any player initiating a clash removes 1 of their clans; at Season end remove the Festival token.",
    players: "all",
  },
  {
    name: "Raid",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/raid.jpg",
    description:
      "During clash after your attack maneuver, take 1 random Action card from the attacked player's hand. If not possible, remove 1 of their exposed clans.",
    players: "4",
  },
  {
    name: "Bard",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/bard.jpg",
    description:
      "Draw 1 Epic Tale card OR after your maneuver removes opposing clan(s), gain 1 Deed.",
    players: "all",
  },
  {
    name: "Master Craftsman",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/master%20craftsman.jpg",
    description:
      "Discard 1 card (if possible); draw 1 Epic Tale card. OR after you play an Epic Tale card, instead of discarding it, give it to another player; gain 1 Deed.",
    players: "4",
  },
  {
    name: "Emissaries",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/emissaries.jpg",
    description:
      "Move 1 of your clans to any adjacent territory without initiating a clash.",
    players: "4",
  },
  {
    name: "Conquest",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/conquest.jpg",
    description:
      "Choose 1 territory; move any number of your clans from adjacent territories into it (clash).",
    players: "all",
  },
  {
    name: "New Clans",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/new%20clans.jpg",
    description:
      "Place 2 clans in territories with you present; together OR in 2 different territories.",
    players: "all",
  },
  {
    name: "Geis",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/geis.jpg",
    description:
      "When an opponent plays an Action card, ignore the effect of that Action card and discard it.",
    players: "all",
  },
  {
    name: "Exploration",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/exploration.jpg",
    description:
      "Brenn chooses an empty location adjacent to 2 territories; place 1 new territory there, place 1 new clan there.",
    players: "all",
  },
  {
    name: "Migration",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/migration.jpg",
    description:
      "Choose 1 territory; move 1 or more of your clans from the chosen territory to adjacent territories.",
    players: "all",
  },
  {
    name: "Warlord",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/warlord.jpg",
    description:
      "Initiate a clash in a territory with you present (you are the instigator). OR during clash with you, after any maneuver, place 1 new exposed clan in the clashing territory; choose who performs the next maneuver.",
    players: "all",
  },
  {
    name: "Sanctuary",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/sanctuary.jpg",
    description:
      "Place 1 Sanctuary in a territory with you present; draw 1 Epic Tale card.",
    players: "all",
  },
  {
    name: "Druid",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/druid.jpg",
    description:
      "If Druid is your last Action card, you cannot play it. Look at the discarded Action cards and take 1.",
    players: "all",
  },
  {
    name: "Scouts & Spies",
    type: "Action",
    url: "https://furtivespy.com/images/inis/season/720/scouts%20&%20spies.jpg",
    description:
      "Look at an opponent's Action cards; move 1 or more of your clans from 1 territory to 1 adjacent territory (clash).",
    players: "4",
  },
];

const EPIC_CARDS = [
  {
    name: "The Dagda's Club",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/the%20dagda%27s%20club.jpg",
    description:
      "When 1 of your clans is removed, do not remove that clan. OR when you perform an Attack maneuver, choose whether the attacked player removes 1 clan or discards 1 Action card.",
  },
  {
    name: "Tuan's Memory",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/tuan%27s%20memory.jpg",
    description: "Draw 3 Epic Tale cards, take 1, discard the others.",
  },
  {
    name: "The Champion's Share",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/the%20champion%27s%20share.jpg",
    description: "Take the Action card set aside during the Assembly phase.",
  },
  {
    name: "Cathbad's Word",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/cathbad%27s%20word.jpg",
    description:
      "At the start of the Assembly phase, choose an Action card to set aside; at the end of the Assembly phase, take it, then set aside 1 Action card.",
  },
  {
    name: "Children of Dana",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/children%20of%20dana.jpg",
    description: "Add 1 new clan to any territory.",
  },
  {
    name: "Dagda's Cauldron",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/dagda%27s%20cauldron.jpg",
    description:
      "During clash, when 1 of your clans is removed, place this card face up in front of you; place up to 3 of your clans removed in the clash on this card (including the 1 just removed); at the end of the clash return all saved clans to the territory and discard this card.",
  },
  {
    name: "Dagda's Harp",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/dagda%27s%20harp.jpg",
    description:
      "For each other Epic Tale card in your hand (up to 3), place 1 clan in a territory with you present.",
  },
  {
    name: "Diarmuid and Grainne",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/diarmuid%20and%20grainne.jpg",
    description:
      "When 1 of your clans is removed, place the removed clan in a different territory with you present without initiating a clash.",
  },
  {
    name: "The Dagda",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/the%20dagda.jpg",
    description:
      "When an Epic Tale card OR Advantage card is played, ignore the effect of that card, and discard it; shuffle that card's deck and discard pile to create a new deck.",
  },
  {
    name: "Lug Samildanach",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/lug%20samildanach.jpg",
    description:
      "After an Action card has been resolved, add that Action card to your hand.",
  },
  {
    name: "Tailtu's Land",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/tailtu%27s%20land.jpg",
    description:
      "Draw 3 territories, place 1 in an empty location adjacent to 2 territories; place the others at the bottom of the pile; you may move 1 of your clans from adjacent territories to the new territory.",
  },
  {
    name: "The Morrigan",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/the%20morrigan.jpg",
    description:
      "You may flip the Flock of Crows token. You may initiate a clash in any territory, and you choose 1 player who is present to be the instigator.",
  },
  {
    name: "Battle Frenzy",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/battle%20frenzy.jpg",
    description:
      "During clash, at the end of the Citadels step, take all clans out of citadels; they are now exposed.",
  },
  {
    name: "Nuada Silverhand",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/nuada%20silverhand.jpg",
    description:
      "In each territory where you are chieftain, you may place 1 new clan for each opponent present.",
  },
  {
    name: "Lug's Spear",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/lug%27s%20spear.jpg",
    description:
      "At the start of a clash, Triskel cards CANNOT be played during this clash.",
  },
  {
    name: "The Stone of Fal",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/the%20stone%20of%20fal.jpg",
    description: "Place 2 new clans in the Capital's territory.",
  },
  {
    name: "Deirdre's Beauty",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/deirdre%27s%20beauty.jpg",
    description:
      "Each opponent must reveal 1 random Epic Tale card; take 1 of these, discard the others; remove 1 of your clans from any territory.",
  },
  {
    name: "Manannan's Horses",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/manannan%27s%20horses.jpg",
    description:
      "Move up to 3 of your clans from 1 territory to 1 other territory anywhere in play.",
  },
  {
    name: "Maeve's Wealth",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/maeve%27s%20wealth.jpg",
    description:
      "Each player who can gives you 1 Action card; give 1 Action card to each player who gave you 1.",
  },
  {
    name: "Oengus's Ploy",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/oengus%27s%20ploy.jpg",
    description:
      "At the end of any player's turn, take the next turn; if the Season phase would have ended, it continues instead.",
  },
  {
    name: "Streng's Resolve",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/streng%27s%20resolve.jpg",
    description: "After your attack maneuver, gain 1 Deed.",
  },
  {
    name: "Eriu",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/eriu.jpg",
    description:
      "In each territory with 1 or more Sanctuaries and you present, you may place 1 new clan (up to 3).",
  },
  {
    name: "Tale of Cuchulain",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/tale%20of%20cuchulain.jpg",
    description:
      "During clash, as a maneuver if you have only 1 exposed clan: remove up to 2 exposed clans from the clashing territory.",
  },
  {
    name: "Balor's Eye",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/balor%27s%20eye.jpg",
    description: "Remove 1 clan from any territory.",
  },
  {
    name: "Breas' Tyranny",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/breas%27%20tyranny.jpg",
    description:
      "Move 1 opposing clan from 1 territory with you present to an adjacent territory without initiating a clash.",
  },
  {
    name: "Ogma's Eloquence",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/ogma%27s%20eloquence.jpg",
    description: "During clash, as a maneuver, the clash ends immediately.",
  },
  {
    name: "The Fianna",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/the%20fianna.jpg",
    description:
      "During clash, as a maneuver, move 1 or more of your clans from the clashing territory to 1 adjacent territory without initiating a clash.",
  },
  {
    name: "The Other World",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/the%20other%20world.jpg",
    description:
      "In a territory with you present, for each Sanctuary there (up to 3) place 1 new clan or remove 1 opposing clan.",
  },
  {
    name: "The Battle of Moytura",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/the%20battle%20of%20moytura.jpg",
    description:
      "During clash, as a maneuver, move 1 or more of your clans from 1 or more adjacent territories to the clashing territory, and place 1 new exposed clan there.",
  },
  {
    name: "Kernuno's Sanctuary",
    type: "Epic Tale",
    url: "https://furtivespy.com/images/inis/epic/720/kernuno%27s%20sanctuary.jpg",
    description:
      "In a territory without a Sanctuary and with you present, place 1 new clan and 1 Sanctuary.",
  },
];

const ADVANTAGE_CARDS = [
  {
    name: "Lost Vale",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/lost%20vale.jpg",
    description:
      "After you play a Season card, move any 1 clan from a territory adjacent to Lost Vale into Lost Vale without initiating a clash.",
  },
  {
    name: "Cove",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/cove.jpg",
    description:
      "After you play a Season card, take the Action card set aside during the Assembly phase; then set aside 1 Action card.",
  },
  {
    name: "Forest",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/forest.jpg",
    description: "After you play an Epic Tale card, draw 1 Epic Tale card.",
  },
  {
    name: "Gates of Tir Na Nog",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/gates%20of%20tir%20na%20nog.jpg",
    description:
      "When resolving the territory effect of Gates of Tír Na Nóg, draw 1 more Epic Tale card, choose 1, discard the rest.",
  },
  {
    name: "Plains",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/plains.jpg",
    description:
      "Move 1 or more of your clans to 1 or more adjacent territories.",
  },
  {
    name: "Stone Circle",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/stone%20circle.jpg",
    description:
      "After you play an Epic Tale card, remove 1 of your clans from Stone Circle to take back the played Epic Tale card.",
  },
  {
    name: "Valley",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/valley.jpg",
    description:
      "After you play a Season card, place 1 new clan in a territory with you present.",
  },
  {
    name: "Iron Mine",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/iron%20mine.jpg",
    description:
      "When you perform an Attack maneuver, the attacked player must BOTH remove 1 exposed clan AND discard 1 Action card.",
  },
  {
    name: "Swamp",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/swamp.jpg",
    description: "No effect (can be used instead of passing).",
  },
  {
    name: "Hills",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/hills.jpg",
    description:
      "When an Attack maneuver is used against you in Hills, ignore the attack; do not remove 1 of your clans, do not discard 1 Action card.",
  },
  {
    name: "Misty Lands",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/misty%20lands.jpg",
    description:
      "Discard 1 or more Action cards, draw that many Epic Tale cards, choose 1, discard the rest.",
  },
  {
    name: "Highlands",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/highlands.jpg",
    description:
      "At the start of a clash in Highlands, choose 1 player with 1 or more exposed clans; this player becomes the clash instigator.",
  },
  {
    name: "Meadows",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/meadows.jpg",
    description:
      "When you draw an Epic Tale card, draw 1 more Epic Tale card, choose 1, discard the rest.",
  },
  {
    name: "Moor",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/moor.jpg",
    description:
      "At any time, look at the Epic Tale cards in 1 opponent's hand.",
  },
  {
    name: "Mountains",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/mountains.jpg",
    description:
      "When you move 1 or more clans to Mountains, ignore the Mountains territory effect.",
  },
  {
    name: "Salt Mine",
    type: "Advantage",
    url: "https://furtivespy.com/images/inis/land/720/salt%20mine.jpg",
    description:
      "After you play a Season card, randomly take 1 Action card from 1 opponent; give that player 1 of your Action cards.",
  },
];

function toCatalogCard(card) {
  return {
    name: card.name,
    description: card.description,
    type: card.type,
    suit: "",
    value: "",
    url: card.url,
    format: "B",
  };
}

function buildInisTemplates() {
  return [
    {
      id: "inis-action-2-3",
      name: "Inis - Action Cards (2-3 Players)",
      backUrl: INIS_CARD_BACK_URL,
      cards: SEASON_CARDS.filter((card) => card.players === "all").map(
        toCatalogCard
      ),
    },
    {
      id: "inis-action-4",
      name: "Inis - Action Cards (4 Players)",
      backUrl: INIS_CARD_BACK_URL,
      cards: SEASON_CARDS.map(toCatalogCard),
    },
    {
      id: "inis-epic",
      name: "Inis - Epic Tales",
      backUrl: INIS_CARD_BACK_URL,
      cards: EPIC_CARDS.map(toCatalogCard),
    },
    {
      id: "inis-advantage",
      name: "Inis - Advantage Cards",
      backUrl: INIS_CARD_BACK_URL,
      cards: ADVANTAGE_CARDS.map(toCatalogCard),
    },
  ];
}

function migrateInisDecks(options = {}) {
  const { dryRun = false, createdBy = "migration:inis-base" } = options;
  const templates = buildInisTemplates();
  const owned = !options.catalog;
  const catalog = options.catalog ?? new DeckCatalog(options);

  try {
    const inserted = [];
    const skipped = [];
    let nameIndex = null;

    const run = () => {
      for (const template of templates) {
        if (catalog.hasId(template.id) || catalog.hasName(template.name)) {
          skipped.push(template.id);
          continue;
        }
        if (!dryRun) {
          catalog.insertTemplate({
            id: template.id,
            name: template.name,
            cards: template.cards,
            backUrl: template.backUrl,
            createdBy,
            enabled: 1,
          });
        }
        inserted.push(template.id);
      }
      if (!dryRun) {
        nameIndex = catalog.ensureNameNocaseUniqueIndex();
      }
    };

    if (dryRun) {
      run();
    } else {
      catalog.transaction(run);
    }

    return {
      dbPath: catalog.dbPath,
      dryRun,
      inserted,
      skipped,
      total: catalog.count(),
      nameIndex,
    };
  } finally {
    if (owned) catalog.close();
  }
}

function parseArgs(argv) {
  const options = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--db") {
      const value = argv[++i];
      if (!value) {
        throw new Error("--db requires a path argument");
      }
      options.dbPath = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = migrateInisDecks(options);
    const mode = result.dryRun ? "[dry-run] " : "";
    console.log(`${mode}INIS base decks migration complete (${result.dbPath})`);
    console.log(
      `Inserted (${result.inserted.length}): ${result.inserted.join(", ") || "none"}`
    );
    console.log(
      `Skipped (${result.skipped.length}): ${result.skipped.join(", ") || "none"}`
    );
    console.log(`Total catalog templates: ${result.total}`);
  } catch (err) {
    console.error(`Migration failed: ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  INIS_CARD_BACK_URL,
  buildInisTemplates,
  migrateInisDecks,
};
