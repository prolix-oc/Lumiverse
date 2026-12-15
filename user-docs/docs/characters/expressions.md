---
title: Expressions
---

# Expressions

Expressions are visual emotion sprites that change dynamically as the conversation progresses. When enabled, the character's portrait updates to reflect their current mood — smiling when happy, frowning when upset, blushing when embarrassed.

---

## How It Works

1. You upload a set of labeled images (e.g., "happy," "sad," "angry," "neutral")
2. After each AI response, a lightweight sidecar LLM call analyzes the conversation
3. It picks the expression that best matches the character's current emotional state
4. The portrait panel updates to show that expression

The detection happens automatically in the background — you don't need to do anything during the conversation.

---

## Setting Up Expressions

### Upload a ZIP

The easiest method — prepare a ZIP file with images named after emotions:

```
expressions.zip
├── neutral.png
├── happy.png
├── sad.png
├── angry.png
├── surprised.png
├── embarrassed.png
└── thinking.png
```

1. Open the character editor
2. Go to the **Expressions** tab
3. Click **Import ZIP**
4. Select your ZIP file

The filenames (minus the extension) become the expression labels.

A ZIP can be up to 2 GiB. The ZIP's central directory, which lists the files, can be up to 2 MiB. PNG, JPEG, GIF, and WebP images can be up to 50 MiB each and 2 GiB combined after extraction. These limits also apply when importing into an expression group.

### Map from Gallery

If your expression images are already uploaded to Lumiverse's image system:

1. Open the **Expressions** tab in the character editor
2. Click **From Gallery**
3. Map each gallery image to an expression label

### Manual Setup

Add expressions one at a time:

1. Open the **Expressions** tab
2. Click **Add Expression**
3. Upload an image and give it a label

---

## Expression Config

| Setting | Description |
|---------|-------------|
| **Enabled** | Toggle expressions on/off for this character |
| **Default Expression** | Which expression to show when no detection has run yet (usually "neutral") |

---

## Display Placement

Open **Expression display options** using the expression display's **…** button, or right-click the display, and choose **Half-dock view**. On desktop, the dock sits to the right of the chat; use **Move Dock Left** or **Move Dock Right** to switch sides. On mobile, it sits above the chat.

Drag the dock's inner edge to resize it, or choose **Dock Size… → Compact**, **Medium**, or **Full**. With the resize edge focused, arrow keys adjust the size, **Shift** makes larger adjustments, and **Home** / **End** select the minimum / maximum size. Artwork stays aligned to the bottom. Use **Show Dock Background** or **Hide Dock Background** to change its backdrop.

Choose **Floating view** to return to the floating display with its saved position and size. Desktop and mobile placement, dock size, and background settings are saved independently.

---

## Expression Labels

You can use any label names you want. Common ones include:

`neutral` `happy` `sad` `angry` `surprised` `embarrassed` `thinking` `smirk` `scared` `confused` `excited` `blushing` `crying` `laughing` `serious` `flirty` `annoyed` `worried`

Use labels that match how your character naturally emotes. You don't need dozens — even 4-6 well-chosen expressions create a lively portrait.

---

## Detection Modes

Expression detection is controlled by the `expressionDetection` setting:

| Mode | Behavior |
|------|----------|
| **Auto** | Chooses expressions after each generation using the sidecar LLM or a Decision model |
| **Council** | Expression detection runs as a council tool (when council is active) |
| **Off** | No automatic detection — expressions stay on the default |

### Use a Decision model

In the character editor’s **Expressions** tab, choose **Automatic**, enable **Use Decision model to pick sprites**, and select a saved [Decision connection](../connections/decisions.md). The setting applies across your characters and uses the model saved on that connection.

On a multi-character card, the Decision model identifies who is visible at the end of the latest reply, then chooses a sprite from each of those characters’ collections using the same connection. If the visibility check fails, the current display stays in place. Single-character cards go straight to sprite selection. When the model has no suitable sprite choice, Lumiverse keeps the current sprite or uses the default.

Decision selection reads expression labels and captions from the character’s Gallery. Use descriptive labels or captions such as “red apron, leaning forward, laughing” to distinguish similar sprites or numbered filenames. Large collections are narrowed before the final choice. Set **Decision input limit (tokens)** to the effective limit of your endpoint if it differs from the default of 16,384.

If a pack’s labels repeat an independent state alongside an emotion, such as `character-clothed-joy`, `character-clothed-anger`, `character-nude-joy`, and `character-nude-anger`, Decision selection chooses the state group first and then chooses within that group. Keep the prefix and state token consistent across the pack so the grouping is detected.

---

## Tips

!!! tip "Use transparent PNGs"
    Expression images with transparent backgrounds look best — they overlay cleanly on the portrait panel regardless of the theme.

!!! tip "Keep it lightweight"
    Expression detection uses a small, fast sidecar LLM call. It adds minimal latency to generation, but if you want to eliminate it entirely, set detection to "Off."

!!! tip "Group chats"
    Each character in a group chat can have their own expression set. The portrait panel shows the currently focused character's expression.
