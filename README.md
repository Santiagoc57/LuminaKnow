# LUMINA

Save sources and ask questions across your library.

**[Get started](#step-by-step-install)** · [Español](docs/README.es.md) · [Contact](https://github.com/Santiagoc57/LuminaKnow/issues/new?title=Contact%20%7C%20LUMINA)

**Try it.** On macOS, save a public article and find it by a word in its title. Review your AI settings first. Text and images can reach the configured provider and incur API charges.

<img src="docs/assets/social-preview.png" width="480" alt="LUMINA · macOS · Personal library">

## What is it? (in one minute)

Do you save interesting things (a video, an X thread, an article, an image) and later can't find them, or can't
remember what they said? LUMINA is **a personal library** for exactly that.

1. **You save.** While browsing, click the LUMINA button in your browser or share from your phone.
2. **LUMINA works for you.** It reads the source, writes a summary, gives it a clear title, tags it by topic and
   links it to similar things you already had.
3. **You find and ask.** Search the way you talk ("the design thing I saved in September") or ask your library
   questions: *"What do my videos say about productivity?"*. Answers tell you where they come from and, for videos,
   the exact minute.

The library uses SQLite on your Mac. Optional iCloud sync and AI requests can transfer data off the device.

## Who is it for?

- People who save a lot and want to **find it and use it** later.
- People who want a local library with configurable AI providers.
- Mac users who also want to browse from a paired phone.

## Features

| | |
|---|---|
| 📥 **Save almost anything** | YouTube videos, X tweets and threads, Reddit, Facebook, web pages, articles, images, galleries, PDFs, audio, notes and color palettes. |
| 🧩 **Chrome and Firefox extension** | A button on every tweet and a discreet icon over images and videos. Saving opens a small window to change the title, pick tags and a space, and write a note. For web pages it takes a screenshot as the cover. |
| 📱 **From your phone** | An app you install from the browser that appears in the *Share* menu. Read your library offline and use the chat. You can also send links through Telegram. X posts sent as a link are completed by the browser extension (full text and thread) when you open Firefox or Chrome on your Mac or switch back to it. When sharing an X post you can choose image or text, and whether to bring its comments. |
| ✨ **AI summaries** | Key ideas, titles that explain what each item is about, and a minute-by-minute summary of videos. |
| 👁️ **Reads images on your Mac** | With Apple's on-device vision it recognizes text inside photos, objects and colors, locally. |
| 🔎 **Search that understands** | Spoken dates ("yesterday", "in March"), types (`tipo:pdf`), colors, text inside images and moments inside videos. |
| 🗂️ **Smart spaces** | Boards that fill themselves from rules, like "everything about web design". Each space has its own chat and can be seen as a document or a timeline. |
| 🎯 **Active projects** | Give a space a one-line goal. LUMINA suggests what could help, from what you already saved and from anything new; nothing goes in until you accept it. Claude and ChatGPT can read the project and leave their ideas there as notes. |
| 🔔 **"You already saved this"** | While you browse, a small tab on the edge of the page tells you what you already saved on the topic. The comparison happens on your Mac, and you can mute it per site. |
| 💬 **Chat with your library** | Ask everything, one space or one single source. Answers always cite where they come from. |
| 🖍️ **Highlights and clips** | Highlight sentences and add notes; when you visit that page again, they show up highlighted. |
| 🧹 **Smart cleanup** | Suggests what to keep and what to forget, merges duplicate tags and improves titles. |
| 🖥️ **Mac app** | `LUMINA.app` with its own Dock icon. It opens in its own window and can start when you turn on your Mac. |
| ☁️ **Several Macs with iCloud** | Syncs your library between your Macs through iCloud Drive. On a conflict nothing is lost: the other version is kept aside. |

### Ask Claude or ChatGPT to look at your LUMINA

Working on something in Claude or ChatGPT? Say *"take a look at LUMINA and tell me what we can use"*. It searches by meaning, reads what you saved and looks at the images. It can also list what you saved recently and find similar items. If you ask, it adds notes, links, or items to a space. It can't delete anything or rewrite what you saved.

```bash
node scripts/claude/conectar.mjs
```

Run it once per Mac, then quit and reopen Claude and ChatGPT. It works in both Mac apps, Claude Code and Codex (not on their websites) while LUMINA is running. Your library stays on your Mac, but whatever they open is sent to Anthropic or OpenAI. Turn it off for both in **Settings → Artificial intelligence → Claude y ChatGPT**.

## How it works

```mermaid
flowchart TB
  subgraph capture["Where you save"]
    ext["Browser extension<br/>Chrome · Firefox"]
    mob["Phone app (PWA)<br/>Share menu"]
    tg["Telegram"]
  end
  subgraph mac["LUMINA on your Mac (a small local server)"]
    api["Next.js app + API"]
    db[("SQLite + sqlite-vec<br/>data/")]
    vis["Apple Vision<br/>text · objects · colors"]
    media["yt-dlp + ffmpeg<br/>videos and audio"]
  end
  ai["AI provider<br/>Gemini or OpenAI · your own key"]
  icloud["iCloud Drive<br/>other Macs"]
  capture -->|"link, image, note"| api
  api --> db
  api --> vis
  api --> media
  api -->|"text or images for AI processing"| ai
  db <-->|"sync"| icloud
```

Apple Vision handles local recognition. When the AI image analyzer runs, it sends image data to the configured service (OpenAI or Gemini). Summaries and chat can also send source text.

## Step-by-step install

> Never used the Terminal? Don't worry: it's a few commands to copy and paste.

**1. What you need first**
- A Mac with macOS 13 (Ventura) or later.
- [Node.js](https://nodejs.org) 20 or later: download and install it like any other program.
- [Homebrew](https://brew.sh) and, with it, the video tools: `brew install yt-dlp ffmpeg`
- An AI key. A [Google Gemini](https://aistudio.google.com/apikey) key works; an OpenAI key works too.

**2. Download LUMINA**

```bash
git clone https://github.com/Santiagoc57/LuminaKnow.git
cd LuminaKnow
npm install
```

**3. Install it as a Mac app** (recommended)

```bash
./scripts/app/install-app.sh
```

**LUMINA** appears in your Applications folder. Open it: the first time takes a moment while it gets ready.

*Just want to try it?* Run `npm run dev` and open `http://localhost:3000` in your browser.

**4. First steps inside the app**
1. Create your profile and your PIN.
2. Paste your AI key when asked.
3. Press **+** to save your first link.

**5. Install the browser extension** (optional, but the most comfortable way)

```bash
npm run extension:build
```

- **Chrome:** go to `chrome://extensions`, turn on *Developer mode* (top right), press **Load unpacked** and pick the
  `extension/dist/chrome` folder.
- **Firefox:** needs a version signed by Mozilla. Run `npm run extension:sign`, which reads your Mozilla developer
  keys from an `.amo-keys` file.

Then, in the extension settings, pair it with the code shown in LUMINA → Settings.

## FAQ

**Is my data uploaded anywhere?**
The local database lives in `data/`. AI requests may include text and images. Enabling iCloud sync also transfers data to iCloud.

**How much does it cost?**
Usage charges depend on the provider, model and account. Check your provider’s billing dashboard before importing a large library.

**Does it work on Windows or Linux?**
The web library could, but the app, image reading and iCloud sync are made for the Mac.

**What if I delete something by mistake?**
Archiving doesn't delete: you can restore it. LUMINA also makes automatic backups and keeps the seven most recent.
To go back to one:

```bash
npm run restore -- backups/lumina-DATE.sqlite
```

## Project structure

```text
app/          Screens and API (Next.js)
components/   Interface pieces (React)
lib/          The brain: database, AI, search, spaces, sync
extension/    Chrome and Firefox extension
public/m/     Phone app
scripts/      Mac app, backups and utilities
bin/          Native macOS helpers (vision, audio)
tests/        Automated tests
```

**For development:**

```bash
npm test          # tests
npm run lint      # code style
npm run build     # production build
```

## Tech stack

| Layer | Tools |
| --- | --- |
| App | Next.js 16 (App Router), React 19, TypeScript |
| Data | SQLite (`better-sqlite3`) with `sqlite-vec` for semantic search |
| AI | Google Gemini (`@google/genai`) or OpenAI, with your key; optional local OpenCLIP / Transformers.js |
| Reading the web | Mozilla Readability, jsdom, `yt-dlp`, `ffmpeg`, `pdf-lib` |
| On-device vision | Apple Vision through small native helpers |

## Privacy and security

Never pushed to the repository (they are in `.gitignore`):

- The database and your files (`data/`).
- Your AI keys (`data/secrets.json`).
- Backups (`backups/`).
- The extension signing keys (`.amo-keys`).
- Built packages.

The extension and the phone connect to your Mac with their own pairing code and only inside your network.

## License

[MIT](LICENSE): use it, change it and share it freely.

## Contact and contributions

Interested in LUMINA or a collaboration? [Feel free to contact me on GitHub](https://github.com/Santiagoc57/LuminaKnow/issues/new?title=Contact%20%7C%20LUMINA).

[Report a bug](https://github.com/Santiagoc57/LuminaKnow/issues/new?template=bug.md) or [suggest a feature](https://github.com/Santiagoc57/LuminaKnow/issues/new?template=feature.md). For a first contribution, try the setup guide and send a correction for any step that was unclear.

Issues are public. Leave out personal data and credentials. If this helped, consider a star or [explore my other projects](https://github.com/Santiagoc57?tab=repositories).
