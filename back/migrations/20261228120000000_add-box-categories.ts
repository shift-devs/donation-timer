/* eslint-disable @typescript-eslint/naming-convention */
import { MigrationBuilder } from "node-pg-migrate";

export async function up(pgm: MigrationBuilder): Promise<void> {
	// which twitch category puts which box profile in play, plus the last category seen, so a restart can tell
	// "it changed while the timer was down" from "it's the same one, leave the profile alone" (see boxCategories.ts)
	pgm.addColumn("Users", {
		boxCategories: { type: "jsonb", notNull: true, default: "{}" },
	});
}

export async function down(pgm: MigrationBuilder): Promise<void> {
	pgm.dropColumn("Users", "boxCategories");
}
