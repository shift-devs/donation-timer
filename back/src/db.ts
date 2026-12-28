import { Sequelize, DataTypes, ModelStatic, Op } from "sequelize";
import { TimerUserSession } from "./types";

export const USER_TABLE = {
    userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        primaryKey: true,
    },
    name: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    accessToken: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    subTime: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 70
    },
    dollarTime: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 14
    },
    slToken: {
        type: DataTypes.STRING,
        allowNull: true,
        defaultValue: null
    },
    endTime: {
        type: DataTypes.BIGINT,
        allowNull: false,
        defaultValue: 0
    },
    capSeconds: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0
    },
    stopAtZero: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false
    },
    ignoreAnon: {
        type: DataTypes.BOOLEAN,
        defaultValue: false
    },
    rates: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    connections: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    timerEvents: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: []
    },
    // named /events browser sources an event can render to (see migration add-event-layers)
    eventLayers: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: []
    },
    // mod-editable /text browser sources: appearance plus the words currently on stream (see add-text-boxes)
    textBoxes: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: []
    },
    // how the /firesale browser source looks and behaves (see migration add-firesale). the giveaway itself is
    // live state and is never written here.
    firesaleSettings: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // the raffle tab's config (see migration add-raffle). the raffle itself is live state and never written.
    raffleSettings: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // the box leaderboard's config and its standings (see migration add-box-board)
    boxBoardSettings: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    boxBoard: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // which ! commands mods may run in chat (see migration add-chat-permissions)
    chatPermissions: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // how the /mysterybox browser source looks plus the prize list (see migration add-mysterybox). the spin
    // happening right now is live state and is never written here.
    mysteryBoxSettings: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // the box ledger: { [twitch login]: { name, count } }. persisted, unlike everything else about a spin —
    // an unopened box is owed to a viewer and has to survive a restart.
    mysteryBoxes: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // unfired ray gun charges, same shape as the box ledger (see migration add-rayguns)
    rayguns: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // unfired thunder gun charges, same shape again (see migration add-thunderguns)
    thunderguns: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // unused first aid kits, same shape again (see migration add-first-aid)
    firstAid: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // unfired fuck you gun charges, same shape again (see migration add-fuck-you-guns)
    fuckYouGuns: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // unused ice staff charges, same shape again (see migration add-ice-staffs)
    iceStaffs: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // unused monkey bombs, same shape again (see migration add-monkey-bombs)
    monkeyBombs: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // giveaway winners the client has to ship (see migration add-giveaway-winners)
    giveawayWinners: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: []
    },
    // running emote-only / sub-only prizes' deadlines, so a restart still switches them off (see migration
    // add-chat-modes)
    chatModes: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // who the fuck you gun hit in the last day, so first aid can refuse them (see migration add-fucked-you)
    fuckedYou: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // unspent double time prizes, same shape as the box ledger (see migration add-double-time)
    doubleTime: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // unspent timeout shields, same shape as the box ledger (see migration add-shields)
    shields: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // the wonder box's settings and its ledger (see migration add-wonderbox)
    wonderBoxSettings: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    wonderBoxes: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // the michelin box's settings, its ledger, and the boxes on their way to the game (see migration add-michelinbox)
    michelinBoxSettings: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    michelinBoxes: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    michelinPending: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: []
    },
    // which twitch category plays which box profile (see migration add-box-categories)
    boxCategories: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // gift subs counted toward a box in cumulative mode (see migration add-gift-sub-progress)
    giftSubProgress: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    // the drops tab's config, and this hour's drop tally (see migration add-drops)
    dropSettings: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    dropState: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    fwProductBonuses: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    fwProductSounds: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    fwProductAlerts: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    fwProductBanners: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    fwProductShadows: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    fwProductNames: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    widgetSettings: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: {}
    },
    fwActivity: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: []
    },
    // all-time per-service sub tallies backing the /subcount browser sources (see migration add-sub-counts)
    subCountTwitch: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0
    },
    subCountYoutube: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0
    },
    subCountKick: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0
    }
}

export const LOG_TABLE = {
    userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
    },
    action: {
        type: DataTypes.TEXT,
        allowNull: false,
    },
    oldMs: {
        type: DataTypes.BIGINT,
        allowNull: false,
    },
    newMs: {
        type: DataTypes.BIGINT,
        allowNull: false,
    },
    addedMs: {
        type: DataTypes.BIGINT,
        allowNull: false,
    }
}

let sequelize: Sequelize;
export let usersModel: ModelStatic<any>;
export let logsModel: ModelStatic<any>;

export async function connectDb(){
    sequelize = new Sequelize(
        process.env.DB_SCHEMA || "postgres",
        process.env.DB_USER || "postgres",
        process.env.DB_PASSWORD || "",
        {
            host: process.env.DB_HOST || "postgres",
            port: parseInt(process.env.DB_PORT || "5432", 10),
            dialect: "postgres",
            dialectOptions: {
                ssl: process.env.DB_SSL == "true",
                rejectUnauthorized: false,
            },
            logging: false,
        }
    );
    usersModel = sequelize.define("User", USER_TABLE);
    logsModel = sequelize.define("Log", LOG_TABLE, { updatedAt: false });
    await sequelize.authenticate();
    await usersModel.sync();
}

export async function dbCreate(inObj: Object){
    const lvObj = Object.assign({}, inObj) as TimerUserSession;
    await usersModel.create({
        userId: lvObj.userId,
        name: lvObj.name,
        accessToken: lvObj.accessToken,
        subTime: lvObj.subTime,
        dollarTime: lvObj.dollarTime,
        slToken: lvObj.slToken,
        endTime: lvObj.endTime,
        capSeconds: lvObj.capSeconds,
        stopAtZero: lvObj.stopAtZero,
        ignoreAnon: lvObj.ignoreAnon,
        rates: lvObj.rates,
        connections: lvObj.connections,
        timerEvents: lvObj.timerEvents,
        eventLayers: lvObj.eventLayers,
        textBoxes: lvObj.textBoxes,
        firesaleSettings: lvObj.firesaleSettings,
        raffleSettings: lvObj.raffleSettings,
        boxBoardSettings: lvObj.boxBoardSettings,
        boxBoard: lvObj.boxBoard,
        chatPermissions: lvObj.chatPermissions,
        mysteryBoxSettings: lvObj.mysteryBoxSettings,
        mysteryBoxes: lvObj.mysteryBoxes,
        rayguns: lvObj.rayguns,
        thunderguns: lvObj.thunderguns,
        firstAid: lvObj.firstAid,
        fuckYouGuns: lvObj.fuckYouGuns,
        iceStaffs: lvObj.iceStaffs,
        monkeyBombs: lvObj.monkeyBombs,
        giveawayWinners: lvObj.giveawayWinners,
        chatModes: lvObj.chatModes,
        fuckedYou: lvObj.fuckedYou,
        doubleTime: lvObj.doubleTime,
        shields: lvObj.shields,
        wonderBoxSettings: lvObj.wonderBoxSettings,
        wonderBoxes: lvObj.wonderBoxes,
        michelinBoxSettings: lvObj.michelinBoxSettings,
        michelinBoxes: lvObj.michelinBoxes,
        michelinPending: lvObj.michelinPending,
        boxCategories: lvObj.boxCategories,
        giftSubProgress: lvObj.giftSubProgress,
        dropSettings: lvObj.dropSettings,
        dropState: lvObj.dropState,
        fwProductBonuses: lvObj.fwProductBonuses,
        fwProductSounds: lvObj.fwProductSounds,
        fwProductAlerts: lvObj.fwProductAlerts,
        fwProductBanners: lvObj.fwProductBanners,
        fwProductShadows: lvObj.fwProductShadows,
        fwProductNames: lvObj.fwProductNames,
        widgetSettings: lvObj.widgetSettings,
        fwActivity: lvObj.fwActivity,
        subCountTwitch: lvObj.subCountTwitch,
        subCountYoutube: lvObj.subCountYoutube,
        subCountKick: lvObj.subCountKick
    });
}

// deletes audit-log rows older than the retention window so the Logs table can't grow without bound over weeks
export async function dbPruneLogs(retentionMs: number){
    const cutoff = new Date(Date.now() - retentionMs);
    const deleted = await logsModel.destroy({ where: { createdAt: { [Op.lt]: cutoff } } });
    if (deleted)
        console.log(`Pruned ${deleted} log rows older than ${Math.round(retentionMs / 86400000)}d.`);
}

// awaits all writes so the caller can serialize ticks; a single failure can't reject the whole batch (allSettled)
export async function dbUpdate(sessions: TimerUserSession[]){
    const results = await Promise.allSettled(sessions.map((curSession) =>
        usersModel.update(
            {
                name: curSession.name,
                accessToken: curSession.accessToken,
                subTime: curSession.subTime,
                dollarTime: curSession.dollarTime,
                slToken: curSession.slToken,
                endTime: Math.round(curSession.endTime),
                capSeconds: curSession.capSeconds,
                stopAtZero: curSession.stopAtZero,
                ignoreAnon: curSession.ignoreAnon,
                rates: curSession.rates,
                connections: curSession.connections,
                timerEvents: curSession.timerEvents,
                eventLayers: curSession.eventLayers,
                textBoxes: curSession.textBoxes,
                firesaleSettings: curSession.firesaleSettings,
                raffleSettings: curSession.raffleSettings,
                boxBoardSettings: curSession.boxBoardSettings,
                boxBoard: curSession.boxBoard,
                chatPermissions: curSession.chatPermissions,
                mysteryBoxSettings: curSession.mysteryBoxSettings,
                mysteryBoxes: curSession.mysteryBoxes,
                rayguns: curSession.rayguns,
                thunderguns: curSession.thunderguns,
                firstAid: curSession.firstAid,
                fuckYouGuns: curSession.fuckYouGuns,
                iceStaffs: curSession.iceStaffs,
                monkeyBombs: curSession.monkeyBombs,
                giveawayWinners: curSession.giveawayWinners,
                chatModes: curSession.chatModes,
                fuckedYou: curSession.fuckedYou,
                doubleTime: curSession.doubleTime,
                shields: curSession.shields,
                wonderBoxSettings: curSession.wonderBoxSettings,
                wonderBoxes: curSession.wonderBoxes,
                michelinBoxSettings: curSession.michelinBoxSettings,
                michelinBoxes: curSession.michelinBoxes,
                michelinPending: curSession.michelinPending,
                boxCategories: curSession.boxCategories,
                giftSubProgress: curSession.giftSubProgress,
                dropSettings: curSession.dropSettings,
                dropState: curSession.dropState,
                fwProductBonuses: curSession.fwProductBonuses,
                fwProductSounds: curSession.fwProductSounds,
                fwProductAlerts: curSession.fwProductAlerts,
                fwProductBanners: curSession.fwProductBanners,
                fwProductShadows: curSession.fwProductShadows,
                fwProductNames: curSession.fwProductNames,
                widgetSettings: curSession.widgetSettings,
                fwActivity: curSession.fwActivity,
                subCountTwitch: curSession.subCountTwitch,
                subCountYoutube: curSession.subCountYoutube,
                subCountKick: curSession.subCountKick,
            },
            {
                where: {
                    userId: curSession.userId,
                },
            }
        )
    ));
    for (const r of results)
        if (r.status === "rejected")
            console.log("Failed to update user in DB:", r.reason);
}
