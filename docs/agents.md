---
description: Set up Agent access step by step, so that AI agents on your Mac can search your Memory and add papers to it.
icon: octicons/hubot-16
---

# Agent access

**Agent access** lets AI agents that run on your Mac (Claude Code, Codex, Cursor, OpenCode, Oh-My-Pi) search your Memory, add papers to it, and keep a bibliography for each of your project folders. It is off by default, and you allow each agent yourself.

It is not a cloud service. PaperMemory has no server: agents reach your Memory through a connection on your own Mac. But the agents you allow can read your whole Memory, and they may send what they read to the company that runs their AI model. They cannot read your settings, your Gist token or your backups. See [Privacy](#privacy).

??? info "How it works, in three parts"

    1. **PaperMemory**, in your browser, holds your Memory.
    2. While Agent access is on, your browser starts a small helper program, the **Native host**. It waits for agents.
    3. Your agent starts PaperMemory's tools (an **MCP server**), which talk to the Native host.

    Step 1 puts the helper and the tools on your Mac. Step 2 lets your browser start the helper. Step 3 lets an agent in.

## Before you start

You need:

- **A Mac.** Windows and Linux are not supported yet.
- **Chrome or Firefox.** Brave, Edge and Chromium may work, but they are not tested.
- **PaperMemory** with Agent access: its options page has an **Agent access** section in the left column, between Sync and Keyboard shortcuts.
- **Node.js 18 or newer.** To check, open the Terminal app (press ++cmd+space++, type `Terminal`, press ++enter++), then type this and press ++enter++:

    ```sh
    node -v
    ```

    It prints a version such as `v22.11.0`. The first number must be 18 or more. If it says `command not found: node`, or the number is lower, install the LTS version from [nodejs.org](https://nodejs.org), or run `brew install node` if you use Homebrew. Then open a new Terminal window.

- **An agent**, installed and working: Claude Code, Codex, Cursor, OpenCode or Oh-My-Pi.

What is tested:

| | Status |
| --- | --- |
| macOS, Chrome and Firefox | Tested |
| macOS, Brave, Edge, Chromium | Best effort: set up by `install`, not tested |
| Claude Code, Codex, Cursor, OpenCode, Oh-My-Pi | Registered by `install`; project detection verified on Oh-My-Pi only, the others are best effort |
| Windows, Linux | Not supported yet |
| Snap or Flatpak browsers, browsers where policy blocks native messaging, ChromeOS | Not supported |

## Step 1: Install the agent tools

You do this once per Mac, in the Terminal. On this page, `~` means your home folder, for example `/Users/you`.

1. Copy this line, paste it into the Terminal and press ++enter++:

    ```sh
    npx -y papermemory-mcp install
    ```

    `npx` comes with Node.js. It downloads PaperMemory's agent tools and runs their installer. `-y` lets it download without asking first.

2. Choose your agents. The installer lists the agents it finds on your Mac, all ticked:

    ```text
    ◆  Register PaperMemory with which agents? (Space toggles, Enter confirms)
    │  ◼ Claude Code
    │  ◼ Codex
    │  ◼ Cursor
    └
    ```

    Press ++enter++ to register PaperMemory with all of them. To leave an agent out, move to it with the arrow keys and press ++space++ to untick it, then press ++enter++. ++esc++ or ++ctrl+c++ stops the installer before it changes anything.

    It only lists the agents it finds:

    - Claude Code and Codex, when their `claude` and `codex` commands work in this Terminal.
    - OpenCode, when the `opencode` command works or the `~/.config/opencode` folder exists.
    - Cursor, when the `~/.cursor` folder exists (Cursor creates it the first time it runs).
    - Oh-My-Pi, when the `omp` command works or the `~/.omp` folder exists.

3. Read what it prints. A typical run, with Codex unticked, looks like this:

    ```text
    ┌  papermemory-mcp 0.1.4
    │
    ◇  Register PaperMemory with which agents? (Space toggles, Enter confirms)
    │  Claude Code, Cursor
    │
    ◆  Installed the PaperMemory host in /Users/you/.papermemory/bin
    │
    ◆  Wrote the host manifest for Chrome and Firefox
    │
    ◆  Registered PaperMemory with Claude Code
    │
    ◆  Registered PaperMemory with Cursor
    │
    ◆  Installed the papermemory and papermemory-setup skills in ~/.agents/skills and ~/.claude/skills
    │
    ◇  Next steps ─────────────────────────────────────────────────────────╮
    │                                                                      │
    │  1. Enable the PaperMemory extension in your browser, or reload it.  │
    │  2. In PaperMemory's options, section Agent access, turn on          │
    │     "Enable Agent access" in Chrome and Firefox.                     │
    │  3. Start a new agent session.                                       │
    │  4. Ask the agent to "connect to PaperMemory".                       │
    │                                                                      │
    ├──────────────────────────────────────────────────────────────────────╯
    │
    └  PaperMemory's agent tools are installed
    ```

    The next steps are the rest of this guide. If a line starts with `Could not register with` or `Left`, see [Troubleshooting](#in-the-terminal).

!!! tip "Two options"

    - `npx -y papermemory-mcp install --yes` registers every agent it finds, without asking.
    - `npx -y papermemory-mcp install --dry-run` prints what it would do, and changes nothing.

    Run without a terminal, for example by an agent, the installer asks nothing and prints plain lines: it registers no agent unless you add `--yes`.

### What the installer creates

| Where | What it is |
| --- | --- |
| `~/.papermemory/bin/` | A copy of the agent tools: `papermemory-mcp`, which agents start, and `papermemory-host`, which browsers start. Browsers and agents only run this copy. |
| `~/.papermemory/salt` | A random secret, used to recognize your project folders. Keep it private. |
| `~/.papermemory/install.json` | The list of everything the installer did, used to update and uninstall. A plain uninstall keeps `salt` and `clients/` next to it. |
| `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/org.papermemory.agent.json` | Tells Chrome where the Native host is. The same file goes in `Mozilla/` for Firefox, and in the folders of Brave, Edge, Chromium and Chrome for Testing. Only for the browsers whose folder exists. |
| Claude Code, Codex | A user-wide `papermemory` server, added with `claude mcp add` and `codex mcp add`. |
| Cursor | A `papermemory` entry in `~/.cursor/mcp.json`. |
| OpenCode | A `papermemory` entry in `~/.config/opencode/opencode.jsonc` (or in `opencode.json` if that is the file you have). A later install keeps using the same file, as long as it is there. |
| Oh-My-Pi | A `papermemory` entry in `~/.omp/agent/mcp.json`. |
| `~/.agents/skills/` and `~/.claude/skills/` | Two skills, instructions that agents read: `papermemory` (how to use PaperMemory) and `papermemory-setup` (how to help you fix the connection). If the two folders are one (one links to the other, or both to a third), each skill is written once. Their header says `managed-by: papermemory-mcp`: that is how a later install or uninstall recognizes them, along with unchanged copies of earlier versions, which did not have that line. Any other skill file is left alone, even where an earlier install wrote one. |

Later, the agent tools add `~/.papermemory/clients/` (one key per agent you allow), `~/.papermemory/sock/` (where agents find connected browsers) and `~/.papermemory/logs/` (which program ran, operation names and outcomes; never paper contents or keys).

The installer leaves everything else alone: other entries in your agents' settings (with their comments and layout), and skill files you wrote yourself. It never changes a settings file it cannot read whole.

### Check the install

Check that your agent knows PaperMemory:

=== "Claude Code"

    ```sh
    claude mcp list
    ```

    The list has a line that starts with `papermemory:`.

=== "Codex"

    ```sh
    codex mcp list
    ```

    The list has a `papermemory` entry.

=== "Cursor"

    ```sh
    cat ~/.cursor/mcp.json
    ```

    The file has a `papermemory` entry under `mcpServers`.

=== "OpenCode"

    ```sh
    cat ~/.config/opencode/opencode.jsonc
    ```

    The file (or `opencode.json`) has a `papermemory` entry under `mcp`.

=== "Oh-My-Pi"

    ```sh
    cat ~/.omp/agent/mcp.json
    ```

    The file has a `papermemory` entry under `mcpServers`.

Then check the tools themselves:

```sh
~/.papermemory/bin/papermemory-mcp libraries
```

It prints `[]`: the list of connected browsers, which stays empty until Step 2.

## Step 2: Turn on Agent access

1. Open PaperMemory's options page: click the PaperMemory icon in the toolbar (in Chrome, it may be under the puzzle-piece icon), click the gear (or press ++p++), then click **All options**.
2. In the left column, click **Agent access**.
3. Turn on **Enable Agent access**.
4. Your browser asks for new permissions:

=== "Chrome"

    Chrome asks to let PaperMemory "Communicate with cooperating native applications" and "Display notifications". Click **Allow**.

    After a moment, the options page closes and opens again by itself: Chrome restarts PaperMemory once, so that it can use the new permission. Click **Agent access** in the left column again. Paper tabs that were already open lose PaperMemory's features until you reload them.

    Brave, Edge and Chromium should behave like Chrome (not tested).

=== "Firefox"

    Firefox asks to let PaperMemory "Exchange messages with programs other than Firefox" and "Display notifications to you". Click **Allow**.

The first permission lets your browser start the Native host. The second lets PaperMemory show a system notification when an agent asks for your OK (see [Allow the agent](#allow-the-agent)). If you refuse, Agent access turns itself off ("Permission refused"). If the browser asks only about notifications, because you allowed the first permission before, refusing keeps Agent access on: PaperMemory then shows no notification, only the badge, the banner, the cards and the red dot. On macOS, notifications also need your browser to be allowed in System Settings → Notifications.

Within a few seconds, a status line appears under the switch. **Connected** means it works. Agents can reach your Memory only while this browser is running.

Check it from the Terminal too:

```sh
~/.papermemory/bin/papermemory-mcp libraries
```

It now prints one entry, like this one:

```json
[
  {
    "libraryId": "3f9a1c2e-7b4d-4e1a-9c3b-2d5e6f7a8b9c",
    "label": "Chrome · 3f9a1c",
    "browser": "Chrome",
    "protocolMin": 1,
    "protocolMax": 1,
    "recommendedToolsVersion": "0.1.4"
  }
]
```

Agents call this a **library**: the Memory of one browser profile where Agent access is on. Its label is the browser's name and the first six characters of its id.

This check shows that the agent tools are installed and that your browser is connected. It says nothing about your Memory, not even how many papers it holds: PaperMemory tells that only to the agents you allow (Step 3).

### What the status line means

| Status | Meaning | What to do |
| --- | --- | --- |
| Connected | Your browser started the Native host. Agents can reach this Memory. | Go to Step 3. |
| Connected, then "Update available: ..." | A newer version of the agent tools is available. Yours still work. | See [Update](#update). |
| PaperMemory agent tools not installed | Your browser could not start the Native host. | Run `npx -y papermemory-mcp install`. If you already did, see [Troubleshooting](#in-the-options-page). |
| PaperMemory agent tools outdated | The agent tools are too old for this version of PaperMemory. | Run `npx -y papermemory-mcp@latest install`. |
| PaperMemory is older than the agent tools | The extension is too old for the agent tools. | [Update the extension](#in-the-options-page). |
| Permission refused | You refused the browser's permission. The switch turned itself off. | Turn it on again, and click Allow. |
| No status line | PaperMemory is still connecting. | Wait a few seconds. |

## Step 3: First use

### Start a new agent session in your project folder

Agents load PaperMemory's tools when they start. An agent you started before Step 1 does not have them: quit it and start a new session.

Start it from your project's folder, because that folder becomes the project (see [Projects](#projects)). For example, with Claude Code, `cd` moves the Terminal into the folder, then `claude` starts the agent there:

```sh
cd ~/research/protein-lm
claude
```

With Codex, OpenCode or Oh-My-Pi, run `codex`, `opencode` or `omp` instead of `claude`. With Cursor, open the folder in Cursor.

Do not start the agent in your home folder: there, the agent works without a project.

### Ask for something

Ask in your own words, and mention PaperMemory. For example:

```text
Use PaperMemory to find the papers in my Memory about protein language models.
```

Your agent may first ask you to approve PaperMemory's tools. That question comes from your agent, not from PaperMemory.

### Confirm the project

PaperMemory's tools and skill tell the agent to check the project first. The agent tells you which project it found, usually your folder's name, and asks you to confirm.

It may also offer to add a line like this one to the folder's `CLAUDE.md` or `AGENTS.md`, to give the project a better name:

```text
PaperMemory project: Protein LM survey
```

Say yes before the agent adds its first paper: the project's tag is fixed then (see [The project tag](#the-project-tag)).

### Allow the agent

The first time an agent uses PaperMemory, with any tool, PaperMemory asks you to allow it. PaperMemory's skill also tells the agent to call its `connect` tool right after you confirm the project, so that you are asked now rather than in the middle of a task.

PaperMemory opens no tab and does not take over your screen. The request waits for you, and shows up in several places:

- **The toolbar icon** shows a badge with the number of requests waiting.
- **The popup** shows a banner: "_the agent's name_ is waiting for your OK" and "Allow or deny it in PaperMemory's options (click here)". Click it to open the options page on **Agent access**.
- **The options page** shows a card at the top, and the same requests in the **Agent access** section. In the left column, a red dot appears on **Agent access**.
- **A system notification** says "_the agent's name_ wants to use PaperMemory" and "Click to allow or deny it in PaperMemory's options, then go back to your agent." It appears only if you allowed notifications in Step 2. Click it to open **Agent access**. PaperMemory shows at most one notification every 30 seconds: a request that comes sooner shows only on the badge, the banner and the cards.

Each request names the agent and shows when it asked (with the date, if not today), with two buttons: **Allow** and **Deny**. Under the name, it also shows:

- the sessions waiting for it and the folder each one works in, for example "1 session waiting: protein-lm". `~` is your home folder.
- "Paired before, revoked on _the day_", if you revoked an agent of that name (see [Revoking an agent](#revoking-an-agent)). PaperMemory cannot say it of an agent it has no record of, for example after its data in this browser was reset or restored from an older copy.
- what Deny does: "Deny refuses this request and, for one minute, any new pairing request."

The agent does not keep waiting for you: its call stops and the agent tells you something like this (the `pairing-required` answer):

> Claude Code is asking to use your PaperMemory library. To allow it, click the PaperMemory toolbar icon in Chrome (red badge) and then the banner 'Claude Code is waiting for your OK', or the notification, or open PaperMemory's settings → Agent access, then click **Allow** next to Claude Code.

The name is the one the agent gives itself. PaperMemory removes invisible characters and extra spaces from it, so names that differ only by those are the same agent. Only allow a name you expect.

There is no time limit. The request waits until you answer it or the agent's session ends. Up to 10 requests can wait at once. If the agent asks again while its request waits, from the same session or another one, it joins that request: you answer once, for all of them. The request says how many sessions wait and where, for example "3 sessions waiting: protein-lm, thesis, ~". The agent's tools name each folder: PaperMemory removes invisible characters from these names and cuts long ones to 32 characters. If you see more sessions, or other folders, than the sessions of this agent you started, something else on your computer may be using its name: click **Deny**. At most 16 sessions can wait for one request.

- **Allow**: the page says "Allowed _the agent's name_. Go back to it and tell it you allowed it." The agent appears under **Paired clients**. Tell the agent you allowed it: it then calls `connect` and goes on. PaperMemory does not ask again for this agent in this browser profile, unless you revoke it.
- **Deny**: the page says "Denied _the agent's name_." For one minute, PaperMemory refuses every new pairing request: if the agent tries again within that minute, it gets `rate-limited: The user denied a PaperMemory pairing request less than a minute ago, ...` and asks you whether to allow it.

If the request is gone when you click (the agent's session ended, or you had already answered), the page says "This pairing request has expired or was already answered.": ask the agent to try again.

### Find the paper in your Memory

Ask the agent to add a paper, with a reason:

```text
Add https://arxiv.org/abs/1706.03762 to PaperMemory: it is the Transformer paper we compare against.
```

PaperMemory's tools ask agents to search your Memory first, so that they do not add a paper you already have. Then open the PaperMemory popup and press ++a++ to see your Memory (or click **Full Memory** in popup Settings). The paper is there, with these tags:

- `review`, on every paper an agent adds, so you can find what you have not looked at yet;
- `proj-protein-lm-survey`, the project's tag;
- the tags the agent chose, if any.

Its note ends with a line that says which agent added it, and why: `Added by Claude Code: it is the Transformer paper we compare against.` A small robot icon marks it in your Memory and in the popup's paper view: point at it to see which agent added it, for which project and when, for example "Added by Claude Code for project Protein LM survey on 26 Nov 2026". The icon fades once you have reviewed the paper (see below).

To list the papers agents added, open the full-page Memory (in a window at least 900 px wide: the side bar with the filters is hidden below that) and click **Added by an agent** in its side bar, or **Not reviewed yet** under it for those you have not reviewed yet. Both combine with the tag list and the search. In the popup, type `t:review` in the Memory's search field and press ++tab++.

Click a paper in the full-page Memory: under Info, its **Agent** section shows the agent's name, the project, the agent's reason and whether you reviewed the paper: "Not reviewed · the agent can still delete it", or "Reviewed" and the day. You review a paper when you edit it (its note, tags, favourite or details) or click **Mark as reviewed** in that section. To review several papers at once, select them (their checkbox, or ++space++) and click **Mark reviewed** in the bar under the table; it shows when one of the selected papers waits for review. Opening a paper does not review it. A reviewed paper is yours (see [Deleting papers](#deleting-papers)) and leaves **Not reviewed yet**, for good: there is no undo.

The `review` tag is a tag like the others: remove it when you have looked at a paper, if you use it. To do it for several papers at once, select them in the full-page Memory, click **Remove tags…**, check `review` and click **Remove 1 tag**. Removing a tag is an edit: it reviews these papers too.

If the paper was already in your Memory, PaperMemory does not make a copy. It adds the agent's tags, `review` and the project's tag to your paper, and keeps its note (without an `Added by` line) and details.

## Everyday use

### Things you can ask

| You say | What the agent does |
| --- | --- |
| "Find papers in my Memory about graph neural networks." | Searches your Memory. The search works like the Memory's search box: it matches words, not meanings, so the agent may try a few words. |
| "Add https://arxiv.org/abs/2010.11929: our baseline uses this model." | Searches first, then adds the paper with your reason. |
| "List this project's papers." | Lists the papers of the current project, oldest first. |
| "Export this project's bibliography as BibTeX to refs.bib." | Gets the project's BibTeX, in the same format as the options page's Export by tag, and writes the file. Papers without BibTeX are skipped and listed. |
| "Add the ResNet paper from my Memory to this project." | Attaches the paper to the project: it gets the project's tag. Attaching does not make it the agent's paper. |
| "Tag the Transformer paper with `baseline`." | Adds the tag. |
| "Add a note to it: we reuse the loss from section 3." | Appends the text to the paper's note. |
| "This paper is off-topic: flag it for deletion." | Adds the `to-delete` tag and the reason to its note. You delete it yourself. |
| "Remove the paper you added by mistake." | Deletes it, or flags it for you to delete (see [Deleting papers](#deleting-papers)). |

Agents add papers from their page on a site PaperMemory supports, such as arXiv or OpenReview (see [Venues](features.md#venues)). They can also give a DOI, as `10.…`, `doi:10.…` or a `https://doi.org/10.…` link: PaperMemory looks up the page the DOI leads to, and adds the paper from that page if its site is supported.

Some publishers, such as IEEE Xplore, refuse PaperMemory's requests when the page is not open in a tab: an agent cannot add their papers. Open the paper's page yourself: PaperMemory saves it, and the agent can then attach it to the project.

Agents add papers one at a time. PaperMemory reads an arXiv paper's details from DataCite, which registers arXiv's DOIs, and from arXiv's own API only when DataCite does not have them yet (a paper announced in the last hours), at most once every 3 seconds. When PaperMemory cannot add a paper, its answer says why and what to do (see [Answer codes](#answer-codes)): for example, when arXiv limits its requests, the agent waits a minute.

!!! note "Who added a paper, and why"

    When an agent adds a paper that was not in your Memory, PaperMemory appends `Added by <agent>: <reason>` to its note, unless the note has no room left for it (a note holds at most 20,000 characters). It also keeps the agent's name and reason with the paper for agents to read, also after you review it.

### What agents can change

Agents can:

- search your Memory and read a paper's details, note and BibTeX;
- add papers, always with the `review` tag;
- attach papers from your Memory to the current project;
- add tags, except tags containing `proj-`, which is reserved for project tags;
- append text to a note (they never replace or erase a note);
- flag papers for deletion, and delete some papers agents added (see below).

Agents cannot remove tags, change a paper's details, mark a paper reviewed, or read your settings, your Gist token or your backups.

### Deleting papers

By default, an agent can delete a paper only if all of these are true:

- **it added the paper itself**: another agent's papers and yours are off limits;
- **in the same project**, in any session (without a project: in the same session only);
- **you have not edited it or marked it reviewed since**: editing its note, tags, favourite or details, or clicking **Mark as reviewed** (see [Find the paper in your Memory](#find-the-paper-in-your-memory)), makes the paper yours. Opening it, or PaperMemory replacing a preprint with its published version, does not.

For any other paper, the agent puts a **deletion flag**: the `to-delete` tag, and its reason at the end of the note, after `[to-delete]`. You decide. To see flagged papers, type `t:to-delete` in the Memory's search field and press ++tab++.

This way, an agent can clean up its own mistakes, but it cannot remove a paper you have reviewed, or one another agent added, unless you let it (see [Letting an agent delete more](#letting-an-agent-delete-more)).

### Letting an agent delete more

To let an agent clean up its projects' papers itself, turn on **Can delete papers agents added to its projects, even ones you've reviewed** under its name in **Agent access → Paired clients**. PaperMemory asks you to confirm first. In each project it works in, the agent can then also delete any paper that an agent, itself or another one, added in that project, even one you edited or marked reviewed.

It still cannot delete, and only flags:

- **the papers you added**, even those an agent attached to the project: attaching only gives a paper the project's tag;
- **the papers agents added in another project**, or without a project; and while the agent itself works without a project, the switch changes nothing;
- **a paper merged with another copy of it** in your Memory, such as a preprint and its published version saved as two papers: one of them may be yours;
- **a paper you reviewed before this switch existed**: PaperMemory did not keep, then, which project an agent added it in.

Turn the switch off at any time: it takes effect at once, without a confirmation. Each agent has its own switch. It is off when you allow an agent, also when you allow again an agent you revoked.

!!! warning "Turn it on with care"

    A mistaken agent, or one tricked by a web page it read, could delete these papers without asking you. Deleted papers can only be recovered from a backup (options page, _Automatic backups_).

## Projects

A **project** is the bibliography an agent keeps for one folder, across sessions. Every paper the agent adds or attaches in that folder belongs to the project and gets its tag.

### Which folder is the project

The project folder is the folder your agent reports to PaperMemory, or else the folder where the agent started. In practice: the folder where you start the agent, or the folder you open in Cursor.

PaperMemory recognizes a project by its folder's path. Renaming or moving the folder starts a new project.

### Naming a project

A project is named after its folder by default. To choose another name, add this line to the folder's `CLAUDE.md` or `AGENTS.md`:

```text
PaperMemory project: <name>
```

The agent reads the line and gives the name to PaperMemory. Agents usually offer to add it.

### The project tag

PaperMemory tags each paper of a project `proj-` followed by the project's name in lowercase, with dashes, cut to 40 characters: `Protein LM survey` gives `proj-protein-lm-survey`. If another project already uses that tag, a short code is added, as in `proj-protein-lm-survey-3f9a`. A name without letters or digits from a to z or 0 to 9 gets a code instead, as in `proj-3f9a1c2e`.

The tag is fixed when the project gets its first paper. Changing the project's name later does not change it.

!!! info "Renaming a project tag"

    The Project tag is fixed. You can rename or merge it in the options page, under Tags & matching → Tags. Agents keep applying the Project's original tag to new papers.

To filter a project's papers in your Memory, type `t:proj-protein-lm-survey` in the search field and press ++tab++.

### Folders without a project

There is no project when the agent works in:

- your home folder;
- the root of your disk (`/`);
- a folder inside `/Applications`;
- a temporary folder (such as `/tmp`).

These folders hold many unrelated things, so PaperMemory does not treat them as one project. There is no project either when you ask the agent to work without one.

Without a project, papers get no project tag, the agent cannot attach, list or export a project's papers, and it can delete its own additions only during the same session. The agent tells you why there is no project. To get one, start the agent from your project folder.

### Several agents in the same folder

Agents working in the same folder share the project and its tag. Each agent can only delete the papers it added itself. For the others' papers, it can only put a deletion flag, unless you let it delete them (see [Letting an agent delete more](#letting-an-agent-delete-more)).

## Several browsers or profiles

Each browser profile where you turn on Agent access is its own library, with its own Memory. You allow each agent once per profile.

When more than one is connected, the agent asks you which one to use, and asks you to allow it only in that one. Answer with the browser, or with the label that `~/.papermemory/bin/papermemory-mcp libraries` shows, such as `Chrome · 3f9a1c` or `Firefox · 7b2e44`. If you only use one, turn Agent access off in the others.

When the agent lists the libraries (its `list_libraries` tool), PaperMemory tells it, for each one, whether you allowed it there (`paired`, with how many papers that Memory holds), not yet (`not-paired`), or no longer (`no-longer-recognised`: you revoked it, or PaperMemory has no record of it). `unknown` means that this browser did not answer in time. Listing asks you nothing: the agent's first call to the library you choose asks you to allow it, if needed.

- **Profiles of the same Chrome or Firefox**: nothing more to install. Turn on Agent access in each profile you want.
- **A Chrome started with its own data folder** (the `--user-data-dir` option): Chrome looks for the Native host inside that folder. Install with:

    ```sh
    npx -y papermemory-mcp install --user-data-dir <that folder>
    ```

- **A browser you installed after Step 1**: run the install again. It only sets up the browsers it finds.

## Managing access

### Paired clients

The options page lists the agents you allowed under **Agent access → Paired clients**, each with the date it was paired ("Paired on …") and a **Revoke** button: "A revoked agent must ask for your OK again before it can use your Memory." With none, it says "No paired clients yet."

Under each agent, the switch **Can delete papers agents added to its projects, even ones you've reviewed** is off by default (see [Letting an agent delete more](#letting-an-agent-delete-more)). Turning it on asks you to confirm: "_the agent's name_ will be able to delete papers agents added to its projects, including ones you've reviewed and edited." Click **Turn on**, or **Cancel** to keep it off.

### Revoking an agent

Click **Revoke**. PaperMemory refuses that agent's requests at once, including the changes it had waiting, and the agent must ask for your OK again. Its next call sends a new pairing request right away (badge, banner, cards), and the agent tells you that PaperMemory no longer recognises it because you revoked its access, and on which day. When Agent access is on in several browser profiles, the agent's list of them only shows that this one no longer recognises it: its next call to this one sends the request. Its new request says "Paired before, revoked on _the day_". Click **Allow** to let it back in, or **Deny** to keep it out.

PaperMemory keeps a short record of the agents you revoked (the last 50: their name and when) to say so. Agents never read it.

### Turning Agent access off

Turn off **Enable Agent access** ("Turning it off disconnects every agent, and keeps them paired."). PaperMemory closes the connection, and agents get the message `no PaperMemory library is connected`. A change an agent was making at that moment is not made: the agent gets `disabled: Agent access is off in PaperMemory's options`. The paired clients stay in the list, and work again when you turn Agent access back on, without a new pairing request.

## Update and uninstall

### Update

PaperMemory tells you when to update the agent tools. It does not look for updates online: each version of PaperMemory knows which version of the agent tools it recommends, and compares it with the one your browser runs.

- **An update is available.** Your agent tools still work. Under **Agent access**, the status line says **Connected**, then "Update available: run `npx -y papermemory-mcp@latest install`, then restart your agent sessions." Agents tell you too, once per session: PaperMemory tells them "A newer version of PaperMemory's agent tools is available" when they check their project or their connection, at the start of their work.
- **The agent tools are too old.** They no longer work with this version of PaperMemory. The status line says "PaperMemory agent tools outdated", and agents get ``protocol-mismatch: Run `npx -y papermemory-mcp@latest install` ``.

In both cases, run:

```sh
npx -y papermemory-mcp@latest install
```

It replaces the copy in `~/.papermemory/bin` and lists your agents again: a ticked agent gets PaperMemory's entry replaced, an unticked one keeps it as it is. It keeps your pairings and your projects. Nothing updates by itself: the agent tools change only when you run this command.

Then:

1. Start new agent sessions. A session that was already running keeps the version it started with.
2. If the status line still says "Update available" or "PaperMemory agent tools outdated", turn **Enable Agent access** off and on, or quit and reopen your browser: until then, your browser keeps running the Native host it started before the update. The agents you allowed stay allowed.

Different versions work together as long as they share a protocol version, the language PaperMemory and its agent tools speak:

- Agent tools older than the version PaperMemory recommends keep working, with the update notices above.
- Agent tools newer than PaperMemory keep working too. When PaperMemory is too old for them, the status line says "PaperMemory is older than the agent tools": [update the extension](#in-the-options-page).

### Uninstall

```sh
npx -y papermemory-mcp uninstall
```

It removes what the installer created: the agent registrations, the browser files, the two skills (recognized by their `managed-by: papermemory-mcp` line, or as an unchanged copy of an earlier version), the settings files it created (when nothing else is in them) and the programs in `~/.papermemory`. It lists what it removed and ends with `Uninstalled PaperMemory agent access`. Where the install wrote a skill file, a file that is no longer PaperMemory's (it lost that line, or the path now leads to another file) stays: uninstall says `Left <path> alone: it is no longer a skill file we installed.`

It keeps the agents' keys (`~/.papermemory/clients`) and the project salt (`~/.papermemory/salt`), and tells you so:

```text
Kept your PaperMemory pairing keys and project salt in ~/.papermemory so a reinstall picks up where you left off. Run `npx -y papermemory-mcp uninstall --purge` to remove them too.
```

This is on purpose: after a reinstall, agents continue your projects with the same tags, and the agents you already allowed keep working, with no new pairing and no duplicate under Paired clients. To remove everything, including the keys and the salt, add `--purge`:

```sh
npx -y papermemory-mcp uninstall --purge
```

It then removes the whole `~/.papermemory` folder and reminds you: `Agents you paired are still listed in PaperMemory's options → Agent access → Paired clients: revoke them there.` `--purge` is the only flag `uninstall` accepts.

It keeps:

- your Memory, including the papers agents added and their tags;
- files it did not create, such as other entries in your agents' settings, skill files you wrote, or, when it finds no install record (`install.json`), the files in `~/.papermemory` that PaperMemory does not make;
- the Agent access switch and the Paired clients list in PaperMemory. Turn Agent access off and revoke the agents yourself.

After `uninstall --purge` the salt is gone, so agents cannot continue your projects after a reinstall: they start new ones. A new project with the same name as an old one gets a tag with a code added, such as `proj-protein-lm-survey-3f9a`. Agents also need to be allowed again.

If something cannot be removed, uninstall says what and ends with an error (exit code 1):

```text
Could not unregister Claude Code: `claude` is not on PATH, so its PaperMemory registration was not removed
Not removed: Claude Code registration. Fix the problem and run uninstall again.
```

Fix the problem, here by running the command in a Terminal where `claude` works, then run uninstall again. It only retries what is left. A settings file with a syntax error is left as it is (`Could not unregister <agent>: Cannot parse <file>`): fix the file, then run uninstall again.

If `~/.papermemory` is a link to another folder, uninstall removes nothing through it, since that folder may hold your own files: it says `Left ~/.papermemory alone: it is a symlink`, names PaperMemory's files there for you to remove, and ends with an error.

## Troubleshooting

### In the terminal

| What you see | Why | What to do |
| --- | --- | --- |
| `command not found: npx` (or `node`) | Node.js is not installed, or this Terminal window was opened before you installed it. | Install Node.js 18 or newer (see [Before you start](#before-you-start)), then open a new Terminal window. |
| `Windows/Linux are not supported yet` | Agent access works on macOS only, for now. | None yet. |
| Your agent is not in the installer's list, or `Found no agent to register`. | It did not find the agent (see [Step 1](#step-1-install-the-agent-tools)). | Open a Terminal where the agent's command works (for example `claude --version`), or start Cursor once. Then run the install again. |
| `Did not register PaperMemory with <agents>: there is no terminal to ask in.` | The installer ran without a terminal (for example, an agent ran it), so it could not show the list of agents. The rest of the install worked. | Run the install in the Terminal, or add `--yes` to register every agent it finds. |
| `Could not register with <agent>: ...` | The agent's own command, or its settings file, failed. The rest of the install worked. | Read the end of the message and fix the problem. If it says `Cannot parse` and a file, that file has a syntax error, and PaperMemory did not change it. Then run the install again. |
| `Left <path> alone: a file we did not create is already there.` | A skill file that is not PaperMemory's is already there: its header does not say `managed-by: papermemory-mcp`, and it is not an unchanged copy of an earlier version, even if an earlier install wrote it. PaperMemory never overwrites it. | Nothing. The message says where to copy PaperMemory's skill yourself, if you want it. |
| `Left <path> alone: it is a symlink.` | That skill folder, or its `SKILL.md`, is a link to somewhere else. PaperMemory does not write through such links. A link between `~/.agents/skills` and `~/.claude/skills` is fine: each skill is then written once. | Same as above. |
| `Invalid --extension-id: <id>` | An extension id is 32 letters, from a to p. | Copy the id again from `chrome://extensions`. |
| ``Missing <file>; run `npx -y papermemory-mcp install` `` | The copy of the tools you ran is incomplete. | Run `npx -y papermemory-mcp install`. |
| `no such file or directory: /Users/you/.papermemory/bin/papermemory-mcp` | The agent tools are not installed. | Go to [Step 1](#step-1-install-the-agent-tools). |
| `Not removed: ... Fix the problem and run uninstall again.` | Uninstall could not remove everything. | See [Uninstall](#uninstall). |
| `Left <path> alone: it is no longer a skill file we installed.` | The install wrote a skill file there, but the file there now is not PaperMemory's: its header lost the `managed-by: papermemory-mcp` line, or the path now leads to another file. Uninstall does not remove it. | Nothing, or delete it yourself. |
| `Left ~/.papermemory alone: it is a symlink, ...` | `~/.papermemory` is a link to another folder, which may hold your own files: uninstall removes nothing through it. | Remove the files the message names from that folder yourself. |
| macOS asks whether "node" may access files in your Documents, Desktop or Downloads folder. | The agent tools run with Node.js, which macOS calls "node". macOS asks the first time a program reads these folders, for example when your project folder is in one of them. | Click **Allow** if you work in that folder with your agent. macOS then allows every program that this Node.js runs. To avoid the question, keep project folders elsewhere, such as `~/research`. You can change your answer in System Settings → Privacy & Security → Files and Folders. |

### In the options page

| What you see | Why | What to do |
| --- | --- | --- |
| PaperMemory agent tools not installed | Your browser could not start the Native host. Usually the agent tools are not installed. It also happens when: you installed this browser after the tools; Chrome runs with its own `--user-data-dir`; no Node.js 18 or newer was found (the last line of `~/.papermemory/logs/wrapper.log` then ends with `no usable node (>= 18) found`). | Run the install (again), with `--user-data-dir <folder>` if needed, or install Node.js. PaperMemory tries again by itself within about a minute; you can also turn the switch off and on. |
| PaperMemory agent tools outdated | The agent tools are too old for this version of PaperMemory. | Run `npx -y papermemory-mcp@latest install`, then start new agent sessions. |
| Connected, then "Update available: ..." | A newer version of the agent tools is available. Yours still work. | Run `npx -y papermemory-mcp@latest install`, then start new agent sessions. If the line is still there, turn Agent access off and on (see [Update](#update)). |
| PaperMemory is older than the agent tools | The extension is too old for the agent tools. | Update the extension. Browsers do it by themselves, usually within a day. To do it now: in Chrome, open `chrome://extensions`, turn on Developer mode and click **Update**; in Firefox, open `about:addons`, click the gear and **Check for Updates**. |
| Permission refused | You refused the browser's permission. The switch turned itself off. | Turn it on again, and click **Allow**. |
| The options page closed and opened again (Chrome). | Normal, once: Chrome restarts PaperMemory to use the new permission. | Click **Agent access** again. Reload paper tabs that were open. |
| No status line, for more than a minute | PaperMemory did not manage to connect, and got no error. | Quit the browser and open it again. |
| "This pairing request has expired or was already answered." | The agent's session ended, or you had already answered. | Ask the agent to try again. |
| The same agent twice under Paired clients | It was allowed again, for example after you reinstalled the agent tools following `uninstall --purge`, which deletes the agents' keys. The older entry is no longer used. | Revoke the older one: see its "Paired on" date. |

### In your agent's answers

Agents often repeat PaperMemory's messages in their own words. The word before the colon, when there is one, is the error's code.

| What you see | Why | What to do |
| --- | --- | --- |
| The agent has no PaperMemory tools, or does not know PaperMemory. | The session started before the install, PaperMemory is not registered with this agent, or the tools cannot start. | Start a new session. [Check the install](#check-the-install). If the agent says that PaperMemory failed to start, see `~/.papermemory/logs/wrapper.log`. |
| `not-connected: no PaperMemory library is connected` | No browser with Agent access on is connected: the browser is closed, Agent access is off, or it is not connected. | Open the browser, and check that the status says Connected. `~/.papermemory/bin/papermemory-mcp libraries` should list it. |
| `not-connected: this PaperMemory library is no longer connected` or `not-connected: connection closed before a reply` | The browser quit, or Agent access was turned off, during the request. A change the agent asked for may have been made. | Open the browser and check that the status says Connected, then ask the agent to check its change and try again. |
| `bad-args: several PaperMemory libraries are connected, name one: ...` | Agent access is on in more than one browser profile. | Tell the agent which one (see [Several browsers or profiles](#several-browsers-or-profiles)). |
| `not-connected: no connected PaperMemory library matches "..."` or `bad-args: "..." matches several PaperMemory libraries` | The agent named a library that is not connected, or a name that fits several. | Open that browser, or tell the agent a label from the list it shows. |
| `not-installed: PaperMemory's install is incomplete (~/.papermemory/salt is missing): ...` | A file of the install is missing. | Run `npx -y papermemory-mcp@latest install`. |
| `protocol-mismatch: Update the PaperMemory extension` or `unknown-op: Unknown operation: update the PaperMemory extension` | The extension is too old for the agent tools. | [Update the extension](#in-the-options-page). |
| ``protocol-mismatch: Run `npx -y papermemory-mcp@latest install` `` | The agent tools are too old for the extension. | Run it, then start a new agent session. |
| "A newer version of PaperMemory's agent tools is available" | PaperMemory recommends a newer version of the agent tools than this session runs. They still work. Agents say it once per session. | Run `npx -y papermemory-mcp@latest install`, then start a new agent session (see [Update](#update)). |
| `disabled: Agent access is off in PaperMemory's options` | You turned Agent access off while the agent was making a change: the change was not made. The agent stays allowed. | Turn Agent access back on, then ask the agent to try again. |
| `pairing-required`, with "Stop and ask the user before doing anything else with PaperMemory. Tell them: ..." | This agent is not allowed in this browser profile yet: PaperMemory is waiting for your OK. | Click **Allow** next to the agent under **Agent access** (see [Allow the agent](#allow-the-agent)), then tell the agent you allowed it. |
| `pairing-required`, starting with "PaperMemory no longer recognises _the agent_ (...)." | PaperMemory refused the agent's key, and the agent's call already sent a new pairing request. Between the parentheses, why: "the user revoked its access in Agent access on _the day_" (see [Revoking an agent](#revoking-an-agent)), or "_the browser_'s PaperMemory has no record of it, for example after its data was restored from an older copy". It has no record either of an agent you revoked more than 50 revokes ago, or before PaperMemory kept these records. | The same: allow it, then tell the agent; or click **Deny** to keep it out. |
| `denied: The user denied <agent> access to PaperMemory. ...` | You clicked Deny. | If it was a mistake, wait one minute and ask the agent to try again. |
| `rate-limited: The user denied a PaperMemory pairing request less than a minute ago, ...` | After a Deny, PaperMemory refuses pairing requests for one minute. | To allow the agent, wait one minute and ask it to try again. |
| `rate-limited: At most 30 changes per minute` | Each agent can make 30 changes per minute. | Wait one minute. |
| `busy: Too many PaperMemory pairing requests are waiting for the user. ...` | Ten pairing requests are waiting for you, or 16 sessions wait for this agent's request. | Allow or deny the requests under **Agent access**, then ask the agent to try again. |
| `busy: PaperMemory has too many changes waiting: try again later` or `busy: PaperMemory was busy with other changes: try again later` | Agents asked for many changes at once. | Wait a little, then try again. |
| `timeout: PaperMemory did not answer ... in time` or `timeout: PaperMemory did not finish this change in time` | The browser took too long, for example because it was busy or the Mac was asleep. | Try again. If it keeps happening, check the status in the options page, or restart the browser. |
| The agent could not check whether it may use a library: its list says `unknown`. | That browser did not answer in time: it was busy, the Mac was asleep, or the browser quit meanwhile. | Check that the browser is open and its status says Connected, then ask the agent to try again. |
| `timeout-may-complete`, with "PaperMemory did not finish adding this paper in time, but it may still store it later" | Adding the paper took more than 90 seconds. It may still appear. | Ask the agent to search for it before adding it again. |
| `failed`, with a `code` and "PaperMemory could not add this paper: ..." | PaperMemory did not add the paper. The `code` says why (see [Answer codes](#answer-codes)): for example, the site limited (`rate-limited`) or refused (`refused`) PaperMemory's requests, or PaperMemory could not read its page (`parse-failed`). OpenReview sometimes refuses automated requests and asks for a challenge instead; IEEE Xplore refuses requests for pages that are not open in a tab. | The agent does what the message says. For a refused request, open the paper's page yourself: if PaperMemory saves it, ask the agent to attach it to the project. For `parse-failed`, [open an issue](https://github.com/vict0rsch/PaperMemory/issues) with the paper's URL. |
| `unsupported-url` | The link is not a paper page on a site PaperMemory supports. For a DOI, the answer gives the page the DOI leads to (`resolvedUrl`), or its `code` is `doi-unresolved`, with "DOI could not be resolved": doi.org does not know the DOI, or could not be reached. | Give the agent the paper's page on a [supported site](features.md#venues). |
| `not-own-addition: You did not add this paper in this project, or the user reviewed it: use flag_for_deletion` | The agent may not delete this paper (see [Deleting papers](#deleting-papers)). | Nothing: the agent flags it, and you delete it yourself. |
| `not-own-addition: You can delete only papers agents added in this project: use flag_for_deletion` | You let this agent delete the papers agents added to its projects, and this paper is not one of them, for example a paper you added (see [Letting an agent delete more](#letting-an-agent-delete-more)). | Nothing: the agent flags it, and you delete it yourself. |
| `no-project: This session has no Project: see get_project` | The agent works without a project (see [Folders without a project](#folders-without-a-project)). | Start the agent from your project folder. |
| `not-found: No paper has this id` | The paper is no longer in your Memory, or the agent used a wrong id. | Ask the agent to search again. |
| `bad-args: ...` | The agent sent something PaperMemory refuses, such as a tag containing `proj-`, or a text that is too long. The message names the argument and the rule. | The agent usually fixes it by itself. |
| `too-large: The BibTeX export exceeds 900000 bytes` or `too-large: The answer exceeds 1 MiB` | Too much to send at once. | Export the project's tag from the options page: Import & export → Export by tag. |
| `write-failed: PaperMemory could not save this change. ...` | PaperMemory could not write to the browser's storage. The change was not made. | Ask the agent to try again. If it keeps happening, restart the browser. |
| `internal: ...`, such as `PaperMemory could not complete this operation: an unexpected error happened inside PaperMemory. ...` or `an unexpected error happened in PaperMemory's agent tools. ...` | Something unexpected happened. | Try again. If it keeps happening, [open an issue](https://github.com/vict0rsch/PaperMemory/issues). For the agent tools, your agent's MCP logs have the details. |

### Answer codes

An answer that is not a success carries a code: the word before the colon in an error, or the `code` of an `add_paper` answer whose `status` is `failed` or `unsupported-url`. Its message is always PaperMemory's own, never text from a website, and says what the agent should do next.

| Code | Meaning | What the agent does |
| --- | --- | --- |
| `rate-limited` | The paper's site limits PaperMemory's requests (HTTP 429), as arXiv does when papers are added too fast. As an error: the agent made 30 changes in the last minute, or you denied a pairing request less than a minute ago. | Waits a minute, then goes on one paper at a time. After a Deny, asks you first. |
| `refused` | The paper's site refused PaperMemory's request (HTTP 403): a bot check, or OpenReview asking for a challenge. | Asks you to open the paper's page; if PaperMemory saves it, finds it and attaches it to the project. |
| `not-found` | The paper's site has no such paper (HTTP 404). As an error: no paper in your Memory has this id. | Checks the URL, or searches again. |
| `site-error` | The paper's site did not answer, or answered another error. | Tries again later. |
| `parse-failed` | PaperMemory got the paper's page but could not read it: most likely the site changed and PaperMemory needs a fix. | Tells you, with the paper's URL for an issue. |
| `unsupported-url` | No supported site has this page (for a DOI, `resolvedUrl` is the page it leads to). | Asks for the paper's page on a [supported site](features.md#venues), or its DOI. |
| `doi-unresolved` | doi.org does not know the DOI, or could not be reached. | Checks the DOI, or asks for the paper's page. |
| `write-failed` | PaperMemory could not save the paper or the change. | Tries once more, then tells you. |
| `deleted-meanwhile` | The paper was deleted while the agent was adding it. | Asks you before adding it again. |
| `internal` | An unexpected error in PaperMemory or its agent tools. | Tells you. |
| `bad-args` | PaperMemory refuses an argument; the message names it and the rule. Also: several libraries are connected and the agent named none, or a name that fits several. | Fixes its call, or asks you which library. |
| `busy` | Too many changes or pairing requests are waiting. | Tries again later, or asks you to answer the pairing requests. |
| `timeout` | PaperMemory did not answer, or did not finish the change, in time. | Tries again. |
| `pairing-required`, `denied` | You have not allowed the agent yet (or no longer: you revoked it, or PaperMemory has no record of it), or denied it. | Relays the message and waits for you (see [Allow the agent](#allow-the-agent)). |
| `disabled` | Agent access was turned off during the change. | Asks you to turn it back on. |
| `not-connected` | No library is connected (or not the one the agent named), or its browser quit during the request. | Asks you to open the browser with Agent access on. |
| `not-installed`, `protocol-mismatch`, `unknown-op` | The agent tools' install is incomplete, or the extension and the agent tools need an update. | Tells you the command or the update the message names. |
| `no-project` | The session has no project. | Tells you why (`get_project`). |
| `not-own-addition` | The agent may not delete this paper. | Flags it for deletion instead. |
| `too-large` | The answer is too large. | Asks you to export from the options page. |

## Syncing with a Gist

If you use [Gist sync](features.md#gist-sync), agents' changes sync like yours. Sync is last-writer-wins: if another computer uploads its Memory first, a paper an agent just added here can be lost, exactly like one of your edits.

Project tags travel with your Memory. Projects themselves are per computer: an agent on another computer starts its own project, even for a folder with the same name.

## Privacy

- Agent access is off by default. While it is off, nothing can connect.
- While it is on, the agents you allow can read your whole Memory: titles, authors, notes, tags and BibTeX. They may send what they read to the company that runs their AI model.
- Agents you have not allowed learn nothing about your Memory, not even how many papers it holds.
- Agent access uses no server. The connection is a local socket, a file in `~/.papermemory/sock`, that only your user account can open. Web pages cannot reach it.
- Agents cannot read or change your settings, your Gist token or your backups.
- You allow each agent once per browser profile, and you can revoke it at any time. To stop everything, turn Agent access off.

??? note "What Agent access does not protect against"

    - A harmful program that runs under your user account can read the agents' keys and the salt in `~/.papermemory`, and PaperMemory's data in your browser's files.
    - All supported agents can run commands on your Mac. An agent tricked by text it read could use them to get around PaperMemory's limits. In the worst case, it deletes papers that agents added and you have not reviewed. If you let an agent delete the papers agents added to its projects, it can also delete those you reviewed or edited, in every project. It can never delete papers you added: those, it can only flag.

See also the [Privacy Policy](privacy-policy.md).
