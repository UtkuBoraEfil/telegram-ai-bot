# Telegram AI Bot

[Türkçe](README.md)

A small bot that lets you chat with Gemini and Claude from Telegram. It runs on your own Cloudflare account with your own API keys. It answers you and the people you allow; nobody else can use it.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/UtkuBoraEfil/telegram-ai-bot)

## What it does

- **Chat:** Write to the bot and the model you chose answers. Each topic is a separate chat with its own history.
- **Model choice:** `/model` picks the model for each chat (Gemini or Claude).
- **Files:** Send photos (up to 5 MB), PDFs (up to 10 MB) and text files (`.txt`, `.csv`, `.md`, code files; up to 1 MB). Photos sent together are read together. The last 3 files of a chat are remembered for the next 10 messages.
- **Voice messages:** The bot turns a voice message into text, shows what it understood and answers it. This needs a Gemini key.
- **Internet search:** The model searches when it needs to and lists its sources under the answer. Works with Claude; free Gemini keys may not be allowed to search, and then the bot answers without searching.
- **Standing instructions:** `/instructions` sets an instruction for every answer (for example "keep it short").
- **Deleting:** `/delete` deletes the current chat's history, `/deleteall` all your data.

## What you need

- A Telegram account
- A free [Cloudflare](https://dash.cloudflare.com/sign-up) account
- A free [GitHub](https://github.com/signup) account
- At least one API key:
  - **Gemini:** [Google AI Studio](https://aistudio.google.com/apikey) → "Create API key". It has a free tier.
  - **Claude:** [Claude Console](https://platform.claude.com/settings/keys) → "Create Key". You need to buy credit before using it.

You do not need a terminal.

## Setup

1. **Create a bot.** In Telegram, send `/newbot` to [@BotFather](https://t.me/BotFather). Choose a name and a username ending in `bot`. Copy the token it gives you (`123456:ABC...`).
2. **Get your keys.** Create a Gemini and/or Claude key with the links above.
3. **Deploy.** Press the **Deploy to Cloudflare** button at the top of this page. Sign in to Cloudflare and GitHub. Fill in the form:
   - `TELEGRAM_BOT_TOKEN`: the token from step 1
   - `SETUP_PASSWORD`: a long password you make up; write it down
   - `GEMINI_API_KEY`: your Gemini key, or `-` if you have none
   - `ANTHROPIC_API_KEY`: your Claude key, or `-` if you have none

   Press **Deploy** and wait for it to finish. Cloudflare shows your bot's address (like `https://telegram-ai-bot.<your-name>.workers.dev`).
4. **Connect it to Telegram.** Open that address with `/setup` at the end (`https://telegram-ai-bot.<your-name>.workers.dev/setup`). Enter your password and press **Set up**. Every line should say "ok".
5. **Become the owner.** In Telegram, send `/start your-password` to your bot (for example `/start my-long-password`). The bot makes you its owner and deletes the message with the password.

You can now write to your bot. If replies look empty or broken, update Telegram.

## Letting someone else in

The person writes a message to your bot. You get a message with their name and username, and press **Allow** or **Deny**. `/users` lists the people you allowed and lets you remove them.

Everyone's chats are kept apart. Everyone uses your keys, so their usage is billed to you.

## Limiting spending

- **Daily message limit:** Each person can ask at most 200 questions a day (`DAILY_MESSAGE_LIMIT`).
- **Claude:** Set a monthly spend limit in the [Claude Console](https://platform.claude.com/settings/limits). Requests stop when your credit runs out.
- **Gemini:** The free tier costs nothing. If you turned on billing, set a monthly cap on the [AI Studio Spend](https://aistudio.google.com/spend) page; it takes effect with a delay of a few minutes.
- **Internet search** adds a fee and extra reading costs to every search. Set `WEB_SEARCH` to `off` if you do not want it.
- **Files** are sent to the model again with the next 10 questions in that chat; a long PDF makes every question dearer. On Claude each PDF page costs about 1,500 tokens: a 150-page PDF alone is 250,000 tokens, counted again for the next 10 questions. Open a new topic or use `/delete` when you are done with a file.

## Privacy

- Your chat history is stored in your Cloudflare account. Whoever sets up the bot can technically read the chats of the people they allow.
- The content of files you send is not stored; only their place on Telegram is, and they are downloaded again from Telegram when needed.
- Telegram bot chats are not end-to-end encrypted; Telegram's servers see the content.
- Google and Anthropic see what is sent to them and keep their own abuse-monitoring records. On Gemini's free tier, content may be used to improve Google's products.
- The bot's logs never contain message text, file content, tokens or keys.

The bot is for personal use. Do not run it as a public service; the Gemini and Claude terms do not allow that.

## Settings

Settings are in your GitHub copy, in the `vars` section of `wrangler.jsonc`. Open the file on GitHub, edit it with the pencil icon and save (**Commit changes**). Cloudflare redeploys the bot with the new settings within a few minutes.

| Setting | Default | What it does |
|---|---|---|
| `MODELS` | 4 models | The models in the `/model` menu. `id` is the provider's model name, `label` the name shown in the menu. |
| `DEFAULT_MODEL` | empty | The model used until a person picks one. Empty means the first usable model in the list. |
| `TITLE_MODEL` | empty | The model that writes topic titles. Empty means the first usable model in the list. |
| `HISTORY_MAX_MESSAGES` | `40` | The most earlier messages sent to the model. |
| `DAILY_MESSAGE_LIMIT` | `200` | Questions per person per day. `0` means no limit. |
| `THINKING_EFFORT` | `low` | How hard the model thinks: `low`, `medium`, `high`. |
| `RETENTION_DAYS` | `0` | Chats not touched for this many days are deleted. `0` turns this off. |
| `WEB_SEARCH` | `on` | Internet search. `off` turns it off. |

To change keys or the password: Cloudflare dashboard → **Workers & Pages** → your bot → **Settings** → **Variables and Secrets**.

## Updating

1. In your GitHub copy, open the **Actions** tab, pick **Update the bot** on the left and press **Run workflow**.
2. When it finishes, click it and open the link in its summary. You see what changed in the new version.
3. Press **Create pull request**, then **Merge pull request**. Cloudflare deploys the new version within a few minutes.

Your chats and permissions are kept. If the summary says "You already have …", you are on the latest version.

If a change you made to `wrangler.jsonc` clashes with the new version, the update stops and says why. Undo your change, run the update again, then make your change again.

If the update stops because the new version changes the update workflow itself, update by hand on your computer:

1. Clone your GitHub copy, then run `git remote add upstream https://github.com/UtkuBoraEfil/telegram-ai-bot.git` and `git fetch upstream --tags`.
2. Run `git merge --no-edit v1.2.3`, with the newest version from the original repository's tags in place of `v1.2.3`.
3. Run `git push origin main`. Cloudflare deploys the new version within a few minutes.

If the update says your copy does not share history with the original, set the bot up again with the **Deploy to Cloudflare** button and copy your settings in `wrangler.jsonc` over from the old copy.

## Troubleshooting

- **Replies look empty or broken:** Update Telegram.
- **"This bot has not been set up yet":** Do steps 4 and 5 of the setup.
- **Gemini says it is not available in your region:** Cloudflare runs the bot in a data centre near you, and Gemini may not be available from there. Add `"placement": { "region": "gcp:us-central1" }` at the top level of `wrangler.jsonc` and save.
- **"API key invalid" or "out of credit":** Check your key or credit on the provider's site, then update the key in Cloudflare.
- **Forgot the password:** Change `SETUP_PASSWORD` in the Cloudflare dashboard.

## License

[MIT](LICENSE)
