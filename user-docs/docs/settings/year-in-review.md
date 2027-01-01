# Your year in Lumiverse

Open **Settings → Year in Review**, choose a year, and select **Unwrap my year**.
The page defaults to your most recent completed year with saved chat activity.
The current year is available in the picker as a year-to-date review and is selected
by default if you have no completed recap. **Try a demo** opens a preview with
fictional statistics, even if you have no saved chats yet.

Chapters advance automatically with a live progress bar at the top—press **Pause**
in the header (or the **Space** bar), hold down on the stage, or interact with any
chart or badge to pause at your own pace. You can also use **Next chapter**, the
chapter bars at the top, the left/right arrow keys, or a horizontal swipe to move
through the story. Select a month in the activity chart to see its message count.
On the longest-chat chapter, switch between **Most messages** and **Longest span**.
The token chapter includes a monthly chart plus a playful **Estimated API Tab**
calculated from bundled public per-token rates; the rhythm chapter shows your
longest sending streak, busiest day and peak hour. Tap an earned badge to reveal
its milestone.

The last chapter assembles a **1080 × 1440 PNG** in four selectable colorways
(**Obsidian**, **Lavender**, **Solar**, and **Emerald**). Its preview is the actual
image you save. **Save PNG** downloads it; supported browsers also offer
**Share PNG** through the device's share sheet. Character and model names are off
by default, and the estimated API cost banner can be toggled on or off. Message
text and chat titles are never included. Nothing is shared automatically.

The review is calculated from dated messages still saved in your account:

- Message totals include your messages and character replies. Imported history,
  separate branches, and messages hidden from context (for example, by a memory
  extension) count as saved history. Deleted messages, temporary chats, greetings,
  injected messages, and system messages do not. The review reads stored history
  directly without running extension interceptors or assembling a model prompt.
- Favorite characters are ranked by saved character replies. Group replies count
  for the character recorded as their speaker. Missing character attribution is
  not guessed from the message text.
- Models are ranked by saved reply versions, including alternates. Replies without
  recorded model information are reported separately.
- Tokens add recorded input and output usage for saved reply versions, including
  alternates and hidden messages. Input reflects context actually sent to the
  model, including repeated context and any extension compaction at generation
  time. It is not a fresh estimate of the uncompressed chat transcript. Older
  output counts may come from a tokenizer. The chapter shows how many versions
  have full, partial, or missing token data. If an extension deletes or overwrites
  stored messages or usage, the review cannot recover the original data.
- Estimated API costs use a bundled snapshot of public per-token rates across
  OpenRouter, Anthropic, DeepSeek, Moonshot (Kimi), OpenAI, Google Gemini, xAI,
  Z.ai, Qwen, Mistral, Meta Llama, and common creative models. When a gateway
  records exact request cost or prompt-cache hit counts in message usage metadata,
  those are honored; when model names were not recorded, a clearly labeled mid-tier
  benchmark is shown instead. Deleted history, overwritten continuations, and
  missing usage cannot be reconstructed—this is a playful estimate, not an invoice.
- Streaks count consecutive local calendar days when you sent a message. Peak
  hour uses your sent messages. Busiest day counts both sides of the conversation.
  Ties use the earliest date/hour. A year boundary starts a new streak.
- Badges are milestones from your own history: seven consecutive sending days,
  ten characters, 100 alternates, 100,000 recorded output tokens, at least 20% of
  your sent messages from midnight to 5 AM, or five models. They do not claim a
  percentile or compare you to other users.
- Swipes mean saved, nonempty alternate replies, rather than taps on navigation
  arrows. Deleted alternates cannot be counted. An alternate without its own date
  uses the original message date.
- Longest chats use messages in the chosen year. The recorded time span is the
  gap between the first and last message, rather than active time spent chatting.
  Exact dates and times appear in your device's time zone.

Calculations run locally on your Lumiverse server. This feature does not call an
external pricing, AI, or analytics service.
