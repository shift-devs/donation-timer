/* eslint-disable @typescript-eslint/naming-convention */
import { MigrationBuilder } from "node-pg-migrate";

export async function up(pgm: MigrationBuilder): Promise<void> {
	// the michelin box: a third box, opened during hell's slophouse's twitch plays, whose prizes are the kitchen's
	// events. its settings and item list start empty and are filled with defaults on load (see michelin.ts).
	pgm.addColumn("Users", {
		michelinBoxSettings: { type: "jsonb", notNull: true, default: "{}" },
	});
	// unopened michelin boxes: { [twitch login]: { name, count } }, like the other box ledgers
	pgm.addColumn("Users", {
		michelinBoxes: { type: "jsonb", notNull: true, default: "{}" },
	});
	// boxes that landed and are on their way to the game, so a restart can't lose one before it runs
	pgm.addColumn("Users", {
		michelinPending: { type: "jsonb", notNull: true, default: "[]" },
	});
}

export async function down(pgm: MigrationBuilder): Promise<void> {
	pgm.dropColumn("Users", "michelinPending");
	pgm.dropColumn("Users", "michelinBoxes");
	pgm.dropColumn("Users", "michelinBoxSettings");
}
