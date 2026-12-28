export const WSS_PORT = 3003;
export const WS_FORCE_SYNC_TIME = 5 * 1000;
export const WS_HB_TIME = 10 * 1000;
export const CHAT_CMD_MAX_TIME = 100 * 3600;
export const MERCH_UPDATE_TIME = 60 * 1000;
export const DB_UPDATE_TIME = 5 * 1000;
export const EVENT_TICK_TIME = 5 * 1000;  // how often the timer-event scheduler checks triggers (minute-granular)
export const LOG_PAGE = 50;
export const WS_MSG_BURST = 40;   // per-connection message burst allowance
export const WS_MSG_RATE = 20;    // sustained messages/sec before dropping (FE-loop guard)
export const CLIENT_ID: string = process.env.CLIENT_ID || "";
export const WH_PATH: string = process.env.WH_PATH || "";
export const FW_POLL_TIME = 5 * 1000;     // how often we poll the fourthwall api for new orders/donations/members
// units-sold report poll for the /fwprogress bars. this one hits fourthwall's ANALYTICS engine (an all-time
// aggregation over every order), not a plain list endpoint, and at a 5s cadence their replica pool started
// refusing us — 500 ANALYTICS_UNKNOWN_ERROR / "Error getting connection from data source ... (replica-pool)"
// on ~2% of reads. so the floor is slow, and freshness comes from the nudge below instead: the bars only need
// to move when something actually sells, which the order poll already knows about.
export const FW_UNITS_POLL_TIME = 60 * 1000;
// after an order poll sees a purchase, re-read the report this soon rather than waiting out the floor. not
// instant, because the analytics replica lags the order it just told us about — a read at 0s can still report
// the pre-purchase count, which would park a stale number on screen until the next slow tick.
export const FW_UNITS_NUDGE_TIME = 10 * 1000;
// a failed report read (their 500s, dns blips) shouldn't leave the bars stale for a whole minute
export const FW_UNITS_RETRY_TIME = 15 * 1000;
// refresh of the product-photo map the feed/alert images come from. deliberately very slow: the product list is
// the heaviest call in the api (~80kb per product, ~4mb for a 50-product shop, since every row carries its full
// html description and nine signed image urls), so polling it often would cost more than the image bytes it
// saves. the map only goes stale when the shop lists or re-photographs something, a dashboard product load
// refreshes it for free, and until then that product's first sale just falls back to the original — which the
// browser then caches, so the miss costs once, not per sale.
export const FW_THUMBS_POLL_TIME = 6 * 3600 * 1000;
export const FW_HTTP_TIMEOUT = 15 * 1000; // give up on a single fourthwall request so cycles can't hang/stack
// how many rows to ask the page-0-only lists (donations, memberships) for. they have no createdAt cursor like
// /order does, so every poll re-reads the newest page and dedups by id — which means the page has to cover
// everything that can land between two polls, because a row pushed off page 0 before we read it is never picked
// up again and that is lost timer time. a fixed 50 covered ten donations a second and paid for it every 5s
// forever, so the size adapts instead: small while it's quiet, doubling the moment a page comes back crowded.
export const FW_LIST_PAGE_MIN = 10;
// the ceiling is also the width we seed at connect. the dedup set only holds what we've read, so the window can
// never be allowed to grow past its seeded width — otherwise widening would expose rows older than the baseline
// and re-emit historical donations as new ones.
export const FW_LIST_PAGE_MAX = 50;
// consecutive uncrowded polls before creeping the size back down: a minute at FW_POLL_TIME, so a lull inside a
// donation train doesn't shrink the page right before the next wave.
export const FW_LIST_QUIET_POLLS = 12;
// active-sub/sub-point snapshot poll: the resolution at which a lapsed sub shows up on stream. one cheap
// helix call, and 60 requests/min is a fraction of twitch's per-client budget. what makes this cadence
// affordable on our side is that the poller only broadcasts when the numbers actually move (see
// platforms/twitchSubs.ts) — otherwise every tick would push the whole settings payload to every open
// browser source.
export const TWITCH_SUBS_POLL_TIME = 1 * 1000;
// consecutive failures back off instead of retrying every 5s forever: over a months-long marathon a dead
// credential would otherwise be ~17k failed token requests a day, which is noisy and invites throttling.
// indexed by consecutive failure count, and it stays at the last entry from there on. the early steps are
// deliberately short — a counter advertised as live within 5s shouldn't go half a minute stale over one
// dropped request — and the cap is 5m rather than longer because it doubles as the recovery latency: an
// outage that heals on its own (twitch down and back) isn't noticed until the next attempt. 5m still cuts a
// dead credential to ~288 requests a day from ~17k, and a re-authorize restarts the poller immediately
// rather than waiting out the backoff.
export const TWITCH_SUBS_FAIL_BACKOFF_MS = [5 * 1000, 10 * 1000, 30 * 1000, 60 * 1000, 2 * 60 * 1000, 5 * 60 * 1000];
// how many consecutive failures before the operator gets pinged. counted rather than timed, so it lands ~2min
// in with the ladder above: long enough that a blip stays quiet, short enough that a credential which died at
// 3am on day 40 doesn't go unnoticed.
export const TWITCH_SUBS_ALERT_AFTER = 5;
// the streamer's twitch category (platforms/twitchCategory.ts). changes normally arrive as an event; this read is the
// safety net for one that was missed.
export const TWITCH_CATEGORY_POLL_TIME = 60 * 1000;
// for this long after an event, a read is ignored: helix can still be answering with the old category
export const TWITCH_CATEGORY_SETTLE_MS = 3 * 60 * 1000;
// kick channel point redemptions (platforms/kickPoints.ts). each poll is two small requests per chosen reward; kick
// publishes no rate limit, so it's kept to what still feels prompt for a one minute reward.
export const KICK_POINTS_POLL_TIME = 5 * 1000;
export const KICK_POINTS_FAIL_BACKOFF_MS = TWITCH_SUBS_FAIL_BACKOFF_MS;
export const KICK_POINTS_ALERT_AFTER = 5;
export const LOG_RETENTION_MS = 30 * 24 * 3600 * 1000; // keep ~30 days of audit-log rows, prune older
export const LOG_PRUNE_TIME = 6 * 3600 * 1000;         // how often to prune old log rows
export const ALLOWED_USERS: Array<String> = ["shift", "aaronrules5", "darkrta", "the_ivo_robotnik", "yoman47", "lobomfz"];
