# Pocket LLM

**English** | [한국어](README.ko.md)

Pocket LLM (포켓LLM) is a web app that lets you use the local LLMs running on your own computer (a Mac or a Windows PC, through Ollama) from your phone and other PCs, like a chat app. You install it on your own computer and use it only between your own devices.

- Conversations are processed and stored only on the computer where Pocket LLM is installed. Only two things leave that computer, and both stay off until you turn them on. With web search on: your search queries, and the requests that fetch the pages found by a search. With answer notifications on: an encrypted notice of which conversation finished (its ID and title, never the answer), sent through the push service of the company that makes your browser.
- Phones connect through [Tailscale](https://tailscale.com), only between your own devices. Nothing is exposed to the internet.

The app's interface is in Korean only for now. This README gives each on-screen label in Korean, followed by its meaning in English.

## Install

Download the file for your computer from the [releases page](https://github.com/DrunkenPoy/pocket-llm/releases) and open it.

| Computer | File | How to install |
| --- | --- | --- |
| Mac (Apple Silicon) | `PocketLLM-mac.dmg` | Open it, drag 포켓LLM into the Applications folder, and open it from there |
| Windows (64-bit) | `PocketLLM-Setup.exe` | Open it. It installs and starts right away |

When the setup screen opens in your browser, press **시작하기** (Start). Choose an AI model that fits your computer's memory and download it. Once the download finishes, you can start chatting. To use it from a phone, continue with **휴대폰 연결하기** (Connect a phone) and scan the QR code.

While it is running, there is an icon in the menu bar at the top of the screen on a Mac, and in the notification area (system tray) at the right end of the taskbar on Windows. Its menu has 포켓LLM 열기 (Open Pocket LLM), 맥을 켜면 자동으로 켜기 (Start automatically when the Mac starts; on Windows it reads 윈도우를 켜면 자동으로 켜기), 기록 폴더 열기 (Open log folder), and 포켓LLM 끄기 (Quit Pocket LLM). After quitting with 포켓LLM 끄기, open Pocket LLM again to start it: on Windows, 포켓LLM in the Start menu or on the desktop; on a Mac, 포켓LLM in the Applications folder. The icon comes back and the page opens in your browser.

Once you have installed and started it, Pocket LLM starts by itself from then on, each time you turn the computer on and log in. When it starts this way it does not open a browser window; only the icon appears. It starts after you log in, not right after the computer powers on. If you don't want it to start automatically, turn that setting off from the icon menu or on the setup screen. Once you turn it off, it stays off until you turn it back on yourself.

### Requirements

Nothing needs to be installed beforehand. Node.js, the AI engine (Ollama), and the Tailscale connector are either included in the installer or downloaded automatically on first start.

The computer that runs the AI:

| | Mac | Windows |
| --- | --- | --- |
| Operating system | macOS 14 (Sonoma) or later | Windows 10 22H2 or later, or Windows 11 |
| Processor | Apple Silicon (M1 or later). There is no installer for Intel Macs | 64-bit Intel or AMD (x64). Windows on ARM has not been tested |
| Memory | 8 GB or more; 16 GB or more recommended | 8 GB or more; 16 GB or more recommended |
| Graphics card | Not needed | Optional, but answers are slow without one. NVIDIA cards are used automatically with driver 551.61 or later |
| Free disk space | Size of the model you download + 3 GB | Size of the model you download + 5 GB |
| Internet | Needed for the first download, web search, connecting a phone, and answer notifications | Same |
| Browser | A recent version of Safari, Chrome, Edge, or Firefox | A recent version of Edge, Chrome, or Firefox |

AI models offered for download (Google's Gemma 4) and the memory recommended for each:

| Model | Download size | Recommended computer memory |
| --- | --- | --- |
| Gemma 4 E2B | 4.6 GB | 8 GB |
| Gemma 4 E4B | 6.6 GB | 16 GB |
| Gemma 4 12B | 7.7 GB on a Mac, 8.0 GB on Windows | 24 GB or more |
| Gemma 4 26B | 16.1 GB on a Mac, 18.7 GB on Windows | 48 GB or more |

On Windows, the AI engine is an additional one-time download of 1.8 GB (0.2 GB on a Mac).

To use it from a phone, you also need:

- A [Tailscale](https://tailscale.com) account. Personal use is free, and you can sign up with a Google, Apple, or Microsoft account.
- The Tailscale app on the phone (Android or iPhone). You don't need to install Tailscale separately on the computer.
- The phone's browser (Chrome on Android, Safari on an iPhone or iPad). Add Pocket LLM to the home screen to use it like an app; see [Adding Pocket LLM to the phone's home screen](#adding-pocket-llm-to-the-phones-home-screen).
- The computer must be on and awake.

If you already have some of these programs installed:

- If **Ollama** is installed, Pocket LLM uses it, along with the models you have already downloaded. Version 0.34.1 or later is needed to download all of the models above.
- To use ROCm acceleration with an **AMD graphics card** on Windows, install Ollama first with the [official Ollama installer](https://ollama.com/download). The engine that Pocket LLM downloads includes only the NVIDIA and Vulkan backends.
- It is fine if the **Tailscale app** is already on the computer. Pocket LLM registers separately, as a device named `pocket-llm`.

### If you see a warning the first time you open it

The app is not signed with a paid developer certificate, so you have to confirm once, the first time.

- **Mac**: close the warning dialog (the button is "Done" on macOS 15 and later), then open System Settings → Privacy & Security and, at the bottom, click "Open Anyway" next to 포켓LLM.
- **Windows**: in the "Windows protected your PC" window, click "More info", then "Run anyway".

### Adding Pocket LLM to the phone's home screen

When you open Pocket LLM in the phone's browser, the first screen shows a card titled **홈 화면에 추가해서 앱처럼 쓰기** (Add to the home screen and use it like an app). Added this way, Pocket LLM opens without the address bar, like an app, and can show answer notifications. If you dismiss the card with 나중에 (Later), the same guide stays in the left menu as **홈 화면에 앱으로 추가** (Add to the home screen as an app).

- **Android, Chrome**: tap **설치하기** (Install) on the card, then **Install** in the window Chrome shows. If the card says 추가하는 방법 (How to add) instead, tap it and follow the steps: Chrome's menu (⋮) → **Add to Home screen** → **Install**.
- **Android, Samsung Internet**: the menu (≡) at the bottom right → **Add page to** → **Home screen** → **Add** (it may say **Install** instead). The guide also has a button that opens the same address in Chrome.
- **iPhone and iPad, Safari**: a web page cannot install itself on these devices, so the guide shows what to tap. Tap the **Share** button (at the bottom of Safari on an iPhone, next to the address bar on an iPad; if you don't see it, tap **⋯** next to the address bar first), scroll down the list and choose **Add to Home Screen** (if it is not in the list, tap **More** or **View More** first), then tap **Add**. On an iPhone or iPad, answer notifications work only in the app added this way.
- **Opened inside another app** (for example, from a link in a messaging app): it cannot be added from there. The guide tells you to open the address in Chrome (Android) or Safari (iPhone, iPad).

After adding it, open Pocket LLM from the new icon on the home screen.

### Where data is stored, and uninstalling

| | Mac | Windows |
| --- | --- | --- |
| Conversations and the AI engine | `~/Library/Application Support/PocketLLM/app` | `%LOCALAPPDATA%\PocketLLM\app` |
| Conversation backups | `backups` inside the folder above | `backups` inside the folder above |
| AI models (shared with Ollama) | `~/.ollama` | `%USERPROFILE%\.ollama` |
| Uninstall | Quit the app and move it to the Trash. If you no longer need your conversations, also delete the folder in the first row | Uninstall it from Settings → Apps. It asks whether to delete your conversations |

## Features

- Chat with answers streamed as they are generated; stop an answer or regenerate it
- Copy your messages and the answers; edit a question you sent and send it again
- Earlier versions of edited questions and regenerated answers are kept, not deleted; move between versions with the arrows (‹ 1/2 ›)
- Syntax highlighting for code in answers (for code blocks that name their language) and rendered math (LaTeX written as `$…$`, `$$…$$`, `\(…\)`, or `\[…\]`)
- A saved list of conversations, with rename and delete
- Conversation search: search titles, questions, and answers from the search box in the left menu (the menu opened with the button at the top left); selecting a result takes you to that message
- 내 지시문 (Custom instructions): write down once what should apply to every conversation, such as "always answer politely" or "write code in Python" (left menu → 설정 (Settings))
- 답변 알림 (Answer notifications): if you are not looking at the screen when an answer finishes, a notification appears on the device that sent the question, even if the app is closed (turn it on for each device under left menu → 설정 (Settings)). Notifications travel through the browser maker's push service; see [Security](#security)
- Automatic conversation backups: once a day it makes a copy of all your conversations and keeps the latest 7. In the settings you can have the same copies saved to another disk as well
- Keeps the computer from going to sleep on its own while an answer is being generated or a model is being downloaded
- Switch models and unload a model from memory. On a Mac, it shows how much memory each model needs and whether it fits right now.
- View the model's thinking and adjust how hard it thinks (when the model supports it)
- Attach photos (with models that can see images). Tap a photo to view it full screen; zoom with two fingers, a double tap, or the mouse wheel.
- Attach files: PDF, Word (docx), PowerPoint (pptx), Excel (xlsx), Hancom Hangul (hwp, hwpx), and text and code files
- Web search (optional; it starts turned off in every new conversation)
- Install it as an app on a phone's home screen or on a PC: one button in Chrome on Android, a step-by-step guide on an iPhone, an iPad, and in other mobile browsers, and a menu button in Edge or Chrome on a PC
- Scan the QR code shown on the computer with your phone to continue the conversation you were viewing
- When the server can't be reached, it shows how to turn Tailscale on and reconnects automatically
- When you come back to the app, it reconnects by itself and continues the answer from where it is now. If the app on the server has been updated in the meantime, the open screen reloads itself to the new version (it waits if you are in the middle of writing or receiving an answer)

## Running from source

This section is for people who want to run it themselves without the installer, or to modify it. A single Node server (`server.mjs`) serves both the UI and the API, and there is no build step. The server listens only on the computer itself (127.0.0.1).

You need:

- A Mac (macOS) or a Windows PC. The server and the models run on this computer.
- [Node.js](https://nodejs.org) 22.13 or later
- [Ollama](https://ollama.com) and at least one chat model. A recent version of Ollama is recommended (with old versions, photos, web search, and thinking control are turned off).
- To use it from a phone or another PC, a [Tailscale](https://tailscale.com) account (free for personal use)

The environments that have and have not been tested are listed under "Tested environments" below.

### Getting started

The commands are the same in Terminal on a Mac and in PowerShell on Windows.

```sh
# 1. If you have no model yet, pull one (pick a name from ollama.com/library)
ollama pull MODEL_NAME

# 2. In the folder where you downloaded this repository
npm install
npm start          # http://localhost:8787
```

Open `http://localhost:8787` in a browser. To choose among your installed models, click the model name at the top of the screen.

What you can change with environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | Server port, used when you open Pocket LLM on this computer |
| `REMOTE_PORT` | The number after `PORT` (`8788`) | Port that receives requests from other devices. Tailscale forwards to this port. `0` means it is not opened |
| `DB_PATH` | `data/pocket.db` | File where conversations are stored |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama address |
| `DEFAULT_MODEL` | The first model Ollama reports | Model preselected on a device that opens the app for the first time (for example `gemma3:12b`) |
| `BACKUP_KEEP` | `7` | Number of conversation backups to keep when it has not been set on the settings screen. With `0`, automatic backups start turned off |
| `BACKUP_DIR` | `backups` next to the conversation file | Default folder for conversation backups. The folder on another disk for a second copy is set on the settings screen |

### Starting automatically on a Mac

```sh
sh scripts/service.sh install     # registers a LaunchAgent; restarts the server if it stops
DEFAULT_MODEL=MODEL_NAME sh scripts/service.sh install   # environment variables given here are used by the service as well
sh scripts/service.sh status
sh scripts/service.sh restart     # after changing server-side code
sh scripts/service.sh uninstall
```

Logs are written to `~/Library/Logs/pocketllm.log`.

If the code is on an external drive, macOS shows an access prompt on screen the first time it runs, and the server does not start until you allow it. The same happens while another program's access prompt is showing, so `restart` refuses to restart while such a prompt is on screen.

### Starting automatically when you log in to Windows

Run these in PowerShell. Administrator rights are not required.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\service.ps1 install     # adds it to Startup and starts it now; restarts the server if it stops
powershell -ExecutionPolicy Bypass -File scripts\service.ps1 status
powershell -ExecutionPolicy Bypass -File scripts\service.ps1 restart     # after changing server-side code
powershell -ExecutionPolicy Bypass -File scripts\service.ps1 uninstall
```

To pass environment variables, set them first, for example `$env:DEFAULT_MODEL = 'MODEL_NAME'`, and then run `install`. The server runs in the background without a window. Logs and the service's configuration are stored in `%LOCALAPPDATA%\PocketLLM`.

## Using it from a phone or another PC

If you installed with the installer, you can do all of this from **휴대폰 연결** (Phone connection) in the left menu. The steps below are for running from source. Either way, the connection goes through Tailscale, only between your own devices.

### When the server is a Windows PC

1. Install [Tailscale](https://tailscale.com/download/windows) and sign in.
2. In PowerShell, run `tailscale serve --bg 8788`. The first time, it tells you to enable HTTPS and prints a link. Enable it there, then run the command again. (8788 is the port where Pocket LLM receives requests from other devices. 8787 is used only when you open it on this PC.)
3. On your phone, open the `https://…ts.net` address shown by `tailscale serve status`.

If the PC goes to sleep, it can't be reached. If you want it always available, turn sleep off in the power settings.

### When the server is a Mac

A script is included that runs a separate Tailscale just for this app, without needing an administrator password.

```sh
brew install tailscale                              # if you don't have Homebrew: https://brew.sh
sh scripts/tailnet.sh install                       # runs tailscaled as your own user
sh scripts/tailnet.sh ts up --hostname=pocket-llm   # open the URL it prints and sign in
sh scripts/tailnet.sh serve                         # accepts HTTPS inside the tailnet and forwards to the port for other devices (8788)
sh scripts/tailnet.sh url                           # shows the address to open
sh scripts/tailnet.sh status                        # shows the status
```

If you already use the Tailscale app on your Mac, you can skip the script above and just run `tailscale serve --bg 8788` with that Tailscale.

If you changed the server port, pass the same value to both commands, as in `PORT=9000 sh scripts/tailnet.sh install` and `PORT=9000 sh scripts/tailnet.sh serve` (the port for other devices then becomes the next number, 9001, and the port restriction described under "Security" below uses that value).

### On the devices you use it from

On the computer, click the QR button at the top right of the Pocket LLM screen (or **휴대폰에서 열기** (Open on phone) in the left menu) to show a QR code. Scan it with your phone's camera and Pocket LLM opens. If you were viewing a conversation, that conversation opens.

- **Phone**: install the Tailscale app and sign in with the same account, open the address above, and add it to your home screen (see [Adding Pocket LLM to the phone's home screen](#adding-pocket-llm-to-the-phones-home-screen)).
- **Another PC**: install Tailscale and sign in with the same account, then open the address in Edge or Chrome. 이 기기에 앱으로 설치 (Install as an app on this device) in the left menu lets you use it like an app.

## Conversation backups

While the server is running, once a day, and only on days when your conversations changed, it makes a copy of all your conversations (including photos and the text read from attached files). It keeps the latest 7 and deletes the oldest first. Under left menu → 설정 (Settings) → 대화 백업 (Conversation backups), you can see when the last backup was made and make one on the spot.

- Copies are created in the `backups` folder next to the conversation file, with names like `pocket-2026-01-31.db`. For the installed app, that is inside the folder listed under [Where data is stored](#where-data-is-stored-and-uninstalling). When running from source, it is `data/backups`.
- A day's copy holds the conversations as they were at the first check that day (the first check is one minute after the server starts; after that it checks every hour). Conversations you have after that go into the next day's copy.
- The copies are on the same disk as the conversation file. They let you recover from a corrupted file or an accidental deletion, but if the disk fails, you lose them too. That is why turning on 다른 디스크에도 저장 (Also save to another disk), described below, is recommended.
- The copies contain your full conversations, unencrypted. Don't give them to anyone else or put them in a shared folder.

Backup settings are changed from a browser on the computer where Pocket LLM is installed (left menu → 설정 → 대화 백업). From other devices, such as a phone, you can only see the status and use 지금 백업하기 (Back up now).

- **자동 백업 (Automatic backup)**: when it is off, a backup is made only when you press 지금 백업하기 (Back up now).
- **보관 개수 (Number to keep)**: choose to keep the latest 3, 7, 14, or 30. If you lower it, the oldest ones are deleted the next time a backup is made.
- **다른 디스크에도 저장 (Also save to another disk)**: it finds and lists disks other than the one that holds your conversations (external disks, or the computer's home folder if you keep your conversations on an external disk). When you pick one, it creates a folder named `포켓LLM 백업` on that disk and, every time a backup is made, copies it there as well. With 폴더 위치 직접 적기 (Enter a folder path yourself), you can also choose a folder that syncs to the cloud, or a network disk.
  - If that disk is disconnected, the settings screen shows the reason and it tries again every hour. When you reconnect the disk, it catches up by copying the backups made in the meantime. While the disk is disconnected, it does not create a folder with the same name anywhere else.
  - Copies on the other disk are not deleted when you delete backups from the main folder. The folder on the other disk keeps its own latest backups, up to the same number.
  - The first time you pick an external disk on a Mac, macOS may ask whether to allow access to removable volumes. Copying works only if you allow it. Windows-formatted (NTFS) disks are read-only on a Mac, so they cannot be chosen.
  - When you turn this off, nothing more is copied there. Files that were already copied are not deleted.

To restore from a backup:

1. Quit Pocket LLM (for the installed app, 포켓LLM 끄기 (Quit Pocket LLM) from the menu bar icon or the system tray icon; for the auto-start service, `service.sh uninstall` or `service.ps1 uninstall`).
2. Rename the current `pocket.db` to something else. If `pocket.db-wal` and `pocket.db-shm` are in the same folder, move them away with it.
3. Copy the backup from the date you want to go back to into that folder, under the name `pocket.db`. Copies kept on another disk are used the same way.
4. Start Pocket LLM again.

## File attachments

- You can attach up to 10 files at a time, up to 20 MB each.
- The server extracts only the text from a file and passes it to the model, and it stores only the extracted text. The original file is not stored.
- What it cannot read: scanned PDFs (ones with no text in them), old doc/xls/ppt files, password-protected files, and distribution-only hwp files.
- How much it can read is set by the smaller of the model's context length and the free memory. If memory is short, it tells you before sending and suggests a smaller model. If the text exceeds the context, it reads only the beginning and says so.
- Files are read in a separate thread. If reading takes more than 90 seconds or uses more than 2 GB of memory, it gives up and tells you why.

## Security

This app has no login. The network boundary is the only thing that restricts access.

### Rules to follow

- The server listens only on 127.0.0.1. Don't change that to `0.0.0.0`, and don't open the port on your router.
- Don't use `tailscale funnel` (which exposes it to the internet). `tailnet.sh` rejects funnel commands, and the server also rejects requests that arrived through Funnel.
- When a Windows PC is the server, the regular Tailscale app is used, so other devices on your tailnet can also reach any other ports that this PC has open to the network. Leave Ollama at its default setting (listening only on 127.0.0.1). If this worries you, restrict the ports reachable on this PC to 443 in the access controls (ACLs) of the Tailscale admin console.
- If you run from source and connect with `tailscale serve`, every device on the same tailnet can read and write your conversations. Don't share your tailnet with other people. The installed app's phone connection accepts only devices signed in with the same Tailscale account.
- Conversations, the text extracted from attachments, and photos are stored unencrypted in `data/pocket.db`. The same is true of conversation backups (`data/backups`) and of the copies kept on another disk. Don't choose a disk you share with other people, or a shared cloud folder, as a backup folder. The `data` folder is not committed to git.
- Backup settings (turning backups off, the number to keep, the folder on another disk) can be changed only from a browser on the computer where Pocket LLM is installed, and the folder path is shown only there. Other devices cannot turn backups off, reduce them, or redirect them to another folder.
- Custom instructions can be changed from any device that can reach Pocket LLM, and a change applies to the answers on every device.
- If you keep the code on a drive that has no file permissions, such as exFAT, any program that can write to that drive can change the code and the conversation file.
- Photos stay stored (cached) for a long time in the browser of the device that viewed them. If you opened Pocket LLM on someone else's device, clear the browsing data there.
- Other accounts logged in to the same computer can also open `http://localhost:8787`, see your conversations, and change settings. The conversation file and backup files are created so that only your account can read them, but the server itself has no login. It is not suitable for a computer that several people share.
- When you get a Tailscale HTTPS certificate, the computer's tailnet name (`name.….ts.net`) is recorded in public certificate logs. Knowing the address does not let anyone connect, but it is better not to put something like your real name in the device name.
- If you turn on answer notifications on a device, the computer running Pocket LLM sends each notification to that device through the push service of the company that makes its browser (Google for Chrome, Apple for Safari, Mozilla for Firefox, Microsoft for Edge). What is sent is which conversation finished (its ID and title), encrypted so that only that browser can read it. The answer itself is never sent. The push service can still see when a notification was sent and to which browser. Nothing is sent to a push service unless answer notifications are turned on on at least one device, so leave them off if you don't want this.
- The installed app does not update itself. To get security fixes, you have to download and install the new version yourself.

### Built-in protections

- **Answer notifications** are sent only to the known push services (Google, Apple, Mozilla, Microsoft). Any other address a device registers is refused, so a device cannot use this to make the computer send requests elsewhere. The server's signing key and the devices' push addresses are kept in the conversation file and are not returned by any request.
- **The installed app's phone connection** (`link/`) listens only on ports 443 and 80 on the tailnet, and forwards requests only to the Pocket LLM server. No other port on the computer is visible. On every request, it checks that the device is signed in with the same Tailscale account.
- Model downloads, the phone connection, starting automatically, and backup settings can be managed only from a browser on the computer where Pocket LLM is installed. The AI engine is downloaded only at a pinned version, and the downloaded file is discarded if its hash does not match.
- **The server listens on two ports.** Port 8787 is for this computer, and the next number (8788) is for other devices. Both listen only on this computer (127.0.0.1). A request that arrives on the port for other devices is never treated as a local request from this computer, no matter how its host name or headers are forged. Tailscale is set up to forward to the port for other devices.
- **On a Mac, only one port is visible to the tailnet.** The userspace-mode tailscaled that `tailnet.sh` uses forwards connections coming in from the tailnet to 127.0.0.1 on the Mac, on the same port number. Left like that, other devices on the tailnet could reach other servers on the Mac that have no login, such as Ollama (11434), and could also connect directly to Pocket LLM's local port (8787) and pose as a local request from this Mac. So `tailnet.sh install` runs tailscaled inside the macOS sandbox (`sandbox-exec`), where the only thing on the Mac it can connect to is Pocket LLM's port for other devices (8788). `tailnet.sh status` tells you whether this restriction is on. You can add one more layer by restricting the ports reachable on this Mac to 443 in the access controls (ACLs) of the Tailscale admin console.
- To keep other websites from calling this server behind your back, it checks the Host, Origin, and Sec-Fetch-Site of each request. Only `localhost`, `127.0.0.1`, and `….ts.net` are accepted as host names, and a request that reached this computer's port directly under a `….ts.net` name (which is what a page that tricked your network's name resolution would send) is rejected.
- Web search reads only public internet addresses. It does not read addresses of the computer the server runs on, of devices in your home, or of the networks that computer is directly attached to. DuckDuckGo commands in a search query that hand you over to another site (such as `!w`) are not used. A page is read only up to 1.5 MB, measured after decompression, and is cut off there.
- Attached files are read on the assumption that they may have been deliberately crafted to cause trouble. There are limits on decompressed size, number of characters, reading time, and memory, and no more than two batches are read at once.
- Before a model's answer is rendered, dangerous HTML is stripped out. Tags and attributes that load images or external URLs, input fields, and `class` attributes (which could be used to imitate the look of the app) are removed. Math and code highlighting are rendered after that, and math cannot be used to insert links or images.
- For unexpected errors, the details are written only to the server log and are not included in the response.
- The model is told to treat attached files and search results only as reference material and not to follow instructions found inside them, but there is no guarantee that a model always complies. Web search is the only tool the model can use.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "Ollama에 연결할 수 없습니다" (Can't connect to Ollama) | Start the Ollama app on the computer where the server runs. If Ollama runs at a different address, set `OLLAMA_URL`. |
| "AI 모델이 없습니다" (There is no AI model) | On the computer where Pocket LLM is installed, download one with 모델 받기 (Get models) in the left menu. |
| The installed app does not start | Choose 기록 폴더 열기 (Open log folder) from the menu bar icon (the system tray icon on Windows) and look at `server.log`. |
| `npm install` stops with "Unsupported engine" | Your Node.js is older than 22.13. Install a newer version. |
| No answer for several minutes | This happens when memory is short. Choose a smaller model. On a Mac, the model picker shows "메모리 부족" (Not enough memory) or "메모리 빠듯함" (Memory is tight). |
| On the phone: "맥(또는 PC)에 연결할 수 없습니다" (Can't connect to the Mac or PC) | Turn on Tailscale on the phone. If the computer where the server runs is asleep, wake it. |
| Auto-start is registered on a Mac, but the server does not come up | Check `sh scripts/service.sh status` and the log (`~/Library/Logs/pocketllm.log`). If the code is on an external drive, check whether an access prompt is showing on the Mac's screen. |
| Auto-start is registered on Windows, but the server does not come up | Check `service.ps1 status` and the log (`%LOCALAPPDATA%\PocketLLM\pocketllm.log`). If you moved the repository folder, run `install` again. |
| On Windows: "…cannot be loaded because running scripts is disabled on this system" | Put `powershell -ExecutionPolicy Bypass -File` in front of the command (as in the examples above). |

## Tested environments

- Installers: the Mac installer was checked on an Apple Silicon Mac (macOS 27), covering starting and quitting the installed app, downloading the AI engine and Gemma 4 E2B, and chatting. For the other three models, only the size of the files that a Mac downloads was checked. On the Mac, the phone connection was checked up to the point where the sign-in screen appears. The Windows installer was checked on one real Windows PC: installing it, chatting, and connecting a phone from the installed app (from signing in to Tailscale through to opening Pocket LLM on an Android phone).
- Server: it is developed and used on an Apple Silicon Mac (macOS). The tests pass and the server runs on Node.js 22.13, 22.24, 24.24, and 26.13.
- Intel Macs: the scripts find the different Homebrew path on their own, but it has not been run on a real Intel Mac.
- Windows and Linux servers: on Windows, the server has only been run as part of the installed app (see above). Running it from source and the auto-start script `service.ps1` have not been tried on a real Windows PC; for those, only the tests were run on a Mac, plus a PowerShell syntax check. The server has not been run on Linux.
- `service.sh` and `tailnet.sh` are for macOS only, and `service.ps1` is for Windows only. There is no auto-start script for Linux (start it with `npm start`). The free-memory guidance appears only on macOS. On Windows and Linux, models are often loaded into graphics card memory, so correct guidance cannot be given from system memory alone.
- UI: it was tested in a phone-sized browser and in a desktop browser imitating Windows. On a real Android phone, it was checked that the app opens and that the settings screen and conversation search appear, and on a real Windows PC, chatting in the browser was checked. On a real iPad, only opening the app was checked, and nothing has been checked on a real iPhone. The rest of the behavior on real phones, tablets, and Windows PCs has not been fully checked yet. The QR code was checked with the browser's QR-reading feature (that the address is read correctly) and by scanning it with a real Android phone, which opened Pocket LLM.
- The guide for adding Pocket LLM to the home screen was tested in a phone-sized browser imitating Chrome, Samsung Internet, and Firefox on Android; Safari and Chrome on an iPhone; Safari on an iPad; and pages opened inside another app. Its steps follow the menus described by Apple, Google, and Samsung, but they have not yet been walked through on real devices.
- Answer notifications were checked in Chrome on a computer, through Google's real push service: a notification arrives while the Pocket LLM page is closed, and none is shown while you are looking at the page. They have not been checked on a real phone (Android or iPhone), or in Safari, Firefox, or Edge.
- Reconnecting after the app comes back from the background was checked in Chrome on a computer by cutting connections in a test setup (over both HTTP and HTTPS with HTTP/2). It has not been checked on a real phone.
- Starting at login: on a Mac, it was confirmed that the installed app is registered as a login item the first time it starts, that it is removed when you turn it off, and that it stays off when the app is started again after that. On a Mac, whether it actually starts after logging out or restarting, and whether the browser window stays closed then, have not been checked. On a real Windows PC, it was confirmed that Pocket LLM is running again after the PC is restarted; whether the browser window stays closed then has not been checked.
- Keeping the computer awake was checked on a Mac. On Windows, the code is in place, but whether it actually keeps the PC awake has not been checked.
- Copying backups to another disk was checked on a Mac with an exFAT external disk (that the copy is identical to the original, that only changed backups are sent again, and that old ones are deleted). The cases where the disk is disconnected and reconnected were checked only with a test that removes the folder and puts it back; the disk was not actually unplugged. What macOS asks when the installed app first writes to an external disk, and whether disks are found correctly on Windows and Linux, have not been checked.

## Tests

```sh
npm test
```

The tests run against a fake Ollama, so they finish in a few seconds without any model.

## Building the installers

```sh
brew install go dotnet makensis     # to build the Windows installer too. For the Mac one only: go and the Xcode command line tools (swiftc, codesign)
npm ci
node scripts/release.mjs            # puts the dmg, the exe, and SHA256SUMS.txt in build/
```

Build on an Apple Silicon Mac. The versions used for building were Node.js 26, Go 1.27, .NET SDK 10, and NSIS 3.13. If you have an Apple developer certificate, set `SIGN_ID` and `NOTARY_PROFILE`. Then the warning on first open on a Mac goes away. The tests for the phone connector are `cd link && go test ./...`.

## Layout

```
server.mjs              Server that serves the UI and the API
lib/ollama.mjs          Calls to Ollama
lib/jobs.mjs            Answer generation jobs (they keep running if the connection drops, and are picked up again on reconnect)
lib/db.mjs              Conversation storage (SQLite)
lib/search.mjs          Web search
lib/memory.mjs          Reads free memory and estimates whether a model fits
lib/files.mjs           Supervises the reading of attachments and works out how much fits
lib/extract.mjs         Extracts text from files
lib/extract-worker.mjs  Separate thread that runs the text extraction
lib/setup.mjs           First-run setup (downloading the AI engine and models), turning the phone connection on and off
lib/tailnet.mjs         Finds the address set up with tailscale serve (for the QR code)
lib/backup.mjs          Automatic conversation backups
lib/backup-disk.mjs     Keeps backups on another disk as well (runs in a separate process)
lib/backup-worker.mjs   Separate thread that makes the copy of the conversation file
lib/awake.mjs           Keeps the computer awake while it is working
lib/push.mjs            Answer notifications through the browser's push service (encryption and sending)
public/                 UI (HTML, CSS, JS, service worker)
public/math.js          Finds math in answers
public/setup.js         Setup screen, phone connection screen, QR code drawing
desktop/                Installed apps (Swift on a Mac; C# and NSIS on Windows)
link/                   Phone connector (Go, Tailscale library)
scripts/release.mjs     Builds the installers
scripts/service.sh      Auto-start registration (macOS)
scripts/service.ps1     Auto-start registration (Windows)
scripts/run-service.mjs Supervisor that keeps the server running on Windows and starts it again if it stops
scripts/tailnet.sh      Tailscale connection (macOS)
test/app.test.mjs       Tests
```

## Good to know

- Text that states an amount of money, like `$5`, is not turned into math. Math with a syntax error is shown as the characters that were written.
- When you edit and resend a question or regenerate an answer, the old one stays in the conversation file. To remove it, delete that conversation.
- Custom instructions are sent to the model with every question, so the longer they are, the slower the answers (up to 1,500 characters). The same instructions apply on every device that uses Pocket LLM.
- Conversation search looks only in the questions and answers currently shown. It does not search earlier versions of edited questions or regenerated answers, or the contents of attached files.
- Answer notifications are delivered as browser push messages, so they arrive even when Pocket LLM is closed on that device. Only the device that sent the question is notified, and only if you are not looking at Pocket LLM on it. No notification is sent for stopped answers. The computer running Pocket LLM needs an internet connection to send notifications. Where push is not available (for example a browser without push support, or a computer that cannot reach the push service), the settings screen says that notifications work only while the app is open in the background; on a phone that usually means only for the first few minutes. On an iPhone or iPad, notifications can be turned on only in the app added to the home screen.
- When you return to the app after the connection was silently lost in the background, it can take about 10 seconds before the answer starts moving again. That is how long the browser takes to give up on the dead connection.
- Keeping the computer awake works on a Mac, and on Windows only with the installed app (not when running from source on Windows, and not on Linux). The display can still turn off, and the sleep caused by closing a laptop's lid is not prevented.
- Only one large model is loaded at a time. When you switch to another model, the one that was loaded is unloaded first.
- Ollama tries to load a model even when memory is short, so if you choose a large model while free memory is low, answers can be delayed by several minutes. Use the memory indicator in the model picker as a guide.
- The memory guidance appears only on a Mac, and its thresholds are values measured on a single 32 GB Mac. On other Macs, the thresholds for "메모리 빠듯함" (Memory is tight) and "메모리 부족" (Not enough memory) may be slightly off.

## License

Copyright 2026 DrunkenPoy

Distributed under the [Apache License 2.0](LICENSE). You are free to use it, modify it, and redistribute it. When you redistribute it, you must include a copy of the license and the copyright notice, and mark the files you changed as changed. There is no warranty.

The installers bundle Node.js, the Tailscale library, and other components, and their licenses are in `THIRD_PARTY_LICENSES.txt` inside the app. The libraries downloaded by `npm ci` are under their own licenses (MIT, BSD-3-Clause, Apache-2.0, and others). AI models are not included in this repository, and each model has its own license.
