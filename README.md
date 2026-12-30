# Bounty Hunter bot (first draft)

Always-on clan activity for Myriad: a new boss bounty every Monday, players post
drops, admins approve with a reaction, points go to a wallet (spendable in a shop)
and to "earned" (leaderboards). Runs as **Myriad Events Bot** next to whichever
event bot (bingo / drop race) is live.

## How it works

| Where | What happens |
|---|---|
| **Bounties** tab | The **list** of bounties (one row each, same boss may appear twice with different tasks). Each `Part` cell = one requirement. `Week Of` is optional: empty = random order; a Monday date forces that bounty that week. |
| Monday, random hour (UTC) | Bot picks the week's bounty: a player's pick, else a forced `Week Of` row, else a **random** active row whose boss was not used in the last `Repeat_Cooldown_Weeks` weeks (default 8; if all are cooling down, the one used longest ago). It posts it in `Board_Channel_ID`, pins it, and writes the week into the **History** tab. The previous one closes (or stays open `Late_Claim_Hours` longer). |
| **History** tab (bot) | One row per week: a full copy of the bounty that went up, its code word, post time, and `Chosen By` for picks. A row with no `Posted At` = a pick waiting for Monday. |
| Pick next week's bounty | A Shop item with **Delivered How = `pick`**. The buyer chooses from `Pick_Options` (default 20) random eligible bounties, sees parts + points, confirms, then pays. 1 per week (the bot keeps that stock, the Stock cell is ignored). Public note pings the buyer but keeps the boss secret until Monday; the shop admin channel gets an info post (nothing to deliver). Undo = delete the History row + `/bhgive` the points back. |
| `Submissions_Channel_ID` | Player posts a screenshot **with the item name in the message**. An approver reacts with `Approve_Emoji` (✅). Bot reacts 🎯 and replies with progress. |
| All parts done | Claim: first player gets `First Points`, later players `Later Points` (one claim per player). |
| 72 h with no claim | First claim × `Multiplier` (judged by when the finishing screenshot was **posted**). |
| `Awards_Channel_ID` | Claim announcements, multiplier alerts, monthly top 3 on the 1st. |
| `/bhbuy` | Player buys; the sheet checks wallet + stock; admins get a ping in `Shop_Admin_Channel_ID` and react ✅ when delivered. |
| Prize wheel | A Shop item with **Delivered How = `wheel`**. Buying it picks a prize (weights in the **Wheel** tab) and spins it in `Wheel_Channel_ID` (empty = the submissions channel): one message edited ~10 times over ~14 s. Points prizes go straight to the wallet; item prizes ping the admin channel like a purchase. |
| Donate to clan | A Shop item with **Delivered How = `donate`**. **Cost = the minimum** (points). The player types an amount and a message; the points are removed, the message goes to `Shop_Admin_Channel_ID` and is saved in the Purchases tab. |
| Gift to a clannie | A Shop item with **Delivered How = `gift`**. **Cost = the minimum** (points). The player chooses a member, an amount and an optional public note. Limit per sender: `Gift_Weekly_Limit` points per week, Monday 00:00 UTC (optional Settings row, default 25, 0 = off). Posted in the submissions channel (no ping) and the admin log; the receiver gets a DM (if DMs are closed, the post pings them instead). Gifts can be spent but never count as earned. |
| Shop extras | Added by `setupBountyHunter` as Shop rows with **Active = FALSE**; set Active to switch each one on. Points from these never count as earned. |
| Clan goal | **Delivered How = `goal`**. Item = goal name, **Cost = donated points needed**. Not for sale: it shows a progress bar in `/bhshop`, and donations fill it from the moment it is switched on (`Clan_Goal_Base` in Settings is bot-managed). When reached it is announced and restarts. |
| Sponsor this bounty | **Delivered How = `sponsor`**. **Cost = minimum**, `Sponsor_Max` = maximum (default 50). Points go in the current bounty's pot until its first claim. First claimer wins it; refunded if the bounty closes unclaimed. |
| Bounty duel | **Delivered How = `duel`**. **Cost = minimum stake**, `Duel_Max_Stake` = maximum (default 25). The opponent has 24 hours to accept. First of the two to claim takes both stakes; otherwise both are refunded. One open duel per player. |
| Code word | **Delivered How = `codeword`**, fixed Cost. The buyer's word + 2 digits added at posting is used for the next Monday bounty. Stored in `Next_Code_Word`; admins can change or clear it. |
| Winner's emoji | **Delivered How = `emoji`**, fixed Cost. The bot adds it to the buyer's approved submissions for 30 days. |

### Part cells
- `Kerapac` → any drop of that boss (boss names come from the **Drops** tab)
- `Spider leg top, Araxxi's eye` → any one of these
- `2 of: Kerapac, Nex` → any 2 **different** items, mixed from both bosses

### Commands (all start with `bh`)
Players: `/bhbounty` `/bhme` `/bhtop` `/bhshop` `/bhbuy` `/bhpast` `/bhhelp`
Admins (Approvers tab or Manage Server): `/bhvoid` `/bhgive` `/bhpost` `/bhreload`

### Points
Everything is logged in the **Points** tab, one line per change. Wallet = sum of
all lines. Earned = all lines except shop purchases, wheel lines (type `wheel`), donations, gifts, sponsor pots and duels. Leaderboards use Earned.
Fix mistakes with `/bhvoid` (undo an approval) and `/bhgive` (± points) — never
by editing the grey tabs.

### Big GP prizes (prizes.js)
Both are paid **in game by an admin**: the bot announces the winner in the awards
channel, posts a "trade it, then react ✅" note in the shop admin channel, and
records the win as a **0-point Points row of type `gp prize`** (so it is never
paid twice). All Settings rows are optional; amounts are in **millions of GP**.

| Setting | Default | Meaning |
|---|---|---|
| `Grand_Bounty_Prize` | 150 | GP for the first finisher of a Grand Bounty. `0` = off. |
| `Grand_Bounty_Min_First_Points` | 100 | Used only when the Bounties tab has NO `Grand Bounty` column: a bounty is a Grand Bounty when its First Points are at least this. |
| `Grand_Bounty_Rollover` | 50 | Added to the next Grand Bounty when one closes with nobody finishing it. |
| `Grand_Bounty_Max` | 300 | The prize never grows past this. |
| `Monthly_Draw_Prize` | 100 | GP drawn on the 1st of the month. Every claim in the month = 1 ticket, any tier. `0` = off. |
| `Grand_Bounty_Since`, `Monthly_Draw_Since` | bot | Written on first start (ms). Older bounties/claims don't count. |

The pot is worked out from History + Points, nothing else is stored: it resets
to the base after a win (or any claim), and grows only once a Grand Bounty has
**closed** unclaimed. The draw runs together with the monthly top-3 post.

**Choosing Grand Bounties yourself:** add a `Grand Bounty` column to the Bounties
tab (or rerun `setupBountyHunter`, which adds it with tick boxes) and tick the
bounties you want. Once the column exists, ONLY ticked bounties are Grand Bounties,
whatever their points. The tick is copied into History when a bounty goes up, so
unticking later does not change a week that already ran. Delete the whole column to
go back to the First Points rule.
Voiding the winning claim does **not** undo the prize: delete its `gp prize`
row by hand if the GP should not be paid (the next first claim then wins it).

## Setup

1. **Sheet back end**: open the sheet → Extensions → Apps Script → replace the code
   with `gas/Code.gs` → Save → run `setupBountyHunter` (adds the Drops tab) →
   Deploy → New deployment → Web app, *Execute as: Me*, *Who has access: Anyone*
   → copy the `/exec` URL.
2. Put that URL in `.env` as `SHEET_URL` (local) or `fly secrets set SHEET_URL=…` (Fly).
3. The bot needs, in the bounty channels: View, Send Messages, Read History,
   Add Reactions, Manage Messages (to pin), Embed Links.
4. Local test: `npm install` then `npm start`. Tests: `npm test`.

### Sharing the Discord application with the event bots
This bot never bulk-overwrites commands; it only adds/updates `bh*` ones and
re-adds them every 5 minutes, because the bingo/drop-race bots wipe all
commands when they start. So `/bh` commands can vanish for up to 5 minutes
after an event bot restarts. Unlike the two event bots, this one is MEANT to run
at the same time as them.

### Updating the Apps Script later
Deploy → Manage deployments → ✏️ → Version: **New version** → Deploy (same URL).

## Tidy channels

| Setting | Default | Meaning |
|---|---|---|
| `Cleanup_After_Days` | 7 | The bot deletes its own small messages (claim announcements, ×multiplier alerts, gift notes, duels, wheel spins, replies) after this many days. Pinned messages, bounty posts, Grand Bounty wins, monthly draws, monthly top 3 and clan goals stay. `0` = off. |
| `Bounty_Compact_After_Days` | 14 | Days after a bounty closes until its post shows the claimers on one line. `0` = never. |
| `Bounty_Delete_After_Days` | 30 | Days after a bounty closes until its post is deleted (`/bhpast` still shows it). `0` = never. |

A closed bounty post is always short: who claimed first, any Grand Bounty / sponsor
result, and "Claimed by (n)". The cleanup runs 2 minutes after start and then every
hour, looking at the newest 500 messages of the board, awards, submissions and wheel
channels. Players' own messages are never touched.

## Role pings

| Setting | Default | Meaning |
|---|---|---|
| `Bounty_Ping_Role_ID` | empty | Role pinged when a new bounty goes up (Grand Bounties say so in the ping). Empty = no pings at all. Right-click the role → Copy Role ID. |
| `Ping_On_Multiplier` | FALSE | TRUE = also ping the role when the ×multiplier switches on. |
| `Ping_On_First_Claim` | FALSE | TRUE = also ping the role when someone claims the bounty first. |

The ping is a line above the post. When a bounty closes, the bot removes that line
from its post (editing never pings again). The role must be mentionable, or the bot
needs "Mention @everyone, @here and All Roles" in the board/awards channel.

## Self-service role

| Setting | Default | Meaning |
|---|---|---|
| `Closed_Bounties` | empty | History Week Of dates (e.g. `2026-11-16`, comma separated) of posted bounties to shut: no claims, hidden from /bhbounty and /bhpast, but they still count as that week's post (no early new bounty). For test bounties. |
| `Role_Message` | empty | Link to a message (right-click → Copy Message Link). Reacting on it with `Role_Emoji` gives the `Bounty_Ping_Role_ID` role; removing the reaction takes it away. Any message works, e.g. the clan announcement. Several messages: put the links in the same cell separated by commas (or spaces / new lines); someone who reacted on two keeps the role until both reactions are gone. |
| `Role_Emoji` | 🎯 | The emoji to react with. The bot adds it to the message itself, so players only click it. |

The bot needs the **Manage Roles** permission, and its own highest role must be above
the Bounty Hunter role. The role message is never removed by the channel cleanup.

## Citadel cappers raffle (separate feature, `caps.js`)

Entries are **manual** (since 23 Dec 2026; RSClanTrack and the Citadel Tracker bot are no longer used to count anyone).

- Players post a **screenshot** of their cap in the cappers channel (`Cap_Log_Channel_ID`). A post without an image does not count, even with a 👍: the bot reacts 📷 on it (needs *Add Reactions*).
- An admin (anyone in the Approvers tab, or with *Manage Server*) gives it a 👍 (any skin tone): from then on it counts.
  Removing the 👍 (or deleting the message) takes it off again.
- **Two accounts:** one screenshot per account, with the account name as text (`Account2`, `Account2 capped!`). Only names on the official clan member list are
  recognised (read every 6 hours, kept in `Cap_Members`); with any other text the post counts as one without a name. Reminders check one account.
- Without a name in the text: one entry per person per week, listed under the RuneScape name they gave the bot in DM (`name Zezima`, no reminder needed; Settings `Cap_Names`), else their **server nickname**.
  If the two look different, the list in the channel shows both, so an admin can spot a mistake. A new name does not move an existing streak.
- An entry counts for the week it was **posted** in. Weeks run reset → reset; the reset time is
  RSClanTrack's guess (read from the clan page every 6 hours, default Fri 21:57 UTC).
- A 👍 given up to 3 days after the reset on an entry from last week still counts for last week.
- The bot re-reads the channel a few seconds after any 👍 change, and every 10 minutes.

**Citadel board (`caps-status.js`, ON when `Cap_Status_Channel_ID` is set):** the list then comes from **RSClanTrack**, plus
approved screenshots (📷) for people it missed. The board shows last week's cappers, what the citadel needs and this week's cappers, in that order;
the raffle, Copy names and the Cappers tab all use that same list. Citadel Tracker and Adventurer's Log stay comparison only.
The lists are picture cards (`caps-card.js`; the raffle wheel uses the same colours) with normal text and a **Post a screenshot** button below.
**Are my caps tracked?** (card, reminder DM and the #capping-entries message) links to the clan forum post about the in-game setting: `HELP_URL` in `caps.js`.
Each name shows its **streak** 🔥 = weeks in a row on that list (`caps-streaks.js`), counted from the first citadel week of 2027 on (reset of about 1 January), also while the board is off.
**Record:** this week's card shows the most cappers in one week since the bot started counting, December 2026 (it never resets; `Cap_Week_Counts`).
**Streak freeze:** a Shop row with Delivered How = `freeze`. The buyer needs a streak of 2+; it is spent by itself in the first missed week (bought before that week's reset):
the streak stays the same (+0). A late 👍 for that week gives it back. Spent freezes are kept in `Cap_Streaks`.
A missed week without a freeze resets it, and so does a changed RSN; weeks the bot itself did not see are skipped.
`/caps add` and `/caps remove` (Manage Server only) put a name on the list by hand (✍️), for this week or for last week until its raffle is drawn.
Who added or removed what is in the **Cap Log** tab (time, admin, action, player, week); the bot itself uses `Cap_Added` (last 8 weeks). Names from RSClanTrack or a screenshot can't be removed.
**Cap reminders (`caps-remind.js`):** 🔔 **Remind me to cap** on the board, or `/capreminder`. The player answers a DM with their RuneScape name (asked once), their current time
(Discord doesn't share time zones) and a weekly day + time; the bot then sends a DM only if they are not on the cap list yet. In DM: `stop`, `now 14:35`
(clock changed), `name <RuneScape name>`, or a new day + time. `/capreminder` is admin-only until `Cap_Player_Reminders_Open` = `TRUE`.
`/citadel` (only visible with Manage Server; for a citadel owner without it, add them to `Cap_Owner_IDs` **and** allow them in Server Settings → Integrations → the bot → `/citadel`) opens a form with the needs text; saved empty = a general "any resource helps" message.
In that form you also pick which **resources are open**: the others turn grey on the card; none picked = all open. The choice stays until it is changed.
Icons: `assets/resources`, from the RuneScape Wiki (CC BY-NC-SA 3.0), © Jagex.
A weekly DM asks the people in `Cap_Reminder_IDs` to check the list, screenshots, raffle and needs.

**Automatic comparison log (`caps-auto.js`, not used for the raffle):** every 30 minutes the bot also
reads RSClanTrack's roster and the Citadel Tracker bot, and keeps one message per week in
`Cap_Auto_Channel_ID` (default the old admin channel `1582649847310327930`, `off` = disabled) listing every
name with `R` (RSClanTrack) / `T` (Citadel Tracker) / `M` (manual 👍) marks, to see which automatic
source is reliable enough to replace manual entries later. State: `Cap_Auto_Week_State`, `Cap_Auto_Last_Week` (bot-written).

**4th source, Adventurer's Log (`caps-adv.js`, the `A` mark):** reads every clan member's public log, one player
at a time (20 seconds to 5 minutes apart, it adjusts itself), around the clock. A full pass takes hours. Jagex answers 404 both for a hidden log and when the bot goes too fast, so the bot
double-checks 404s against a player who works and slows down by itself. `A➖` = that log can't be read (not "didn't cap").
Optional settings: `Cap_Adventurers_Log` (`off` = disabled), `Cap_Clan_Name` (default `Myriad`, needs a bot restart).
`Cap_Adv_Log` is written by the bot.

**Pinned:** this week's live message and last week's Final (with the draw button). When a week ends,
the week before that is unpinned. The bot needs the *Pin Messages* (or *Manage Messages*) permission in that channel.

**Sheet record (Cappers tab):** one row per week: Status (live → final), start, end, how many, all names,
raffle winners. The live row updates whenever an entry is approved; at the reset it becomes `final` and
stays as a fixed record. The tab is created automatically (needs the new `gas/Code.gs` deployed).

**Raffle:** the Final message has a **🎲 Draw winner** button (admins only). Each click draws one
winner at random and posts it in the channel; earlier winners of that week are left out, so you can
click again for a 2nd / 3rd prize.

**Admin command `/caps`** (needs Manage Server):
- `/caps list` — re-reads the channel now and shows this week's list (only you see it).
- `/caps draw` — same as the button (last finished week); `week: This week so far` draws from the running week.

| Setting | Value |
|---|---|
| `Cap_Log_Channel_ID` | The cappers channel: entries AND the bot's list / wheel / winners (right-click the channel → Copy Channel ID). **Empty = feature OFF.** |
| `Cap_Status_Channel_ID` | The citadel board channel. **Empty = board OFF** (raffle uses 👍 screenshots only). Needs `Cap_Auto_Channel_ID` not `off`. The bot needs View Channel, Send Messages, Attach Files and Read Message History there. Must be a different channel than `Cap_Log_Channel_ID` (where players post screenshots). |
| `Cap_Owner_IDs` | Citadel owner(s): people and/or roles (IDs, comma separated) who may use `/citadel`, besides Manage Server. |
| `Cap_Reminder_IDs` | People (user IDs, comma separated) who get the weekly check DM. Empty = no DMs. |
| `Cap_Reminder_Time` | Day and time of that DM, 24-hour clock, **UTC**, e.g. `Saturday 12:00` (the default). |
| `Cap_Status_Messages`, `Cap_Citadel_Needs`, `Cap_Reminder_Sent`, `Cap_Streaks`, `Cap_Added`, `Cap_Player_Reminders`, `Cap_Names`, `Cap_Members`, `Cap_Week_Counts` | Written by the bot. Don't edit. |
| `Cap_RSClanTrack_Clan_ID` | The number in the RSClanTrack clan URL, only used to read the weekly reset time. Optional, default `3313` (Myriad). |
| `Cap_Week_State` | Written by the bot (this week's list). Don't edit; delete the value to start fresh. |
| `Cap_Last_Week` | Written by the bot (last finished week + its raffle winners). Don't edit. |
