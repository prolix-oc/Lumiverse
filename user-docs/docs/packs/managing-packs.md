---
title: Managing Packs
---

# Managing Packs

Use **Pack Browser** to install and browse packs. Use **Creator Workshop** to create, edit, and export custom packs.

---

## Viewing Installed Packs

Open **Pack Browser** to see installed packs. Filter by **Custom** or **Downloaded**, then open a pack to view its contents. Use the eye button beside a Lumia, Loom item, or Council tool to preview its text without editing it.

To edit a custom pack, select **Edit in Creator Workshop**. To customize an installed download, choose **Make editable** and confirm. This moves the same pack into **My Packs** without duplicating its items or resetting your selections.

---

## Creating a Custom Pack

1. Open **Creator Workshop**
2. Click **New Pack**
3. Open **Edit pack details** to set:
    - **Name** — Pack name
    - **Author** — Your name
4. Add items:
    - **Add Lumia** — Create a new AI persona
    - **Add Loom** — Create a narrative content block
    - **Add Tool** — Define a custom council tool
5. Save

### Creating a Lumia

| Field | Description |
|-------|-------------|
| **Name** | The persona's name |
| **Avatar** | A profile image URL |
| **Definition** | Core description of this persona |
| **Personality** | Personality traits |
| **Behavior** | How this persona interacts and gives advice |
| **Gender Identity** | Unspecified, feminine, or masculine (affects pronoun macros) |

### Creating a Loom Item

| Field | Description |
|-------|-------------|
| **Name** | Item name |
| **Content** | The text content (supports macros) |
| **Category** | Narrative style, loom utility, or retrofit |

### Creating a Loom Tool

| Field | Description |
|-------|-------------|
| **Tool Name** | Technical identifier (used in code) |
| **Display Name** | What users see |
| **Description** | What the tool does |
| **Prompt** | The instruction sent to the sidecar LLM |
| **Result Variable** | Variable name to store the result |
| **Store in Deliberation** | Whether to include in the deliberation block |

---

## Importing & Exporting

### Export

1. Select a pack in Creator Workshop
2. Click **Export**
3. The pack is saved as a JSON file with all items included

### Import

- **Install a pack:** In Pack Browser, click **Import Pack** and choose a JSON file, a URL, or a pack from Lucid Cards. It appears under **Downloaded**.
- **Import a pack to edit:** In Creator Workshop, click **Import JSON Pack** and select a JSON file. It appears under **My Packs**, ready to edit.

---

## Using Pack Content

### Selecting Lumia Items

Lumia items from packs are available as:

- **Council members** — Add them in the Council panel
- **Selected definitions** — Choose via settings for the `{{lumiaDef}}` macro
- **Random Lumia** — The `{{randomLumia}}` macro picks from all available items

### Selecting Loom Items

Loom items are selected via settings and used through macros:

- **Selected Styles** → `{{loomStyle}}`
- **Selected Utils** → `{{loomUtils}}`
- **Selected Retrofits** → `{{loomRetrofits}}`

### Using Loom Tools

Loom tools automatically appear in the council tools list and can be assigned to council members just like built-in tools.

---

## Pack Ordering

Items within a pack have a **sort order** that determines their display sequence. You can reorder items by dragging them in the editor.
